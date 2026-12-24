use crate::{Repository, Result, command, rewrite, valid_id};
use serde::Serialize;
#[cfg(unix)]
use std::ffi::CString;
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use tempfile::TempDir;
use url::{Host, Url};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteOptions {
    pub(crate) remotes: Vec<Remote>,
    pub(crate) remote: Option<String>,
    pub(crate) branch: Option<String>,
    pub(crate) has_upstream: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Remote {
    pub(crate) name: String,
    pub(crate) fetch_url: Option<String>,
    pub(crate) push_url: Option<String>,
}

const INVALID_SOURCE: &str =
    "Utilisez une adresse HTTPS ou SSH sans secret, ou le chemin d’un dépôt local.";
const CHANGED_URL: &str = "La destination Git a changé ou elle n’est plus disponible. Rouvrez la fenêtre de confirmation.";

struct Endpoint<'a> {
    url: &'a str,
    protocol: &'static str,
}

fn endpoint(value: &str) -> Result<Endpoint<'_>> {
    let invalid = || INVALID_SOURCE.to_string();
    if value.is_empty() || value.starts_with('-') || value.chars().any(char::is_control) {
        return Err(invalid());
    }
    let protocol = if Path::new(value).is_absolute() {
        "file"
    } else if let Some((scheme, rest)) = value.split_once("://") {
        let url = Url::parse(value).map_err(|_| invalid())?;
        let authority = rest.split('/').next().unwrap_or_default();
        if url.query().is_some()
            || url.fragment().is_some()
            || url.password().is_some()
            || authority.contains('\\')
        {
            return Err(invalid());
        }
        match scheme {
            "https" if !url.username().is_empty() || authority.contains('@') => {
                return Err(invalid());
            }
            "https" if url.host().is_some() && !authority.is_empty() => "https",
            "http"
                if !authority.is_empty()
                    && !authority.contains('@')
                    && url.username().is_empty()
                    && loopback(&url) =>
            {
                "http"
            }
            "ssh"
                if url.host_str().is_some_and(|host| !host.starts_with('-'))
                    && url
                        .username()
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
                    && !url.username().starts_with('-') =>
            {
                "ssh"
            }
            "file" if !authority.contains('@') && url.host().is_none() => "file",
            _ => return Err(invalid()),
        }
    } else if let Some((host, path)) = value
        .split_once(':')
        .filter(|(host, _)| !host.contains('/'))
    {
        let (login, host) = host.split_once('@').unwrap_or(("", host));
        let valid_host = !host.is_empty()
            && !host.starts_with('-')
            && host
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte));
        let valid_login = !login.starts_with('-')
            && login
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte));
        if !valid_host
            || !valid_login
            || path.is_empty()
            || path.starts_with(':')
            || path.contains(['?', '#'])
        {
            return Err(invalid());
        }
        "ssh"
    } else {
        "file"
    };
    Ok(Endpoint {
        url: value,
        protocol,
    })
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    }
}

fn output(root: &Path, args: &[&str]) -> Option<String> {
    let result = command(root)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !result.status.success() {
        return None;
    }
    let value = String::from_utf8(result.stdout).ok()?;
    Some(value.strip_suffix('\n').unwrap_or(&value).to_owned())
}

fn config(root: &Path, name: &str) -> Option<String> {
    output(root, &["config", "--get", name])
}

fn remote_names(root: &Path) -> Vec<String> {
    output(root, &["remote"])
        .unwrap_or_default()
        .lines()
        .filter(|remote| !remote.starts_with('-') && !remote.chars().any(char::is_control))
        .map(str::to_owned)
        .collect()
}

pub(crate) fn remote_url(root: &Path, remote: &str, push: bool) -> Option<String> {
    let mut args = vec!["remote", "get-url", "--all"];
    if push {
        let key = format!("remote.{remote}.mirror");
        if output(root, &["config", "--bool", "--get", &key]).as_deref() == Some("true") {
            return None;
        }
        args.push("--push");
    }
    args.extend(["--", remote]);
    let url = output(root, &args)?;
    endpoint(&url).ok()?;
    Some(url)
}

