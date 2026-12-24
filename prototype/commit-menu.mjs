import { shortId } from "./git-graph.mjs";

/** @typedef {import("./app-types.js").Ref} Ref */
/** @typedef {import("./app-types.js").Repo} Repo */
/** @typedef {import("./app-types.js").Commit} Commit */

/** @param {Ref[]} refs @param {string | null} branch */
export function tipBranch(refs, branch) {
  return refs.find((ref) => ref.kind === "branch" && ref.name === branch)
    ?? refs.find((ref) => ref.kind === "branch")
    ?? refs.find((ref) => ref.kind === "remote");
}

/** @param {string} name */
export function remoteBranchName(name) {
  return name.slice(name.indexOf("/") + 1);
}

/** @param {string} action @param {string} label @param {[string, string][]} [children] */
function item(action, label, children) {
  return { action, label, children };
}

/**
 * @param {import("./app-types.js").Comparison} comparison
 * @param {import("./app-types.js").ChangedFile} file
 * @param {{local: boolean, hasWorktree: boolean, editor: string}} options
 */
export function fileMenu(comparison, file, { local, hasWorktree, editor }) {
  const committed = !comparison.wip && !comparison.stash;
  const groups = [];
  if (committed) groups.push([item("history", "Historique du fichier"), item("blame", "Blame du fichier")]);
  const open = [];
  if (committed && file.status !== " ") open.push(item("external-diff", "Ouvrir dans un outil de diff externe"));
  if (local) {
    const name = editor === "cursor" ? "Cursor" : editor === "zed" ? "Zed" : "VS Code";
    if (editor !== "system") open.push(item("editor", "Ouvrir dans " + name));
    open.push(item("system", "Ouvrir avec l’application par défaut"), item("finder", "Afficher dans le dossier"));
  }
  if (open.length) groups.push(open);
  groups.push([item("copy-path", "Copier le chemin du fichier")]);
  if (local) groups.push([item("textedit", "Modifier dans un éditeur de texte"), item("trash", "Placer dans la corbeille…")]);
  if (committed && hasWorktree && file.status !== "D") {
    groups.push([item("restore", "Restaurer depuis ce commit…")]);
  }
  return groups;
}

/**
 * @param {Repo} repo
 * @param {Commit} commit
 * @param {Ref | undefined} ref
 * @param {{connected: boolean, canCompare: boolean, pinned: boolean, solo: boolean, linear: boolean, canAdvance: boolean}} options
 */
