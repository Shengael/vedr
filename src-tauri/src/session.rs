use crate::activity;
use crate::advanced_git;
use crate::branch_ops::{self, ExtendedUndoLog, MergeMode, PullMode, ResetMode};
use crate::conflicts::{self, BinaryChoice};
use crate::forge;
use crate::launchpad::{LaunchpadManager, LaunchpadRequest};
use crate::network::{self, CloneOptions};
use crate::profiles::{ProfileManager, ProfileRequest};
use crate::rewrite::{Action, History, Status, Step};
use crate::settings::{SettingsManager, SettingsRequest};
use crate::stash::{StashEntry, StashSource};
use crate::terminal::{TerminalManager, TerminalRequest};
use crate::workspace::{WorkspaceManager, WorkspaceRequest};
use crate::worktree::WipArea;
use crate::worktree_mgmt;
use crate::{RepoInfo, Repository};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

struct SessionEntry {
    repo: Arc<Repository>,
    op_lock: Arc<Mutex<()>>,
}

pub struct Session {
    sessions: RwLock<HashMap<u64, SessionEntry>>,
    next_id: AtomicU64,
    repo_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
    rewrites: Mutex<HashMap<PathBuf, History>>,
    undo_log: Mutex<ExtendedUndoLog>,
    workspace: WorkspaceManager,
    profiles: ProfileManager,
    settings: SettingsManager,
    terminals: TerminalManager,
    launchpad: LaunchpadManager,
}

impl Default for Session {
    fn default() -> Self {
        let profiles = ProfileManager::load();
        let workspace = WorkspaceManager::load_for_profile(&profiles.state().active_profile_id);
        Self {
            sessions: RwLock::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            repo_locks: Mutex::new(HashMap::new()),
            rewrites: Mutex::new(HashMap::new()),
            undo_log: Mutex::new(ExtendedUndoLog::default()),
            workspace,
            profiles,
            settings: SettingsManager::load(),
            terminals: TerminalManager::default(),
            launchpad: LaunchpadManager::load(),
        }
    }
}

#[derive(Serialize)]
pub struct Opened {
    pub session: u64,
    pub repo: RepoInfo,
}

#[derive(Serialize)]
pub struct Checkout {
    pub opened: Opened,
    pub warning: Option<String>,
}

