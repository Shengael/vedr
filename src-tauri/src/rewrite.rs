use crate::{Repository, Result, command, optional, run_command, text, valid_id};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use tempfile::TempDir;

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StepKind {
    Pick,
    Reword,
    Squash,
    Fixup,
    Drop,
}

#[derive(Deserialize)]
pub struct Step {
    pub id: String,
    pub kind: StepKind,
    pub message: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct PlannedCommit {
    id: String,
    subject: String,
    message: String,
}

#[derive(Clone)]
struct Rewrite {
    before: String,
    after: String,
    label: &'static str,
}

#[derive(Default)]
struct BranchHistory {
    undo: Vec<Rewrite>,
    redo: Vec<Rewrite>,
}

#[derive(Default)]
pub(crate) struct History(BTreeMap<String, BranchHistory>);

#[derive(Serialize, Default)]
pub(crate) struct Status {
    undo: Option<&'static str>,
    redo: Option<&'static str>,
}

pub(crate) enum Action<'a> {
    CherryPick(&'a [String]),
    Rebase {
        base: &'a str,
        onto: &'a str,
        steps: &'a [Step],
    },
    Undo,
    Redo,
}

impl History {
    pub(crate) fn status(&self, repo: &Repository) -> Status {
        let Some((branch, head)) = repo.rewrite_head().ok() else {
            return Status::default();
        };
        let Some(history) = self.0.get(&branch) else {
            return Status::default();
        };
        Status {
            undo: history
                .undo
                .last()
                .filter(|item| item.after == head)
                .map(|item| item.label),
            redo: history
                .redo
                .last()
                .filter(|item| item.before == head)
                .map(|item| item.label),
        }
    }

