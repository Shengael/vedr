use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::Duration;
use tempfile::TempDir;
use vedr::activity::global_log;
use vedr::branch_ops::{
    ExtendedUndoLog, MergeMode, PullMode, ResetMode, commit_with_options, create_branch,
    delete_branch, fast_forward_branch, merge_branch, pull_with_mode, push_with_options,
    rename_branch, reset_branch, revert_commit,
};
use vedr::conflicts::{
    ConflictBlock, merge_tree_preview, operation_control, operation_state, read_conflict_file,
    resolve_conflict_text,
};
use vedr::terminal::{TerminalManager, drain_utf8_bytes};
use vedr::worktree_mgmt::{
    add_worktree, list_worktrees, prune_worktrees, remove_worktree, set_worktree_lock,
};

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("/usr/bin/git")
        .current_dir(root)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-b", "main"]);
    git(dir, &["config", "user.name", "Vedr J4"]);
    git(dir, &["config", "user.email", "j4@example.invalid"]);
    git(dir, &["config", "commit.gpgsign", "false"]);
    fs::write(dir.join("config.txt"), "mode=initial\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-m", "Initial commit"]);
}

#[test]
fn worktree_lifecycle_add_lock_remove_and_prune() {
    let temp = TempDir::new().unwrap();
    let repo = temp.path().join("repo");
    let wt_path = temp.path().join("repo-wt");
    init_repo(&repo);

    let initial = list_worktrees(&repo).unwrap();
    assert_eq!(initial.len(), 1);
    assert!(initial[0].is_main);

    let added = add_worktree(&repo, wt_path.to_str().unwrap(), "feat/wt", true, None).unwrap();
    assert_eq!(added.branch.as_deref(), Some("feat/wt"));
    assert!(!added.is_main);

    let locked = set_worktree_lock(&repo, &added.path, true, Some("WIP")).unwrap();
    assert!(locked.iter().any(|w| w.path == added.path && w.locked));

    let unlocked = set_worktree_lock(&repo, &added.path, false, None).unwrap();
    assert!(unlocked.iter().any(|w| w.path == added.path && !w.locked));

    let after_rm = remove_worktree(&repo, &added.path, false).unwrap();
    assert_eq!(after_rm.len(), 1);
    let pruned = prune_worktrees(&repo).unwrap();
    assert_eq!(pruned.len(), 1);

    // Removing a linked worktree when `root` IS that linked worktree itself must succeed
    // without ENOENT (os error 2) when listing remaining worktrees afterwards.
    let wt_self_path = temp.path().join("repo-wt-self");
    let added_self = add_worktree(
        &repo,
        wt_self_path.to_str().unwrap(),
        "feat/wt-self",
        true,
        None,
    )
    .unwrap();
    let after_self_rm =
        remove_worktree(Path::new(&added_self.path), &added_self.path, false).unwrap();
    assert_eq!(after_self_rm.len(), 1);
    assert!(after_self_rm[0].is_main);
    assert!(!Path::new(&added_self.path).exists());

    // Removing a worktree whose folder was already deleted externally prunes cleanly.
    let wt_gone_path = temp.path().join("repo-wt-gone");
    let added_gone = add_worktree(
        &repo,
        wt_gone_path.to_str().unwrap(),
        "feat/wt-gone",
        true,
        None,
    )
    .unwrap();
    fs::remove_dir_all(&added_gone.path).unwrap();
    let after_gone_rm = remove_worktree(&repo, &added_gone.path, false).unwrap();
    assert_eq!(after_gone_rm.len(), 1);
}

