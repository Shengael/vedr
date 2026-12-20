use super::{WipArea, WipFile, Worktree};
use crate::{Repository, Result, command, decode_path, run, run_command, text, valid_id};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

const STALE: &str = "Le diff a changé. Vérifiez le diff actualisé avant de réessayer.";
const UNSUPPORTED: &str =
    "La sélection partielle est réservée aux modifications de fichiers texte ordinaires.";
const INVALID: &str = "Cette sélection ne correspond pas à une modification du diff.";

impl Repository {
    pub(crate) fn update_index_selection(
        &self,
        area: WipArea,
        key: &str,
        expected_patch: &str,
        hunk_index: usize,
        line_index: Option<usize>,
    ) -> Result<Vec<WipFile>> {
        let wip = Worktree::new(self)?;
        let head = self.check_worktree_head()?;
        let relative = decode_path(key)?;
        let path = Path::new(&relative);
        let index = IndexLock::acquire(&self.root)?;
        let status = wip.status()?;
        let entry = status
            .iter()
            .find(|entry| entry.area == area && entry.file.key == key)
            .ok_or(STALE)?;
        if !matches!(
            (area, entry.file.status.as_str()),
            (WipArea::Staged | WipArea::Unstaged, "M" | "A" | "D") | (WipArea::Untracked, "A")
        ) {
            return Err(UNSUPPORTED.into());
        }

        let patch = self.worktree_patch_bytes(area, None, false, key, None)?;
        if text(&patch) != expected_patch {
            return Err(STALE.into());
        }
        let selection = Selection::parse(&patch, hunk_index)?;
        let unstaging = area == WipArea::Staged;
        let (source, target) = if unstaging {
            (selection.new, selection.old)
        } else {
            check_filter(&self.root, path)?;
            (selection.old, selection.new)
        };
        let original = match source {
            Some(id) => run(&self.root, &["cat-file", "blob", id], &[])?,
            None => Vec::new(),
        };
        let content = selection.apply(&original, unstaging, line_index)?;
        let entry = if content.is_empty() && target.is_none() {
            None
        } else {
            if source.is_none() {
                self.check_index_path(
                    path.as_os_str(),
                    if unstaging { head.as_deref() } else { None },
                    &status,
                )?;
                check_absent_index_path(&self.root, path)?;
            }
            // Git diff has already applied built-in conversions to worktree lines.
            let oid = text(&run(
                &self.root,
                &["hash-object", "-w", "--stdin", "--no-filters"],
                &content,
            )?);
            Some(valid_id(oid.trim())?.to_owned())
        };
        self.check_worktree_head()?;
        if self.worktree_patch_bytes(area, None, false, key, None)? != patch {
            return Err(STALE.into());
        }
        let mode =
            if area == WipArea::Untracked && git_config_is(&self.root, "core.fileMode", false)? {
                "100644"
            } else {
                selection.mode
            };
        index.update(&self.root, path, mode, entry.as_deref())?;
        wip.status()
    }
}

fn check_filter(root: &Path, path: &Path) -> Result<()> {
    let mut cmd = command(root);
    cmd.args(["check-attr", "-z", "filter", "--"]).arg(path);
    let output = run_command(cmd, &[])?;
    let value = output.split(|byte| *byte == 0).nth(2);
    if !matches!(value, Some(b"unspecified" | b"unset")) {
        return Err("Indexez le fichier entier pour appliquer son filtre Git.".into());
    }
    Ok(())
}

fn git_config_is(root: &Path, name: &str, value: bool) -> Result<bool> {
    let mut cmd = command(root);
    cmd.args(["config", "--type=bool", "--get", name]);
    let output = crate::read_git_output(cmd, &[], true)?;
    Ok(output
        == if value {
            b"true\n".as_slice()
        } else {
            b"false\n"
        })
}