// Use a unique literal alias so Git applies precisely one insteadOf rule and
// cannot interpret the validated URL as another named remote or rewrite it again.
struct Transport {
    _alias_scope: TempDir,
    alias: String,
    temporary_ref: String,
    command: Command,
}

impl Transport {
    fn new(root: &Path, endpoint: Endpoint<'_>) -> Result<Self> {
        let scope = tempfile::Builder::new()
            .prefix("vedr-transport-")
            .tempdir()
            .map_err(|_| "Impossible de préparer l’opération Git.")?;
        let id = scope
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_string();
        let alias = format!("vedr://{id}");
        let temporary_ref = format!("refs/vedr/{id}");
        let config_file = scope.path().join("transport.gitconfig");
        let config_path = config_file
            .to_str()
            .ok_or("Chemin de configuration Git illisible.")?;
        for key in ["insteadOf", "pushInsteadOf"] {
            output(
                root,
                &[
                    "config",
                    "--file",
                    config_path,
                    &format!("url.{}.{key}", endpoint.url),
                    &alias,
                ],
            )
            .ok_or("Impossible de préparer l’adresse du remote.")?;
        }
        if matches!(endpoint.protocol, "http" | "https") {
            for (key, value) in [
                ("followRedirects", "false"),
                ("sslVerify", "true"),
                ("lowSpeedLimit", "1"),
                ("lowSpeedTime", "45"),
            ] {
                output(
                    root,
                    &[
                        "config",
                        "--file",
                        config_path,
                        &format!("http.{}.{key}", endpoint.url),
                        value,
                    ],
                )
                .ok_or("Impossible de préparer l’adresse du remote.")?;
            }
        }
        let mut command = command(root);
        command
            .stdin(Stdio::null())
            .env("GIT_ALLOW_PROTOCOL", endpoint.protocol)
            .env("GIT_SSL_NO_VERIFY", "false")
            .env("GIT_GRAFT_FILE", "/dev/null")
            .env("GIT_ASKPASS", "/usr/bin/false")
            .env("SSH_ASKPASS_REQUIRE", "never")
            .env("GCM_INTERACTIVE", "never")
            .env("GIT_SSH_VARIANT", "ssh")
            .env("GIT_SSH_COMMAND", "/usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=2 -o ClearAllForwardings=yes")
            .args([
                "--no-replace-objects",
                "-c", "credential.interactive=false",
                "-c", "http.followRedirects=false",
                "-c", "http.sslVerify=true",
                "-c", "http.lowSpeedLimit=1",
                "-c", "http.lowSpeedTime=45",
                "-c", "submodule.recurse=false",
                "-c", &format!("include.path={config_path}"),
            ]);
        Ok(Self {
            _alias_scope: scope,
            alias,
            temporary_ref,
            command,
        })
    }

    fn perform(mut self, args: &[&str], tail: &[&str], action: &str) -> Result<()> {
        let result = self
            .command
            .args(args)
            .arg("--")
            .arg(&self.alias)
            .args(tail)
            .output()
            .map_err(|_| "Impossible de lancer Git.")?;
        if result.status.success() {
            return Ok(());
        }
        // Git and server messages may contain URL credentials or arbitrary
        // response text. Return fixed, actionable messages.
        let error = String::from_utf8_lossy(&result.stderr);
        let stdout = String::from_utf8_lossy(&result.stdout);
        let detail = if error.contains("non-fast-forward")
            || stdout.contains("non-fast-forward")
            || stdout.contains("(fetch first)")
        {
            "La branche distante contient des commits absents de la branche locale."
        } else if stdout.contains("(stale info)") {
            "La branche distante a changé. Faites un fetch avant de réessayer."
        } else if error.contains("couldn't find remote ref") {
            "La branche distante demandée est introuvable."
        } else if error.contains("Authentication failed")
            || error.contains("could not read")
            || error.contains("Permission denied")
            || error.contains("returned error: 401")
            || error.contains("returned error: 403")
            || error.contains("Host key verification failed")
        {
            "Vérifiez l’accès au dépôt, votre gestionnaire d’identifiants ou votre agent SSH."
        } else {
            "Vérifiez l’adresse, vos droits d’accès et la connexion."
        };
        Err(format!("{action} a échoué. {detail}"))
    }
}

