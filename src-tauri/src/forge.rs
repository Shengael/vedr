use crate::keychain::KeychainStore;
use crate::oauth::refresh_gitlab_token;
use crate::profiles::{AuthMode, ForgeAccount, ForgeKind};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Write;
use std::process::Stdio;
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeUser {
    pub username: String,
    pub name: Option<String>,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeRepo {
    pub id: String,
    pub name: String,
    pub full_path: String,
    pub description: Option<String>,
    pub default_branch: Option<String>,
    pub https_url: String,
    pub ssh_url: String,
    pub web_url: String,
    pub private: bool,
    pub provider: ForgeKind,
    pub account_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CiState {
    Success,
    Failed,
    Running,
    Pending,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeMergeRequest {
    pub id: String,
    pub number: u64,
    pub reference: String, // "!561" for GitLab, "#42" for GitHub
    pub title: String,
    pub description: String,
    pub state: String,
    pub draft: bool,
    pub author: String,
    pub assignees: Vec<String>,
    pub reviewers: Vec<String>,
    pub labels: Vec<String>,
    pub source_branch: String,
    pub target_branch: String,
    pub project_path: String,
    pub project_name: String,
    pub web_url: String,
    pub created_at: String,
    pub updated_at: String,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
    pub ci_state: CiState,
    pub ci_url: Option<String>,
    pub approved: bool,
    pub approvals_count: u32,
    pub mergeable: bool,
    pub has_conflicts: bool,
    pub provider: ForgeKind,
    pub account_id: String,
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeIssue {
    pub id: String,
    pub number: u64,
    pub reference: String,
    pub title: String,
    pub state: String,
    pub author: String,
    pub assignees: Vec<String>,
    pub labels: Vec<String>,
    pub project_path: String,
    pub web_url: String,
    pub updated_at: String,
    pub provider: ForgeKind,
    pub account_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMrParams {
    pub project_path: String,
    pub source_branch: String,
    pub target_branch: String,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub reviewers: Vec<String>,
    #[serde(default)]
    pub assignees: Vec<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

pub trait ForgeProvider {
    fn current_user(&self) -> Result<ForgeUser, String>;
    fn search_repos(&self, query: &str) -> Result<Vec<ForgeRepo>, String>;
    fn list_merge_requests(
        &self,
        project_path: Option<&str>,
    ) -> Result<Vec<ForgeMergeRequest>, String>;
    fn list_group_merge_requests(&self, group_path: &str)
    -> Result<Vec<ForgeMergeRequest>, String>;
    fn merge_request(
        &self,
        project_path: &str,
        number: u64,
        method: MergeMethod,
    ) -> Result<String, String>;
    fn create_merge_request(&self, params: &CreateMrParams) -> Result<ForgeMergeRequest, String>;
    fn list_issues(&self, project_path: Option<&str>) -> Result<Vec<ForgeIssue>, String>;
}

pub fn provider_for(account: &ForgeAccount) -> Result<Box<dyn ForgeProvider>, String> {
    let mut token = KeychainStore::get_secret(&account.keychain_key())?.ok_or_else(|| {
        format!(
            "Aucun jeton trouvé dans le Trousseau pour « {} ».",
            account.name
        )
    })?;
    if account.provider == ForgeKind::GitLab && account.auth_mode == AuthMode::OAuth {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let expiring = account
            .token_expires_at
            .is_some_and(|exp| exp <= now.saturating_add(300));
        if expiring
            && let Some(client_id) = account.oauth_client_id.as_deref()
            && let Ok(Some(refresh_tok)) =
                KeychainStore::get_secret(&account.refresh_keychain_key())
            && let Ok(refreshed) = refresh_gitlab_token(&account.base_url, client_id, &refresh_tok)
        {
            let _ = KeychainStore::set_secret(&account.keychain_key(), &refreshed.access_token);
            if let Some(new_refresh) = refreshed.refresh_token.as_deref() {
                let _ = KeychainStore::set_secret(&account.refresh_keychain_key(), new_refresh);
            }
            token = refreshed.access_token;
        }
    }
    match account.provider {
        ForgeKind::GitLab => Ok(Box::new(GitLabProvider {
            account_id: account.id.clone(),
            base_url: normalize_base_url(&account.base_url),
            token,
            is_oauth: account.auth_mode == AuthMode::OAuth,
            username: account.username.clone(),
        })),
        ForgeKind::GitHub => Ok(Box::new(GitHubProvider {
            account_id: account.id.clone(),
            base_url: normalize_base_url(&account.base_url),
            token,
        })),
    }
}

pub fn normalize_base_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_owned()
    } else {
        format!("https://{trimmed}")
    }
}

/// Builds ephemeral `GIT_CONFIG_COUNT` environment variables so HTTPS Git operations
/// authenticate via the Keychain token in memory without touching disk or `argv`.
pub fn auth_env_for_url(raw_url: &str, accounts: &[ForgeAccount]) -> Vec<(String, String)> {
    let Ok(parsed) = Url::parse(raw_url) else {
        return Vec::new();
    };
    if !matches!(parsed.scheme(), "https" | "http") {
        return Vec::new();
    }
    let Some(host) = parsed.host_str() else {
        return Vec::new();
    };
    let port_suffix = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
    let origin = format!("{}://{host}{port_suffix}/", parsed.scheme());

    let account = accounts.iter().find(|acc| {
        Url::parse(&normalize_base_url(&acc.base_url))
            .ok()
            .and_then(|u| u.host_str().map(|h| h.eq_ignore_ascii_case(host)))
            .unwrap_or(false)
    });
    let Some(account) = account else {
        return Vec::new();
    };
    let Ok(Some(token)) = KeychainStore::get_secret(&account.keychain_key()) else {
        return Vec::new();
    };
    let user = match account.provider {
        ForgeKind::GitLab => "oauth2",
        ForgeKind::GitHub => "x-access-token",
    };
    let encoded = crate::base64_encode_public(format!("{user}:{token}").as_bytes());
    vec![
        ("GIT_CONFIG_COUNT".into(), "1".into()),
        (
            "GIT_CONFIG_KEY_0".into(),
            format!("http.{origin}.extraheader"),
        ),
        (
            "GIT_CONFIG_VALUE_0".into(),
            format!("AUTHORIZATION: Basic {encoded}"),
        ),
    ]
}

/// Parses a Git remote URL (SSH or HTTPS) and matches it to a configured ForgeAccount + project path.
pub fn match_remote_to_forge<'a>(
    remote_url: &str,
    accounts: &'a [ForgeAccount],
) -> Option<(&'a ForgeAccount, String)> {
    let trimmed = remote_url.trim().trim_end_matches(".git");
    let (host, path) = if let Ok(url) = Url::parse(trimmed) {
        let host = url.host_str()?.to_ascii_lowercase();
        let path = url.path().trim_start_matches('/').to_owned();
        (host, path)
    } else if let Some((left, right)) = trimmed.split_once(':') {
        let host = left
            .rsplit_once('@')
            .map(|(_, h)| h)
            .unwrap_or(left)
            .to_ascii_lowercase();
        (host, right.trim_start_matches('/').to_owned())
    } else {
        return None;
    };
    if path.is_empty() {
        return None;
    }
    let account = accounts.iter().find(|acc| {
        Url::parse(&normalize_base_url(&acc.base_url))
            .ok()
            .and_then(|u| u.host_str().map(|h| h.eq_ignore_ascii_case(&host)))
            .unwrap_or(false)
    })?;
    Some((account, path))
}

pub fn vedr_releases(page: u32) -> Result<Value, String> {
    http_json(
        "GET",
        &format!("https://api.github.com/repos/Shengael/vedr/releases?per_page=100&page={page}"),
        &[("User-Agent", "Vedr".into())],
        None,
    )
}

fn http_json(
    method: &str,
    url: &str,
    headers: &[(&str, String)],
    body: Option<&Value>,
) -> Result<Value, String> {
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
        .map_err(|e| format!("Impossible d’exécuter le client HTTP système : {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        writeln!(stdin, "request = \"{}\"", escape_curl(method)).map_err(|e| e.to_string())?;
        writeln!(stdin, "url = \"{}\"", escape_curl(url)).map_err(|e| e.to_string())?;
        for (name, val) in headers {
            writeln!(
                stdin,
                "header = \"{}: {}\"",
                escape_curl(name),
                escape_curl(val)
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(payload) = body {
            let encoded = serde_json::to_string(payload).map_err(|e| e.to_string())?;
            writeln!(stdin, "header = \"Content-Type: application/json\"")
                .map_err(|e| e.to_string())?;
            writeln!(stdin, "data-raw = \"{}\"", escape_curl(&encoded))
                .map_err(|e| e.to_string())?;
        }
    }

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(format!("Erreur réseau forge : {stderr}"));
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let (body_str, code_str) = raw.rsplit_once('\n').unwrap_or((&raw, "0"));
    let status: u16 = code_str.trim().parse().unwrap_or(0);
    if !(200..300).contains(&status) {
        let snippet: String = body_str.trim().chars().take(240).collect();
        return Err(format!("La forge a répondu HTTP {status} : {snippet}"));
    }
    if body_str.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(body_str).map_err(|e| format!("Réponse JSON forge invalide : {e}"))
}

fn escape_curl(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "")
}

pub(crate) fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub struct GitLabProvider {
    pub account_id: String,
    pub base_url: String,
    pub token: String,
    pub is_oauth: bool,
    pub username: Option<String>,
}

impl GitLabProvider {
    fn headers(&self) -> Vec<(&'static str, String)> {
        let auth = if self.is_oauth {
            ("Authorization", format!("Bearer {}", self.token))
        } else {
            ("PRIVATE-TOKEN", self.token.clone())
        };
        vec![
            auth,
            ("Accept", "application/json".into()),
            ("User-Agent", "Vedr/0.2".into()),
        ]
    }

    fn api(&self, path: &str) -> String {
        format!("{}/api/v4{path}", self.base_url)
    }

    fn map_mr(&self, item: &Value) -> ForgeMergeRequest {
        let iid = item["iid"].as_u64().unwrap_or(0);
        let project_path = item["references"]["full"]
            .as_str()
            .and_then(|r| r.split_once('!').map(|(p, _)| p.to_owned()))
            .or_else(|| {
                item["web_url"].as_str().and_then(|u| {
                    Url::parse(u).ok().and_then(|parsed| {
                        parsed
                            .path()
                            .split_once("/-/merge_requests")
                            .map(|(p, _)| p.trim_start_matches('/').to_owned())
                    })
                })
            })
            .unwrap_or_default();
        let project_name = project_path
            .rsplit('/')
            .next()
            .unwrap_or(&project_path)
            .to_owned();
        let pipeline_status = item["head_pipeline"]["status"]
            .as_str()
            .or_else(|| item["pipeline"]["status"].as_str())
            .unwrap_or("");
        let ci_state = match pipeline_status {
            "success" => CiState::Success,
            "failed" | "canceled" => CiState::Failed,
            "running" => CiState::Running,
            "pending" | "created" | "preparing" => CiState::Pending,
            _ => CiState::None,
        };
        let title = item["title"].as_str().unwrap_or("").to_owned();
        let draft = item["draft"].as_bool().unwrap_or(false)
            || item["work_in_progress"].as_bool().unwrap_or(false)
            || title.starts_with("Draft:")
            || title.starts_with("WIP:");
        let has_conflicts = item["has_conflicts"].as_bool().unwrap_or(false);
        let detailed_status = item["detailed_merge_status"].as_str().unwrap_or("");
        let mergeable = !has_conflicts
            && !draft
            && item["merge_status"].as_str() != Some("cannot_be_merged")
            && !matches!(
                detailed_status,
                "conflict" | "broken_status" | "ci_must_pass"
            );
        let approvals_count = item["upvotes"].as_u64().unwrap_or(0) as u32;
        let approved = item["approved"].as_bool().unwrap_or_else(|| {
            detailed_status == "mergeable"
                || (approvals_count > 0 && detailed_status != "not_approved")
        });

        ForgeMergeRequest {
            id: format!("gl:{project_path}!{iid}"),
            number: iid,
            reference: format!("!{iid}"),
            title,
            description: item["description"].as_str().unwrap_or("").to_owned(),
            state: item["state"].as_str().unwrap_or("opened").to_owned(),
            draft,
            author: item["author"]["username"].as_str().unwrap_or("").to_owned(),
            assignees: string_list(&item["assignees"], "username"),
            reviewers: string_list(&item["reviewers"], "username"),
            labels: item["labels"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
            source_branch: item["source_branch"].as_str().unwrap_or("").to_owned(),
            target_branch: item["target_branch"].as_str().unwrap_or("main").to_owned(),
            project_path,
            project_name,
            web_url: item["web_url"].as_str().unwrap_or("").to_owned(),
            created_at: item["created_at"].as_str().unwrap_or("").to_owned(),
            updated_at: item["updated_at"].as_str().unwrap_or("").to_owned(),
            additions: item["diff_stats"]["additions"].as_u64(),
            deletions: item["diff_stats"]["deletions"].as_u64(),
            ci_state,
            ci_url: item["head_pipeline"]["web_url"].as_str().map(str::to_owned),
            approved,
            approvals_count,
            mergeable,
            has_conflicts,
            provider: ForgeKind::GitLab,
            account_id: self.account_id.clone(),
            base_url: self.base_url.clone(),
        }
    }
}

impl ForgeProvider for GitLabProvider {
    fn current_user(&self) -> Result<ForgeUser, String> {
        let v = http_json("GET", &self.api("/user"), &self.headers(), None)?;
        Ok(ForgeUser {
            username: v["username"].as_str().unwrap_or("").to_owned(),
            name: v["name"].as_str().map(str::to_owned),
            email: v["email"].as_str().map(str::to_owned),
            avatar_url: v["avatar_url"].as_str().map(str::to_owned),
        })
    }

    fn search_repos(&self, query: &str) -> Result<Vec<ForgeRepo>, String> {
        let mut path =
            "/projects?membership=true&simple=true&order_by=last_activity_at&per_page=30"
                .to_owned();
        if !query.trim().is_empty() {
            path.push_str("&search=");
            path.push_str(&percent_encode(query.trim()));
        }
        let v = http_json("GET", &self.api(&path), &self.headers(), None)?;
        let Some(arr) = v.as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr
            .iter()
            .map(|p| ForgeRepo {
                id: p["id"].to_string(),
                name: p["name"].as_str().unwrap_or("").to_owned(),
                full_path: p["path_with_namespace"].as_str().unwrap_or("").to_owned(),
                description: p["description"].as_str().map(str::to_owned),
                default_branch: p["default_branch"].as_str().map(str::to_owned),
                https_url: p["http_url_to_repo"].as_str().unwrap_or("").to_owned(),
                ssh_url: p["ssh_url_to_repo"].as_str().unwrap_or("").to_owned(),
                web_url: p["web_url"].as_str().unwrap_or("").to_owned(),
                private: p["visibility"].as_str() != Some("public"),
                provider: ForgeKind::GitLab,
                account_id: self.account_id.clone(),
            })
            .collect())
    }

    fn list_merge_requests(
        &self,
        project_path: Option<&str>,
    ) -> Result<Vec<ForgeMergeRequest>, String> {
        if let Some(proj) = project_path {
            let url = self.api(&format!(
                "/projects/{}/merge_requests?state=opened&per_page=50",
                percent_encode(proj)
            ));
            let v = http_json("GET", &url, &self.headers(), None)?;
            let Some(arr) = v.as_array() else {
                return Ok(Vec::new());
            };
            return Ok(arr.iter().map(|item| self.map_mr(item)).collect());
        }

        // On GitLab.com, `scope=all` without a user filter returns ALL public MRs on the
        // entire platform! Query only MRs authored by, assigned to, or awaiting review by me,
        // concurrently so Launchpad stays snappy.
        let mut urls = vec![
            self.api("/merge_requests?state=opened&scope=created_by_me&per_page=50"),
            self.api("/merge_requests?state=opened&scope=assigned_to_me&per_page=50"),
        ];
        if let Some(user) = self
            .username
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            urls.push(self.api(&format!(
                "/merge_requests?state=opened&scope=all&reviewer_username={}&per_page=50",
                percent_encode(user)
            )));
        }

        let headers = self.headers();
        let responses: Vec<Result<Value, String>> = std::thread::scope(|s| {
            let handles: Vec<_> = urls
                .iter()
                .map(|url| s.spawn(|| http_json("GET", url, &headers, None)))
                .collect();
            handles
                .into_iter()
                .map(|h| {
                    h.join()
                        .unwrap_or_else(|_| Err("Thread HTTP interrompu.".into()))
                })
                .collect()
        });

        let mut seen = std::collections::HashSet::new();
        let mut results = Vec::new();
        let mut last_err = None;
        let mut any_ok = false;

        for resp in responses {
            match resp {
                Ok(v) => {
                    any_ok = true;
                    if let Some(arr) = v.as_array() {
                        for item in arr {
                            let mr = self.map_mr(item);
                            if seen.insert(mr.id.clone()) {
                                results.push(mr);
                            }
                        }
                    }
                }
                Err(err) => last_err = Some(err),
            }
        }
        if !any_ok && let Some(err) = last_err {
            return Err(err);
        }
        results.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(results)
    }

    fn list_group_merge_requests(
        &self,
        group_path: &str,
    ) -> Result<Vec<ForgeMergeRequest>, String> {
        let url = self.api(&format!(
            "/groups/{}/merge_requests?state=opened&per_page=50",
            percent_encode(group_path)
        ));
        let v = http_json("GET", &url, &self.headers(), None)?;
        let Some(arr) = v.as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr.iter().map(|item| self.map_mr(item)).collect())
    }

    fn merge_request(
        &self,
        project_path: &str,
        number: u64,
        method: MergeMethod,
    ) -> Result<String, String> {
        let url = self.api(&format!(
            "/projects/{}/merge_requests/{number}/merge",
            percent_encode(project_path)
        ));
        let payload = serde_json::json!({
            "squash": matches!(method, MergeMethod::Squash),
            "should_remove_source_branch": false,
        });
        http_json("PUT", &url, &self.headers(), Some(&payload))?;
        Ok(format!("Merge Request !{number} mergée sur GitLab."))
    }

    fn create_merge_request(&self, params: &CreateMrParams) -> Result<ForgeMergeRequest, String> {
        let url = self.api(&format!(
            "/projects/{}/merge_requests",
            percent_encode(&params.project_path)
        ));
        let title = if params.draft && !params.title.starts_with("Draft:") {
            format!("Draft: {}", params.title)
        } else {
            params.title.clone()
        };
        let payload = serde_json::json!({
            "source_branch": params.source_branch,
            "target_branch": params.target_branch,
            "title": title,
            "description": params.description,
            "labels": params.labels.join(","),
        });
        let v = http_json("POST", &url, &self.headers(), Some(&payload))?;
        Ok(self.map_mr(&v))
    }

    fn list_issues(&self, project_path: Option<&str>) -> Result<Vec<ForgeIssue>, String> {
        let url = if let Some(proj) = project_path {
            self.api(&format!(
                "/projects/{}/issues?state=opened&per_page=40",
                percent_encode(proj)
            ))
        } else {
            self.api("/issues?state=opened&scope=assigned_to_me&per_page=40")
        };
        let v = http_json("GET", &url, &self.headers(), None)?;
        let Some(arr) = v.as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr
            .iter()
            .map(|item| {
                let iid = item["iid"].as_u64().unwrap_or(0);
                let proj = project_path.unwrap_or("").to_owned();
                ForgeIssue {
                    id: format!("gl-issue:{proj}#{iid}"),
                    number: iid,
                    reference: format!("#{iid}"),
                    title: item["title"].as_str().unwrap_or("").to_owned(),
                    state: item["state"].as_str().unwrap_or("opened").to_owned(),
                    author: item["author"]["username"].as_str().unwrap_or("").to_owned(),
                    assignees: string_list(&item["assignees"], "username"),
                    labels: item["labels"]
                        .as_array()
                        .map(|l| {
                            l.iter()
                                .filter_map(|x| x.as_str().map(str::to_owned))
                                .collect()
                        })
                        .unwrap_or_default(),
                    project_path: proj,
                    web_url: item["web_url"].as_str().unwrap_or("").to_owned(),
                    updated_at: item["updated_at"].as_str().unwrap_or("").to_owned(),
                    provider: ForgeKind::GitLab,
                    account_id: self.account_id.clone(),
                }
            })
            .collect())
    }
}

pub struct GitHubProvider {
    pub account_id: String,
    pub base_url: String,
    pub token: String,
}

impl GitHubProvider {
    fn headers(&self) -> Vec<(&'static str, String)> {
        vec![
            ("Authorization", format!("Bearer {}", self.token)),
            ("Accept", "application/vnd.github+json".into()),
            ("X-GitHub-Api-Version", "2022-11-28".into()),
            ("User-Agent", "Vedr/0.2".into()),
        ]
    }

    fn api(&self, path: &str) -> String {
        if self.base_url.contains("github.com") && !self.base_url.contains("api.github.com") {
            format!("https://api.github.com{path}")
        } else {
            format!("{}{path}", self.base_url)
        }
    }

    fn map_pr(&self, item: &Value, default_project: &str) -> ForgeMergeRequest {
        let number = item["number"].as_u64().unwrap_or(0);
        let project_path = item["base"]["repo"]["full_name"]
            .as_str()
            .or_else(|| {
                item["repository_url"]
                    .as_str()
                    .and_then(|u| u.split("/repos/").nth(1))
            })
            .unwrap_or(default_project)
            .to_owned();
        let project_name = project_path
            .rsplit('/')
            .next()
            .unwrap_or(&project_path)
            .to_owned();
        let draft = item["draft"].as_bool().unwrap_or(false);
        let ci_raw = item["ci_state"].as_str().unwrap_or("");
        let ci_state = match ci_raw {
            "success" => CiState::Success,
            "failure" | "failed" | "error" => CiState::Failed,
            "running" | "in_progress" => CiState::Running,
            "pending" | "queued" => CiState::Pending,
            _ => CiState::None,
        };
        let mergeable_state = item["mergeable_state"].as_str().unwrap_or("clean");
        let has_conflicts =
            mergeable_state == "dirty" || item["mergeable"].as_bool() == Some(false);
        let approved = item["approved"]
            .as_bool()
            .unwrap_or(mergeable_state == "clean");

        ForgeMergeRequest {
            id: format!("gh:{project_path}#{number}"),
            number,
            reference: format!("#{number}"),
            title: item["title"].as_str().unwrap_or("").to_owned(),
            description: item["body"].as_str().unwrap_or("").to_owned(),
            state: item["state"].as_str().unwrap_or("open").to_owned(),
            draft,
            author: item["user"]["login"].as_str().unwrap_or("").to_owned(),
            assignees: string_list(&item["assignees"], "login"),
            reviewers: string_list(&item["requested_reviewers"], "login"),
            labels: item["labels"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v["name"].as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
            source_branch: item["head"]["ref"].as_str().unwrap_or("").to_owned(),
            target_branch: item["base"]["ref"].as_str().unwrap_or("main").to_owned(),
            project_path,
            project_name,
            web_url: item["html_url"].as_str().unwrap_or("").to_owned(),
            created_at: item["created_at"].as_str().unwrap_or("").to_owned(),
            updated_at: item["updated_at"].as_str().unwrap_or("").to_owned(),
            additions: item["additions"].as_u64(),
            deletions: item["deletions"].as_u64(),
            ci_state,
            ci_url: None,
            approved,
            approvals_count: if approved { 1 } else { 0 },
            mergeable: !has_conflicts && !draft,
            has_conflicts,
            provider: ForgeKind::GitHub,
            account_id: self.account_id.clone(),
            base_url: self.base_url.clone(),
        }
    }
}

impl ForgeProvider for GitHubProvider {
    fn current_user(&self) -> Result<ForgeUser, String> {
        let v = http_json("GET", &self.api("/user"), &self.headers(), None)?;
        Ok(ForgeUser {
            username: v["login"].as_str().unwrap_or("").to_owned(),
            name: v["name"].as_str().map(str::to_owned),
            email: v["email"].as_str().map(str::to_owned),
            avatar_url: v["avatar_url"].as_str().map(str::to_owned),
        })
    }

    fn search_repos(&self, query: &str) -> Result<Vec<ForgeRepo>, String> {
        let v = http_json(
            "GET",
            &self.api("/user/repos?sort=updated&per_page=50"),
            &self.headers(),
            None,
        )?;
        let Some(arr) = v.as_array() else {
            return Ok(Vec::new());
        };
        let needle = query.trim().to_ascii_lowercase();
        Ok(arr
            .iter()
            .filter(|r| {
                needle.is_empty()
                    || r["full_name"]
                        .as_str()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&needle)
            })
            .map(|r| ForgeRepo {
                id: r["id"].to_string(),
                name: r["name"].as_str().unwrap_or("").to_owned(),
                full_path: r["full_name"].as_str().unwrap_or("").to_owned(),
                description: r["description"].as_str().map(str::to_owned),
                default_branch: r["default_branch"].as_str().map(str::to_owned),
                https_url: r["clone_url"].as_str().unwrap_or("").to_owned(),
                ssh_url: r["ssh_url"].as_str().unwrap_or("").to_owned(),
                web_url: r["html_url"].as_str().unwrap_or("").to_owned(),
                private: r["private"].as_bool().unwrap_or(false),
                provider: ForgeKind::GitHub,
                account_id: self.account_id.clone(),
            })
            .collect())
    }

    fn list_merge_requests(
        &self,
        project_path: Option<&str>,
    ) -> Result<Vec<ForgeMergeRequest>, String> {
        if let Some(proj) = project_path {
            let v = http_json(
                "GET",
                &self.api(&format!("/repos/{proj}/pulls?state=open&per_page=50")),
                &self.headers(),
                None,
            )?;
            let Some(arr) = v.as_array() else {
                return Ok(Vec::new());
            };
            Ok(arr.iter().map(|item| self.map_pr(item, proj)).collect())
        } else {
            let v = http_json(
                "GET",
                &self.api("/search/issues?q=is%3Apr+is%3Aopen+involves%3A%40me&per_page=50"),
                &self.headers(),
                None,
            )?;
            let Some(arr) = v["items"].as_array() else {
                return Ok(Vec::new());
            };
            Ok(arr.iter().map(|item| self.map_pr(item, "")).collect())
        }
    }

    fn list_group_merge_requests(
        &self,
        group_path: &str,
    ) -> Result<Vec<ForgeMergeRequest>, String> {
        let org = group_path.split('/').next().unwrap_or(group_path);
        let v = http_json(
            "GET",
            &self.api(&format!(
                "/search/issues?q=is%3Apr+is%3Aopen+org%3A{}&per_page=50",
                percent_encode(org)
            )),
            &self.headers(),
            None,
        )?;
        let Some(arr) = v["items"].as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr.iter().map(|item| self.map_pr(item, "")).collect())
    }

    fn merge_request(
        &self,
        project_path: &str,
        number: u64,
        method: MergeMethod,
    ) -> Result<String, String> {
        let method_str = match method {
            MergeMethod::Merge => "merge",
            MergeMethod::Squash => "squash",
            MergeMethod::Rebase => "rebase",
        };
        let payload = serde_json::json!({ "merge_method": method_str });
        http_json(
            "PUT",
            &self.api(&format!("/repos/{project_path}/pulls/{number}/merge")),
            &self.headers(),
            Some(&payload),
        )?;
        Ok(format!(
            "Pull Request #{number} mergée sur GitHub ({method_str})."
        ))
    }

    fn create_merge_request(&self, params: &CreateMrParams) -> Result<ForgeMergeRequest, String> {
        let payload = serde_json::json!({
            "title": params.title,
            "body": params.description,
            "head": params.source_branch,
            "base": params.target_branch,
            "draft": params.draft,
        });
        let v = http_json(
            "POST",
            &self.api(&format!("/repos/{}/pulls", params.project_path)),
            &self.headers(),
            Some(&payload),
        )?;
        Ok(self.map_pr(&v, &params.project_path))
    }

    fn list_issues(&self, project_path: Option<&str>) -> Result<Vec<ForgeIssue>, String> {
        let url = if let Some(proj) = project_path {
            self.api(&format!("/repos/{proj}/issues?state=open&per_page=40"))
        } else {
            self.api("/issues?filter=assigned&state=open&per_page=40")
        };
        let v = http_json("GET", &url, &self.headers(), None)?;
        let Some(arr) = v.as_array() else {
            return Ok(Vec::new());
        };
        Ok(arr
            .iter()
            .filter(|item| item.get("pull_request").is_none())
            .map(|item| {
                let number = item["number"].as_u64().unwrap_or(0);
                let proj = item["repository"]["full_name"]
                    .as_str()
                    .unwrap_or(project_path.unwrap_or(""))
                    .to_owned();
                ForgeIssue {
                    id: format!("gh-issue:{proj}#{number}"),
                    number,
                    reference: format!("#{number}"),
                    title: item["title"].as_str().unwrap_or("").to_owned(),
                    state: item["state"].as_str().unwrap_or("open").to_owned(),
                    author: item["user"]["login"].as_str().unwrap_or("").to_owned(),
                    assignees: string_list(&item["assignees"], "login"),
                    labels: item["labels"]
                        .as_array()
                        .map(|l| {
                            l.iter()
                                .filter_map(|x| x["name"].as_str().map(str::to_owned))
                                .collect()
                        })
                        .unwrap_or_default(),
                    project_path: proj,
                    web_url: item["html_url"].as_str().unwrap_or("").to_owned(),
                    updated_at: item["updated_at"].as_str().unwrap_or("").to_owned(),
                    provider: ForgeKind::GitHub,
                    account_id: self.account_id.clone(),
                }
            })
            .collect())
    }
}

fn string_list(value: &Value, field: &str) -> Vec<String> {
    value
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item[field].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}
