use std::fs;
use std::path::Path;
use std::process::Command;
use tempfile::TempDir;
use vedr::Repository;
use vedr::session::{Request, Session};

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

fn fixture() -> TempDir {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Camille Test"]);
    git(root, &["config", "user.email", "camille@example.invalid"]);
    git(root, &["config", "commit.gpgsign", "false"]);
    fs::write(root.join("session.txt"), "ttl=300\nrefresh=120\n").unwrap();
    git(root, &["add", "--", "session.txt"]);
    git(root, &["commit", "-m", "Démarre la session"]);
    directory
}

#[test]
fn opens_pages_searches_and_compares_real_commits_without_modifying_index_or_refs() {
    let directory = fixture();
    let root = directory.path();
    let start = git(root, &["rev-parse", "HEAD"]);
    git(root, &["tag", "-a", "v1.0", "-m", "Première version"]);
    git(root, &["branch", "feature"]);
    fs::write(root.join("session.txt"), "ttl=30\nrefresh=120\n").unwrap();
    git(root, &["commit", "-am", "Réduit la durée de session"]);
    let head = git(root, &["rev-parse", "HEAD"]);
    fs::write(root.join("session.txt"), "ttl=dirty\n").unwrap();
    git(root, &["add", "--", "session.txt"]);
    fs::write(root.join("session.txt"), "ttl=unstaged\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let refs = git(root, &["show-ref"]);

    let repo = Repository::open(root).unwrap();
    let info = repo.info().unwrap();
    assert_eq!(info.branch.as_deref(), Some("main"));
    assert_eq!(info.head.as_deref(), Some(head.as_str()));
    assert!(
        info.refs
            .iter()
            .any(|reference| reference.name == "v1.0" && reference.target == start)
    );
    let first = repo.page(0, 1).unwrap();
    assert_eq!(first.commits[0].id, head);
    assert!(first.more);
    let next = repo.page(1, 1).unwrap();
    assert_eq!(next.commits[0].id, start);
    assert!(!next.more);

    let result = repo.search("RÉDUIT", &[]).unwrap();
    assert_eq!(result.total, 1);
    assert_eq!(result.hits[0].offset, 0);
    assert_eq!(
        repo.search("Camille", std::slice::from_ref(&start))
            .unwrap()
            .total,
        1
    );
    let diff = repo.compare(Some(&start), &head).unwrap();
    assert_eq!(diff.files.len(), 1);
    assert_eq!(diff.files[0].path, "session.txt");
    let file = &diff.files[0];
    let patch = repo.patch(Some(&start), &head, &file.key, None).unwrap();
    assert!(patch.contains("-ttl=300") && patch.contains("+ttl=30"));
    let reverse = repo.patch(Some(&head), &start, &file.key, None).unwrap();
    assert!(reverse.contains("-ttl=30") && reverse.contains("+ttl=300"));
    let history = repo.history(&head, &file.key).unwrap();
    assert_eq!(
        history.iter().map(|commit| &commit.id).collect::<Vec<_>>(),
        vec![&head, &start]
    );
    let blame = repo.blame(&head, &file.key).unwrap();
    assert_eq!(blame[0].commit, head);
    assert_eq!(blame[1].commit, start);
    assert_eq!(blame[1].number, 2);

    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(git(root, &["show-ref"]), refs);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=unstaged\n"
    );
    assert!(!root.join(".git/index.lock").exists());
}

#[test]
fn handles_merge_parents_renames_and_root_comparison() {
    let directory = fixture();
    let root = directory.path();
    let initial = git(root, &["rev-parse", "HEAD"]);
    git(root, &["checkout", "-b", "topic"]);
    git(root, &["mv", "session.txt", "session config.txt"]);
    git(root, &["commit", "-m", "Renomme la configuration"]);
    let topic = git(root, &["rev-parse", "HEAD"]);
    git(root, &["checkout", "main"]);
    fs::write(root.join("README.md"), "# Test\n").unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-m", "Ajoute une documentation"]);
    let main = git(root, &["rev-parse", "HEAD"]);
    git(
        root,
        &["merge", "--no-ff", "topic", "-m", "Fusion Git de test"],
    );
    let merge = git(root, &["rev-parse", "HEAD"]);
    let repo = Repository::open(root).unwrap();
    assert_eq!(
        repo.commit(&merge).unwrap().parents,
        vec![main.clone(), topic.clone()]
    );
    let diff = repo.compare(Some(&main), &merge).unwrap();
    let rename = &diff.files[0];
    assert!(rename.status.starts_with('R'));
    assert_eq!(rename.old_path.as_deref(), Some("session.txt"));
    assert!(
        repo.patch(Some(&main), &merge, &rename.key, rename.old_key.as_deref())
            .unwrap()
            .contains("rename to session config.txt")
    );
    assert_eq!(
        repo.history(&merge, &rename.key)
            .unwrap()
            .last()
            .unwrap()
            .id,
        initial
    );
    assert_eq!(
        repo.compare(Some(&topic), &merge).unwrap().files[0].path,
        "README.md"
    );
    let root_file = &repo.compare(None, &initial).unwrap().files[0];
    assert!(
        repo.patch(None, &initial, &root_file.key, None)
            .unwrap()
            .contains("+ttl=300")
    );
}

#[test]
fn handles_worktree_bare_empty_and_invalid_repository_and_replaces_sessions() {
    let dir = fixture();
    let other = tempfile::tempdir().unwrap();
    let main = dir.path();
    let worktree = other.path().join("linked");
    let bare = other.path().join("bare");
    let empty = other.path().join("empty");
    git(
        main,
        &["worktree", "add", "-b", "side", worktree.to_str().unwrap()],
    );
    git(main, &["clone", "--bare", ".", bare.to_str().unwrap()]);
    fs::create_dir(&empty).unwrap();
    assert!(Repository::open(&empty).is_err());
    git(&empty, &["init", "-b", "main"]);
    let empty_info = Repository::open(&empty).unwrap().info().unwrap();
    assert!(empty_info.head.is_none() && empty_info.first_page.commits.is_empty());
    let linked = Repository::open(&worktree).unwrap();
    assert_eq!(linked.info().unwrap().branch.as_deref(), Some("side"));
    fs::write(worktree.join("session.txt"), "ttl=linked\n").unwrap();
    let files = linked.worktree().unwrap();
    assert_eq!(files.len(), 1);
    let patch = linked
        .worktree_patch(files[0].area, None, false, &files[0].file.key, None)
        .unwrap();
    assert!(patch.contains("+ttl=linked"), "{patch}");
    assert!(
        Repository::open(main)
            .unwrap()
            .worktree()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        Repository::open(&bare)
            .unwrap()
            .info()
            .unwrap()
            .first_page
            .commits
            .len(),
        1
    );

    let registry = Session::default();
    let first = registry.open(main).unwrap();
    git(main, &["commit", "--allow-empty", "-m", "Nouvel état"]);
    let stale = registry
        .request(
            first.session,
            Request::Page {
                offset: 0,
                limit: 5,
            },
        )
        .unwrap();
    assert_eq!(stale["commits"].as_array().unwrap().len(), 1);
    let refreshed = registry.refresh(first.session).unwrap();
    assert_eq!(refreshed.repo.first_page.commits.len(), 2);
    assert!(
        registry
            .request(
                first.session,
                Request::Page {
                    offset: 0,
                    limit: 5
                }
            )
            .is_err()
    );
}

#[test]
fn switches_local_branch_and_preserves_a_blocking_worktree_change() {
    let dir = fixture();
    let root = dir.path();
    git(
        root,
        &[
            "remote",
            "add",
            "origin",
            "https://example.invalid/repo.git",
        ],
    );
    git(root, &["checkout", "-b", "feature/session"]);
    fs::write(root.join("session.txt"), "ttl=30\n").unwrap();
    git(root, &["commit", "-am", "Ajuste TTL"]);
    let feature = git(root, &["rev-parse", "HEAD"]);
    git(root, &["checkout", "main"]);
    let main = git(root, &["rev-parse", "HEAD"]);
    git(
        root,
        &["update-ref", "refs/remotes/origin/remote-only", &feature],
    );
    let state = Session::default();
    let first = state.open(root).unwrap();
    assert!(state.checkout(first.session, "origin/remote-only").is_err());
    assert!(state.checkout(first.session, "--discard-changes").is_err());
    fs::write(root.join("session.txt"), "ttl=local\n").unwrap();
    git(root, &["add", "--", "session.txt"]);
    let index = fs::read(root.join(".git/index")).unwrap();
    let remote_error = state
        .checkout_remote(first.session, "origin/remote-only", false, None)
        .err()
        .unwrap();
    assert!(remote_error.contains("overwritten"));
    assert!(git(root, &["branch", "--list", "remote-only"]).is_empty());
    let error = state
        .checkout(first.session, "feature/session")
        .err()
        .unwrap();
    assert!(error.contains("overwritten"));
    assert_eq!(git(root, &["rev-parse", "HEAD"]), main);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=local\n"
    );
    git(
        root,
        &[
            "restore",
            "--source=HEAD",
            "--staged",
            "--worktree",
            "session.txt",
        ],
    );

    let result = state.checkout(first.session, "feature/session").unwrap();
    assert!(result.warning.is_none());
    assert_eq!(
        result.opened.repo.branch.as_deref(),
        Some("feature/session")
    );
    assert_eq!(result.opened.repo.head.as_deref(), Some(feature.as_str()));
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=30\n"
    );
    assert!(state.checkout(first.session, "main").is_err());
    let result = state
        .checkout_remote(result.opened.session, "origin/remote-only", false, None)
        .unwrap();
    assert_eq!(result.opened.repo.branch.as_deref(), Some("remote-only"));
    assert_eq!(
        git(
            root,
            &[
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                "@{upstream}"
            ]
        ),
        "origin/remote-only"
    );
    fs::write(root.join("session.txt"), "ttl=local commit\n").unwrap();
    git(root, &["commit", "-am", "Commit local"]);
    let local = git(root, &["rev-parse", "HEAD"]);
    let opened = state.refresh(result.opened.session).unwrap();
    fs::write(root.join("session.txt"), "ttl=local change\n").unwrap();
    let error = state
        .checkout_remote(opened.session, "origin/remote-only", true, None)
        .err()
        .unwrap();
    assert!(error.contains("overwritten"));
    assert_eq!(git(root, &["rev-parse", "HEAD"]), local);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=local change\n"
    );

    git(root, &["restore", "--", "session.txt"]);
    assert!(
        state
            .checkout_remote(opened.session, "origin/remote-only", false, None)
            .is_err()
    );
    assert_eq!(git(root, &["rev-parse", "HEAD"]), local);
    for name in ["remote-only", "@{-1}"] {
        assert!(
            state
                .checkout_remote(opened.session, "origin/remote-only", false, Some(name))
                .is_err()
        );
        assert_eq!(git(root, &["rev-parse", "HEAD"]), local);
    }
    let reset = state
        .checkout_remote(opened.session, "origin/remote-only", true, None)
        .unwrap();
    assert_eq!(reset.opened.repo.branch.as_deref(), Some("remote-only"));
    assert_eq!(reset.opened.repo.head.as_deref(), Some(feature.as_str()));
    assert_eq!(git(root, &["rev-parse", "HEAD"]), feature);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=30\n"
    );
}

#[test]
fn protects_ignored_files_and_respects_the_branch_lock_of_another_worktree() {
    let dir = fixture();
    let root = dir.path();
    git(root, &["checkout", "-b", "topic"]);
    fs::write(root.join("cache.log"), "version suivie\n").unwrap();
    git(root, &["add", "cache.log"]);
    git(root, &["commit", "-m", "Ajoute un fichier suivi"]);
    git(root, &["checkout", "main"]);
    fs::write(root.join(".git/info/exclude"), "cache.log\n").unwrap();
    fs::write(root.join("cache.log"), "donnée ignorée\n").unwrap();
    let state = Session::default();
    let opened = state.open(root).unwrap();
    assert!(state.checkout(opened.session, "topic").is_err());
    assert_eq!(
        fs::read_to_string(root.join("cache.log")).unwrap(),
        "donnée ignorée\n"
    );

    let linked = tempfile::tempdir().unwrap();
    let worktree = linked.path().join("topic avec espaces\nligne");
    git(
        root,
        &["worktree", "add", worktree.to_str().unwrap(), "topic"],
    );
    let error = state.checkout(opened.session, "topic").err().unwrap();
    assert!(error.contains("worktree"));
    assert_eq!(git(root, &["branch", "--show-current"]), "main");
    let path = worktree
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        state
            .request(
                opened.session,
                Request::BranchWorktree {
                    branch: "topic".into()
                }
            )
            .unwrap(),
        serde_json::json!(path)
    );
    assert!(
        state
            .request(
                opened.session,
                Request::OpenBranchWorktree {
                    branch: "topic".into(),
                    path: root.to_string_lossy().into_owned()
                }
            )
            .is_err()
    );
    let other = state
        .request(
            opened.session,
            Request::OpenBranchWorktree {
                branch: "topic".into(),
                path: path.clone(),
            },
        )
        .unwrap();
    assert_eq!(other["repo"]["path"], path);
    assert_eq!(other["repo"]["branch"], "topic");
    assert_eq!(
        state
            .request(
                other["session"].as_u64().unwrap(),
                Request::BranchWorktree {
                    branch: "topic".into()
                }
            )
            .unwrap(),
        serde_json::Value::Null
    );
    assert_eq!(git(root, &["branch", "--show-current"]), "main");
}

