use crate::Commit;
use crate::activity::run_git_logged;
use serde::Serialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BisectStatus {
    pub active: bool,
    pub current_commit: Option<String>,
    pub log: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleEntry {
    pub path: String,
    pub commit: String,
    pub status: String, // "clean" | "modified" | "uninitialized" | "conflict"
    pub describe: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsStatus {
    pub installed: bool,
    pub patterns: Vec<String>,
    pub files: Vec<String>,
}

/// Searches commit history by diff content (`git log -S` literal or `-G` regex).
pub fn search_diff_content(
    root: &Path,
    query: &str,
    regex: bool,
    limit: usize,
) -> Result<Vec<Commit>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let max_n = limit.clamp(1, 200).to_string();
    let flag = if regex {
        format!("-G{q}")
    } else {
        format!("-S{q}")
    };
    let (entry, stdout) = run_git_logged(
        root,
        &[
            "log",
            "-n",
            &max_n,
            "--format=%H%x00%P%x00%an%x00%at%x00%s",
            &flag,
        ],
        &[],
    )?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    let mut commits = Vec::new();
    for line in String::from_utf8_lossy(&stdout).lines() {
        let parts: Vec<&str> = line.split('\0').collect();
        if parts.len() < 5 {
            continue;
        }
        let parents = parts[1].split_whitespace().map(str::to_owned).collect();
        let timestamp = parts[3].parse::<i64>().unwrap_or(0);
        commits.push(Commit {
            id: parts[0].to_owned(),
            parents,
            author: parts[2].to_owned(),
            timestamp,
            subject: parts[4].to_owned(),
        });
    }
    Ok(commits)
}

pub fn bisect_status(root: &Path) -> Result<BisectStatus, String> {
    let gd = crate::git_dir_for(root)?;
    let active = gd.join("BISECT_START").is_file();
    let (_, head_out) = run_git_logged(root, &["rev-parse", "--short=8", "HEAD"], &[])?;
    let current = String::from_utf8_lossy(&head_out).trim().to_owned();
    let log = if active {
        fs::read_to_string(gd.join("BISECT_LOG"))
            .unwrap_or_default()
            .lines()
            .filter(|l| !l.starts_with('#') && !l.trim().is_empty())
            .map(str::to_owned)
            .collect()
    } else {
        Vec::new()
    };
    Ok(BisectStatus {
        active,
        current_commit: (!current.is_empty()).then_some(current),
        log,
        message: if active {
            "Bisect actif".into()
        } else {
            "Aucun bisect en cours".into()
        },
    })
}

pub fn bisect_start(root: &Path, bad: &str, good: &str) -> Result<BisectStatus, String> {
    let bad = bad.trim();
    let good = good.trim();
    if bad.is_empty() || good.is_empty() || bad.starts_with('-') || good.starts_with('-') {
        return Err("Bornes bad et good valides requises pour git bisect.".into());
    }
    let (entry, stdout) = run_git_logged(root, &["bisect", "start", bad, good], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    let mut status = bisect_status(root)?;
    status.message = String::from_utf8_lossy(&stdout).trim().to_owned();
    Ok(status)
}

pub fn bisect_step(root: &Path, verdict: &str) -> Result<BisectStatus, String> {
    if !matches!(verdict, "good" | "bad" | "skip") {
        return Err("Verdict bisect invalide (good, bad ou skip).".into());
    }
    let (entry, stdout) = run_git_logged(root, &["bisect", verdict], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    let mut status = bisect_status(root)?;
    status.message = String::from_utf8_lossy(&stdout).trim().to_owned();
    Ok(status)
}

pub fn bisect_reset(root: &Path) -> Result<BisectStatus, String> {
    let (entry, _) = run_git_logged(root, &["bisect", "reset"], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    let mut status = bisect_status(root)?;
    status.message = "Bisect terminé et HEAD restauré.".into();
    Ok(status)
}

pub fn submodules_list(root: &Path) -> Result<Vec<SubmoduleEntry>, String> {
    let (entry, stdout) = run_git_logged(root, &["submodule", "status"], &[])?;
    if !entry.ok {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    for line in String::from_utf8_lossy(&stdout).lines() {
        if line.len() < 42 {
            continue;
        }
        let prefix = line.as_bytes()[0] as char;
        let status = match prefix {
            '-' => "uninitialized",
            '+' => "modified",
            'U' => "conflict",
            _ => "clean",
        };
        let rest = line[1..].trim();
        let mut parts = rest.splitn(3, ' ');
        let Some(commit) = parts.next() else {
            continue;
        };
        let Some(path) = parts.next() else {
            continue;
        };
        let describe = parts
            .next()
            .map(|d| d.trim_matches(|c| c == '(' || c == ')').to_owned());
        list.push(SubmoduleEntry {
            path: path.to_owned(),
            commit: commit.to_owned(),
            status: status.to_owned(),
            describe,
        });
    }
    Ok(list)
}

pub fn submodule_update(root: &Path, init: bool) -> Result<Vec<SubmoduleEntry>, String> {
    let args: Vec<&str> = if init {
        vec!["submodule", "update", "--init", "--recursive"]
    } else {
        vec!["submodule", "update", "--recursive"]
    };
    let (entry, _) = run_git_logged(root, &args, &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    submodules_list(root)
}

pub fn lfs_status(root: &Path) -> LfsStatus {
    let installed = run_git_logged(root, &["lfs", "version"], &[])
        .map(|(e, _)| e.ok)
        .unwrap_or(false);
    let patterns = fs::read_to_string(root.join(".gitattributes"))
        .unwrap_or_default()
        .lines()
        .filter(|l| l.contains("filter=lfs"))
        .filter_map(|l| l.split_whitespace().next().map(str::to_owned))
        .collect::<Vec<_>>();
    let files = if installed {
        run_git_logged(root, &["lfs", "ls-files", "-n"], &[])
            .ok()
            .filter(|(e, _)| e.ok)
            .map(|(_, out)| {
                String::from_utf8_lossy(&out)
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    LfsStatus {
        installed,
        patterns,
        files,
    }
}

pub fn lfs_pull(root: &Path) -> Result<String, String> {
    let (entry, _) = run_git_logged(root, &["lfs", "pull"], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    Ok("Git LFS pull terminé.".into())
}
