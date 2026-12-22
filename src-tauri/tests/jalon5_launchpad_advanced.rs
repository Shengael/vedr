mod support;

use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::process::Command;
use tempfile::TempDir;
use vedr::advanced_git::{
    bisect_reset, bisect_start, bisect_status, bisect_step, lfs_status, search_diff_content,
    submodules_list,
};
use vedr::forge::{CiState, ForgeMergeRequest};
use vedr::launchpad::{
    branch_name_from_issue, build_forge_url, classify_merge_requests, mr_pr_preview,
    prepare_mr_pr_comparison,
};
use vedr::profiles::ForgeKind;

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

fn sample_mr(
    id: &str,
    author: &str,
    reviewers: Vec<&str>,
    draft: bool,
    ci: CiState,
    approved: bool,
) -> ForgeMergeRequest {
    ForgeMergeRequest {
        id: id.into(),
        number: 1,
        reference: "!1".into(),
        title: id.into(),
        description: String::new(),
        state: "opened".into(),
        draft,
        author: author.into(),
        assignees: vec![],
        reviewers: reviewers.into_iter().map(str::to_owned).collect(),
        labels: vec![],
        source_branch: "feat/x".into(),
        target_branch: "main".into(),
        project_path: "affluences/app".into(),
        project_name: "app".into(),
        web_url: "https://gitlab.com/affluences/app/-/merge_requests/1".into(),
        created_at: String::new(),
        updated_at: String::new(),
        additions: Some(12),
        deletions: Some(3),
        ci_state: ci,
        ci_url: None,
        approved,
        approvals_count: if approved { 1 } else { 0 },
        mergeable: !draft,
        has_conflicts: false,
        provider: ForgeKind::GitLab,
        account_id: "gl-1".into(),
        base_url: "https://gitlab.com".into(),
    }
}

#[test]
fn classifies_merge_requests_into_all_six_launchpad_actionable_groups() {
    let me: HashSet<String> = ["shengael".into()].into_iter().collect();
    let mrs = vec![
        sample_mr(
            "ready",
            "shengael",
            vec!["bob"],
            false,
            CiState::Success,
            true,
        ),
        sample_mr(
            "failing",
            "shengael",
            vec!["bob"],
            false,
            CiState::Failed,
            false,
        ),
        sample_mr(
            "needs-review",
            "alice",
            vec!["shengael"],
            false,
            CiState::Success,
            false,
        ),
        sample_mr(
            "unassigned",
            "shengael",
            vec![],
            false,
            CiState::Success,
            false,
        ),
        sample_mr(
            "waiting",
            "shengael",
            vec!["bob"],
            false,
            CiState::Success,
            false,
        ),
        sample_mr("draft", "shengael", vec![], true, CiState::None, false),
    ];
    let groups = classify_merge_requests(mrs, &me);
    assert_eq!(groups.ready_to_merge.len(), 1);
    assert_eq!(groups.failing_ci.len(), 1);
    assert_eq!(groups.needs_my_review.len(), 1);
    assert_eq!(groups.unassigned_reviewers.len(), 1);
    assert_eq!(groups.waiting_for_review.len(), 1);
    assert_eq!(groups.draft.len(), 1);
}

#[test]
fn mr_preview_loads_template_runs_merge_tree_and_prepares_ab_comparison() {
    let temp = TempDir::new().unwrap();
    let repo = temp.path().join("app");
    fs::create_dir_all(repo.join(".gitlab/merge_request_templates")).unwrap();
    git(&repo, &["init", "-b", "main"]);
    git(&repo, &["config", "user.name", "Vedr"]);
    git(&repo, &["config", "user.email", "v@example.invalid"]);
    git(&repo, &["config", "commit.gpgsign", "false"]);
    git(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "git@gitlab.com:affluences/lineberty/app.git",
        ],
    );
    fs::write(
        repo.join(".gitlab/merge_request_templates/Default.md"),
        "## Summary\n- [ ] Tests added\n",
    )
    .unwrap();
    fs::write(repo.join("src.ts"), "export const v = 1;\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "Initial"]);
    let base = git(&repo, &["rev-parse", "HEAD"]);

    git(&repo, &["checkout", "-b", "feat/mr-demo"]);
    fs::write(repo.join("src.ts"), "export const v = 2;\n").unwrap();
    git(&repo, &["commit", "-am", "Update v to 2"]);
    let tip = git(&repo, &["rev-parse", "HEAD"]);

    let preview = mr_pr_preview(&repo, "feat/mr-demo", "main").unwrap();
    assert!(preview.merge_preview.clean);
    assert_eq!(preview.commits.len(), 1);
    assert_eq!(preview.unpushed_commits, 1);
    assert!(preview.template_body.contains("Tests added"));

    let cmp = prepare_mr_pr_comparison(
        &repo,
        ForgeKind::GitLab,
        561,
        "feat/mr-demo",
        "main",
        "!561",
        "Update v to 2",
        &[],
    )
    .unwrap();
    assert_eq!(cmp.from, base);
    assert_eq!(cmp.to, tip);

    assert_eq!(
        branch_name_from_issue(14, "Fix Token Expiry Bug!"),
        "feat/14-fix-token-expiry-bug"
    );
    assert_eq!(
        build_forge_url(&repo, "commit", &tip).unwrap(),
        format!("https://gitlab.com/affluences/lineberty/app/-/commit/{tip}")
    );
    assert_eq!(
        build_forge_url(&repo, "branch", "feature/#45").unwrap(),
        "https://gitlab.com/affluences/lineberty/app/-/tree/feature/%2345"
    );
    assert_eq!(
        build_forge_url(&repo, "mr", "!561").unwrap(),
        "https://gitlab.com/affluences/lineberty/app/-/merge_requests/561"
    );
}

