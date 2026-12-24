use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;

pub mod activity;
pub mod advanced_git;
pub mod branch_ops;
pub mod conflicts;
pub mod forge;
pub mod identity;
pub mod keychain;
pub mod launchpad;
mod network;
pub mod oauth;
mod persistence;
pub mod platform;
pub mod profiles;
mod rewrite;
pub mod session;
pub mod settings;
pub mod stash;
pub mod terminal;
pub mod workspace;
pub mod worktree;
pub mod worktree_mgmt;

// %ct is the date Git sorts by. A rebase or an amend leaves %at (author date) behind.
const LOG_FORMAT: &str = "--format=%H%x00%P%x00%an%x00%ct%x00%s";
const PAGE_LIMIT: usize = 300;
const OUTPUT_LIMIT: usize = 8 * 1024 * 1024;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub name: String,
    pub target: String,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tracking: Option<Tracking>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Tracking {
    pub upstream: String,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub id: String,
    pub parents: Vec<String>,
    pub author: String,
    pub timestamp: i64,
    pub subject: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub offset: usize,
    pub commits: Vec<Commit>,
    pub more: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub name: String,
    pub path: String,
    pub head: Option<String>,
    pub has_worktree: bool,
    pub is_worktree: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub main_worktree: Option<String>,
    pub branch: Option<String>,
    pub refs: Vec<Reference>,
    pub first_page: Page,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub offset: usize,
    pub commit: Commit,
}

#[derive(Debug, Serialize)]
pub struct Search {
    pub hits: Vec<SearchHit>,
    pub total: usize,
}

#[derive(Debug, Deserialize, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub key: String,
    pub old_key: Option<String>,
    pub old_path: Option<String>,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub from: Option<String>,
    pub to: String,
    pub files: Vec<ChangedFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub id: String,
    pub parents: Vec<String>,
    pub author: String,
    pub author_email: String,
    pub timestamp: i64,
    pub author_timestamp: i64,
    pub subject: String,
    pub body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub path: String,
    pub binary: bool,
    pub truncated: bool,
    pub image_data_url: Option<String>,
    pub content: String,
    pub lines: usize,
}