#[test]
fn updates_head_after_a_post_checkout_hook_reports_failure() {
    use std::os::unix::fs::PermissionsExt;
    let dir = fixture();
    let root = dir.path();
    git(root, &["branch", "topic"]);
    let hook = root.join(".git/hooks/post-checkout");
    fs::write(
        &hook,
        "#!/bin/sh\necho 'test hook reported a warning' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    let state = Session::default();
    let initial = state.open(root).unwrap();
    let result = state.checkout(initial.session, "topic").unwrap();
    assert_eq!(result.opened.repo.branch.as_deref(), Some("topic"));
    assert!(
        result
            .warning
            .unwrap()
            .contains("test hook reported a warning")
    );
}

#[test]
fn reports_exact_ahead_and_behind_counts_for_remote_upstreams_only() {
    let dir = fixture();
    let root = dir.path();
    let base = git(root, &["rev-parse", "HEAD"]);
    git(
        root,
        &[
            "remote",
            "add",
            "origin",
            "https://example.invalid/demo.git",
        ],
    );
    git(root, &["checkout", "-b", "remote-tip"]);
    git(root, &["commit", "--allow-empty", "-m", "Distant 1"]);
    git(root, &["commit", "--allow-empty", "-m", "Distant 2"]);
    let remote = git(root, &["rev-parse", "HEAD"]);
    git(root, &["update-ref", "refs/remotes/origin/main", &remote]);
    git(root, &["update-ref", "refs/remotes/origin/base", &base]);
    git(
        root,
        &["update-ref", "refs/remotes/origin/untracked", &base],
    );
    git(root, &["update-ref", "refs/remotes/origin/missing", &base]);

    git(root, &["checkout", "main"]);
    git(root, &["commit", "--allow-empty", "-m", "Local"]);
    git(root, &["branch", "--set-upstream-to=origin/main", "main"]);
    git(root, &["branch", "ahead"]);
    git(root, &["branch", "--set-upstream-to=origin/base", "ahead"]);
    git(root, &["branch", "behind", &base]);
    git(root, &["branch", "--set-upstream-to=origin/main", "behind"]);
    git(root, &["branch", "same", &remote]);
    git(root, &["branch", "--set-upstream-to=origin/main", "same"]);
    git(root, &["branch", "untracked", &base]);
    git(root, &["branch", "local-tracking", &base]);
    git(
        root,
        &["branch", "--set-upstream-to=main", "local-tracking"],
    );
    git(root, &["branch", "missing", &base]);
    git(
        root,
        &["branch", "--set-upstream-to=origin/missing", "missing"],
    );
    git(root, &["update-ref", "-d", "refs/remotes/origin/missing"]);

    let info = Repository::open(root).unwrap().info().unwrap();
    let tracking = |name| {
        info.refs
            .iter()
            .find(|reference| reference.name == name)
            .unwrap()
            .tracking
            .as_ref()
    };
    for (name, upstream, ahead, behind) in [
        ("main", "origin/main", 1, 2),
        ("ahead", "origin/base", 1, 0),
        ("behind", "origin/main", 0, 2),
        ("same", "origin/main", 0, 0),
    ] {
        let data = tracking(name).unwrap();
        assert_eq!(
            (data.upstream.as_str(), data.ahead, data.behind),
            (upstream, ahead, behind)
        );
    }
    for name in ["untracked", "local-tracking", "missing", "origin/main"] {
        assert!(tracking(name).is_none());
    }
}

#[test]
fn fetch_updates_remote_refs_and_counters_without_writing_local_branches_or_index() {
    let dir = fixture();
    let local = dir.path();
    let network = tempfile::tempdir().unwrap();
    let bare = network.path().join("upstream.git");
    git(local, &["clone", "--bare", ".", bare.to_str().unwrap()]);
    git(local, &["remote", "add", "origin", bare.to_str().unwrap()]);
    git(local, &["fetch", "origin"]);
    git(local, &["branch", "--set-upstream-to=origin/main", "main"]);
    let original = git(local, &["rev-parse", "HEAD"]);
    let next = git(
        &bare,
        &[
            "-c",
            "user.name=Vedr Test",
            "-c",
            "user.email=vedr@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit-tree",
            "main^{tree}",
            "-p",
            "main",
            "-m",
            "Un commit distant",
        ],
    );
    git(&bare, &["update-ref", "refs/heads/main", &next]);
    git(&bare, &["tag", "remote-only"]);
    git(
        local,
        &[
            "config",
            "--add",
            "remote.origin.fetch",
            "refs/heads/main:refs/heads/keep-local",
        ],
    );
    git(
        local,
        &[
            "remote",
            "add",
            "broken",
            network.path().join("missing.git").to_str().unwrap(),
        ],
    );
    fs::write(local.join("session.txt"), "ttl=dirty\n").unwrap();
    let index = fs::read(local.join(".git/index")).unwrap();
    let state = Session::default();
    let before = state.open(local).unwrap();
    let result = state.fetch(before.session).unwrap();
    assert_eq!(result.updated, 1);
    assert_eq!(result.warnings.len(), 1);
    assert!(result.warnings[0].starts_with("broken :"));
    let refs = &result.opened.repo.refs;
    let branch = refs
        .iter()
        .find(|reference| reference.name == "main")
        .unwrap();
    assert_eq!(branch.target, original);
    assert_eq!(branch.tracking.as_ref().unwrap().behind, 1);
    assert_eq!(
        refs.iter()
            .find(|reference| reference.name == "origin/main")
            .unwrap()
            .target,
        next
    );
    assert!(
        !refs
            .iter()
            .any(|reference| matches!(reference.name.as_str(), "keep-local" | "remote-only"))
    );
    assert_eq!(result.opened.repo.head.as_deref(), Some(original.as_str()));
    assert_eq!(fs::read(local.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(local.join("session.txt")).unwrap(),
        "ttl=dirty\n"
    );
    assert!(state.fetch(before.session).is_err());
}

#[test]
fn a_repository_without_remotes_keeps_its_session_after_fetch() {
    let dir = fixture();
    let state = Session::default();
    let opened = state.open(dir.path()).unwrap();
    let error = state.fetch(opened.session).err().unwrap();
    assert!(error.contains("Aucun remote"));
    assert!(
        state
            .request(
                opened.session,
                Request::Page {
                    offset: 0,
                    limit: 1
                }
            )
            .is_ok()
    );
}

#[test]
fn worktree_separates_changes_and_compares_both_ways_without_writing() {
    use vedr::worktree::WipArea::*;

    let directory = fixture();
    let root = directory.path();
    let base = git(root, &["rev-parse", "HEAD"]);
    fs::write(root.join("session.txt"), "ttl=60\n").unwrap();
    git(root, &["commit", "-am", "Ajuste le TTL"]);
    fs::write(root.join("session.txt"), "ttl=index\n").unwrap();
    git(root, &["add", "--", "session.txt"]);
    fs::write(root.join("session.txt"), "ttl=worktree\n").unwrap();
    fs::write(root.join("-brouillon notes.txt"), "nouvelle note\n").unwrap();
    fs::write(root.join(".git/info/exclude"), "*.ignored\n").unwrap();
    fs::write(root.join("debug.ignored"), "hors vue\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let refs = git(root, &["show-ref"]);

    let repo = Repository::open(root).unwrap();
    let files = repo.worktree().unwrap();
    assert_eq!(
        files
            .iter()
            .map(|file| (file.area, file.file.path.as_str()))
            .collect::<Vec<_>>(),
        vec![
            (Staged, "session.txt"),
            (Unstaged, "session.txt"),
            (Untracked, "-brouillon notes.txt")
        ]
    );
    for (file, removed, added) in [
        (&files[0], Some("-ttl=60"), "+ttl=index"),
        (&files[1], Some("-ttl=index"), "+ttl=worktree"),
        (&files[2], None, "+nouvelle note"),
    ] {
        let patch = repo
            .worktree_patch(file.area, None, false, &file.file.key, None)
            .unwrap();
        assert!(patch.contains(added), "{patch}");
        if let Some(removed) = removed {
            assert!(patch.contains(removed), "{patch}");
        }
    }

    for (reverse, removed, added) in [
        (false, "-ttl=300", "+ttl=worktree"),
        (true, "-ttl=worktree", "+ttl=300"),
    ] {
        let files = repo.compare_worktree(&base, reverse).unwrap();
        assert_eq!(files.len(), 2);
        let tracked = files.iter().find(|file| file.area == Comparison).unwrap();
        let patch = repo
            .worktree_patch(Comparison, Some(&base), reverse, &tracked.file.key, None)
            .unwrap();
        assert!(patch.contains(removed) && patch.contains(added), "{patch}");
        let untracked = files.iter().find(|file| file.area == Untracked).unwrap();
        assert_eq!(untracked.file.status, if reverse { "D" } else { "A" });
        let patch = repo
            .worktree_patch(Untracked, Some(&base), reverse, &untracked.file.key, None)
            .unwrap();
        assert!(
            patch.contains(if reverse {
                "-nouvelle note"
            } else {
                "+nouvelle note"
            }),
            "{patch}"
        );
    }

    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert!(!root.join(".git/index.lock").exists());
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=worktree\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("-brouillon notes.txt")).unwrap(),
        "nouvelle note\n"
    );
    assert_eq!(git(root, &["show-ref"]), refs);
}

#[test]
fn worktree_compares_a_recreated_untracked_path_to_its_old_blob() {
    use vedr::worktree::WipArea::Untracked;

    let directory = fixture();
    let root = directory.path();
    let base = git(root, &["rev-parse", "HEAD"]);
    git(root, &["rm", "--cached", "session.txt"]);
    let repo = Repository::open(root).unwrap();
    assert!(repo.compare_worktree(&base, false).unwrap().is_empty());

    fs::write(root.join("session.txt"), "ttl=recreated\n").unwrap();
    let files = repo.compare_worktree(&base, false).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].area, Untracked);
    assert_eq!(files[0].file.status, "M");
    let patch = repo
        .worktree_patch(Untracked, Some(&base), false, &files[0].file.key, None)
        .unwrap();
    assert!(
        patch.contains("-ttl=300") && patch.contains("+ttl=recreated"),
        "{patch}"
    );
}

#[test]
fn worktree_handles_unborn_and_bare_repositories_without_running_filters() {
    use vedr::worktree::WipArea::*;

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    git(root, &["init", "-b", "main"]);
    fs::write(root.join("initial.txt"), "initial\n").unwrap();
    git(root, &["add", "initial.txt"]);
    fs::write(root.join("initial.txt"), "local\n").unwrap();
    fs::write(root.join(".gitattributes"), "*.txt filter=external\n").unwrap();
    git(
        root,
        &["config", "filter.external.clean", "touch marker; cat"],
    );
    git(root, &["config", "filter.external.required", "true"]);

    let repo = Repository::open(root).unwrap();
    let info = repo.info().unwrap();
    assert!(info.head.is_none() && info.has_worktree);
    let files = repo.worktree().unwrap();
    assert_eq!(
        files.iter().map(|file| file.area).collect::<Vec<_>>(),
        vec![Staged, Unstaged, Untracked]
    );
    let patch = repo
        .worktree_patch(Unstaged, None, false, &files[1].file.key, None)
        .unwrap();
    assert!(
        patch.contains("-initial") && patch.contains("+local"),
        "{patch}"
    );
    assert!(!root.join("marker").exists());

    let bare = tempfile::tempdir().unwrap();
    git(bare.path(), &["init", "--bare", "-b", "main"]);
    let repo = Repository::open(bare.path()).unwrap();
    assert!(!repo.info().unwrap().has_worktree);
    assert!(repo.worktree().is_err());
}

#[test]
fn ignores_stat_only_entries_in_wip_and_comparisons() {
    use std::time::{Duration, UNIX_EPOCH};

    let directory = fixture();
    let root = directory.path();
    let base = git(root, &["rev-parse", "HEAD"]);
    let index = fs::read(root.join(".git/index")).unwrap();
    fs::File::open(root.join("session.txt"))
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1_500_000_000))
        .unwrap();
    assert_eq!(
        git(
            root,
            &[
                "--no-optional-locks",
                "-c",
                "diff.autoRefreshIndex=false",
                "diff",
                "--name-only"
            ]
        ),
        "session.txt",
        "the old WIP listing included this unchanged file"
    );
    let repo = Repository::open(root).unwrap();
    assert!(repo.worktree().unwrap().is_empty());
    assert!(repo.compare_worktree(&base, false).unwrap().is_empty());
    assert!(repo.compare_worktree(&base, true).unwrap().is_empty());
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
}

