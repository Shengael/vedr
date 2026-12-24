use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredIdentity {
    pub source: String,
    pub gitdir: Option<String>,
    pub name: Option<String>,
    pub email: Option<String>,
    pub signing_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityCheck {
    pub repo_path: String,
    pub effective_name: Option<String>,
    pub effective_email: Option<String>,
    pub effective_signing_key: Option<String>,
    pub expected_name: Option<String>,
    pub expected_email: Option<String>,
    pub expected_profile_id: Option<String>,
    pub expected_profile_name: Option<String>,
    pub matches: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPreview {
    pub target_file: String,
    pub auxiliary_file: Option<String>,
    pub added_snippet: String,
    pub auxiliary_content: Option<String>,
    pub already_present: bool,
}

pub fn global_gitconfig_path() -> Result<PathBuf, String> {
    if let Ok(explicit) = std::env::var("VEDR_GIT_CONFIG_GLOBAL")
        && !explicit.trim().is_empty()
    {
        return Ok(PathBuf::from(explicit));
    }
    let home = std::env::home_dir().ok_or("Répertoire personnel introuvable.")?;
    Ok(home.join(".gitconfig"))
}

pub fn ssh_config_path() -> Result<PathBuf, String> {
    if let Ok(explicit) = std::env::var("VEDR_SSH_CONFIG")
        && !explicit.trim().is_empty()
    {
        return Ok(PathBuf::from(explicit));
    }
    let home = std::env::home_dir().ok_or("Répertoire personnel introuvable.")?;
    Ok(home.join(".ssh").join("config"))
}

fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/")
        && let Some(home) = std::env::home_dir()
    {
        return home.join(rest);
    }
    PathBuf::from(raw)
}

fn parse_user_fields(content: &str) -> (Option<String>, Option<String>, Option<String>) {
    let mut in_user = false;
    let mut name = None;
    let mut email = None;
    let mut signing_key = None;
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let header = line[1..line.len() - 1].trim().to_ascii_lowercase();
            in_user = header == "user";
            continue;
        }
        if !in_user {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().trim_matches('"').to_owned();
            if val.is_empty() {
                continue;
            }
            match key.as_str() {
                "name" => name = Some(val),
                "email" => email = Some(val),
                "signingkey" => signing_key = Some(val),
                _ => {}
            }
        }
    }
    (name, email, signing_key)
}

pub fn discover_git_identities() -> Result<Vec<DiscoveredIdentity>, String> {
    let path = global_gitconfig_path()?;
    let Ok(content) = fs::read_to_string(&path) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    let (name, email, signing_key) = parse_user_fields(&content);
    if name.is_some() || email.is_some() {
        out.push(DiscoveredIdentity {
            source: path.to_string_lossy().into_owned(),
            gitdir: None,
            name,
            email,
            signing_key,
        });
    }

    // Parse [includeIf "gitdir:..."] blocks
    let mut current_gitdir: Option<String> = None;
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            current_gitdir = None;
            let header = line[1..line.len() - 1].trim();
            if header.to_ascii_lowercase().starts_with("includeif")
                && let Some(start) = header.find('"')
                && let Some(end) = header.rfind('"')
                && end > start
            {
                let cond = &header[start + 1..end];
                if let Some(dir) = cond
                    .strip_prefix("gitdir:")
                    .or_else(|| cond.strip_prefix("gitdir/i:"))
                {
                    current_gitdir = Some(dir.to_owned());
                }
            }
            continue;
        }
        if let Some(gitdir) = current_gitdir.as_ref()
            && let Some((k, v)) = line.split_once('=')
            && k.trim().eq_ignore_ascii_case("path")
        {
            let target_raw = v.trim().trim_matches('"');
            let target = if target_raw.starts_with('/') || target_raw.starts_with("~/") {
                expand_tilde(target_raw)
            } else {
                path.parent().unwrap_or(Path::new(".")).join(target_raw)
            };
            if let Ok(inc_content) = fs::read_to_string(&target) {
                let (inc_name, inc_email, inc_key) = parse_user_fields(&inc_content);
                if inc_name.is_some() || inc_email.is_some() {
                    out.push(DiscoveredIdentity {
                        source: target.to_string_lossy().into_owned(),
                        gitdir: Some(gitdir.clone()),
                        name: inc_name,
                        email: inc_email,
                        signing_key: inc_key,
                    });
                }
            }
        }
    }

    Ok(out)
}