    pub(crate) fn apply(&mut self, repo: &Repository, action: Action<'_>) -> Result<()> {
        let (branch, before) = repo.rewrite_head()?;
        ensure_clean(repo.root())?;
        let history = self.0.entry(branch.clone()).or_default();
        let (after, label) = match action {
            Action::CherryPick(ids) => (repo.prepare_cherry_pick(&before, ids)?, "Cherry-pick"),
            Action::Rebase { base, onto, steps } => {
                (repo.prepare_rebase(base, onto, steps)?, "Rebase interactif")
            }
            Action::Undo | Action::Redo => {
                let undo = matches!(action, Action::Undo);
                let (from, to) = if undo {
                    (&mut history.undo, &mut history.redo)
                } else {
                    (&mut history.redo, &mut history.undo)
                };
                let item = from.last().ok_or("Aucune réécriture disponible.")?;
                let (expected, target, verb) = if undo {
                    (&item.after, &item.before, "Annuler")
                } else {
                    (&item.before, &item.after, "Rétablir")
                };
                if expected != &before {
                    return Err(
                        "La branche a changé depuis cette réécriture. Actualisez le dépôt.".into(),
                    );
                }
                publish(
                    repo,
                    &branch,
                    &before,
                    target,
                    &format!("{verb} {}", item.label),
                )?;
                to.push(from.pop().expect("L’entrée a été vérifiée"));
                return Ok(());
            }
        };
        if before == after {
            return Ok(());
        }
        publish(repo, &branch, &before, &after, label)?;
        if history.undo.last().is_some_and(|item| item.after != before) {
            history.undo.clear();
        }
        history.redo.clear();
        history.undo.push(Rewrite {
            before,
            after,
            label,
        });
        Ok(())
    }
}

impl Repository {
    pub(crate) fn rewrite_head(&self) -> Result<(String, String)> {
        if !self.has_worktree || self.branch.is_none() || self.head.is_none() {
            return Err("Sélectionnez une branche locale avec au moins un commit.".into());
        }
        let branch = active_branch(self.root())?;
        // Use the short name from the snapshot too, since Git disambiguates it
        // when a tag has the same name as a branch.
        let current_branch =
            optional(self.root(), &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
        let head = head_at(self.root())?;
        if self.branch != current_branch || self.head.as_ref() != Some(&head) {
            return Err("La branche ou HEAD a changé. Actualisez le dépôt.".into());
        }
        Ok((branch, head))
    }

    pub(crate) fn rebase_plan(&self, base: &str) -> Result<Vec<PlannedCommit>> {
        let (_, head) = self.rewrite_head()?;
        let base = commit_id(self.root(), base)?;
        let mut ancestry = rewrite_command(self.root());
        let status = ancestry
            .args(["merge-base", "--is-ancestor", &base, &head])
            .status()
            .map_err(|error| error.to_string())?;
        if !status.success() {
            return Err("La base doit être un ancêtre du commit courant.".into());
        }

        let range = format!("{base}..{head}");
        let merges = git(
            self.root(),
            &["rev-list", "--merges", "--max-count=1", &range],
            &[],
        )?;
        if !merges.is_empty() {
            return Err("Le rebase interactif accepte uniquement un historique linéaire.".into());
        }
        let output = git(
            self.root(),
            &[
                "log",
                "--reverse",
                "--no-notes",
                "-z",
                "--format=%H%x00%s%x00%B",
                &range,
                "--",
            ],
            &[],
        )?;
        if output.is_empty() {
            return Ok(Vec::new());
        }
        let fields: Vec<&[u8]> = output
            .strip_suffix(b"\0")
            .ok_or("Historique Git illisible.")?
            .split(|byte| *byte == 0)
            .collect();
        let (commits, remainder) = fields.as_chunks::<3>();
        if !remainder.is_empty() {
            return Err("Historique Git illisible.".into());
        }
        commits
            .iter()
            .map(|fields| {
                let id = text(fields[0]);
                valid_id(&id)?;
                Ok(PlannedCommit {
                    id,
                    subject: text(fields[1]),
                    message: text(fields[2]).trim_end_matches('\n').to_owned(),
                })
            })
            .collect()
    }

    fn prepare_cherry_pick(&self, before: &str, ids: &[String]) -> Result<String> {
        if ids.is_empty() {
            return Err("Sélectionnez au moins un commit à appliquer.".into());
        }
        let mut seen = HashSet::new();
        let mut commits = Vec::new();
        for id in ids {
            let id = commit_id(self.root(), id)?;
            if !seen.insert(id.clone()) {
                return Err("Chaque commit doit être sélectionné une seule fois.".into());
            }
            let parents = git(
                self.root(),
                &["rev-list", "--parents", "--max-count=1", &id],
                &[],
            )?;
            if text(&parents).split_ascii_whitespace().count() > 2 {
                return Err(format!(
                    "Le commit {id} est un commit de fusion. Le cherry-pick multiple accepte les commits sans fusion."
                ));
            }
            commits.push(id);
        }
        prepare(self.root(), before, |root| {
            for id in &commits {
                pick(root, id, false)?;
            }
            Ok(())
        })
    }

    fn prepare_rebase(&self, base: &str, onto: &str, steps: &[Step]) -> Result<String> {
        let plan = self.rebase_plan(base)?;
        let onto = commit_id(self.root(), onto)?;
        let mut remaining: HashSet<_> = plan.iter().map(|commit| commit.id.as_str()).collect();
        let mut has_commit = false;
        for step in steps {
            if !remaining.remove(step.id.as_str()) {
                return Err(
                    "Le plan doit contenir chaque commit de la plage une seule fois.".into(),
                );
            }
            match step.kind {
                StepKind::Pick | StepKind::Reword => has_commit = true,
                StepKind::Squash | StepKind::Fixup if !has_commit => {
                    return Err(
                        "Squash et fixup exigent un commit conservé avant cette étape.".into(),
                    );
                }
                _ => {}
            }
            if step.kind == StepKind::Reword
                && step
                    .message
                    .as_deref()
                    .is_none_or(|message| message.trim().is_empty())
            {
                return Err("Saisissez le nouveau message du commit à reformuler.".into());
            }
            if step
                .message
                .as_deref()
                .is_some_and(|message| message.contains('\0'))
            {
                return Err("Le message de commit contient un caractère NUL.".into());
            }
        }
        if !remaining.is_empty() {
            return Err("Le plan doit contenir chaque commit de la plage une seule fois.".into());
        }
        if plan.is_empty() {
            return Err("La plage de rebase ne contient aucun commit.".into());
        }

        prepare(self.root(), &onto, |root| {
            for step in steps {
                match step.kind {
                    StepKind::Drop => {}
                    StepKind::Pick => pick(root, &step.id, true)?,
                    StepKind::Reword => {
                        pick(root, &step.id, true)?;
                        amend(root, step.message.as_deref().unwrap_or_default().as_bytes())?;
                    }
                    StepKind::Squash | StepKind::Fixup => {
                        let previous = message(root, "HEAD")?;
                        let message = if step.kind == StepKind::Fixup {
                            previous
                        } else if let Some(message) = step
                            .message
                            .as_deref()
                            .filter(|message| !message.trim().is_empty())
                        {
                            message.as_bytes().to_vec()
                        } else {
                            let next = message(root, &step.id)?;
                            let mut combined = previous;
                            while combined.last() == Some(&b'\n') {
                                combined.pop();
                            }
                            combined.extend(b"\n\n");
                            combined.extend(next);
                            combined
                        };
                        git(root, &["cherry-pick", "--no-commit", &step.id], &[])
                            .map_err(|error| pick_error(root, &step.id, error))?;
                        amend(root, &message)?;
                    }
                }
            }
            Ok(())
        })
    }
}

fn commit_id(root: &Path, id: &str) -> Result<String> {
    valid_id(id)?;
    let spec = format!("{id}^{{commit}}");
    let resolved = text(&git(
        root,
        &["rev-parse", "--verify", "--end-of-options", &spec],
        &[],
    )?)
    .trim()
    .to_owned();
    if resolved != id {
        return Err("Utilisez l’identifiant complet d’un commit de ce dépôt.".into());
    }
    Ok(resolved)
}

fn active_branch(root: &Path) -> Result<String> {
    let branch = optional(root, &["symbolic-ref", "--quiet", "HEAD"])?;
    branch
        .filter(|branch| branch.starts_with("refs/heads/"))
        .ok_or_else(|| "Une branche locale doit être active.".into())
}

fn head_at(root: &Path) -> Result<String> {
    Ok(text(&git(
        root,
        &["rev-parse", "--verify", "HEAD^{commit}"],
        &[],
    )?)
    .trim()
    .into())
}

fn rewrite_command(root: &Path) -> Command {
    let mut cmd = command(root);
    cmd.env("GIT_EDITOR", "false").args([
        "--no-replace-objects",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "rerere.enabled=false",
        "-c",
        "submodule.recurse=false",
    ]);
    cmd
}

fn git(root: &Path, args: &[&str], input: &[u8]) -> Result<Vec<u8>> {
    let mut cmd = rewrite_command(root);
    cmd.args(args);
    run_command(cmd, input)
}

fn pick_error(root: &Path, id: &str, error: String) -> String {
    if let Ok(entries) = git(root, &["ls-files", "-u", "-z"], &[]) {
        let mut paths = entries
            .split(|byte| *byte == 0)
            .filter_map(|entry| {
                let tab = entry.iter().position(|byte| *byte == b'\t')?;
                Some(text(&entry[tab + 1..]))
            })
            .collect::<Vec<_>>();
        paths.dedup();
        if !paths.is_empty() {
            let files = paths
                .iter()
                .take(5)
                .map(|path| format!("« {path} »"))
                .collect::<Vec<_>>()
                .join(", ");
            let suffix = if paths.len() > 5 { ", …" } else { "" };
            return format!(
                "Conflit Git pendant l’application du commit {id} dans {files}{suffix}. La branche n’a pas changé."
            );
        }
    }
    format!("Impossible d’appliquer le commit {id}. {error}")
}

fn pick(root: &Path, id: &str, fast_forward: bool) -> Result<()> {
    let mut args = vec![
        "cherry-pick",
        "--no-gpg-sign",
        "--allow-empty",
        "--keep-redundant-commits",
    ];
    if fast_forward {
        args.push("--ff");
    }
    args.push(id);
    git(root, &args, &[]).map_err(|error| pick_error(root, id, error))?;
    Ok(())
}

fn message(root: &Path, id: &str) -> Result<Vec<u8>> {
    git(
        root,
        &["show", "-s", "--no-notes", "--format=format:%B", id],
        &[],
    )
}

fn amend(root: &Path, message: &[u8]) -> Result<()> {
    git(
        root,
        &[
            "commit",
            "--amend",
            "--no-gpg-sign",
            "--allow-empty",
            "--allow-empty-message",
            "--cleanup=verbatim",
            "-F",
            "-",
        ],
        message,
    )?;
    Ok(())
}

struct IsolatedWorktree<'a> {
    root: &'a Path,
    path: PathBuf,
    _directory: TempDir,
    registered: bool,
}

impl IsolatedWorktree<'_> {
    fn remove(&mut self) -> Result<()> {
        if self.registered {
            let mut cmd = rewrite_command(self.root);
            cmd.args(["worktree", "remove", "--force"]).arg(&self.path);
            run_command(cmd, &[])?;
            self.registered = false;
        }
        Ok(())
    }
}