#[test]
fn restores_a_single_file_from_index_or_head_then_discards_only_tracked_changes() {
    use vedr::worktree::WipArea::*;

    let directory = fixture();
    let root = directory.path();
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let original = fs::read(root.join("session.txt")).unwrap();
    let head = git(root, &["rev-parse", "HEAD"]);
    fs::write(root.join("session.txt"), "staged TTL\n").unwrap();
    git(root, &["add", "session.txt"]);
    fs::write(root.join("session.txt"), "local TTL\n").unwrap();
    fs::write(root.join("staged addition"), "added\n").unwrap();
    git(root, &["add", "staged addition"]);
    fs::write(root.join("kept draft.txt"), "untracked\n").unwrap();
    fs::write(root.join(".git/info/exclude"), "*.ignored\n").unwrap();
    fs::write(root.join("kept.ignored"), "ignored\n").unwrap();
    let files = Repository::open(root).unwrap().worktree().unwrap();
    let session_key = files
        .iter()
        .find(|f| f.file.path == "session.txt")
        .unwrap()
        .file
        .key
        .clone();
    let draft_key = files
        .iter()
        .find(|f| f.area == Untracked)
        .unwrap()
        .file
        .key
        .clone();
    let restore =
        |area, key| registry.request(opened.session, Request::RestoreWorktreeFile { area, key });

    assert!(restore(Untracked, draft_key).is_err());
    assert!(restore(Unstaged, "2e2e".into()).is_err());
    restore(Unstaged, session_key.clone()).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "staged TTL\n"
    );
    assert_eq!(git(root, &["show", ":session.txt"]), "staged TTL");
    assert_eq!(git(root, &["show", ":staged addition"]), "added");
    restore(Staged, session_key).unwrap();
    assert_eq!(fs::read(root.join("session.txt")).unwrap(), original);
    assert_eq!(
        git(root, &["diff", "--cached", "--name-only"]),
        "staged addition"
    );

    fs::remove_file(root.join("session.txt")).unwrap();
    let remaining = registry
        .request(opened.session, Request::DiscardTrackedWorktree)
        .unwrap();
    assert_eq!(remaining.as_array().unwrap().len(), 1);
    assert_eq!(remaining[0]["area"], "untracked");
    assert_eq!(fs::read(root.join("session.txt")).unwrap(), original);
    assert!(!root.join("staged addition").exists());
    assert_eq!(
        fs::read_to_string(root.join("kept draft.txt")).unwrap(),
        "untracked\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("kept.ignored")).unwrap(),
        "ignored\n"
    );
    assert_eq!(git(root, &["diff", "--cached", "--name-only"]), "");
    assert_eq!(git(root, &["rev-parse", "HEAD"]), head);
}

#[test]
fn restore_rejects_untracked_collisions_and_handles_staged_renames() {
    let directory = fixture();
    let root = directory.path();
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let original = fs::read(root.join("session.txt")).unwrap();
    git(root, &["mv", "session.txt", "renamed.txt"]);
    fs::write(root.join("session.txt"), "local replacement\n").unwrap();
    fs::write(root.join(".git/info/exclude"), "session.txt\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();

    let result = registry.request(opened.session, Request::DiscardTrackedWorktree);
    assert!(result.unwrap_err().contains("non suivi ou ignoré"));
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "local replacement\n"
    );
    assert_eq!(fs::read(root.join("renamed.txt")).unwrap(), original);

    fs::remove_file(root.join("session.txt")).unwrap();
    let files = Repository::open(root).unwrap().worktree().unwrap();
    assert_eq!(files[0].file.old_path.as_deref(), Some("session.txt"));
    let remaining = registry
        .request(
            opened.session,
            Request::RestoreWorktreeFile {
                area: vedr::worktree::WipArea::Staged,
                key: files[0].file.key.clone(),
            },
        )
        .unwrap();
    assert!(remaining.as_array().unwrap().is_empty());
    assert!(!root.join("renamed.txt").exists());
    assert_eq!(fs::read(root.join("session.txt")).unwrap(), original);

    fs::write(root.join("session.txt"), "please keep\n").unwrap();
    git(
        root,
        &["commit", "--allow-empty", "-m", "HEAD changes outside Vedr"],
    );
    assert!(
        registry
            .request(opened.session, Request::DiscardTrackedWorktree)
            .unwrap_err()
            .contains("HEAD a changé")
    );
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "please keep\n"
    );
}

#[test]
fn discards_staged_additions_in_a_repository_without_commits() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    git(root, &["init", "-b", "main"]);
    fs::write(root.join("initial.txt"), "premier ajout\n").unwrap();
    fs::write(root.join("draft.txt"), "à garder\n").unwrap();
    git(root, &["add", "initial.txt"]);
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let remaining = registry
        .request(opened.session, Request::DiscardTrackedWorktree)
        .unwrap();
    assert_eq!(remaining[0]["path"], "draft.txt");
    assert!(!root.join("initial.txt").exists());
}

#[test]
fn discard_protects_untracked_case_aliases_on_case_insensitive_volumes() {
    let directory = fixture();
    let root = directory.path();
    git(root, &["rm", "session.txt"]);
    let alias = root.join("SESSION.txt");
    fs::write(&alias, "untracked contents\n").unwrap();
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let case_insensitive = root.join("session.txt").exists();
    let result = registry.request(opened.session, Request::DiscardTrackedWorktree);
    if case_insensitive {
        assert!(result.unwrap_err().contains("bloque la restauration"));
    } else {
        assert!(result.is_ok());
    }
    assert_eq!(fs::read_to_string(&alias).unwrap(), "untracked contents\n");
}

#[test]
fn lists_and_inspects_real_stashes_and_restores_only_the_selected_snapshot_file() {
    use vedr::stash::StashSource::{Tracked, Untracked};

    let directory = fixture();
    let root = directory.path();
    let other = "other.txt";
    fs::write(root.join(other), "base other\n").unwrap();
    git(root, &["add", other]);
    git(root, &["commit", "-m", "Ajoute un autre fichier"]);
    assert!(
        Repository::open(root)
            .unwrap()
            .stashes()
            .unwrap()
            .is_empty()
    );

    fs::write(root.join("session.txt"), "ttl=stash-index\n").unwrap();
    git(root, &["add", "session.txt"]);
    fs::write(root.join("session.txt"), "ttl=stash-worktree\n").unwrap();
    fs::write(root.join(other), "stash other\n").unwrap();
    fs::write(root.join("-draft notes.txt"), "stash draft\n").unwrap();
    git(root, &["stash", "push", "-u", "-m", "Ancien stash"]);
    let older = git(root, &["rev-parse", "stash@{0}"]);

    fs::write(root.join("session.txt"), "ttl=last-stash\n").unwrap();
    git(root, &["stash", "push", "-m", "Dernier stash"]);
    let newer = git(root, &["rev-parse", "stash@{0}"]);
    let reflog = git(root, &["stash", "list", "--format=%H %gd %gs"]);

    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let repo = Repository::open(root).unwrap();
    let stashes = repo.stashes().unwrap();
    assert_eq!(
        stashes
            .iter()
            .map(|stash| (stash.id.as_str(), stash.selector.as_str()))
            .collect::<Vec<_>>(),
        vec![(newer.as_str(), "stash@{0}"), (older.as_str(), "stash@{1}")]
    );
    assert!(stashes[1].subject.contains("Ancien stash"));

    let files = repo.stash_files(&older).unwrap();
    assert_eq!(files.len(), 3);
    let tracked = files.iter().find(|f| f.file.path == "session.txt").unwrap();
    let draft = files.iter().find(|f| f.source == Untracked).unwrap();
    let patch = repo
        .stash_patch(&older, Tracked, &tracked.file.key, None)
        .unwrap();
    assert!(
        patch.contains("-ttl=300") && patch.contains("+ttl=stash-worktree"),
        "{patch}"
    );
    assert!(!patch.contains("stash other") && !patch.contains("stash-index"));
    let patch = repo
        .stash_patch(&older, Untracked, &draft.file.key, None)
        .unwrap();
    assert!(patch.contains("+stash draft"), "{patch}");

    fs::write(root.join("session.txt"), "ttl=local-index\n").unwrap();
    git(root, &["add", "session.txt"]);
    fs::write(root.join("session.txt"), "ttl=local-worktree\n").unwrap();
    fs::write(root.join(other), "local other\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let restore = |id: &str, file: &vedr::stash::StashFile| {
        registry.request(
            opened.session,
            Request::RestoreStashFile {
                id: id.into(),
                source: file.source,
                key: file.file.key.clone(),
            },
        )
    };
    assert!(restore(&git(root, &["rev-parse", "HEAD"]), tracked).is_err());
    restore(&older, tracked).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=stash-worktree\n"
    );
    assert_eq!(
        fs::read_to_string(root.join(other)).unwrap(),
        "local other\n"
    );
    restore(&older, draft).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("-draft notes.txt")).unwrap(),
        "stash draft\n"
    );
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(git(root, &["stash", "list", "--format=%H %gd %gs"]), reflog);

    fs::write(root.join("-draft notes.txt"), "local draft\n").unwrap();
    assert!(
        restore(&older, draft)
            .unwrap_err()
            .contains("bloque la restauration")
    );
    assert_eq!(
        fs::read_to_string(root.join("-draft notes.txt")).unwrap(),
        "local draft\n"
    );

    git(root, &["stash", "drop", "stash@{1}"]);
    assert!(
        restore(&older, tracked)
            .unwrap_err()
            .contains("n’est plus disponible")
    );
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
}

#[test]
fn stash_diffs_show_deleted_files_and_renames_restore_only_the_destination() {
    use vedr::stash::StashSource::Tracked;

    let directory = fixture();
    let root = directory.path();
    fs::write(root.join("removed.txt"), "previous contents\n").unwrap();
    git(root, &["add", "removed.txt"]);
    git(root, &["commit", "-m", "Ajoute un fichier à supprimer"]);
    git(root, &["mv", "session.txt", "renamed.txt"]);
    git(root, &["rm", "removed.txt"]);
    git(root, &["stash", "push", "-m", "Renommage et suppression"]);

    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let repo = Repository::open(root).unwrap();
    let id = &repo.stashes().unwrap()[0].id;
    let files = repo.stash_files(id).unwrap();
    let removed = files.iter().find(|f| f.file.status == "D").unwrap();
    let renamed = files
        .iter()
        .find(|f| f.file.status.starts_with('R'))
        .unwrap();
    assert_eq!(renamed.file.old_path.as_deref(), Some("session.txt"));
    let patch = repo
        .stash_patch(id, Tracked, &removed.file.key, None)
        .unwrap();
    assert!(patch.contains("-previous contents"), "{patch}");
    let patch = repo
        .stash_patch(
            id,
            Tracked,
            &renamed.file.key,
            renamed.file.old_key.as_deref(),
        )
        .unwrap();
    assert!(
        patch.contains("rename from session.txt") && patch.contains("rename to renamed.txt"),
        "{patch}"
    );

    let restore = |key| {
        registry.request(
            opened.session,
            Request::RestoreStashFile {
                id: id.clone(),
                source: Tracked,
                key,
            },
        )
    };
    let index = fs::read(root.join(".git/index")).unwrap();
    assert!(restore(removed.file.key.clone()).is_err());
    restore(renamed.file.key.clone()).unwrap();
    assert_eq!(
        fs::read(root.join("session.txt")).unwrap(),
        fs::read(root.join("renamed.txt")).unwrap()
    );
    assert_eq!(
        fs::read_to_string(root.join("removed.txt")).unwrap(),
        "previous contents\n"
    );
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(&repo.stashes().unwrap()[0].id, id);
}