#[derive(Debug, Serialize)]
pub struct BlameLine {
    pub commit: String,
    pub number: usize,
    pub author: String,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct Repository {
    root: PathBuf,
    has_worktree: bool,
    head: Option<String>,
    branch: Option<String>,
    refs: Vec<Reference>,
    tips: Vec<String>,
}

impl Repository {
    pub fn open(path: &Path) -> Result<Self> {
        if !path.is_dir() {
            return Err("Choisissez le dossier d’un dépôt Git local.".into());
        }
        let (root, has_worktree) = root_for(path)?;
        let head = optional(&root, &["rev-parse", "--verify", "HEAD^{commit}"])?;
        let branch = optional(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
        let refs_out = run(
            &root,
            &[
                "for-each-ref",
                concat!(
                    "--format=%(objectname)%00%(*objectname)%00%(refname)%00%(objecttype)%00%(*objecttype)",
                    "%00%(upstream)%00%(upstream:remotename)%00%(upstream:track,nobracket)",
                ),
                "refs/heads/",
                "refs/remotes/",
                "refs/tags/",
            ],
            &[],
        )?;
        let mut tips = Vec::new();
        let mut refs = Vec::new();
        for line in refs_out
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
        {
            let fields: Vec<_> = line.split(|byte| *byte == 0).collect();
            let [
                id,
                peeled,
                name,
                kind,
                peeled_kind,
                upstream,
                remote,
                status,
            ] = fields.as_slice()
            else {
                return Err("Référence Git illisible.".into());
            };
            let name = String::from_utf8_lossy(name);
            let (label, category) = if let Some(name) = name.strip_prefix("refs/heads/") {
                (name, "branch")
            } else if let Some(name) = name.strip_prefix("refs/remotes/") {
                if name.ends_with("/HEAD") {
                    continue;
                }
                (name, "remote")
            } else {
                (name.strip_prefix("refs/tags/").unwrap_or(&name), "tag")
            };
            let id = String::from_utf8_lossy(id);
            let target = if *kind == b"commit" {
                Some(id.to_string())
            } else if *peeled_kind == b"commit" {
                Some(text(peeled))
            } else if *peeled_kind == b"tag" {
                // Nested annotated tags need a recursive peel.
                optional(
                    &root,
                    &["rev-parse", "--verify", &format!("{id}^{{commit}}")],
                )?
            } else {
                None
            };
            if let Some(target) = target {
                tips.push(target.clone());
                refs.push(Reference {
                    name: label.into(),
                    target,
                    kind: category,
                    tracking: if category == "branch" {
                        parse_tracking(upstream, remote, status)
                    } else {
                        None
                    },
                });
            }
        }
        if let Some(head) = &head {
            tips.push(head.clone());
        }
        let mut seen = HashSet::new();
        tips.retain(|tip| seen.insert(tip.clone()));
        Ok(Self {
            root,
            has_worktree,
            head,
            branch,
            refs,
            tips,
        })
    }

    pub fn info(&self) -> Result<RepoInfo> {
        let (is_worktree, main_worktree) = workspace::detect_worktree_info(&self.root);
        Ok(RepoInfo {
            name: self
                .root
                .file_name()
                .unwrap_or(self.root.as_os_str())
                .to_string_lossy()
                .into(),
            path: self.root.to_string_lossy().into(),
            head: self.head.clone(),
            has_worktree: self.has_worktree,
            is_worktree,
            main_worktree,
            branch: self.branch.clone(),
            refs: self.refs.clone(),
            first_page: self.page(0, 200)?,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn fetch_remote_branches_public(&self) -> Result<(usize, Vec<String>)> {
        self.fetch_remote_branches()
    }

    pub(crate) fn remote_options_public(&self) -> Result<network::RemoteOptions> {
        self.remote_options()
    }

    pub(crate) fn pull_branch_public(
        &self,
        remote: &str,
        branch: &str,
        url: &str,
    ) -> Result<String> {
        self.pull_branch(remote, branch, url)
    }

    fn fetch_remote_branches(&self) -> Result<(usize, Vec<String>)> {
        let remotes = run(&self.root, &["remote"], &[])?;
        let remotes = text(&remotes);
        if remotes.is_empty() {
            return Err("Aucun remote configuré pour ce dépôt.".into());
        }
        let mut updated = 0;
        let mut warnings = Vec::new();
        for remote in remotes.lines() {
            let skip = format!("remote.{remote}.skipFetchAll");
            if optional(&self.root, &["config", "--type=bool", "--get", &skip])?.as_deref()
                == Some("true")
            {
                continue;
            }
            match self.fetch_remote(remote) {
                Ok(()) => updated += 1,
                Err(error) => warnings.push(format!("{remote} : {error}")),
            }
        }
        if updated == 0 {
            return Err(if warnings.is_empty() {
                "Aucun remote disponible pour Fetch.".into()
            } else {
                warnings.join("\n\n")
            });
        }
        Ok((updated, warnings))
    }

    fn fetch_remote(&self, remote: &str) -> Result<()> {
        let key = format!("remote.{remote}.fetch");
        let configured = optional(&self.root, &["config", "--null", "--get-all", &key])?;
        let fallback = format!("+refs/heads/*:refs/remotes/{remote}/*");
        let refspecs: Vec<_> = match &configured {
            Some(values) => values
                .split('\0')
                .filter(|value| {
                    value.starts_with('^')
                        || value.split_once(':').is_some_and(|(source, target)| {
                            !source.is_empty() && target.starts_with("refs/remotes/")
                        })
                })
                .collect(),
            None => vec![&fallback],
        };
        if !refspecs.iter().any(|value| !value.starts_with('^')) {
            return Err(
                "Aucune référence distante à mettre à jour dans la configuration Git.".into(),
            );
        }
        network::fetch(&self.root, remote, &refspecs)
    }

    fn branch_worktree(&self, branch: &str) -> Result<Option<PathBuf>> {
        let listing = run(&self.root, &["worktree", "list", "--porcelain", "-z"], &[])?;
        let current = self
            .root
            .canonicalize()
            .map_err(|error| error.to_string())?;
        let branch_field = format!("branch refs/heads/{branch}");
        let fields: Vec<_> = listing.split(|byte| *byte == 0).collect();
        Ok(fields.split(|field| field.is_empty()).find_map(|record| {
            let (location, attributes) = record.split_first()?;
            if !attributes.contains(&branch_field.as_bytes())
                || attributes
                    .iter()
                    .any(|field| field.starts_with(b"prunable"))
            {
                return None;
            }
            let path =
                PathBuf::from(platform::git_path(location.strip_prefix(b"worktree ")?).ok()?)
                    .canonicalize()
                    .ok()?;
            (path != current && path.is_dir()).then_some(path)
        }))
    }

    fn switch_branch(
        &self,
        name: &str,
        remote: bool,
        reset: bool,
        new_name: Option<&str>,
    ) -> Result<()> {
        let kind = if remote { "remote" } else { "branch" };
        if name.starts_with('-')
            || name == "HEAD"
            || !self
                .refs
                .iter()
                .any(|reference| reference.kind == kind && reference.name == name)
        {
            return Err(if remote {
                "Choisissez une branche distante de ce dépôt. Lancez Fetch pour actualiser les références."
            } else {
                "Choisissez une branche locale de ce dépôt."
            }.into());
        }

        let mut args = vec![
            "switch",
            "--no-guess",
            "--no-overwrite-ignore",
            "--no-recurse-submodules",
        ];
        let remote_ref = format!("refs/remotes/{name}");
        let target = if remote {
            run(
                &self.root,
                &["show-ref", "--verify", "--quiet", &remote_ref],
                &[],
            )?;
            if let Some(new_name) = new_name {
                if new_name.is_empty()
                    || new_name.starts_with('-')
                    || new_name == "HEAD"
                    || run(
                        &self.root,
                        &["check-ref-format", &format!("refs/heads/{new_name}")],
                        &[],
                    )
                    .is_err()
                {
                    return Err("Saisissez un nom de branche Git valide.".into());
                }
                args.extend(["--create", new_name]);
            } else if let Some((_, local_name)) = name.split_once('/') {
                // Match Git's default tracking-branch name: remove the remote namespace.
                args.extend([
                    if reset { "--force-create" } else { "--create" },
                    local_name,
                ]);
            }
            args.push("--track=direct");
            &remote_ref
        } else {
            name
        };
        args.extend(["--", target]);
        run(&self.root, &args, &[])?;
        Ok(())
    }

    pub fn page(&self, offset: usize, limit: usize) -> Result<Page> {
        self.page_at(offset, limit, None)
    }

    pub fn page_at(&self, offset: usize, limit: usize, tip: Option<&str>) -> Result<Page> {
        let tips = self.history_tips(tip)?;
        let limit = limit.clamp(1, PAGE_LIMIT);
        let args = [
            format!("--skip={offset}"),
            format!("--max-count={}", limit + 1),
        ];
        let mut commits = Vec::with_capacity(limit + 1);
        self.scan(tips, &[&args[0], &args[1]], |commit| commits.push(commit))?;
        let more = commits.len() > limit;
        commits.truncate(limit);
        Ok(Page {
            offset,
            commits,
            more,
        })
    }

    pub fn search(&self, query: &str, scope: &[String]) -> Result<Search> {
        self.search_at(query, scope, None)
    }

    pub fn search_at(&self, query: &str, scope: &[String], tip: Option<&str>) -> Result<Search> {
        let tips = self.history_tips(tip)?;
        let query = query.trim().to_lowercase();
        let mut result = Search {
            hits: Vec::new(),
            total: 0,
        };
        if query.is_empty() {
            return Ok(result);
        }
        let filter = self.filter_membership(scope)?;
        let mut offset = 0;
        self.scan(tips, &[], |commit| {
            let match_scope = filter.as_ref().is_none_or(|ids| ids.contains(&commit.id));
            if match_scope
                && (commit.id.contains(&query)
                    || commit.subject.to_lowercase().contains(&query)
                    || commit.author.to_lowercase().contains(&query))
            {
                result.total += 1;
                if result.hits.len() < 200 {
                    result.hits.push(SearchHit { offset, commit });
                }
            }
            offset += 1;
        })?;
        Ok(result)
    }

    fn history_tips<'a>(&'a self, tip: Option<&'a str>) -> Result<Vec<&'a str>> {
        match tip {
            Some(id) => Ok(vec![valid_id(id)?]),
            None => Ok(self.tips.iter().map(String::as_str).collect()),
        }
    }

    pub fn filter_membership(&self, scope: &[String]) -> Result<Option<HashSet<String>>> {
        if scope.is_empty() {
            return Ok(None);
        }
        let tips = scope
            .iter()
            .map(|id| valid_id(id))
            .collect::<Result<Vec<_>>>()?;
        let input = tips.iter().map(|id| format!("{id}\n")).collect::<String>();
        let output = run(&self.root, &["rev-list", "--stdin"], input.as_bytes())?;
        Ok(Some(text(&output).lines().map(str::to_owned).collect()))
    }

    pub fn first_parent_matches(
        &self,
        tip: &str,
        candidates: &[String],
    ) -> Result<HashSet<String>> {
        let tip = valid_id(tip)?;
        let mut candidates = candidates
            .iter()
            .map(|id| valid_id(id))
            .collect::<Result<HashSet<_>>>()?;
        let mut command = command(&self.root);
        command.args(["rev-list", "--first-parent", "--stdin"]);
        let (mut child, feeder, errors) = spawn(command, format!("{tip}\n").into_bytes())?;
        let mut result = HashSet::new();
        let reader = BufReader::new(child.stdout.take().ok_or("Sortie Git indisponible.")?);
        let parsed = (|| {
            for line in reader.lines() {
                let id = line.map_err(|error| error.to_string())?;
                if candidates.remove(id.as_str()) {
                    result.insert(id);
                }
            }
            Ok(())
        })();
        if parsed.is_err() {
            let _ = child.kill();
        }
        parsed.and(finish(child, feeder, errors, false))?;
        Ok(result)
    }

    pub fn commit(&self, id: &str) -> Result<Commit> {
        let id = valid_id(id)?;
        let data = run(&self.root, &["log", "-1", "-z", LOG_FORMAT, id, "--"], &[])?;
        read_commit(&mut data.as_slice())?.ok_or_else(|| "Commit introuvable.".into())
    }

    pub fn commit_details(&self, id: &str) -> Result<CommitDetails> {
        let id = valid_id(id)?;
        let data = run(
            &self.root,
            &[
                "log",
                "-1",
                "--format=%H%x00%P%x00%an%x00%ae%x00%ct%x00%at%x00%s%x00%b",
                id,
                "--",
            ],
            &[],
        )?;
        let fields: Vec<&[u8]> = data.split(|byte| *byte == 0).collect();
        if fields.len() < 8 {
            return Err("Détails du commit illisibles.".into());
        }
        let parents = text(fields[1])
            .split_whitespace()
            .map(str::to_owned)
            .collect();
        let date = |field: &[u8]| {
            text(field)
                .parse::<i64>()
                .map_err(|_| "Horodatage Git illisible.".to_owned())
        };
        Ok(CommitDetails {
            id: text(fields[0]),
            parents,
            author: text(fields[2]),
            author_email: text(fields[3]),
            timestamp: date(fields[4])?,
            author_timestamp: date(fields[5])?,
            subject: text(fields[6]),
            body: String::from_utf8_lossy(fields[7]).trim().to_owned(),
        })
    }

    pub fn tree_files(&self, rev: &str) -> Result<Vec<ChangedFile>> {
        let rev = valid_id(rev)?;
        let data = run(
            &self.root,
            &["ls-tree", "-r", "--name-only", "-z", rev],
            &[],
        )?;
        let mut files = Vec::new();
        for entry in data
            .split(|byte| *byte == 0)
            .filter(|item| !item.is_empty())
        {
            let path = String::from_utf8_lossy(entry).into_owned();
            files.push(ChangedFile {
                path,
                key: path_key(entry),
                old_key: None,
                old_path: None,
                status: " ".into(),
            });
        }
        Ok(files)
    }

    pub fn file_content(&self, rev: Option<&str>, key: &str) -> Result<FileContent> {
        let rel = decode_path(key)?;
        let path_str = rel.to_string_lossy().into_owned();
        let bytes = if let Some(rev) = rev {
            let rev = valid_id(rev)?;
            let mut spec = OsString::from(format!("{rev}:"));
            spec.push(&rel);
            run_args(&self.root, [OsStr::new("show"), spec.as_os_str()], &[])?
        } else {
            if !self.has_worktree {
                return Err("Ce dépôt ne contient pas de copie de travail.".into());
            }
            let full = self.root.join(&rel);
            std::fs::read(&full).map_err(|e| format!("Impossible de lire {path_str} : {e}"))?
        };
        let mime = image_mime(&path_str);
        if let Some(mime) = mime {
            let image_data_url = if bytes.len() <= 4 * 1024 * 1024 {
                Some(format!("data:{mime};base64,{}", base64_encode(&bytes)))
            } else {
                None
            };
            return Ok(FileContent {
                path: path_str,
                binary: true,
                truncated: bytes.len() > 4 * 1024 * 1024,
                image_data_url,
                content: String::new(),
                lines: 0,
            });
        }
        let max_bytes = 512 * 1024;
        let truncated = bytes.len() > max_bytes;
        let slice = &bytes[..bytes.len().min(max_bytes)];
        let binary = slice.iter().take(8192).any(|b| *b == 0);
        if binary {
            return Ok(FileContent {
                path: path_str,
                binary: true,
                truncated,
                image_data_url: None,
                content: String::new(),
                lines: 0,
            });
        }
        let content = String::from_utf8_lossy(slice).into_owned();
        let lines = content.lines().count();
        Ok(FileContent {
            path: path_str,
            binary: false,
            truncated,
            image_data_url: None,
            content,
            lines,
        })
    }

    pub(crate) fn local_file(&self, key: &str) -> Result<PathBuf> {
        if !self.has_worktree {
            return Err("Ce dépôt ne contient pas de copie de travail.".into());
        }
        let rel = decode_path(key)?;
        let mut path = self.root.clone();
        for part in Path::new(&rel).iter() {
            path.push(part);
            if part.as_encoded_bytes().eq_ignore_ascii_case(b".git") || path.is_symlink() {
                return Err("Ce chemin ne désigne pas un fichier de la copie de travail.".into());
            }
        }
        if !path.is_file() {
            return Err(format!(
                "Fichier introuvable sur disque : {}",
                path.display()
            ));
        }
        Ok(path)
    }

    pub(crate) fn trash_file(&self, key: &str) -> Result<()> {
        self.check_worktree_head()?;
        let path = self.local_file(key)?;
        #[cfg(windows)]
        return trash::delete(path).map_err(|e| e.to_string());
        #[cfg(unix)]
        {
            #[cfg(target_os = "macos")]
            let mut trash = Command::new("/usr/bin/trash");
            #[cfg(target_os = "linux")]
            let mut trash = {
                let mut cmd = Command::new("/usr/bin/gio");
                cmd.arg("trash");
                cmd
            };
            let status = trash
                .arg(path)
                .status()
                .map_err(|e| format!("Corbeille indisponible : {e}"))?;
            if !status.success() {
                return Err("Impossible de déplacer le fichier dans la corbeille.".into());
            }
            Ok(())
        }
    }

    pub(crate) fn external_diff(
        &self,
        from: Option<&str>,
        to: Option<&str>,
        key: &str,
        old_key: Option<&str>,
    ) -> Result<()> {
        let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
        let snapshot = |side: &str, rev: Option<&str>, key: &str| -> Result<PathBuf> {
            let rel = decode_path(key)?;
            let dir = temp.path().join(side);
            std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
            let path = dir.join(
                Path::new(&rel)
                    .file_name()
                    .ok_or("Nom de fichier invalide.")?,
            );
            let bytes = if let Some(rev) = rev {
                let mut spec = OsString::from(format!("{}:", valid_id(rev)?));
                spec.push(rel);
                run_args(
                    &self.root,
                    [OsStr::new("cat-file"), OsStr::new("blob"), &spec],
                    &[],
                )?
            } else {
                Vec::new()
            };
            std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
            Ok(path)
        };
        let before = snapshot("avant", from, old_key.unwrap_or(key))?;
        let after = snapshot("après", to, key)?;
        if workspace::app_env() == workspace::AppEnv::Test {
            return Ok(());
        }
        // Keep both snapshots alive until the comparison window closes.
        #[cfg(target_os = "macos")]
        let code =
            Path::new("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code");
        #[cfg(not(target_os = "macos"))]
        let code = platform::editor("code");
        let mut tool = if !cfg!(target_os = "macos") || code.is_file() {
            let mut cmd = Command::new(code);
            cmd.args(["--wait", "--diff"]);
            cmd
        } else {
            Command::new("/usr/bin/opendiff")
        };
        let output = tool
            .arg(before)
            .arg(after)
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(
                "Impossible d’ouvrir le diff externe. Vérifiez VS Code ou FileMerge (Xcode)."
                    .into(),
            );
        }
        Ok(())
    }

    pub fn open_external_editor(
        &self,
        key: &str,
        line: Option<usize>,
        editor: Option<&str>,
    ) -> Result<()> {
        let full = self.local_file(key)?;
        if workspace::app_env() == workspace::AppEnv::Test {
            return Ok(());
        }
        let chosen = editor.unwrap_or("system").trim();
        let line_no = line.unwrap_or(1).max(1);
        #[cfg(not(target_os = "macos"))]
        if chosen == "finder" {
            return open::that(full.parent().ok_or("Dossier introuvable.")?)
                .map_err(|e| e.to_string());
        }
        let status = match chosen {
            #[cfg(target_os = "macos")]
            "finder" => Command::new("/usr/bin/open").arg("-R").arg(&full).status(),
            #[cfg(target_os = "macos")]
            "textedit" => Command::new("/usr/bin/open").arg("-e").arg(&full).status(),
            #[cfg(windows)]
            "textedit" => Command::new("notepad.exe").arg(&full).status(),
            #[cfg(target_os = "linux")]
            "textedit" => {
                let editor = [
                    "gnome-text-editor",
                    "gedit",
                    "kate",
                    "mousepad",
                    "xed",
                    "kwrite",
                    "code",
                ]
                .into_iter()
                .map(|name| Path::new("/usr/bin").join(name))
                .find(|path| path.is_file())
                .ok_or("Aucun éditeur de texte installé.")?;
                Command::new(editor).arg(&full).status()
            }
            #[cfg(target_os = "macos")]
            "vscode" | "code" if line.is_none() => Command::new("/usr/bin/open")
                .args(["-a", "Visual Studio Code"])
                .arg(&full)
                .status(),
            "vscode" | "code" => Command::new(platform::editor("code"))
                .arg("-g")
                .arg(format!("{}:{line_no}", full.display()))
                .status(),
            "cursor" => Command::new(platform::editor("cursor"))
                .arg("-g")
                .arg(format!("{}:{line_no}", full.display()))
                .status(),
            "zed" => Command::new("zed")
                .arg(format!("{}:{line_no}", full.display()))
                .status(),
            #[cfg(not(target_os = "macos"))]
            _ => return open::that(&full).map_err(|e| e.to_string()),
            #[cfg(target_os = "macos")]
            _ => Command::new("/usr/bin/open").arg(&full).status(),
        }
        .map_err(|e| format!("Impossible d’ouvrir l’éditeur externe ({chosen}) : {e}"))?;
        if !status.success() {
            return Err(format!(
                "L’éditeur externe ({chosen}) a renvoyé une erreur."
            ));
        }
        Ok(())
    }

    pub fn compare(&self, from: Option<&str>, to: &str) -> Result<Comparison> {
        let to = valid_id(to)?;
        let from = from.map(valid_id).transpose()?;
        let data = self.diff_command(from, to, &["--name-status", "-z"], &[])?;
        Ok(Comparison {
            from: from.map(str::to_owned),
            to: to.into(),
            files: parse_files(&data)?,
        })
    }

    pub fn patch(
        &self,
        from: Option<&str>,
        to: &str,
        key: &str,
        old_key: Option<&str>,
    ) -> Result<String> {
        self.patch_with_options(from, to, key, old_key, false, None)
    }

    pub fn patch_with_options(
        &self,
        from: Option<&str>,
        to: &str,
        key: &str,
        old_key: Option<&str>,
        ignore_whitespace: bool,
        context_lines: Option<usize>,
    ) -> Result<String> {
        let to = valid_id(to)?;
        let from = from.map(valid_id).transpose()?;
        let mut paths = vec![decode_path(key)?];
        if let Some(old) = old_key.filter(|old| *old != key) {
            paths.push(decode_path(old)?);
        }
        let unified = format!("--unified={}", context_lines.unwrap_or(3).min(5000));
        let mut opts = vec!["--patch", unified.as_str()];
        if ignore_whitespace {
            opts.push("-w");
        }
        let data = self.diff_command(from, to, &opts, &paths)?;
        Ok(text(&data))
    }

    pub fn history(&self, id: &str, key: &str) -> Result<Vec<Commit>> {
        let id = valid_id(id)?;
        let file = decode_path(key)?;
        let output = run_args(
            &self.root,
            ["log", "--follow", "-n", "200", "-z", LOG_FORMAT, id, "--"]
                .into_iter()
                .map(OsStr::new)
                .chain([file.as_os_str()]),
            &[],
        )?;
        let mut reader = output.as_slice();
        let mut commits = Vec::new();
        while let Some(commit) = read_commit(&mut reader)? {
            commits.push(commit);
        }
        Ok(commits)
    }

    pub fn blame(&self, id: &str, key: &str) -> Result<Vec<BlameLine>> {
        let id = valid_id(id)?;
        let file = decode_path(key)?;
        let output = run_args(
            &self.root,
            ["blame", "--line-porcelain", "--no-textconv", id, "--"]
                .into_iter()
                .map(OsStr::new)
                .chain([file.as_os_str()]),
            &[],
        )?;
        parse_blame(&text(&output))
    }

    fn diff_command(
        &self,
        from: Option<&str>,
        to: &str,
        options: &[&str],
        paths: &[OsString],
    ) -> Result<Vec<u8>> {
        let mut args = if from.is_some() {
            vec!["diff"]
        } else {
            vec!["diff-tree", "--root", "--no-commit-id", "-r"]
        };
        args.extend([
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-relative",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--find-renames=50%",
            "--submodule=short",
            "-l1000",
        ]);
        args.extend(options);
        args.extend(from);
        args.extend([to, "--"]);
        run_args(
            &self.root,
            args.into_iter()
                .map(OsStr::new)
                .chain(paths.iter().map(OsString::as_os_str)),
            &[],
        )
    }

    fn scan(
        &self,
        tips: Vec<&str>,
        extra: &[&str],
        mut on_commit: impl FnMut(Commit),
    ) -> Result<()> {
        if tips.is_empty() {
            return Ok(());
        }
        let mut command = command(&self.root);
        command
            .args(["log", "--date-order", "-z", LOG_FORMAT])
            .args(extra)
            .arg("--stdin");
        let (mut child, feeder, errors) = spawn(command, (tips.join("\n") + "\n").into_bytes())?;
        let mut reader = BufReader::new(child.stdout.take().ok_or("Sortie Git indisponible.")?);
        let parsed = (|| {
            while let Some(commit) = read_commit(&mut reader)? {
                on_commit(commit);
            }
            Ok(())
        })();
        if parsed.is_err() {
            let _ = child.kill();
        }
        drop(reader);
        let finished = finish(child, feeder, errors, false);
        parsed.and(finished)
    }
}

fn parse_tracking(upstream: &[u8], remote: &[u8], status: &[u8]) -> Option<Tracking> {
    if upstream.is_empty() || remote.is_empty() || remote == b"." {
        return None;
    }
    let upstream = upstream.strip_prefix(b"refs/remotes/").unwrap_or(upstream);
    let mut tracking = Tracking {
        upstream: text(upstream),
        ahead: 0,
        behind: 0,
    };
    // Git uses an empty status for matching tips and "gone" for a missing ref.
    let status = std::str::from_utf8(status).ok()?;
    for part in status.split(", ").filter(|part| !part.is_empty()) {
        if let Some(value) = part.strip_prefix("ahead ") {
            tracking.ahead = value.parse().ok()?;
        } else {
            tracking.behind = part.strip_prefix("behind ")?.parse().ok()?;
        }
    }
    Some(tracking)
}

fn root_for(path: &Path) -> Result<(PathBuf, bool)> {
    let root = run(
        path,
        &["rev-parse", "--path-format=absolute", "--show-toplevel"],
        &[],
    );
    let (bytes, has_worktree) = match root {
        Ok(root) => (root, true),
        Err(error) => {
            if optional(path, &["rev-parse", "--is-bare-repository"])?.as_deref() != Some("true") {
                return Err(format!("Impossible d’ouvrir ce dépôt. {error}"));
            }
            (run(path, &["rev-parse", "--absolute-git-dir"], &[])?, false)
        }
    };
    let root = PathBuf::from(platform::git_path(
        bytes.strip_suffix(b"\n").unwrap_or(&bytes),
    )?);
    Ok((root, has_worktree))
}

fn command(root: &Path) -> Command {
    let mut command = crate::platform::git();
    for (key, _) in std::env::vars_os() {
        if key.as_encoded_bytes().starts_with(b"GIT_") {
            command.env_remove(key);
        }
    }
    command
        .current_dir(root)
        .env("LC_ALL", "C")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "diff.external=",
            "-c",
            "log.showSignature=false",
            "-c",
            "core.commitGraph=true",
            "-c",
            "maintenance.auto=false",
        ]);
    command
}

fn optional(root: &Path, args: &[&str]) -> Result<Option<String>> {
    let output = command(root)
        .args(args)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(Some(text(&output.stdout).trim_end_matches('\n').to_owned()))
    } else {
        Ok(None)
    }
}

type Feeder = thread::JoinHandle<std::io::Result<()>>;
type ErrorReader = thread::JoinHandle<Vec<u8>>;

fn spawn(mut command: Command, input: Vec<u8>) -> Result<(Child, Feeder, ErrorReader)> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Impossible de démarrer Git. {error}"))?;
    let mut stdin = child.stdin.take().ok_or("Entrée Git indisponible.")?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or("Sortie d’erreur Git indisponible.")?;
    let feeder = thread::spawn(move || stdin.write_all(&input));
    let errors = thread::spawn(move || {
        let mut prefix = Vec::new();
        let _ = (&mut stderr).take(16_384).read_to_end(&mut prefix);
        let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        prefix
    });
    Ok((child, feeder, errors))
}

