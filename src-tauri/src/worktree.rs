use crate::{
    ChangedFile, Repository, Result, command, decode_path, parse_files, path_key, read_git_output,
    run_args, run_command, text, valid_id,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{OsStr, OsString};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;
use std::process::Command;

#[path = "index_selection.rs"]
mod index_selection;

const LIST: &[&str] = &["--name-status", "-z"];
const PATCH: &[&str] = &[
    "--patch",
    "--unified=3",
    "--full-index",
    "--output-indicator-old=-",
    "--output-indicator-new=+",
    "--output-indicator-context= ",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WipArea {
    Staged,
    Unstaged,
    Untracked,
    Comparison,
}

#[derive(Debug, Serialize)]
pub struct WipFile {
    pub area: WipArea,
    #[serde(flatten)]
    pub file: ChangedFile,
}

impl Repository {
    pub fn worktree(&self) -> Result<Vec<WipFile>> {
        Worktree::new(self)?.status()
    }

    pub(crate) fn restore_worktree(&self, target: Option<(WipArea, &str)>) -> Result<Vec<WipFile>> {
        let wip = Worktree::new(self)?;
        let head = self.check_worktree_head()?;

        let files = wip.status()?;
        let from_index = target.is_some_and(|(area, _)| area == WipArea::Unstaged);
        let selected: Vec<_> = match target {
            Some((area @ (WipArea::Staged | WipArea::Unstaged), key)) => vec![
                files
                    .iter()
                    .find(|file| file.area == area && file.file.key == key)
                    .ok_or("Ce fichier a changé d’état. Rouvrez le WIP avant de le restaurer.")?,
            ],
            Some(_) => return Err("Sélectionnez un fichier suivi dans le WIP.".into()),
            None => files
                .iter()
                .filter(|file| file.area != WipArea::Untracked)
                .collect(),
        };
        if selected.iter().any(|file| file.file.status == "U") {
            return Err(
                "Résolvez les conflits Git avant de restaurer les fichiers concernés.".into(),
            );
        }

        let mut paths = BTreeSet::new();
        let mut missing_from_index = BTreeSet::new();
        for entry in selected {
            let path = decode_path(&entry.file.key)?;
            if entry.area == WipArea::Staged && entry.file.status == "D" {
                missing_from_index.insert(path.clone());
            }
            paths.insert(path);
            if entry.file.status == "R"
                && let Some(old) = &entry.file.old_key
            {
                let old = decode_path(old)?;
                if entry.area == WipArea::Staged {
                    missing_from_index.insert(old.clone());
                }
                paths.insert(old);
            }
        }
        if paths.is_empty() {
            return Ok(files);
        }
        protect_untracked(&self.root, &paths, &missing_from_index)?;

        let mut cmd = restore_command(&self.root);
        if !from_index {
            let source = self.index_base(head)?;
            cmd.arg(format!("--source={}", valid_id(&source)?))
                .arg("--staged");
        }
        // NUL-delimited input preserves arbitrary Git path bytes and avoids argv limits.
        let mut input = Vec::new();
        for path in paths {
            input.extend_from_slice(path.as_encoded_bytes());
            input.push(0);
        }
        cmd.args(["--pathspec-from-file=-", "--pathspec-file-nul"]);
        run_command(cmd, &input)?;
        wip.status()
    }

    pub(crate) fn update_index_file(&self, area: WipArea, key: &str) -> Result<Vec<WipFile>> {
        let head = self.check_worktree_head()?;
        let wip = Worktree::new(self)?;
        let files = wip.status()?;
        let file = files
            .iter()
            .find(|entry| entry.area == area && entry.file.key == key)
            .ok_or("Ce fichier a changé d’état. Rouvrez le WIP avant de réessayer.")?;
        if file.file.status == "U" {
            return Err("Résolvez le conflit Git de ce fichier avant de modifier l’index.".into());
        }
        let path = decode_path(key)?;
        let unstaging = area == WipArea::Staged;
        let mut cmd = command(&self.root);
        // A pathspec can match a replacement directory. For an exact
        // removal from the index, address only the selected entry.
        if (unstaging && file.file.status == "A") || (!unstaging && file.file.status == "D") {
            cmd.args(["update-index", "--force-remove", "--"]).arg(path);
            run_command(cmd, &[])?;
            return wip.status();
        }

        let mut paths = vec![path];
        if file.file.status == "R"
            && let Some(old) = &file.file.old_key
        {
            paths.push(decode_path(old)?);
        }
        let base = unstaging.then(|| self.index_base(head)).transpose()?;
        for path in &paths {
            self.check_index_path(path, base.as_deref(), &files)?;
        }
        if let Some(base) = base {
            cmd.args(["restore", "--staged", "--no-recurse-submodules"])
                .arg(format!("--source={base}"));
        } else {
            cmd.args(["add", "--all", "--no-ignore-errors"]);
        }
        cmd.arg("--").args(&paths);
        run_command(cmd, &[])?;
        wip.status()
    }

    pub(crate) fn commit_index(&self, message: &str) -> Result<()> {
        self.check_worktree_head()?;
        if message.trim().is_empty() {
            return Err("Saisissez un message de commit.".into());
        }
        if message.len() > 64 * 1024 || message.contains('\0') {
            return Err(
                "Ce message de commit est trop long ou contient un caractère invalide.".into(),
            );
        }
        let files = self.worktree()?;
        if files.iter().any(|entry| entry.file.status == "U") {
            return Err("Résolvez les conflits Git avant de créer un commit.".into());
        }
        if !files.iter().any(|entry| entry.area == WipArea::Staged) {
            return Err("Indexez au moins un fichier avant de créer un commit.".into());
        }
        // No pathspec, so Git commits the index and runs the configured hooks.
        let mut cmd = command(&self.root);
        cmd.args([
            "--no-literal-pathspecs",
            "commit",
            "--quiet",
            "--file=-",
            "--cleanup=verbatim",
        ]);
        run_command(cmd, message.as_bytes())?;
        Ok(())
    }

    fn index_base(&self, head: Option<String>) -> Result<String> {
        if let Some(id) = head {
            return Ok(id);
        }
        let bytes = crate::run(&self.root, &["hash-object", "-t", "tree", "--stdin"], &[])?;
        Ok(valid_id(text(&bytes).trim())?.to_owned())
    }

    fn check_index_path(&self, path: &OsStr, base: Option<&str>, files: &[WipFile]) -> Result<()> {
        let nested = "Ce chemin remplacerait un fichier ou un dossier suivi. Traitez les autres chemins concernés dans le WIP.";
        let index = run_args(
            &self.root,
            ["ls-files", "--stage", "-z", "--"]
                .map(OsStr::new)
                .into_iter()
                .chain([path]),
            &[],
        )?;
        let mut gitlink = false;
        for entry in index
            .split(|byte| *byte == 0)
            .filter(|entry| !entry.is_empty())
        {
            let (header, name) = split_git_entry(entry).ok_or("Entrée de l’index illisible.")?;
            if name != path.as_encoded_bytes() {
                return Err(nested.into());
            }
            gitlink = header.starts_with(b"160000 ");
        }
        for parent in Path::new(path)
            .ancestors()
            .skip(1)
            .filter(|p| !p.as_os_str().is_empty())
        {
            let parent_key = path_key(parent.as_os_str().as_encoded_bytes());
            if files.iter().any(|entry| {
                entry.file.key == parent_key
                    && if base.is_some() {
                        entry.area == WipArea::Staged && entry.file.status != "D"
                    } else {
                        entry.area == WipArea::Unstaged && entry.file.status == "D"
                    }
            }) {
                return Err(nested.into());
            }
        }
        if let Some(source) = base {
            let tree = run_args(
                &self.root,
                ["ls-tree", "-z", source, "--"]
                    .map(OsStr::new)
                    .into_iter()
                    .chain([path]),
                &[],
            )?;
            if tree.starts_with(b"040000 ") {
                return Err(nested.into());
            }
        } else if fs::symlink_metadata(self.root.join(path)).is_ok_and(|meta| meta.is_dir())
            && !gitlink
        {
            return Err(nested.into());
        }
        Ok(())
    }

    pub(crate) fn restore_commit_file(&self, commit: &str, key: &str) -> Result<()> {
        self.restore_snapshot_file(commit, key).map_err(|err| {
            if err.contains("stash") {
                "Ce commit ne contient pas de version restaurable de ce fichier.".into()
            } else {
                err
            }
        })
    }

    pub(crate) fn restore_snapshot_file(&self, source: &str, key: &str) -> Result<()> {
        self.check_worktree_head()?;
        let source = valid_id(source)?;
        let path = decode_path(key)?;
        let tree_entry = run_args(
            &self.root,
            ["ls-tree", "-z", source, "--"]
                .map(OsStr::new)
                .into_iter()
                .chain([path.as_os_str()]),
            &[],
        )?;
        // A pathspec can select a directory. Only a blob at the exact path is restorable.
        if !split_git_entry(&tree_entry).is_some_and(|(header, name)| {
            header.split(|byte| *byte == b' ').nth(1) == Some(b"blob")
                && name.strip_suffix(&[0]) == Some(path.as_encoded_bytes())
        }) {
            return Err("Ce stash ne contient pas de version restaurable de ce fichier.".into());
        }

        let index = run_args(
            &self.root,
            ["ls-files", "--stage", "-z", "--"]
                .map(OsStr::new)
                .into_iter()
                .chain([path.as_os_str()]),
            &[],
        )?;
        let mut missing = BTreeSet::new();
        if index.is_empty() {
            missing.insert(path.clone());
        } else if !split_git_entry(&index).is_some_and(|(header, name)| {
            header.ends_with(b" 0") && name.strip_suffix(&[0]) == Some(path.as_encoded_bytes())
        }) {
            return Err(
                "Un conflit ou un dossier suivi bloque la restauration de ce fichier.".into(),
            );
        }
        protect_untracked(&self.root, &BTreeSet::from([path.clone()]), &missing)?;
        let mut cmd = restore_command(&self.root);
        cmd.arg(format!("--source={source}"))
            .args(["--overlay", "--"])
            .arg(path);
        run_command(cmd, &[])?;
        Ok(())
    }

    pub(crate) fn check_worktree_head(&self) -> Result<Option<String>> {
        if !self.has_worktree {
            return Err("Ce dépôt ne contient pas de copie de travail.".into());
        }
        let head = crate::optional(&self.root, &["rev-parse", "--verify", "HEAD^{commit}"])?;
        let branch = crate::optional(&self.root, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
        if head != self.head || branch != self.branch {
            return Err(
                "HEAD a changé. Actualisez le dépôt avant de modifier les fichiers.".into(),
            );
        }

        Ok(head)
    }

    pub fn compare_worktree(&self, base: &str, reverse: bool) -> Result<Vec<WipFile>> {
        let base = valid_id(base)?;
        let wip = Worktree::new(self)?;
        // A path removed from the index can be recreated as an untracked file.
        // Compare its actual contents to the base blob and show it only once.
        let mut tracked: BTreeMap<_, _> = wip
            .tracked(&comparison_args(base, reverse))?
            .into_iter()
            .map(|file| (file.key.clone(), file))
            .collect();
        let status = wip.status()?;
        // Name-only diff can include stat-only changes, so confirm tracked
        // candidates against the index and the content-aware status.
        let changed: BTreeSet<_> = status
            .iter()
            .filter(|file| file.area != WipArea::Untracked)
            .flat_map(|file| {
                std::iter::once(file.file.key.as_str()).chain(file.file.old_key.as_deref())
            })
            .collect();
        if tracked.keys().any(|key| !changed.contains(key.as_str())) {
            let mut args = comparison_args(base, reverse);
            args.insert(0, "--cached");
            let cached: BTreeSet<_> = wip
                .tracked(&args)?
                .into_iter()
                .map(|file| file.key)
                .collect();
            tracked.retain(|key, _| changed.contains(key.as_str()) || cached.contains(key));
        }
        let mut files = Vec::new();
        for mut file in status
            .into_iter()
            .filter(|file| file.area == WipArea::Untracked)
            .map(|file| file.file)
        {
            if tracked.remove(&file.key).is_some() {
                let relative = decode_path(&file.key)?;
                if wip
                    .untracked_patch(&relative, Some(base), reverse)?
                    .is_empty()
                {
                    continue;
                }
                file.status = "M".into();
            } else if reverse {
                file.status = "D".into();
            }
            files.push(tag(WipArea::Untracked)(file));
        }
        files.extend(tracked.into_values().map(tag(WipArea::Comparison)));
        files.sort_by(|a, b| a.file.path.cmp(&b.file.path));
        Ok(files)
    }

    pub fn worktree_patch(
        &self,
        area: WipArea,
        base: Option<&str>,
        reverse: bool,
        key: &str,
        old_key: Option<&str>,
    ) -> Result<String> {
        self.worktree_patch_with_options(area, base, reverse, key, old_key, false, None)
    }

    // Keep the existing public call signature for consumers.
    #[allow(clippy::too_many_arguments)]
    pub fn worktree_patch_with_options(
        &self,
        area: WipArea,
        base: Option<&str>,
        reverse: bool,
        key: &str,
        old_key: Option<&str>,
        ignore_whitespace: bool,
        context_lines: Option<usize>,
    ) -> Result<String> {
        Ok(text(&self.worktree_patch_bytes_with_options(
            area,
            base,
            reverse,
            key,
            old_key,
            (ignore_whitespace, context_lines),
        )?))
    }

    fn worktree_patch_bytes(
        &self,
        area: WipArea,
        base: Option<&str>,
        reverse: bool,
        key: &str,
        old_key: Option<&str>,
    ) -> Result<Vec<u8>> {
        self.worktree_patch_bytes_with_options(area, base, reverse, key, old_key, (false, None))
    }

    fn worktree_patch_bytes_with_options(
        &self,
        area: WipArea,
        base: Option<&str>,
        reverse: bool,
        key: &str,
        old_key: Option<&str>,
        options: (bool, Option<usize>),
    ) -> Result<Vec<u8>> {
        let (ignore_whitespace, context_lines) = options;
        let base = base.map(valid_id).transpose()?;
        let relative = decode_path(key)?;
        let wip = Worktree::new(self)?;
        if area == WipArea::Untracked {
            if !wip
                .untracked(std::slice::from_ref(&relative))?
                .iter()
                .any(|entry| entry.key == key)
            {
                return Err(
                    "Ce fichier n’est plus non suivi. Rouvrez le WIP pour actualiser la liste."
                        .into(),
                );
            }
            return wip.untracked_patch(&relative, base, reverse);
        }
        let args = match area {
            WipArea::Staged => vec!["--cached"],
            WipArea::Unstaged => vec![],
            WipArea::Comparison => {
                comparison_args(base.ok_or("Commit de comparaison manquant.")?, reverse)
            }
            WipArea::Untracked => unreachable!(),
        };
        let mut paths = old_key
            .map(decode_path)
            .transpose()?
            .into_iter()
            .collect::<Vec<_>>();
        paths.push(relative);
        let unified = format!("--unified={}", context_lines.unwrap_or(3).min(5000));
        let mut patch_opts = vec![
            "--patch",
            unified.as_str(),
            "--full-index",
            "--output-indicator-old=-",
            "--output-indicator-new=+",
            "--output-indicator-context= ",
        ];
        if ignore_whitespace {
            patch_opts.push("-w");
        }
        wip.diff(&args, &patch_opts, &paths)
    }
}

fn tag(area: WipArea) -> impl Fn(ChangedFile) -> WipFile {
    move |file| WipFile { file, area }
}

fn split_git_entry(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    let tab = bytes.iter().position(|byte| *byte == b'\t')?;
    Some((&bytes[..tab], &bytes[tab + 1..]))
}

fn restore_command(root: &Path) -> Command {
    let mut cmd = command(root);
    cmd.args([
        "-c",
        "core.hooksPath=/dev/null",
        "restore",
        "--worktree",
        "--no-recurse-submodules",
    ]);
    cmd
}

pub(crate) fn protect_untracked(
    root: &Path,
    paths: &BTreeSet<OsString>,
    missing_from_index: &BTreeSet<OsString>,
) -> Result<()> {
    for path in paths {
        // Pathspec matching can miss a differently cased alias on macOS.
        match fs::symlink_metadata(root.join(path)) {
            Ok(meta) if missing_from_index.contains(path) || meta.is_dir() => {
                return Err(format!(
                    "Le chemin « {} » bloque la restauration. Déplacez le dossier ou fichier non suivi ou ignoré avant de réessayer.",
                    path.to_string_lossy()
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        for parent in Path::new(path)
            .ancestors()
            .skip(1)
            .filter(|path| !path.as_os_str().is_empty())
        {
            match fs::symlink_metadata(root.join(parent)) {
                Ok(meta) if !meta.is_dir() => {
                    return Err(format!(
                        "Le chemin « {} » bloque la restauration. Déplacez-le avant de réessayer.",
                        parent.to_string_lossy()
                    ));
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
        }
    }
    let paths: Vec<_> = paths.iter().map(OsString::as_os_str).collect();
    for batch in paths.chunks(64) {
        let bytes = run_args(
            root,
            ["ls-files", "--others", "--directory", "-z", "--"]
                .map(OsStr::new)
                .into_iter()
                .chain(batch.iter().copied()),
            &[],
        )?;
        if let Some(path) = bytes
            .split(|byte| *byte == 0)
            .next()
            .filter(|path| !path.is_empty())
        {
            return Err(format!(
                "La restauration écraserait « {} », un chemin non suivi ou ignoré. Déplacez-le avant de réessayer.",
                text(path)
            ));
        }
    }
    Ok(())
}

fn comparison_args(base: &str, reverse: bool) -> Vec<&str> {
    let mut args = vec!["--no-renames"];
    if reverse {
        args.push("-R");
    }
    args.push(base);
    args
}

struct Worktree<'a> {
    root: &'a Path,
    filters: BTreeSet<String>,
}

impl<'a> Worktree<'a> {
    fn new(repo: &'a Repository) -> Result<Self> {
        if !repo.has_worktree {
            return Err("Ce dépôt ne contient pas de copie de travail.".into());
        }
        let mut cmd = command(&repo.root);
        cmd.args([
            "config",
            "--null",
            "--name-only",
            "--get-regexp",
            r"^filter\..*\.(clean|process)$",
        ]);
        let names = read_git_output(cmd, &[], true)?;
        // Reading the WIP must never execute commands from Git filter drivers.
        let filters = text(&names)
            .split('\0')
            .filter_map(|key| key.rsplit_once('.'))
            .map(|(driver, _)| driver.to_owned())
            .collect();
        Ok(Self {
            root: &repo.root,
            filters,
        })
    }

    fn read_command(&self) -> Command {
        let mut cmd = command(self.root);
        cmd.args(["-c", "diff.autoRefreshIndex=false"]);
        for filter in &self.filters {
            cmd.args([
                "-c",
                &format!("{filter}.clean="),
                "-c",
                &format!("{filter}.process="),
                "-c",
                &format!("{filter}.required=false"),
            ]);
        }
        cmd
    }

    fn status(&self) -> Result<Vec<WipFile>> {
        let mut cmd = self.read_command();
        cmd.args([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--find-renames=50%",
            "--ignore-submodules=dirty",
        ]);
        parse_status(&run_command(cmd, &[])?)
    }

    fn diff_command(&self, no_index: bool) -> Command {
        let mut cmd = self.read_command();
        if no_index {
            // Git uses exit 1 to report differences. Avoid CRLF conversion warnings
            // on this read-only command so they cannot be mistaken for failures.
            cmd.args(["-c", "core.safecrlf=false"]);
        }
        cmd.args([
            "-c",
            "diff.suppressBlankEmpty=false",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-relative",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--submodule=short",
            "--no-indent-heuristic",
        ]);
        cmd
    }

    fn diff(&self, args: &[&str], format: &[&str], paths: &[OsString]) -> Result<Vec<u8>> {
        let mut cmd = self.diff_command(false);
        cmd.args(["--find-renames=50%", "-l1000"])
            .args(format)
            .args(args)
            .arg("--")
            .args(paths);
        run_command(cmd, &[])
    }

    fn tracked(&self, args: &[&str]) -> Result<Vec<ChangedFile>> {
        parse_files(&self.diff(args, LIST, &[])?)
    }

    fn untracked(&self, paths: &[OsString]) -> Result<Vec<ChangedFile>> {
        let bytes = run_args(
            self.root,
            ["ls-files", "--others", "--exclude-standard", "-z", "--"]
                .map(OsStr::new)
                .into_iter()
                .chain(paths.iter().map(OsString::as_os_str)),
            &[],
        )?;
        Ok(bytes
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
            .map(|path| ChangedFile {
                path: text(path),
                key: path_key(path),
                old_key: None,
                old_path: None,
                status: "A".into(),
            })
            .collect())
    }

    fn untracked_patch(
        &self,
        relative: &OsStr,
        base: Option<&str>,
        reverse: bool,
    ) -> Result<Vec<u8>> {
        let relative = Path::new(relative);
        let file = self.root.join(relative);
        let parent = file.parent().ok_or("Chemin de fichier invalide.")?;
        let root = self
            .root
            .canonicalize()
            .map_err(|error| error.to_string())?;
        let parent = parent.canonicalize().map_err(|error| error.to_string())?;
        let kind = fs::symlink_metadata(&file)
            .map_err(|error| error.to_string())?
            .file_type();
        if !parent.starts_with(root) || !(kind.is_file() || kind.is_symlink()) {
            return Err("Ce type de fichier ne peut pas être inspecté dans le WIP.".into());
        }

        let old = base
            .map(|id| self.base_blob(id, relative))
            .transpose()?
            .flatten();
        let before = old
            .as_ref()
            .map(|(_, file)| file.as_path())
            .unwrap_or_else(|| Path::new("/dev/null"));
        // Prefix with ./ to force a filesystem path, including names with a leading dash.
        let after = Path::new(".").join(relative);
        let (left, right) = if reverse {
            (after.as_path(), before)
        } else {
            (before, after.as_path())
        };
        let mut cmd = self.diff_command(true);
        cmd.arg("--no-index")
            .args(PATCH)
            .arg("--")
            .arg(left)
            .arg(right);
        read_git_output(cmd, &[], true)
    }

    fn base_blob(
        &self,
        id: &str,
        path: &Path,
    ) -> Result<Option<(tempfile::TempDir, std::path::PathBuf)>> {
        let entry = run_args(
            self.root,
            ["ls-tree", "-z", id, "--"]
                .map(OsStr::new)
                .into_iter()
                .chain([path.as_os_str()]),
            &[],
        )?;
        let Some(tab) = entry.iter().position(|byte| *byte == b'\t') else {
            return Ok(None);
        };
        if entry.get(tab + 1..) != Some(&[path.as_os_str().as_encoded_bytes(), &[0]].concat()) {
            return Ok(None);
        }
        let header = text(&entry[..tab]);
        let fields: Vec<_> = header.split_whitespace().collect();
        let [mode, "blob", id] = fields.as_slice() else {
            return Ok(None);
        };
        let bytes = crate::run(self.root, &["cat-file", "blob", valid_id(id)?], &[])?;
        let dir = tempfile::tempdir().map_err(|error| error.to_string())?;
        let old = dir
            .path()
            .join(path.file_name().ok_or("Chemin de fichier invalide.")?);
        if *mode == "120000" {
            #[cfg(windows)]
            use std::os::windows::fs::symlink_file as symlink;
            symlink(crate::platform::git_path(&bytes)?, &old).map_err(|error| error.to_string())?;
        } else {
            fs::write(&old, bytes).map_err(|error| error.to_string())?;
            #[cfg(unix)]
            if *mode == "100755" {
                fs::set_permissions(&old, fs::Permissions::from_mode(0o755))
                    .map_err(|error| error.to_string())?;
            }
        }
        Ok(Some((dir, old)))
    }
}

fn parse_status(bytes: &[u8]) -> Result<Vec<WipFile>> {
    let mut records = bytes
        .strip_suffix(&[0])
        .unwrap_or(bytes)
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        let [index, worktree, b' ', path @ ..] = record else {
            return Err("État Git illisible.".into());
        };
        let old = if matches!(index, b'R' | b'C') || matches!(worktree, b'R' | b'C') {
            Some(records.next().ok_or("Renommage Git incomplet.")?)
        } else {
            None
        };
        let file = |area, status, old: Option<&[u8]>| WipFile {
            area,
            file: ChangedFile {
                path: text(path),
                key: path_key(path),
                old_key: old.map(path_key),
                old_path: old.map(text),
                status: char::from(status).to_string(),
            },
        };
        match [*index, *worktree] {
            [b'?', b'?'] if !path.ends_with(b"/") => {
                files.push(file(WipArea::Untracked, b'A', None))
            }
            [b'?', b'?'] | [b'!', b'!'] => {}
            [b'A', b'A'] | [b'D', b'D'] | [b'U', _] | [_, b'U'] => {
                files.push(file(WipArea::Unstaged, b'U', None));
            }
            [x, y] => {
                if x != b' ' {
                    files.push(file(
                        WipArea::Staged,
                        x,
                        old.filter(|_| matches!(x, b'R' | b'C')),
                    ));
                }
                if y != b' ' {
                    files.push(file(
                        WipArea::Unstaged,
                        y,
                        old.filter(|_| matches!(y, b'R' | b'C')),
                    ));
                }
            }
        }
    }
    files.sort_by_key(|file| file.area as u8);
    Ok(files)
}