#[test]
fn creates_and_reapplies_stashes_with_the_selected_untracked_scope() {
    let directory = fixture();
    let root = directory.path();
    let session = Session::default();
    let opened = session.open(root).unwrap();
    let head = git(root, &["rev-parse", "HEAD"]);
    let create = |message: &str, include_untracked| {
        session.request(
            opened.session,
            Request::CreateStash {
                message: message.into(),
                include_untracked,
            },
        )
    };
    fs::write(root.join(".git/info/exclude"), "*.ignored\n").unwrap();
    fs::write(root.join("local.ignored"), "ignored data\n").unwrap();
    fs::write(root.join("draft.txt"), "draft data\n").unwrap();
    fs::write(root.join("session.txt"), "ttl=staged\n").unwrap();
    git(root, &["add", "session.txt"]);
    fs::write(root.join("session.txt"), "ttl=worktree\n").unwrap();

    let first = create("Changements suivis", false).unwrap();
    assert!(
        first["subject"]
            .as_str()
            .unwrap()
            .contains("Changements suivis")
    );
    assert_eq!(git(root, &["status", "--short"]), "?? draft.txt");
    let repo = Repository::open(root).unwrap();
    let first_id = first["id"].as_str().unwrap();
    assert!(
        repo.stash_files(first_id)
            .unwrap()
            .iter()
            .all(|file| file.source == vedr::stash::StashSource::Tracked)
    );
    assert!(create("", false).unwrap().is_null());
    assert_eq!(repo.stashes().unwrap().len(), 1);

    let second = create("--inclure les brouillons", true).unwrap();
    let second_id = second["id"].as_str().unwrap();
    assert_eq!(git(root, &["status", "--short"]), "");
    assert!(!root.join("draft.txt").exists());
    assert_eq!(
        fs::read_to_string(root.join("local.ignored")).unwrap(),
        "ignored data\n"
    );
    let files = repo.stash_files(second_id).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].file.path, "draft.txt");

    let reflog = git(root, &["stash", "list", "--format=%H %gd %gs"]);
    for id in [first_id, second_id] {
        session
            .request(opened.session, Request::ApplyStash { id: id.into() })
            .unwrap();
    }
    assert_eq!(git(root, &["show", ":session.txt"]), "ttl=staged");
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=worktree\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("draft.txt")).unwrap(),
        "draft data\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("local.ignored")).unwrap(),
        "ignored data\n"
    );
    assert_eq!(git(root, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(root, &["stash", "list", "--format=%H %gd %gs"]), reflog);
}

#[test]
fn applying_a_stash_blocks_local_overwrites_and_preserves_a_conflicting_stash() {
    let directory = fixture();
    let root = directory.path();
    let session = Session::default();
    let opened = session.open(root).unwrap();
    fs::write(root.join("session.txt"), "ttl=stash\n").unwrap();
    fs::write(root.join("addition.txt"), "staged addition\n").unwrap();
    git(root, &["add", "addition.txt"]);
    fs::write(root.join("draft.txt"), "stored draft\n").unwrap();
    let created = session
        .request(
            opened.session,
            Request::CreateStash {
                message: "Changements protégés".into(),
                include_untracked: true,
            },
        )
        .unwrap();
    let id = created["id"].as_str().unwrap();
    let apply = |session_id| session.request(session_id, Request::ApplyStash { id: id.into() });
    fs::write(root.join(".git/info/exclude"), "addition.txt\n").unwrap();
    fs::write(root.join("addition.txt"), "ignored local file\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    assert!(
        apply(opened.session)
            .unwrap_err()
            .contains("non suivi ou ignoré")
    );
    assert_eq!(
        fs::read_to_string(root.join("addition.txt")).unwrap(),
        "ignored local file\n"
    );
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert!(!root.join("draft.txt").exists());

    fs::remove_file(root.join("addition.txt")).unwrap();
    fs::write(root.join("draft.txt"), "different local draft\n").unwrap();
    assert!(
        apply(opened.session)
            .unwrap_err()
            .contains("non suivi ou ignoré")
    );
    assert_eq!(
        fs::read_to_string(root.join("draft.txt")).unwrap(),
        "different local draft\n"
    );
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);

    fs::remove_file(root.join("draft.txt")).unwrap();
    fs::write(root.join("session.txt"), "ttl=committed\n").unwrap();
    git(root, &["commit", "-am", "Changement concurrent"]);
    let refreshed = session.refresh(opened.session).unwrap();
    assert!(apply(refreshed.session).is_err());
    let worktree = session
        .request(refreshed.session, Request::Worktree)
        .unwrap();
    assert!(
        worktree
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["path"] == "session.txt" && file["status"] == "U")
    );
    assert_eq!(git(root, &["rev-parse", "refs/stash"]), id);
}

#[test]
fn drops_only_the_confirmed_stash_without_touching_local_files_or_index() {
    let directory = fixture();
    let root = directory.path();
    fs::write(root.join("session.txt"), "ttl=older\n").unwrap();
    git(root, &["stash", "push", "-m", "Ancien"]);
    let repo = Repository::open(root).unwrap();
    let stale = repo.stashes().unwrap().remove(0);
    fs::write(root.join("session.txt"), "ttl=newer\n").unwrap();
    git(root, &["stash", "push", "-m", "Récent"]);
    let latest = git(root, &["rev-parse", "refs/stash"]);
    let registry = Session::default();
    let opened = registry.open(root).unwrap();

    let ids = git(root, &["stash", "list", "--format=%H"]);
    assert!(
        registry
            .request(opened.session, Request::PopStash { stash: stale })
            .is_err()
    );
    let mut stale_drop = repo.stashes().unwrap().remove(1);
    stale_drop.selector = "stash@{0}".into();
    assert!(
        registry
            .request(opened.session, Request::DropStash { stash: stale_drop })
            .is_err()
    );
    assert_eq!(git(root, &["stash", "list", "--format=%H"]), ids);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=300\nrefresh=120\n"
    );

    fs::write(root.join("session.txt"), "ttl=local-index\n").unwrap();
    git(root, &["add", "session.txt"]);
    let index = fs::read(root.join(".git/index")).unwrap();
    fs::write(root.join("session.txt"), "ttl=local-worktree\n").unwrap();
    let stash = repo.stashes().unwrap().remove(1);
    registry
        .request(opened.session, Request::DropStash { stash })
        .unwrap();
    assert_eq!(git(root, &["stash", "list", "--format=%H"]), latest);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=local-worktree\n"
    );
    let last = repo.stashes().unwrap().remove(0);
    registry
        .request(opened.session, Request::DropStash { stash: last })
        .unwrap();
    assert!(repo.stashes().unwrap().is_empty());
}

#[test]
fn pop_applies_an_older_stash_and_removes_only_that_entry() {
    let directory = fixture();
    let root = directory.path();
    fs::write(root.join("session.txt"), "ttl=staged\n").unwrap();
    git(root, &["add", "session.txt"]);
    fs::write(root.join("session.txt"), "ttl=stored\n").unwrap();
    fs::write(root.join("notes.txt"), "stockées\n").unwrap();
    git(root, &["stash", "push", "-u", "-m", "À réappliquer"]);
    fs::write(root.join("session.txt"), "ttl=newer\n").unwrap();
    git(root, &["stash", "push", "-m", "À conserver"]);
    let latest = git(root, &["rev-parse", "refs/stash"]);

    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let stash = Repository::open(root).unwrap().stashes().unwrap().remove(1);
    let response = registry
        .request(opened.session, Request::PopStash { stash })
        .unwrap();
    assert!(response.is_null());
    assert_eq!(git(root, &["stash", "list", "--format=%H"]), latest);
    assert_eq!(git(root, &["show", ":session.txt"]), "ttl=staged");
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=stored\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("notes.txt")).unwrap(),
        "stockées\n"
    );
}

#[test]
fn pop_retains_the_stash_when_git_reports_a_conflict_or_cannot_drop_it() {
    let directory = fixture();
    let root = directory.path();
    fs::write(root.join("session.txt"), "ttl=stored\n").unwrap();
    git(
        root,
        &["stash", "push", "-m", "À conserver en cas d’erreur"],
    );
    let id = git(root, &["rev-parse", "refs/stash"]);
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let repo = Repository::open(root).unwrap();
    let pop = |session| {
        let stash = repo.stashes().unwrap().remove(0);
        registry.request(session, Request::PopStash { stash })
    };

    let lock = root.join(".git/refs/stash.lock");
    fs::write(&lock, "").unwrap();
    let response = pop(opened.session).unwrap();
    assert!(
        response.as_str().unwrap().contains("stash.lock"),
        "{response}"
    );
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=stored\n"
    );
    assert_eq!(git(root, &["rev-parse", "refs/stash"]), id);
    fs::remove_file(lock).unwrap();

    fs::write(root.join("session.txt"), "ttl=other-commit\n").unwrap();
    git(root, &["commit", "-am", "Changement concurrent"]);
    let refreshed = registry.refresh(opened.session).unwrap();
    assert!(pop(refreshed.session).is_err());
    assert_eq!(git(root, &["rev-parse", "refs/stash"]), id);
    assert!(
        repo.worktree()
            .unwrap()
            .iter()
            .any(|entry| entry.file.status == "U")
    );
}

#[test]
fn stages_and_unstages_one_file_then_commits_the_index_only() {
    use vedr::worktree::WipArea::*;

    let directory = fixture();
    let root = directory.path();
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let head = git(root, &["rev-parse", "HEAD"]);
    let update = |area, name| {
        let files = Repository::open(root).unwrap().worktree().unwrap();
        let file = files
            .iter()
            .find(|file| file.area == area && file.file.path == name)
            .unwrap();
        registry.request(
            opened.session,
            Request::UpdateIndexFile {
                area,
                key: file.file.key.clone(),
            },
        )
    };

    let draft = "not in commit.txt";
    let quoted = "-in [commit].txt";
    fs::write(root.join(draft), "draft\n").unwrap();
    fs::write(root.join(quoted), "new staged file\n").unwrap();
    fs::write(root.join("session.txt"), "ttl=first-version\n").unwrap();
    assert!(
        registry
            .request(
                opened.session,
                Request::CreateCommit {
                    message: "Trop tôt".into()
                }
            )
            .is_err()
    );

    update(Unstaged, "session.txt").unwrap();
    assert_eq!(git(root, &["show", ":session.txt"]), "ttl=first-version");
    fs::write(root.join("session.txt"), "ttl=second-version\n").unwrap();
    update(Staged, "session.txt").unwrap();
    assert_eq!(git(root, &["show", ":session.txt"]), "ttl=300\nrefresh=120");
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=second-version\n"
    );
    update(Unstaged, "session.txt").unwrap();
    update(Untracked, quoted).unwrap();
    update(Staged, quoted).unwrap();
    assert_eq!(
        fs::read_to_string(root.join(quoted)).unwrap(),
        "new staged file\n"
    );
    update(Untracked, quoted).unwrap();

    fs::write(root.join("session.txt"), "ttl=still-in-worktree\n").unwrap();
    assert!(
        registry
            .request(
                opened.session,
                Request::CreateCommit {
                    message: " \n ".into()
                }
            )
            .is_err()
    );
    let committed = registry
        .request(
            opened.session,
            Request::CreateCommit {
                message: "Ajuste la session\n\n# Détail littéral du commit\n".into(),
            },
        )
        .unwrap();
    assert_eq!(committed["session"], opened.session + 1);
    let id = git(root, &["rev-parse", "HEAD"]);
    assert_eq!(committed["repo"]["head"], id);
    assert_eq!(committed["repo"]["firstPage"]["commits"][0]["id"], id);
    assert_eq!(git(root, &["rev-parse", "HEAD^"]), head);
    assert_eq!(
        git(root, &["log", "-1", "--format=%B"]),
        "Ajuste la session\n\n# Détail littéral du commit"
    );
    assert_eq!(
        git(root, &["show", "HEAD:session.txt"]),
        "ttl=second-version"
    );
    assert_eq!(
        git(root, &["show", "HEAD:-in [commit].txt"]),
        "new staged file"
    );
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=still-in-worktree\n"
    );
    assert_eq!(fs::read_to_string(root.join(draft)).unwrap(), "draft\n");
    assert_eq!(git(root, &["ls-tree", "HEAD", "--", draft]), "");
    assert_eq!(git(root, &["diff", "--cached", "--name-only"]), "");
    assert!(registry.request(opened.session, Request::Worktree).is_err());
}

#[test]
fn indexes_deletions_and_unstages_a_rename_without_undoing_it_on_disk() {
    use vedr::worktree::WipArea::*;

    let directory = fixture();
    let root = directory.path();
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let repo = Repository::open(root).unwrap();
    fs::remove_file(root.join("session.txt")).unwrap();
    let file = repo.worktree().unwrap().remove(0);
    assert_eq!(file.file.status, "D");
    registry
        .request(
            opened.session,
            Request::UpdateIndexFile {
                area: Unstaged,
                key: file.file.key.clone(),
            },
        )
        .unwrap();
    assert_eq!(
        git(root, &["diff", "--cached", "--name-status"]),
        "D\tsession.txt"
    );
    registry
        .request(
            opened.session,
            Request::UpdateIndexFile {
                area: Staged,
                key: file.file.key,
            },
        )
        .unwrap();
    assert!(!root.join("session.txt").exists());
    assert_eq!(git(root, &["diff", "--cached", "--name-status"]), "");

    git(root, &["restore", "session.txt"]);
    git(root, &["mv", "session.txt", "session-renamed.txt"]);
    let file = repo.worktree().unwrap().remove(0);
    assert_eq!(file.file.status, "R");
    assert_eq!(file.file.old_path.as_deref(), Some("session.txt"));
    registry
        .request(
            opened.session,
            Request::UpdateIndexFile {
                area: Staged,
                key: file.file.key,
            },
        )
        .unwrap();
    assert_eq!(git(root, &["diff", "--cached", "--name-status"]), "");
    assert!(!root.join("session.txt").exists());
    assert!(root.join("session-renamed.txt").exists());
}