#[test]
fn merge_tree_prediction_and_guided_conflict_resolution_workflow() {
    let temp = TempDir::new().unwrap();
    let repo = temp.path().join("conflict-repo");
    init_repo(&repo);

    // Branch A modifies config.txt
    git(&repo, &["checkout", "-b", "feat/alpha"]);
    fs::write(repo.join("config.txt"), "mode=alpha\n").unwrap();
    git(&repo, &["commit", "-am", "Alpha mode"]);

    // Main modifies config.txt differently AND adds clean branch
    git(&repo, &["checkout", "main"]);
    git(&repo, &["checkout", "-b", "feat/clean"]);
    fs::write(repo.join("clean.txt"), "clean\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "Clean file"]);

    git(&repo, &["checkout", "main"]);
    fs::write(repo.join("config.txt"), "mode=main\n").unwrap();
    git(&repo, &["commit", "-am", "Main mode"]);

    // 1. merge-tree predicts clean vs conflict WITHOUT touching working tree
    let clean_prev = merge_tree_preview(&repo, "main", "feat/clean").unwrap();
    assert!(clean_prev.clean);
    assert!(clean_prev.conflicting_files.is_empty());

    let conflict_prev = merge_tree_preview(&repo, "main", "feat/alpha").unwrap();
    assert!(!conflict_prev.clean);
    assert_eq!(conflict_prev.conflicting_files, vec!["config.txt"]);
    assert_eq!(git(&repo, &["status", "--porcelain"]), "");

    // 2. Real merge enters conflict working state (never fatal crash!)
    let mut undo = ExtendedUndoLog::default();
    let outcome = merge_branch(&repo, "feat/alpha", MergeMode::Default, &mut undo).unwrap();
    assert_eq!(outcome.status, "conflict");
    let op = operation_state(&repo).unwrap();
    assert_eq!(op.kind, "merging");
    assert_eq!(op.conflicts.len(), 1);

    let conflict_file = read_conflict_file(&repo, &op.conflicts[0].key).unwrap();
    assert!(!conflict_file.binary);
    assert!(
        conflict_file
            .blocks
            .iter()
            .any(|b| matches!(b, ConflictBlock::Conflict { .. }))
    );

    // 3. Resolve conflict and continue merge
    let after_resolve =
        resolve_conflict_text(&repo, &conflict_file.key, "mode=combined\n").unwrap();
    assert!(after_resolve.conflicts.is_empty());
    let done = operation_control(&repo, "continue").unwrap();
    assert!(done.contains("merge"));
    assert_eq!(operation_state(&repo).unwrap().kind, "none");
    assert_eq!(
        fs::read_to_string(repo.join("config.txt")).unwrap(),
        "mode=combined\n"
    );
}

#[test]
fn branch_ops_fast_forward_without_checkout_reset_revert_undo_and_hooks() {
    let temp = TempDir::new().unwrap();
    let repo = temp.path().join("ops-repo");
    let bare = temp.path().join("origin.git");
    init_repo(&repo);
    git(&repo, &["clone", "--bare", ".", bare.to_str().unwrap()]);
    git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
    git(&repo, &["fetch", "origin"]);

    let mut undo = ExtendedUndoLog::default();

    // Create + rename + delete + undo delete
    create_branch(&repo, "topic", None, false, &mut undo).unwrap();
    rename_branch(&repo, "topic", "topic-renamed", &mut undo).unwrap();
    delete_branch(&repo, "topic-renamed", false, &mut undo).unwrap();
    assert!(git(&repo, &["branch", "--list", "topic-renamed"]).is_empty());
    undo.undo(&repo).unwrap();
    assert!(!git(&repo, &["branch", "--list", "topic-renamed"]).is_empty());

    // Fast-forward non-active `main` while staying checked out on `feat`
    create_branch(&repo, "feat", None, true, &mut undo).unwrap();
    fs::write(repo.join("feat.txt"), "hello\n").unwrap();
    git(&repo, &["add", "."]);
    let res = commit_with_options(&repo, "Feature commit", false, &mut undo).unwrap();
    assert_eq!(res.status, "ok");
    let feat_head = git(&repo, &["rev-parse", "HEAD"]);
    fast_forward_branch(&repo, "main", "feat", &mut undo).unwrap();
    assert_eq!(git(&repo, &["rev-parse", "refs/heads/main"]), feat_head);
    assert_eq!(git(&repo, &["symbolic-ref", "--short", "HEAD"]), "feat");

    // Revert & Reset + Undo Reset
    revert_commit(&repo, &feat_head, &mut undo).unwrap();
    assert!(!repo.join("feat.txt").exists());
    reset_branch(&repo, &feat_head, ResetMode::Hard, &mut undo).unwrap();
    assert!(repo.join("feat.txt").exists());

    // Multi-mode Push (force-with-lease + tags) and Pull (rebase)
    git(&repo, &["tag", "v0.2.0"]);
    let pushed = push_with_options(&repo, "origin", "feat", true, true, true, false, &[]).unwrap();
    assert_eq!(pushed.status, "ok");
    let pulled = pull_with_mode(&repo, "origin", "feat", PullMode::Rebase, &[], &mut undo).unwrap();
    assert_eq!(pulled.status, "ok");

    // Failing pre-commit hook triggers hook_failed with stderr + bypass via --no-verify
    let hook_path = repo.join(".git/hooks/pre-commit");
    fs::write(
        &hook_path,
        "#!/bin/sh\necho 'pre-commit lint error: missing semicolon' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&hook_path, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(repo.join("hooked.txt"), "test\n").unwrap();
    git(&repo, &["add", "hooked.txt"]);
    let blocked = commit_with_options(&repo, "Should fail hook", false, &mut undo).unwrap();
    assert_eq!(blocked.status, "hook_failed");
    assert_eq!(
        blocked.hook_entry.as_ref().unwrap().hook_failed.as_deref(),
        Some("pre-commit")
    );
    assert!(
        blocked
            .hook_entry
            .as_ref()
            .unwrap()
            .stderr
            .contains("lint error")
    );
    assert!(!global_log().list(Some(10)).is_empty());

    let bypassed = commit_with_options(&repo, "Bypassed hook", true, &mut undo).unwrap();
    assert_eq!(bypassed.status, "ok");
}

#[test]
fn real_posix_pty_terminal_executes_zsh_command_and_closes_cleanly() {
    let temp = TempDir::new().unwrap();
    let mgr = TerminalManager::default();
    let info = mgr.spawn(temp.path(), 80, 24).unwrap();
    assert!(info.alive);
    mgr.resize(info.id, 100, 30).unwrap();
    mgr.write(info.id, b"echo VEDR_PTY_MARKER_42\n").unwrap();

    let mut collected = String::new();
    for _ in 0..40 {
        let polled = mgr.poll(info.id).unwrap();
        collected.push_str(&polled.data);
        if collected.contains("VEDR_PTY_MARKER_42") {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    assert!(
        collected.contains("VEDR_PTY_MARKER_42"),
        "Expected PTY output marker, got: {collected:?}"
    );
    mgr.close(info.id);
    assert!(mgr.list().is_empty());

    // UTF-8 streaming must preserve split multi-byte characters (e.g., ❯ = E2 9D AF) across polls.
    let mut buf = vec![b'a', 0xE2, 0x9D];
    assert_eq!(drain_utf8_bytes(&mut buf, false), "a");
    assert_eq!(buf, vec![0xE2, 0x9D]);
    buf.push(0xAF);
    assert_eq!(drain_utf8_bytes(&mut buf, false), "❯");
    assert!(buf.is_empty());
}