fn check_absent_index_path(root: &Path, path: &Path) -> Result<()> {
    let mut cmd = command(root);
    let pathspec = if git_config_is(root, "core.ignoreCase", true)? {
        cmd.arg("--no-literal-pathspecs");
        let mut pathspec = OsString::from(":(literal,icase)");
        pathspec.push(path);
        pathspec
    } else {
        path.as_os_str().to_owned()
    };
    cmd.args(["ls-files", "--stage", "-z", "--"]).arg(pathspec);
    if !run_command(cmd, &[])?.is_empty() {
        return Err("Le chemin de ce fichier est déjà utilisé dans l’index Git.".into());
    }
    Ok(())
}

struct IndexLock {
    target: PathBuf,
    lock_path: PathBuf,
    file: File,
    committed: bool,
}

impl IndexLock {
    fn acquire(root: &Path) -> Result<Self> {
        let raw = run(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", "index"],
            &[],
        )?;
        let path = raw
            .strip_suffix(b"\n")
            .ok_or("Chemin de l’index Git illisible.")?;
        let target = PathBuf::from(OsStr::from_bytes(path));
        let mut lock_path = target.as_os_str().to_owned();
        lock_path.push(".lock");
        let lock_path = PathBuf::from(lock_path);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
            .map_err(|error| format!("Impossible de verrouiller l’index Git. {error}"))?;
        Ok(Self {
            target,
            lock_path,
            file,
            committed: false,
        })
    }

    fn update(
        mut self,
        root: &Path,
        path: &Path,
        mode: &str,
        destination: Option<&str>,
    ) -> Result<()> {
        let parent = self
            .target
            .parent()
            .ok_or("Emplacement de l’index Git invalide.")?;
        let temp = tempfile::NamedTempFile::new_in(parent)
            .map_err(index_error)?
            .into_temp_path();
        match fs::copy(&self.target, &temp) {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                fs::remove_file(&temp).map_err(index_error)?;
            }
            Err(error) => return Err(index_error(error)),
        }
        let mut cmd = command(root);
        cmd.env("GIT_INDEX_FILE", &temp).arg("update-index");
        if let Some(oid) = destination {
            // --cacheinfo without --replace prevents file/directory collisions.
            cmd.args(["--add", "--cacheinfo", mode, oid]).arg(path);
        } else {
            cmd.args(["--force-remove", "--"]).arg(path);
        }
        run_command(cmd, &[])?;

        let mut updated = File::open(&temp).map_err(index_error)?;
        self.file
            .set_permissions(updated.metadata().map_err(index_error)?.permissions())
            .map_err(index_error)?;
        io::copy(&mut updated, &mut self.file).map_err(index_error)?;
        fs::rename(&self.lock_path, &self.target).map_err(index_error)?;
        self.committed = true;
        Ok(())
    }
}

impl Drop for IndexLock {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.lock_path);
        }
    }
}

fn index_error(error: io::Error) -> String {
    format!("Impossible de mettre à jour l’index Git. {error}")
}

struct Selection<'a> {
    old: Option<&'a str>,
    new: Option<&'a str>,
    mode: &'a str,
    header: &'a [u8],
    header_index: usize,
    body: &'a [u8],
}

impl<'a> Selection<'a> {
    fn parse(patch: &'a [u8], hunk_index: usize) -> Result<Self> {
        if patch.contains(&0)
            || patch
                .split(|byte| *byte == b'\n')
                .filter(|line| line.starts_with(b"diff --git "))
                .count()
                != 1
        {
            return Err(UNSUPPORTED.into());
        }
        let mut offset = 0;
        let mut mode = None;
        let mut object_ids = None;
        let mut hunks = 0;
        for (index, line) in patch.split_inclusive(|byte| *byte == b'\n').enumerate() {
            offset += line.len();
            let header = line.strip_suffix(b"\n").unwrap_or(line);
            if let Some(ids) = header.strip_prefix(b"index ") {
                let ids = std::str::from_utf8(ids).map_err(|_| INVALID)?;
                let mut fields = ids.split_ascii_whitespace();
                let (old, new) = fields
                    .next()
                    .and_then(|ids| ids.split_once(".."))
                    .ok_or(INVALID)?;
                object_ids = Some((existing_blob(old)?, existing_blob(new)?));
                mode = fields.next().or(mode);
            } else if let Some(file_mode) = header
                .strip_prefix(b"new file mode ")
                .or_else(|| header.strip_prefix(b"deleted file mode "))
            {
                mode = std::str::from_utf8(file_mode).ok();
            } else if header.starts_with(b"old mode ") || header.starts_with(b"new mode ") {
                return Err(UNSUPPORTED.into());
            } else if header.starts_with(b"@@ ") {
                if hunks == hunk_index {
                    let (old, new) = object_ids.ok_or(INVALID)?;
                    let mode = mode
                        .filter(|mode| matches!(*mode, "100644" | "100755"))
                        .ok_or(UNSUPPORTED)?;
                    return Ok(Self {
                        old,
                        new,
                        mode,
                        header,
                        header_index: index,
                        body: &patch[offset..],
                    });
                }
                hunks += 1;
            }
        }
        Err(INVALID.into())
    }