#[derive(Serialize)]
pub struct Fetch {
    pub opened: Opened,
    pub updated: usize,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
struct RemoteChange {
    opened: Opened,
    message: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    Page {
        offset: usize,
        limit: usize,
    },
    SoloPage {
        offset: usize,
        limit: usize,
        tip: String,
    },
    Search {
        query: String,
        scope: Vec<String>,
    },
    SoloSearch {
        query: String,
        tip: String,
    },
    Scope {
        tips: Vec<String>,
    },
    FirstParent {
        tip: String,
        candidates: Vec<String>,
    },
    Commit {
        id: String,
    },
    CommitDetails {
        id: String,
    },
    TreeFiles {
        rev: String,
    },
    FileContent {
        rev: Option<String>,
        key: String,
    },
    RestoreCommitFile {
        id: String,
        key: String,
    },
    LocalFileExists {
        key: String,
    },
    TrashFile {
        key: String,
    },
    ExternalDiff {
        from: Option<String>,
        to: Option<String>,
        key: String,
        old_key: Option<String>,
    },
    OpenExternalEditor {
        key: String,
        line: Option<usize>,
        editor: Option<String>,
    },
    Compare {
        from: Option<String>,
        to: String,
    },
    Patch {
        from: Option<String>,
        to: String,
        key: String,
        old_key: Option<String>,
        #[serde(default)]
        ignore_whitespace: bool,
        #[serde(default)]
        context_lines: Option<usize>,
    },
    BranchWorktree {
        branch: String,
    },
    OpenBranchWorktree {
        branch: String,
        path: String,
    },
    CheckoutCommit {
        id: String,
    },
    CreateTag {
        id: String,
        name: String,
        message: Option<String>,
    },
    SetUpstream {
        upstream: String,
    },
    DeleteRemoteBranch {
        remote: String,
        branch: String,
        url: String,
        expected: String,
    },
    CommitPatch {
        id: String,
    },
    ApplyPatch {
        patch: String,
    },
    RemoteOptions,
    PushBranch {
        remote: String,
        branch: String,
        url: String,
        set_upstream: bool,
    },
    PullBranch {
        remote: String,
        branch: String,
        url: String,
    },
    Worktree,
    RewriteStatus,
    RebasePlan {
        base: String,
    },
    CherryPick {
        ids: Vec<String>,
    },
    InteractiveRebase {
        base: String,
        onto: String,
        steps: Vec<Step>,
    },
    UndoRewrite,
    RedoRewrite,
    UpdateIndexFile {
        area: WipArea,
        key: String,
    },
    UpdateIndexSelection {
        area: WipArea,
        key: String,
        expected_patch: String,
        hunk_index: usize,
        line_index: Option<usize>,
    },
    CreateCommit {
        message: String,
    },
    RestoreWorktreeFile {
        area: WipArea,
        key: String,
    },
    DiscardTrackedWorktree,
    CompareWorktree {
        base: String,
        reverse: bool,
    },
    WorktreePatch {
        area: WipArea,
        base: Option<String>,
        reverse: bool,
        key: String,
        old_key: Option<String>,
        #[serde(default)]
        ignore_whitespace: bool,
        #[serde(default)]
        context_lines: Option<usize>,
    },
    Stashes,
    StashFiles {
        id: String,
    },
    StashPatch {
        id: String,
        source: StashSource,
        key: String,
        old_key: Option<String>,
    },
    CreateStash {
        message: String,
        include_untracked: bool,
    },
    ApplyStash {
        id: String,
    },
    DropStash {
        stash: StashEntry,
    },
    PopStash {
        stash: StashEntry,
    },
    RestoreStashFile {
        id: String,
        source: StashSource,
        key: String,
    },
    History {
        id: String,
        key: String,
    },
    Blame {
        id: String,
        key: String,
    },
    // Jalon 4: Worktrees, Conflicts, Branch Ops, Extended Undo/Redo, Activity Logs
    WorktreesList,
    WorktreeAdd {
        path: String,
        branch: String,
        #[serde(default)]
        create_new_branch: bool,
        start_point: Option<String>,
    },
    WorktreeLock {
        path: String,
        lock: bool,
        reason: Option<String>,
    },
    WorktreeRemove {
        path: String,
        #[serde(default)]
        force: bool,
    },
    WorktreePrune,
    MergeTreePreview {
        ours: String,
        theirs: String,
    },
    OperationState,
    ReadConflictFile {
        key: String,
    },
    ResolveConflictText {
        key: String,
        content: String,
    },
    ResolveConflictSpecial {
        key: String,
        choice: BinaryChoice,
    },
    OperationControl {
        control: String,
    },
    CreateBranch {
        name: String,
        start_point: Option<String>,
        #[serde(default)]
        checkout: bool,
    },
    RenameBranch {
        old_name: String,
        new_name: String,
    },
    DeleteBranch {
        name: String,
        #[serde(default)]
        force: bool,
    },
    MergeBranch {
        source: String,
        mode: MergeMode,
    },
    RebaseBranch {
        onto: String,
    },
    FastForwardBranch {
        branch: String,
        target: String,
    },
    ResetBranch {
        target: String,
        mode: ResetMode,
    },
    RevertCommit {
        id: String,
    },
    PullBranchMode {
        remote: String,
        branch: String,
        mode: PullMode,
    },
    PushBranchOptions {
        remote: String,
        branch: String,
        #[serde(default)]
        set_upstream: bool,
        #[serde(default)]
        force_with_lease: bool,
        #[serde(default)]
        push_tags: bool,
        #[serde(default)]
        no_verify: bool,
    },
    CreateCommitOptions {
        message: String,
        #[serde(default)]
        no_verify: bool,
    },
    UndoStatus,
    UndoOp,
    RedoOp,
    ActivityLogs {
        limit: Option<usize>,
    },
    ClearActivityLogs,
    // Jalon 5: Diff content search, Bisect, Submodules, LFS, Start branch from issue
    SearchDiffContent {
        query: String,
        #[serde(default)]
        regex: bool,
        limit: Option<usize>,
    },
    BisectStatus,
    BisectStart {
        bad: String,
        good: String,
    },
    BisectStep {
        verdict: String,
    },
    BisectReset,
    SubmodulesList,
    SubmoduleUpdate {
        #[serde(default)]
        init: bool,
    },
    LfsStatus,
    LfsPull,
    StartBranchFromIssue {
        number: u64,
        title: String,
    },
    RefreshIfChanged,
}

impl Session {
    fn lock_for_root(&self, root: &Path) -> Result<Arc<Mutex<()>>, String> {
        let mut locks = self.repo_locks.lock().map_err(|error| error.to_string())?;
        Ok(Arc::clone(
            locks
                .entry(root.to_path_buf())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        ))
    }

    pub fn workspace(&self) -> &WorkspaceManager {
        &self.workspace
    }

