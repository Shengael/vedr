import assert from "node:assert/strict";
import test from "node:test";
import { edgePath, layoutGraph, patchRows, xFor } from "../prototype/git-graph.mjs";
import { ancestry, commitMenu, fileMenu, tipBranch } from "../prototype/commit-menu.mjs";
import { activeBranchFolders, branchGroups, branchHints, groupCoLocatedRefs } from "../prototype/branch-tree.mjs";

const commit = (id, parents) => ({ id, parents });

test("keeps the pinned first-parent lane through an interleaved merge", () => {
  const output = layoutGraph([
    commit("fix", ["root"]),
    commit("merge", ["main", "side"]),
    commit("side", ["root"]),
    commit("main", ["root"]),
    commit("root", []),
  ], "merge");
  assert.deepEqual([output.nodes[1].lane, output.nodes[3].lane, output.nodes[4].lane], [0, 0, 0]);
  assert.equal(output.nodes[1].merge, true);
  assert.notEqual(output.nodes[0].lane, 0);
  assert.ok(output.edges.some((edge) => edge.row === 1 && edge.end === 2 && edge.merge));
  assert.ok(output.edges.some((edge) => edge.row === 0 && edge.end === 4 && edgePath(edge).endsWith("15 126")));
});

test("keeps the pin on the left when the tip precedes the loaded page", () => {
  const { nodes, edges } = layoutGraph([
    commit("side", ["root"]),
    commit("older-main", ["root"]),
  ], "tip", new Set(["tip", "older-main", "root"]));
  assert.equal(nodes[1].lane, 0);
  assert.notEqual(nodes[0].lane, 0);
  assert.equal(edges[1].endLane, 0);
});

test("draws a continuation for an unloaded parent", () => {
  const { edges } = layoutGraph([commit("new", ["old"])], "new");
  assert.equal(edges[0].continuation, true);
  assert.equal(edges[0].end, 1);
});

test("keeps a departing lane reserved until it reaches its parent", () => {
  const { nodes, edges } = layoutGraph([
    commit("fix", ["root"]),
    commit("merge", ["main", "side"]),
    commit("side", ["root"]),
    commit("main", ["root"]),
    commit("root", []),
  ], "merge");
  assert.notEqual(nodes[0].lane, nodes[2].lane);
  assert.ok(edges.some((edge) => edge.row === 0 && edge.end === 4 && edge.startLane === nodes[0].lane));
});

test("keeps every lane position distinct in a wide graph", () => {
  const commits = Array.from({ length: 25 }, (_, i) => commit("tip-" + i, ["root"]));
  const { nodes } = layoutGraph([...commits, commit("root", [])], "root");
  assert.equal(new Set(nodes.map(({ lane }) => xFor(lane, 6))).size, nodes.length);
});

test("renders unified Git patch line numbers and binary metadata", () => {
  const rows = patchRows("diff --git a/session b/session\n@@ -3,2 +3,2 @@\n keep\n-ttl=300\n+ttl=30\n\\ No newline at end of file\n");
  assert.equal(rows[0].hunkIndex, 0);
  assert.deepEqual(rows.slice(1, 4), [
    { kind: "same", left: 3, right: 3, code: "keep" },
    { kind: "del", left: 4, right: "", code: "ttl=300", hunkIndex: 0, lineIndex: 3 },
    { kind: "add", left: "", right: 4, code: "ttl=30", hunkIndex: 0, lineIndex: 4 },
  ]);
  assert.equal(rows[4].kind, "header");
  assert.equal(patchRows("Binary files a/bin and b/bin differ\n")[0].kind, "header");
});

test("groups branches by prefix and remote, and filters their full names", () => {
  const refs = [
    { kind: "branch", name: "main" },
    { kind: "branch", name: "feature/session" },
    { kind: "remote", name: "origin/feature/session" },
    { kind: "remote", name: "upstream/feature/session" },
    { kind: "tag", name: "v1" },
  ];
  const [local, remote] = branchGroups(refs, "FEATURE/SESSION");
  assert.equal(local.total, 2);
  assert.equal(local.count, 1);
  assert.equal(local.folders.get("feature").branches[0].label, "session");
  assert.equal(remote.count, 2);
  assert.equal(remote.folders.get("origin").folders.get("feature").branches[0].name, refs[2].name);
  assert.equal(remote.folders.get("upstream").folders.get("feature").branches[0].name, refs[3].name);
  assert.deepEqual(activeBranchFolders("feature/api/session"), ["branch/feature", "branch/feature/api"]);
  assert.equal(branchGroups(refs, "upstream")[0].count, 0);
});

