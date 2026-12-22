mod support;

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use vedr::forge::provider_for;
use vedr::oauth::pkce_s256_challenge;
use vedr::profiles::{AuthMode, ForgeKind, ProfileManager, ProfileRequest};

fn spawn_oauth_mock<F>(handler: F, max_requests: usize) -> (String, thread::JoinHandle<()>)
where
    F: Fn(&str, &str, &str, &str) -> (u16, String) + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        for _ in 0..max_requests {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let mut buf = [0u8; 16384];
            let n = stream.read(&mut buf).unwrap_or(0);
            let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
            let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
            let first = head.lines().next().unwrap_or("");
            let mut parts = first.split_whitespace();
            let method = parts.next().unwrap_or("GET");
            let path = parts.next().unwrap_or("/");
            let (status, resp_body) = handler(method, path, head, body);
            let response = format!(
                "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                resp_body.len()
            );
            let _ = stream.write_all(response.as_bytes());
        }
    });
    (format!("http://{addr}"), handle)
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let (_, query) = url.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == key
        {
            return Some(
                v.replace("%3A", ":")
                    .replace("%2F", "/")
                    .replace("%20", " "),
            );
        }
    }
    None
}

#[test]
fn oauth_gitlab_pkce_auto_refresh_and_github_device_flow() {
    if support::isolated_environment(
        "oauth_gitlab_pkce_auto_refresh_and_github_device_flow",
        |command, _| {
            command
                .env("VEDR_OAUTH_CALLBACK_PORT", "0")
                .env("VEDR_TEST_NO_OPEN", "1")
                .env("VEDR_TEST_FAST_POLL", "1");
        },
    )
    .is_none()
    {
        return;
    }

    // 1. GitLab OAuth 2.0 + PKCE + Automatic Refresh Token Rotation
    let expected_challenge: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let challenge_check = Arc::clone(&expected_challenge);
    let bearer_headers: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let headers_log = Arc::clone(&bearer_headers);

    let (gl_url, gl_server) = spawn_oauth_mock(
        move |method, path, headers, body| {
            if method == "POST" && path == "/oauth/token" {
                if body.contains("grant_type=authorization_code") {
                    let verifier = body
                        .split('&')
                        .find_map(|kv| kv.strip_prefix("code_verifier="))
                        .unwrap_or("");
                    let computed = pkce_s256_challenge(verifier);
                    let wanted = challenge_check.lock().unwrap().clone();
                    assert_eq!(computed, wanted, "PKCE S256 verifier must match challenge");
                    return (
                        200,
                        r#"{"access_token":"gl-access-1","refresh_token":"gl-refresh-1","expires_in":7200}"#
                            .into(),
                    );
                }
                if body.contains("grant_type=refresh_token")
                    && body.contains("refresh_token=gl-refresh-1")
                {
                    return (
                        200,
                        r#"{"access_token":"gl-access-2","refresh_token":"gl-refresh-2","expires_in":7200}"#
                            .into(),
                    );
                }
            }
            if method == "GET" && path == "/api/v4/user" {
                headers_log.lock().unwrap().push(headers.to_owned());
                return (200, r#"{"username":"luis","name":"Luis Valdez"}"#.into());
            }
            (404, "{}".into())
        },
        4,
    );

    let mgr = ProfileManager::load();
    let started = mgr
        .handle(ProfileRequest::StartOAuthLogin {
            name: "Affluences GitLab".into(),
            provider: ForgeKind::GitLab,
            base_url: gl_url.clone(),
            client_id: "gl-app-id-123".into(),
            profile_id: Some("affluences".into()),
        })
        .unwrap();
    let session_id = started["sessionId"].as_str().unwrap().to_owned();
    let auth_url = started["authorizeUrl"].as_str().unwrap().to_owned();
    let redirect_uri = started["redirectUri"].as_str().unwrap().to_owned();
    let state = query_param(&auth_url, "state").unwrap();
    let challenge = query_param(&auth_url, "code_challenge").unwrap();
    *expected_challenge.lock().unwrap() = challenge;

    // Simulate browser redirecting back to Vedr's local HTTP callback server
    let host_port = redirect_uri
        .strip_prefix("http://")
        .unwrap()
        .split_once('/')
        .unwrap()
        .0;
    let mut cb = TcpStream::connect(host_port).unwrap();
    write!(
        cb,
        "GET /callback?code=gl-code-xyz&state={state} HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut html = String::new();
    let _ = cb.read_to_string(&mut html);
    assert!(html.contains("Connecté à Vedr"));

    // Poll until completed
    let mut completed = None;
    for _ in 0..40 {
        let res = mgr
            .handle(ProfileRequest::PollOAuthLogin {
                session_id: session_id.clone(),
            })
            .unwrap();
        if res["status"] == "completed" {
            completed = Some(res);
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let completed = completed.expect("GitLab OAuth flow must complete");
    assert_eq!(completed["account"]["username"], "luis");
    assert_eq!(completed["account"]["authMode"], "oauth");

    // Trigger automatic refresh by simulating an expiring token
    let mut acc = mgr.accounts().into_iter().next().unwrap();
    assert_eq!(acc.auth_mode, AuthMode::OAuth);
    acc.token_expires_at = Some(1); // expired
    let refreshed_user = provider_for(&acc).unwrap().current_user().unwrap();
    assert_eq!(refreshed_user.username, "luis");
    gl_server.join().unwrap();

    let logged = bearer_headers.lock().unwrap();
    assert!(logged[0].contains("Authorization: Bearer gl-access-1"));
    assert!(logged[1].contains("Authorization: Bearer gl-access-2"));

    // 2. GitHub Device Flow
    let poll_count = Arc::new(AtomicUsize::new(0));
    let poll_counter = Arc::clone(&poll_count);
    let (gh_url, gh_server) = spawn_oauth_mock(
        move |method, path, headers, _body| {
            if method == "POST" && path == "/login/device/code" {
                return (
                    200,
                    r#"{"device_code":"dev-99","user_code":"VEDR-2026","verification_uri":"https://github.com/login/device","expires_in":600,"interval":1}"#.into(),
                );
            }
            if method == "POST" && path == "/login/oauth/access_token" {
                let n = poll_counter.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    return (200, r#"{"error":"authorization_pending"}"#.into());
                }
                return (
                    200,
                    r#"{"access_token":"gho_vedr_device_ok","token_type":"bearer","scope":"repo,read:user"}"#.into(),
                );
            }
            if method == "GET" && path == "/user" {
                assert!(headers.contains("Authorization: Bearer gho_vedr_device_ok"));
                return (200, r#"{"login":"Shengael","name":"Luis Valdez"}"#.into());
            }
            (404, "{}".into())
        },
        4,
    );

    mgr.handle(ProfileRequest::SetActiveProfile {
        id: "shengael".into(),
    })
    .unwrap();
    assert!(mgr.accounts().is_empty());
    assert!(
        mgr.handle(ProfileRequest::DeleteForgeAccount { id: acc.id.clone() })
            .is_err()
    );

    let gh_started = mgr
        .handle(ProfileRequest::StartOAuthLogin {
            name: "Shengael GitHub".into(),
            provider: ForgeKind::GitHub,
            base_url: gh_url,
            client_id: "Iv1.vedrclientid".into(),
            profile_id: Some("shengael".into()),
        })
        .unwrap();
    assert_eq!(gh_started["userCode"], "VEDR-2026");
    let gh_sid = gh_started["sessionId"].as_str().unwrap().to_owned();

    let mut gh_done = None;
    for _ in 0..40 {
        let res = mgr
            .handle(ProfileRequest::PollOAuthLogin {
                session_id: gh_sid.clone(),
            })
            .unwrap();
        if res["status"] == "completed" {
            gh_done = Some(res);
            break;
        }
        thread::sleep(Duration::from_millis(60));
    }
    let gh_done = gh_done.expect("GitHub Device Flow must complete");
    assert_eq!(gh_done["account"]["username"], "Shengael");
    assert_eq!(gh_done["account"]["authMode"], "oauth");
    gh_server.join().unwrap();
    assert_eq!(mgr.accounts().len(), 1);
    assert_eq!(mgr.accounts()[0].provider, ForgeKind::GitHub);
    let restored = ProfileManager::load();
    assert_eq!(restored.accounts()[0].provider, ForgeKind::GitHub);
    restored
        .handle(ProfileRequest::SetActiveProfile {
            id: "affluences".into(),
        })
        .unwrap();
    assert_eq!(restored.accounts().len(), 1);
    assert_eq!(restored.accounts()[0].id, acc.id);
}