export function commitMenu(repo, commit, ref, options) {
  const { branch, head, hasWorktree } = repo;
  const { id, parents } = commit;
  const tag = ref?.kind === "tag";
  const name = ref?.name;
  const local = ref?.kind === "branch";
  const active = local && branch === name;
  const target = name ?? shortId(id);
  const writable = hasWorktree && branch && head;
  const remote = ref?.kind === "remote" ? ref : local ? repo.refs.find((r) =>
    r.kind === "remote" && r.target === id && r.name === "origin/" + ref.name) : undefined;
  const groups = [];
  if (active && writable) {
    const sync = [item("pull", "Pull…"), item("push", "Push…")];
    if (repo.refs.some((r) => r.kind === "remote")) sync.push(item("upstream", "Définir la branche de suivi…"));
    groups.push(sync);
  } else if (writable && id !== head && ref) {
    const integrate = [];
    if (options.canAdvance) integrate.push(item("ff", "Avancer « " + branch + " » vers « " + target + " » (fast-forward)"));
    integrate.push(item("merge", "Fusionner « " + target + " » dans « " + branch + " »"),
      item("rebase", "Rebaser « " + branch + " » sur « " + target + " »"));
    groups.push(integrate);
  }
  const navigate = [];
  if (hasWorktree) {
    const detached = tag ? "Checkout du tag « " + target + " » (HEAD détachée)" : "Checkout du commit " + shortId(id) + " (HEAD détachée)";
    navigate.push(name && !active && !tag ? item("", "Checkout", [
      ["checkout", local ? "Basculer sur « " + name + " »" : "Extraire « " + name + " » en local…"],
      ["detach", detached],
    ]) : item("detach", detached));
    navigate.push(local && name && !active ? item("", "Créer un worktree depuis", [
      ["worktree-branch", "La branche « " + name + " »…"], ["worktree", "Le commit " + shortId(id) + "…"],
    ]) : item("worktree", "Créer un worktree depuis " + shortId(id) + "…"));
    navigate.push(item("branch", "Créer une branche ici…"));
  }
  groups.push(navigate);
  if (writable) {
    const changes = [];
    if (id !== head && parents.length < 2) changes.push(item("cherry", "Cherry-pick de ce commit…"));
    if (!ref && id !== head) changes.push(item("rebase", "Rebaser « " + branch + " » sur ce commit"));
    changes.push(item("", "Réinitialiser « " + branch + " » sur ce commit", [
      ["reset-soft", "Soft · conserver l’index et les fichiers…"],
      ["reset-mixed", "Mixed · réinitialiser l’index…"],
      ["reset-hard", "Hard · écraser l’index et les fichiers…"],
    ]));
    if (id === head && parents.length === 1) changes.push(item("reword", "Modifier le message du commit…"));
    if (parents.length < 2) changes.push(item("revert", "Annuler ce commit (revert)"));
    if (id === head && parents.length === 1) changes.push(item("drop", "Retirer ce commit de l’historique…"));
    if (id !== head && options.linear) changes.push(item("interactive", "Rebase interactif après " + shortId(id) + "…"));
    groups.push(changes);
  }
  const manage = [];
  if (options.connected && name && !tag && writable && (local || name.startsWith("origin/"))) {
    manage.push(item("pr", active ? "Créer une MR / PR depuis « " + name + " »…" : "Créer une MR / PR vers « " + name + " »…"));
  }
  if (active && writable) manage.push(item("apply", "Appliquer un patch…"));
  if (local && name) {
    manage.push(item("rename", "Renommer « " + name + " »…"));
    if (!active) manage.push(item("delete", "Supprimer « " + name + " »…"));
  }
  if (remote) manage.push(item("delete-remote", "Supprimer « " + remote.name + " » sur le serveur…"));
  groups.push(manage);
  const inspect = [item("open", "Afficher le commit")];
  if (options.canCompare) inspect.push(item("compare", "Comparer avec le commit sélectionné"));
  groups.push(inspect);
  const copy = [];
  if (name) copy.push(tag ? item("copy-tag", "Copier le nom du tag") : item("copy-branch", "Copier le nom de la branche"));
  copy.push(item("copy", "Copier le SHA du commit"));
  if (remote) copy.push(item("branch-link", "Copier le lien vers « " + remote.name + " »"));
  if (remote || repo.refs.some((r) => r.kind === "remote" && r.name.startsWith("origin/"))) {
    copy.push(item("commit-link", "Copier le lien du commit sur " + (remote?.name.split("/")[0] ?? "origin")));
  }
  if (parents.length < 2) copy.push(item("patch", "Copier le patch du commit"));
  groups.push(copy);
  if (ref && !tag) groups.push([item("pin", options.pinned ? "Désépingler" : "Épingler à gauche du graphe"),
    item("solo", options.solo ? "Quitter Solo" : "Solo (filtrer le graphe)")]);
  groups.push([item("tag", "Créer un tag ici…"), item("annotate", "Créer un tag annoté ici…")]);
  return { groups: groups.filter((group) => group.length), remote };
}

/** @param {Commit[]} commits @param {string | null} head @param {string} id */
export function ancestry(commits, head, id) {
  const byId = new Map(commits.map((commit) => [commit.id, commit]));
  let current = head ? byId.get(head) : undefined;
  while (current && current.id !== id && current.parents.length === 1) current = byId.get(current.parents[0]);
  const linear = current?.id === id;
  const seen = new Set([id]);
  for (const commit of commits) {
    if (seen.has(commit.id)) for (const parent of commit.parents) seen.add(parent);
  }
  return { linear, canAdvance: Boolean(head && seen.has(head)) };
}
