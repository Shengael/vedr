use crate::forge::normalize_base_url;
use crate::forge::percent_encode;
use crate::profiles::ForgeKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DEFAULT_CALLBACK_PORT: u16 = 41839;
pub const DEFAULT_REDIRECT_URI: &str = "http://127.0.0.1:41839/callback";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthTokenResult {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStartResponse {
    pub session_id: String,
    pub provider: ForgeKind,
    pub authorize_url: String,
    pub redirect_uri: Option<String>,
    pub user_code: Option<String>,
    pub verification_uri: Option<String>,
    pub expires_in: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct CompletedOAuth {
    pub provider: ForgeKind,
    pub name: String,
    pub base_url: String,
    pub profile_id: Option<String>,
    pub client_id: String,
    pub token: OAuthTokenResult,
}

#[derive(Debug, Clone)]
pub enum OAuthJobStatus {
    Pending,
    Completed(CompletedOAuth),
    Failed(String),
}

struct OAuthJob {
    status: Mutex<OAuthJobStatus>,
    cancelled: AtomicBool,
}

#[derive(Default)]
pub struct OAuthManager {
    jobs: Mutex<HashMap<String, Arc<OAuthJob>>>,
}

impl OAuthManager {
    pub fn start_gitlab_pkce(
        &self,
        name: String,
        base_url: String,
        client_id: String,
        profile_id: Option<String>,
    ) -> Result<OAuthStartResponse, String> {
        let base_url = normalize_base_url(&base_url);
        let client_id = client_id.trim().to_owned();
        if client_id.is_empty() {
            return Err("L’Application ID (Client ID) GitLab est requis.".into());
        }
        let account_name = if name.trim().is_empty() {
            "GitLab".to_owned()
        } else {
            name.trim().to_owned()
        };

        let port: u16 = std::env::var("VEDR_OAUTH_CALLBACK_PORT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(DEFAULT_CALLBACK_PORT);

        let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| {
            format!(
                "Impossible d’ouvrir le port local {port} pour le callback OAuth ({e}). Vérifiez qu’aucune autre connexion OAuth n’est en cours."
            )
        })?;
        let bound_port = listener.local_addr().map_err(|e| e.to_string())?.port();
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;

        let redirect_uri = format!("http://127.0.0.1:{bound_port}/callback");
        let verifier = random_base64url(32)?;
        let challenge = pkce_s256_challenge(&verifier);
        let state = random_base64url(16)?;
        let session_id = format!("gl-oauth-{}", random_base64url(12)?);

        let authorize_url = format!(
            "{base_url}/oauth/authorize?client_id={}&redirect_uri={}&response_type=code&state={}&scope={}&code_challenge={}&code_challenge_method=S256",
            percent_encode(&client_id),
            percent_encode(&redirect_uri),
            percent_encode(&state),
            percent_encode("api read_user"),
            percent_encode(&challenge),
        );

        let job = Arc::new(OAuthJob {
            status: Mutex::new(OAuthJobStatus::Pending),
            cancelled: AtomicBool::new(false),
        });
        {
            let mut guard = self.jobs.lock().map_err(|e| e.to_string())?;
            guard.insert(session_id.clone(), Arc::clone(&job));
        }

        let job_bg = Arc::clone(&job);
        let base_bg = base_url.clone();
        let client_bg = client_id.clone();
        let redirect_bg = redirect_uri.clone();
        thread::spawn(move || {
            let outcome = wait_for_gitlab_callback(
                listener,
                &state,
                &base_bg,
                &client_bg,
                &redirect_bg,
                &verifier,
                &job_bg.cancelled,
            );
            let next_status = match outcome {
                Ok(token) => OAuthJobStatus::Completed(CompletedOAuth {
                    provider: ForgeKind::GitLab,
                    name: account_name,
                    base_url: base_bg,
                    profile_id,
                    client_id: client_bg,
                    token,
                }),
                Err(err) => OAuthJobStatus::Failed(err),
            };
            if let Ok(mut st) = job_bg.status.lock() {
                *st = next_status;
            }
        });

        open_in_browser(&authorize_url);

        Ok(OAuthStartResponse {
            session_id,
            provider: ForgeKind::GitLab,
            authorize_url,
            redirect_uri: Some(redirect_uri),
            user_code: None,
            verification_uri: None,
            expires_in: Some(180),
        })
    }

    pub fn start_github_device(
        &self,
        name: String,
        base_url: String,
        client_id: String,
        profile_id: Option<String>,
    ) -> Result<OAuthStartResponse, String> {
        let base_url = normalize_base_url(&base_url);
        let client_id = client_id.trim().to_owned();
        if client_id.is_empty() {
            return Err("Le Client ID de votre GitHub OAuth App est requis.".into());
        }
        let account_name = if name.trim().is_empty() {
            "GitHub".to_owned()
        } else {
            name.trim().to_owned()
        };

        let endpoint = format!("{base_url}/login/device/code");
        let resp = http_form_post(
            &endpoint,
            &[("client_id", &client_id), ("scope", "repo read:user")],
        )?;

        if let Some(err) = resp["error"].as_str() {
            let desc = resp["error_description"].as_str().unwrap_or(err);
            return Err(format!(
                "GitHub Device Flow refusé ({desc}). Vérifiez que « Enable Device Flow » est coché dans votre OAuth App GitHub."
            ));
        }

        let device_code = resp["device_code"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Réponse GitHub Device Flow invalide (device_code manquant).")?
            .to_owned();
        let user_code = resp["user_code"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Réponse GitHub Device Flow invalide (user_code manquant).")?
            .to_owned();
        let verification_uri = resp["verification_uri"]
            .as_str()
            .unwrap_or("https://github.com/login/device")
            .to_owned();
        let expires_in = resp["expires_in"].as_u64().unwrap_or(900);
        let interval = resp["interval"].as_u64().unwrap_or(5).max(1);

        let session_id = format!("gh-device-{}", random_base64url(12)?);
        let job = Arc::new(OAuthJob {
            status: Mutex::new(OAuthJobStatus::Pending),
            cancelled: AtomicBool::new(false),
        });
        {
            let mut guard = self.jobs.lock().map_err(|e| e.to_string())?;
            guard.insert(session_id.clone(), Arc::clone(&job));
        }

        let job_bg = Arc::clone(&job);
        let base_bg = base_url.clone();
        let client_bg = client_id.clone();
        thread::spawn(move || {
            let outcome = poll_github_device_token(
                &base_bg,
                &client_bg,
                &device_code,
                interval,
                expires_in,
                &job_bg.cancelled,
            );
            let next_status = match outcome {
                Ok(token) => OAuthJobStatus::Completed(CompletedOAuth {
                    provider: ForgeKind::GitHub,
                    name: account_name,
                    base_url: base_bg,
                    profile_id,
                    client_id: client_bg,
                    token,
                }),
                Err(err) => OAuthJobStatus::Failed(err),
            };
            if let Ok(mut st) = job_bg.status.lock() {
                *st = next_status;
            }
        });

        copy_to_clipboard(&user_code);
        open_in_browser(&verification_uri);

        Ok(OAuthStartResponse {
            session_id,
            provider: ForgeKind::GitHub,
            authorize_url: verification_uri.clone(),
            redirect_uri: None,
            user_code: Some(user_code),
            verification_uri: Some(verification_uri),
            expires_in: Some(expires_in),
        })
    }

    pub fn poll(&self, session_id: &str) -> Result<OAuthJobStatus, String> {
        let job = {
            let guard = self.jobs.lock().map_err(|e| e.to_string())?;
            guard
                .get(session_id)
                .cloned()
                .ok_or("Session OAuth introuvable ou expirée.")?
        };
        let status = job.status.lock().map_err(|e| e.to_string())?.clone();
        if !matches!(status, OAuthJobStatus::Pending)
            && let Ok(mut guard) = self.jobs.lock()
        {
            guard.remove(session_id);
        }
        Ok(status)
    }

    pub fn cancel(&self, session_id: &str) {
        if let Ok(mut guard) = self.jobs.lock()
            && let Some(job) = guard.remove(session_id)
        {
            job.cancelled.store(true, Ordering::SeqCst);
        }
    }
}

pub fn refresh_gitlab_token(
    base_url: &str,
    client_id: &str,
    refresh_token: &str,
) -> Result<OAuthTokenResult, String> {
    let endpoint = format!("{}/oauth/token", normalize_base_url(base_url));
    let resp = http_form_post(
        &endpoint,
        &[
            ("client_id", client_id),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ],
    )?;
    parse_token_response(&resp)
}

fn wait_for_gitlab_callback(
    listener: TcpListener,
    expected_state: &str,
    base_url: &str,
    client_id: &str,
    redirect_uri: &str,
    verifier: &str,
    cancelled: &AtomicBool,
) -> Result<OAuthTokenResult, String> {
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if cancelled.load(Ordering::SeqCst) {
            return Err("Connexion OAuth annulée.".into());
        }
        if Instant::now() >= deadline {
            return Err("Délai d’attente OAuth dépassé (3 minutes). Réessayez.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let target = first_line.split_whitespace().nth(1).unwrap_or("/");
                if !target.starts_with("/callback") {
                    let _ = write_http_html(
                        &mut stream,
                        "404 Not Found",
                        "Vedr OAuth",
                        "Route de callback invalide.",
                    );
                    continue;
                }
                let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
                let params = parse_query_params(query);

                if let Some(err) = params.get("error") {
                    let desc = params.get("error_description").unwrap_or(err);
                    let _ = write_http_html(
                        &mut stream,
                        "200 OK",
                        "Autorisation refusée",
                        "Vous pouvez fermer cet onglet et revenir dans Vedr.",
                    );
                    return Err(format!("Autorisation GitLab refusée : {desc}"));
                }

                let Some(state) = params.get("state") else {
                    let _ = write_http_html(
                        &mut stream,
                        "400 Bad Request",
                        "État OAuth manquant",
                        "Requête de callback invalide.",
                    );
                    return Err("Paramètre state OAuth manquant.".into());
                };
                if state != expected_state {
                    let _ = write_http_html(
                        &mut stream,
                        "400 Bad Request",
                        "État OAuth invalide",
                        "Vérification CSRF échouée.",
                    );
                    return Err("Vérification state OAuth échouée.".into());
                }

                let Some(code) = params.get("code").filter(|c| !c.is_empty()) else {
                    let _ = write_http_html(
                        &mut stream,
                        "400 Bad Request",
                        "Code manquant",
                        "Aucun code d’autorisation reçu.",
                    );
                    return Err("Code d’autorisation OAuth manquant.".into());
                };

                let endpoint = format!("{base_url}/oauth/token");
                let token_result = http_form_post(
                    &endpoint,
                    &[
                        ("client_id", client_id),
                        ("code", code),
                        ("grant_type", "authorization_code"),
                        ("redirect_uri", redirect_uri),
                        ("code_verifier", verifier),
                    ],
                )
                .and_then(|resp| parse_token_response(&resp));

                match &token_result {
                    Ok(_) => {
                        let _ = write_http_html(
                            &mut stream,
                            "200 OK",
                            "Connecté à Vedr ✓",
                            "Votre compte GitLab est maintenant connecté dans le coffre du système. Vous pouvez fermer cet onglet.",
                        );
                    }
                    Err(_) => {
                        let _ = write_http_html(
                            &mut stream,
                            "200 OK",
                            "Erreur d’échange OAuth",
                            "Impossible d’échanger le code d’autorisation. Consultez le message dans Vedr.",
                        );
                    }
                }
                return token_result;
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(120));
            }
            Err(err) => return Err(format!("Erreur socket callback OAuth : {err}")),
        }
    }
}

fn poll_github_device_token(
    base_url: &str,
    client_id: &str,
    device_code: &str,
    initial_interval: u64,
    expires_in: u64,
    cancelled: &AtomicBool,
) -> Result<OAuthTokenResult, String> {
    let endpoint = format!("{base_url}/login/oauth/access_token");
    let deadline = Instant::now() + Duration::from_secs(expires_in.min(900));
    let mut interval = Duration::from_secs(initial_interval.max(1));

    // Allow faster polling in local unit/E2E tests.
    if std::env::var_os("VEDR_TEST_FAST_POLL").is_some() {
        interval = Duration::from_millis(100);
    }

    loop {
        if cancelled.load(Ordering::SeqCst) {
            return Err("Connexion GitHub annulée.".into());
        }
        if Instant::now() >= deadline {
            return Err("Code GitHub expiré. Relancez la connexion.".into());
        }

        // Sleep in short slices so cancel is responsive.
        let wake_at = Instant::now() + interval;
        while Instant::now() < wake_at {
            if cancelled.load(Ordering::SeqCst) {
                return Err("Connexion GitHub annulée.".into());
            }
            thread::sleep(Duration::from_millis(100));
        }

        let resp = http_form_post(
            &endpoint,
            &[
                ("client_id", client_id),
                ("device_code", device_code),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ],
        )?;

        if let Some(err) = resp["error"].as_str() {
            match err {
                "authorization_pending" => continue,
                "slow_down" => {
                    interval += Duration::from_secs(5);
                    continue;
                }
                "expired_token" => {
                    return Err("Le code GitHub a expiré. Relancez la connexion.".into());
                }
                "access_denied" => return Err("Autorisation refusée sur GitHub.".into()),
                other => {
                    let desc = resp["error_description"].as_str().unwrap_or(other);
                    return Err(format!("Erreur OAuth GitHub : {desc}"));
                }
            }
        }

        return parse_token_response(&resp);
    }
}

fn parse_token_response(resp: &Value) -> Result<OAuthTokenResult, String> {
    if let Some(err) = resp["error"].as_str() {
        let desc = resp["error_description"].as_str().unwrap_or(err);
        return Err(format!("Erreur OAuth : {desc}"));
    }
    let access_token = resp["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Réponse OAuth invalide : access_token manquant.")?
        .to_owned();
    let refresh_token = resp["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let expires_at = resp["expires_in"].as_u64().map(|secs| {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        now + secs
    });
    Ok(OAuthTokenResult {
        access_token,
        refresh_token,
        expires_at,
    })
}

fn http_form_post(url: &str, fields: &[(&str, &str)]) -> Result<Value, String> {
    let encoded_body = fields
        .iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&");

    let mut child = crate::platform::curl()
        .args([
            "--silent",
            "--show-error",
            "--location",
            "--max-time",
            "20",
            "--write-out",
            "\n%{http_code}",
            "--config",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Impossible d’exécuter curl : {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        writeln!(stdin, "request = \"POST\"").map_err(|e| e.to_string())?;
        writeln!(stdin, "url = \"{}\"", escape_curl(url)).map_err(|e| e.to_string())?;
        writeln!(stdin, "header = \"Accept: application/json\"").map_err(|e| e.to_string())?;
        writeln!(
            stdin,
            "header = \"Content-Type: application/x-www-form-urlencoded\""
        )
        .map_err(|e| e.to_string())?;
        writeln!(stdin, "header = \"User-Agent: Vedr/0.2\"").map_err(|e| e.to_string())?;
        writeln!(stdin, "data-raw = \"{}\"", escape_curl(&encoded_body))
            .map_err(|e| e.to_string())?;
    }

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(format!("Erreur réseau OAuth : {stderr}"));
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let (body_str, code_str) = raw.rsplit_once('\n').unwrap_or((&raw, "0"));
    let status: u16 = code_str.trim().parse().unwrap_or(0);
    if !(200..300).contains(&status) {
        if let Ok(parsed) = serde_json::from_str::<Value>(body_str)
            && let Some(desc) = parsed["error_description"]
                .as_str()
                .or_else(|| parsed["error"].as_str())
        {
            return Err(format!("HTTP {status} : {desc}"));
        }
        let snippet: String = body_str.trim().chars().take(240).collect();
        return Err(format!("HTTP {status} : {snippet}"));
    }
    serde_json::from_str(body_str).map_err(|e| format!("Réponse JSON OAuth invalide : {e}"))
}

fn write_http_html(
    stream: &mut std::net::TcpStream,
    status: &str,
    title: &str,
    message: &str,
) -> std::io::Result<()> {
    let body = format!(
        "<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\"><title>{title}</title>\
         <style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f12;color:#e5e7eb;font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;}}\
         .card{{max-width:440px;padding:28px 32px;border:1px solid #262c36;border-radius:10px;background:#14171d;text-align:center;}}\
         h1{{margin:0 0 10px;font-size:20px;color:#2dd4bf;}}p{{margin:0;color:#9ca3af;}}</style></head>\
         <body><div class=\"card\"><h1>{title}</h1><p>{message}</p></div></body></html>"
    );
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes())?;
    stream.flush()
}

fn open_in_browser(url: &str) {
    if std::env::var_os("VEDR_TEST_NO_OPEN").is_some() {
        return;
    }
    let _ = crate::launchpad::open_external_http_url(url);
}

fn copy_to_clipboard(text: &str) {
    if std::env::var_os("VEDR_TEST_NO_OPEN").is_some() {
        return;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = crate::platform::copy_text(text);
    #[cfg(target_os = "macos")]
    if let Ok(mut child) = std::process::Command::new("/usr/bin/pbcopy")
        .stdin(Stdio::piped())
        .spawn()
    {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
    }
}

fn escape_curl(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "")
}

fn url_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(val) = u8::from_str_radix(&input[i + 1..i + 3], 16)
        {
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&').filter(|s| !s.is_empty()) {
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(url_decode(k), url_decode(v));
        }
    }
    map
}

fn random_base64url(len: usize) -> Result<String, String> {
    let mut buf = vec![0u8; len];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    Ok(base64url_no_pad(&buf))
}

pub fn pkce_s256_challenge(verifier: &str) -> String {
    base64url_no_pad(&sha256(verifier.as_bytes()))
}

fn base64url_no_pad(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity((data.len() * 4).div_ceil(3));
    let mut i = 0;
    while i < data.len() {
        let b0 = data[i] as u32;
        let b1 = if i + 1 < data.len() {
            data[i + 1] as u32
        } else {
            0
        };
        let b2 = if i + 2 < data.len() {
            data[i + 2] as u32
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if i + 1 < data.len() {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        }
        if i + 2 < data.len() {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        }
        i += 3;
    }
    out
}

/// Pure-Rust FIPS 180-4 SHA-256 (zero external crate dependencies).
fn sha256(input: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (input.len() as u64) * 8;
    let mut msg = Vec::with_capacity(input.len() + 72);
    msg.extend_from_slice(input);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_s256_matches_rfc7636_test_vector() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(pkce_s256_challenge(verifier), expected);
    }
}