    pub fn open_paths(&self) -> Vec<String> {
        self.sessions
            .read()
            .map(|guard| {
                guard
                    .values()
                    .map(|entry| entry.repo.root().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn profiles(&self) -> &ProfileManager {
        &self.profiles
    }

    pub fn launchpad_request(&self, request: LaunchpadRequest) -> Result<Value, String> {
        self.launchpad
            .handle(request, &self.profiles, &self.workspace)
    }

    pub fn terminal_request(&self, request: TerminalRequest) -> Result<Value, String> {
        self.terminals.handle(request)
    }

    pub fn profile_request(&self, request: ProfileRequest) -> Result<Value, String> {
        if let ProfileRequest::DeleteProfile { id } = request {
            let result = self
                .profiles
                .handle(ProfileRequest::DeleteProfile { id: id.clone() })?;
            self.workspace.forget_profile(&id)?;
            return Ok(result);
        }
        if let ProfileRequest::SetActiveProfile { id } = &request {
            let previous = self.profiles.state();
            if !previous.profiles.iter().any(|p| p.id == *id) {
                return Err("Profil introuvable.".into());
            }
            self.workspace.select_profile(id)?;
            let result = self.profiles.handle(request);
            if result.is_err() {
                self.workspace.select_profile(&previous.active_profile_id)?;
            } else if previous.active_profile_id != self.profiles.state().active_profile_id {
                self.launchpad.reset_activity();
            }
            return result;
        }
        self.profiles.handle(request)
    }

    pub fn settings_request(&self, request: SettingsRequest) -> Result<Value, String> {
        self.settings.handle(request)
    }

    pub fn workspace_request(&self, request: WorkspaceRequest) -> Result<Value, String> {
        let open = self.open_paths();
        self.workspace.handle(request, &open)
    }

    pub fn close_session(&self, session: u64) -> Result<(), String> {
        let mut sessions = self.sessions.write().map_err(|error| error.to_string())?;
        sessions.remove(&session);
        Ok(())
    }

    pub fn open(&self, path: &Path) -> Result<Opened, String> {
        self.open_repository(path, true)
    }

    pub fn clone_repository(
        &self,
        source: &str,
        parent: &Path,
        name: &str,
    ) -> Result<Opened, String> {
        self.clone_repository_with_options(source, parent, name, &CloneOptions::default())
    }

    pub fn clone_repository_with_options(
        &self,
        source: &str,
        parent: &Path,
        name: &str,
        options: &CloneOptions,
    ) -> Result<Opened, String> {
        let _write = self.workspace.updater().begin_write();
        let auth_env = forge::auth_env_for_url(source, &self.profiles.accounts());
        let path =
            network::clone_repository_with_options(source, parent, name, options, &auth_env)?;
        self.open_repository(&path, true)
            .map_err(|_| format!("Dépôt cloné. Ouvrez-le depuis {}.", path.display()))
    }

    fn open_repository(&self, path: &Path, reset_rewrite: bool) -> Result<Opened, String> {
        let repo = Repository::open(path)?;
        let root = repo.root().to_path_buf();
        let op_lock = self.lock_for_root(&root)?;
        let _operation = op_lock.lock().map_err(|error| error.to_string())?;
        let info = repo.info()?;
        let session = self.next_id.fetch_add(1, Ordering::SeqCst);
        if reset_rewrite {
            let mut rewrites = self.rewrites.lock().map_err(|error| error.to_string())?;
            rewrites.insert(root.clone(), History::default());
        }
        self.sessions
            .write()
            .map_err(|error| error.to_string())?
            .insert(
                session,
                SessionEntry {
                    repo: Arc::new(repo),
                    op_lock: Arc::clone(&op_lock),
                },
            );
        self.workspace.record_opened(&root);
        self.workspace.updater().invalidate(&root);
        Ok(Opened {
            session,
            repo: info,
        })
    }

    fn entry(&self, session: u64) -> Result<(Arc<Repository>, Arc<Mutex<()>>), String> {
        let sessions = self.sessions.read().map_err(|error| error.to_string())?;
        sessions
            .get(&session)
            .map(|entry| (Arc::clone(&entry.repo), Arc::clone(&entry.op_lock)))
            .ok_or_else(|| "Ce dépôt n’est plus ouvert.".into())
    }

    fn ensure_open(&self, session: u64) -> Result<(), String> {
        self.sessions
            .read()
            .map_err(|error| error.to_string())?
            .contains_key(&session)
            .then_some(())
            .ok_or_else(|| "Ce dépôt n’est plus ouvert.".into())
    }

    fn repository(&self, session: u64) -> Result<Arc<Repository>, String> {
        self.entry(session).map(|(repo, _)| repo)
    }

    fn replace_session(
        &self,
        old_session: u64,
        repo: Repository,
        op_lock: Arc<Mutex<()>>,
    ) -> Result<u64, String> {
        let mut sessions = self.sessions.write().map_err(|error| error.to_string())?;
        if sessions.remove(&old_session).is_none() {
            return Err("Ce dépôt n’est plus ouvert.".into());
        }
        let new_session = self.next_id.fetch_add(1, Ordering::SeqCst);
        let root = repo.root().to_path_buf();
        sessions.insert(
            new_session,
            SessionEntry {
                repo: Arc::new(repo),
                op_lock,
            },
        );
        self.workspace.updater().invalidate(&root);
        Ok(new_session)
    }

    pub fn refresh(&self, session: u64) -> Result<Opened, String> {
        let (previous, op_lock) = self.entry(session)?;
        let repo = Repository::open(previous.root())?;
        let info = repo.info()?;
        let new_session = self.replace_session(session, repo, Arc::clone(&op_lock))?;
        Ok(Opened {
            session: new_session,
            repo: info,
        })
    }

    pub fn refresh_if_changed(&self, session: u64) -> Result<Option<Opened>, String> {
        let (previous, op_lock) = self.entry(session)?;
        let repo = Repository::open(previous.root())?;
        if repo.head == previous.head
            && repo.branch == previous.branch
            && repo.refs == previous.refs
        {
            return Ok(None);
        }
        let info = repo.info()?;
        let new_session = self.replace_session(session, repo, Arc::clone(&op_lock))?;
        Ok(Some(Opened {
            session: new_session,
            repo: info,
        }))
    }

    fn open_branch_worktree(
        &self,
        session: u64,
        branch: &str,
        path: &str,
    ) -> Result<Opened, String> {
        let (repo, op_lock) = self.entry(session)?;
        let destination = {
            let _operation = op_lock.lock().map_err(|error| error.to_string())?;
            repo.branch_worktree(branch)?
        };
        let destination = destination
            .filter(|destination| destination.to_string_lossy() == path)
            .ok_or("La branche n’est plus active dans ce worktree.")?;
        self.open_repository(&destination, true)
    }

    pub fn checkout(&self, session: u64, branch: &str) -> Result<Checkout, String> {
        self.switch_branch(session, branch, false, false, None)
    }

    pub fn checkout_remote(
        &self,
        session: u64,
        branch: &str,
        reset: bool,
        new_name: Option<&str>,
    ) -> Result<Checkout, String> {
        self.switch_branch(session, branch, true, reset, new_name)
    }

    fn switch_branch(
        &self,
        session: u64,
        branch: &str,
        remote: bool,
        reset: bool,
        new_name: Option<&str>,
    ) -> Result<Checkout, String> {
        let (previous, op_lock) = self.entry(session)?;
        let _write = self.workspace.updater().begin_write();
        let _operation = op_lock.lock().map_err(|error| error.to_string())?;

        // Re-check session still valid after acquiring per-repo lock.
        self.ensure_open(session)?;

        let switched = previous.switch_branch(branch, remote, reset, new_name);
        let repo = Repository::open(previous.root())?;
        let warning = match switched {
            Ok(()) => None,
            Err(error) if previous.head == repo.head && previous.branch == repo.branch => {
                return Err(error);
            }
            Err(error) => Some(error),
        };
        let info = repo.info()?;
        let new_session = self.replace_session(session, repo, Arc::clone(&op_lock))?;
        Ok(Checkout {
            opened: Opened {
                session: new_session,
                repo: info,
            },
            warning,
        })
    }

    pub fn fetch(&self, session: u64) -> Result<Fetch, String> {
        let (repo, op_lock) = self.entry(session)?;
        let _write = self.workspace.updater().begin_write();
        let (updated, warnings) = {
            let _operation = op_lock.lock().map_err(|error| error.to_string())?;
            repo.fetch_remote_branches()?
        };
        let opened = self.refresh(session)?;
        Ok(Fetch {
            opened,
            updated,
            warnings,
        })
    }

    fn refreshed_change(
        &self,
        session: u64,
        change: impl FnOnce(&Repository) -> Result<String, String>,
    ) -> Result<RemoteChange, String> {
        let (previous, op_lock) = self.entry(session)?;
        let _write = self.workspace.updater().begin_write();
        let _operation = op_lock.lock().map_err(|error| error.to_string())?;
        self.ensure_open(session)?;
        let previous_info = previous.info()?;
        let mut message = change(&previous)?;
        let refreshed = Repository::open(previous.root()).and_then(|repo| {
            let info = repo.info()?;
            Ok((repo, info))
        });
        let (session, info) = match refreshed {
            Ok((repo, info)) => {
                let new_session = self.replace_session(session, repo, Arc::clone(&op_lock))?;
                (new_session, info)
            }
            Err(_) => {
                message.push_str(" Actualisez le dépôt pour charger son nouvel état.");
                (session, previous_info)
            }
        };
        Ok(RemoteChange {
            opened: Opened {
                session,
                repo: info,
            },
            message,
        })
    }

    fn create_commit(&self, session: u64, message: &str) -> Result<Opened, String> {
        let (previous, op_lock) = self.entry(session)?;
        let _write = self.workspace.updater().begin_write();
        let _operation = op_lock.lock().map_err(|error| error.to_string())?;
        self.ensure_open(session)?;
        previous.commit_index(message)?;
        let reload_error =
            |error| format!("Commit créé. Actualisez le dépôt pour le retrouver. {error}");
        let repo = Repository::open(previous.root()).map_err(reload_error)?;
        let info = repo.info().map_err(reload_error)?;
        let new_session = self.replace_session(session, repo, Arc::clone(&op_lock))?;
        Ok(Opened {
            session: new_session,
            repo: info,
        })
    }

    fn change_worktree<T>(
        &self,
        session: u64,
        operation: impl FnOnce(&Repository) -> Result<T, String>,
    ) -> Result<T, String> {
        let (repo, op_lock) = self.entry(session)?;
        let _write = self.workspace.updater().begin_write();
        let _operation = op_lock.lock().map_err(|error| error.to_string())?;
        self.ensure_open(session)?;
        let result = operation(&repo);
        self.workspace.updater().invalidate(repo.root());
        result
    }

    fn rewrite_status(&self, session: u64) -> Result<Status, String> {
        let repo = self.repository(session)?;
        let mut rewrites = self.rewrites.lock().map_err(|error| error.to_string())?;
        let history = rewrites.entry(repo.root().to_path_buf()).or_default();
        Ok(history.status(&repo))
    }

    fn rewrite(&self, session: u64, action: Action<'_>) -> Result<Opened, String> {
        let (previous, op_lock) = self.entry(session)?;
        let _write = self.workspace.updater().begin_write();
        let _operation = op_lock.lock().map_err(|error| error.to_string())?;
        self.ensure_open(session)?;
        {
            let mut rewrites = self.rewrites.lock().map_err(|error| error.to_string())?;
            let history = rewrites.entry(previous.root().to_path_buf()).or_default();
            history.apply(&previous, action)?;
        }
        let reload_error = |error| {
            format!("Réécriture appliquée. Actualisez le dépôt pour charger la branche. {error}")
        };
        let repo = Repository::open(previous.root()).map_err(reload_error)?;
        let info = repo.info().map_err(reload_error)?;
        let new_session = self.replace_session(session, repo, Arc::clone(&op_lock))?;
        Ok(Opened {
            session: new_session,
            repo: info,
        })
    }

    pub fn request(&self, session: u64, request: Request) -> Result<Value, String> {
        let repo = self.repository(session)?;
        let value = match request {
            Request::BranchWorktree { branch } => serde_json::to_value(
                repo.branch_worktree(&branch)?
                    .map(|path| path.to_string_lossy().into_owned()),
            ),
            Request::OpenBranchWorktree { branch, path } => {
                serde_json::to_value(self.open_branch_worktree(session, &branch, &path)?)
            }
            Request::CheckoutCommit { id } => {
                serde_json::to_value(self.refreshed_change(session, |repo| {
                    let id = crate::valid_id(&id)?;
                    crate::run(
                        repo.root(),
                        &[
                            "switch",
                            "--detach",
                            "--no-overwrite-ignore",
                            "--no-recurse-submodules",
                            "--",
                            id,
                        ],
                        &[],
                    )?;
                    Ok("HEAD détachée sur le commit sélectionné.".into())
                })?)
            }
            Request::CreateTag { id, name, message } => {
                serde_json::to_value(self.refreshed_change(session, |repo| {
                    let id = crate::valid_id(&id)?;
                    let name = name.trim();
                    if name.is_empty() || name.starts_with('-') {
                        return Err("Nom de tag invalide.".into());
                    }
                    if let Some(message) = message {
                        if message.trim().is_empty() {
                            return Err("Saisissez une annotation.".into());
                        }
                        crate::run(
                            repo.root(),
                            &["tag", "-a", "-F", "-", "--", name, id],
                            message.as_bytes(),
                        )?;
                    } else {
                        crate::run(repo.root(), &["tag", "--no-sign", "--", name, id], &[])?;
                    }
                    Ok(format!("Tag « {name} » créé."))
                })?)
            }
            Request::SetUpstream { upstream } => {
                serde_json::to_value(self.refreshed_change(session, |repo| {
                    let (local, _) = repo.rewrite_head()?;
                    if !repo
                        .refs
                        .iter()
                        .any(|r| r.kind == "remote" && r.name == upstream)
                    {
                        return Err("Branche distante introuvable.".into());
                    }
                    crate::run(
                        repo.root(),
                        &[
                            "branch",
                            &format!("--set-upstream-to=refs/remotes/{upstream}"),
                            "--",
                            local
                                .strip_prefix("refs/heads/")
                                .ok_or("Branche locale invalide.")?,
                        ],
                        &[],
                    )?;
                    Ok(format!("Suivi de « {upstream} » configuré."))
                })?)
            }
            Request::DeleteRemoteBranch {
                remote,
                branch,
                url,
                expected,
            } => serde_json::to_value(self.refreshed_change(session, |repo| {
                repo.delete_remote_branch(&remote, &branch, &url, &expected)
            })?),
            Request::CommitPatch { id } => {
                let id = crate::valid_id(&id)?;
                let bytes = crate::run(
                    repo.root(),
                    &["format-patch", "--stdout", "--binary", "-1", id, "--"],
                    &[],
                )?;
                if bytes.is_empty() {
                    return Err("Aucun patch pour ce commit.".into());
                }
                serde_json::to_value(String::from_utf8(bytes).map_err(|_| "Patch non UTF-8.")?)
            }
            Request::ApplyPatch { patch } => {
                serde_json::to_value(self.refreshed_change(session, |repo| {
                    repo.rewrite_head()?;
                    crate::run(
                        repo.root(),
                        &["apply", "--whitespace=nowarn", "-"],
                        patch.as_bytes(),
                    )?;
                    Ok("Patch appliqué à la copie de travail.".into())
                })?)
            }
            Request::RemoteOptions => serde_json::to_value(repo.remote_options()?),
            Request::PushBranch {
                remote,
                branch,
                url,
                set_upstream,
            } => serde_json::to_value(self.refreshed_change(session, |repo| {
                repo.push_branch(&remote, &branch, &url, set_upstream)
            })?),
            Request::PullBranch {
                remote,
                branch,
                url,
            } => serde_json::to_value(
                self.refreshed_change(session, |repo| repo.pull_branch(&remote, &branch, &url))?,
            ),
            Request::Page { offset, limit } => serde_json::to_value(repo.page(offset, limit)?),
            Request::SoloPage { offset, limit, tip } => {
                serde_json::to_value(repo.page_at(offset, limit, Some(&tip))?)
            }
            Request::Search { query, scope } => serde_json::to_value(repo.search(&query, &scope)?),
            Request::SoloSearch { query, tip } => {
                serde_json::to_value(repo.search_at(&query, &[], Some(&tip))?)
            }
            Request::Scope { tips } => serde_json::to_value(repo.filter_membership(&tips)?),
            Request::FirstParent { tip, candidates } => {
                serde_json::to_value(repo.first_parent_matches(&tip, &candidates)?)
            }
            Request::Commit { id } => serde_json::to_value(repo.commit(&id)?),
            Request::CommitDetails { id } => serde_json::to_value(repo.commit_details(&id)?),
            Request::TreeFiles { rev } => serde_json::to_value(repo.tree_files(&rev)?),
            Request::FileContent { rev, key } => {
                serde_json::to_value(repo.file_content(rev.as_deref(), &key)?)
            }
            Request::RestoreCommitFile { id, key } => {
                self.change_worktree(session, |repo| repo.restore_commit_file(&id, &key))?;
                Ok(Value::Null)
            }
            Request::LocalFileExists { key } => Ok(Value::Bool(repo.local_file(&key).is_ok())),
            Request::TrashFile { key } => {
                self.change_worktree(session, |repo| repo.trash_file(&key))?;
                Ok(Value::Null)
            }
            Request::ExternalDiff {
                from,
                to,
                key,
                old_key,
            } => {
                repo.external_diff(from.as_deref(), to.as_deref(), &key, old_key.as_deref())?;
                Ok(Value::Null)
            }
            Request::OpenExternalEditor { key, line, editor } => {
                repo.open_external_editor(&key, line, editor.as_deref())?;
                Ok(Value::Null)
            }
            Request::Compare { from, to } => {
                serde_json::to_value(repo.compare(from.as_deref(), &to)?)
            }
            Request::Patch {
                from,
                to,
                key,
                old_key,
                ignore_whitespace,
                context_lines,
            } => serde_json::to_value(repo.patch_with_options(
                from.as_deref(),
                &to,
                &key,
                old_key.as_deref(),
                ignore_whitespace,
                context_lines,
            )?),
            Request::RewriteStatus => serde_json::to_value(self.rewrite_status(session)?),
            Request::RebasePlan { base } => {
                serde_json::to_value(self.change_worktree(session, |repo| repo.rebase_plan(&base))?)
            }
            Request::CherryPick { ids } => {
                serde_json::to_value(self.rewrite(session, Action::CherryPick(&ids))?)
            }
            Request::InteractiveRebase { base, onto, steps } => {
                serde_json::to_value(self.rewrite(
                    session,
                    Action::Rebase {
                        base: &base,
                        onto: &onto,
                        steps: &steps,
                    },
                )?)
            }
            Request::UndoRewrite => serde_json::to_value(self.rewrite(session, Action::Undo)?),
            Request::RedoRewrite => serde_json::to_value(self.rewrite(session, Action::Redo)?),
            Request::Worktree => serde_json::to_value(repo.worktree()?),
            Request::UpdateIndexFile { area, key } => serde_json::to_value(
                self.change_worktree(session, |repo| repo.update_index_file(area, &key))?,
            ),
            Request::UpdateIndexSelection {
                area,
                key,
                expected_patch,
                hunk_index,
                line_index,
            } => serde_json::to_value(self.change_worktree(session, |repo| {
                repo.update_index_selection(area, &key, &expected_patch, hunk_index, line_index)
            })?),
            Request::CreateCommit { message } => {
                serde_json::to_value(self.create_commit(session, &message)?)
            }
            Request::RestoreWorktreeFile { area, key } => serde_json::to_value(
                self.change_worktree(session, |repo| repo.restore_worktree(Some((area, &key))))?,
            ),
            Request::DiscardTrackedWorktree => serde_json::to_value(
                self.change_worktree(session, |repo| repo.restore_worktree(None))?,
            ),
            Request::CompareWorktree { base, reverse } => {
                serde_json::to_value(repo.compare_worktree(&base, reverse)?)
            }
            Request::WorktreePatch {
                area,
                base,
                reverse,
                key,
                old_key,
                ignore_whitespace,
                context_lines,
            } => serde_json::to_value(repo.worktree_patch_with_options(
                area,
                base.as_deref(),
                reverse,
                &key,
                old_key.as_deref(),
                ignore_whitespace,
                context_lines,
            )?),
            Request::Stashes => serde_json::to_value(repo.stashes()?),
            Request::StashFiles { id } => serde_json::to_value(repo.stash_files(&id)?),
            Request::StashPatch {
                id,
                source,
                key,
                old_key,
            } => serde_json::to_value(repo.stash_patch(&id, source, &key, old_key.as_deref())?),
            Request::CreateStash {
                message,
                include_untracked,
            } => serde_json::to_value(self.change_worktree(session, |repo| {
                repo.create_stash(&message, include_untracked)
            })?),
            Request::ApplyStash { id } => {
                self.change_worktree(session, |repo| repo.apply_stash(&id))?;
                Ok(Value::Null)
            }
            Request::DropStash { stash } => {
                self.change_worktree(session, |repo| repo.drop_stash(&stash))?;
                Ok(Value::Null)
            }
            Request::PopStash { stash } => {
                serde_json::to_value(self.change_worktree(session, |repo| repo.pop_stash(&stash))?)
            }
            Request::RestoreStashFile { id, source, key } => {
                self.change_worktree(session, |repo| repo.restore_stash_file(&id, source, &key))?;
                Ok(Value::Null)
            }
            Request::History { id, key } => serde_json::to_value(repo.history(&id, &key)?),
            Request::Blame { id, key } => serde_json::to_value(repo.blame(&id, &key)?),
            // Jalon 4 handlers
            Request::WorktreesList => {
                serde_json::to_value(worktree_mgmt::list_worktrees(repo.root())?)
            }
            Request::WorktreeAdd {
                path,
                branch,
                create_new_branch,
                start_point,
            } => serde_json::to_value(self.change_worktree(session, |r| {
                worktree_mgmt::add_worktree(
                    r.root(),
                    &path,
                    &branch,
                    create_new_branch,
                    start_point.as_deref(),
                )
            })?),
            Request::WorktreeLock { path, lock, reason } => {
                serde_json::to_value(self.change_worktree(session, |r| {
                    worktree_mgmt::set_worktree_lock(r.root(), &path, lock, reason.as_deref())
                })?)
            }
            Request::WorktreeRemove { path, force } => {
                let entries = self.change_worktree(session, |r| {
                    worktree_mgmt::remove_worktree(r.root(), &path, force)
                })?;
                self.workspace.remove_path(Path::new(&path));
                serde_json::to_value(entries)
            }
            Request::WorktreePrune => {
                let entries =
                    self.change_worktree(session, |r| worktree_mgmt::prune_worktrees(r.root()))?;
                self.workspace.prune_missing_paths();
                serde_json::to_value(entries)
            }
            Request::MergeTreePreview { ours, theirs } => {
                serde_json::to_value(conflicts::merge_tree_preview(repo.root(), &ours, &theirs)?)
            }
            Request::OperationState => {
                serde_json::to_value(conflicts::operation_state(repo.root())?)
            }
            Request::ReadConflictFile { key } => {
                serde_json::to_value(conflicts::read_conflict_file(repo.root(), &key)?)
            }
            Request::ResolveConflictText { key, content } => {
                serde_json::to_value(self.change_worktree(session, |r| {
                    conflicts::resolve_conflict_text(r.root(), &key, &content)
                })?)
            }
            Request::ResolveConflictSpecial { key, choice } => {
                serde_json::to_value(self.change_worktree(session, |r| {
                    conflicts::resolve_conflict_special(r.root(), &key, choice)
                })?)
            }
            Request::OperationControl { control } => {
                let message = self.change_worktree(session, |r| {
                    conflicts::operation_control(r.root(), &control)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "message": message }))
            }
            Request::CreateBranch {
                name,
                start_point,
                checkout,
            } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::create_branch(
                        r.root(),
                        &name,
                        start_point.as_deref(),
                        checkout,
                        &mut undo,
                    )
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::RenameBranch { old_name, new_name } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::rename_branch(r.root(), &old_name, &new_name, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::DeleteBranch { name, force } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::delete_branch(r.root(), &name, force, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::MergeBranch { source, mode } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::merge_branch(r.root(), &source, mode, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::RebaseBranch { onto } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::rebase_branch(r.root(), &onto, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::FastForwardBranch { branch, target } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::fast_forward_branch(r.root(), &branch, &target, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::ResetBranch { target, mode } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::reset_branch(r.root(), &target, mode, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::RevertCommit { id } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::revert_commit(r.root(), &id, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::PullBranchMode {
                remote,
                branch,
                mode,
            } => {
                let accounts = self.profiles.accounts();
                let res = self.change_worktree(session, |r| {
                    let url = crate::identity::repo_origin_url(r.root()).unwrap_or_default();
                    let auth_env = forge::auth_env_for_url(&url, &accounts);
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::pull_with_mode(
                        r.root(),
                        &remote,
                        &branch,
                        mode,
                        &auth_env,
                        &mut undo,
                    )
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::PushBranchOptions {
                remote,
                branch,
                set_upstream,
                force_with_lease,
                push_tags,
                no_verify,
            } => {
                let accounts = self.profiles.accounts();
                let res = self.change_worktree(session, |r| {
                    let url = crate::identity::repo_origin_url(r.root()).unwrap_or_default();
                    let auth_env = forge::auth_env_for_url(&url, &accounts);
                    branch_ops::push_with_options(
                        r.root(),
                        &remote,
                        &branch,
                        set_upstream,
                        force_with_lease,
                        push_tags,
                        no_verify,
                        &auth_env,
                    )
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
            }
            Request::CreateCommitOptions { message, no_verify } => {
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::commit_with_options(r.root(), &message, no_verify, &mut undo)
                })?;
                if res.status == "hook_failed" {
                    serde_json::to_value(
                        serde_json::json!({ "opened": Value::Null, "result": res }),
                    )
                } else {
                    let opened = self.refresh(session)?;
                    serde_json::to_value(serde_json::json!({ "opened": opened, "result": res }))
                }
            }
            Request::UndoStatus => {
                let undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                serde_json::to_value(undo.status(repo.root()))
            }
            Request::UndoOp => {
                let message = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    undo.undo(r.root())
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "message": message }))
            }
            Request::RedoOp => {
                let message = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    undo.redo(r.root())
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "message": message }))
            }
            Request::ActivityLogs { limit } => {
                serde_json::to_value(activity::global_log().list(limit))
            }
            Request::ClearActivityLogs => {
                activity::global_log().clear();
                Ok(Value::Null)
            }
            // Jalon 5 handlers
            Request::SearchDiffContent {
                query,
                regex,
                limit,
            } => serde_json::to_value(advanced_git::search_diff_content(
                repo.root(),
                &query,
                regex,
                limit.unwrap_or(50),
            )?),
            Request::BisectStatus => {
                serde_json::to_value(advanced_git::bisect_status(repo.root())?)
            }
            Request::BisectStart { bad, good } => {
                let status = self.change_worktree(session, |r| {
                    advanced_git::bisect_start(r.root(), &bad, &good)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "bisect": status }))
            }
            Request::BisectStep { verdict } => {
                let status = self
                    .change_worktree(session, |r| advanced_git::bisect_step(r.root(), &verdict))?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "bisect": status }))
            }
            Request::BisectReset => {
                let status =
                    self.change_worktree(session, |r| advanced_git::bisect_reset(r.root()))?;
                let opened = self.refresh(session)?;
                serde_json::to_value(serde_json::json!({ "opened": opened, "bisect": status }))
            }
            Request::SubmodulesList => {
                serde_json::to_value(advanced_git::submodules_list(repo.root())?)
            }
            Request::SubmoduleUpdate { init } => serde_json::to_value(
                self.change_worktree(session, |r| advanced_git::submodule_update(r.root(), init))?,
            ),
            Request::LfsStatus => serde_json::to_value(advanced_git::lfs_status(repo.root())),
            Request::LfsPull => serde_json::to_value(
                self.change_worktree(session, |r| advanced_git::lfs_pull(r.root()))?,
            ),
            Request::StartBranchFromIssue { number, title } => {
                let name = crate::launchpad::branch_name_from_issue(number, &title);
                let res = self.change_worktree(session, |r| {
                    let mut undo = self.undo_log.lock().map_err(|e| e.to_string())?;
                    branch_ops::create_branch(r.root(), &name, None, true, &mut undo)
                })?;
                let opened = self.refresh(session)?;
                serde_json::to_value(
                    serde_json::json!({ "opened": opened, "branch": name, "result": res }),
                )
            }
            Request::RefreshIfChanged => serde_json::to_value(self.refresh_if_changed(session)?),
        };
        value.map_err(|error| error.to_string())
    }
}