impl Drop for IsolatedWorktree<'_> {
    fn drop(&mut self) {
        let _ = self.remove();
    }
}

fn prepare(root: &Path, base: &str, replay: impl FnOnce(&Path) -> Result<()>) -> Result<String> {
    let directory = tempfile::Builder::new()
        .prefix("vedr-rewrite-")
        .tempdir()
        .map_err(|error| error.to_string())?;
    let path = directory.path().join("worktree");
    let mut worktree = IsolatedWorktree {
        root,
        path,
        _directory: directory,
        registered: true,
    };
    let mut cmd = rewrite_command(root);
    cmd.args(["worktree", "add", "--detach", "--quiet"])
        .arg(&worktree.path)
        .arg(base);
    let result = run_command(cmd, &[])
        .and_then(|_| replay(&worktree.path))
        .and_then(|_| head_at(&worktree.path));
    let cleanup = worktree.remove();
    match (result, cleanup) {
        (Ok(head), Ok(())) => Ok(head),
        (Err(error), Ok(())) | (Ok(_), Err(error)) => Err(error),
        (Err(error), Err(cleanup)) => Err(format!(
            "{error}\nNettoyage de la copie temporaire : {cleanup}"
        )),
    }
}

pub(crate) fn ensure_clean(root: &Path) -> Result<()> {
    let git_dir = git(root, &["rev-parse", "--absolute-git-dir"], &[])?;
    let git_dir = PathBuf::from(crate::platform::git_path(
        git_dir.strip_suffix(b"\n").unwrap_or(&git_dir),
    )?);
    for marker in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "REBASE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_START",
    ] {
        if metadata_at(&git_dir, Path::new(marker))?.is_some() {
            return Err(
                "Une opération Git est déjà en cours. Terminez-la avant de poursuivre.".into(),
            );
        }
    }
    if optional(
        root,
        &["config", "--type=bool", "--get", "core.sparseCheckout"],
    )?
    .as_deref()
        == Some("true")
    {
        return Err("Cette opération exige une copie de travail complète.".into());
    }
    let entries = git(root, &["ls-files", "-v", "-z"], &[])?;
    if entries
        .split(|byte| *byte == 0)
        .filter_map(|entry| entry.first())
        .any(|byte| *byte == b'S' || byte.is_ascii_lowercase())
    {
        return Err(
            "Cette opération exige un index complet et des fichiers suivis vérifiables.".into(),
        );
    }
    let status = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=no",
            "--ignore-submodules=none",
        ],
        &[],
    )?;
    if !status.is_empty() {
        return Err("La branche contient des modifications. Commitez-les ou mettez-les de côté avant de poursuivre.".into());
    }
    Ok(())
}

