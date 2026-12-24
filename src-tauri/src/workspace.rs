use crate::Repository;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_SCAN_DEPTH: usize = 5;
const MAX_SCAN_REPOS: usize = 500;
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "venv",
    "__pycache__",
    "dist",
    "build",
    "vendor",
    ".next",
    ".nuxt",
    ".cargo",
    ".vedr-cache",
    "Pods",
    "DerivedData",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDef {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub root_path: Option<String>,
    #[serde(default)]
    pub repo_paths: Vec<String>,
    #[serde(default)]
    pub profile_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenTabState {
    pub path: String,
    #[serde(default)]
    pub is_worktree: bool,
    #[serde(default)]
    pub main_worktree: Option<String>,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWorkspaceState {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub workspaces: Vec<WorkspaceDef>,
    #[serde(default)]
    pub favorites: Vec<String>,
    #[serde(default)]
    pub recents: Vec<String>,
    #[serde(default)]
    pub last_opened: HashMap<String, u64>,
    #[serde(default)]
    pub open_tabs: Vec<OpenTabState>,
    #[serde(default)]
    pub active_tab: Option<String>,
    #[serde(default = "default_true")]
    pub show_wip_summary: bool,
}

fn default_version() -> u32 {
    1
}

fn default_true() -> bool {
    true
}

impl Default for PersistedWorkspaceState {
    fn default() -> Self {
        Self {
            version: 1,
            workspaces: Vec::new(),
            favorites: Vec::new(),
            recents: Vec::new(),
            last_opened: HashMap::new(),
            open_tabs: Vec::new(),
            active_tab: None,
            show_wip_summary: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSummary {
    pub path: String,
    pub name: String,
    pub group: String,
    pub is_worktree: bool,
    pub main_worktree: Option<String>,
    pub is_bare: bool,
    pub branch: Option<String>,
    pub head_short: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub wip_staged: usize,
    pub wip_unstaged: usize,
    pub wip_untracked: usize,
    pub remote_url: Option<String>,
    pub favorite: bool,
    pub open: bool,
    pub last_opened: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRepoOutcome {
    pub path: String,
    pub name: String,
    pub ok: bool,
    pub message: String,
    pub updated: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubSnapshot {
    pub state: PersistedWorkspaceState,
    pub workspace_repos: BTreeMap<String, Vec<String>>,
    pub summaries: Vec<RepoSummary>,
    pub paused: bool,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WorkspaceRequest {
    GetState,
    SaveTabs {
        tabs: Vec<OpenTabState>,
        active_tab: Option<String>,
    },
    SetShowWipSummary {
        enabled: bool,
    },
    ToggleFavorite {
        path: String,
    },
    RemoveRecent {
        path: String,
    },
    CreateWorkspace {
        name: String,
        root_path: Option<String>,
        #[serde(default)]
        repo_paths: Vec<String>,
        profile_id: Option<String>,
    },
    UpdateWorkspace {
        workspace: WorkspaceDef,
    },
    DeleteWorkspace {
        id: String,
    },
    ScanDirectory {
        root: String,
        max_depth: Option<usize>,
    },
    RefreshIndicators {
        paths: Vec<String>,
        include_wip: bool,
        #[serde(default)]
        force: bool,
    },
    SetBackgroundPaused {
        paused: bool,
    },
    BatchFetch {
        paths: Vec<String>,
    },
    BatchPullFf {
        paths: Vec<String>,
    },
    HubSnapshot {
        #[serde(default)]
        open_paths: Vec<String>,
        #[serde(default)]
        include_wip: Option<bool>,
        #[serde(default)]
        cached_only: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AppEnv {
    Prod,
    Dev,
    Test,
}

impl AppEnv {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Prod => "prod",
            Self::Dev => "dev",
            Self::Test => "test",
        }
    }
}

/// Resolves the active Vedr runtime environment (`prod`, `dev`, or `test`).
/// Debug builds, `cargo test`, `native-smoke`, and `dev-env` builds are strictly
/// isolated from production user data (`app.vedr.client`).
pub fn app_env() -> AppEnv {
    if let Ok(raw) = std::env::var("VEDR_ENV") {
        match raw.trim().to_ascii_lowercase().as_str() {
            "prod" | "production" => return AppEnv::Prod,
            "dev" | "debug" => return AppEnv::Dev,
            "test" => return AppEnv::Test,
            _ => {}
        }
    }
    if cfg!(any(test, feature = "native-smoke"))
        || std::env::var_os("VEDR_CONFIG_DIR").is_some()
        || std::env::var_os("VEDR_TEST_KEYCHAIN_DIR").is_some()
        || std::env::var_os("CARGO_MANIFEST_DIR").is_some()
        || std::env::var_os("CARGO_TARGET_TMPDIR").is_some()
    {
        return AppEnv::Test;
    }
    if cfg!(any(feature = "dev-env", debug_assertions)) {
        return AppEnv::Dev;
    }
    AppEnv::Prod
}

pub fn config_dir() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("VEDR_CONFIG_DIR")
        && !explicit.trim().is_empty()
    {
        return Some(PathBuf::from(explicit));
    }
    match app_env() {
        AppEnv::Test => {
            Some(std::env::temp_dir().join(format!("vedr-test-state-{}", std::process::id())))
        }
        env => {
            #[cfg(target_os = "macos")]
            let base = std::env::home_dir()?.join("Library/Application Support");
            #[cfg(windows)]
            let base = PathBuf::from(std::env::var_os("APPDATA")?);
            #[cfg(target_os = "linux")]
            let base = std::env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .filter(|dir| dir.is_absolute())
                .or_else(|| Some(std::env::home_dir()?.join(".config")))?;
            Some(base.join(if env == AppEnv::Dev {
                "app.vedr.client.dev"
            } else {
                "app.vedr.client"
            }))
        }
    }
}

fn state_file_path() -> Option<PathBuf> {
    config_dir().map(|dir| dir.join("workspace-state.json"))
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub struct IndicatorUpdater {
    max_concurrency: usize,
    jitter_ms: u64,
    paused: Arc<AtomicBool>,
    busy_writing: Arc<AtomicUsize>,
    cache: RwLock<HashMap<PathBuf, (Instant, bool, RepoSummary)>>,
}

impl Default for IndicatorUpdater {
    fn default() -> Self {
        let workers = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(4, 8);
        Self::new(workers, 0)
    }
}

impl IndicatorUpdater {
    pub fn new(max_concurrency: usize, jitter_ms: u64) -> Self {
        Self {
            max_concurrency: max_concurrency.clamp(1, 8),
            jitter_ms,
            paused: Arc::new(AtomicBool::new(false)),
            busy_writing: Arc::new(AtomicUsize::new(0)),
            cache: RwLock::new(HashMap::new()),
        }
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn begin_write(&self) -> WriteGuard {
        self.busy_writing.fetch_add(1, Ordering::SeqCst);
        WriteGuard {
            counter: Arc::clone(&self.busy_writing),
        }
    }

    pub fn invalidate(&self, path: &Path) {
        if let Ok(mut cache) = self.cache.write() {
            cache.remove(path);
        }
    }

    pub fn cached_or_fast_batch(
        &self,
        paths: &[PathBuf],
        favorites: &HashSet<String>,
        open_paths: &HashSet<String>,
        last_opened: &HashMap<String, u64>,
    ) -> Vec<RepoSummary> {
        if paths.is_empty() {
            return Vec::new();
        }
        let cache = self.cache.read().ok();
        paths
            .iter()
            .map(|path| {
                let key = path.to_string_lossy().into_owned();
                let is_fav = favorites.contains(&key);
                let is_open = open_paths.contains(&key);
                let opened_ts = last_opened.get(&key).copied();
                if let Some(guard) = cache.as_ref()
                    && let Some((_, _, summary)) = guard.get(path)
                {
                    let mut entry = summary.clone();
                    entry.favorite = is_fav;
                    entry.open = is_open;
                    entry.last_opened = opened_ts;
                    return entry;
                }
                fast_summary(path, is_fav, is_open, opened_ts)
            })
            .collect()
    }

    pub fn refresh_batch(
        &self,
        paths: &[PathBuf],
        include_wip: bool,
        force: bool,
        favorites: &HashSet<String>,
        open_paths: &HashSet<String>,
        last_opened: &HashMap<String, u64>,
    ) -> Vec<RepoSummary> {
        if paths.is_empty() {
            return Vec::new();
        }
        let ttl = Duration::from_secs(12);
        let mut results: Vec<Option<RepoSummary>> = vec![None; paths.len()];
        let mut to_fetch: Vec<(usize, PathBuf)> = Vec::new();

        {
            let cache = self.cache.read().ok();
            for (index, path) in paths.iter().enumerate() {
                let key = path.to_string_lossy().into_owned();
                let is_fav = favorites.contains(&key);
                let is_open = open_paths.contains(&key);
                let opened_ts = last_opened.get(&key).copied();
                if !force
                    && let Some(guard) = cache.as_ref()
                    && let Some((ts, cached_wip, summary)) = guard.get(path)
                    && ts.elapsed() < ttl
                    && (!include_wip || *cached_wip)
                {
                    let mut entry = summary.clone();
                    entry.favorite = is_fav;
                    entry.open = is_open;
                    entry.last_opened = opened_ts;
                    results[index] = Some(entry);
                    continue;
                }
                to_fetch.push((index, path.clone()));
            }
        }

        if !force
            && (self.paused.load(Ordering::SeqCst) || self.busy_writing.load(Ordering::SeqCst) > 0)
        {
            let cache = self.cache.read().ok();
            for (index, path) in to_fetch {
                let key = path.to_string_lossy().into_owned();
                let summary = cache
                    .as_ref()
                    .and_then(|c| c.get(&path).map(|(_, _, s)| s.clone()))
                    .unwrap_or_else(|| {
                        placeholder_summary(
                            &path,
                            favorites.contains(&key),
                            open_paths.contains(&key),
                            last_opened.get(&key).copied(),
                        )
                    });
                results[index] = Some(summary);
            }
            return results.into_iter().flatten().collect();
        }

        let workers = self.max_concurrency.min(to_fetch.len().max(1));
        let queue = Arc::new(Mutex::new(to_fetch));
        let collected: Arc<Mutex<Vec<(usize, PathBuf, RepoSummary)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let paused = Arc::clone(&self.paused);
        let busy_writing = Arc::clone(&self.busy_writing);
        let jitter_ms = self.jitter_ms;

        std::thread::scope(|scope| {
            for worker_id in 0..workers {
                let queue = Arc::clone(&queue);
                let collected = Arc::clone(&collected);
                let paused = Arc::clone(&paused);
                let busy_writing = Arc::clone(&busy_writing);
                scope.spawn(move || {
                    let mut step = 0u64;
                    loop {
                        let next = queue.lock().ok().and_then(|mut q| q.pop());
                        let Some((idx, path)) = next else {
                            break;
                        };
                        let key = path.to_string_lossy().into_owned();
                        let is_fav = favorites.contains(&key);
                        let is_open = open_paths.contains(&key);
                        let opened_ts = last_opened.get(&key).copied();

                        if !force
                            && (paused.load(Ordering::SeqCst)
                                || busy_writing.load(Ordering::SeqCst) > 0)
                        {
                            let summary = placeholder_summary(&path, is_fav, is_open, opened_ts);
                            if let Ok(mut out) = collected.lock() {
                                out.push((idx, path, summary));
                            }
                            continue;
                        }

                        if !force && jitter_ms > 0 && step > 0 {
                            let delay = ((worker_id as u64 + step * 7) % 4) * jitter_ms;
                            if delay > 0 {
                                std::thread::sleep(Duration::from_millis(delay));
                            }
                        }
                        step += 1;

                        let summary =
                            inspect_repo_summary(&path, include_wip, is_fav, is_open, opened_ts);
                        if let Ok(mut out) = collected.lock() {
                            out.push((idx, path, summary));
                        }
                    }
                });
            }
        });

        let now = Instant::now();
        if let Ok(entries) = collected.lock() {
            let mut cache = self.cache.write().ok();
            for (idx, path, summary) in entries.iter() {
                if let Some(c) = cache.as_mut()
                    && summary.error.is_none()
                {
                    c.insert(path.clone(), (now, include_wip, summary.clone()));
                }
                results[*idx] = Some(summary.clone());
            }
        }

        results.into_iter().flatten().collect()
    }
}

pub struct WriteGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for WriteGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

// Keep the active state at the legacy JSON keys and never return inactive
// profiles to the hub, the repository switcher or Launchpad.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceStore {
    #[serde(flatten)]
    current: PersistedWorkspaceState,
    #[serde(default)]
    active_profile: String,
    #[serde(default)]
    inactive_profiles: HashMap<String, PersistedWorkspaceState>,
}

impl WorkspaceStore {
    fn select(&mut self, profile: &str) {
        if self.active_profile == profile {
            return;
        }
        if self.active_profile.is_empty() {
            // Previously only workspaces carried an owner. Unassigned data
            // stays with the profile active at the time of the upgrade.
            self.current.workspaces.retain_mut(|ws| {
                let owner = ws.profile_id.get_or_insert_with(|| profile.to_owned());
                if owner == profile {
                    return true;
                }
                self.inactive_profiles
                    .entry(owner.clone())
                    .or_default()
                    .workspaces
                    .push(ws.clone());
                false
            });
        } else {
            let next = self.inactive_profiles.remove(profile).unwrap_or_default();
            self.inactive_profiles.insert(
                self.active_profile.clone(),
                std::mem::replace(&mut self.current, next),
            );
        }
        self.active_profile = profile.to_owned();
    }
}

pub struct WorkspaceManager {
    state: RwLock<WorkspaceStore>,
    updater: IndicatorUpdater,
    persist_enabled: bool,
}

impl Default for WorkspaceManager {
    fn default() -> Self {
        Self::load()
    }
}

impl WorkspaceManager {
    pub fn load() -> Self {
        Self::load_for_profile("")
    }

    pub(crate) fn load_for_profile(profile: &str) -> Self {
        let mut state = state_file_path()
            .and_then(|path| fs::read_to_string(path).ok())
            .and_then(|raw| serde_json::from_str::<WorkspaceStore>(&raw).ok())
            .unwrap_or_default();
        if !profile.is_empty() {
            state.select(profile);
        }
        Self {
            state: RwLock::new(state),
            updater: IndicatorUpdater::default(),
            persist_enabled: true,
        }
    }

    pub fn new_ephemeral(concurrency: usize) -> Self {
        Self {
            state: RwLock::new(WorkspaceStore::default()),
            updater: IndicatorUpdater::new(concurrency, 0),
            persist_enabled: false,
        }
    }

    pub fn updater(&self) -> &IndicatorUpdater {
        &self.updater
    }

    pub fn state(&self) -> PersistedWorkspaceState {
        self.state
            .read()
            .map(|s| s.current.clone())
            .unwrap_or_default()
    }

    pub(crate) fn select_profile(&self, id: &str) -> Result<(), String> {
        let mut store = self.state.write().map_err(|e| e.to_string())?;
        if store.active_profile != id {
            if !store.active_profile.is_empty() {
                self.persist_locked(&store)?;
            }
            store.select(id);
        }
        Ok(())
    }

    pub(crate) fn forget_profile(&self, id: &str) -> Result<(), String> {
        let mut store = self.state.write().map_err(|e| e.to_string())?;
        if store.inactive_profiles.remove(id).is_some() {
            self.persist_locked(&store)?;
        }
        Ok(())
    }

    fn persist_locked(&self, state: &WorkspaceStore) -> Result<(), String> {
        if !self.persist_enabled {
            return Ok(());
        }
        let Some(path) = state_file_path() else {
            return Ok(());
        };
        crate::persistence::write_json(&path, state)
    }

    pub fn record_opened(&self, path: &Path) {
        if !path.is_dir() {
            return;
        }
        let (is_worktree, _) = detect_worktree_info(path);
        if is_worktree {
            return;
        }
        let key = path.to_string_lossy().into_owned();
        if let Ok(mut store) = self.state.write() {
            let state = &mut store.current;
            state.recents.retain(|item| item != &key);
            state.recents.insert(0, key.clone());
            state.recents.truncate(120);
            state.last_opened.insert(key, now_unix());
            let _ = self.persist_locked(&store);
        }
    }

    pub fn remove_path(&self, path: &Path) {
        let raw = path.to_string_lossy().into_owned();
        let canonical = path
            .canonicalize()
            .ok()
            .map(|p| p.to_string_lossy().into_owned());
        let matches = |candidate: &str| candidate == raw || canonical.as_deref() == Some(candidate);
        if let Ok(mut store) = self.state.write() {
            let state = &mut store.current;
            let before = (
                state.recents.len(),
                state.favorites.len(),
                state.open_tabs.len(),
                state.active_tab.clone(),
            );
            state.recents.retain(|item| !matches(item));
            state.favorites.retain(|item| !matches(item));
            state.open_tabs.retain(|tab| !matches(&tab.path));
            state.last_opened.retain(|k, _| !matches(k));
            if state.active_tab.as_deref().is_some_and(matches) {
                state.active_tab = None;
            }
            if before
                != (
                    state.recents.len(),
                    state.favorites.len(),
                    state.open_tabs.len(),
                    state.active_tab.clone(),
                )
            {
                let _ = self.persist_locked(&store);
            }
        }
        self.updater.invalidate(path);
        if let Some(canon) = canonical {
            self.updater.invalidate(Path::new(&canon));
        }
    }

    pub fn prune_missing_paths(&self) {
        let mut removed = Vec::new();
        if let Ok(mut store) = self.state.write() {
            let state = &mut store.current;
            let mut changed = false;
            state.recents.retain(|p| {
                let keep = Path::new(p).is_dir();
                if !keep {
                    removed.push(p.clone());
                    changed = true;
                }
                keep
            });
            state.favorites.retain(|p| {
                let keep = Path::new(p).is_dir();
                if !keep {
                    removed.push(p.clone());
                    changed = true;
                }
                keep
            });
            state.open_tabs.retain(|t| {
                let keep = Path::new(&t.path).is_dir();
                if !keep {
                    removed.push(t.path.clone());
                    changed = true;
                }
                keep
            });
            if state
                .active_tab
                .as_deref()
                .is_some_and(|p| !Path::new(p).is_dir())
            {
                state.active_tab = None;
                changed = true;
            }
            if changed {
                let _ = self.persist_locked(&store);
            }
        }
        for path in removed {
            self.updater.invalidate(Path::new(&path));
        }
    }

    pub fn handle(
        &self,
        request: WorkspaceRequest,
        live_open_paths: &[String],
    ) -> Result<serde_json::Value, String> {
        let value = match request {
            WorkspaceRequest::GetState => serde_json::to_value(self.state()),
            WorkspaceRequest::SaveTabs { tabs, active_tab } => {
                let mut store = self.state.write().map_err(|e| e.to_string())?;
                let state = &mut store.current;
                state.open_tabs = tabs;
                state.active_tab = active_tab;
                self.persist_locked(&store)?;
                serde_json::to_value(&store.current)
            }
            WorkspaceRequest::SetShowWipSummary { enabled } => {
                let mut store = self.state.write().map_err(|e| e.to_string())?;
                let state = &mut store.current;
                state.show_wip_summary = enabled;
                self.persist_locked(&store)?;
                serde_json::to_value(&store.current)
            }
            WorkspaceRequest::ToggleFavorite { path } => {
                let mut store = self.state.write().map_err(|e| e.to_string())?;
                let state = &mut store.current;
                if let Some(pos) = state.favorites.iter().position(|item| item == &path) {
                    state.favorites.remove(pos);
                } else {
                    state.favorites.push(path);
                }
                self.persist_locked(&store)?;
                serde_json::to_value(&store.current)
            }
            WorkspaceRequest::RemoveRecent { path } => {
                let mut store = self.state.write().map_err(|e| e.to_string())?;
                let state = &mut store.current;
                state.recents.retain(|item| item != &path);
                self.persist_locked(&store)?;
                serde_json::to_value(&store.current)
            }
            WorkspaceRequest::CreateWorkspace {
                name,
                root_path,
                repo_paths,
                profile_id,
            } => {
                let clean = name.trim();
                if clean.is_empty() {
                    return Err("Le nom du workspace est obligatoire.".into());
                }
                if let Some(root) = root_path.as_deref()
                    && !Path::new(root).is_dir()
                {
                    return Err(format!("Le dossier workspace « {root} » est introuvable."));
                }
                let mut store = self.state.write().map_err(|e| e.to_string())?;
                let state = &mut store.current;
                let id = format!(
                    "ws-{}-{}",
                    slug(clean),
                    now_unix().saturating_add(state.workspaces.len() as u64)
                );
                let workspace = WorkspaceDef {
                    id,
                    name: clean.to_owned(),
                    root_path,
                    repo_paths,
                    profile_id,
                };
                state.workspaces.push(workspace.clone());
                self.persist_locked(&store)?;
                serde_json::to_value(workspace)
            }
            WorkspaceRequest::UpdateWorkspace { workspace } => {
                let mut store = self.state.write().map_err(|e| e.to_string())?;
                let state = &mut store.current;
                let Some(existing) = state
                    .workspaces
                    .iter_mut()
                    .find(|item| item.id == workspace.id)
                else {
                    return Err("Workspace introuvable.".into());
                };
                *existing = workspace.clone();
                self.persist_locked(&store)?;
                serde_json::to_value(workspace)
            }
            WorkspaceRequest::DeleteWorkspace { id } => {
                let mut store = self.state.write().map_err(|e| e.to_string())?;
                let state = &mut store.current;
                state.workspaces.retain(|item| item.id != id);
                self.persist_locked(&store)?;
                serde_json::to_value(&store.current)
            }
            WorkspaceRequest::ScanDirectory { root, max_depth } => {
                let found = scan_directory_repos(
                    Path::new(&root),
                    max_depth.unwrap_or(MAX_SCAN_DEPTH).min(8),
                )?;
                let strings: Vec<String> = found
                    .into_iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                serde_json::to_value(strings)
            }
            WorkspaceRequest::RefreshIndicators {
                paths,
                include_wip,
                force,
            } => {
                let state = self.state();
                let favorites: HashSet<String> = state.favorites.iter().cloned().collect();
                let open_set: HashSet<String> = live_open_paths.iter().cloned().collect();
                let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                let summaries = self.updater.refresh_batch(
                    &path_bufs,
                    include_wip,
                    force,
                    &favorites,
                    &open_set,
                    &state.last_opened,
                );
                serde_json::to_value(summaries)
            }
            WorkspaceRequest::SetBackgroundPaused { paused } => {
                self.updater.set_paused(paused);
                serde_json::to_value(paused)
            }
            WorkspaceRequest::BatchFetch { paths } => {
                let _guard = self.updater.begin_write();
                let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                let outcomes = batch_fetch(&path_bufs);
                for path in &path_bufs {
                    self.updater.invalidate(path);
                }
                serde_json::to_value(outcomes)
            }
            WorkspaceRequest::BatchPullFf { paths } => {
                let _guard = self.updater.begin_write();
                let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                let outcomes = batch_pull_ff(&path_bufs);
                for path in &path_bufs {
                    self.updater.invalidate(path);
                }
                serde_json::to_value(outcomes)
            }
            WorkspaceRequest::HubSnapshot {
                open_paths,
                include_wip,
                cached_only,
            } => {
                self.prune_missing_paths();
                let state = self.state();
                let wip = include_wip.unwrap_or(state.show_wip_summary);
                let mut open_set: HashSet<String> = live_open_paths
                    .iter()
                    .filter(|p| Path::new(p).is_dir())
                    .cloned()
                    .collect();
                for path in open_paths {
                    if Path::new(&path).is_dir() {
                        open_set.insert(path);
                    }
                }
                let favorites: HashSet<String> = state.favorites.iter().cloned().collect();
                let mut workspace_repos = BTreeMap::new();
                let mut all_paths: Vec<PathBuf> = Vec::new();
                let mut seen: HashSet<String> = HashSet::new();
                let mut push_unique = |raw: &str| {
                    if !raw.is_empty() && Path::new(raw).is_dir() && seen.insert(raw.to_owned()) {
                        all_paths.push(PathBuf::from(raw));
                    }
                };
                for path in &open_set {
                    push_unique(path);
                }
                for path in &state.favorites {
                    push_unique(path);
                }
                for path in &state.recents {
                    push_unique(path);
                }
                for ws in &state.workspaces {
                    let mut repos = Vec::new();
                    let mut ws_seen = HashSet::new();
                    if let Some(root) = ws.root_path.as_deref()
                        && let Ok(found) = scan_directory_repos(Path::new(root), MAX_SCAN_DEPTH)
                    {
                        for p in found {
                            let s = p.to_string_lossy().into_owned();
                            if ws_seen.insert(s.clone()) {
                                push_unique(&s);
                                repos.push(s);
                            }
                        }
                    }
                    for explicit in &ws.repo_paths {
                        if Path::new(explicit).exists() && ws_seen.insert(explicit.clone()) {
                            push_unique(explicit);
                            repos.push(explicit.clone());
                        }
                    }
                    workspace_repos.insert(ws.id.clone(), repos);
                }
                let summaries = if cached_only {
                    self.updater.cached_or_fast_batch(
                        &all_paths,
                        &favorites,
                        &open_set,
                        &state.last_opened,
                    )
                } else {
                    self.updater.refresh_batch(
                        &all_paths,
                        wip,
                        false,
                        &favorites,
                        &open_set,
                        &state.last_opened,
                    )
                };
                serde_json::to_value(HubSnapshot {
                    state,
                    workspace_repos,
                    summaries,
                    paused: self.updater.is_paused(),
                })
            }
        };
        value.map_err(|e| e.to_string())
    }
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "workspace".into()
    } else {
        trimmed.chars().take(24).collect()
    }
}

pub fn scan_directory_repos(root: &Path, max_depth: usize) -> Result<Vec<PathBuf>, String> {
    if !root.is_dir() {
        return Err(format!("Dossier introuvable : {}", root.display()));
    }
    let mut repos = Vec::new();
    scan_recursive(root, 0, max_depth, &mut repos);
    repos.sort();
    Ok(repos)
}

fn scan_recursive(dir: &Path, depth: usize, max_depth: usize, repos: &mut Vec<PathBuf>) {
    if repos.len() >= MAX_SCAN_REPOS {
        return;
    }
    if is_git_repo_dir(dir) {
        repos.push(dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf()));
        return;
    }
    if depth >= max_depth {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut children: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            if !file_type.is_dir() || file_type.is_symlink() {
                return None;
            }
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with('.') || SKIP_DIRS.contains(&name_str.as_ref()) {
                return None;
            }
            Some(entry.path())
        })
        .collect();
    children.sort();
    for child in children {
        if repos.len() >= MAX_SCAN_REPOS {
            break;
        }
        scan_recursive(&child, depth + 1, max_depth, repos);
    }
}

pub fn is_git_repo_dir(dir: &Path) -> bool {
    let dot_git = dir.join(".git");
    if dot_git.exists() {
        return true;
    }
    dir.join("HEAD").is_file() && dir.join("objects").is_dir() && dir.join("refs").is_dir()
}

fn resolve_git_dirs(root: &Path) -> Option<(PathBuf, PathBuf)> {
    let dot_git = root.join(".git");
    if dot_git.is_dir() {
        return Some((dot_git.clone(), dot_git));
    }
    if dot_git.is_file() {
        let raw = fs::read_to_string(&dot_git).ok()?;
        let rel = raw
            .lines()
            .find_map(|line| line.strip_prefix("gitdir:"))
            .map(str::trim)?;
        if rel.is_empty() {
            return None;
        }
        let git_dir = {
            let candidate = PathBuf::from(rel);
            if candidate.is_absolute() {
                candidate
            } else {
                root.join(candidate)
            }
        };
        let common_dir = fs::read_to_string(git_dir.join("commondir"))
            .ok()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .map(|rel_common| {
                let candidate = PathBuf::from(rel_common);
                let joined = if candidate.is_absolute() {
                    candidate
                } else {
                    git_dir.join(candidate)
                };
                joined.canonicalize().unwrap_or(joined)
            })
            .unwrap_or_else(|| git_dir.clone());
        return Some((git_dir, common_dir));
    }
    if root.join("HEAD").is_file() && root.join("objects").is_dir() {
        return Some((root.to_path_buf(), root.to_path_buf()));
    }
    None
}

pub fn detect_worktree_info(root: &Path) -> (bool, Option<String>) {
    let dot_git = root.join(".git");
    if !dot_git.is_file() {
        return (false, None);
    }
    if let Some((_, common)) = resolve_git_dirs(root) {
        let main = if common.file_name().and_then(|n| n.to_str()) == Some(".git") {
            common.parent().map(|p| p.to_string_lossy().into_owned())
        } else {
            Some(common.to_string_lossy().into_owned())
        };
        if main.is_some() {
            return (true, main);
        }
    }
    let output = crate::platform::git()
        .current_dir(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .output();
    let main = output
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .and_then(|common| {
            if common.file_name().and_then(|n| n.to_str()) == Some(".git") {
                common.parent().map(|p| p.to_string_lossy().into_owned())
            } else {
                Some(common.to_string_lossy().into_owned())
            }
        });
    (true, main)
}

fn read_origin_url_from_config(common_dir: &Path) -> Option<String> {
    let content = fs::read_to_string(common_dir.join("config")).ok()?;
    let mut in_origin = false;
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let inner = line[1..line.len() - 1].trim();
            in_origin = inner.eq_ignore_ascii_case("remote \"origin\"")
                || inner
                    .strip_prefix("remote ")
                    .or_else(|| inner.strip_prefix("REMOTE "))
                    .is_some_and(|rest| rest.trim() == "\"origin\"");
            continue;
        }
        if in_origin
            && let Some((key, val)) = line.split_once('=')
            && key.trim().eq_ignore_ascii_case("url")
        {
            let cleaned = val.trim().trim_matches('"').trim();
            if !cleaned.is_empty() {
                return Some(cleaned.to_owned());
            }
        }
    }
    None
}

fn read_head_from_git_dir(git_dir: &Path) -> (Option<String>, Option<String>) {
    let Ok(raw) = fs::read_to_string(git_dir.join("HEAD")) else {
        return (None, None);
    };
    let head = raw.trim();
    if let Some(branch) = head.strip_prefix("ref: refs/heads/") {
        return (Some(branch.to_owned()), None);
    }
    if head.starts_with("ref: ") {
        return (None, None);
    }
    if head.len() >= 8 && head.chars().all(|c| c.is_ascii_hexdigit()) {
        return (None, Some(head[..8].to_owned()));
    }
    (None, None)
}

fn fast_summary(path: &Path, favorite: bool, open: bool, last_opened: Option<u64>) -> RepoSummary {
    let mut summary = placeholder_summary(path, favorite, open, last_opened);
    if !path.is_dir() {
        summary.error = Some("Dossier introuvable".into());
        return summary;
    }
    let dot_git = path.join(".git");
    summary.is_bare =
        !dot_git.exists() && path.join("HEAD").is_file() && path.join("objects").is_dir();
    if let Some((git_dir, common_dir)) = resolve_git_dirs(path) {
        let (branch, head_short) = read_head_from_git_dir(&git_dir);
        summary.branch = branch;
        summary.head_short = head_short;
        if let Some(url) = read_origin_url_from_config(&common_dir) {
            if let Some(group) = extract_remote_group(&url) {
                summary.group = group;
            }
            summary.remote_url = Some(url);
        }
    }
    summary
}

fn parse_track_counts(track: &str) -> (usize, usize) {
    let mut ahead = 0;
    let mut behind = 0;
    for part in track.split(',') {
        let trimmed = part.trim();
        if let Some(rest) = trimmed.strip_prefix("ahead ") {
            ahead = rest.trim().parse().unwrap_or(0);
        } else if let Some(rest) = trimmed.strip_prefix("behind ") {
            behind = rest.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

fn placeholder_summary(
    path: &Path,
    favorite: bool,
    open: bool,
    last_opened: Option<u64>,
) -> RepoSummary {
    let name = path
        .file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy()
        .into_owned();
    let group = path
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (is_worktree, main_worktree) = detect_worktree_info(path);
    RepoSummary {
        path: path.to_string_lossy().into_owned(),
        name,
        group,
        is_worktree,
        main_worktree,
        is_bare: false,
        branch: None,
        head_short: None,
        ahead: 0,
        behind: 0,
        wip_staged: 0,
        wip_unstaged: 0,
        wip_untracked: 0,
        remote_url: None,
        favorite,
        open,
        last_opened,
        error: None,
    }
}

pub fn extract_remote_group(remote_url: &str) -> Option<String> {
    let trimmed = remote_url.trim().trim_end_matches(".git");
    let path_part = if let Some(rest) = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .or_else(|| trimmed.strip_prefix("ssh://"))
    {
        rest.split_once('/').map(|(_, p)| p)
    } else if let Some((_, path)) = trimmed.split_once(':') {
        Some(path)
    } else {
        None
    }?;
    let segments: Vec<&str> = path_part.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() >= 2 {
        Some(segments[..segments.len() - 1].join("/"))
    } else {
        None
    }
}

fn git_quick(root: &Path, args: &[&str]) -> Option<String> {
    let output = crate::platform::git()
        .current_dir(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(args)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

pub fn inspect_repo_summary(
    path: &Path,
    include_wip: bool,
    favorite: bool,
    open: bool,
    last_opened: Option<u64>,
) -> RepoSummary {
    let mut summary = fast_summary(path, favorite, open, last_opened);
    if summary.error.is_some() {
        return summary;
    }

    if include_wip
        && !summary.is_bare
        && let Ok(output) = crate::platform::git()
            .current_dir(path)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .args([
                "status",
                "--porcelain=v2",
                "--branch",
                "-z",
                "--untracked-files=normal",
            ])
            .output()
        && output.status.success()
    {
        let mut entries = output.stdout.split(|b| *b == 0);
        while let Some(entry) = entries.next() {
            if entry.is_empty() {
                continue;
            }
            if let Some(header) = entry.strip_prefix(b"# ") {
                let text = String::from_utf8_lossy(header);
                if let Some(oid) = text.strip_prefix("branch.oid ") {
                    let oid = oid.trim();
                    summary.head_short = if oid == "(initial)" || oid.is_empty() {
                        None
                    } else {
                        Some(oid.chars().take(8).collect())
                    };
                } else if let Some(head) = text.strip_prefix("branch.head ") {
                    let head = head.trim();
                    summary.branch = if head == "(detached)" || head.is_empty() {
                        None
                    } else {
                        Some(head.to_owned())
                    };
                } else if let Some(ab) = text.strip_prefix("branch.ab ") {
                    let mut parts = ab.split_whitespace();
                    if let Some(a) = parts.next().and_then(|s| s.strip_prefix('+')) {
                        summary.ahead = a.parse().unwrap_or(0);
                    }
                    if let Some(b) = parts.next().and_then(|s| s.strip_prefix('-')) {
                        summary.behind = b.parse().unwrap_or(0);
                    }
                }
                continue;
            }
            if entry.starts_with(b"? ") {
                summary.wip_untracked += 1;
            } else if (entry.starts_with(b"1 ")
                || entry.starts_with(b"2 ")
                || entry.starts_with(b"u "))
                && entry.len() >= 4
            {
                let x = entry[2];
                let y = entry[3];
                if x != b'.' {
                    summary.wip_staged += 1;
                }
                if y != b'.' {
                    summary.wip_unstaged += 1;
                }
                if entry.starts_with(b"2 ") {
                    let _ = entries.next();
                }
            }
        }
        return summary;
    }

    if let Some(active) = summary.branch.clone() {
        let ref_name = format!("refs/heads/{active}");
        if let Some(raw) = git_quick(
            path,
            &[
                "for-each-ref",
                "--format=%(objectname:short=8)%00%(upstream:track,nobracket)",
                &ref_name,
            ],
        ) && !raw.is_empty()
        {
            let mut parts = raw.split('\0');
            if let Some(oid) = parts.next().filter(|s| !s.is_empty()) {
                summary.head_short = Some(oid.to_owned());
            }
            if let Some(track) = parts.next().filter(|s| !s.is_empty()) {
                let (ahead, behind) = parse_track_counts(track);
                summary.ahead = ahead;
                summary.behind = behind;
            }
        }
    } else if summary.head_short.is_none() {
        summary.head_short = git_quick(
            path,
            &["rev-parse", "--short=8", "--verify", "HEAD^{commit}"],
        );
    }

    summary
}

pub fn batch_fetch(paths: &[PathBuf]) -> Vec<BatchRepoOutcome> {
    run_bounded_batch(paths, 4, |path| {
        let name = repo_display_name(path);
        match Repository::open(path).and_then(|repo| repo.fetch_remote_branches_public()) {
            Ok((updated, warnings)) => {
                let message = if warnings.is_empty() {
                    format!("{updated} distant(s) actualisé(s)")
                } else {
                    format!("{updated} actualisé(s) · {}", warnings.join(" ; "))
                };
                BatchRepoOutcome {
                    path: path.to_string_lossy().into_owned(),
                    name,
                    ok: true,
                    message,
                    updated,
                }
            }
            Err(error) => BatchRepoOutcome {
                path: path.to_string_lossy().into_owned(),
                name,
                ok: false,
                message: error,
                updated: 0,
            },
        }
    })
}

pub fn batch_pull_ff(paths: &[PathBuf]) -> Vec<BatchRepoOutcome> {
    run_bounded_batch(paths, 4, |path| {
        let name = repo_display_name(path);
        let outcome = Repository::open(path).and_then(|repo| {
            let options = repo.remote_options_public()?;
            if !options.has_upstream {
                return Err("Aucune branche distante suivie.".into());
            }
            let Some(remote_name) = options.remote.as_deref() else {
                return Err("Aucun remote suivi.".into());
            };
            let Some(branch_name) = options.branch.as_deref() else {
                return Err("Aucune branche distante suivie.".into());
            };
            let Some(url) = options
                .remotes
                .iter()
                .find(|remote| remote.name == remote_name)
                .and_then(|remote| remote.fetch_url.as_deref())
            else {
                return Err(format!("URL fetch introuvable pour « {remote_name} »."));
            };
            repo.pull_branch_public(remote_name, branch_name, url)
        });
        match outcome {
            Ok(message) => BatchRepoOutcome {
                path: path.to_string_lossy().into_owned(),
                name,
                ok: true,
                message,
                updated: 1,
            },
            Err(error) => BatchRepoOutcome {
                path: path.to_string_lossy().into_owned(),
                name,
                ok: false,
                message: error,
                updated: 0,
            },
        }
    })
}

fn repo_display_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy()
        .into_owned()
}

fn run_bounded_batch<F>(paths: &[PathBuf], max_workers: usize, op: F) -> Vec<BatchRepoOutcome>
where
    F: Fn(&Path) -> BatchRepoOutcome + Sync,
{
    if paths.is_empty() {
        return Vec::new();
    }
    let workers = max_workers.min(paths.len()).max(1);
    let queue = Arc::new(Mutex::new(
        paths
            .iter()
            .enumerate()
            .map(|(i, p)| (i, p.clone()))
            .collect::<Vec<_>>(),
    ));
    let results: Arc<Mutex<Vec<Option<BatchRepoOutcome>>>> =
        Arc::new(Mutex::new(vec![None; paths.len()]));
    std::thread::scope(|scope| {
        for _ in 0..workers {
            let queue = Arc::clone(&queue);
            let results = Arc::clone(&results);
            let op = &op;
            scope.spawn(move || {
                loop {
                    let next = queue.lock().ok().and_then(|mut q| q.pop());
                    let Some((idx, path)) = next else {
                        break;
                    };
                    let outcome = op(&path);
                    if let Ok(mut out) = results.lock() {
                        out[idx] = Some(outcome);
                    }
                }
            });
        }
    });
    results
        .lock()
        .map(|mut guard| guard.drain(..).flatten().collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::WorkspaceStore;

    #[test]
    fn migrates_owned_workspaces_and_restores_each_profiles_tabs_after_restart() {
        let mut store: WorkspaceStore = serde_json::from_value(serde_json::json!({
            "workspaces": [
                {"id": "old", "name": "Legacy"},
                {"id": "other", "name": "Other", "profileId": "personal"}
            ],
            "openTabs": [{"path": "/work", "pinned": true}],
            "activeTab": "/work",
            "recents": ["/work"],
            "favorites": ["/work"]
        }))
        .unwrap();
        store.select("work");
        assert_eq!(store.current.workspaces.len(), 1);
        assert_eq!(
            store.current.workspaces[0].profile_id.as_deref(),
            Some("work")
        );
        store.select("personal");
        assert_eq!(store.current.workspaces.len(), 1);
        assert_eq!(store.current.workspaces[0].id, "other");
        assert!(store.current.open_tabs.is_empty());
        assert!(store.current.active_tab.is_none());
        assert!(store.current.recents.is_empty());
        assert!(store.current.favorites.is_empty());
        store.current.recents.push("/personal".into());
        let serialized = serde_json::to_string(&store).unwrap();
        let mut restored: WorkspaceStore = serde_json::from_str(&serialized).unwrap();
        restored.select("work");
        assert!(restored.current.open_tabs[0].pinned);
        assert_eq!(restored.current.active_tab.as_deref(), Some("/work"));
        assert_eq!(restored.current.recents, ["/work"]);
        assert_eq!(restored.current.favorites, ["/work"]);
        restored.select("personal");
        assert_eq!(restored.current.recents, ["/personal"]);
    }
}
