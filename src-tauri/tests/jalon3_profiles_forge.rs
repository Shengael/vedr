mod support;

use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use tempfile::TempDir;
use vedr::forge::{
    CreateMrParams, ForgeProvider, GitHubProvider, GitLabProvider, MergeMethod, auth_env_for_url,
    match_remote_to_forge,
};
use vedr::identity::{
    apply_identity_to_repo, apply_ssh_config, check_repo_identity, discover_git_identities,
    preview_include_if, preview_ssh_config, write_include_if,
};
use vedr::keychain::KeychainStore;
use vedr::network_clone_options;
use vedr::profiles::{ForgeAccount, ForgeKind};
use vedr::session::Session;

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

fn spawn_mock_http(
    handler: impl Fn(&str, &str, &str) -> (u16, String) + Send + 'static,
    max_requests: usize,
) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let handle = thread::spawn(move || {
        for _ in 0..max_requests {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let mut buf = [0u8; 8192];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).into_owned();
            let first = req.lines().next().unwrap_or("");
            let mut parts = first.split_whitespace();
            let method = parts.next().unwrap_or("GET");
            let path = parts.next().unwrap_or("/");
            let (status, body) = handler(method, path, &req);
            let resp = format!(
                "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });
    (base_url, handle)
}

#[test]
fn keychain_identities_include_if_and_ssh_config_work_safely() {
    let Some(root) = support::isolated_environment(
        "keychain_identities_include_if_and_ssh_config_work_safely",
        |command, root| {
            command
                .env("VEDR_GIT_CONFIG_GLOBAL", root.join(".gitconfig"))
                .env("VEDR_SSH_CONFIG", root.join(".ssh/config"));
        },
    ) else {
        return;
    };
    let global_cfg = root.join(".gitconfig");
    let work_dir = root.join("work");
    let repo = work_dir.join("appBooking");
    fs::create_dir_all(&repo).unwrap();

    // 1. Keychain set / get / delete
    KeychainStore::set_secret("forge:gl-1", "glpat-secret-token").unwrap();
    assert_eq!(
        KeychainStore::get_secret("forge:gl-1").unwrap().as_deref(),
        Some("glpat-secret-token")
    );
    let accounts = vec![ForgeAccount {
        id: "gl-1".into(),
        name: "Affluences".into(),
        provider: ForgeKind::GitLab,
        base_url: "https://gitlab.com".into(),
        username: Some("alex".into()),
        profile_id: Some("affluences".into()),
        has_token: true,
        auth_mode: vedr::profiles::AuthMode::Pat,
        oauth_client_id: None,
        token_expires_at: None,
    }];
    let auth_env = auth_env_for_url("https://gitlab.com/affluences/appBooking.git", &accounts);
    assert_eq!(auth_env.len(), 3);
    assert_eq!(auth_env[0], ("GIT_CONFIG_COUNT".into(), "1".into()));
    assert_eq!(
        auth_env[1],
        (
            "GIT_CONFIG_KEY_0".into(),
            "http.https://gitlab.com/.extraheader".into()
        )
    );
    assert!(auth_env[2].1.starts_with("AUTHORIZATION: Basic "));

    let matched = match_remote_to_forge(
        "git@gitlab.com:affluences/lineberty/appBooking.git",
        &accounts,
    )
    .unwrap();
    assert_eq!(matched.1, "affluences/lineberty/appBooking");

    KeychainStore::delete_secret("forge:gl-1").unwrap();
    assert!(KeychainStore::get_secret("forge:gl-1").unwrap().is_none());

    // 2. Git identity check, includeIf write & discovery
    fs::write(
        &global_cfg,
        "[user]\n\tname = Perso User\n\temail = perso@example.com\n",
    )
    .unwrap();
    git(&repo, &["init", "-b", "main"]);
    let mismatch = check_repo_identity(
        &repo,
        Some("affluences"),
        Some("Affluences"),
        Some("Pro User"),
        Some("pro@affluences.com"),
    );
    assert!(!mismatch.matches);

    let preview = preview_include_if(
        "affluences",
        work_dir.to_str().unwrap(),
        "Pro User",
        "pro@affluences.com",
        None,
    )
    .unwrap();
    assert!(!preview.already_present);
    write_include_if(
        "affluences",
        work_dir.to_str().unwrap(),
        "Pro User",
        "pro@affluences.com",
        None,
    )
    .unwrap();

    let discovered = discover_git_identities().unwrap();
    assert_eq!(discovered.len(), 2);
    assert!(
        discovered
            .iter()
            .any(|d| d.email.as_deref() == Some("pro@affluences.com"))
    );

    apply_identity_to_repo(&repo, "Pro User", "pro@affluences.com", None).unwrap();
    let ok = check_repo_identity(
        &repo,
        Some("affluences"),
        Some("Affluences"),
        Some("Pro User"),
        Some("pro@affluences.com"),
    );
    assert!(ok.matches);

    // 3. SSH assistant preview & idempotent apply
    let ssh_prev = preview_ssh_config("gitlab-affluences", "gitlab.com", "~/.ssh/id_pro").unwrap();
    assert!(!ssh_prev.already_present);
    assert!(ssh_prev.added_snippet.contains("Host gitlab-affluences"));
    apply_ssh_config("gitlab-affluences", "gitlab.com", "~/.ssh/id_pro").unwrap();
    let ssh_second =
        preview_ssh_config("gitlab-affluences", "gitlab.com", "~/.ssh/id_pro").unwrap();
    assert!(ssh_second.already_present);
}

#[test]
fn gitlab_and_github_providers_talk_to_mock_http_apis() {
    let seen_headers = Arc::new(Mutex::new(Vec::<String>::new()));
    let headers_gl = Arc::clone(&seen_headers);
    let (gl_url, gl_handle) = spawn_mock_http(
        move |method, path, raw| {
            headers_gl.lock().unwrap().push(raw.to_owned());
            if path == "/api/v4/user" {
                return (
                    200,
                    r#"{"username":"shengael","name":"Alex","email":"alex@affluences.com"}"#.into(),
                );
            }
            if path.starts_with("/api/v4/projects?membership=true") {
                return (
                    200,
                    r#"[{"id":42,"name":"appBooking","path_with_namespace":"affluences/appBooking","http_url_to_repo":"https://gitlab.com/affluences/appBooking.git","ssh_url_to_repo":"git@gitlab.com:affluences/appBooking.git","web_url":"https://gitlab.com/affluences/appBooking","visibility":"private"}]"#.into(),
                );
            }
            if method == "GET" && path.contains("/merge_requests") {
                assert!(
                    path.contains("scope=created_by_me")
                        || path.contains("scope=assigned_to_me")
                        || path.contains("reviewer_username="),
                    "GitLab global MR list must never query unfiltered scope=all: {path}"
                );
                return (
                    200,
                    r#"[{"iid":561,"title":"Fix queue lock","description":"Body","state":"opened","draft":false,"author":{"username":"shengael"},"assignees":[],"reviewers":[{"username":"bob"}],"labels":["backend"],"source_branch":"fix/lock","target_branch":"main","web_url":"https://gitlab.com/affluences/appBooking/-/merge_requests/561","references":{"full":"affluences/appBooking!561"},"head_pipeline":{"status":"success"},"detailed_merge_status":"mergeable","has_conflicts":false}]"#.into(),
                );
            }
            if method == "PUT" && path.contains("/merge_requests/561/merge") {
                return (200, r#"{"state":"merged"}"#.into());
            }
            (404, "{}".into())
        },
        6,
    );

    let gl = GitLabProvider {
        account_id: "gl-1".into(),
        base_url: gl_url,
        token: "glpat-xyz".into(),
        is_oauth: false,
        username: Some("shengael".into()),
    };
    let user = gl.current_user().unwrap();
    assert_eq!(user.username, "shengael");
    let repos = gl.search_repos("appBooking").unwrap();
    assert_eq!(repos.len(), 1);
    assert_eq!(repos[0].full_path, "affluences/appBooking");
    let mrs = gl.list_merge_requests(None).unwrap();
    assert_eq!(mrs.len(), 1);
    assert_eq!(mrs[0].reference, "!561");
    assert!(mrs[0].approved && mrs[0].mergeable);
    let merged = gl
        .merge_request("affluences/appBooking", 561, MergeMethod::Squash)
        .unwrap();
    assert!(merged.contains("!561"));
    gl_handle.join().unwrap();
    assert!(
        seen_headers
            .lock()
            .unwrap()
            .iter()
            .all(|raw| raw.contains("PRIVATE-TOKEN: glpat-xyz"))
    );

    // GitHub mock
    let (gh_url, gh_handle) = spawn_mock_http(
        move |method, path, _| {
            if path == "/user" {
                return (200, r#"{"login":"Shengael","name":"Shengael"}"#.into());
            }
            if path.starts_with("/user/repos") {
                return (
                    200,
                    r#"[{"id":9,"name":"Vedr","full_name":"Shengael/Vedr","clone_url":"https://github.com/Shengael/Vedr.git","ssh_url":"git@github.com:Shengael/Vedr.git","html_url":"https://github.com/Shengael/Vedr","private":false}]"#.into(),
                );
            }
            if method == "POST" && path == "/repos/Shengael/Vedr/pulls" {
                return (
                    201,
                    r#"{"number":12,"title":"Add Jalon 3","body":"Desc","state":"open","draft":false,"user":{"login":"Shengael"},"head":{"ref":"feat/j3"},"base":{"ref":"main","repo":{"full_name":"Shengael/Vedr"}},"html_url":"https://github.com/Shengael/Vedr/pull/12"}"#.into(),
                );
            }
            (404, "{}".into())
        },
        3,
    );
    let gh = GitHubProvider {
        account_id: "gh-1".into(),
        base_url: gh_url,
        token: "ghp_secret".into(),
    };
    assert_eq!(gh.current_user().unwrap().username, "Shengael");
    assert_eq!(gh.search_repos("vedr").unwrap().len(), 1);
    let created = gh
        .create_merge_request(&CreateMrParams {
            project_path: "Shengael/Vedr".into(),
            source_branch: "feat/j3".into(),
            target_branch: "main".into(),
            title: "Add Jalon 3".into(),
            description: "Desc".into(),
            draft: false,
            labels: vec![],
            reviewers: vec![],
            assignees: vec![],
        })
        .unwrap();
    assert_eq!(created.reference, "#12");
    gh_handle.join().unwrap();
}

#[test]
fn shallow_clone_and_sparse_checkout_work_with_real_git() {
    let temp = TempDir::new().unwrap();
    let src = temp.path().join("source");
    fs::create_dir_all(src.join("packages/api")).unwrap();
    fs::create_dir_all(src.join("packages/web")).unwrap();
    git(&src, &["init", "-b", "main"]);
    git(&src, &["config", "user.name", "Vedr"]);
    git(&src, &["config", "user.email", "v@example.invalid"]);
    git(&src, &["config", "commit.gpgsign", "false"]);
    fs::write(src.join("packages/api/index.ts"), "v1\n").unwrap();
    fs::write(src.join("packages/web/app.ts"), "web\n").unwrap();
    git(&src, &["add", "."]);
    git(&src, &["commit", "-m", "Commit 1"]);
    fs::write(src.join("packages/api/index.ts"), "v2\n").unwrap();
    git(&src, &["commit", "-am", "Commit 2"]);
    fs::write(src.join("packages/api/index.ts"), "v3\n").unwrap();
    git(&src, &["commit", "-am", "Commit 3"]);

    let dest_parent = temp.path().join("clones");
    fs::create_dir_all(&dest_parent).unwrap();

    let session = Session::default();
    let shallow_opts = network_clone_options(Some(1), false, vec![]);
    let shallow = session
        .clone_repository_with_options(
            src.to_str().unwrap(),
            &dest_parent,
            "shallow-repo",
            &shallow_opts,
        )
        .unwrap();
    assert_eq!(shallow.repo.first_page.commits.len(), 1);

    let sparse_opts = network_clone_options(None, true, vec!["packages/api".into()]);
    let sparse = session
        .clone_repository_with_options(
            src.to_str().unwrap(),
            &dest_parent,
            "sparse-repo",
            &sparse_opts,
        )
        .unwrap();
    let sparse_root = Path::new(&sparse.repo.path);
    assert!(sparse_root.join("packages/api/index.ts").exists());
    assert!(!sparse_root.join("packages/web/app.ts").exists());
}