test("groups matching local and remote labels only within a single commit", () => {
  const local = { name: "feat/a", local: true, style: "head" };
  const labels = groupCoLocatedRefs([
    local,
    { name: "origin/feat/a", style: "remote" },
    { name: "upstream/feat/b", style: "remote" },
    { name: "v1", style: "tag" },
  ]);
  assert.deepEqual(labels[0].remotes, ["origin/feat/a"]);
  assert.deepEqual(labels.map(({ name }) => name), ["feat/a", "upstream/feat/b", "v1"]);
  assert.deepEqual(groupCoLocatedRefs([local])[0].remotes, []);
  const ordered = groupCoLocatedRefs([
    { name: "v2", style: "tag" }, { name: "other", local: true, style: "" },
    { name: "main", local: true, style: "pinned" }, local,
  ]);
  assert.deepEqual(ordered.map(({ name }) => name), ["feat/a", "main", "other", "v2"]);
});

test("hover follows first parents, including a pinned line from an older page", () => {
  const main = { kind: "branch", name: "main", target: "merge" };
  const topic = { kind: "branch", name: "feature", target: "topic" };
  const repo = { branch: "feature", refs: [topic, main, { kind: "tag", name: "v1", target: "old" }] };
  const commits = [
    commit("merge", ["old", "topic"]), commit("topic", ["work"]), commit("old", ["root"]),
    commit("work", ["root"]), commit("root", []), commit("other", []),
  ];
  const hints = branchHints(commits, repo, main, null);
  assert.equal(hints.get("old"), main);
  assert.equal(hints.get("root"), main);
  assert.equal(hints.get("work"), topic);
  assert.equal(hints.has("other"), false);
  assert.equal(branchHints(commits.slice(2), repo, main, new Set(["root"])).get("root"), main);
});

test("commit menu targets real tips and distinguishes active, remote, historical and detached commits", () => {
  const main = { kind: "branch", name: "main", target: "head" };
  const remote = { kind: "remote", name: "origin/topic", target: "tip" };
  const repo = { branch: "main", head: "head", hasWorktree: true, refs: [main, remote] };
  const commits = [commit("tip", ["head"]), commit("head", ["old"]), commit("old", [])];
  const actions = (row, ref) => commitMenu(repo, row, ref, {
    connected: true, ...ancestry(commits, repo.head, row.id),
  }).groups.flat().flatMap((entry) => entry.children?.map(([key]) => key) ?? [entry.action]);
  assert.equal(tipBranch([remote, main], "main"), main);
  assert.equal(tipBranch([{ kind: "tag" }], "main"), undefined);
  const ahead = actions(commits[0], remote);
  assert.deepEqual(ahead.slice(0, 3), ["ff", "merge", "rebase"]);
  assert.ok(ahead.includes("checkout") && ahead.includes("delete-remote") && !ahead.includes("rename"));
  const head = actions(commits[1], main);
  assert.ok(head.includes("push") && head.includes("drop") && !head.includes("delete"));
  const tag = actions(commits[1], { kind: "tag", name: "origin/release", target: "head" });
  assert.ok(tag.includes("copy-tag") && tag.includes("detach"));
  assert.ok(!tag.some(key => ["checkout", "pr", "copy-branch", "pin", "push", "rename", "delete"].includes(key)));
  const old = actions(commits[2]);
  assert.ok(old.includes("interactive") && old.includes("reset-hard") && !old.includes("solo"));
  assert.equal(ancestry(commits, "tip", "head").canAdvance, false);
  repo.branch = null;
  assert.ok(!actions(commits[0], remote).includes("merge"));
});

test("file menus distinguish committed versions from local files", () => {
  const actions = (comparison, status, local, hasWorktree = true) =>
    fileMenu(comparison, { status }, { local, hasWorktree, editor: "vscode" }).flat().map(item => item.action);
  assert.deepEqual(actions({}, "D", false), ["history", "blame", "external-diff", "copy-path"]);
  assert.deepEqual(actions({}, " ", false), ["history", "blame", "copy-path", "restore"]);
  assert.deepEqual(actions({}, "M", false, false), ["history", "blame", "external-diff", "copy-path"]);
  assert.deepEqual(actions({ wip: true }, "M", true), ["editor", "system", "finder", "copy-path", "textedit", "trash"]);
  assert.deepEqual(actions({ stash: true }, "A", false), ["copy-path"]);
});