#[test]
fn supports_unstaging_before_the_first_commit_and_respects_commit_hooks() {
    use std::os::unix::fs::PermissionsExt;
    use vedr::worktree::WipArea::*;

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Vedr Test"]);
    git(root, &["config", "user.email", "vedr@example.invalid"]);
    git(root, &["config", "commit.gpgsign", "false"]);
    fs::write(root.join("first.txt"), "initial file\n").unwrap();

    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let repo = Repository::open(root).unwrap();
    let key = repo.worktree().unwrap().remove(0).file.key;
    let update = |area| {
        registry.request(
            opened.session,
            Request::UpdateIndexFile {
                area,
                key: key.clone(),
            },
        )
    };
    update(Untracked).unwrap();
    update(Staged).unwrap();
    assert_eq!(git(root, &["status", "--short"]), "?? first.txt");
    update(Untracked).unwrap();

    let hook = root.join(".git/hooks/commit-msg");
    fs::write(
        &hook,
        "#!/bin/sh\necho 'message refusé par le hook' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    let commit = || {
        registry.request(
            opened.session,
            Request::CreateCommit {
                message: "Premier commit".into(),
            },
        )
    };
    assert!(commit().unwrap_err().contains("message refusé par le hook"));
    assert_eq!(git(root, &["status", "--short"]), "A  first.txt");

    fs::remove_file(hook).unwrap();
    let opened = commit().unwrap();
    assert_eq!(opened["repo"]["branch"], "main");
    assert_eq!(
        opened["repo"]["firstPage"]["commits"][0]["subject"],
        "Premier commit"
    );
    assert_eq!(git(root, &["show", "HEAD:first.txt"]), "initial file");
}

#[test]
fn indexing_a_deleted_file_does_not_index_a_replacement_directory() {
    use vedr::worktree::WipArea::*;

    let directory = fixture();
    let root = directory.path();
    let registry = Session::default();
    let opened = registry.open(root).unwrap();
    let repo = Repository::open(root).unwrap();
    fs::remove_file(root.join("session.txt")).unwrap();
    fs::create_dir(root.join("session.txt")).unwrap();
    fs::write(root.join("session.txt/new.txt"), "not staged\n").unwrap();

    let update = |area, name| {
        let files = repo.worktree().unwrap();
        let file = files
            .iter()
            .find(|f| f.area == area && f.file.path == name)
            .unwrap();
        registry.request(
            opened.session,
            Request::UpdateIndexFile {
                area,
                key: file.file.key.clone(),
            },
        )
    };
    assert!(update(Untracked, "session.txt/new.txt").is_err());
    update(Unstaged, "session.txt").unwrap();
    assert_eq!(
        git(root, &["diff", "--cached", "--name-status"]),
        "D\tsession.txt"
    );
    update(Untracked, "session.txt/new.txt").unwrap();
    assert!(
        update(Staged, "session.txt").is_err(),
        "unstaging a parent must not also remove its staged child"
    );
    update(Staged, "session.txt/new.txt").unwrap();
    update(Staged, "session.txt").unwrap();
    assert_eq!(git(root, &["diff", "--cached", "--name-status"]), "");
    assert_eq!(
        fs::read_to_string(root.join("session.txt/new.txt")).unwrap(),
        "not staged\n"
    );
}

fn partial_selection_patch(
    session: &Session,
    id: u64,
    area: vedr::worktree::WipArea,
    path: &str,
) -> (String, String) {
    let list = session.request(id, Request::Worktree).unwrap();
    let area_name = serde_json::to_value(area).unwrap();
    let key = list
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["area"] == area_name && entry["path"] == path)
        .unwrap()["key"]
        .as_str()
        .unwrap()
        .to_owned();
    let patch = session
        .request(
            id,
            Request::WorktreePatch {
                area,
                base: None,
                reverse: false,
                key: key.clone(),
                old_key: None,
                ignore_whitespace: false,
                context_lines: None,
            },
        )
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned();
    (key, patch)
}

fn partial_selection_request(
    area: vedr::worktree::WipArea,
    (key, expected_patch): (String, String),
    hunk_index: usize,
    line: Option<&str>,
) -> Request {
    let line_index = line.map(|line| {
        expected_patch
            .split('\n')
            .position(|candidate| candidate == line)
            .unwrap()
    });
    Request::UpdateIndexSelection {
        area,
        key,
        expected_patch,
        hunk_index,
        line_index,
    }
}

fn indexed_bytes(root: &Path, path: &str) -> Vec<u8> {
    let output = Command::new("/usr/bin/git")
        .current_dir(root)
        .args(["show", &format!(":{path}")])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

#[test]
fn stages_and_unstages_hunks_and_single_lines_without_rewriting_worktree() {
    use vedr::worktree::WipArea::*;
    let repo = fixture();
    let root = repo.path();
    let name = "fichier [partiel].txt";
    let path = root.join(name);
    let unchanged: String = (0..20).map(|id| format!("context-{id}\n")).collect();
    let original = format!("old\n{unchanged}second\n");
    let draft = format!("new\n{unchanged}changed\n");
    fs::write(&path, &original).unwrap();
    git(root, &["add", "--", name]);
    git(root, &["commit", "-m", "Two hunks"]);
    fs::write(&path, &draft).unwrap();
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let apply = |area, hunk, line| {
        let patch = partial_selection_patch(&session, id, area, name);
        session
            .request(id, partial_selection_request(area, patch, hunk, line))
            .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), draft);
    };

    apply(Unstaged, 1, None);
    assert_eq!(
        indexed_bytes(root, name),
        format!("old\n{unchanged}changed\n").as_bytes()
    );
    apply(Unstaged, 0, Some("+new"));
    assert_eq!(
        indexed_bytes(root, name),
        format!("old\nnew\n{unchanged}changed\n").as_bytes()
    );
    apply(Unstaged, 0, Some("-old"));
    assert_eq!(indexed_bytes(root, name), draft.as_bytes());
    apply(Staged, 0, Some("-old"));
    assert_eq!(
        indexed_bytes(root, name),
        format!("old\nnew\n{unchanged}changed\n").as_bytes()
    );
    apply(Staged, 0, Some("+new"));
    assert_eq!(
        indexed_bytes(root, name),
        format!("old\n{unchanged}changed\n").as_bytes()
    );
    apply(Staged, 0, None);
    assert_eq!(indexed_bytes(root, name), original.as_bytes());
}

#[test]
fn partially_indexes_new_crlf_files_and_preserves_a_missing_final_newline() {
    use vedr::worktree::WipArea::*;
    let repo = fixture();
    let root = repo.path();
    let name = "new.txt";
    let path = root.join(name);
    fs::write(root.join(".gitattributes"), "*.txt text eol=lf\n").unwrap();
    let draft = b"first\r\nsecond\r\nlast";
    fs::write(&path, draft).unwrap();
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let apply = |area, line| {
        let patch = partial_selection_patch(&session, id, area, name);
        session
            .request(id, partial_selection_request(area, patch, 0, line))
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), draft);
    };

    apply(Untracked, Some("+first"));
    assert_eq!(indexed_bytes(root, name), b"first\n");
    apply(Unstaged, Some("+last"));
    assert_eq!(indexed_bytes(root, name), b"first\nlast");
    apply(Staged, Some("+first"));
    assert_eq!(indexed_bytes(root, name), b"last");
    apply(Staged, None);
    assert_eq!(git(root, &["ls-files", "--", name]), "");
}

#[test]
fn partially_stages_deletions_and_preserves_non_utf8_blob_bytes() {
    use vedr::worktree::WipArea::*;
    let repo = fixture();
    let root = repo.path();
    let name = "bytes.txt";
    let path = root.join(name);
    let original = b"first\r\n\xfflast";
    fs::write(&path, original).unwrap();
    git(root, &["add", "--", name]);
    git(root, &["commit", "-m", "Track bytes"]);
    fs::remove_file(&path).unwrap();
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let apply = |area, line| {
        let patch = partial_selection_patch(&session, id, area, name);
        session
            .request(id, partial_selection_request(area, patch, 0, line))
            .unwrap();
        assert!(!path.exists());
    };

    apply(Unstaged, Some("-first\r"));
    assert_eq!(indexed_bytes(root, name), b"\xfflast");
    apply(Unstaged, None);
    assert_eq!(git(root, &["ls-files", "--", name]), "");
    apply(Staged, None);
    assert_eq!(indexed_bytes(root, name), original);
}

#[test]
fn rejects_stale_invalid_and_locked_index_selections_in_a_linked_worktree() {
    use vedr::worktree::WipArea::*;
    let directory = fixture();
    let root = directory.path();
    let linked = tempfile::tempdir().unwrap();
    let linked_name = linked.path().to_str().unwrap();
    git(root, &["worktree", "add", "-b", "linked", linked_name]);
    let path = linked.path().join("session.txt");
    fs::write(&path, "temporary\nrefresh=120\n").unwrap();
    let session = Session::default();
    let id = session.open(linked.path()).unwrap().session;
    let stale = partial_selection_patch(&session, id, Unstaged, "session.txt");
    fs::write(&path, "current\nrefresh=120\n").unwrap();
    let current = partial_selection_patch(&session, id, Unstaged, "session.txt");
    let submit = |patch, hunk, line| {
        session.request(id, partial_selection_request(Unstaged, patch, hunk, line))
    };
    assert!(
        submit(stale, 0, None)
            .unwrap_err()
            .contains("diff a changé")
    );
    assert!(submit(current.clone(), 1, None).is_err());
    assert!(submit(current.clone(), 0, Some(" refresh=120")).is_err());
    let index = git(
        linked.path(),
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    );
    let index_lock = format!("{index}.lock");
    fs::write(&index_lock, "another process").unwrap();
    assert!(
        submit(current.clone(), 0, None)
            .unwrap_err()
            .contains("verrouiller")
    );
    assert_eq!(fs::read_to_string(&index_lock).unwrap(), "another process");
    assert_eq!(
        indexed_bytes(linked.path(), "session.txt"),
        b"ttl=300\nrefresh=120\n"
    );
    fs::remove_file(index_lock).unwrap();

    submit(current, 0, None).unwrap();
    assert_eq!(
        indexed_bytes(linked.path(), "session.txt"),
        b"current\nrefresh=120\n"
    );
    assert_eq!(
        indexed_bytes(root, "session.txt"),
        b"ttl=300\nrefresh=120\n"
    );
    assert_eq!(fs::read(&path).unwrap(), b"current\nrefresh=120\n");
}

#[test]
fn rejects_stale_non_utf8_diffs_and_path_collisions_before_updating_the_index() {
    use vedr::worktree::WipArea::*;
    let repo = fixture();
    let root = repo.path();
    let path = root.join("session.txt");
    let session = Session::default();
    let id = session.open(root).unwrap().session;

    fs::write(&path, b"\xff\n").unwrap();
    let stale = partial_selection_patch(&session, id, Unstaged, "session.txt");
    fs::write(&path, b"\xfe\n").unwrap();
    let fresh = partial_selection_patch(&session, id, Unstaged, "session.txt");
    assert_ne!(stale.1, fresh.1);
    assert!(
        session
            .request(id, partial_selection_request(Unstaged, stale, 0, None))
            .unwrap_err()
            .contains("diff a changé")
    );

    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    fs::write(path.join("nested.txt"), "preserve me\n").unwrap();
    let nested = partial_selection_patch(&session, id, Untracked, "session.txt/nested.txt");
    assert!(
        session
            .request(id, partial_selection_request(Untracked, nested, 0, None))
            .is_err()
    );
    assert_eq!(
        indexed_bytes(root, "session.txt"),
        b"ttl=300\nrefresh=120\n"
    );
    assert_eq!(git(root, &["ls-files", "--", "session.txt/nested.txt"]), "");
    assert_eq!(fs::read(path.join("nested.txt")).unwrap(), b"preserve me\n");
}

#[test]
fn selective_indexing_leaves_external_filters_to_the_whole_file_action() {
    use vedr::worktree::WipArea::*;
    let repo = fixture();
    let root = repo.path();
    let name = "filter.txt";
    fs::write(root.join(".gitattributes"), "filter.txt filter=vedrtest\n").unwrap();
    git(
        root,
        &["config", "filter.vedrtest.clean", "touch filter-ran; cat"],
    );
    fs::write(root.join(name), "one\ntwo\n").unwrap();
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let patch = partial_selection_patch(&session, id, Untracked, name);
    assert!(
        session
            .request(
                id,
                partial_selection_request(Untracked, patch, 0, Some("+one"))
            )
            .unwrap_err()
            .contains("filtre Git")
    );
    assert!(!root.join("filter-ran").exists());
    assert_eq!(git(root, &["ls-files", "--", name]), "");
}

