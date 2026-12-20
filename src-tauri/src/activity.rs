use serde::Serialize;
use std::collections::VecDeque;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const MAX_ENTRIES: usize = 300;
const MAX_SNIPPET: usize = 16 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEntry {
    pub id: u64,
    pub timestamp: u64,
    pub cwd: String,
    pub command: String,
    pub duration_ms: u64,
    pub exit_code: i32,
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
    pub hook_failed: Option<String>,
}

#[derive(Default)]
pub struct ActivityLog {
    next_id: AtomicU64,
    entries: Mutex<VecDeque<ActivityEntry>>,
}

static GLOBAL_LOG: OnceLock<ActivityLog> = OnceLock::new();

pub fn global_log() -> &'static ActivityLog {
    GLOBAL_LOG.get_or_init(ActivityLog::default)
}

impl ActivityLog {
    pub fn record(
        &self,
        cwd: &Path,
        args: &[String],
        duration_ms: u64,
        exit_code: i32,
        stdout: &str,
        stderr: &str,
    ) -> ActivityEntry {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let command = format!(
            "git {}",
            args.iter().map(|a| redact(a)).collect::<Vec<_>>().join(" ")
        );
        let ok = exit_code == 0;
        let hook_failed = if !ok {
            detect_hook_failure(args, stderr, stdout)
        } else {
            None
        };
        let entry = ActivityEntry {
            id,
            timestamp,
            cwd: cwd.to_string_lossy().into_owned(),
            command,
            duration_ms,
            exit_code,
            ok,
            stdout: truncate_snippet(stdout),
            stderr: truncate_snippet(stderr),
            hook_failed,
        };
        if let Ok(mut guard) = self.entries.lock() {
            if guard.len() >= MAX_ENTRIES {
                guard.pop_front();
            }
            guard.push_back(entry.clone());
        }
        entry
    }

    pub fn list(&self, limit: Option<usize>) -> Vec<ActivityEntry> {
        let Ok(guard) = self.entries.lock() else {
            return Vec::new();
        };
        let n = limit.unwrap_or(MAX_ENTRIES).min(MAX_ENTRIES);
        guard.iter().rev().take(n).cloned().collect()
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.entries.lock() {
            guard.clear();
        }
    }
}

pub fn run_git_logged(
    root: &Path,
    args: &[&str],
    extra_env: &[(String, String)],
) -> Result<(ActivityEntry, Vec<u8>), String> {
    let started = Instant::now();
    let mut cmd = Command::new("/usr/bin/git");
    cmd.current_dir(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .args(args);
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("Échec d’exécution Git : {e}"))?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let code = output.status.code().unwrap_or(-1);
    let stdout_str = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr_str = String::from_utf8_lossy(&output.stderr).into_owned();
    let owned_args: Vec<String> = args.iter().map(|s| (*s).to_owned()).collect();
    let entry = global_log().record(
        root,
        &owned_args,
        duration_ms,
        code,
        &stdout_str,
        &stderr_str,
    );
    Ok((entry, output.stdout))
}

pub fn detect_hook_failure(args: &[String], stderr: &str, stdout: &str) -> Option<String> {
    let combined = format!("{stderr}\n{stdout}").to_ascii_lowercase();
    for hook in [
        "pre-commit",
        "commit-msg",
        "pre-push",
        "post-checkout",
        "pre-rebase",
        "prepare-commit-msg",
    ] {
        if combined.contains(hook)
            || (combined.contains("husky") && args.first().map(String::as_str) == Some("commit"))
        {
            return Some(hook.to_owned());
        }
    }
    if combined.contains("hook declined") || combined.contains("pre-receive hook") {
        return Some("pre-push".into());
    }
    // Check if commit/push failed while a hook script exists in .git/hooks
    if let Some(sub) = args.first().map(String::as_str) {
        if sub == "commit"
            && !args.iter().any(|a| a == "--no-verify")
            && (combined.contains("hook") || combined.contains("lint-staged"))
        {
            return Some("pre-commit".into());
        }
        if sub == "push" && !args.iter().any(|a| a == "--no-verify") && combined.contains("hook") {
            return Some("pre-push".into());
        }
    }
    None
}

fn redact(arg: &str) -> String {
    if arg.contains("AUTHORIZATION:") || arg.contains("glpat-") || arg.contains("ghp_") {
        "[REDACTED]".into()
    } else {
        arg.to_owned()
    }
}

fn truncate_snippet(text: &str) -> String {
    if text.len() <= MAX_SNIPPET {
        text.to_owned()
    } else {
        let mut out: String = text.chars().take(MAX_SNIPPET / 2).collect();
        out.push_str("\n… [sortie tronquée] …");
        out
    }
}
