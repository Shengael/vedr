/** @typedef {{name: string, kind: string}} BranchRef */
/**
 * @template {BranchRef} Ref
 * @typedef {{name: string, key: string, folders: Map<string, BranchFolder<Ref>>, branches: Array<Ref & {label: string}>}} BranchFolder
 */
/** @typedef {{name: string, style: string, local?: boolean}} RefLabel */

/**
 * @template {BranchRef} Ref
 * @param {string} name
 * @param {string} key
 * @returns {BranchFolder<Ref>}
 */
function folder(name, key) {
  return { name, key, folders: new Map(), branches: [] };
}

/**
 * @template {BranchRef} Ref
 * @param {Ref[]} refs
 */
export function branchGroups(refs, query = "") {
  const search = query.trim().toLowerCase();
  /** @type {Array<BranchFolder<Ref> & {kind: string, total: number, count: number}>} */
  const groups = [
    { ...folder("Locales", "branch"), kind: "branch", total: 0, count: 0 },
    { ...folder("Distantes", "remote"), kind: "remote", total: 0, count: 0 },
  ];
  const byKind = new Map(groups.map((group) => [group.kind, group]));
  const sorted = refs.slice().sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true }));
  for (const ref of sorted) {
    const group = byKind.get(ref.kind);
    if (!group) continue;
    group.total++;
    if (search && !ref.name.toLowerCase().includes(search)) continue;
    group.count++;
    const parts = ref.name.split("/");
    const label = parts.pop() ?? "";
    /** @type {BranchFolder<Ref>} */
    let node = group;
    for (const name of parts) {
      let child = node.folders.get(name);
      if (!child) {
        child = folder(name, node.key + "/" + name);
        node.folders.set(name, child);
      }
      node = child;
    }
    node.branches.push({ ...ref, label });
  }
  return groups;
}

/** @param {string | null | undefined} name */
export function activeBranchFolders(name) {
  const parts = name?.split("/") || [];
  parts.pop();
  return parts.map((_, index) => "branch/" + parts.slice(0, index + 1).join("/"));
}

/**
 * @template {RefLabel} Label
 * @param {Label[]} labels
 */
export function groupCoLocatedRefs(labels) {
  /** @type {Array<Label & {remotes: string[]}>} */
  const entries = labels.map((label) => ({ ...label, remotes: [] }));
  const locals = new Map(entries.filter(({ local }) => local).map((label) => [label.name, label]));
  /** @param {RefLabel} label */
  const priority = (label) => label.style === "head" ? 0 : label.style === "pinned" ? 1 :
    label.local ? 2 : label.style === "remote" ? 3 : 4;
  return entries.filter((label) => {
    if (label.style !== "remote") return true;
    const local = locals.get(label.name.slice(label.name.indexOf("/") + 1));
    if (!local) return true;
    local.remotes.push(label.name);
    return false;
  }).sort((a, b) => priority(a) - priority(b));
}

/**
 * Follow first parents, never a lane number (lanes are reused after merges).
 * Shared ancestors belong to the pinned line first, then the active branch.
 * @param {import("./app-types.js").Commit[]} commits
 * @param {import("./app-types.js").Repo} repo
 * @param {import("./app-types.js").Ref | undefined} primary
 * @param {Set<string> | null} spine
 */
export function branchHints(commits, repo, primary, spine) {
  const parents = new Map(commits.map(({ id, parents }) => [id, parents[0]]));
  /** @type {Map<string, import("./app-types.js").Ref>} */
  const hints = new Map();
  if (primary && spine) for (const id of spine) hints.set(id, primary);
  const local = repo.refs.filter((ref) => ref.kind === "branch");
  for (const ref of [primary, local.find((ref) => ref.name === repo.branch), ...local,
    ...repo.refs.filter((ref) => ref.kind === "remote")]) {
    if (!ref) continue;
    for (let id = /** @type {string | undefined} */ (ref.target); id && parents.has(id) && !hints.has(id); id = parents.get(id)) {
      hints.set(id, ref);
    }
  }
  return hints;
}