#[test]
fn partial_indexing_respects_git_filemode_and_handles_unusual_filenames() {
    use std::os::unix::fs::PermissionsExt;
    use vedr::worktree::WipArea::*;
    let repo = fixture();
    let root = repo.path();
    let name = "-étrange,nom\t[1]\n.txt";
    let path = root.join(name);
    git(root, &["config", "core.filemode", "false"]);
    fs::write(&path, b"one\ntwo\n").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let patch = partial_selection_patch(&session, id, Untracked, name);
    session
        .request(
            id,
            partial_selection_request(Untracked, patch, 0, Some("+two")),
        )
        .unwrap();
    assert_eq!(indexed_bytes(root, name), b"two\n");
    assert!(
        git(root, &["ls-files", "--stage"])
            .lines()
            .all(|line| line.starts_with("100644 "))
    );
    assert_eq!(fs::read(&path).unwrap(), b"one\ntwo\n");
    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o755
    );
}

fn rewrite_request(
    session: &Session,
    id: u64,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    session.request(id, serde_json::from_value(request).unwrap())
}

fn add_commit(root: &Path, path: &str, content: &str, message: &str) -> String {
    let path_on_disk = root.join(path);
    fs::create_dir_all(path_on_disk.parent().unwrap()).unwrap();
    fs::write(path_on_disk, content).unwrap();
    git(root, &["add", "--force", "--", path]);
    git(root, &["commit", "-m", message]);
    git(root, &["rev-parse", "HEAD"])
}

fn assert_no_rewrite_state(root: &Path) {
    for name in [
        "CHERRY_PICK_HEAD",
        "REBASE_HEAD",
        "sequencer",
        "rebase-merge",
        "rebase-apply",
        "index.lock",
        "HEAD.lock",
        "refs/heads/main.lock",
    ] {
        assert!(!root.join(".git").join(name).exists(), "left {name}");
    }
    assert_eq!(
        git(root, &["worktree", "list", "--porcelain"])
            .lines()
            .filter(|line| line.starts_with("worktree "))
            .count(),
        1
    );
}

#[test]
fn rewrites_commits_in_order_and_retains_branch_history_across_refresh_and_checkout() {
    use serde_json::json;

    let directory = fixture();
    let root = directory.path();
    let base = git(root, &["rev-parse", "HEAD"]);
    git(root, &["switch", "-c", "topic"]);
    let one = add_commit(root, "first", "first\n", "First");
    let two = add_commit(root, "second", "second\n", "Second");
    git(root, &["switch", "main"]);
    let initial = add_commit(root, "base", "base\n", "Main");
    let session = Session::default();
    let id = session.open(root).unwrap().session;

    let picked = rewrite_request(
        &session,
        id,
        json!({"action":"cherryPick","ids":[two, one]}),
    )
    .unwrap();
    let picked_id = picked["session"].as_u64().unwrap();
    let picked_head = git(root, &["rev-parse", "HEAD"]);
    assert_eq!(git(root, &["log", "-2", "--format=%s"]), "First\nSecond");
    assert_eq!(git(root, &["rev-parse", "HEAD~2"]), initial);
    assert_eq!(git(root, &["rev-parse", "topic"]), two);
    assert_eq!(git(root, &["status", "--porcelain"]), "");
    assert!(rewrite_request(&session, id, json!({"action":"undoRewrite"})).is_err());

    let id = session.refresh(picked_id).unwrap().session;
    let id = session.checkout(id, "topic").unwrap().opened.session;
    assert_eq!(
        rewrite_request(&session, id, json!({"action":"rewriteStatus"})).unwrap(),
        json!({"undo":null,"redo":null})
    );
    let id = session.checkout(id, "main").unwrap().opened.session;
    let rebased = rewrite_request(
        &session,
        id,
        json!({"action":"interactiveRebase","base":initial,"onto":base,"steps":[
            {"id":picked["repo"]["head"],"kind":"pick"},
            {"id":git(root, &["rev-parse", "HEAD^"]),"kind":"pick"},
        ]}),
    )
    .unwrap();
    let rebased_head = git(root, &["rev-parse", "HEAD"]);
    assert_eq!(git(root, &["log", "-2", "--format=%s"]), "Second\nFirst");
    assert!(!root.join("base").exists());
    let mut id = rebased["session"].as_u64().unwrap();
    for (action, expected) in [
        ("undoRewrite", &picked_head),
        ("undoRewrite", &initial),
        ("redoRewrite", &picked_head),
        ("redoRewrite", &rebased_head),
    ] {
        let opened = rewrite_request(&session, id, json!({"action":action})).unwrap();
        id = opened["session"].as_u64().unwrap();
        assert_eq!(opened["repo"]["head"].as_str(), Some(expected.as_str()));
        assert_eq!(git(root, &["rev-parse", "HEAD"]), *expected);
        assert_eq!(git(root, &["status", "--porcelain"]), "");
    }
    assert_no_rewrite_state(root);
    let id = session.open(root).unwrap().session;
    assert_eq!(
        rewrite_request(&session, id, json!({"action":"rewriteStatus"})).unwrap(),
        json!({"undo":null,"redo":null})
    );
}

#[test]
fn interactive_rebase_rewords_squashes_fixes_up_and_drops_with_original_author() {
    use serde_json::json;

    let directory = fixture();
    let root = directory.path();
    let base = git(root, &["rev-parse", "HEAD"]);
    git(root, &["config", "user.name", "Original Author"]);
    let one = add_commit(root, "one", "1\n", "Original message");
    git(root, &["config", "user.name", "Camille Test"]);
    let two = add_commit(root, "two", "2\n", "Message to keep");
    let three = add_commit(root, "three", "3\n", "Message to discard");
    let four = add_commit(root, "four", "4\n", "Change to discard");

    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let plan = rewrite_request(&session, id, json!({"action":"rebasePlan","base":base})).unwrap();
    let commits = plan.as_array().unwrap();
    assert_eq!(
        commits
            .iter()
            .map(|commit| commit["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec![&one, &two, &three, &four]
    );
    assert_eq!(commits[0]["subject"], "Original message");
    assert_eq!(commits[0]["message"], "Original message");
    let no_change = commits
        .iter()
        .map(|commit| json!({"id":commit["id"],"kind":"pick"}))
        .collect::<Vec<_>>();
    let opened = rewrite_request(
        &session,
        id,
        json!({"action":"interactiveRebase","base":base,"onto":base,"steps":no_change}),
    )
    .unwrap();
    let id = opened["session"].as_u64().unwrap();
    assert_eq!(opened["repo"]["head"], four);
    assert_eq!(
        rewrite_request(&session, id, json!({"action":"rewriteStatus"})).unwrap(),
        json!({"undo":null,"redo":null})
    );

    let opened = rewrite_request(
        &session,
        id,
        json!({"action":"interactiveRebase","base":base,"onto":base,"steps":[
            {"id":four,"kind":"drop"},
            {"id":one,"kind":"reword","message":"New title\n\nBody"},
            {"id":two,"kind":"squash","message":""},
            {"id":three,"kind":"fixup"}
        ]}),
    )
    .unwrap();
    assert_eq!(git(root, &["log", "-1", "--format=%an"]), "Original Author");
    assert_eq!(
        git(root, &["log", "-1", "--format=%B"]),
        "New title\n\nBody\n\nMessage to keep"
    );
    assert_eq!(git(root, &["rev-parse", "HEAD^"]), base);
    for name in ["one", "two", "three"] {
        assert!(root.join(name).is_file());
    }
    assert!(!root.join("four").exists());
    assert_eq!(opened["repo"]["head"], git(root, &["rev-parse", "HEAD"]));
    assert_no_rewrite_state(root);
}

#[test]
fn a_conflict_rolls_back_the_whole_batch_and_blocks_dirty_or_busy_repositories() {
    use serde_json::json;

    let directory = fixture();
    let root = directory.path();
    git(root, &["switch", "-c", "topic"]);
    let first = add_commit(root, "added", "addition\n", "First");
    let second = add_commit(root, "session.txt", "topic\n", "Second");
    git(root, &["switch", "main"]);
    let head = add_commit(root, "session.txt", "main\n", "Main");
    fs::write(root.join("scratch"), "local\n").unwrap();
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let index = fs::read(root.join(".git/index")).unwrap();
    let refs = git(root, &["show-ref"]);

    let result = rewrite_request(
        &session,
        id,
        json!({"action":"cherryPick","ids":[first,second]}),
    );
    assert!(result.unwrap_err().contains("Conflit Git"));
    assert_eq!(git(root, &["show-ref"]), refs);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "main\n"
    );
    assert_eq!(fs::read_to_string(root.join("scratch")).unwrap(), "local\n");
    assert!(!root.join("added").exists());
    assert_no_rewrite_state(root);

    fs::write(root.join("session.txt"), "unstaged\n").unwrap();
    assert!(
        rewrite_request(&session, id, json!({"action":"cherryPick","ids":[first]}))
            .unwrap_err()
            .contains("modifications")
    );
    git(root, &["add", "session.txt"]);
    let staged = fs::read(root.join(".git/index")).unwrap();
    assert!(rewrite_request(&session, id, json!({"action":"cherryPick","ids":[first]})).is_err());
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), staged);
    git(
        root,
        &[
            "restore",
            "--source=HEAD",
            "--staged",
            "--worktree",
            "session.txt",
        ],
    );
    git(root, &["update-ref", "CHERRY_PICK_HEAD", &head]);
    assert!(
        rewrite_request(&session, id, json!({"action":"cherryPick","ids":[first]}))
            .unwrap_err()
            .contains("opération Git")
    );
    git(root, &["update-ref", "-d", "CHERRY_PICK_HEAD"]);
    assert_no_rewrite_state(root);
}

#[test]
fn rewrite_protects_ignored_and_untracked_paths_and_invalidates_redo_on_new_rewrite() {
    use serde_json::json;

    let directory = fixture();
    let root = directory.path();
    fs::write(
        root.join(".git/info/exclude"),
        "ignored\ncontainer/*.secret\n",
    )
    .unwrap();
    let base = add_commit(root, "container/tracked", "tracked\n", "Track directory");
    git(root, &["switch", "-c", "topic"]);
    let ignored = add_commit(root, "ignored", "target\n", "Add ignored file");
    let child = add_commit(root, "untracked/child", "target\n", "Add child");
    git(root, &["rm", "container/tracked"]);
    let replacement = add_commit(root, "container", "target\n", "Replace directory");
    git(root, &["switch", "main"]);
    fs::write(root.join("ignored"), "local ignored\n").unwrap();
    fs::write(root.join("untracked"), "local untracked\n").unwrap();
    fs::write(root.join("container/data.secret"), "local nested ignored\n").unwrap();

    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let index = fs::read(root.join(".git/index")).unwrap();
    for commit in [&ignored, &child, &replacement] {
        let error = rewrite_request(&session, id, json!({"action":"cherryPick","ids":[commit]}))
            .unwrap_err();
        assert!(error.contains("non suivis ou ignorés"), "{error}");
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
        assert_eq!(git(root, &["rev-parse", "HEAD"]), base);
    }
    for (path, expected) in [
        ("ignored", "local ignored\n"),
        ("untracked", "local untracked\n"),
        ("container/data.secret", "local nested ignored\n"),
    ] {
        assert_eq!(fs::read_to_string(root.join(path)).unwrap(), expected);
    }
    assert_no_rewrite_state(root);
    fs::remove_file(root.join("ignored")).unwrap();
    fs::remove_file(root.join("untracked")).unwrap();

    let opened =
        rewrite_request(&session, id, json!({"action":"cherryPick","ids":[ignored]})).unwrap();
    let id = opened["session"].as_u64().unwrap();
    let opened = rewrite_request(&session, id, json!({"action":"undoRewrite"})).unwrap();
    let id = opened["session"].as_u64().unwrap();
    assert_eq!(
        rewrite_request(&session, id, json!({"action":"rewriteStatus"})).unwrap(),
        json!({"undo":null,"redo":"Cherry-pick"})
    );
    let opened =
        rewrite_request(&session, id, json!({"action":"cherryPick","ids":[child]})).unwrap();
    let id = opened["session"].as_u64().unwrap();
    assert!(rewrite_request(&session, id, json!({"action":"redoRewrite"})).is_err());
    let external = add_commit(root, "external", "1\n", "External commit");
    assert!(rewrite_request(&session, id, json!({"action":"undoRewrite"})).is_err());
    let id = session.refresh(id).unwrap().session;
    assert!(rewrite_request(&session, id, json!({"action":"undoRewrite"})).is_err());
    assert_eq!(git(root, &["rev-parse", "HEAD"]), external);
    assert_no_rewrite_state(root);
}