fn remote_ref(root: &Path, branch: &str) -> Result<String> {
    let full = format!("refs/heads/{branch}");
    if branch.starts_with('-')
        || branch.starts_with("refs/")
        || branch.is_empty()
        || output(root, &["check-ref-format", &full]).is_none()
    {
        return Err("Indiquez un nom de branche distante valide.".into());
    }
    Ok(full)
}

fn confirmed<'a>(root: &Path, remote: &str, url: &'a str, push: bool) -> Result<Endpoint<'a>> {
    if !remote_names(root).iter().any(|name| name == remote)
        || remote_url(root, remote, push).as_deref() != Some(url)
    {
        return Err(CHANGED_URL.into());
    }
    endpoint(url)
}

fn tracking_ref(root: &Path, remote: &str, source: &str) -> Option<String> {
    let key = format!("remote.{remote}.fetch");
    let values = output(root, &["config", "--null", "--get-all", &key])?;
    let refspecs = values.split_terminator('\0');
    if refspecs
        .clone()
        .filter_map(|spec| spec.strip_prefix('^'))
        .any(|pattern| matched_ref(pattern, source).is_some())
    {
        return None;
    }
    let prefix = format!("refs/remotes/{remote}/");
    refspecs
        .filter_map(|spec| {
            let (pattern, destination) = spec.trim_start_matches('+').split_once(':')?;
            let wildcard = matched_ref(pattern, source)?;
            let name = destination.replacen('*', wildcard, 1);
            (name.starts_with(&prefix)
                && name != format!("{prefix}HEAD")
                && output(root, &["check-ref-format", &name]).is_some()
                && output(root, &["symbolic-ref", "--quiet", &name]).is_none())
            .then_some(name)
        })
        .next()
}

fn matched_ref<'a>(pattern: &str, name: &'a str) -> Option<&'a str> {
    match pattern.split_once('*') {
        Some((prefix, suffix)) => name.strip_prefix(prefix)?.strip_suffix(suffix),
        None => (pattern == name).then_some(""),
    }
}

fn tracking_tip(root: &Path, reference: Option<&str>) -> Option<String> {
    output(root, &["show-ref", "--verify", "--hash", reference?])
}

fn set_tracking_tip(root: &Path, reference: &str, expected: Option<&str>, tip: &str) -> bool {
    let absent = "0".repeat(tip.len());
    output(
        root,
        &[
            "update-ref",
            "--no-deref",
            reference,
            tip,
            expected.unwrap_or(&absent),
        ],
    )
    .is_some()
}

impl Repository {
    pub(crate) fn remote_options(&self) -> Result<RemoteOptions> {
        let root = self.root();
        let remotes: Vec<_> = remote_names(root)
            .into_iter()
            .map(|name| {
                let fetch_url = remote_url(root, &name, false);
                let push_url = remote_url(root, &name, true);
                Remote {
                    name,
                    fetch_url,
                    push_url,
                }
            })
            .collect();
        let local = output(root, &["symbolic-ref", "--quiet", "HEAD"])
            .and_then(|name| name.strip_prefix("refs/heads/").map(str::to_owned));
        let configured = local.as_ref().and_then(|local| {
            let remote = config(root, &format!("branch.{local}.remote"))?;
            let merge = config(root, &format!("branch.{local}.merge"))?;
            let branch = merge.strip_prefix("refs/heads/")?.to_owned();
            remotes
                .iter()
                .any(|candidate| candidate.name == remote)
                .then_some((remote, branch))
        });
        let (remote, branch, has_upstream) = match configured {
            Some((remote, branch)) => (Some(remote), Some(branch), true),
            None => {
                let remote = remotes
                    .iter()
                    .find(|r| r.name == "origin")
                    .or_else(|| remotes.first());
                (remote.map(|r| r.name.clone()), local, false)
            }
        };
        Ok(RemoteOptions {
            remotes,
            remote,
            branch,
            has_upstream,
        })
    }