fn git_config_get(repo_path: &Path, key: &str) -> Option<String> {
    let mut cmd = crate::platform::git();
    cmd.current_dir(repo_path)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["config", "--get", key]);
    if let Ok(global) = std::env::var("VEDR_GIT_CONFIG_GLOBAL")
        && !global.trim().is_empty()
    {
        cmd.env("GIT_CONFIG_GLOBAL", global);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let val = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!val.is_empty()).then_some(val)
}

pub fn effective_repo_identity(
    repo_path: &Path,
) -> (Option<String>, Option<String>, Option<String>) {
    (
        git_config_get(repo_path, "user.name"),
        git_config_get(repo_path, "user.email"),
        git_config_get(repo_path, "user.signingkey"),
    )
}

pub fn repo_origin_url(repo_path: &Path) -> Option<String> {
    git_config_get(repo_path, "remote.origin.url")
}

pub fn check_repo_identity(
    repo_path: &Path,
    expected_profile_id: Option<&str>,
    expected_profile_name: Option<&str>,
    expected_name: Option<&str>,
    expected_email: Option<&str>,
) -> IdentityCheck {
    let (effective_name, effective_email, effective_signing_key) =
        effective_repo_identity(repo_path);
    let exp_email = expected_email.map(str::trim).filter(|s| !s.is_empty());
    let exp_name = expected_name.map(str::trim).filter(|s| !s.is_empty());

    let (matches, reason) = match (effective_email.as_deref(), exp_email) {
        (None, _) => (
            false,
            Some("Aucun user.email Git configuré pour ce dépôt.".into()),
        ),
        (Some(eff), Some(exp)) if !eff.eq_ignore_ascii_case(exp) => (
            false,
            Some(format!(
                "L’email Git effectif ({eff}) diffère du profil attendu ({exp})."
            )),
        ),
        _ => (true, None),
    };

    IdentityCheck {
        repo_path: repo_path.to_string_lossy().into_owned(),
        effective_name,
        effective_email,
        effective_signing_key,
        expected_name: exp_name.map(str::to_owned),
        expected_email: exp_email.map(str::to_owned),
        expected_profile_id: expected_profile_id.map(str::to_owned),
        expected_profile_name: expected_profile_name.map(str::to_owned),
        matches,
        reason,
    }
}

pub fn apply_identity_to_repo(
    repo_path: &Path,
    name: &str,
    email: &str,
    signing_key: Option<&str>,
) -> Result<(), String> {
    let name = name.trim();
    let email = email.trim();
    if name.is_empty() || email.is_empty() {
        return Err("Le nom et l’email Git sont obligatoires.".into());
    }
    for (key, value) in [("user.name", name), ("user.email", email)] {
        let status = crate::platform::git()
            .current_dir(repo_path)
            .args(["config", "--local", key, value])
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("Impossible de définir {key} dans le dépôt."));
        }
    }
    if let Some(sk) = signing_key.map(str::trim).filter(|s| !s.is_empty()) {
        let _ = crate::platform::git()
            .current_dir(repo_path)
            .args(["config", "--local", "user.signingkey", sk])
            .status();
    }
    Ok(())
}

fn sanitize_slug(input: &str) -> String {
    let mut s = String::new();
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            s.push(ch.to_ascii_lowercase());
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    let trimmed = s.trim_matches('-');
    if trimmed.is_empty() {
        "profile".into()
    } else {
        trimmed.chars().take(24).collect()
    }
}