fn nul_paths(output: Vec<u8>) -> Result<Vec<PathBuf>> {
    output
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| crate::platform::git_path(path).map(PathBuf::from))
        .collect()
}

fn collision(path: &Path) -> String {
    format!(
        "Le chemin « {} » contient ou écraserait des fichiers non suivis ou ignorés. Déplacez-les avant de réessayer.",
        path.display()
    )
}

fn protect_worktree(root: &Path, before: &str, after: &str) -> Result<()> {
    let names = |filter: &str| {
        git(
            root,
            &[
                "diff",
                "--no-renames",
                "--name-only",
                "-z",
                filter,
                before,
                after,
                "--",
            ],
            &[],
        )
        .and_then(nul_paths)
    };
    let added = names("--diff-filter=A")?;
    if added.is_empty() {
        return Ok(());
    }
    let removed: HashSet<_> = names("--diff-filter=D")?.into_iter().collect();
    // Scan without an exclude list so ignored files are also visible. Record
    // directories by inode so a differently cased alias cannot hide content.
    let mut directories = HashSet::new();
    for path in nul_paths(git(
        root,
        &["ls-files", "--others", "--directory", "-z"],
        &[],
    )?)? {
        for ancestor in path.ancestors().filter(|path| !path.as_os_str().is_empty()) {
            if let Some(_metadata) =
                metadata_at(root, ancestor)?.filter(|metadata| metadata.is_dir())
            {
                #[cfg(unix)]
                directories.insert((_metadata.dev(), _metadata.ino()));
                #[cfg(windows)]
                directories.insert(
                    root.join(ancestor)
                        .canonicalize()
                        .map_err(|e| e.to_string())?,
                );
            }
        }
    }
    for path in added {
        if let Some(metadata) = metadata_at(root, &path)? {
            #[cfg(unix)]
            let occupied = directories.contains(&(metadata.dev(), metadata.ino()));
            #[cfg(windows)]
            let occupied =
                directories.contains(&root.join(&path).canonicalize().map_err(|e| e.to_string())?);
            if !metadata.is_dir() || occupied {
                return Err(collision(&path));
            }
        }
        for parent in path
            .ancestors()
            .skip(1)
            .filter(|path| !path.as_os_str().is_empty())
        {
            if !removed.contains(parent)
                && metadata_at(root, parent)?.is_some_and(|metadata| !metadata.is_dir())
            {
                return Err(collision(parent));
            }
        }
    }
    Ok(())
}