    pub(crate) fn delete_remote_branch(
        &self,
        remote: &str,
        branch: &str,
        url: &str,
        expected: &str,
    ) -> Result<String> {
        let root = self.root();
        let target = remote_ref(root, branch)?;
        let expected = valid_id(expected)?;
        let tracking = format!("refs/remotes/{remote}/{branch}");
        if remote_url(root, remote, false).as_deref() != Some(url)
            || tracking_ref(root, remote, &target).as_deref() != Some(&tracking)
            || tracking_tip(root, Some(&tracking)).as_deref() != Some(expected)
        {
            return Err("Destination ou branche modifiée. Actualisez le dépôt.".into());
        }
        let transport = Transport::new(root, confirmed(root, remote, url, true)?)?;
        transport.perform(
            &[
                "push",
                "--porcelain",
                "--no-follow-tags",
                "--no-signed",
                "--recurse-submodules=no",
                &format!("--force-with-lease={target}:{expected}"),
            ],
            &[&format!(":{target}")],
            "La suppression distante",
        )?;
        let mut message = format!("Branche distante « {remote}/{branch} » supprimée.");
        if output(
            root,
            &["update-ref", "--no-deref", "-d", &tracking, expected],
        )
        .is_none()
        {
            message.push_str(" Faites un fetch pour actualiser le suivi.");
        }
        Ok(message)
    }

    pub(crate) fn push_branch(
        &self,
        remote: &str,
        branch: &str,
        url: &str,
        set_upstream: bool,
    ) -> Result<String> {
        let root = self.root();
        let target = remote_ref(root, branch)?;
        let transport = Transport::new(root, confirmed(root, remote, url, true)?)?;
        let (local, tip) = self.rewrite_head()?;
        let tracking = tracking_ref(root, remote, &target);
        let expected = tracking_tip(root, tracking.as_deref());
        if set_upstream && tracking.is_none() {
            return Err(
                "La configuration de ce remote ne permet pas de suivre cette branche.".into(),
            );
        }
        let fetch_url = remote_url(root, remote, false);
        self.rewrite_head()?;
        transport.perform(
            &[
                "-c",
                "push.followTags=false",
                "push",
                "--porcelain",
                "--no-follow-tags",
                "--no-signed",
                "--recurse-submodules=no",
            ],
            &[&format!("{tip}:{target}")],
            "Le push",
        )?;
        let mut message = format!("Branche publiée sur {remote}/{branch}.");
        let fetch_is_current =
            fetch_url.as_deref() == Some(url) && remote_url(root, remote, false) == fetch_url;
        let updated = tracking.as_deref().is_none_or(|reference| {
            fetch_is_current
                && tracking_ref(root, remote, &target).as_deref() == Some(reference)
                && set_tracking_tip(root, reference, expected.as_deref(), &tip)
        });
        if set_upstream {
            if !updated
                || self.rewrite_head().is_err()
                || confirmed(root, remote, url, true).is_err()
                || output(
                    root,
                    &[
                        "branch",
                        &format!("--set-upstream-to={}", tracking.unwrap()),
                        "--",
                        local.strip_prefix("refs/heads/").unwrap(),
                    ],
                )
                .is_none()
            {
                if fetch_url.as_deref() != Some(url) {
                    message.push_str(" L’adresse de fetch diffère. Faites un fetch avant de configurer le suivi.");
                } else {
                    message.push_str(" Le suivi de la branche distante n’a pas pu être configuré.");
                }
            }
        } else if !updated {
            message.push_str(" La référence locale de suivi n’a pas été actualisée.");
        }
        Ok(message)
    }