#[test]
fn rebase_conflicts_and_merge_ranges_leave_the_worktree_and_refs_untouched() {
    use serde_json::json;

    let directory = fixture();
    let root = directory.path();
    let base = git(root, &["rev-parse", "HEAD"]);
    git(root, &["switch", "-c", "topic"]);
    let onto = add_commit(root, "session.txt", "topic\n", "Topic change");
    git(root, &["switch", "main"]);
    let head = add_commit(root, "session.txt", "main\n", "Main change");

    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let index = fs::read(root.join(".git/index")).unwrap();
    let refs = git(root, &["show-ref"]);
    let error = rewrite_request(
        &session,
        id,
        json!({
            "action":"interactiveRebase","base":base,"onto":onto,"steps":[{"id":head,"kind":"pick"}]
        }),
    )
    .unwrap_err();
    assert!(
        error.contains("Conflit Git")
            && error.contains("session.txt")
            && !error.contains("--continue")
    );
    assert_eq!(git(root, &["show-ref"]), refs);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "main\n"
    );
    assert_no_rewrite_state(root);

    git(
        root,
        &["merge", "-s", "ours", "--no-ff", "topic", "-m", "Merge"],
    );
    let merge = git(root, &["rev-parse", "HEAD"]);
    let id = session.refresh(id).unwrap().session;
    assert!(
        rewrite_request(&session, id, json!({"action":"rebasePlan","base":base}))
            .unwrap_err()
            .contains("linéaire")
    );
    assert!(
        rewrite_request(&session, id, json!({"action":"cherryPick","ids":[merge]}))
            .unwrap_err()
            .contains("fusion")
    );
    assert_eq!(git(root, &["rev-parse", "HEAD"]), merge);
    assert_no_rewrite_state(root);
}

#[test]
fn rewrite_protects_case_aliases_and_honors_an_external_branch_lock() {
    use serde_json::json;

    let directory = fixture();
    let root = directory.path();
    git(root, &["switch", "-c", "topic"]);
    let source = add_commit(root, "local.txt", "topic\n", "Topic file");
    git(root, &["switch", "main"]);
    let before = git(root, &["rev-parse", "HEAD"]);
    fs::write(root.join("LOCAL.TXT"), "untracked\n").unwrap();
    let session = Session::default();
    let id = session.open(root).unwrap().session;

    if root.join("local.txt").exists() {
        let index = fs::read(root.join(".git/index")).unwrap();
        let error = rewrite_request(&session, id, json!({"action":"cherryPick","ids":[source]}))
            .unwrap_err();
        assert!(error.contains("non suivis ou ignorés"), "{error}");
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
        assert_eq!(
            fs::read_to_string(root.join("LOCAL.TXT")).unwrap(),
            "untracked\n"
        );
    }
    fs::remove_file(root.join("LOCAL.TXT")).unwrap();
    let lock = root.join(".git/refs/heads/main.lock");
    fs::write(&lock, "external lock").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    assert!(rewrite_request(&session, id, json!({"action":"cherryPick","ids":[source]})).is_err());
    assert_eq!(git(root, &["rev-parse", "HEAD"]), before);
    assert!(!root.join("local.txt").exists());
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(fs::read_to_string(&lock).unwrap(), "external lock");
    fs::remove_file(lock).unwrap();
    assert_no_rewrite_state(root);
}

fn network_request(
    session: &Session,
    id: u64,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    session.request(id, serde_json::from_value(request).unwrap())
}

#[test]
fn push_publishes_only_the_selected_branch_and_sets_upstream() {
    let source = fixture();
    let bare = tempfile::tempdir().unwrap();
    let root = source.path();
    let url = bare.path().to_str().unwrap();
    git(bare.path(), &["init", "--bare", "-b", "published"]);
    git(root, &["remote", "add", "origin", url]);
    git(root, &["branch", "secondary"]);
    git(root, &["tag", "-am", "release", "main"]);
    git(root, &["config", "push.followTags", "true"]);
    git(
        root,
        &["config", "remote.origin.push", "refs/heads/*:refs/heads/*"],
    );

    let session = Session::default();
    let opened = session.open(root).unwrap();
    let options = network_request(
        &session,
        opened.session,
        serde_json::json!({"action":"remoteOptions"}),
    )
    .unwrap();
    assert_eq!(options["remote"], "origin");
    assert_eq!(options["branch"], "main");
    assert_eq!(options["remotes"][0]["pushUrl"], url);
    assert_eq!(options["hasUpstream"], false);
    let pushed = network_request(&session, opened.session, serde_json::json!({
        "action":"pushBranch", "remote":"origin", "branch":"published", "url":url, "setUpstream":true
    })).unwrap();
    assert_eq!(
        git(bare.path(), &["for-each-ref", "--format=%(refname)"]),
        "refs/heads/published"
    );
    assert_eq!(
        git(root, &["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        "refs/remotes/origin/published"
    );
    assert_eq!(
        git(root, &["rev-parse", "HEAD"]),
        git(bare.path(), &["rev-parse", "HEAD"])
    );
    assert_ne!(pushed["opened"]["session"], opened.session);
}

#[test]
fn push_revalidates_location_and_branch_and_refuses_a_pre_push_hook_rejection() {
    use std::os::unix::fs::PermissionsExt;
    let source = fixture();
    let bare = tempfile::tempdir().unwrap();
    let wrong = tempfile::tempdir().unwrap();
    let root = source.path();
    let url = bare.path().to_str().unwrap();
    let different = wrong.path().to_str().unwrap();
    git(bare.path(), &["init", "--bare", "-b", "main"]);
    git(wrong.path(), &["init", "--bare", "-b", "main"]);
    git(root, &["remote", "add", "origin", "test-origin:"]);
    git(
        root,
        &[
            "config",
            &format!("url.{url}.pushInsteadOf"),
            "test-origin:",
        ],
    );
    git(
        root,
        &["config", &format!("url.{different}.pushInsteadOf"), url],
    );
    let session = Session::default();
    let opened = session.open(root).unwrap();
    let request = serde_json::json!({"action":"pushBranch", "remote":"origin", "branch":"main", "url":url, "setUpstream":false});

    let hook = root.join(".git/hooks/pre-push");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\nprintf '%s' \"$2\" > hook-destination\necho 'never-return-hook-output' >&2\nexit 1\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
    let error = network_request(&session, opened.session, request.clone()).unwrap_err();
    assert!(!error.contains("never-return-hook-output"), "{error}");
    assert_eq!(
        fs::read_to_string(root.join("hook-destination")).unwrap(),
        url
    );
    assert!(git(bare.path(), &["for-each-ref"]).is_empty());

    fs::remove_file(hook).unwrap();
    git(root, &["config", "remote.origin.mirror", "true"]);
    assert!(network_request(&session, opened.session, request.clone()).is_err());
    git(root, &["config", "--unset", "remote.origin.mirror"]);
    git(root, &["config", "remote.origin.pushurl", different]);
    assert!(network_request(&session, opened.session, request.clone()).is_err());
    git(root, &["config", "--add", "remote.origin.pushurl", url]);
    assert!(network_request(&session, opened.session, request.clone()).is_err());
    git(root, &["config", "--unset-all", "remote.origin.pushurl"]);

    git(root, &["switch", "-c", "stale"]);
    assert!(network_request(&session, opened.session, request.clone()).is_err());
    git(root, &["switch", "main"]);
    network_request(&session, opened.session, request).unwrap();
    assert!(git(wrong.path(), &["for-each-ref"]).is_empty());
    assert_eq!(
        git(bare.path(), &["for-each-ref", "--format=%(refname)"]),
        "refs/heads/main"
    );
}

#[test]
fn push_leaves_fetch_tracking_alone_for_a_distinct_push_url() {
    let source = fixture();
    let fetching = tempfile::tempdir().unwrap();
    let pushing = tempfile::tempdir().unwrap();
    let root = source.path();
    let fetch_url = fetching.path().to_str().unwrap();
    let push_url = pushing.path().to_str().unwrap();
    git(fetching.path(), &["init", "--bare", "-b", "main"]);
    git(pushing.path(), &["init", "--bare", "-b", "main"]);
    git(root, &["remote", "add", "origin", fetch_url]);
    git(root, &["remote", "set-url", "--push", "origin", push_url]);
    git(
        root,
        &[
            "remote",
            "add",
            "unsafe",
            "https://private-token@example.invalid/repo",
        ],
    );
    let session = Session::default();
    let opened = session.open(root).unwrap();
    let options = network_request(
        &session,
        opened.session,
        serde_json::json!({"action":"remoteOptions"}),
    )
    .unwrap();
    assert_eq!(options["remotes"][1]["fetchUrl"], serde_json::Value::Null);
    assert_eq!(options["remotes"][1]["pushUrl"], serde_json::Value::Null);
    assert!(!options.to_string().contains("private-token"));
    let pushed = network_request(&session, opened.session, serde_json::json!({
        "action":"pushBranch", "remote":"origin", "branch":"main", "url":push_url, "setUpstream":true
    })).unwrap();
    assert!(
        pushed["message"]
            .as_str()
            .unwrap()
            .contains("L’adresse de fetch diffère")
    );
    assert!(git(fetching.path(), &["for-each-ref"]).is_empty());
    assert_eq!(
        git(pushing.path(), &["for-each-ref", "--format=%(refname)"]),
        "refs/heads/main"
    );
    assert!(git(root, &["for-each-ref", "refs/remotes/"]).is_empty());
}

#[test]
fn pull_advances_safely_and_push_does_not_replace_divergent_remote_commits() {
    let source = fixture();
    let parent = tempfile::tempdir().unwrap();
    let root = source.path();
    let bare = parent.path().join("remote.git");
    git(
        parent.path(),
        &[
            "clone",
            "--bare",
            root.to_str().unwrap(),
            bare.to_str().unwrap(),
        ],
    );
    let url = bare.to_str().unwrap();
    git(root, &["remote", "add", "origin", url]);
    let session = Session::default();
    let opened = session
        .clone_repository(url, parent.path(), "other")
        .unwrap();
    let other = parent.path().join("other");
    let before = git(&other, &["rev-parse", "HEAD"]);
    let pull =
        serde_json::json!({"action":"pullBranch", "remote":"origin", "branch":"main", "url":url});

    let ignore = other.join(".git/info/exclude");
    fs::create_dir_all(ignore.parent().unwrap()).unwrap();
    fs::write(ignore, "collision\n").unwrap();
    fs::write(other.join("collision"), "keep local ignored data").unwrap();
    fs::write(root.join("collision"), "remote file").unwrap();
    git(root, &["add", "collision"]);
    git(root, &["commit", "-m", "New remote file"]);
    git(root, &["push", "origin", "main"]);
    let remote_tip = git(&bare, &["rev-parse", "HEAD"]);

    assert!(network_request(&session, opened.session, pull.clone()).is_err());
    assert_eq!(
        fs::read_to_string(other.join("collision")).unwrap(),
        "keep local ignored data"
    );
    assert_eq!(git(&other, &["rev-parse", "HEAD"]), before);
    fs::remove_file(other.join("collision")).unwrap();

    fs::write(other.join("session.txt"), "keep working changes").unwrap();
    assert!(network_request(&session, opened.session, pull.clone()).is_err());
    assert_eq!(
        fs::read_to_string(other.join("session.txt")).unwrap(),
        "keep working changes"
    );
    git(&other, &["restore", "session.txt"]);

    git(
        &other,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "-m",
            "Local commit",
        ],
    );
    let divergent = session.refresh(opened.session).unwrap();
    assert!(
        network_request(&session, divergent.session, pull.clone())
            .unwrap_err()
            .contains("divergé")
    );
    let push = serde_json::json!({"action":"pushBranch", "remote":"origin", "branch":"main",
        "url":url, "setUpstream":false});
    assert!(
        network_request(&session, divergent.session, push)
            .unwrap_err()
            .contains("commits absents")
    );
    assert_eq!(git(&bare, &["rev-parse", "HEAD"]), remote_tip);
    git(&other, &["reset", "--hard", &before]);
    let safe = session.refresh(divergent.session).unwrap();
    let pulled = network_request(&session, safe.session, pull).unwrap();
    assert_eq!(pulled["opened"]["repo"]["head"], remote_tip);
    assert_eq!(
        git(&other, &["rev-parse", "refs/remotes/origin/main"]),
        remote_tip
    );
    assert!(git(&other, &["for-each-ref", "refs/vedr/"]).is_empty());
    assert_eq!(
        fs::read_to_string(other.join("collision")).unwrap(),
        "remote file"
    );
}

#[test]
fn clone_rejects_secret_and_external_transports_and_preserves_destinations() {
    let parent = tempfile::tempdir().unwrap();
    let bare = parent.path().join("empty=remote.git");
    git(
        parent.path(),
        &["init", "--bare", "-b", "main", bare.to_str().unwrap()],
    );
    let session = Session::default();
    let target = parent.path().join("exists");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("data"), "original data").unwrap();
    for source in [
        "https://private-token@example.invalid/repo",
        "https:///private-token@example.invalid/repo",
        "http://example.invalid/repo",
        "ext::false",
        "https://example.invalid/repo?secret=private-token",
    ] {
        let error = session
            .clone_repository(source, parent.path(), "new")
            .err()
            .unwrap();
        assert!(!error.contains("private-token"));
        assert!(!parent.path().join("new").exists());
    }
    assert!(
        session
            .clone_repository("empty=remote.git", parent.path(), "exists")
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(target.join("data")).unwrap(),
        "original data"
    );
    assert!(
        session
            .clone_repository("empty=remote.git", parent.path(), "../escapes")
            .is_err()
    );
    assert!(
        session
            .clone_repository("missing.git", parent.path(), "new")
            .is_err()
    );
    assert!(!parent.path().join("new").exists());
    let opened = session
        .clone_repository("empty=remote.git", parent.path(), "new")
        .unwrap();
    assert_eq!(opened.repo.head, None);
    assert!(parent.path().join("new/.git").is_dir());
}