    fn apply(&self, original: &[u8], reverse: bool, line_index: Option<usize>) -> Result<Vec<u8>> {
        let header = std::str::from_utf8(self.header).map_err(|_| INVALID)?;
        let mut coordinates = header.split_ascii_whitespace().skip(1);
        let (old_start, old_count) = range(coordinates.next(), '-')?;
        let (new_start, new_count) = range(coordinates.next(), '+')?;
        let (start, count) = if reverse {
            (new_start, new_count)
        } else {
            (old_start, old_count)
        };
        let start = if count == 0 {
            start
        } else {
            start.checked_sub(1).ok_or(INVALID)?
        };
        let mut offset = 0;
        for line in original.split_inclusive(|byte| *byte == b'\n').take(start) {
            offset += line.len();
        }
        let mut result = original[..offset].to_vec();
        let mut cursor = &original[offset..];
        let mut saw_selection = false;
        let mut source_lines = 0;

        let mut lines = self
            .body
            .split_inclusive(|byte| *byte == b'\n')
            .enumerate()
            .peekable();
        while let Some((index, line)) = lines.next() {
            let Some((&kind, mut content)) = line.split_first() else {
                break;
            };
            if !matches!(kind, b' ' | b'-' | b'+') {
                break;
            }
            if lines
                .peek()
                .is_some_and(|(_, next)| *next == b"\\ No newline at end of file\n")
            {
                lines.next();
                content = content.strip_suffix(b"\n").ok_or(INVALID)?;
            }
            let selected =
                kind != b' ' && line_index.is_none_or(|line| line == self.header_index + 1 + index);
            saw_selection |= selected;
            let source = kind != if reverse { b'-' } else { b'+' };
            let keep = kind == b' ' || (source != selected);
            if source {
                source_lines += 1;
                cursor = cursor.strip_prefix(content).ok_or(STALE)?;
            }
            if keep {
                append_lines(&mut result, content)?;
            }
        }
        if !saw_selection || source_lines != count {
            return Err(INVALID.into());
        }
        append_lines(&mut result, cursor)?;
        Ok(result)
    }
}

fn existing_blob(id: &str) -> Result<Option<&str>> {
    let id = valid_id(id)?;
    Ok(id.bytes().any(|byte| byte != b'0').then_some(id))
}

fn range(range: Option<&str>, sign: char) -> Result<(usize, usize)> {
    let range = range
        .and_then(|range| range.strip_prefix(sign))
        .ok_or(INVALID)?;
    let (start, count) = range.split_once(',').unwrap_or((range, "1"));
    Ok((
        start.parse().map_err(|_| INVALID)?,
        count.parse().map_err(|_| INVALID)?,
    ))
}

fn append_lines(content: &mut Vec<u8>, lines: &[u8]) -> Result<()> {
    if !lines.is_empty() && content.last().is_some_and(|last| *last != b'\n') {
        return Err("Cette sélection laisserait une ligne sans saut final avant une autre ligne. Sélectionnez le bloc entier.".into());
    }
    content.extend_from_slice(lines);
    Ok(())
}