fn finish(
    mut child: Child,
    feeder: Feeder,
    errors: ErrorReader,
    allow_difference: bool,
) -> Result<()> {
    let status = child.wait().map_err(|error| error.to_string())?;
    let fed = feeder.join().map_err(|_| "Entrée Git interrompue.")?;
    let stderr = errors
        .join()
        .map_err(|_| "Lecture des erreurs Git interrompue.")?;
    if !(status.success() || (allow_difference && status.code() == Some(1) && stderr.is_empty())) {
        let message = text(&stderr);
        return Err(if message.trim().is_empty() {
            format!("Git a échoué ({status}).")
        } else {
            message.trim().into()
        });
    }
    fed.map_err(|error| error.to_string())
}

fn run(root: &Path, args: &[&str], input: &[u8]) -> Result<Vec<u8>> {
    run_args(root, args.iter().map(OsStr::new), input)
}

fn run_args<'a>(
    root: &Path,
    args: impl IntoIterator<Item = &'a OsStr>,
    input: &[u8],
) -> Result<Vec<u8>> {
    let mut cmd = command(root);
    cmd.args(args);
    run_command(cmd, input)
}

fn run_command(cmd: Command, input: &[u8]) -> Result<Vec<u8>> {
    read_git_output(cmd, input, false)
}

