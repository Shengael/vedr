use crate::activity::run_git_logged;
use crate::{decode_path, path_key};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePreview {
    pub clean: bool,
    pub tree_id: Option<String>,
    pub conflicting_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictedFile {
    pub path: String,
    pub key: String,
    pub code: String,
    pub kind: String, // "content" | "delete_modify" | "both_added" | "both_deleted"
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationState {
    pub kind: String, // "none" | "merging" | "rebasing" | "cherry-picking" | "reverting"
    pub ours_label: String,
    pub theirs_label: String,
    pub step: Option<usize>,
    pub total: Option<usize>,
    pub conflicts: Vec<ConflictedFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ConflictBlock {
    Plain {
        text: String,
    },
    Conflict {
        id: usize,
        ours: String,
        theirs: String,
        ours_label: String,
        theirs_label: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFileData {
    pub path: String,
    pub key: String,
    pub binary: bool,
    pub kind: String,
    pub ours_label: String,
    pub theirs_label: String,
    pub blocks: Vec<ConflictBlock>,
    pub raw: String,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BinaryChoice {
    Ours,
    Theirs,
    Delete,
}

/// Predicts whether merging `theirs` into `ours` will be clean or conflict,
/// without touching the index or working tree (`git merge-tree --write-tree`).
pub fn merge_tree_preview(root: &Path, ours: &str, theirs: &str) -> Result<MergePreview, String> {
    let ours = ours.trim();
    let theirs = theirs.trim();
    if ours.is_empty() || theirs.is_empty() || ours.starts_with('-') || theirs.starts_with('-') {
        return Err("Références invalides pour la prédiction de conflits.".into());
    }
    let (entry, stdout) = run_git_logged(
        root,
        &[
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            "-z",
            ours,
            theirs,
        ],
        &[],
    )?;
    // Exit code 0 = clean merge; exit code 1 = conflicts; anything else = real error.
    if entry.exit_code != 0 && entry.exit_code != 1 {
        return Err(if entry.stderr.trim().is_empty() {
            "Impossible de simuler la fusion.".into()
        } else {
            entry.stderr.trim().to_owned()
        });
    }
    let parts: Vec<String> = stdout
        .split(|b| *b == 0)
        .filter(|slice| !slice.is_empty())
        .map(|slice| String::from_utf8_lossy(slice).trim().to_owned())
        .collect();
    let tree_id = parts.first().cloned();
    let conflicting_files = if entry.exit_code == 0 {
        Vec::new()
    } else {
        parts.into_iter().skip(1).collect()
    };
    Ok(MergePreview {
        clean: entry.exit_code == 0,
        tree_id,
        conflicting_files,
    })
}

pub fn operation_state(root: &Path) -> Result<OperationState, String> {
    let git_dir = crate::git_dir_for(root)?;
    let (kind, ours_label, theirs_label, step, total) = if git_dir.join("rebase-merge").is_dir() {
        let dir = git_dir.join("rebase-merge");
        let step = fs::read_to_string(dir.join("msgnum"))
            .ok()
            .and_then(|s| s.trim().parse().ok());
        let total = fs::read_to_string(dir.join("end"))
            .ok()
            .and_then(|s| s.trim().parse().ok());
        (
            "rebasing".to_owned(),
            "Base (cible)".to_owned(),
            "Votre commit".to_owned(),
            step,
            total,
        )
    } else if git_dir.join("rebase-apply").is_dir() {
        let dir = git_dir.join("rebase-apply");
        let step = fs::read_to_string(dir.join("next"))
            .ok()
            .and_then(|s| s.trim().parse().ok());
        let total = fs::read_to_string(dir.join("last"))
            .ok()
            .and_then(|s| s.trim().parse().ok());
        (
            "rebasing".to_owned(),
            "Base (cible)".to_owned(),
            "Votre commit".to_owned(),
            step,
            total,
        )
    } else if git_dir.join("MERGE_HEAD").is_file() {
        (
            "merging".to_owned(),
            "Mine (branche courante)".to_owned(),
            "Theirs (branche entrante)".to_owned(),
            None,
            None,
        )
    } else if git_dir.join("CHERRY_PICK_HEAD").is_file() {
        (
            "cherry-picking".to_owned(),
            "Mine (HEAD)".to_owned(),
            "Commit rejoué".to_owned(),
            None,
            None,
        )
    } else if git_dir.join("REVERT_HEAD").is_file() {
        (
            "reverting".to_owned(),
            "Mine (HEAD)".to_owned(),
            "Revert".to_owned(),
            None,
            None,
        )
    } else {
        (
            "none".to_owned(),
            "Mine".to_owned(),
            "Theirs".to_owned(),
            None,
            None,
        )
    };

    let (entry, stdout) = run_git_logged(root, &["status", "--porcelain=v1", "-z"], &[])?;
    let mut conflicts = Vec::new();
    if entry.ok {
        let mut iter = stdout.split(|b| *b == 0);
        while let Some(item) = iter.next() {
            if item.len() < 4 {
                continue;
            }
            let x = item[0] as char;
            let y = item[1] as char;
            if matches!(x, 'R' | 'C') {
                let _ = iter.next();
            }
            let code = format!("{x}{y}");
            let conflict_kind = match code.as_str() {
                "UU" => Some("content"),
                "AA" => Some("both_added"),
                "DD" => Some("both_deleted"),
                "DU" | "UD" | "AU" | "UA" => Some("delete_modify"),
                _ => None,
            };
            if let Some(ckind) = conflict_kind {
                let path_bytes = &item[3..];
                let path = String::from_utf8_lossy(path_bytes).into_owned();
                let full = root.join(&path);
                let binary = fs::read(&full)
                    .map(|b| b.iter().take(8192).any(|byte| *byte == 0))
                    .unwrap_or(false);
                conflicts.push(ConflictedFile {
                    path,
                    key: path_key(path_bytes),
                    code,
                    kind: ckind.to_owned(),
                    binary,
                });
            }
        }
    }

    Ok(OperationState {
        kind,
        ours_label,
        theirs_label,
        step,
        total,
        conflicts,
    })
}

pub fn parse_conflict_markers(
    content: &str,
    default_ours: &str,
    default_theirs: &str,
) -> Vec<ConflictBlock> {
    let mut blocks = Vec::new();
    let mut plain = String::new();
    let mut state = 0u8; // 0 = plain, 1 = ours, 2 = base (diff3), 3 = theirs
    let mut ours = String::new();
    let mut theirs = String::new();
    let mut ours_label = default_ours.to_owned();
    let mut theirs_label;
    let mut next_id = 0usize;

    for line in content.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if state == 0 && trimmed.starts_with("<<<<<<<") {
            if !plain.is_empty() {
                blocks.push(ConflictBlock::Plain {
                    text: std::mem::take(&mut plain),
                });
            }
            let lbl = trimmed.trim_start_matches('<').trim();
            ours_label = if lbl.is_empty() {
                default_ours.to_owned()
            } else {
                format!("{default_ours} ({lbl})")
            };
            ours.clear();
            theirs.clear();
            state = 1;
        } else if state == 1 && trimmed.starts_with("|||||||") {
            state = 2;
        } else if (state == 1 || state == 2) && trimmed.starts_with("=======") {
            state = 3;
        } else if state == 3 && trimmed.starts_with(">>>>>>>") {
            let lbl = trimmed.trim_start_matches('>').trim();
            theirs_label = if lbl.is_empty() {
                default_theirs.to_owned()
            } else {
                format!("{default_theirs} ({lbl})")
            };
            blocks.push(ConflictBlock::Conflict {
                id: next_id,
                ours: std::mem::take(&mut ours),
                theirs: std::mem::take(&mut theirs),
                ours_label: ours_label.clone(),
                theirs_label: theirs_label.clone(),
            });
            next_id += 1;
            state = 0;
        } else {
            match state {
                0 => plain.push_str(line),
                1 => ours.push_str(line),
                2 => {}
                3 => theirs.push_str(line),
                _ => {}
            }
        }
    }
    if !plain.is_empty() {
        blocks.push(ConflictBlock::Plain { text: plain });
    }
    blocks
}

pub fn read_conflict_file(root: &Path, key: &str) -> Result<ConflictFileData, String> {
    let op = operation_state(root)?;
    let rel = decode_path(key)?;
    let path_str = rel.to_string_lossy().into_owned();
    let meta = op.conflicts.iter().find(|c| c.key == key);
    let kind = meta
        .map(|m| m.kind.clone())
        .unwrap_or_else(|| "content".into());
    let full = root.join(&rel);
    let bytes = fs::read(&full).unwrap_or_default();
    let binary = bytes.iter().take(8192).any(|b| *b == 0);
    let raw = if binary {
        String::new()
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let blocks = if binary {
        Vec::new()
    } else {
        parse_conflict_markers(&raw, &op.ours_label, &op.theirs_label)
    };
    Ok(ConflictFileData {
        path: path_str,
        key: key.to_owned(),
        binary,
        kind,
        ours_label: op.ours_label,
        theirs_label: op.theirs_label,
        blocks,
        raw,
    })
}

pub fn resolve_conflict_text(
    root: &Path,
    key: &str,
    resolved_content: &str,
) -> Result<OperationState, String> {
    let rel = decode_path(key)?;
    let full = root.join(&rel);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&full, resolved_content).map_err(|e| e.to_string())?;
    let path_str = rel.to_string_lossy().into_owned();
    let (entry, _) = run_git_logged(root, &["add", "--", &path_str], &[])?;
    if !entry.ok {
        return Err(entry.stderr.trim().to_owned());
    }
    operation_state(root)
}

pub fn resolve_conflict_special(
    root: &Path,
    key: &str,
    choice: BinaryChoice,
) -> Result<OperationState, String> {
    let rel = decode_path(key)?;
    let path_str = rel.to_string_lossy().into_owned();
    match choice {
        BinaryChoice::Ours => {
            let (e1, _) = run_git_logged(root, &["checkout", "--ours", "--", &path_str], &[])?;
            if !e1.ok {
                return Err(e1.stderr.trim().to_owned());
            }
            let (e2, _) = run_git_logged(root, &["add", "--", &path_str], &[])?;
            if !e2.ok {
                return Err(e2.stderr.trim().to_owned());
            }
        }
        BinaryChoice::Theirs => {
            let (e1, _) = run_git_logged(root, &["checkout", "--theirs", "--", &path_str], &[])?;
            if !e1.ok {
                return Err(e1.stderr.trim().to_owned());
            }
            let (e2, _) = run_git_logged(root, &["add", "--", &path_str], &[])?;
            if !e2.ok {
                return Err(e2.stderr.trim().to_owned());
            }
        }
        BinaryChoice::Delete => {
            let (e1, _) = run_git_logged(root, &["rm", "-f", "--", &path_str], &[])?;
            if !e1.ok {
                return Err(e1.stderr.trim().to_owned());
            }
        }
    }
    operation_state(root)
}

pub fn operation_control(root: &Path, action: &str) -> Result<String, String> {
    let state = operation_state(root)?;
    let subcmd = match state.kind.as_str() {
        "merging" => "merge",
        "rebasing" => "rebase",
        "cherry-picking" => "cherry-pick",
        "reverting" => "revert",
        _ => return Err("Aucune opération Git en cours.".into()),
    };
    let flag = match action {
        "continue" => "--continue",
        "skip" if subcmd == "rebase" || subcmd == "cherry-pick" || subcmd == "revert" => "--skip",
        "abort" => "--abort",
        _ => return Err(format!("Action « {action} » non supportée pour {subcmd}.")),
    };
    let env = vec![("GIT_EDITOR".into(), "true".into())];
    let (entry, _) = run_git_logged(root, &[subcmd, flag], &env)?;
    if !entry.ok {
        let next_state = operation_state(root)?;
        if !next_state.conflicts.is_empty() {
            return Ok(format!(
                "Conflits détectés sur {} fichier(s) suivant(s).",
                next_state.conflicts.len()
            ));
        }
        return Err(if entry.stderr.trim().is_empty() {
            format!("Échec de git {subcmd} {flag}.")
        } else {
            entry.stderr.trim().to_owned()
        });
    }
    Ok(format!("Opération {subcmd} ({action}) terminée."))
}
