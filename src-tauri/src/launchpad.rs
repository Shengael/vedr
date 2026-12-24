use crate::activity::run_git_logged;
use crate::conflicts::{MergePreview, merge_tree_preview};
use crate::forge::{
    CiState, CreateMrParams, ForgeIssue, ForgeMergeRequest, MergeMethod, auth_env_for_url,
    match_remote_to_forge, normalize_base_url, provider_for,
};
use crate::identity::repo_origin_url;
use crate::profiles::{ForgeAccount, ForgeKind, ProfileManager};
use crate::workspace::{RepoSummary, WorkspaceManager, config_dir};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchpadGroups {
    pub ready_to_merge: Vec<ForgeMergeRequest>,
    pub failing_ci: Vec<ForgeMergeRequest>,
    pub needs_my_review: Vec<ForgeMergeRequest>,
    pub unassigned_reviewers: Vec<ForgeMergeRequest>,
    pub waiting_for_review: Vec<ForgeMergeRequest>,
    pub draft: Vec<ForgeMergeRequest>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchpadNotification {
    pub id: String,
    pub kind: String, // "new_mr" | "updated_mr" | "ready_to_merge"
    pub mr_id: String,
    pub title: String,
    pub subtitle: String,
    pub project_name: String,
    pub reference: String,
    pub web_url: String,
    pub timestamp: u64,
    pub read: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedTarget {
    pub path: String,
    pub kind: String, // "group" | "project"
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchpadFeed {
    pub groups: LaunchpadGroups,
    pub watched_mrs: Vec<ForgeMergeRequest>,
    pub watched_projects: Vec<String>,
    pub suggested_projects: Vec<String>,
    pub suggested_targets: Vec<WatchedTarget>,
    pub all_mrs: Vec<ForgeMergeRequest>,
    pub snoozed_mrs: Vec<ForgeMergeRequest>,
    pub issues: Vec<ForgeIssue>,
    pub wips: Vec<RepoSummary>,
    pub notifications: Vec<String>,
    pub in_app_notifications: Vec<LaunchpadNotification>,
    pub unread_notifications: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoForgeOverview {
    pub connected: bool,
    pub account_id: Option<String>,
    pub provider: Option<ForgeKind>,
    pub project_path: Option<String>,
    pub web_url: Option<String>,
    pub merge_requests: Vec<ForgeMergeRequest>,
    pub issues: Vec<ForgeIssue>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MrPrPreview {
    pub source_branch: String,
    pub target_branch: String,
    pub template_body: String,
    pub template_source: Option<String>,
    pub commits: Vec<(String, String)>,
    pub diffstat: String,
    pub merge_preview: MergePreview,
    pub unpushed_commits: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MrPrComparison {
    pub from: String,
    pub to: String,
    pub reference: String,
    pub title: String,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LaunchpadRequest {
    GetFeed {
        profile_id: Option<String>,
        workspace_id: Option<String>,
        forge: Option<String>,
        label: Option<String>,
        query: Option<String>,
    },
    Snooze {
        id: String,
    },
    Unsnooze {
        id: String,
    },
    AddWatchedProject {
        project_path: String,
    },
    RemoveWatchedProject {
        project_path: String,
    },
    FetchWatchedTarget {
        target: String,
        profile_id: Option<String>,
        forge: Option<String>,
    },
    MarkNotificationsRead,
    ClearNotifications,
    MergeMr {
        account_id: String,
        project_path: String,
        number: u64,
        method: MergeMethod,
    },
    RepoForgeOverview {
        repo_path: String,
    },
    MrPrPreview {
        repo_path: String,
        source_branch: String,
        target_branch: String,
    },
    CreateMrPr {
        repo_path: String,
        account_id: String,
        params: CreateMrParams,
        #[serde(default)]
        auto_push: bool,
    },
    PrepareMrPrComparison {
        repo_path: String,
        provider: ForgeKind,
        number: u64,
        source_branch: String,
        target_branch: String,
        reference: String,
        title: String,
    },
    CheckoutMrPr {
        repo_path: String,
        provider: ForgeKind,
        number: u64,
        source_branch: String,
    },
    BuildForgeUrl {
        repo_path: String,
        remote: Option<String>,
        kind: String, // "commit" | "branch" | "tag" | "mr"
        target: String,
    },
    OpenExternalUrl {
        url: String,
    },
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LaunchpadPersisted {
    #[serde(default)]
    snoozed_ids: Vec<String>,
    #[serde(default)]
    watched_projects: Vec<String>,
}

#[derive(Debug, Clone)]
struct MrSnapshot {
    updated_at: String,
    ci_state: CiState,
    approved: bool,
    draft: bool,
}

pub struct LaunchpadManager {
    persist_lock: Mutex<()>,
    snoozed: Mutex<HashSet<String>>,
    watched_projects: Mutex<Vec<String>>,
    last_ready: Mutex<HashSet<String>>,
    seen_mrs: Mutex<HashMap<String, MrSnapshot>>,
    has_baseline: AtomicBool,
    in_app_notifications: Mutex<Vec<LaunchpadNotification>>,
}

impl Default for LaunchpadManager {
    fn default() -> Self {
        Self::load()
    }
}

fn state_path() -> Option<PathBuf> {
    config_dir().map(|d| d.join("launchpad-state.json"))
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn normalize_project_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let (prefix, rest) = if let Some(g) = trimmed.strip_prefix("group:") {
        ("group:", g.trim())
    } else if let Some(p) = trimmed.strip_prefix("project:") {
        ("", p.trim())
    } else {
        ("", trimmed)
    };
    let rest = rest.trim_end_matches('/').trim_end_matches(".git");
    let clean = if let Ok(parsed) = url::Url::parse(rest) {
        parsed
            .path()
            .trim_start_matches('/')
            .trim_end_matches('/')
            .to_owned()
    } else if let Some((_, right)) = rest.split_once(':')
        && rest.contains('@')
    {
        right
            .trim_start_matches('/')
            .trim_end_matches('/')
            .to_owned()
    } else {
        rest.trim_start_matches('/').to_owned()
    };
    format!("{prefix}{clean}")
}

fn strip_target_prefix(entry: &str) -> (&str, bool) {
    if let Some(group) = entry.strip_prefix("group:") {
        (group, true)
    } else if let Some(proj) = entry.strip_prefix("project:") {
        (proj, false)
    } else {
        (entry, false)
    }
}

fn filter_active_accounts(
    accounts: Vec<ForgeAccount>,
    profile_id: Option<&str>,
    forge_filter: Option<&str>,
) -> Vec<ForgeAccount> {
    accounts
        .into_iter()
        .filter(|acc| {
            if let Some(pid) = profile_id
                && !pid.is_empty()
                && acc.profile_id.as_deref().is_some_and(|ap| ap != pid)
            {
                return false;
            }
            if let Some(f) = forge_filter
                && !f.is_empty()
                && f != "all"
            {
                let kind_str = match acc.provider {
                    ForgeKind::GitLab => "gitlab",
                    ForgeKind::GitHub => "github",
                };
                if kind_str != f {
                    return false;
                }
            }
            acc.has_token
        })
        .collect()
}

fn fetch_watched_entry_mrs(
    acc: &ForgeAccount,
    entry: &str,
    known_groups: &HashSet<String>,
) -> Result<Vec<ForgeMergeRequest>, String> {
    let client = provider_for(acc)?;
    let (clean, explicit_group) = strip_target_prefix(entry);
    let is_known_group = explicit_group
        || !clean.contains('/')
        || known_groups.contains(&clean.to_ascii_lowercase());
    if is_known_group {
        return client.list_group_merge_requests(clean);
    }
    match client.list_merge_requests(Some(clean)) {
        Ok(mrs) => Ok(mrs),
        Err(err) if err.contains("HTTP 404") => client.list_group_merge_requests(clean),
        Err(err) => Err(err),
    }
}

impl LaunchpadManager {
    pub fn load() -> Self {
        let persisted = state_path()
            .and_then(|p| fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<LaunchpadPersisted>(&raw).ok())
            .unwrap_or_default();
        Self {
            persist_lock: Mutex::new(()),
            snoozed: Mutex::new(persisted.snoozed_ids.into_iter().collect()),
            watched_projects: Mutex::new(persisted.watched_projects),
            last_ready: Mutex::new(HashSet::new()),
            seen_mrs: Mutex::new(HashMap::new()),
            has_baseline: AtomicBool::new(false),
            in_app_notifications: Mutex::new(Vec::new()),
        }
    }

    pub(crate) fn reset_activity(&self) {
        if let Ok(mut notifications) = self.in_app_notifications.lock() {
            notifications.clear();
        }
        if let Ok(mut seen) = self.seen_mrs.lock() {
            seen.clear();
        }
        if let Ok(mut ready) = self.last_ready.lock() {
            ready.clear();
        }
        self.has_baseline.store(false, Ordering::SeqCst);
    }

    fn persist(&self) {
        let Some(path) = state_path() else {
            return;
        };
        let Ok(_persist) = self.persist_lock.lock() else {
            return;
        };
        let snoozed_ids = self
            .snoozed
            .lock()
            .map(|g| g.iter().cloned().collect())
            .unwrap_or_default();
        let watched_projects = self
            .watched_projects
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let data = LaunchpadPersisted {
            snoozed_ids,
            watched_projects,
        };
        let _ = crate::persistence::write_json(&path, &data);
    }

    fn record_mr_activity(&self, mrs: &[ForgeMergeRequest]) {
        let Ok(mut seen) = self.seen_mrs.lock() else {
            return;
        };
        let had_baseline = self.has_baseline.swap(true, Ordering::SeqCst);
        let now = now_unix();
        let mut fresh: Vec<LaunchpadNotification> = Vec::new();

        for mr in mrs {
            let snap = MrSnapshot {
                updated_at: mr.updated_at.clone(),
                ci_state: mr.ci_state.clone(),
                approved: mr.approved,
                draft: mr.draft,
            };
            if let Some(prev) = seen.get(&mr.id) {
                if had_baseline {
                    let mut reasons = Vec::new();
                    if prev.ci_state != snap.ci_state {
                        reasons.push(match snap.ci_state {
                            CiState::Success => "CI ✓",
                            CiState::Failed => "CI ✗",
                            CiState::Running => "CI en cours",
                            CiState::Pending => "CI en attente",
                            CiState::None => "CI mise à jour",
                        });
                    }
                    if !prev.approved && snap.approved {
                        reasons.push("Approuvée");
                    }
                    if prev.draft && !snap.draft {
                        reasons.push("Prête pour review");
                    }
                    if prev.updated_at != snap.updated_at && reasons.is_empty() {
                        reasons.push("Mise à jour");
                    }
                    if !reasons.is_empty() {
                        fresh.push(LaunchpadNotification {
                            id: format!("upd:{}:{}:{}", mr.id, mr.updated_at, now),
                            kind: "updated_mr".into(),
                            mr_id: mr.id.clone(),
                            title: format!("{}{} — {}", mr.project_name, mr.reference, mr.title),
                            subtitle: format!("{} · @{}", reasons.join(" · "), mr.author),
                            project_name: mr.project_name.clone(),
                            reference: mr.reference.clone(),
                            web_url: mr.web_url.clone(),
                            timestamp: now,
                            read: false,
                        });
                    }
                }
            } else if had_baseline {
                fresh.push(LaunchpadNotification {
                    id: format!("new:{}:{}", mr.id, now),
                    kind: "new_mr".into(),
                    mr_id: mr.id.clone(),
                    title: format!("{}{} — {}", mr.project_name, mr.reference, mr.title),
                    subtitle: format!("Nouvelle MR · @{}", mr.author),
                    project_name: mr.project_name.clone(),
                    reference: mr.reference.clone(),
                    web_url: mr.web_url.clone(),
                    timestamp: now,
                    read: false,
                });
            }
            seen.insert(mr.id.clone(), snap);
        }

        if !fresh.is_empty()
            && let Ok(mut list) = self.in_app_notifications.lock()
        {
            for item in fresh.into_iter().rev() {
                list.insert(0, item);
            }
            list.truncate(30);
        }
    }

    pub fn handle(
        &self,
        request: LaunchpadRequest,
        profiles: &ProfileManager,
        workspace: &WorkspaceManager,
    ) -> Result<serde_json::Value, String> {
        let value = match request {
            LaunchpadRequest::Snooze { id } => {
                if let Ok(mut g) = self.snoozed.lock() {
                    g.insert(id);
                }
                self.persist();
                serde_json::to_value(true)
            }
            LaunchpadRequest::Unsnooze { id } => {
                if let Ok(mut g) = self.snoozed.lock() {
                    g.remove(&id);
                }
                self.persist();
                serde_json::to_value(true)
            }
            LaunchpadRequest::AddWatchedProject { project_path } => {
                let clean = normalize_project_path(&project_path);
                let (bare, _) = strip_target_prefix(&clean);
                if bare.is_empty() {
                    return Err(
                        "Indiquez un groupe ou projet valide (ex. affluences/affluences-services)."
                            .into(),
                    );
                }
                if let Ok(mut g) = self.watched_projects.lock()
                    && !g
                        .iter()
                        .any(|p| strip_target_prefix(p).0.eq_ignore_ascii_case(bare))
                {
                    g.push(clean);
                }
                self.persist();
                let list = self
                    .watched_projects
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                serde_json::to_value(list)
            }
            LaunchpadRequest::RemoveWatchedProject { project_path } => {
                let clean = normalize_project_path(&project_path);
                let (bare, _) = strip_target_prefix(&clean);
                if let Ok(mut g) = self.watched_projects.lock() {
                    g.retain(|p| !strip_target_prefix(p).0.eq_ignore_ascii_case(bare));
                }
                self.persist();
                let list = self
                    .watched_projects
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                serde_json::to_value(list)
            }
            LaunchpadRequest::FetchWatchedTarget {
                target,
                profile_id,
                forge,
            } => {
                let clean = normalize_project_path(&target);
                let active_accounts = filter_active_accounts(
                    profiles.accounts(),
                    profile_id.as_deref(),
                    forge.as_deref(),
                );
                if active_accounts.is_empty() {
                    return serde_json::to_value(serde_json::json!({
                        "target": clean,
                        "mrs": [],
                        "inAppNotifications": self.in_app_notifications.lock().map(|g| g.clone()).unwrap_or_default(),
                        "unreadNotifications": 0
                    }))
                    .map_err(|e| e.to_string());
                }
                let empty_groups = HashSet::new();
                let mut mrs: Vec<ForgeMergeRequest> = Vec::new();
                let mut seen_ids: HashSet<String> = HashSet::new();
                let mut last_err: Option<String> = None;
                let mut any_ok = false;
                for acc in &active_accounts {
                    match fetch_watched_entry_mrs(acc, &clean, &empty_groups) {
                        Ok(list) => {
                            any_ok = true;
                            for mr in list {
                                if seen_ids.insert(mr.id.clone()) {
                                    mrs.push(mr);
                                }
                            }
                        }
                        Err(e) => last_err = Some(e),
                    }
                }
                if !any_ok && let Some(err) = last_err {
                    return Err(err);
                }
                self.record_mr_activity(&mrs);
                let notifs = self
                    .in_app_notifications
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                let unread = notifs.iter().filter(|n| !n.read).count();
                serde_json::to_value(serde_json::json!({
                    "target": clean,
                    "mrs": mrs,
                    "inAppNotifications": notifs,
                    "unreadNotifications": unread
                }))
            }
            LaunchpadRequest::MarkNotificationsRead => {
                if let Ok(mut list) = self.in_app_notifications.lock() {
                    for item in list.iter_mut() {
                        item.read = true;
                    }
                }
                serde_json::to_value(true)
            }
            LaunchpadRequest::ClearNotifications => {
                if let Ok(mut list) = self.in_app_notifications.lock() {
                    list.clear();
                }
                serde_json::to_value(true)
            }
            LaunchpadRequest::OpenExternalUrl { url } => {
                open_external_http_url(&url)?;
                serde_json::to_value(true)
            }
            LaunchpadRequest::MergeMr {
                account_id,
                project_path,
                number,
                method,
            } => {
                let account = find_account(profiles, &account_id)?;
                let msg = provider_for(&account)?.merge_request(&project_path, number, method)?;
                serde_json::to_value(msg)
            }
            LaunchpadRequest::GetFeed {
                profile_id,
                workspace_id,
                forge,
                label,
                query,
            } => {
                let feed = self.build_feed(
                    profiles,
                    workspace,
                    profile_id.as_deref(),
                    workspace_id.as_deref(),
                    forge.as_deref(),
                    label.as_deref(),
                    query.as_deref(),
                );
                serde_json::to_value(feed)
            }
            LaunchpadRequest::RepoForgeOverview { repo_path } => {
                serde_json::to_value(repo_forge_overview(Path::new(&repo_path), profiles))
            }
            LaunchpadRequest::MrPrPreview {
                repo_path,
                source_branch,
                target_branch,
            } => serde_json::to_value(mr_pr_preview(
                Path::new(&repo_path),
                &source_branch,
                &target_branch,
            )?),
            LaunchpadRequest::CreateMrPr {
                repo_path,
                account_id,
                params,
                auto_push,
            } => {
                let account = find_account(profiles, &account_id)?;
                let root = Path::new(&repo_path);
                if auto_push {
                    let url = repo_origin_url(root).unwrap_or_default();
                    let auth_env = auth_env_for_url(&url, &profiles.accounts());
                    let (entry, _) = run_git_logged(
                        root,
                        &["push", "--set-upstream", "origin", &params.source_branch],
                        &auth_env,
                    )?;
                    if !entry.ok {
                        return Err(format!("Auto-push échoué : {}", entry.stderr.trim()));
                    }
                }
                let created = provider_for(&account)?.create_merge_request(&params)?;
                serde_json::to_value(created)
            }
            LaunchpadRequest::PrepareMrPrComparison {
                repo_path,
                provider,
                number,
                source_branch,
                target_branch,
                reference,
                title,
            } => serde_json::to_value(prepare_mr_pr_comparison(
                Path::new(&repo_path),
                provider,
                number,
                &source_branch,
                &target_branch,
                &reference,
                &title,
                &profiles.accounts(),
            )?),
            LaunchpadRequest::CheckoutMrPr {
                repo_path,
                provider,
                number,
                source_branch,
            } => serde_json::to_value(checkout_mr_pr(
                Path::new(&repo_path),
                provider,
                number,
                &source_branch,
                &profiles.accounts(),
            )?),
            LaunchpadRequest::BuildForgeUrl {
                repo_path,
                remote,
                kind,
                target,
            } => serde_json::to_value(build_remote_url(
                Path::new(&repo_path),
                remote.as_deref().unwrap_or("origin"),
                &kind,
                &target,
            )?),
        };
        value.map_err(|e| e.to_string())
    }

    #[allow(clippy::too_many_arguments)]
    fn build_feed(
        &self,
        profiles: &ProfileManager,
        workspace: &WorkspaceManager,
        profile_id: Option<&str>,
        workspace_id: Option<&str>,
        forge_filter: Option<&str>,
        label_filter: Option<&str>,
        query: Option<&str>,
    ) -> LaunchpadFeed {
        let active_accounts = filter_active_accounts(profiles.accounts(), profile_id, forge_filter);

        // Discover local Workspace & recent repos using the parallel, TTL-cached IndicatorUpdater
        // so Launchpad stays fast even with 80+ local repositories.
        let ws_state = workspace.state();
        let mut repo_paths: Vec<PathBuf> = Vec::new();
        let mut seen_paths = HashSet::new();
        let mut add_path = |p: &Path| {
            let s = p.to_string_lossy().into_owned();
            if seen_paths.insert(s) {
                repo_paths.push(p.to_path_buf());
            }
        };
        let specific_ws = workspace_id
            .map(str::trim)
            .filter(|w| !w.is_empty() && *w != "all");
        for ws in &ws_state.workspaces {
            if let Some(wanted) = specific_ws
                && ws.id != wanted
            {
                continue;
            }
            if let Some(root) = ws.root_path.as_deref()
                && let Ok(found) = crate::workspace::scan_directory_repos(Path::new(root), 4)
            {
                for p in found {
                    add_path(&p);
                }
            }
            for explicit in &ws.repo_paths {
                add_path(Path::new(explicit));
            }
        }
        drop(add_path);
        if repo_paths.is_empty() {
            for recent in &ws_state.recents {
                if seen_paths.insert(recent.clone()) {
                    repo_paths.push(PathBuf::from(recent));
                }
            }
        }

        let fav_set: HashSet<String> = ws_state.favorites.iter().cloned().collect();
        let empty_open: HashSet<String> = HashSet::new();
        let summaries = workspace.updater().refresh_batch(
            &repo_paths.iter().take(120).cloned().collect::<Vec<_>>(),
            true,
            false,
            &fav_set,
            &empty_open,
            &ws_state.last_opened,
        );

        let mut project_to_account: HashMap<String, ForgeAccount> = HashMap::new();
        let mut group_counts: HashMap<String, (String, usize)> = HashMap::new();
        let mut suggested_set: HashSet<String> = HashSet::new();
        let mut suggested_projects: Vec<String> = Vec::new();

        for summary in &summaries {
            if let Some(url) = summary.remote_url.as_deref()
                && let Some((acc, proj_path)) = match_remote_to_forge(url, &active_accounts)
            {
                let key = proj_path.to_ascii_lowercase();
                project_to_account
                    .entry(key.clone())
                    .or_insert_with(|| acc.clone());
                if suggested_set.insert(key) {
                    suggested_projects.push(proj_path.clone());
                    // Register every parent group prefix (e.g. "affluences", "affluences/affluences-services")
                    let parts: Vec<&str> = proj_path.split('/').collect();
                    for depth in 1..parts.len() {
                        let grp = parts[..depth].join("/");
                        let gkey = grp.to_ascii_lowercase();
                        project_to_account
                            .entry(gkey.clone())
                            .or_insert_with(|| acc.clone());
                        let entry = group_counts.entry(gkey).or_insert((grp, 0));
                        entry.1 += 1;
                    }
                }
            }
        }
        suggested_projects.sort_by_key(|a| a.to_ascii_lowercase());
        let known_groups: HashSet<String> = group_counts.keys().cloned().collect();

        // 1. Priority MRs: authored by me, assigned to me, or awaiting my review
        let mut my_mrs = Vec::new();
        let mut my_mr_ids: HashSet<String> = HashSet::new();
        let mut issues = Vec::new();
        let mut errors = Vec::new();
        let mut usernames: HashSet<String> = HashSet::new();

        for acc in &active_accounts {
            if let Some(u) = acc.username.as_deref() {
                usernames.insert(u.to_ascii_lowercase());
            }
            match provider_for(acc) {
                Ok(client) => {
                    match client.list_merge_requests(None) {
                        Ok(mrs) => {
                            for mr in mrs {
                                if my_mr_ids.insert(mr.id.clone()) {
                                    my_mrs.push(mr);
                                }
                            }
                        }
                        Err(err) => errors.push(format!("{} (MR/PR) : {err}", acc.name)),
                    }
                    match client.list_issues(None) {
                        Ok(mut iss) => issues.append(&mut iss),
                        Err(err) => errors.push(format!("{} (Issues) : {err}", acc.name)),
                    }
                }
                Err(err) => errors.push(err),
            }
        }

        // 2. Whitelisted groups & projects MRs (fetched concurrently!)
        let watched_projects = self
            .watched_projects
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let mut watched_mrs = Vec::new();
        let mut watched_mr_ids: HashSet<String> = HashSet::new();
        if !watched_projects.is_empty() && !active_accounts.is_empty() {
            let targets: Vec<(String, ForgeAccount)> = watched_projects
                .iter()
                .take(25)
                .filter_map(|entry| {
                    let (bare, _) = strip_target_prefix(entry);
                    let key = bare.to_ascii_lowercase();
                    let acc = project_to_account
                        .get(&key)
                        .or_else(|| active_accounts.first())?;
                    Some((entry.clone(), acc.clone()))
                })
                .collect();

            let fetched: Vec<(String, Result<Vec<ForgeMergeRequest>, String>)> =
                std::thread::scope(|s| {
                    let handles: Vec<_> = targets
                        .iter()
                        .map(|(entry, acc)| {
                            s.spawn(|| {
                                (
                                    entry.clone(),
                                    fetch_watched_entry_mrs(acc, entry, &known_groups),
                                )
                            })
                        })
                        .collect();
                    handles
                        .into_iter()
                        .map(|h| {
                            h.join()
                                .unwrap_or_else(|_| ("".into(), Err("Thread interrompu.".into())))
                        })
                        .collect()
                });

            for (entry, outcome) in fetched {
                match outcome {
                    Ok(mrs) => {
                        for mr in mrs {
                            if !my_mr_ids.contains(&mr.id) && watched_mr_ids.insert(mr.id.clone()) {
                                watched_mrs.push(mr);
                            }
                        }
                    }
                    Err(err) => {
                        errors.push(format!("{} (Suivi) : {err}", strip_target_prefix(&entry).0))
                    }
                }
            }
            watched_mrs.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        }

        // Track new & updated MRs across personal + whitelisted projects for lightweight in-app notifications
        let mut track_all = Vec::with_capacity(my_mrs.len() + watched_mrs.len());
        track_all.extend(my_mrs.iter().cloned());
        track_all.extend(watched_mrs.iter().cloned());
        if profile_id.is_none_or(|id| id == profiles.state().active_profile_id) {
            self.record_mr_activity(&track_all);
        }

        // If a specific workspace is selected, scope MRs to projects belonging to that workspace
        if specific_ws.is_some() && !project_to_account.is_empty() {
            my_mrs.retain(|mr| {
                project_to_account.contains_key(&mr.project_path.to_ascii_lowercase())
            });
            watched_mrs.retain(|mr| {
                project_to_account.contains_key(&mr.project_path.to_ascii_lowercase())
            });
        }

        // Apply text & label filters
        let q = query.unwrap_or("").trim().to_ascii_lowercase();
        let lbl = label_filter.unwrap_or("").trim().to_ascii_lowercase();
        let matches_filters = |mr: &ForgeMergeRequest| {
            let match_q = q.is_empty()
                || mr.title.to_ascii_lowercase().contains(&q)
                || mr.project_path.to_ascii_lowercase().contains(&q)
                || mr.reference.to_ascii_lowercase().contains(&q)
                || mr.source_branch.to_ascii_lowercase().contains(&q)
                || mr.author.to_ascii_lowercase().contains(&q);
            let match_lbl = lbl.is_empty()
                || mr
                    .labels
                    .iter()
                    .any(|l| l.to_ascii_lowercase().contains(&lbl));
            match_q && match_lbl
        };
        my_mrs.retain(&matches_filters);
        watched_mrs.retain(&matches_filters);

        let snoozed_set = self.snoozed.lock().map(|g| g.clone()).unwrap_or_default();
        let mut snoozed_mrs = Vec::new();
        let mut active_my_mrs = Vec::new();
        for mr in my_mrs.iter().cloned() {
            if snoozed_set.contains(&mr.id) {
                snoozed_mrs.push(mr);
            } else {
                active_my_mrs.push(mr);
            }
        }
        let mut active_watched_mrs = Vec::new();
        for mr in watched_mrs.iter().cloned() {
            if snoozed_set.contains(&mr.id) {
                snoozed_mrs.push(mr);
            } else {
                active_watched_mrs.push(mr);
            }
        }

        let groups = classify_merge_requests(active_my_mrs, &usernames);

        // Compute status-bar notifications for newly ready-to-merge MRs
        let mut notifications = Vec::new();
        if let Ok(mut prev) = self.last_ready.lock() {
            for mr in &groups.ready_to_merge {
                if !prev.contains(&mr.id) {
                    notifications.push(format!(
                        "{}{} est prête à être mergée",
                        mr.project_name, mr.reference
                    ));
                }
            }
            *prev = groups.ready_to_merge.iter().map(|m| m.id.clone()).collect();
        }

        let mut all_mrs = my_mrs;
        all_mrs.extend(watched_mrs);

        let wips: Vec<RepoSummary> = summaries
            .into_iter()
            .filter(|s| s.wip_staged + s.wip_unstaged + s.wip_untracked > 0)
            .collect();

        let watched_lower: HashSet<String> = watched_projects
            .iter()
            .map(|p| strip_target_prefix(p).0.to_ascii_lowercase())
            .collect();
        suggested_projects.retain(|p| !watched_lower.contains(&p.to_ascii_lowercase()));

        let mut suggested_targets: Vec<WatchedTarget> = group_counts
            .into_values()
            .filter(|(grp, _)| !watched_lower.contains(&grp.to_ascii_lowercase()))
            .map(|(path, count)| WatchedTarget {
                path,
                kind: "group".into(),
                count,
            })
            .collect();
        suggested_targets.sort_by(|a, b| {
            a.path
                .to_ascii_lowercase()
                .cmp(&b.path.to_ascii_lowercase())
        });
        for proj in &suggested_projects {
            suggested_targets.push(WatchedTarget {
                path: proj.clone(),
                kind: "project".into(),
                count: 1,
            });
        }

        let in_app_notifications = self
            .in_app_notifications
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let unread_notifications = in_app_notifications.iter().filter(|n| !n.read).count();

        LaunchpadFeed {
            groups,
            watched_mrs: active_watched_mrs,
            watched_projects,
            suggested_projects,
            suggested_targets,
            all_mrs,
            snoozed_mrs,
            issues,
            wips,
            notifications,
            in_app_notifications,
            unread_notifications,
            errors,
        }
    }
}

pub fn classify_merge_requests(
    mrs: Vec<ForgeMergeRequest>,
    my_usernames: &HashSet<String>,
) -> LaunchpadGroups {
    let mut groups = LaunchpadGroups {
        ready_to_merge: Vec::new(),
        failing_ci: Vec::new(),
        needs_my_review: Vec::new(),
        unassigned_reviewers: Vec::new(),
        waiting_for_review: Vec::new(),
        draft: Vec::new(),
    };
    for mr in mrs {
        let is_author = my_usernames.contains(&mr.author.to_ascii_lowercase());
        let is_reviewer = mr
            .reviewers
            .iter()
            .any(|r| my_usernames.contains(&r.to_ascii_lowercase()));

        if mr.draft {
            groups.draft.push(mr);
        } else if mr.ci_state == CiState::Failed {
            groups.failing_ci.push(mr);
        } else if mr.mergeable
            && !mr.has_conflicts
            && mr.approved
            && matches!(mr.ci_state, CiState::Success | CiState::None)
        {
            groups.ready_to_merge.push(mr);
        } else if is_reviewer && !is_author {
            groups.needs_my_review.push(mr);
        } else if mr.reviewers.is_empty() {
            groups.unassigned_reviewers.push(mr);
        } else {
            groups.waiting_for_review.push(mr);
        }
    }
    groups
}

fn find_account(profiles: &ProfileManager, id: &str) -> Result<ForgeAccount, String> {
    profiles
        .accounts()
        .into_iter()
        .find(|a| a.id == id)
        .ok_or_else(|| "Compte forge introuvable.".into())
}

pub fn repo_forge_overview(repo_path: &Path, profiles: &ProfileManager) -> RepoForgeOverview {
    let Some(remote_url) = repo_origin_url(repo_path) else {
        return RepoForgeOverview {
            connected: false,
            account_id: None,
            provider: None,
            project_path: None,
            web_url: None,
            merge_requests: Vec::new(),
            issues: Vec::new(),
            error: None,
        };
    };
    let accounts = profiles.accounts();
    let Some((account, project_path)) = match_remote_to_forge(&remote_url, &accounts) else {
        return RepoForgeOverview {
            connected: false,
            account_id: None,
            provider: None,
            project_path: None,
            web_url: None,
            merge_requests: Vec::new(),
            issues: Vec::new(),
            error: None,
        };
    };
    let web_url = format!("{}/{project_path}", normalize_base_url(&account.base_url));
    match provider_for(account) {
        Ok(client) => {
            let mrs = client
                .list_merge_requests(Some(&project_path))
                .unwrap_or_default();
            let issues = client.list_issues(Some(&project_path)).unwrap_or_default();
            RepoForgeOverview {
                connected: true,
                account_id: Some(account.id.clone()),
                provider: Some(account.provider),
                project_path: Some(project_path),
                web_url: Some(web_url),
                merge_requests: mrs,
                issues,
                error: None,
            }
        }
        Err(err) => RepoForgeOverview {
            connected: false,
            account_id: Some(account.id.clone()),
            provider: Some(account.provider),
            project_path: Some(project_path),
            web_url: Some(web_url),
            merge_requests: Vec::new(),
            issues: Vec::new(),
            error: Some(err),
        },
    }
}

pub fn load_mr_template(repo_path: &Path) -> (String, Option<String>) {
    let candidates = [
        ".gitlab/merge_request_templates/Default.md",
        ".gitlab/merge_request_templates/default.md",
        ".github/pull_request_template.md",
        ".github/PULL_REQUEST_TEMPLATE.md",
        "PULL_REQUEST_TEMPLATE.md",
    ];
    for rel in candidates {
        let full = repo_path.join(rel);
        if let Ok(content) = fs::read_to_string(&full) {
            return (content, Some(rel.to_owned()));
        }
    }
    (String::new(), None)
}

pub fn mr_pr_preview(
    repo_path: &Path,
    source_branch: &str,
    target_branch: &str,
) -> Result<MrPrPreview, String> {
    let (template_body, template_source) = load_mr_template(repo_path);
    let merge_preview = merge_tree_preview(repo_path, target_branch, source_branch)?;
    let range = format!("{target_branch}..{source_branch}");
    let (_, log_out) = run_git_logged(repo_path, &["log", "--format=%h%x00%s", &range], &[])?;
    let commits: Vec<(String, String)> = String::from_utf8_lossy(&log_out)
        .lines()
        .filter_map(|line| {
            let (sha, subj) = line.split_once('\0')?;
            Some((sha.to_owned(), subj.to_owned()))
        })
        .collect();
    let triple = format!("{target_branch}...{source_branch}");
    let (_, stat_out) = run_git_logged(repo_path, &["diff", "--shortstat", &triple], &[])?;
    let diffstat = String::from_utf8_lossy(&stat_out).trim().to_owned();

    // Count unpushed commits compared to origin/<source_branch>
    let remote_ref = format!("refs/remotes/origin/{source_branch}");
    let unpushed_commits = {
        let (check, _) = run_git_logged(repo_path, &["rev-parse", "--verify", &remote_ref], &[])?;
        if check.ok {
            let (_, cnt) = run_git_logged(
                repo_path,
                &[
                    "rev-list",
                    "--count",
                    &format!("{remote_ref}..{source_branch}"),
                ],
                &[],
            )?;
            String::from_utf8_lossy(&cnt).trim().parse().unwrap_or(0)
        } else {
            commits.len()
        }
    };

    Ok(MrPrPreview {
        source_branch: source_branch.to_owned(),
        target_branch: target_branch.to_owned(),
        template_body,
        template_source,
        commits,
        diffstat,
        merge_preview,
        unpushed_commits,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn prepare_mr_pr_comparison(
    repo_path: &Path,
    provider: ForgeKind,
    number: u64,
    source_branch: &str,
    target_branch: &str,
    reference: &str,
    title: &str,
    accounts: &[ForgeAccount],
) -> Result<MrPrComparison, String> {
    let url = repo_origin_url(repo_path).unwrap_or_default();
    let auth_env = auth_env_for_url(&url, accounts);
    let local_mr_ref = format!("refs/vedr/mr/{number}");
    let remote_mr_ref = match provider {
        ForgeKind::GitLab => format!("merge-requests/{number}/head"),
        ForgeKind::GitHub => format!("pull/{number}/head"),
    };
    let fetch_spec = format!("+{remote_mr_ref}:{local_mr_ref}");
    let (fetched, _) = run_git_logged(repo_path, &["fetch", "origin", &fetch_spec], &auth_env)?;

    let to_sha = if fetched.ok {
        resolve_oid(repo_path, &local_mr_ref)
    } else {
        resolve_oid(repo_path, &format!("origin/{source_branch}"))
            .or_else(|| resolve_oid(repo_path, source_branch))
    }
    .ok_or_else(|| format!("Impossible de résoudre la pointe de {reference} ({source_branch})."))?;

    let target_sha = resolve_oid(repo_path, &format!("origin/{target_branch}"))
        .or_else(|| resolve_oid(repo_path, target_branch))
        .ok_or_else(|| format!("Branche cible « {target_branch} » introuvable."))?;

    // Use merge-base so the A/B comparison shows ONLY the MR/PR's own changes!
    let (mb_entry, mb_out) = run_git_logged(repo_path, &["merge-base", &target_sha, &to_sha], &[])?;
    let from_sha = if mb_entry.ok {
        let base = String::from_utf8_lossy(&mb_out).trim().to_owned();
        if base.is_empty() { target_sha } else { base }
    } else {
        target_sha
    };

    Ok(MrPrComparison {
        from: from_sha,
        to: to_sha,
        reference: reference.to_owned(),
        title: title.to_owned(),
    })
}

pub fn checkout_mr_pr(
    repo_path: &Path,
    provider: ForgeKind,
    number: u64,
    source_branch: &str,
    accounts: &[ForgeAccount],
) -> Result<String, String> {
    let url = repo_origin_url(repo_path).unwrap_or_default();
    let auth_env = auth_env_for_url(&url, accounts);
    let remote_ref = match provider {
        ForgeKind::GitLab => format!("merge-requests/{number}/head"),
        ForgeKind::GitHub => format!("pull/{number}/head"),
    };
    let local_branch = if source_branch.trim().is_empty() {
        format!("mr-{number}")
    } else {
        source_branch.trim().to_owned()
    };
    let spec = format!("{remote_ref}:{local_branch}");
    let (f, _) = run_git_logged(repo_path, &["fetch", "origin", &spec], &auth_env)?;
    if !f.ok {
        // Fallback to checking out existing local or remote branch
        let (c, _) = run_git_logged(repo_path, &["checkout", &local_branch], &[])?;
        if !c.ok {
            return Err(c.stderr.trim().to_owned());
        }
        return Ok(format!("Branche « {local_branch} » activée."));
    }
    let (c, _) = run_git_logged(repo_path, &["checkout", &local_branch], &[])?;
    if !c.ok {
        return Err(c.stderr.trim().to_owned());
    }
    Ok(format!(
        "Branche « {local_branch} » (MR/PR #{number}) récupérée et activée."
    ))
}

pub fn branch_name_from_issue(number: u64, title: &str) -> String {
    let mut slug = String::new();
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let clean: String = slug.trim_matches('-').chars().take(36).collect();
    if clean.is_empty() {
        format!("issue-{number}")
    } else {
        format!("feat/{number}-{clean}")
    }
}

pub fn build_forge_url(repo_path: &Path, kind: &str, target: &str) -> Result<String, String> {
    build_remote_url(repo_path, "origin", kind, target)
}

fn build_remote_url(
    repo_path: &Path,
    remote: &str,
    kind: &str,
    target: &str,
) -> Result<String, String> {
    let invalid = "Adresse de forge indisponible pour ce dépôt distant.";
    let remote = crate::network::remote_url(repo_path, remote, false).ok_or(invalid)?;
    let trimmed = remote.trim_end_matches('/').trim_end_matches(".git");
    let base = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_owned()
    } else if trimmed.starts_with("ssh://") {
        let ssh = url::Url::parse(trimmed).map_err(|_| invalid)?;
        format!("https://{}{}", ssh.host_str().ok_or(invalid)?, ssh.path())
    } else if let Some((left, right)) = trimmed
        .split_once(':')
        .filter(|(left, _)| !left.contains('/'))
    {
        let host = left.rsplit_once('@').map(|(_, h)| h).unwrap_or(left);
        format!("https://{host}/{}", right.trim_start_matches('/'))
    } else {
        return Err(invalid.into());
    };
    let is_gitlab = base.to_ascii_lowercase().contains("gitlab");
    let encoded;
    let target = if matches!(kind, "branch" | "tag") {
        encoded = target.replace('%', "%25").replace('#', "%23");
        &encoded
    } else {
        target
    };
    let url = match (kind, is_gitlab) {
        ("commit", true) => format!("{base}/-/commit/{target}"),
        ("commit", false) => format!("{base}/commit/{target}"),
        ("branch", true) => format!("{base}/-/tree/{target}"),
        ("branch", false) => format!("{base}/tree/{target}"),
        ("tag", true) => format!("{base}/-/tags/{target}"),
        ("tag", false) => format!("{base}/releases/tag/{target}"),
        ("mr", true) => format!("{base}/-/merge_requests/{}", target.trim_start_matches('!')),
        ("mr", false) => format!("{base}/pull/{}", target.trim_start_matches('#')),
        _ => base,
    };
    Ok(url)
}

fn resolve_oid(root: &Path, rev: &str) -> Option<String> {
    let (e, out) = run_git_logged(
        root,
        &["rev-parse", "--verify", &format!("{rev}^{{commit}}")],
        &[],
    )
    .ok()?;
    if !e.ok {
        return None;
    }
    let s = String::from_utf8_lossy(&out).trim().to_owned();
    (!s.is_empty()).then_some(s)
}

pub fn open_external_http_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("URL invalide.".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "URL invalide.".to_owned())?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
        return Err("Seuls les liens http:// et https:// sont autorisés.".into());
    }
    if std::env::var_os("VEDR_TEST_NO_BROWSER").is_some()
        || crate::workspace::app_env() == crate::workspace::AppEnv::Test
    {
        return Ok(());
    }
    let safe_url = parsed.as_str();
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("/usr/bin/open")
        .arg(safe_url)
        .status()
        .map_err(|e| format!("Impossible d’ouvrir le navigateur : {e}"))?;
    #[cfg(windows)]
    return open::that(safe_url).map_err(|e| e.to_string());
    #[cfg(target_os = "linux")]
    let status = std::process::Command::new("xdg-open")
        .arg(safe_url)
        .status()
        .map_err(|e| format!("Impossible d’ouvrir le navigateur : {e}"))?;
    #[cfg(unix)]
    if !status.success() {
        return Err("Le navigateur n’a pas pu ouvrir ce lien.".into());
    }
    #[cfg(unix)]
    Ok(())
}
