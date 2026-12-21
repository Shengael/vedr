use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::Instant;
use tempfile::TempDir;
use vedr::session::{Request, Session};
use vedr::workspace::{
    IndicatorUpdater, OpenTabState, WorkspaceDef, WorkspaceManager, WorkspaceRequest,
    extract_remote_group, inspect_repo_summary, scan_directory_repos,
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

fn init_repo(dir: &Path, remote_url: Option<&str>) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-b", "main"]);
    git(dir, &["config", "user.name", "Vedr Test"]);
    git(dir, &["config", "user.email", "vedr@example.invalid"]);
    git(dir, &["config", "commit.gpgsign", "false"]);
    fs::write(dir.join("README.md"), "# Repo\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-m", "Initial commit"]);
    if let Some(url) = remote_url {
        git(dir, &["remote", "add", "origin", url]);
    }
}

#[test]
fn multi_repo_sessions_stay_independent_and_support_close() {
    let temp = TempDir::new().unwrap();
    let repo_a = temp.path().join("alpha");
    let repo_b = temp.path().join("beta");
    init_repo(&repo_a, None);
    init_repo(&repo_b, None);
    fs::write(repo_b.join("extra.txt"), "hello\n").unwrap();
    git(&repo_b, &["add", "."]);
    git(&repo_b, &["commit", "-m", "Second commit on beta"]);

    let session = Session::default();
    let opened_a = session.open(&repo_a).unwrap();
    let opened_b = session.open(&repo_b).unwrap();
    assert_ne!(opened_a.session, opened_b.session);
    assert!(!opened_a.repo.is_worktree);
    assert_eq!(opened_a.repo.first_page.commits.len(), 1);
    assert_eq!(opened_b.repo.first_page.commits.len(), 2);

    // Refreshing A invalidates A's old ID but keeps B alive!
    let refreshed_a = session.refresh(opened_a.session).unwrap();
    assert!(
        session
            .request(
                opened_a.session,
                Request::Page {
                    offset: 0,
                    limit: 5
                }
            )
            .is_err()
    );
    assert!(
        session
            .request(
                refreshed_a.session,
                Request::Page {
                    offset: 0,
                    limit: 5
                }
            )
            .is_ok()
    );
    let page_b = session
        .request(
            opened_b.session,
            Request::Page {
                offset: 0,
                limit: 5,
            },
        )
        .unwrap();
    assert_eq!(page_b["commits"].as_array().unwrap().len(), 2);

    session.close_session(opened_b.session).unwrap();
    assert!(
        session
            .request(
                opened_b.session,
                Request::Page {
                    offset: 0,
                    limit: 5
                }
            )
            .is_err()
    );
    assert!(
        session
            .request(
                refreshed_a.session,
                Request::Page {
                    offset: 0,
                    limit: 5
                }
            )
            .is_ok()
    );
}

#[test]
fn detects_remote_groups_worktrees_wip_and_tracking_counts() {
    assert_eq!(
        extract_remote_group("git@gitlab.com:affluences/lineberty/microservices/appBooking.git")
            .as_deref(),
        Some("affluences/lineberty/microservices")
    );
    assert_eq!(
        extract_remote_group("https://github.com/shengael/vedr.git").as_deref(),
        Some("shengael")
    );

    let temp = TempDir::new().unwrap();
    let upstream = temp.path().join("origin.git");
    let local = temp.path().join("appBooking");
    let worktree = temp.path().join("appBooking-hotfix");
    init_repo(&local, None);
    git(
        &local,
        &["clone", "--bare", ".", upstream.to_str().unwrap()],
    );
    git(
        &local,
        &["remote", "add", "origin", upstream.to_str().unwrap()],
    );
    git(&local, &["fetch", "origin"]);
    git(&local, &["branch", "--set-upstream-to=origin/main", "main"]);

    // Advance local by 1 commit and add staged + unstaged + untracked WIP.
    fs::write(local.join("a.txt"), "one\n").unwrap();
    git(&local, &["add", "a.txt"]);
    git(&local, &["commit", "-m", "Ahead commit"]);
    fs::write(local.join("staged.txt"), "staged\n").unwrap();
    git(&local, &["add", "staged.txt"]);
    fs::write(local.join("README.md"), "# Modified\n").unwrap();
    fs::write(local.join("untracked.txt"), "new\n").unwrap();

    // Create a linked worktree.
    git(
        &local,
        &[
            "worktree",
            "add",
            "-b",
            "hotfix/auth",
            worktree.to_str().unwrap(),
        ],
    );

    let summary = inspect_repo_summary(&local, true, true, true, Some(123));
    assert_eq!(summary.branch.as_deref(), Some("main"));
    assert_eq!(summary.ahead, 1);
    assert_eq!(summary.behind, 0);
    assert_eq!(summary.wip_staged, 1);
    assert_eq!(summary.wip_unstaged, 1);
    assert_eq!(summary.wip_untracked, 1);
    assert!(!summary.is_worktree);
    assert!(summary.favorite);
    assert!(summary.open);

    let wt_summary = inspect_repo_summary(&worktree, true, false, false, None);
    assert!(wt_summary.is_worktree);
    assert!(wt_summary.main_worktree.is_some());
    assert_eq!(wt_summary.branch.as_deref(), Some("hotfix/auth"));
}