fn read_git_output(cmd: Command, input: &[u8], allow_difference: bool) -> Result<Vec<u8>> {
    let (mut child, feeder, errors) = spawn(cmd, input.to_vec())?;
    let mut result = Vec::new();
    let mut stdout = child.stdout.take().ok_or("Sortie Git indisponible.")?;
    let read = (&mut stdout)
        .take((OUTPUT_LIMIT + 1) as u64)
        .read_to_end(&mut result);
    if read.is_err() || result.len() > OUTPUT_LIMIT {
        let _ = child.kill();
    }
    drop(stdout);
    let finished = finish(child, feeder, errors, allow_difference);
    read.map_err(|error| error.to_string())?;
    if result.len() > OUTPUT_LIMIT {
        return Err(
            "La sortie Git dépasse 8 Mio. Choisissez un fichier ou un périmètre plus petit.".into(),
        );
    }
    finished?;
    Ok(result)
}

fn image_mime(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        Some("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".gif") {
        Some("image/gif")
    } else if lower.ends_with(".webp") {
        Some("image/webp")
    } else if lower.ends_with(".svg") {
        Some("image/svg+xml")
    } else {
        None
    }
}

pub fn network_clone_options(
    depth: Option<u32>,
    sparse: bool,
    sparse_paths: Vec<String>,
) -> network::CloneOptions {
    network::CloneOptions {
        depth,
        sparse,
        sparse_paths,
    }
}