pub fn preview_include_if(
    profile_slug: &str,
    gitdir_prefix: &str,
    name: &str,
    email: &str,
    signing_key: Option<&str>,
) -> Result<ConfigPreview, String> {
    let name = name.trim();
    let email = email.trim();
    let mut prefix = gitdir_prefix.trim().to_owned();
    if prefix.is_empty() || name.is_empty() || email.is_empty() {
        return Err("Dossier parent, nom et email sont requis pour includeIf.".into());
    }
    #[cfg(windows)]
    {
        prefix = prefix.replace('\\', "/");
    }
    if !prefix.ends_with('/') {
        prefix.push('/');
    }
    let global_path = global_gitconfig_path()?;
    let slug = sanitize_slug(profile_slug);
    let aux_path = global_path
        .parent()
        .unwrap_or(Path::new("."))
        .join(format!(".gitconfig-vedr-{slug}"));

    let mut aux_content = format!("[user]\n\tname = {name}\n\temail = {email}\n");
    if let Some(sk) = signing_key.map(str::trim).filter(|s| !s.is_empty()) {
        aux_content.push_str(&format!("\tsigningkey = {sk}\n"));
    }

    let snippet = format!(
        "[includeIf \"gitdir:{prefix}\"]\n\tpath = {}\n",
        if cfg!(windows) {
            aux_path.to_string_lossy().replace('\\', "/")
        } else {
            aux_path.display().to_string()
        }
    );
    let existing = fs::read_to_string(&global_path).unwrap_or_default();
    let already_present = existing.contains(&format!("[includeIf \"gitdir:{prefix}\"]"));

    Ok(ConfigPreview {
        target_file: global_path.to_string_lossy().into_owned(),
        auxiliary_file: Some(aux_path.to_string_lossy().into_owned()),
        added_snippet: snippet,
        auxiliary_content: Some(aux_content),
        already_present,
    })
}

pub fn write_include_if(
    profile_slug: &str,
    gitdir_prefix: &str,
    name: &str,
    email: &str,
    signing_key: Option<&str>,
) -> Result<ConfigPreview, String> {
    let preview = preview_include_if(profile_slug, gitdir_prefix, name, email, signing_key)?;
    if let (Some(aux_file), Some(aux_content)) =
        (&preview.auxiliary_file, &preview.auxiliary_content)
    {
        if let Some(parent) = Path::new(aux_file).parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(aux_file, aux_content).map_err(|e| e.to_string())?;
    }
    if !preview.already_present {
        let target = PathBuf::from(&preview.target_file);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut current = fs::read_to_string(&target).unwrap_or_default();
        if !current.is_empty() && !current.ends_with('\n') {
            current.push('\n');
        }
        if !current.is_empty() {
            current.push('\n');
        }
        current.push_str(&preview.added_snippet);
        fs::write(&target, current).map_err(|e| e.to_string())?;
    }
    Ok(preview)
}

pub fn preview_ssh_config(
    host_alias: &str,
    hostname: &str,
    identity_file: &str,
) -> Result<ConfigPreview, String> {
    let alias = host_alias.trim();
    let host = hostname.trim();
    let key = identity_file.trim();
    #[cfg(windows)]
    let key = key.replace('\\', "/");
    if alias.is_empty()
        || host.is_empty()
        || key.is_empty()
        || alias.chars().any(char::is_whitespace)
        || host.chars().any(char::is_whitespace)
    {
        return Err("Alias, HostName et IdentityFile SSH valides requis.".into());
    }
    let path = ssh_config_path()?;
    let existing = fs::read_to_string(&path).unwrap_or_default();
    let already_present = existing
        .lines()
        .any(|line| line.trim() == format!("Host {alias}"));
    let snippet = format!(
        "# Added by Vedr\nHost {alias}\n  HostName {host}\n  User git\n  IdentityFile {key}\n  IdentitiesOnly yes\n"
    );
    Ok(ConfigPreview {
        target_file: path.to_string_lossy().into_owned(),
        auxiliary_file: None,
        added_snippet: snippet,
        auxiliary_content: None,
        already_present,
    })
}

pub fn apply_ssh_config(
    host_alias: &str,
    hostname: &str,
    identity_file: &str,
) -> Result<ConfigPreview, String> {
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    let preview = preview_ssh_config(host_alias, hostname, identity_file)?;
    if preview.already_present {
        return Ok(preview);
    }
    let target = PathBuf::from(&preview.target_file);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }
    let mut current = fs::read_to_string(&target).unwrap_or_default();
    if !current.is_empty() && !current.ends_with('\n') {
        current.push('\n');
    }
    if !current.is_empty() {
        current.push('\n');
    }
    current.push_str(&preview.added_snippet);
    fs::write(&target, current).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    let _ = fs::set_permissions(&target, fs::Permissions::from_mode(0o600));
    Ok(preview)
}