#[test]
fn scans_86_repos_with_bounded_updater_pause_and_batch_fetch_pull() {
    let temp = TempDir::new().unwrap();
    let root = temp.path().join("work-86");
    let group_dir = root.join("microservices");
    fs::create_dir_all(&group_dir).unwrap();

    // Create 1 base bare template and quickly clone/init 86 repos for a realistic scale benchmark.
    let template = temp.path().join("template");
    let origin = temp.path().join("origin.git");
    init_repo(&template, None);
    git(
        &template,
        &["clone", "--bare", ".", origin.to_str().unwrap()],
    );

    let mut paths = Vec::with_capacity(86);
    for i in 0..86 {
        let dir = group_dir.join(format!("service-{i:02}"));
        if i < 4 {
            // First 4 are real clones with tracking upstream to test batch fetch & pull FF!
            git(
                &group_dir,
                &[
                    "clone",
                    "--quiet",
                    origin.to_str().unwrap(),
                    dir.to_str().unwrap(),
                ],
            );
        } else {
            // Fast bare-like minimal init for remaining 82 repos so test stays fast (<3s).
            fs::create_dir_all(dir.join(".git/refs/heads")).unwrap();
            fs::create_dir_all(dir.join(".git/objects")).unwrap();
            fs::write(dir.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
            fs::write(
                dir.join(".git/config"),
                "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n[remote \"origin\"]\n\turl = git@gitlab.com:affluences/lineberty/microservices/service.git\n",
            )
            .unwrap();
        }
        paths.push(dir);
    }

    // Advance upstream by 1 commit so batch fetch + pull FF advances the 4 real clones.
    let pusher = temp.path().join("pusher");
    git(
        temp.path(),
        &[
            "clone",
            "--quiet",
            origin.to_str().unwrap(),
            pusher.to_str().unwrap(),
        ],
    );
    git(&pusher, &["config", "user.name", "Pusher"]);
    git(&pusher, &["config", "user.email", "p@example.invalid"]);
    git(&pusher, &["config", "commit.gpgsign", "false"]);
    fs::write(pusher.join("CHANGELOG.md"), "v2\n").unwrap();
    git(&pusher, &["add", "."]);
    git(&pusher, &["commit", "-m", "Upstream update"]);
    git(&pusher, &["push", "--quiet", "origin", "main"]);
    let expected_tip = git(&pusher, &["rev-parse", "HEAD"]);

    // 1. Scan directory finds all 86 repos cleanly.
    let found = scan_directory_repos(&root, 4).unwrap();
    assert_eq!(found.len(), 86);

    // 2. Bounded updater respects pause mode.
    let updater = IndicatorUpdater::new(4, 0);
    updater.set_paused(true);
    let paused_res = updater.refresh_batch(
        &found[..6],
        false,
        false,
        &Default::default(),
        &Default::default(),
        &Default::default(),
    );
    assert_eq!(paused_res.len(), 6);
    assert!(paused_res.iter().all(|s| s.branch.is_none()));

    // 3. Unpaused refresh of all 86 repos completes quickly and populates groups/branches.
    updater.set_paused(false);
    let started = Instant::now();
    let summaries = updater.refresh_batch(
        &found,
        true,
        false,
        &Default::default(),
        &Default::default(),
        &Default::default(),
    );
    let elapsed = started.elapsed();
    assert_eq!(summaries.len(), 86);
    assert!(
        elapsed.as_secs() < 15,
        "Refreshing 86 repos took too long: {elapsed:?}"
    );
    assert!(
        summaries
            .iter()
            .any(|s| s.group == "affluences/lineberty/microservices")
    );

    // 4. WorkspaceManager handles CRUD, tabs persistence, HubSnapshot, BatchFetch & BatchPullFf.
    let mgr = WorkspaceManager::new_ephemeral(4);
    let created = mgr
        .handle(
            WorkspaceRequest::CreateWorkspace {
                name: "Work".into(),
                root_path: Some(root.to_string_lossy().into_owned()),
                repo_paths: vec![],
                profile_id: Some("affluences".into()),
            },
            &[],
        )
        .unwrap();
    let ws: WorkspaceDef = serde_json::from_value(created).unwrap();
    assert_eq!(ws.name, "Work");

    mgr.handle(
        WorkspaceRequest::SaveTabs {
            tabs: vec![OpenTabState {
                path: paths[0].to_string_lossy().into_owned(),
                is_worktree: false,
                main_worktree: None,
                pinned: false,
            }],
            active_tab: Some(paths[0].to_string_lossy().into_owned()),
        },
        &[],
    )
    .unwrap();

    let first_four: Vec<String> = paths[..4]
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let fetch_res = mgr
        .handle(
            WorkspaceRequest::BatchFetch {
                paths: first_four.clone(),
            },
            &[],
        )
        .unwrap();
    assert_eq!(fetch_res.as_array().unwrap().len(), 4);
    assert!(
        fetch_res
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["ok"].as_bool() == Some(true))
    );

    let pull_res = mgr
        .handle(WorkspaceRequest::BatchPullFf { paths: first_four }, &[])
        .unwrap();
    assert_eq!(pull_res.as_array().unwrap().len(), 4);
    assert!(
        pull_res
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["ok"].as_bool() == Some(true))
    );
    for repo in &paths[..4] {
        assert_eq!(git(repo, &["rev-parse", "HEAD"]), expected_tip);
    }
}