pub(crate) fn base64_encode_public(input: &[u8]) -> String {
    base64_encode(input)
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn valid_id(id: &str) -> Result<&str> {
    if matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(id)
    } else {
        Err("Identifiant de commit Git invalide.".into())
    }
}

fn read_commit(reader: &mut impl BufRead) -> Result<Option<Commit>> {
    let mut fields = Vec::with_capacity(5);
    for position in 0..5 {
        let mut field = Vec::new();
        let read = (&mut *reader)
            .take((OUTPUT_LIMIT + 1) as u64)
            .read_until(0, &mut field)
            .map_err(|error| error.to_string())?;
        if read == 0 && position == 0 {
            return Ok(None);
        }
        if read > OUTPUT_LIMIT || (field.last() != Some(&0) && position < 4) {
            return Err("Entrée de l’historique Git incomplète ou trop grande.".into());
        }
        if field.last() == Some(&0) {
            field.pop();
        }
        fields.push(text(&field));
    }
    let [id, parents, author, timestamp, subject]: [String; 5] =
        fields.try_into().map_err(|_| "Historique Git illisible.")?;
    valid_id(&id)?;
    Ok(Some(Commit {
        id,
        parents: parents
            .split_ascii_whitespace()
            .map(str::to_owned)
            .collect(),
        author,
        timestamp: timestamp.parse().map_err(|_| "Date de commit illisible.")?,
        subject,
    }))
}

