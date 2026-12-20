use crate::worktree::protect_untracked;
use crate::{
    ChangedFile, Repository, Result, command, decode_path, run, run_args, run_command, text,
    valid_id,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStrExt;

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub id: String,
    pub selector: String,
    pub subject: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StashSource {
    Tracked,
    Untracked,
}

#[derive(Debug, Serialize)]
pub struct StashFile {
    pub source: StashSource,
    #[serde(flatten)]
    pub file: ChangedFile,
}

struct StashTrees {
    base: String,
    worktree: String,
    index: String,
    untracked: Option<String>,
}

impl Repository {
    pub fn stashes(&self) -> Result<Vec<StashEntry>> {
        let bytes = run(
            &self.root,
            &["stash", "list", "-z", "--format=%H%x00%gd%x00%ct%x00%gs"],
            &[],
        )?;
        let fields: Vec<_> = bytes
            .strip_suffix(&[0])
            .unwrap_or(&bytes)
            .split(|byte| *byte == 0)
            .collect();
        if bytes.is_empty() {
            return Ok(Vec::new());
        }
        let (records, remainder) = fields.as_chunks::<4>();
        if !remainder.is_empty() {
            return Err("Liste des stashs illisible.".into());
        }
        records
            .iter()
            .map(|[id, selector, timestamp, subject]| {
                let id = text(id);
                valid_id(&id)?;
                Ok(StashEntry {
                    id,
                    selector: text(selector),
                    subject: text(subject),
                    timestamp: text(timestamp)
                        .parse()
                        .map_err(|_| "Date de stash illisible.")?,
                })
            })
            .collect()
    }

    pub fn stash_files(&self, id: &str) -> Result<Vec<StashFile>> {
        let trees = self.stash_trees(id)?;
        let mut files: Vec<_> = self
            .compare(Some(&trees.base), &trees.worktree)?
            .files
            .into_iter()
            .map(|file| StashFile {
                source: StashSource::Tracked,
                file,
            })
            .collect();
        if let Some(tree) = trees.untracked {
            files.extend(
                self.compare(None, &tree)?
                    .files
                    .into_iter()
                    .map(|file| StashFile {
                        source: StashSource::Untracked,
                        file,
                    }),
            );
        }
        Ok(files)
    }

    pub fn stash_patch(
        &self,
        id: &str,
        source: StashSource,
        key: &str,
        old_key: Option<&str>,
    ) -> Result<String> {
        let trees = self.stash_trees(id)?;
        let (base, tree) = trees.diff_endpoints(source)?;
        self.patch(base, tree, key, old_key)
    }

    pub(crate) fn restore_stash_file(
        &self,
        id: &str,
        source: StashSource,
        key: &str,
    ) -> Result<()> {
        let trees = self.stash_trees(id)?;
        let (_, tree) = trees.diff_endpoints(source)?;
        self.restore_snapshot_file(tree, key)
    }

    pub(crate) fn create_stash(
        &self,
        message: &str,
        include_untracked: bool,
    ) -> Result<Option<StashEntry>> {
        if self.check_worktree_head()?.is_none() {
            return Err("Créez un premier commit avant de mettre des changements de côté.".into());
        }
        let message = message.trim();
        if message.len() > 1024 || message.contains(['\0', '\r', '\n']) {
            return Err("Le message du stash doit tenir sur une seule ligne.".into());
        }
        let count = self.stashes()?.len();
        let mut cmd = self.stash_command();
        cmd.args(["push", "--quiet"]);
        if include_untracked {
            cmd.arg("--include-untracked");
        }
        if !message.is_empty() {
            cmd.arg(format!("--message={message}"));
        }
        run_command(cmd, &[])?;
        let entries = self.stashes()?;
        if entries.len() <= count {
            return Ok(None);
        }
        Ok(entries.into_iter().next())
    }

    pub(crate) fn apply_stash(&self, id: &str) -> Result<()> {
        self.check_worktree_head()?;
        let trees = self.stash_trees(id)?;
        self.protect_stash_paths(&trees)?;
        let mut cmd = self.stash_command();
        cmd.args(["apply", "--index", "--quiet", &trees.worktree]);
        run_command(cmd, &[])?;
        Ok(())
    }

    pub(crate) fn drop_stash(&self, stash: &StashEntry) -> Result<()> {
        self.confirm_stash_entry(stash)?;
        self.drop_stash_entry(stash)
    }

    pub(crate) fn pop_stash(&self, stash: &StashEntry) -> Result<Option<String>> {
        let before = self.confirm_stash_entry(stash)?;
        self.apply_stash(&stash.id)?;

        // Apply by immutable object ID, then remove the confirmed reflog entry.
        // Another Git client can renumber entries while the apply is running.
        let removed = self.stashes().and_then(|current| {
            if current != before {
                return Err("La liste des stashs a changé pendant la réapplication. Vérifiez le stash avant de le supprimer.".into());
            }
            self.drop_stash_entry(stash)
        });
        Ok(removed.err())
    }

    fn confirm_stash_entry(&self, stash: &StashEntry) -> Result<Vec<StashEntry>> {
        let entries = self.stashes()?;
        if entries.contains(stash) {
            Ok(entries)
        } else {
            Err(
                "Le stash sélectionné a changé ou a disparu. Vérifiez la liste avant de réessayer."
                    .into(),
            )
        }
    }

    fn drop_stash_entry(&self, stash: &StashEntry) -> Result<()> {
        let mut cmd = self.stash_command();
        cmd.args(["drop", "--quiet", &stash.selector]);
        run_command(cmd, &[])?;
        Ok(())
    }

    fn stash_command(&self) -> std::process::Command {
        let mut cmd = command(&self.root);
        // Stash has no caller-supplied pathspecs. Its internal clean needs
        // Git's pathspec magic to remove files saved by --include-untracked.
        cmd.args([
            "--no-literal-pathspecs",
            "-c",
            "core.hooksPath=/dev/null",
            "stash",
        ]);
        cmd
    }

    fn protect_stash_paths(&self, trees: &StashTrees) -> Result<()> {
        // Applying with --index also restores entries that may have later been
        // edited back to their original content in the stash's worktree.
        let mut paths = BTreeSet::new();
        for source in [&trees.index, &trees.worktree] {
            for file in self.compare(Some(&trees.base), source)?.files {
                paths.insert(decode_path(&file.key)?);
                if let Some(old) = file.old_key {
                    paths.insert(decode_path(&old)?);
                }
            }
        }
        let mut untracked = BTreeSet::new();
        if let Some(source) = &trees.untracked {
            for file in self.compare(None, source)?.files {
                untracked.insert(decode_path(&file.key)?);
            }
        }
        paths.extend(untracked.iter().cloned());
        let index = self.indexed_paths(&paths)?;
        if let Some(path) = untracked
            .iter()
            .find(|path| index.contains(path.as_bytes()))
        {
            return Err(format!(
                "« {} » est désormais suivi. Sa version non suivie dans le stash ne peut pas être réappliquée ici.",
                path.to_string_lossy()
            ));
        }
        let missing = paths
            .iter()
            .filter(|path| !index.contains(path.as_bytes()))
            .cloned()
            .collect();
        protect_untracked(&self.root, &paths, &missing)
    }

    fn indexed_paths(&self, paths: &BTreeSet<OsString>) -> Result<BTreeSet<Vec<u8>>> {
        let paths: Vec<_> = paths.iter().map(OsString::as_os_str).collect();
        let mut indexed = BTreeSet::new();
        for batch in paths.chunks(64) {
            let raw = run_args(
                &self.root,
                ["ls-files", "--cached", "-z", "--"]
                    .map(OsStr::new)
                    .into_iter()
                    .chain(batch.iter().copied()),
                &[],
            )?;
            indexed.extend(
                raw.split(|byte| *byte == 0)
                    .filter(|path| !path.is_empty())
                    .map(<[u8]>::to_vec),
            );
        }
        Ok(indexed)
    }

    fn stash_trees(&self, id: &str) -> Result<StashTrees> {
        let id = valid_id(id)?;
        if !self.stashes()?.iter().any(|entry| entry.id == id) {
            return Err("Ce stash n’est plus disponible. Actualisez le dépôt.".into());
        }
        let commit = self.commit(id)?;
        let [base, index, rest @ ..] = commit.parents.as_slice() else {
            return Err("Ce stash ne contient pas les instantanés attendus.".into());
        };
        Ok(StashTrees {
            base: base.clone(),
            worktree: commit.id,
            index: index.clone(),
            untracked: rest.first().cloned(),
        })
    }
}

impl StashTrees {
    fn diff_endpoints(&self, source: StashSource) -> Result<(Option<&str>, &str)> {
        match source {
            StashSource::Tracked => Ok((Some(&self.base), &self.worktree)),
            StashSource::Untracked => self
                .untracked
                .as_deref()
                .map(|tree| (None, tree))
                .ok_or_else(|| "Ce stash ne contient pas de fichiers non suivis.".into()),
        }
    }
}
