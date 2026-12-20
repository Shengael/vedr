use crate::activity::{ActivityEntry, run_git_logged};
use crate::conflicts::{OperationState, operation_state};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MergeMode {
    Default,
    NoFf,
    FfOnly,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PullMode {
    FfOnly,
    Merge,
    Rebase,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOpResult {
    pub status: String, // "ok" | "conflict" | "hook_failed"
    pub message: String,
    pub operation_state: Option<OperationState>,
    pub hook_entry: Option<ActivityEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoStatus {
    pub undo: Option<String>,
    pub redo: Option<String>,
    pub undo_count: usize,
    pub redo_count: usize,
}

#[derive(Debug, Clone)]
pub enum UndoAction {
    MoveBranch {
        branch: String,
        before: String,
        after: String,
    },
    Checkout {
        before_branch: Option<String>,
        before_head: String,
        after_branch: Option<String>,
        after_head: String,
    },
    CreateBranch {
        branch: String,
        tip: String,
    },
    DeleteBranch {
        branch: String,
        tip: String,
    },
    RenameBranch {
        old_name: String,
        new_name: String,
    },
}

#[derive(Debug, Clone)]
pub struct UndoEntry {
    pub label: String,
    pub action: UndoAction,
}

#[derive(Default)]
pub struct ExtendedUndoLog {
    per_repo: HashMap<PathBuf, (Vec<UndoEntry>, Vec<UndoEntry>)>,
}

impl ExtendedUndoLog {
    pub fn push(&mut self, root: &Path, label: impl Into<String>, action: UndoAction) {
        let (undo, redo) = self.per_repo.entry(root.to_path_buf()).or_default();
        undo.push(UndoEntry {
            label: label.into(),
            action,
        });
        if undo.len() > 40 {
            undo.remove(0);
        }
        redo.clear();
    }

    pub fn status(&self, root: &Path) -> UndoStatus {
        let (undo, redo) = self
            .per_repo
            .get(root)
            .map(|(u, r)| (u.as_slice(), r.as_slice()))
            .unwrap_or((&[], &[]));
        UndoStatus {
            undo: undo.last().map(|e| e.label.clone()),
            redo: redo.last().map(|e| e.label.clone()),
            undo_count: undo.len(),
            redo_count: redo.len(),
        }
    }

    pub fn undo(&mut self, root: &Path) -> Result<String, String> {
        let (undo, redo) = self.per_repo.entry(root.to_path_buf()).or_default();
        let Some(entry) = undo.pop() else {
            return Err("Aucune opération à annuler.".into());
        };
        if let Err(err) = apply_undo_action(root, &entry.action, true) {
            undo.push(entry);
            return Err(err);
        }
        let label = entry.label.clone();
        redo.push(entry);
        Ok(format!("Annulé : {label}"))
    }

    pub fn redo(&mut self, root: &Path) -> Result<String, String> {
        let (undo, redo) = self.per_repo.entry(root.to_path_buf()).or_default();
        let Some(entry) = redo.pop() else {
            return Err("Aucune opération à rétablir.".into());
        };
        if let Err(err) = apply_undo_action(root, &entry.action, false) {
            redo.push(entry);
            return Err(err);
        }
        let label = entry.label.clone();
        undo.push(entry);
        Ok(format!("Rétabli : {label}"))
    }
}

fn apply_undo_action(root: &Path, action: &UndoAction, is_undo: bool) -> Result<(), String> {
    match action {
        UndoAction::MoveBranch {
            branch,
            before,
            after,
        } => {
            let target = if is_undo { before } else { after };
            let active = current_branch(root);
            if active.as_deref() == Some(branch.as_str()) {
                let (e, _) = run_git_logged(root, &["reset", "--mixed", target], &[])?;
                if !e.ok {
                    return Err(e.stderr.trim().to_owned());
                }
            } else {
                let full_ref = format!("refs/heads/{branch}");
                let (e, _) = run_git_logged(root, &["update-ref", &full_ref, target], &[])?;
                if !e.ok {
                    return Err(e.stderr.trim().to_owned());
                }
            }
        }
        UndoAction::Checkout {
            before_branch,
            before_head,
            after_branch,
            after_head,
        } => {
            let (target_branch, target_head) = if is_undo {
                (before_branch, before_head)
            } else {
                (after_branch, after_head)
            };
            let target = target_branch.as_deref().unwrap_or(target_head.as_str());
            let (e, _) = run_git_logged(root, &["checkout", target], &[])?;
            if !e.ok {
                return Err(e.stderr.trim().to_owned());
            }
        }
        UndoAction::CreateBranch { branch, tip } => {
            if is_undo {
                let (e, _) = run_git_logged(root, &["branch", "-D", branch], &[])?;
                if !e.ok {
                    return Err(e.stderr.trim().to_owned());
                }
            } else {
                let (e, _) = run_git_logged(root, &["branch", branch, tip], &[])?;
                if !e.ok {
                    return Err(e.stderr.trim().to_owned());
                }
            }
        }
        UndoAction::DeleteBranch { branch, tip } => {
            if is_undo {
                let (e, _) = run_git_logged(root, &["branch", branch, tip], &[])?;
                if !e.ok {
                    return Err(e.stderr.trim().to_owned());
                }
            } else {
                let (e, _) = run_git_logged(root, &["branch", "-D", branch], &[])?;
                if !e.ok {
                    return Err(e.stderr.trim().to_owned());
                }
            }
        }
        UndoAction::RenameBranch { old_name, new_name } => {
            let (from, to) = if is_undo {
                (new_name, old_name)
            } else {
                (old_name, new_name)
            };
            let (e, _) = run_git_logged(root, &["branch", "-m", from, to], &[])?;
            if !e.ok {
                return Err(e.stderr.trim().to_owned());
            }
        }
    }
    Ok(())
}

pub fn current_branch(root: &Path) -> Option<String> {
    let (e, out) =
        run_git_logged(root, &["symbolic-ref", "--quiet", "--short", "HEAD"], &[]).ok()?;
    if !e.ok {
        return None;
    }
    let s = String::from_utf8_lossy(&out).trim().to_owned();
    (!s.is_empty()).then_some(s)
}

pub fn rev_parse_head(root: &Path) -> Option<String> {
    let (e, out) = run_git_logged(root, &["rev-parse", "--verify", "HEAD^{commit}"], &[]).ok()?;
    if !e.ok {
        return None;
    }
    let s = String::from_utf8_lossy(&out).trim().to_owned();
    (!s.is_empty()).then_some(s)
}

pub fn rev_parse_ref(root: &Path, reference: &str) -> Option<String> {
    let (e, out) = run_git_logged(root, &["rev-parse", "--verify", reference], &[]).ok()?;
    if !e.ok {
        return None;
    }
    let s = String::from_utf8_lossy(&out).trim().to_owned();
    (!s.is_empty()).then_some(s)
}

fn validate_ref_name(name: &str) -> Result<&str, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.contains("..") {
        return Err("Nom de branche Git invalide.".into());
    }
    Ok(trimmed)
}

pub fn create_branch(
    root: &Path,
    name: &str,
    start_point: Option<&str>,
    checkout: bool,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let name = validate_ref_name(name)?;
    let before_branch = current_branch(root);
    let before_head = rev_parse_head(root);
    let mut args = if checkout {
        vec!["checkout", "-b", name]
    } else {
        vec!["branch", name]
    };
    if let Some(sp) = start_point
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('-'))
    {
        args.push(sp);
    }
    let (entry, _) = run_git_logged(root, &args, &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    if let Some(tip) = rev_parse_ref(root, &format!("refs/heads/{name}")) {
        if checkout {
            if let Some(bh) = before_head {
                undo.push(
                    root,
                    format!("Créer & basculer sur {name}"),
                    UndoAction::Checkout {
                        before_branch,
                        before_head: bh,
                        after_branch: Some(name.to_owned()),
                        after_head: tip,
                    },
                );
            }
        } else {
            undo.push(
                root,
                format!("Créer la branche {name}"),
                UndoAction::CreateBranch {
                    branch: name.to_owned(),
                    tip,
                },
            );
        }
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("Branche « {name} » créée."),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn rename_branch(
    root: &Path,
    old_name: &str,
    new_name: &str,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let old_name = validate_ref_name(old_name)?;
    let new_name = validate_ref_name(new_name)?;
    let (entry, _) = run_git_logged(root, &["branch", "-m", old_name, new_name], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    undo.push(
        root,
        format!("Renommer {old_name} → {new_name}"),
        UndoAction::RenameBranch {
            old_name: old_name.to_owned(),
            new_name: new_name.to_owned(),
        },
    );
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("Branche renommée en « {new_name} »."),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn delete_branch(
    root: &Path,
    name: &str,
    force: bool,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let name = validate_ref_name(name)?;
    let tip = rev_parse_ref(root, &format!("refs/heads/{name}"));
    let flag = if force { "-D" } else { "-d" };
    let (entry, _) = run_git_logged(root, &["branch", flag, name], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    if let Some(tip) = tip {
        undo.push(
            root,
            format!("Supprimer la branche {name}"),
            UndoAction::DeleteBranch {
                branch: name.to_owned(),
                tip,
            },
        );
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("Branche « {name} » supprimée."),
        operation_state: None,
        hook_entry: None,
    })
}

/// Fast-forwards a non-active local branch without checking it out via `git update-ref`.
pub fn fast_forward_branch(
    root: &Path,
    branch: &str,
    target: &str,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let branch = validate_ref_name(branch)?;
    let target = target.trim();
    if target.is_empty() || target.starts_with('-') {
        return Err("Cible de fast-forward invalide.".into());
    }
    if current_branch(root).as_deref() == Some(branch) {
        return merge_branch(root, target, MergeMode::FfOnly, undo);
    }
    let full_ref = format!("refs/heads/{branch}");
    let old_oid = rev_parse_ref(root, &full_ref)
        .ok_or_else(|| format!("Branche locale « {branch} » introuvable."))?;
    let new_oid = rev_parse_ref(root, target)
        .ok_or_else(|| format!("Référence cible « {target} » introuvable."))?;
    if old_oid == new_oid {
        return Ok(GitOpResult {
            status: "ok".into(),
            message: format!("La branche « {branch} » est déjà à jour."),
            operation_state: None,
            hook_entry: None,
        });
    }
    let (anc, _) = run_git_logged(
        root,
        &["merge-base", "--is-ancestor", &old_oid, &new_oid],
        &[],
    )?;
    if !anc.ok {
        return Err(format!(
            "Avance rapide impossible : « {branch} » n’est pas un ancêtre de « {target} »."
        ));
    }
    let (entry, _) = run_git_logged(root, &["update-ref", &full_ref, &new_oid, &old_oid], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    undo.push(
        root,
        format!("Fast-forward {branch}"),
        UndoAction::MoveBranch {
            branch: branch.to_owned(),
            before: old_oid,
            after: new_oid,
        },
    );
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("Branche « {branch} » avancée en fast-forward sur « {target} »."),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn merge_branch(
    root: &Path,
    source: &str,
    mode: MergeMode,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let source = source.trim();
    if source.is_empty() || source.starts_with('-') {
        return Err("Branche source invalide.".into());
    }
    let branch = current_branch(root);
    let before = rev_parse_head(root);
    let mut args = vec!["merge", "--no-edit"];
    match mode {
        MergeMode::Default => {}
        MergeMode::NoFf => args.push("--no-ff"),
        MergeMode::FfOnly => args.push("--ff-only"),
    }
    args.push(source);
    let (entry, _) = run_git_logged(root, &args, &[])?;
    if !entry.ok {
        let op = operation_state(root)?;
        if op.kind != "none" || !op.conflicts.is_empty() {
            return Ok(GitOpResult {
                status: "conflict".into(),
                message: format!(
                    "Conflits de fusion détectés sur {} fichier(s).",
                    op.conflicts.len()
                ),
                operation_state: Some(op),
                hook_entry: None,
            });
        }
        return Err(if entry.stderr.trim().is_empty() {
            entry.stdout.trim().to_owned()
        } else {
            entry.stderr.trim().to_owned()
        });
    }
    if let (Some(branch), Some(before), Some(after)) = (branch, before, rev_parse_head(root))
        && before != after
    {
        undo.push(
            root,
            format!("Fusion de {source}"),
            UndoAction::MoveBranch {
                branch,
                before,
                after,
            },
        );
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("« {source} » fusionnée."),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn rebase_branch(
    root: &Path,
    onto: &str,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let onto = onto.trim();
    if onto.is_empty() || onto.starts_with('-') {
        return Err("Base de rebase invalide.".into());
    }
    let branch = current_branch(root);
    let before = rev_parse_head(root);
    let (entry, _) = run_git_logged(root, &["rebase", onto], &[])?;
    if !entry.ok {
        let op = operation_state(root)?;
        if op.kind != "none" || !op.conflicts.is_empty() {
            return Ok(GitOpResult {
                status: "conflict".into(),
                message: format!(
                    "Conflits de rebase détectés sur {} fichier(s).",
                    op.conflicts.len()
                ),
                operation_state: Some(op),
                hook_entry: None,
            });
        }
        return Err(entry.stderr.trim().to_owned());
    }
    if let (Some(branch), Some(before), Some(after)) = (branch, before, rev_parse_head(root))
        && before != after
    {
        undo.push(
            root,
            format!("Rebase sur {onto}"),
            UndoAction::MoveBranch {
                branch,
                before,
                after,
            },
        );
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("Branche rebasée sur « {onto} »."),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn reset_branch(
    root: &Path,
    target: &str,
    mode: ResetMode,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let target = target.trim();
    if target.is_empty() || target.starts_with('-') {
        return Err("Cible de reset invalide.".into());
    }
    let branch = current_branch(root);
    let before = rev_parse_head(root);
    let flag = match mode {
        ResetMode::Soft => "--soft",
        ResetMode::Mixed => "--mixed",
        ResetMode::Hard => "--hard",
    };
    let (entry, _) = run_git_logged(root, &["reset", flag, target], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    if let (Some(branch), Some(before), Some(after)) = (branch, before, rev_parse_head(root))
        && before != after
    {
        undo.push(
            root,
            format!("Reset {flag}"),
            UndoAction::MoveBranch {
                branch,
                before,
                after,
            },
        );
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("Reset ({flag}) effectué vers {target}."),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn revert_commit(
    root: &Path,
    commit_id: &str,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let commit_id = commit_id.trim();
    if commit_id.is_empty() || commit_id.starts_with('-') {
        return Err("Identifiant de commit invalide.".into());
    }
    let branch = current_branch(root);
    let before = rev_parse_head(root);
    let (entry, _) = run_git_logged(root, &["revert", "--no-edit", commit_id], &[])?;
    if !entry.ok {
        let op = operation_state(root)?;
        if op.kind != "none" || !op.conflicts.is_empty() {
            return Ok(GitOpResult {
                status: "conflict".into(),
                message: format!(
                    "Conflits lors du revert sur {} fichier(s).",
                    op.conflicts.len()
                ),
                operation_state: Some(op),
                hook_entry: None,
            });
        }
        return Err(entry.stderr.trim().to_owned());
    }
    if let (Some(branch), Some(before), Some(after)) = (branch, before, rev_parse_head(root))
        && before != after
    {
        undo.push(
            root,
            "Revert commit",
            UndoAction::MoveBranch {
                branch,
                before,
                after,
            },
        );
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: "Commit annulé par un revert.".into(),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn commit_with_options(
    root: &Path,
    message: &str,
    no_verify: bool,
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let clean = message.trim();
    if clean.is_empty() {
        return Err("Saisissez un message de commit.".into());
    }
    let branch = current_branch(root);
    let before = rev_parse_head(root);
    let mut args = vec!["commit", "-m", clean];
    if no_verify {
        args.push("--no-verify");
    }
    let (entry, _) = run_git_logged(root, &args, &[])?;
    if !entry.ok {
        if entry.hook_failed.is_some() {
            return Ok(GitOpResult {
                status: "hook_failed".into(),
                message: format!(
                    "Le hook Git ({}) a rejeté le commit.",
                    entry.hook_failed.as_deref().unwrap_or("hook")
                ),
                operation_state: None,
                hook_entry: Some(entry),
            });
        }
        return Err(if entry.stderr.trim().is_empty() {
            entry.stdout.trim().to_owned()
        } else {
            entry.stderr.trim().to_owned()
        });
    }
    if let (Some(branch), Some(before), Some(after)) = (branch, before, rev_parse_head(root)) {
        undo.push(
            root,
            "Commit",
            UndoAction::MoveBranch {
                branch,
                before,
                after,
            },
        );
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: "Commit créé.".into(),
        operation_state: None,
        hook_entry: None,
    })
}

pub fn pull_with_mode(
    root: &Path,
    remote: &str,
    branch: &str,
    mode: PullMode,
    auth_env: &[(String, String)],
    undo: &mut ExtendedUndoLog,
) -> Result<GitOpResult, String> {
    let cur = current_branch(root);
    let before = rev_parse_head(root);
    let mut args = vec!["pull", "--progress"];
    match mode {
        PullMode::FfOnly => args.push("--ff-only"),
        PullMode::Merge => args.push("--no-rebase"),
        PullMode::Rebase => args.push("--rebase"),
    }
    args.push(remote);
    args.push(branch);
    let (entry, _) = run_git_logged(root, &args, auth_env)?;
    if !entry.ok {
        let op = operation_state(root)?;
        if op.kind != "none" || !op.conflicts.is_empty() {
            return Ok(GitOpResult {
                status: "conflict".into(),
                message: format!(
                    "Conflits lors du pull sur {} fichier(s).",
                    op.conflicts.len()
                ),
                operation_state: Some(op),
                hook_entry: None,
            });
        }
        return Err(entry.stderr.trim().to_owned());
    }
    if let (Some(b), Some(before), Some(after)) = (cur, before, rev_parse_head(root))
        && before != after
    {
        undo.push(
            root,
            format!("Pull ({remote}/{branch})"),
            UndoAction::MoveBranch {
                branch: b,
                before,
                after,
            },
        );
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!("Pull depuis {remote}/{branch} terminé."),
        operation_state: None,
        hook_entry: None,
    })
}

// Keep the existing public call signature for consumers.
#[allow(clippy::too_many_arguments)]
pub fn push_with_options(
    root: &Path,
    remote: &str,
    branch: &str,
    set_upstream: bool,
    force_with_lease: bool,
    push_tags: bool,
    no_verify: bool,
    auth_env: &[(String, String)],
) -> Result<GitOpResult, String> {
    let mut args = vec!["push", "--progress"];
    if set_upstream {
        args.push("--set-upstream");
    }
    if force_with_lease {
        args.push("--force-with-lease");
    }
    if push_tags {
        args.push("--tags");
    }
    if no_verify {
        args.push("--no-verify");
    }
    args.push(remote);
    args.push(branch);
    let (entry, _) = run_git_logged(root, &args, auth_env)?;
    if !entry.ok {
        if entry.hook_failed.is_some() {
            return Ok(GitOpResult {
                status: "hook_failed".into(),
                message: format!(
                    "Le hook Git ({}) a rejeté le push.",
                    entry.hook_failed.as_deref().unwrap_or("pre-push")
                ),
                operation_state: None,
                hook_entry: Some(entry),
            });
        }
        return Err(entry.stderr.trim().to_owned());
    }
    Ok(GitOpResult {
        status: "ok".into(),
        message: format!(
            "Branche « {branch} » publiée sur « {remote} »{}.",
            if force_with_lease {
                " (force-with-lease)"
            } else {
                ""
            }
        ),
        operation_state: None,
        hook_entry: None,
    })
}