fn path_key(path: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    path.iter()
        .flat_map(|byte| {
            [
                HEX[(byte >> 4) as usize] as char,
                HEX[(byte & 15) as usize] as char,
            ]
        })
        .collect()
}

fn decode_path(key: &str) -> Result<OsString> {
    if key.is_empty() || !key.len().is_multiple_of(2) || key.len() > 32_768 {
        return Err("Chemin de fichier invalide.".into());
    }
    let bytes = key
        .as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            let hi = (pair[0] as char).to_digit(16)?;
            let lo = (pair[1] as char).to_digit(16)?;
            Some(((hi << 4) | lo) as u8)
        })
        .collect::<Option<Vec<_>>>()
        .ok_or("Chemin de fichier invalide.")?;
    if bytes.contains(&0)
        || bytes.starts_with(b"/")
        || bytes
            .split(|byte| *byte == b'/')
            .any(|part| matches!(part, b"" | b".." | b"."))
    {
        return Err("Chemin extérieur au dépôt ou invalide.".into());
    }
    #[cfg(windows)]
    if bytes.contains(&b'\\')
        || bytes.contains(&b':')
        || bytes
            .split(|b| *b == b'/')
            .any(|part| part.ends_with(b".") || part.ends_with(b" "))
    {
        return Err("Chemin Windows invalide.".into());
    }
    platform::git_path(&bytes)
}

