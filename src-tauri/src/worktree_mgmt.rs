use crate::activity::run_git_logged;
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    pub path: String,
    pub name: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub is_main: bool,
    pub is_bare: bool,
    pub is_detached: bool,
    pub locked: bool,
    pub lock_reason: Option<String>,
    pub prunable: bool,
    pub prune_reason: Option<String>,
}

pub fn list_worktrees(root: &Path) -> Result<Vec<WorktreeEntry>, String> {
    let (entry, stdout) = run_git_logged(root, &["worktree", "list", "--porcelain", "-z"], &[])?;
    if !entry.ok {
        return Err(entry.stderr);
    }
    Ok(parse_porcelain_z(&stdout))
}

pub fn parse_porcelain_z(bytes: &[u8]) -> Vec<WorktreeEntry> {
    let fields: Vec<&[u8]> = bytes.split(|b| *b == 0).collect();
    let mut entries = Vec::new();
    for (idx, record) in fields.split(|f| f.is_empty()).enumerate() {
        let Some((first, rest)) = record.split_first() else {
            continue;
        };
        let Some(path_bytes) = first.strip_prefix(b"worktree ") else {
            continue;
        };
        let Ok(path) = crate::platform::git_path(path_bytes) else {
            continue;
        };
        let path_buf = PathBuf::from(path);
        let path_str = path_buf.to_string_lossy().into_owned();
        let name = path_buf
            .file_name()
            .unwrap_or(path_buf.as_os_str())
            .to_string_lossy()
            .into_owned();

        let mut head = None;
        let mut branch = None;
        let mut is_bare = false;
        let mut is_detached = false;
        let mut locked = false;
        let mut lock_reason = None;
        let mut prunable = false;
        let mut prune_reason = None;

        for attr in rest {
            let line = String::from_utf8_lossy(attr);
            if let Some(h) = line.strip_prefix("HEAD ") {
                head = Some(h.to_owned());
            } else if let Some(b) = line.strip_prefix("branch ") {
                branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).to_owned());
            } else if line == "bare" {
                is_bare = true;
            } else if line == "detached" {
                is_detached = true;
            } else if line == "locked" {
                locked = true;
            } else if let Some(reason) = line.strip_prefix("locked ") {
                locked = true;
                lock_reason = Some(reason.to_owned());
            } else if line == "prunable" {
                prunable = true;
            } else if let Some(reason) = line.strip_prefix("prunable ") {
                prunable = true;
                prune_reason = Some(reason.to_owned());
            }
        }

        entries.push(WorktreeEntry {
            path: path_str,
            name,
            head,
            branch,
            is_main: idx == 0,
            is_bare,
            is_detached,
            locked,
            lock_reason,
            prunable,
            prune_reason,
        });
    }
    entries
}

pub fn add_worktree(
    root: &Path,
    dest_path: &str,
    branch: &str,
    create_new_branch: bool,
    start_point: Option<&str>,
) -> Result<WorktreeEntry, String> {
    let dest = dest_path.trim();
    let branch = branch.trim();
    if dest.is_empty() || dest.starts_with('-') {
        return Err("Chemin de worktree invalide.".into());
    }
    if branch.is_empty() || branch.starts_with('-') {
        return Err("Nom de branche invalide.".into());
    }
    let mut args = vec!["worktree", "add"];
    if create_new_branch {
        args.push("-b");
        args.push(branch);
        args.push(dest);
        if let Some(sp) = start_point
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('-'))
        {
            args.push(sp);
        }
    } else {
        args.push(dest);
        args.push(branch);
    }
    let (entry, _) = run_git_logged(root, &args, &[])?;
    if !entry.ok {
        return Err(if entry.stderr.trim().is_empty() {
            "Impossible de créer le worktree.".into()
        } else {
            entry.stderr.trim().to_owned()
        });
    }
    let canonical = Path::new(dest)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(dest));
    let all = list_worktrees(root)?;
    all.into_iter()
        .find(|w| {
            Path::new(&w.path)
                .canonicalize()
                .map(|p| p == canonical)
                .unwrap_or(w.path == dest)
        })
        .ok_or_else(|| "Worktree créé mais introuvable dans la liste.".into())
}

pub fn set_worktree_lock(
    root: &Path,
    path: &str,
    lock: bool,
    reason: Option<&str>,
) -> Result<Vec<WorktreeEntry>, String> {
    let mut args = vec!["worktree", if lock { "lock" } else { "unlock" }];
    if lock && let Some(r) = reason.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--reason");
        args.push(r);
    }
    args.push(path);
    let (entry, _) = run_git_logged(root, &args, &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    list_worktrees(root)
}

fn resolve_main_worktree(root: &Path) -> Option<PathBuf> {
    if !root.is_dir() {
        return None;
    }
    list_worktrees(root)
        .ok()?
        .into_iter()
        .find(|w| w.is_main)
        .map(|w| PathBuf::from(w.path))
        .filter(|p| p.is_dir())
}

pub fn remove_worktree(root: &Path, path: &str, force: bool) -> Result<Vec<WorktreeEntry>, String> {
    let target = path.trim();
    if target.is_empty() || target.starts_with('-') {
        return Err("Chemin de worktree invalide.".into());
    }
    // Always execute removal and post-removal listing from the main worktree root
    // so deleting the currently open linked worktree does not fail with ENOENT (os error 2)
    // when Git or `list_worktrees` runs against the deleted directory.
    let exec_root = resolve_main_worktree(root).unwrap_or_else(|| root.to_path_buf());
    if !exec_root.is_dir() {
        return Err("Dépôt principal introuvable pour supprimer ce worktree.".into());
    }
    let target_path = Path::new(target);
    if !target_path.exists() {
        // Worktree directory was already removed externally: prune its stale registration.
        let (entry, _) = run_git_logged(&exec_root, &["worktree", "prune"], &[])?;
        if !entry.ok {
            return Err(entry.stderr.trim().to_owned());
        }
        return list_worktrees(&exec_root);
    }
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(target);
    let (entry, _) = run_git_logged(&exec_root, &args, &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    list_worktrees(&exec_root)
}

pub fn prune_worktrees(root: &Path) -> Result<Vec<WorktreeEntry>, String> {
    let exec_root = resolve_main_worktree(root).unwrap_or_else(|| root.to_path_buf());
    if !exec_root.is_dir() {
        return Err("Dépôt introuvable pour nettoyer les worktrees.".into());
    }
    let (entry, _) = run_git_logged(&exec_root, &["worktree", "prune"], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    list_worktrees(&exec_root)
}