    pub(crate) fn pull_branch(&self, remote: &str, branch: &str, url: &str) -> Result<String> {
        let root = self.root();
        let target = remote_ref(root, branch)?;
        let transport = Transport::new(root, confirmed(root, remote, url, false)?)?;
        let (local, before) = self.rewrite_head()?;
        rewrite::ensure_clean(root)?;
        let tracking = tracking_ref(root, remote, &target);
        let expected = tracking_tip(root, tracking.as_deref());
        let temporary = transport.temporary_ref.clone();
        let fetched = TemporaryRef {
            root,
            name: &temporary,
        };
        transport.perform(FETCH_ARGS, &[&format!("{target}:{temporary}")], "Le pull")?;
        let after = output(
            root,
            &[
                "--no-replace-objects",
                "rev-parse",
                "--verify",
                &format!("{temporary}^{{commit}}"),
            ],
        )
        .ok_or("La pointe de la branche distante est introuvable.")?;
        valid_id(&after)?;
        self.rewrite_head()?;
        confirmed(root, remote, url, false)?;
        let mut message = if after == before || ancestor(root, &after, &before) {
            "La branche locale est déjà à jour.".to_owned()
        } else if ancestor(root, &before, &after) {
            rewrite::publish(self, &local, &before, &after, "vedr: pull fast-forward")?;
            "Branche locale avancée jusqu’à la branche distante.".to_owned()
        } else {
            return Err("Les branches ont divergé. Le pull exige une avance rapide.".into());
        };
        if let Some(reference) = tracking
            && (tracking_ref(root, remote, &target).as_deref() != Some(&reference)
                || !set_tracking_tip(root, &reference, expected.as_deref(), &after))
        {
            message.push_str(" La référence locale de suivi n’a pas été actualisée.");
        }
        drop(fetched);
        Ok(message)
    }
}

fn ancestor(root: &Path, before: &str, after: &str) -> bool {
    command(root)
        .env("GIT_GRAFT_FILE", "/dev/null")
        .args([
            "--no-replace-objects",
            "merge-base",
            "--is-ancestor",
            before,
            after,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

const FETCH_ARGS: &[&str] = &[
    "fetch",
    "--atomic",
    "--no-all",
    "--no-tags",
    "--no-prune",
    "--no-prune-tags",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--refmap=",
    "--no-auto-maintenance",
    "--no-write-commit-graph",
];

struct TemporaryRef<'a> {
    root: &'a Path,
    name: &'a str,
}

impl Drop for TemporaryRef<'_> {
    fn drop(&mut self) {
        let _ = output(self.root, &["update-ref", "--no-deref", "-d", self.name]);
    }
}

pub(crate) fn fetch(root: &Path, remote: &str, refspecs: &[&str]) -> Result<()> {
    let url = remote_url(root, remote, false).ok_or("Le remote a une adresse indisponible.")?;
    Transport::new(root, endpoint(&url)?)?.perform(FETCH_ARGS, refspecs, "Le fetch")
}

#[allow(dead_code)]
pub(crate) fn clone_repository(source: &str, parent: &Path, name: &str) -> Result<PathBuf> {
    clone_repository_with_options(source, parent, name, &CloneOptions::default(), &[])
}

#[derive(Debug, Default, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneOptions {
    #[serde(default)]
    pub depth: Option<u32>,
    #[serde(default)]
    pub sparse: bool,
    #[serde(default)]
    pub sparse_paths: Vec<String>,
}

