use crate::forge::{ForgeRepo, ForgeUser, provider_for};
use crate::identity::{
    apply_identity_to_repo, apply_ssh_config, check_repo_identity, discover_git_identities,
    preview_include_if, preview_ssh_config, repo_origin_url, write_include_if,
};
use crate::keychain::KeychainStore;
use crate::oauth::{OAuthJobStatus, OAuthManager};
use crate::workspace::{OpenTabState, config_dir};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ForgeKind {
    GitLab,
    GitHub,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum AuthMode {
    #[default]
    Pat,
    OAuth,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeAccount {
    pub id: String,
    pub name: String,
    pub provider: ForgeKind,
    pub base_url: String,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub has_token: bool,
    #[serde(default)]
    pub auth_mode: AuthMode,
    #[serde(default)]
    pub oauth_client_id: Option<String>,
    #[serde(default)]
    pub token_expires_at: Option<u64>,
}

impl ForgeAccount {
    pub fn keychain_key(&self) -> String {
        format!("forge:{}", self.id)
    }

    pub fn refresh_keychain_key(&self) -> String {
        format!("forge:{}:refresh", self.id)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default)]
    pub git_name: String,
    #[serde(default)]
    pub git_email: String,
    #[serde(default)]
    pub signing_key: Option<String>,
    #[serde(default)]
    pub default_clone_dir: Option<String>,
    #[serde(default)]
    pub folder_patterns: Vec<String>,
    #[serde(default)]
    pub remote_patterns: Vec<String>,
    #[serde(default)]
    pub open_tabs: Vec<OpenTabState>,
    #[serde(default)]
    pub active_tab: Option<String>,
}

fn default_color() -> String {
    "#2DD4BF".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilesState {
    pub active_profile_id: String,
    pub profiles: Vec<Profile>,
    pub accounts: Vec<ForgeAccount>,
}

impl Default for ProfilesState {
    fn default() -> Self {
        Self {
            active_profile_id: "affluences".into(),
            profiles: vec![
                Profile {
                    id: "affluences".into(),
                    name: "Affluences".into(),
                    color: "#F59E0B".into(),
                    git_name: String::new(),
                    git_email: String::new(),
                    signing_key: None,
                    default_clone_dir: None,
                    folder_patterns: vec!["work".into(), "affluences".into()],
                    remote_patterns: vec!["gitlab.com/affluences".into()],
                    open_tabs: Vec::new(),
                    active_tab: None,
                },
                Profile {
                    id: "shengael".into(),
                    name: "Shengael".into(),
                    color: "#2DD4BF".into(),
                    git_name: String::new(),
                    git_email: String::new(),
                    signing_key: None,
                    default_clone_dir: None,
                    folder_patterns: vec!["personal".into(), "perso".into()],
                    remote_patterns: vec!["github.com/shengael".into()],
                    open_tabs: Vec::new(),
                    active_tab: None,
                },
            ],
            accounts: Vec::new(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ProfileRequest {
    GetState,
    SetActiveProfile {
        id: String,
    },
    SaveProfile {
        profile: Profile,
    },
    DeleteProfile {
        id: String,
    },
    SaveForgeAccount {
        id: Option<String>,
        name: String,
        provider: ForgeKind,
        base_url: String,
        username: Option<String>,
        profile_id: Option<String>,
        token: Option<String>,
    },
    DeleteForgeAccount {
        id: String,
    },
    TestForgeAccount {
        id: String,
    },
    StartOAuthLogin {
        name: String,
        provider: ForgeKind,
        base_url: String,
        client_id: String,
        profile_id: Option<String>,
    },
    PollOAuthLogin {
        session_id: String,
    },
    CancelOAuthLogin {
        session_id: String,
    },
    SearchRemoteRepos {
        account_id: String,
        query: String,
    },
    DiscoverIdentities,
    CheckRepoIdentity {
        repo_path: String,
        profile_id: Option<String>,
    },
    ApplyRepoIdentity {
        repo_path: String,
        name: String,
        email: String,
        signing_key: Option<String>,
    },
    PreviewIncludeIf {
        profile_slug: String,
        gitdir_prefix: String,
        name: String,
        email: String,
        signing_key: Option<String>,
    },
    WriteIncludeIf {
        profile_slug: String,
        gitdir_prefix: String,
        name: String,
        email: String,
        signing_key: Option<String>,
    },
    PreviewSshConfig {
        host_alias: String,
        hostname: String,
        identity_file: String,
    },
    ApplySshConfig {
        host_alias: String,
        hostname: String,
        identity_file: String,
    },
}

impl ProfilesState {
    fn active_state(&self) -> Self {
        let mut state = self.clone();
        state
            .accounts
            .retain(|a| a.profile_id.as_deref() == Some(&self.active_profile_id));
        state
    }

    fn account_owner(&self, requested: Option<String>) -> Result<String, String> {
        if requested
            .as_ref()
            .is_some_and(|id| id != &self.active_profile_id)
        {
            return Err("Le profil actif a changé. Relancez la connexion.".into());
        }
        Ok(self.active_profile_id.clone())
    }

    fn next_account_id(&self, provider: ForgeKind, oauth: bool) -> String {
        let prefix = match provider {
            ForgeKind::GitLab => "gitlab",
            ForgeKind::GitHub => "github",
        };
        let suffix = if oauth { "-oauth" } else { "" };
        let mut n = self.accounts.len() + 1;
        loop {
            let id = format!("{prefix}{suffix}-{n}");
            if !self.accounts.iter().any(|a| a.id == id) {
                return id;
            }
            n += 1;
        }
    }
}

pub struct ProfileManager {
    state: RwLock<ProfilesState>,
    oauth: OAuthManager,
}

impl Default for ProfileManager {
    fn default() -> Self {
        Self::load()
    }
}

fn profiles_file() -> Option<PathBuf> {
    config_dir().map(|dir| dir.join("profiles.json"))
}

impl ProfileManager {
    pub fn load() -> Self {
        let mut state = profiles_file()
            .and_then(|p| fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<ProfilesState>(&raw).ok())
            .unwrap_or_default();
        for acc in &mut state.accounts {
            acc.profile_id
                .get_or_insert_with(|| state.active_profile_id.clone());
            acc.has_token = KeychainStore::has_secret(&acc.keychain_key());
        }
        Self {
            state: RwLock::new(state),
            oauth: OAuthManager::default(),
        }
    }

    pub fn state(&self) -> ProfilesState {
        self.state
            .read()
            .map(|s| s.active_state())
            .unwrap_or_default()
    }

    pub fn accounts(&self) -> Vec<ForgeAccount> {
        self.state().accounts
    }

    fn persist(&self, state: &ProfilesState) -> Result<(), String> {
        let Some(path) = profiles_file() else {
            return Ok(());
        };
        crate::persistence::write_json(&path, state)
    }

    pub fn match_profile_for_repo<'a>(
        state: &'a ProfilesState,
        repo_path: &Path,
        explicit_id: Option<&str>,
    ) -> Option<&'a Profile> {
        let path_lower = repo_path.to_string_lossy().to_ascii_lowercase();
        let remote_lower = repo_origin_url(repo_path)
            .map(|u| u.to_ascii_lowercase())
            .unwrap_or_default();

        // 1. Prefer explicit remote pattern match
        for profile in &state.profiles {
            if profile.remote_patterns.iter().any(|pat| {
                !pat.trim().is_empty() && remote_lower.contains(&pat.to_ascii_lowercase())
            }) {
                return Some(profile);
            }
        }
        // 2. Folder pattern match
        for profile in &state.profiles {
            if profile
                .folder_patterns
                .iter()
                .any(|pat| !pat.trim().is_empty() && path_lower.contains(&pat.to_ascii_lowercase()))
            {
                return Some(profile);
            }
        }
        // 3. Fallback to explicit or active profile
        let wanted = explicit_id.unwrap_or(&state.active_profile_id);
        state.profiles.iter().find(|p| p.id == wanted)
    }

    pub fn handle(&self, request: ProfileRequest) -> Result<serde_json::Value, String> {
        let value = match request {
            ProfileRequest::GetState => serde_json::to_value(self.state()),
            ProfileRequest::SetActiveProfile { id } => {
                let mut state = self.state.write().map_err(|e| e.to_string())?;
                if !state.profiles.iter().any(|p| p.id == id) {
                    return Err("Profil introuvable.".into());
                }
                let mut next = state.clone();
                next.active_profile_id = id;
                self.persist(&next)?;
                *state = next;
                serde_json::to_value(state.active_state())
            }
            ProfileRequest::SaveProfile { mut profile } => {
                profile.name = profile.name.trim().to_owned();
                if profile.name.is_empty() {
                    return Err("Le nom du profil est obligatoire.".into());
                }
                if profile.id.trim().is_empty() {
                    profile.id = profile
                        .name
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric())
                        .collect::<String>()
                        .to_ascii_lowercase();
                    if profile.id.is_empty() {
                        profile.id = "profile".into();
                    }
                }
                let mut state = self.state.write().map_err(|e| e.to_string())?;
                if let Some(existing) = state.profiles.iter_mut().find(|p| p.id == profile.id) {
                    *existing = profile;
                } else {
                    state.profiles.push(profile);
                }
                self.persist(&state)?;
                serde_json::to_value(state.active_state())
            }
            ProfileRequest::DeleteProfile { id } => {
                let mut state = self.state.write().map_err(|e| e.to_string())?;
                if state.profiles.len() <= 1 {
                    return Err("Au moins un profil doit rester configuré.".into());
                }
                if state.active_profile_id == id {
                    return Err("Activez un autre profil avant de supprimer celui-ci.".into());
                }
                if state
                    .accounts
                    .iter()
                    .any(|a| a.profile_id.as_deref() == Some(&id))
                {
                    return Err("Déconnectez les comptes du profil avant de le supprimer.".into());
                }
                state.profiles.retain(|p| p.id != id);
                self.persist(&state)?;
                serde_json::to_value(state.active_state())
            }
            ProfileRequest::SaveForgeAccount {
                id,
                name,
                provider,
                base_url,
                username,
                profile_id,
                token,
            } => {
                let clean_name = name.trim();
                let clean_url = base_url.trim();
                if clean_name.is_empty() || clean_url.is_empty() {
                    return Err("Nom du compte et URL de la forge requis.".into());
                }
                let mut state = self.state.write().map_err(|e| e.to_string())?;
                let profile_id = Some(state.account_owner(profile_id)?);
                let account_id = id
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| state.next_account_id(provider, false));
                if state
                    .accounts
                    .iter()
                    .any(|a| a.id == account_id && a.profile_id != profile_id)
                {
                    return Err("Ce compte appartient à un autre profil.".into());
                }
                let key = format!("forge:{account_id}");
                if let Some(tok) = token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    KeychainStore::set_secret(&key, tok)?;
                }
                let has_token = KeychainStore::has_secret(&key);
                let account = ForgeAccount {
                    id: account_id.clone(),
                    name: clean_name.to_owned(),
                    provider,
                    base_url: clean_url.to_owned(),
                    username,
                    profile_id,
                    has_token,
                    auth_mode: AuthMode::Pat,
                    oauth_client_id: None,
                    token_expires_at: None,
                };
                if let Some(existing) = state.accounts.iter_mut().find(|a| a.id == account_id) {
                    *existing = account;
                } else {
                    state.accounts.push(account);
                }
                self.persist(&state)?;
                serde_json::to_value(state.active_state())
            }
            ProfileRequest::DeleteForgeAccount { id } => {
                let mut state = self.state.write().map_err(|e| e.to_string())?;
                if !state
                    .accounts
                    .iter()
                    .any(|a| a.id == id && a.profile_id.as_ref() == Some(&state.active_profile_id))
                {
                    return Err("Compte introuvable dans ce profil.".into());
                }
                let _ = KeychainStore::delete_secret(&format!("forge:{id}"));
                let _ = KeychainStore::delete_secret(&format!("forge:{id}:refresh"));
                state.accounts.retain(|a| a.id != id);
                self.persist(&state)?;
                serde_json::to_value(state.active_state())
            }
            ProfileRequest::TestForgeAccount { id } => {
                let account = self
                    .state()
                    .accounts
                    .into_iter()
                    .find(|a| a.id == id)
                    .ok_or("Compte forge introuvable.")?;
                let user: ForgeUser = provider_for(&account)?.current_user()?;
                // Save discovered username on the account
                if let Ok(mut state) = self.state.write()
                    && let Some(acc) = state.accounts.iter_mut().find(|a| a.id == id)
                {
                    acc.username = Some(user.username.clone());
                    let _ = self.persist(&state);
                }
                serde_json::to_value(user)
            }
            ProfileRequest::StartOAuthLogin {
                name,
                provider,
                base_url,
                client_id,
                profile_id,
            } => {
                let profile_id = Some(self.state().account_owner(profile_id)?);
                let started = match provider {
                    ForgeKind::GitLab => self
                        .oauth
                        .start_gitlab_pkce(name, base_url, client_id, profile_id)?,
                    ForgeKind::GitHub => self
                        .oauth
                        .start_github_device(name, base_url, client_id, profile_id)?,
                };
                serde_json::to_value(started)
            }
            ProfileRequest::PollOAuthLogin { session_id } => match self.oauth.poll(&session_id)? {
                OAuthJobStatus::Pending => serde_json::to_value(serde_json::json!({
                    "status": "pending"
                })),
                OAuthJobStatus::Failed(error) => serde_json::to_value(serde_json::json!({
                    "status": "error",
                    "error": error
                })),
                OAuthJobStatus::Completed(done) => {
                    let mut state = self.state.write().map_err(|e| e.to_string())?;
                    let account_id = state.next_account_id(done.provider, true);
                    let mut account = ForgeAccount {
                        id: account_id.clone(),
                        name: done.name,
                        provider: done.provider,
                        base_url: done.base_url,
                        username: None,
                        profile_id: Some(state.account_owner(done.profile_id)?),
                        has_token: true,
                        auth_mode: AuthMode::OAuth,
                        oauth_client_id: Some(done.client_id),
                        token_expires_at: done.token.expires_at,
                    };
                    KeychainStore::set_secret(&account.keychain_key(), &done.token.access_token)?;
                    if let Some(refresh) = done.token.refresh_token.as_deref() {
                        KeychainStore::set_secret(&account.refresh_keychain_key(), refresh)?;
                    }
                    if let Ok(user) = provider_for(&account).and_then(|p| p.current_user()) {
                        account.username = Some(user.username);
                    }
                    state.accounts.push(account.clone());
                    self.persist(&state)?;
                    serde_json::to_value(serde_json::json!({
                        "status": "completed",
                        "account": account,
                        "state": state.active_state()
                    }))
                }
            },
            ProfileRequest::CancelOAuthLogin { session_id } => {
                self.oauth.cancel(&session_id);
                serde_json::to_value(true)
            }
            ProfileRequest::SearchRemoteRepos { account_id, query } => {
                let account = self
                    .state()
                    .accounts
                    .into_iter()
                    .find(|a| a.id == account_id)
                    .ok_or("Compte forge introuvable.")?;
                let repos: Vec<ForgeRepo> = provider_for(&account)?.search_repos(&query)?;
                serde_json::to_value(repos)
            }
            ProfileRequest::DiscoverIdentities => serde_json::to_value(discover_git_identities()?),
            ProfileRequest::CheckRepoIdentity {
                repo_path,
                profile_id,
            } => {
                let state = self.state();
                let path = Path::new(&repo_path);
                let matched = Self::match_profile_for_repo(&state, path, profile_id.as_deref());
                let check = check_repo_identity(
                    path,
                    matched.map(|p| p.id.as_str()),
                    matched.map(|p| p.name.as_str()),
                    matched.map(|p| p.git_name.as_str()),
                    matched.map(|p| p.git_email.as_str()),
                );
                serde_json::to_value(check)
            }
            ProfileRequest::ApplyRepoIdentity {
                repo_path,
                name,
                email,
                signing_key,
            } => {
                apply_identity_to_repo(
                    Path::new(&repo_path),
                    &name,
                    &email,
                    signing_key.as_deref(),
                )?;
                serde_json::to_value(true)
            }
            ProfileRequest::PreviewIncludeIf {
                profile_slug,
                gitdir_prefix,
                name,
                email,
                signing_key,
            } => serde_json::to_value(preview_include_if(
                &profile_slug,
                &gitdir_prefix,
                &name,
                &email,
                signing_key.as_deref(),
            )?),
            ProfileRequest::WriteIncludeIf {
                profile_slug,
                gitdir_prefix,
                name,
                email,
                signing_key,
            } => serde_json::to_value(write_include_if(
                &profile_slug,
                &gitdir_prefix,
                &name,
                &email,
                signing_key.as_deref(),
            )?),
            ProfileRequest::PreviewSshConfig {
                host_alias,
                hostname,
                identity_file,
            } => serde_json::to_value(preview_ssh_config(&host_alias, &hostname, &identity_file)?),
            ProfileRequest::ApplySshConfig {
                host_alias,
                hostname,
                identity_file,
            } => serde_json::to_value(apply_ssh_config(&host_alias, &hostname, &identity_file)?),
        };
        value.map_err(|e| e.to_string())
    }
}