fn parse_files(bytes: &[u8]) -> Result<Vec<ChangedFile>> {
    let mut fields = bytes
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty());
    let mut files = Vec::new();
    while let Some(status) = fields.next() {
        let first = fields.next().ok_or("Diff Git incomplet.")?;
        let renamed = matches!(status.first(), Some(b'R' | b'C'));
        let path = if renamed {
            fields.next().ok_or("Renommage Git incomplet.")?
        } else {
            first
        };
        files.push(ChangedFile {
            path: text(path),
            key: path_key(path),
            old_key: renamed.then(|| path_key(first)),
            old_path: renamed.then(|| text(first)),
            status: text(status),
        });
    }
    Ok(files)
}

fn parse_blame(output: &str) -> Result<Vec<BlameLine>> {
    let mut authors = BTreeMap::<&str, &str>::new();
    let mut header: Option<(&str, usize)> = None;
    let mut lines = Vec::new();
    for line in output.split_terminator('\n') {
        if let Some(content) = line.strip_prefix('\t') {
            let (id, number) = header.take().ok_or("Attribution Git incomplète.")?;
            lines.push(BlameLine {
                commit: id.into(),
                number,
                author: authors.get(id).copied().unwrap_or("").into(),
                content: content.into(),
            });
        } else if let Some(author) = line.strip_prefix("author ") {
            if let Some((id, _)) = header {
                authors.insert(id, author);
            }
        } else {
            let mut fields = line.split_ascii_whitespace();
            if let Some(id) = fields.next().filter(|id| valid_id(id).is_ok()) {
                let number = fields
                    .nth(1)
                    .and_then(|field| field.parse().ok())
                    .ok_or("Ligne Git illisible.")?;
                header = Some((id, number));
            }
        }
    }
    Ok(lines)
}