pub(crate) fn clone_repository_with_options(
    source: &str,
    parent: &Path,
    name: &str,
    options: &CloneOptions,
    auth_env: &[(String, String)],
) -> Result<PathBuf> {
    let requested = Path::new(name);
    let mut components = requested.components();
    if !matches!(components.next(), Some(Component::Normal(_)))
        || components.next().is_some()
        || requested.file_name().and_then(|part| part.to_str()) != Some(name)
        || name.eq_ignore_ascii_case(".git")
        || name.chars().any(char::is_control)
    {
        return Err("Choisissez un nom de dossier valide.".into());
    }
    let parent = parent
        .canonicalize()
        .map_err(|_| "Le dossier parent est introuvable.")?;
    if !parent.is_dir() {
        return Err("Choisissez un dossier parent.".into());
    }
    let destination = parent.join(name);
    match destination.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Err("Un fichier ou un dossier porte déjà ce nom.".into()),
    }
    let original = endpoint(source)?;
    let source = if original.protocol == "file" && !source.starts_with("file://") {
        parent
            .join(source)
            .to_str()
            .ok_or("Le chemin du dépôt est illisible.")?
            .to_owned()
    } else {
        source.to_owned()
    };
    let staging = tempfile::Builder::new()
        .prefix(".vedr-clone-")
        .tempdir_in(&parent)
        .map_err(|_| "Impossible de préparer le clonage dans ce dossier.")?;
    let isolated = |cmd: &mut Command| {
        cmd.env("GIT_CEILING_DIRECTORIES", &parent);
    };
    let mut resolver = command(staging.path());
    isolated(&mut resolver);
    let resolved = resolver
        .args(["ls-remote", "--get-url", "--", &source])
        .output()
        .ok()
        .filter(|result| result.status.success())
        .and_then(|result| String::from_utf8(result.stdout).ok())
        .ok_or(INVALID_SOURCE)?;
    let resolved = resolved.strip_suffix('\n').ok_or(INVALID_SOURCE)?;
    let mut transport = Transport::new(staging.path(), endpoint(resolved)?)?;
    isolated(&mut transport.command);
    for (k, v) in auth_env {
        transport.command.env(k, v);
    }
    transport.command.args(["-c", "core.hooksPath=/dev/null"]);
    let depth_arg = options
        .depth
        .filter(|d| *d > 0)
        .map(|d| format!("--depth={d}"));
    let mut clone_args: Vec<&str> = vec![
        "clone",
        "--no-local",
        "--no-recurse-submodules",
        "--template=",
        "--origin=origin",
    ];
    if let Some(d) = depth_arg.as_deref() {
        clone_args.push(d);
    }
    if options.sparse {
        clone_args.push("--filter=blob:none");
        clone_args.push("--sparse");
    }
    transport.perform(&clone_args, &["repository"], "Le clonage")?;
    let staged = staging.path().join("repository");
    if options.sparse && !options.sparse_paths.is_empty() {
        let mut sparse_cmd = command(&staged);
        sparse_cmd.args(["sparse-checkout", "set", "--"]);
        for p in &options.sparse_paths {
            let trimmed = p.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('-') {
                sparse_cmd.arg(trimmed);
            }
        }
        let _ = sparse_cmd.output();
    }
    output(&staged, &["remote", "set-url", "origin", &source])
        .ok_or("Impossible de configurer l’adresse du clone.")?;
    Repository::open(&staged)?.info()?;
    rename_exclusive(&staged, &destination).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "Un fichier ou un dossier porte déjà ce nom."
        } else {
            "Impossible de créer le dossier de destination."
        }
    })?;
    Ok(destination)
}

#[cfg(windows)]
fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    // Windows refuses to replace an existing directory with a directory.
    std::fs::rename(from, to)
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // The exclusive variant prevents replacing an existing empty directory
    // even if it is created by another process during the clone.
    #[cfg(target_os = "macos")]
    // SAFETY: both paths are live, nul-terminated C strings.
    let status = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    #[cfg(target_os = "linux")]
    // SAFETY: renameat2 receives live C strings and valid directory/flag arguments.
    let status = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if status == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}