#[test]
fn diff_content_search_bisect_submodules_and_lfs_work() {
    let temp = TempDir::new().unwrap();
    let repo = temp.path().join("bisect-demo");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    git(&repo, &["config", "user.name", "Vedr"]);
    git(&repo, &["config", "user.email", "v@example.invalid"]);
    git(&repo, &["config", "commit.gpgsign", "false"]);

    fs::write(
        repo.join(".gitattributes"),
        "*.psd filter=lfs diff=lfs merge=lfs -text\n",
    )
    .unwrap();
    fs::write(repo.join("app.ts"), "export const value = 'good';\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "c1 good"]);
    let c1 = git(&repo, &["rev-parse", "HEAD"]);

    fs::write(
        repo.join("app.ts"),
        "export const value = 'REGRESSION_TOKEN';\n",
    )
    .unwrap();
    git(&repo, &["commit", "-am", "c2 introduces regression"]);
    let c2 = git(&repo, &["rev-parse", "HEAD"]);

    fs::write(repo.join("other.ts"), "export const x = 42;\n").unwrap();
    git(&repo, &["add", "other.ts"]);
    git(&repo, &["commit", "-m", "c3 unrelated"]);
    let c3 = git(&repo, &["rev-parse", "HEAD"]);

    // 1. Diff content search (-S literal & -G regex)
    let hits_s = search_diff_content(&repo, "REGRESSION_TOKEN", false, 10).unwrap();
    assert_eq!(hits_s.len(), 1);
    assert_eq!(hits_s[0].id, c2);
    let hits_g = search_diff_content(&repo, "REGRESSION_[A-Z]+", true, 10).unwrap();
    assert_eq!(hits_g.len(), 1);

    // 2. Guided git bisect isolates c2 and resets cleanly
    let started = bisect_start(&repo, &c3, &c1).unwrap();
    assert!(started.active);
    let step = bisect_step(&repo, "bad").unwrap();
    assert!(step.message.contains(&c2) || step.message.contains("first bad commit"));
    let reset = bisect_reset(&repo).unwrap();
    assert!(!reset.active);
    assert!(!bisect_status(&repo).unwrap().active);

    // 3. Submodules & LFS detection
    assert!(submodules_list(&repo).unwrap().is_empty());
    let lfs = lfs_status(&repo);
    assert_eq!(lfs.patterns, vec!["*.psd"]);
}

#[test]
fn watched_projects_whitelist_and_in_app_mr_notifications() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;
    use vedr::launchpad::{LaunchpadManager, LaunchpadRequest, normalize_project_path};
    use vedr::profiles::{ForgeKind, ProfileManager, ProfileRequest};
    use vedr::workspace::WorkspaceManager;

    assert_eq!(
        normalize_project_path("https://gitlab.com/affluences/sensors-service.git"),
        "affluences/sensors-service"
    );

    if support::isolated_environment(
        "watched_projects_whitelist_and_in_app_mr_notifications",
        |_, _| {},
    )
    .is_none()
    {
        return;
    }

    let phase = Arc::new(AtomicUsize::new(0));
    let phase_srv = Arc::clone(&phase);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        for _ in 0..16 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let mut buf = [0u8; 8192];
            let n = stream.read(&mut buf).unwrap_or(0);
            let raw = String::from_utf8_lossy(&buf[..n]);
            let path = raw
                .lines()
                .next()
                .unwrap_or("")
                .split_whitespace()
                .nth(1)
                .unwrap_or("/");
            let p = phase_srv.load(Ordering::SeqCst);
            let body = if path.contains("/projects/affluences%2Fsensors-service/merge_requests") {
                if p == 0 {
                    r#"[{"iid":99,"title":"Team telemetry refactor","description":"","state":"opened","draft":false,"author":{"username":"teammate"},"assignees":[],"reviewers":[],"labels":[],"source_branch":"feat/tel","target_branch":"main","web_url":"https://gitlab.com/affluences/sensors-service/-/merge_requests/99","references":{"full":"affluences/sensors-service!99"},"updated_at":"2026-12-18T10:00:00Z","head_pipeline":{"status":"running"},"detailed_merge_status":"ci_still_running","has_conflicts":false}]"#
                } else {
                    r#"[{"iid":99,"title":"Team telemetry refactor","description":"","state":"opened","draft":false,"author":{"username":"teammate"},"assignees":[],"reviewers":[],"labels":[],"source_branch":"feat/tel","target_branch":"main","web_url":"https://gitlab.com/affluences/sensors-service/-/merge_requests/99","references":{"full":"affluences/sensors-service!99"},"updated_at":"2026-12-18T11:00:00Z","head_pipeline":{"status":"success"},"detailed_merge_status":"mergeable","has_conflicts":false},{"iid":100,"title":"Brand new watched MR","description":"","state":"opened","draft":false,"author":{"username":"colleague"},"assignees":[],"reviewers":[],"labels":[],"source_branch":"feat/new","target_branch":"main","web_url":"https://gitlab.com/affluences/sensors-service/-/merge_requests/100","references":{"full":"affluences/sensors-service!100"},"updated_at":"2026-12-18T11:05:00Z","head_pipeline":{"status":"pending"},"detailed_merge_status":"not_approved","has_conflicts":false}]"#
                }
            } else if path.contains("/merge_requests") {
                r#"[{"iid":1,"title":"My own MR","description":"","state":"opened","draft":false,"author":{"username":"luis"},"assignees":[],"reviewers":[{"username":"bob"}],"labels":[],"source_branch":"feat/me","target_branch":"main","web_url":"https://gitlab.com/affluences/app/-/merge_requests/1","references":{"full":"affluences/app!1"},"updated_at":"2026-12-18T09:00:00Z","head_pipeline":{"status":"success"},"detailed_merge_status":"mergeable","has_conflicts":false}]"#
            } else if path.contains("/issues") {
                "[]"
            } else {
                "{}"
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    let profiles = ProfileManager::load();
    profiles
        .handle(ProfileRequest::SaveForgeAccount {
            id: None,
            name: "Affluences GitLab".into(),
            provider: ForgeKind::GitLab,
            base_url: format!("http://{addr}"),
            username: Some("luis".into()),
            profile_id: Some("affluences".into()),
            token: Some("glpat-wl".into()),
        })
        .unwrap();
    let workspace = WorkspaceManager::load();
    let lp = LaunchpadManager::load();

    lp.handle(
        LaunchpadRequest::AddWatchedProject {
            project_path: "https://gitlab.com/affluences/sensors-service.git".into(),
        },
        &profiles,
        &workspace,
    )
    .unwrap();

    // First feed = cold-start baseline (0 unread notifications, watched MR separated from my MRs)
    let feed1 = lp
        .handle(
            LaunchpadRequest::GetFeed {
                profile_id: Some("affluences".into()),
                workspace_id: None,
                forge: None,
                label: None,
                query: None,
            },
            &profiles,
            &workspace,
        )
        .unwrap();
    assert_eq!(feed1["groups"]["readyToMerge"].as_array().unwrap().len(), 1);
    assert_eq!(feed1["watchedMrs"].as_array().unwrap().len(), 1);
    assert_eq!(feed1["watchedMrs"][0]["reference"], "!99");
    assert_eq!(feed1["unreadNotifications"], 0);

    // Second feed = !99 updated (CI -> success) and !100 newly opened -> 2 unread notifications!
    phase.store(1, Ordering::SeqCst);
    let feed2 = lp
        .handle(
            LaunchpadRequest::GetFeed {
                profile_id: Some("affluences".into()),
                workspace_id: None,
                forge: None,
                label: None,
                query: None,
            },
            &profiles,
            &workspace,
        )
        .unwrap();
    assert_eq!(feed2["watchedMrs"].as_array().unwrap().len(), 2);
    assert_eq!(feed2["unreadNotifications"], 2);
    let kinds: Vec<&str> = feed2["inAppNotifications"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|n| n["kind"].as_str())
        .collect();
    assert!(kinds.contains(&"new_mr"));
    assert!(kinds.contains(&"updated_mr"));

    lp.handle(
        LaunchpadRequest::MarkNotificationsRead,
        &profiles,
        &workspace,
    )
    .unwrap();
    drop(server);
}

#[test]
fn group_whitelist_and_incremental_fetch_watched_target() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;
    use vedr::launchpad::{LaunchpadManager, LaunchpadRequest, normalize_project_path};
    use vedr::profiles::{ForgeKind, ProfileManager, ProfileRequest};
    use vedr::workspace::WorkspaceManager;

    assert_eq!(
        normalize_project_path("group:affluences/affluences-services/"),
        "group:affluences/affluences-services"
    );

    if support::isolated_environment(
        "group_whitelist_and_incremental_fetch_watched_target",
        |_, _| {},
    )
    .is_none()
    {
        return;
    }

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        for _ in 0..8 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let mut buf = [0u8; 8192];
            let n = stream.read(&mut buf).unwrap_or(0);
            let raw = String::from_utf8_lossy(&buf[..n]);
            let path = raw
                .lines()
                .next()
                .unwrap_or("")
                .split_whitespace()
                .nth(1)
                .unwrap_or("/");
            let (status, body) = if path
                .contains("/groups/affluences%2Faffluences-services/merge_requests")
            {
                (
                    "200 OK",
                    r#"[{"iid":42,"title":"Group service MR","description":"","state":"opened","draft":false,"author":{"username":"teammate"},"assignees":[],"reviewers":[],"labels":[],"source_branch":"feat/svc","target_branch":"main","web_url":"https://gitlab.com/affluences/affluences-services/alerts-service/-/merge_requests/42","references":{"full":"affluences/affluences-services/alerts-service!42"},"updated_at":"2026-12-18T12:00:00Z","head_pipeline":{"status":"success"},"detailed_merge_status":"mergeable","has_conflicts":false}]"#,
                )
            } else if path.contains("/projects/affluences%2Faffluences-services/merge_requests") {
                ("404 Not Found", r#"{"message":"404 Project Not Found"}"#)
            } else {
                ("200 OK", "[]")
            };
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    let profiles = ProfileManager::load();
    profiles
        .handle(ProfileRequest::SaveForgeAccount {
            id: None,
            name: "Affluences GitLab".into(),
            provider: ForgeKind::GitLab,
            base_url: format!("http://{addr}"),
            username: Some("luis".into()),
            profile_id: Some("affluences".into()),
            token: Some("glpat-grp".into()),
        })
        .unwrap();
    let workspace = WorkspaceManager::load();
    let lp = LaunchpadManager::load();

    // Explicit group: prefix hits /groups/.../merge_requests directly in 1 call
    let res = lp
        .handle(
            LaunchpadRequest::FetchWatchedTarget {
                target: "group:affluences/affluences-services".into(),
                profile_id: Some("affluences".into()),
                forge: None,
            },
            &profiles,
            &workspace,
        )
        .unwrap();
    assert_eq!(res["target"], "group:affluences/affluences-services");
    let mrs = res["mrs"].as_array().unwrap();
    assert_eq!(mrs.len(), 1);
    assert_eq!(mrs[0]["reference"], "!42");
    assert_eq!(
        mrs[0]["projectPath"],
        "affluences/affluences-services/alerts-service"
    );

    // Unprefixed group path falls back from 404 project to /groups/.../merge_requests
    let fallback = lp
        .handle(
            LaunchpadRequest::FetchWatchedTarget {
                target: "affluences/affluences-services".into(),
                profile_id: Some("affluences".into()),
                forge: None,
            },
            &profiles,
            &workspace,
        )
        .unwrap();
    assert_eq!(fallback["mrs"].as_array().unwrap().len(), 1);
    assert_eq!(fallback["mrs"][0]["reference"], "!42");

    // External URL validation for Launchpad "Ouvrir" button
    assert!(
        vedr::launchpad::open_external_http_url(
            "https://gitlab.com/affluences/app/-/merge_requests/42"
        )
        .is_ok()
    );
    assert!(vedr::launchpad::open_external_http_url("file:///etc/passwd").is_err());
    assert!(vedr::launchpad::open_external_http_url("javascript:alert(1)").is_err());
    assert!(vedr::launchpad::open_external_http_url("").is_err());
    drop(server);
}