fn metadata_at(root: &Path, path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(root.join(path)) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn publish(
    repo: &Repository,
    branch: &str,
    before: &str,
    after: &str,
    label: &str,
) -> Result<()> {
    let root = repo.root();
    // Preparing a dereferencing HEAD update locks both HEAD and its target
    // and checks the old OID. Recheck the symbolic target after taking the locks.
    let mut refs = RefTransaction::start(root, label)?;
    refs.send("start\n", "start: ok")?;
    refs.send(
        &format!("update HEAD {after} {before}\nprepare\n"),
        "prepare: ok",
    )?;
    if active_branch(root)? != branch {
        return Err("La branche active a changé. Actualisez le dépôt.".into());
    }
    ensure_clean(root)?;

    // read-tree can overwrite ignored files. Check paths explicitly before
    // asking Git to perform its guarded two-tree update.
    protect_worktree(root, before, after)?;
    let dry_run = [
        "read-tree",
        "-n",
        "-m",
        "-u",
        "--no-recurse-submodules",
        before,
        after,
    ];
    let update = [
        "read-tree",
        "-m",
        "-u",
        "--no-recurse-submodules",
        before,
        after,
    ];
    git(root, &dry_run, &[])?;
    git(root, &update, &[])?;
    if let Err(error) = refs.send("commit\n", "commit: ok") {
        drop(refs);
        let rollback = git(
            root,
            &[
                "read-tree",
                "-m",
                "-u",
                "--no-recurse-submodules",
                after,
                before,
            ],
            &[],
        );
        return Err(match rollback {
            Ok(_) => error,
            Err(rollback) => format!(
                "{error}\nImpossible de rétablir l’index et la copie de travail. {rollback}"
            ),
        });
    }
    Ok(())
}

struct RefTransaction {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    errors: ChildStderr,
}

impl RefTransaction {
    fn start(root: &Path, label: &str) -> Result<Self> {
        let mut child = rewrite_command(root)
            .args(["update-ref", "-m", label, "--stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let input = child.stdin.take().ok_or("Entrée Git indisponible.")?;
        let output = BufReader::new(child.stdout.take().ok_or("Sortie Git indisponible.")?);
        let errors = child
            .stderr
            .take()
            .ok_or("Sortie d’erreur Git indisponible.")?;
        Ok(Self {
            child,
            input: Some(input),
            output,
            errors,
        })
    }

    fn send(&mut self, commands: &str, expected: &str) -> Result<()> {
        use std::io::Read;
        self.input
            .as_mut()
            .ok_or("Entrée Git indisponible.")?
            .write_all(commands.as_bytes())
            .map_err(|error| error.to_string())?;
        let mut output = String::new();
        self.output
            .read_line(&mut output)
            .map_err(|error| error.to_string())?;
        if output.trim_end() == expected {
            return Ok(());
        }
        if output.is_empty() {
            let mut error = String::new();
            self.errors
                .read_to_string(&mut error)
                .map_err(|error| error.to_string())?;
            if !error.is_empty() {
                return Err(error.trim().into());
            }
        }
        Err("Échec de la transaction de référence Git.".into())
    }
}

impl Drop for RefTransaction {
    fn drop(&mut self) {
        // EOF asks Git to abort a transaction that has been prepared.
        drop(self.input.take());
        let _ = self.child.wait();
    }
}