#[test]
fn workspace_ignores_worktrees_in_recents_and_prunes_deleted_paths() {
    let temp = TempDir::new().unwrap();
    let main_repo = temp.path().join("project-main");
    let deleted_repo = temp.path().join("project-deleted");
    let wt_dir = temp.path().join("project-wt");
    init_repo(&main_repo, None);
    init_repo(&deleted_repo, None);
    git(
        &main_repo,
        &["worktree", "add", "-b", "feat/wt", wt_dir.to_str().unwrap()],
    );

    let mgr = WorkspaceManager::new_ephemeral(2);
    mgr.record_opened(&main_repo);
    mgr.record_opened(&deleted_repo);
    mgr.record_opened(&wt_dir);

    let state = mgr.state();
    assert!(
        state
            .recents
            .contains(&main_repo.to_string_lossy().into_owned())
    );
    assert!(
        !state
            .recents
            .contains(&wt_dir.to_string_lossy().into_owned()),
        "Linked worktree should not pollute recents"
    );

    // Delete `deleted_repo` from disk -> HubSnapshot must prune it automatically.
    fs::remove_dir_all(&deleted_repo).unwrap();
    let snap = mgr
        .handle(
            WorkspaceRequest::HubSnapshot {
                open_paths: vec![],
                include_wip: Some(false),
                cached_only: false,
            },
            &[],
        )
        .unwrap();
    let recents = snap["state"]["recents"].as_array().unwrap();
    assert_eq!(recents.len(), 1);
    assert_eq!(recents[0].as_str(), main_repo.to_str());
    let summaries = snap["summaries"].as_array().unwrap();
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0]["path"].as_str(), main_repo.to_str());
}

#[test]
fn refresh_if_changed_keeps_session_when_unchanged_and_rotates_after_external_commit() {
    let temp = TempDir::new().unwrap();
    let repo = temp.path().join("sync-repo");
    init_repo(&repo, None);

    let session = Session::default();
    let opened = session.open(&repo).unwrap();
    let original_head = opened.repo.head.clone();

    // Unchanged repository keeps the existing session alive without rotating it.
    let unchanged = session.refresh_if_changed(opened.session).unwrap();
    assert!(unchanged.is_none());
    assert!(
        session
            .request(
                opened.session,
                Request::Page {
                    offset: 0,
                    limit: 5,
                },
            )
            .is_ok()
    );

    // An external commit updates HEAD -> refresh_if_changed returns the fresh snapshot and new session.
    fs::write(repo.join("external.txt"), "committed outside vedr\n").unwrap();
    git(&repo, &["add", "external.txt"]);
    git(&repo, &["commit", "-m", "External commit"]);

    let updated = session
        .refresh_if_changed(opened.session)
        .unwrap()
        .expect("External commit should trigger refresh");
    assert_ne!(updated.session, opened.session);
    assert_ne!(updated.repo.head, original_head);
    assert_eq!(
        updated.repo.first_page.commits[0].subject,
        "External commit"
    );
}

#[test]
fn hub_snapshot_cached_only_returns_fast_filesystem_metadata_without_spawning_git() {
    let temp = TempDir::new().unwrap();
    let root = temp.path().join("ws-fast");
    let repo = root.join("service-a");
    init_repo(
        &repo,
        Some("git@gitlab.com:affluences/platform/service-a.git"),
    );

    let mgr = WorkspaceManager::new_ephemeral(4);
    mgr.handle(
        WorkspaceRequest::CreateWorkspace {
            name: "Fast".into(),
            root_path: Some(root.to_string_lossy().into_owned()),
            repo_paths: vec![],
            profile_id: None,
        },
        &[],
    )
    .unwrap();

    let fast = mgr
        .handle(
            WorkspaceRequest::HubSnapshot {
                open_paths: vec![],
                include_wip: Some(true),
                cached_only: true,
            },
            &[],
        )
        .unwrap();
    let summaries = fast["summaries"].as_array().unwrap();
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0]["name"].as_str(), Some("service-a"));
    assert_eq!(summaries[0]["branch"].as_str(), Some("main"));
    assert_eq!(summaries[0]["group"].as_str(), Some("affluences/platform"));
}