#[test]
fn remote_options_accept_ssh_addresses_without_exposing_embedded_passwords() {
    let source = fixture();
    let root = source.path();
    let sources = [
        ("explicit", "ssh://git@example.invalid:2222/owner/repo.git"),
        ("scp", "git@example.invalid:owner/repo.git"),
        (
            "unsafe",
            "ssh://git:private-password@example.invalid/owner/repo.git",
        ),
    ];
    for (name, url) in sources {
        git(root, &["remote", "add", name, url]);
    }
    let session = Session::default();
    let opened = session.open(root).unwrap();
    let options = network_request(
        &session,
        opened.session,
        serde_json::json!({"action":"remoteOptions"}),
    )
    .unwrap();
    let remotes = options["remotes"].as_array().unwrap();
    for (name, url) in &sources[..2] {
        let remote = remotes
            .iter()
            .find(|remote| remote["name"] == *name)
            .unwrap();
        assert_eq!(remote["fetchUrl"], *url);
        assert_eq!(remote["pushUrl"], *url);
    }
    let unsafe_remote = remotes
        .iter()
        .find(|remote| remote["name"] == "unsafe")
        .unwrap();
    assert!(unsafe_remote["fetchUrl"].is_null());
    assert!(unsafe_remote["pushUrl"].is_null());
    assert!(!options.to_string().contains("private-password"));
}

#[test]
fn pages_commits_in_date_order_without_hoisting_old_ancestors_above_newer_branches() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let git_at = |args: &[&str], iso_date: &str| -> String {
        let output = Command::new("/usr/bin/git")
            .current_dir(root)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_AUTHOR_DATE", iso_date)
            .env("GIT_COMMITTER_DATE", iso_date)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().into()
    };

    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Camille Test"]);
    git(root, &["config", "user.email", "camille@example.invalid"]);
    git(root, &["config", "commit.gpgsign", "false"]);

    fs::write(root.join("init.txt"), "root\n").unwrap();
    git(root, &["add", "init.txt"]);
    git_at(
        &["commit", "-m", "initial commit"],
        "2025-06-28T17:08:00+0200",
    );
    let initial = git(root, &["rev-parse", "HEAD"]);

    git(root, &["checkout", "--orphan", "dev"]);
    git(root, &["rm", "-rf", "."]);
    fs::write(root.join("dev.txt"), "base\n").unwrap();
    git(root, &["add", "dev.txt"]);
    git_at(&["commit", "-m", "dev base"], "2025-10-20T10:00:00+0200");
    let dev_base = git(root, &["rev-parse", "HEAD"]);

    git(root, &["checkout", "-b", "feat/multi-deploy-project"]);
    fs::write(root.join("feat.txt"), "deploy\n").unwrap();
    git(root, &["add", "feat.txt"]);
    git_at(
        &["commit", "-m", "feat(deploy): multi-project"],
        "2025-10-27T15:05:00+0100",
    );
    let feat = git(root, &["rev-parse", "HEAD"]);
    fs::write(root.join("docs.txt"), "docs\n").unwrap();
    git(root, &["add", "docs.txt"]);
    git_at(
        &["commit", "-m", "docs: image policy"],
        "2025-10-27T15:05:10+0100",
    );
    let docs = git(root, &["rev-parse", "HEAD"]);

    git(root, &["checkout", "dev"]);
    git_at(
        &[
            "merge",
            "--no-ff",
            "feat/multi-deploy-project",
            "-m",
            "Merge branch 'feat/multi-deploy-project' into 'dev'",
        ],
        "2025-10-27T15:38:00+0100",
    );
    let dev_merge = git(root, &["rev-parse", "HEAD"]);

    git(root, &["checkout", "-b", "chore/init-main", "main"]);
    git_at(
        &[
            "merge",
            "--allow-unrelated-histories",
            "--no-ff",
            &docs,
            "-m",
            "chore: merge dev into main",
        ],
        "2025-10-27T15:05:20+0100",
    );
    let init_main_merge = git(root, &["rev-parse", "HEAD"]);

    git(root, &["checkout", "main"]);
    git_at(
        &[
            "merge",
            "--no-ff",
            "chore/init-main",
            "-m",
            "Merge branch 'chore/init-main' into 'main'",
        ],
        "2025-10-27T15:38:10+0100",
    );
    let main_merge = git(root, &["rev-parse", "HEAD"]);

    // Also add a commit with an older timestamp than its parent to verify
    // topological order is still strictly preserved under clock skew.
    git(root, &["checkout", "-b", "skew", &dev_base]);
    fs::write(root.join("skew.txt"), "skew\n").unwrap();
    git(root, &["add", "skew.txt"]);
    git_at(
        &["commit", "-m", "backdated child"],
        "2025-10-19T00:00:00+0200",
    );
    let backdated_child = git(root, &["rev-parse", "HEAD"]);
    git(root, &["checkout", "main"]);

    let repo = Repository::open(root).unwrap();
    let commits = repo.page(0, 50).unwrap().commits;
    let index_of = |id: &str| {
        commits
            .iter()
            .position(|commit| commit.id == id)
            .expect("commit present in page")
    };

    // Every child must still precede all of its parents (topological invariant).
    for (row, commit) in commits.iter().enumerate() {
        for parent in &commit.parents {
            assert!(
                row < index_of(parent),
                "child {} (row {row}) must appear before parent {parent} (row {})",
                commit.subject,
                index_of(parent)
            );
        }
    }

    // Newer branches stay above the 4-month-old initial commit instead of being
    // pushed below it by --topo-order's depth-first stack.
    assert_eq!(commits[0].id, main_merge);
    assert_eq!(commits[1].id, dev_merge);
    assert_eq!(commits[2].id, init_main_merge);
    assert!(index_of(&dev_merge) < index_of(&initial));
    assert!(index_of(&docs) < index_of(&initial));
    assert!(index_of(&feat) < index_of(&initial));
    assert!(index_of(&dev_base) < index_of(&initial));
    assert!(index_of(&backdated_child) < index_of(&dev_base));
}

#[test]
fn rebased_commits_show_the_commit_date_that_orders_the_graph() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Camille Test"]);
    git(root, &["config", "user.email", "camille@example.invalid"]);
    git(root, &["config", "commit.gpgsign", "false"]);
    let commit_at = |subject: &str, authored: i64, committed: i64| {
        let output = Command::new("/usr/bin/git")
            .current_dir(root)
            .env("GIT_AUTHOR_DATE", format!("{authored} +0000"))
            .env("GIT_COMMITTER_DATE", format!("{committed} +0000"))
            .args(["commit", "--allow-empty", "-m", subject])
            .output()
            .unwrap();
        assert!(output.status.success());
        git(root, &["rev-parse", "HEAD"])
    };
    const DAY: i64 = 86_400;
    let base = 1_700_000_000;
    // A rebase keeps the author date and renews the commit date.
    commit_at("release", base + 16 * DAY, base + 16 * DAY);
    let rebased = commit_at("rebased fix", base + 9 * DAY, base + 22 * DAY);
    git(root, &["switch", "-c", "feature"]);
    commit_at("rebased feature", base + 11 * DAY, base + 24 * DAY);
    git(root, &["switch", "main"]);
    commit_at("next release", base + 23 * DAY, base + 23 * DAY);

    let repo = Repository::open(root).unwrap();
    let rows: Vec<_> = repo
        .page(0, 50)
        .unwrap()
        .commits
        .into_iter()
        .map(|commit| (commit.subject, (commit.timestamp - base) / DAY))
        .collect();
    let expected = [
        ("rebased feature", 24),
        ("next release", 23),
        ("rebased fix", 22),
        ("release", 16),
    ];
    assert_eq!(rows, expected.map(|(subject, day)| (subject.into(), day)));

    let details = repo.commit_details(&rebased).unwrap();
    assert_eq!(details.timestamp, base + 22 * DAY);
    assert_eq!(details.author_timestamp, base + 9 * DAY);
}

#[test]
fn menu_tags_detached_checkout_and_patch_use_the_requested_commit() {
    let source = fixture();
    let root = source.path();
    let initial = git(root, &["rev-parse", "HEAD"]);
    fs::write(root.join("session.txt"), "ttl=42\n").unwrap();
    git(root, &["commit", "-am", "second"]);
    let head = git(root, &["rev-parse", "HEAD"]);
    let session = Session::default();
    let mut id = session.open(root).unwrap().session;
    for (name, message, kind) in [
        ("simple", None, "commit"),
        ("annotated", Some("Notes"), "tag"),
    ] {
        let request =
            serde_json::json!({"action":"createTag","name":name,"message":message,"id":initial});
        let result = network_request(&session, id, request.clone()).unwrap();
        id = result["opened"]["session"].as_u64().unwrap();
        assert_eq!(git(root, &["cat-file", "-t", name]), kind);
        assert_eq!(
            git(root, &["rev-parse", &format!("{name}^{{commit}}")]),
            initial
        );
        assert!(network_request(&session, id, request).is_err());
    }
    let patch = network_request(
        &session,
        id,
        serde_json::json!({"action":"commitPatch","id":head}),
    )
    .unwrap();
    assert!(
        network_request(
            &session,
            id,
            serde_json::json!({"action":"checkoutCommit","id":"HEAD~1"})
        )
        .is_err()
    );
    let detached = network_request(
        &session,
        id,
        serde_json::json!({"action":"checkoutCommit","id":initial}),
    )
    .unwrap();
    assert!(detached["opened"]["repo"]["branch"].is_null());
    assert_eq!(git(root, &["rev-parse", "HEAD"]), initial);
    assert_eq!(git(root, &["rev-parse", "main"]), head);
    git(root, &["switch", "-c", "try-patch"]);
    let id = session.open(root).unwrap().session;
    network_request(
        &session,
        id,
        serde_json::json!({"action":"applyPatch","patch":patch}),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("session.txt")).unwrap(),
        "ttl=42\n"
    );
    assert!(git(root, &["diff", "--cached"]).is_empty());
}

#[test]
fn remote_deletion_requires_the_confirmed_url_and_unchanged_tip() {
    let source = fixture();
    let root = source.path();
    let bare = tempfile::tempdir().unwrap();
    let url = bare.path().to_str().unwrap();
    git(bare.path(), &["init", "--bare", "-b", "main"]);
    git(root, &["remote", "add", "origin", url]);
    git(
        root,
        &[
            "push",
            "origin",
            "HEAD:refs/heads/topic",
            "HEAD:refs/heads/keep",
        ],
    );
    let tip = git(root, &["rev-parse", "HEAD"]);
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let upstream = network_request(
        &session,
        id,
        serde_json::json!({"action":"setUpstream","upstream":"origin/keep"}),
    )
    .unwrap();
    assert_eq!(
        git(root, &["rev-parse", "--abbrev-ref", "@{u}"]),
        "origin/keep"
    );
    let id = upstream["opened"]["session"].as_u64().unwrap();
    let delete = |url: &str| {
        network_request(
            &session,
            id,
            serde_json::json!({
                "action":"deleteRemoteBranch","remote":"origin","branch":"topic","expected":tip,"url":url
            }),
        )
    };
    assert!(delete("/wrong").is_err());
    git(root, &["commit", "--allow-empty", "-m", "remote update"]);
    git(root, &["push", url, "HEAD:refs/heads/topic"]);
    assert!(delete(url).is_err());
    assert_eq!(
        git(bare.path(), &["rev-parse", "topic"]),
        git(root, &["rev-parse", "HEAD"])
    );
    git(bare.path(), &["update-ref", "refs/heads/topic", &tip]);
    delete(url).unwrap();
    assert_eq!(
        git(bare.path(), &["for-each-ref", "--format=%(refname)"]),
        "refs/heads/keep"
    );
    assert!(git(root, &["branch", "-r", "--list", "origin/topic"]).is_empty());
}
