use crate::workspace::config_dir;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::RwLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    // General
    pub auto_fetch_interval_minutes: u32,
    pub auto_prune: bool,
    pub keep_submodules_updated: bool,
    pub default_branch_name: String,
    pub initial_commits_in_graph: usize,
    pub lazy_load_commits: bool,
    pub remember_tabs: bool,
    pub extended_activity_logging: bool,
    pub proactive_conflict_detection: bool,

    // Profiles
    pub sync_gitconfig_with_profile: bool,

    // SSH
    pub use_local_ssh_agent: bool,
    pub ssh_private_key: String,
    pub ssh_public_key: String,
    pub use_default_credential_manager: bool,

    // External Tools
    pub external_editor: String,
    pub external_merge_tool: String,

    // Notifications
    pub notify_ready_to_merge: bool,
    pub notify_fetch_errors: bool,

    // UI Customization
    pub theme: String,
    pub show_avatars: bool,
    pub smart_branch_visibility: bool,
    pub compact_rows: bool,

    // Commit Signing
    pub gpg_format: String,
    pub gpg_program: String,
    pub signing_key: String,
    pub sign_commits_by_default: bool,
    pub sign_tags_by_default: bool,

    // Editor / Diff
    pub editor_font: String,
    pub editor_font_size: u32,
    pub tab_size: u32,
    pub eol: String,
    pub syntax_highlighting: bool,
    pub show_line_numbers: bool,
    pub word_wrap: bool,
    pub default_diff_mode: String,

    // In-App Terminal
    pub terminal_shell: String,
    pub terminal_font_size: u32,

    // OAuth Client IDs (public PKCE / Device Flow identifiers, no secrets)
    pub gitlab_oauth_client_id: String,
    pub gitlab_self_oauth_client_id: String,
    pub github_oauth_client_id: String,
    pub github_enterprise_oauth_client_id: String,

    // Per-repo UI preferences (e.g. skip hooks by default)
    pub repo_skip_hooks: HashMap<String, bool>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            auto_fetch_interval_minutes: 5,
            auto_prune: true,
            keep_submodules_updated: false,
            default_branch_name: "main".into(),
            initial_commits_in_graph: 200,
            lazy_load_commits: true,
            remember_tabs: true,
            extended_activity_logging: false,
            proactive_conflict_detection: true,
            sync_gitconfig_with_profile: false,
            use_local_ssh_agent: true,
            ssh_private_key: String::new(),
            ssh_public_key: String::new(),
            use_default_credential_manager: true,
            external_editor: "vscode".into(),
            external_merge_tool: "vedr".into(),
            notify_ready_to_merge: true,
            notify_fetch_errors: true,
            theme: "vedr".into(),
            show_avatars: false,
            smart_branch_visibility: false,
            compact_rows: false,
            gpg_format: "openpgp".into(),
            gpg_program: "gpg".into(),
            signing_key: String::new(),
            sign_commits_by_default: false,
            sign_tags_by_default: false,
            editor_font: "JetBrains Mono".into(),
            editor_font_size: 12,
            tab_size: 4,
            eol: "LF".into(),
            syntax_highlighting: true,
            show_line_numbers: true,
            word_wrap: false,
            default_diff_mode: "split".into(),
            terminal_shell: "/bin/zsh".into(),
            terminal_font_size: 12,
            gitlab_oauth_client_id: String::new(),
            gitlab_self_oauth_client_id: String::new(),
            github_oauth_client_id: String::new(),
            github_enterprise_oauth_client_id: String::new(),
            repo_skip_hooks: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSettings {
    pub repo_path: String,
    pub hooks_path: String,
    pub skip_hooks_by_default: bool,
    pub user_name: String,
    pub user_email: String,
    pub sign_commits: bool,
    pub signing_key: String,
    pub encoding: String,
    pub sparse_patterns: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyEntry {
    pub name: String,
    pub public_path: String,
    pub private_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SettingsRequest {
    GetSettings,
    SaveSettings {
        settings: Box<AppSettings>,
    },
    GetRepoSettings {
        repo_path: String,
    },
    SaveRepoSettings {
        repo_path: String,
        hooks_path: Option<String>,
        skip_hooks_by_default: Option<bool>,
        user_name: Option<String>,
        user_email: Option<String>,
        sign_commits: Option<bool>,
        signing_key: Option<String>,
    },
    ListSshKeys,
}

pub struct SettingsManager {
    path: Option<PathBuf>,
    state: RwLock<AppSettings>,
}

impl Default for SettingsManager {
    fn default() -> Self {
        Self::load()
    }
}

fn settings_file() -> Option<PathBuf> {
    config_dir().map(|dir| dir.join("settings.json"))
}

fn git_config_get(repo: &Path, key: &str) -> String {
    Command::new("/usr/bin/git")
        .arg("-C")
        .arg(repo)
        .args(["config", "--local", "--get", key])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .unwrap_or_default()
}

fn git_config_set_or_unset(repo: &Path, key: &str, value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        let _ = Command::new("/usr/bin/git")
            .arg("-C")
            .arg(repo)
            .args(["config", "--local", "--unset-all", key])
            .output();
        return Ok(());
    }
    let out = Command::new("/usr/bin/git")
        .arg("-C")
        .arg(repo)
        .args(["config", "--local", key, trimmed])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    Ok(())
}

fn list_sparse_patterns(repo: &Path) -> Vec<String> {
    Command::new("/usr/bin/git")
        .arg("-C")
        .arg(repo)
        .args(["sparse-checkout", "list"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn list_ssh_keys() -> Vec<SshKeyEntry> {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return Vec::new();
    };
    let ssh_dir = home.join(".ssh");
    let Ok(entries) = fs::read_dir(&ssh_dir) else {
        return Vec::new();
    };
    let mut keys = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("pub") {
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            let private = path.with_extension("");
            keys.push(SshKeyEntry {
                name,
                public_path: path.to_string_lossy().into_owned(),
                private_path: if private.exists() {
                    private.to_string_lossy().into_owned()
                } else {
                    String::new()
                },
            });
        }
    }
    keys.sort_by(|a, b| a.name.cmp(&b.name));
    keys
}

impl SettingsManager {
    pub fn load() -> Self {
        Self::from_path(settings_file())
    }

    fn from_path(path: Option<PathBuf>) -> Self {
        let settings = path
            .as_ref()
            .and_then(|path| fs::read_to_string(path).ok())
            .and_then(|raw| serde_json::from_str::<AppSettings>(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            state: RwLock::new(settings),
        }
    }

    pub fn get(&self) -> AppSettings {
        self.state.read().map(|s| s.clone()).unwrap_or_default()
    }

    fn persist(&self, settings: &AppSettings) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Err("Dossier des préférences indisponible.".into());
        };
        crate::persistence::write_json(path, settings)
    }

    pub fn handle(&self, request: SettingsRequest) -> Result<serde_json::Value, String> {
        let value = match request {
            SettingsRequest::GetSettings => serde_json::to_value(self.get()),
            SettingsRequest::SaveSettings { mut settings } => {
                settings.auto_fetch_interval_minutes = settings.auto_fetch_interval_minutes.min(60);
                settings.initial_commits_in_graph =
                    settings.initial_commits_in_graph.clamp(100, 5000);
                settings.editor_font_size = settings.editor_font_size.clamp(9, 24);
                settings.tab_size = settings.tab_size.clamp(1, 8);
                settings.terminal_font_size = settings.terminal_font_size.clamp(9, 24);
                let mut guard = self.state.write().map_err(|e| e.to_string())?;
                // Repository preferences are updated independently by SaveRepoSettings.
                settings.repo_skip_hooks.clone_from(&guard.repo_skip_hooks);
                self.persist(&settings)?;
                *guard = (*settings).clone();
                serde_json::to_value(settings)
            }
            SettingsRequest::GetRepoSettings { repo_path } => {
                let path = Path::new(&repo_path);
                if !path.is_dir() {
                    return Err("Dépôt introuvable.".into());
                }
                let app_settings = self.get();
                let skip = app_settings
                    .repo_skip_hooks
                    .get(&repo_path)
                    .copied()
                    .unwrap_or(false);
                let info = RepoSettings {
                    repo_path: repo_path.clone(),
                    hooks_path: git_config_get(path, "core.hooksPath"),
                    skip_hooks_by_default: skip,
                    user_name: git_config_get(path, "user.name"),
                    user_email: git_config_get(path, "user.email"),
                    sign_commits: git_config_get(path, "commit.gpgsign")
                        .eq_ignore_ascii_case("true"),
                    signing_key: git_config_get(path, "user.signingkey"),
                    encoding: {
                        let enc = git_config_get(path, "i18n.commitEncoding");
                        if enc.is_empty() { "UTF-8".into() } else { enc }
                    },
                    sparse_patterns: list_sparse_patterns(path),
                };
                serde_json::to_value(info)
            }
            SettingsRequest::SaveRepoSettings {
                repo_path,
                hooks_path,
                skip_hooks_by_default,
                user_name,
                user_email,
                sign_commits,
                signing_key,
            } => {
                let path = Path::new(&repo_path);
                if !path.is_dir() {
                    return Err("Dépôt introuvable.".into());
                }
                if let Some(hp) = hooks_path {
                    git_config_set_or_unset(path, "core.hooksPath", &hp)?;
                }
                if let Some(name) = user_name {
                    git_config_set_or_unset(path, "user.name", &name)?;
                }
                if let Some(email) = user_email {
                    git_config_set_or_unset(path, "user.email", &email)?;
                }
                if let Some(sign) = sign_commits {
                    git_config_set_or_unset(
                        path,
                        "commit.gpgsign",
                        if sign { "true" } else { "false" },
                    )?;
                }
                if let Some(key) = signing_key {
                    git_config_set_or_unset(path, "user.signingkey", &key)?;
                }
                if let Some(skip) = skip_hooks_by_default {
                    let mut guard = self.state.write().map_err(|e| e.to_string())?;
                    let mut next = guard.clone();
                    if skip {
                        next.repo_skip_hooks.insert(repo_path.clone(), true);
                    } else {
                        next.repo_skip_hooks.remove(&repo_path);
                    }
                    self.persist(&next)?;
                    *guard = next;
                }
                return self.handle(SettingsRequest::GetRepoSettings { repo_path });
            }
            SettingsRequest::ListSshKeys => serde_json::to_value(list_ssh_keys()),
        };
        value.map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_preferences_round_trip_theme_and_keep_repository_overrides() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, r#"{"repoSkipHooks":{"repo":true},"tabSize":6}"#).unwrap();
        let manager = SettingsManager::from_path(Some(path.clone()));
        let mut settings = manager.get();
        assert_eq!(settings.theme, "vedr");
        settings.theme = "ocean-light".into();
        settings.repo_skip_hooks.clear();
        manager
            .handle(SettingsRequest::SaveSettings {
                settings: Box::new(settings),
            })
            .unwrap();
        let loaded = SettingsManager::from_path(Some(path)).get();
        assert_eq!(loaded.theme, "ocean-light");
        assert_eq!(loaded.tab_size, 6);
        assert!(loaded.repo_skip_hooks["repo"]);
    }

    #[test]
    fn failed_save_keeps_last_confirmed_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let manager = SettingsManager::from_path(Some(dir.path().to_owned()));
        let mut settings = manager.get();
        settings.theme = "ocean-light".into();
        assert!(
            manager
                .handle(SettingsRequest::SaveSettings {
                    settings: Box::new(settings)
                })
                .is_err()
        );
        assert_eq!(manager.get().theme, "vedr");
    }

    #[test]
    fn repo_settings_reads_and_writes_hooks_path_and_identity() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        assert!(
            Command::new("/usr/bin/git")
                .arg("-C")
                .arg(&repo)
                .args(["init", "-b", "main"])
                .status()
                .unwrap()
                .success()
        );
        let mgr = SettingsManager::from_path(Some(dir.path().join("settings.json")));
        let saved: RepoSettings = serde_json::from_value(
            mgr.handle(SettingsRequest::SaveRepoSettings {
                repo_path: repo.to_string_lossy().into_owned(),
                hooks_path: Some(".husky/_".into()),
                skip_hooks_by_default: Some(true),
                user_name: Some("Luis Valdez".into()),
                user_email: Some("luis@affluences.com".into()),
                sign_commits: Some(false),
                signing_key: None,
            })
            .unwrap(),
        )
        .unwrap();
        assert_eq!(saved.hooks_path, ".husky/_");
        assert!(saved.skip_hooks_by_default);
        assert_eq!(saved.user_name, "Luis Valdez");
        assert_eq!(saved.user_email, "luis@affluences.com");
        assert_eq!(git_config_get(&repo, "core.hooksPath"), ".husky/_");
    }
}