fn git_dir_for(root: &Path) -> Result<PathBuf> {
    let (entry, stdout) = activity::run_git_logged(
        root,
        &["rev-parse", "--path-format=absolute", "--git-dir"],
        &[],
    )?;
    if !entry.ok {
        return Err(entry.stderr);
    }
    Ok(PathBuf::from(String::from_utf8_lossy(&stdout).trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_commits_and_clones_a_repository_with_spaces_and_unicode() {
        use crate::worktree::WipArea;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("dépôt test");
        std::fs::create_dir(&root).unwrap();
        for args in [
            &["init", "--quiet", "-b", "main"][..],
            &["config", "user.name", "Vedr Test"],
            &["config", "user.email", "test@example.invalid"],
            &["config", "commit.gpgsign", "false"],
            &["config", "core.hooksPath", ".no-hooks"],
        ] {
            run(&root, args, &[]).unwrap();
        }
        let repo = Repository::open(&root).unwrap();
        std::fs::write(root.join("été 2026.txt"), b"Vedr\n").unwrap();
        let entry = repo.worktree().unwrap().pop().unwrap();
        assert_eq!(entry.area, WipArea::Untracked);
        let staged = repo.update_index_file(entry.area, &entry.file.key).unwrap();
        assert_eq!(staged[0].area, WipArea::Staged);
        repo.commit_index("Premier commit").unwrap();
        let cloned =
            network::clone_repository(root.to_str().unwrap(), temp.path(), "clone test").unwrap();
        assert_eq!(
            std::fs::read_to_string(cloned.join("été 2026.txt"))
                .unwrap()
                .trim(),
            "Vedr"
        );
        assert_eq!(
            Repository::open(&cloned)
                .unwrap()
                .info()
                .unwrap()
                .branch
                .as_deref(),
            Some("main")
        );
        assert!(
            network::clone_repository(root.to_str().unwrap(), temp.path(), "clone test").is_err()
        );
    }

    #[test]
    fn rejects_options_revision_syntax_and_paths_outside_repository() {
        for input in ["HEAD", "--all", "HEAD~2", &"g".repeat(40)] {
            assert!(valid_id(input).is_err());
        }
        for path in [
            b"../outside".as_slice(),
            b"/root",
            b"a/../b",
            b"a/./b",
            b"x\0y",
        ] {
            assert!(decode_path(&path_key(path)).is_err());
        }
        let unusual = b"- file\t\xff.txt";
        #[cfg(windows)]
        for path in [
            unusual.as_slice(),
            b"..\\outside",
            b"C:/outside",
            b"file:stream",
            b".git./config",
        ] {
            assert!(decode_path(&path_key(path)).is_err());
        }
        #[cfg(unix)]
        assert_eq!(
            decode_path(&path_key(unusual)).unwrap().as_encoded_bytes(),
            unusual
        );
    }

    #[test]
    fn parses_rename_and_binary_path_without_losing_bytes() {
        let files = parse_files(b"R100\0old\tfile\0new\nfile\0M\0odd\xff\0").unwrap();
        assert_eq!(files[0].old_path.as_deref(), Some("old\tfile"));
        assert_eq!(files[0].path, "new\nfile");
        #[cfg(windows)]
        assert!(decode_path(&files[1].key).is_err());
        #[cfg(unix)]
        assert_eq!(
            decode_path(&files[1].key).unwrap().as_encoded_bytes(),
            b"odd\xff"
        );
    }

    #[test]
    fn parses_log_with_empty_parent_and_subject() {
        let id = "a".repeat(40);
        let data = format!("{id}\0\0Camille\0-42\0");
        let commit = read_commit(&mut data.as_bytes()).unwrap().unwrap();
        assert!(commit.parents.is_empty());
        assert_eq!(commit.timestamp, -42);
        assert!(commit.subject.is_empty());
    }
}
