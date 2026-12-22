import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { patchRows } from "../prototype/git-graph.mjs";
import {
  buildFileTree,
  buildSplitRows,
  computeInlineDiff,
  highlightSyntax,
  renderImageDiffHtml,
  renderRichDiff,
} from "../prototype/diff-viewer.mjs";

test("highlights syntax across TypeScript, Rust, and Python safely", () => {
  const ts = highlightSyntax('export const timeout = 300; // comment', "session.ts");
  assert.ok(ts.includes('class="tok-kw">export<'));
  assert.ok(ts.includes('class="tok-num">300<'));
  assert.ok(ts.includes('class="tok-cmt">// comment<'));

  const rs = highlightSyntax('pub fn open(path: &Path) -> Result<Self> {', "lib.rs");
  assert.ok(rs.includes('class="tok-kw">pub<'));
  assert.ok(rs.includes('class="tok-kw">fn<'));
  assert.ok(rs.includes('class="tok-type">Path<'));

  const xss = highlightSyntax('<script>alert("x")</script>', "page.html");
  assert.ok(!xss.includes("<script>"));
});

test("computes intra-line word diff highlighting only changed tokens", () => {
  const { leftHtml, rightHtml } = computeInlineDiff(
    "export const sessionTimeout = 300;",
    "export const sessionTimeout = 30;"
  );
  assert.ok(leftHtml.includes('<mark class="diff-word-del">300</mark>'));
  assert.ok(rightHtml.includes('<mark class="diff-word-add">30</mark>'));
  assert.ok(leftHtml.includes("export const sessionTimeout = "));
});

test("builds split diff rows with alignment hatches and intra-diff search hits", () => {
  const samplePatch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,4 @@",
    " const x = 1;",
    "-const ttl = 300;",
    "+const ttl = 30;",
    "+const extra = 42;",
    " export { x };",
  ].join("\n");

  const split = buildSplitRows(patchRows(samplePatch));
  const pairs = split.filter((r) => r.kind === "pair");
  assert.equal(pairs.length, 4);
  assert.ok(pairs[1].inline);
  assert.equal(pairs[2].left, null);
  assert.ok(pairs[2].right);

  const rendered = renderRichDiff({
    patchText: samplePatch,
    filename: "src/a.ts",
    mode: "split",
    searchQuery: "ttl",
  });
  assert.equal(rendered.hunkCount, 1);
  assert.equal(rendered.matchCount, 2);
  assert.ok(rendered.html.includes("diff-split-cell hatch"));
  assert.ok(rendered.html.includes("diff-search-hit"));
});

test("builds nested file tree and renders image diff modes", () => {
  const tree = buildFileTree([
    { path: "src/auth/session.ts", status: "M" },
    { path: "src/auth/token.ts", status: "A" },
    { path: "README.md", status: "M" },
  ]);
  assert.equal(tree.files.length, 1);
  assert.ok(tree.folders.has("src"));
  assert.equal(tree.folders.get("src").folders.get("auth").files.length, 2);

  const swipe = renderImageDiffHtml("data:image/png;base64,AA==", "data:image/png;base64,BB==", "swipe", 40);
  assert.ok(swipe.includes("clip-path: inset(0 60% 0 0)"));
});

test("syntax token spans do not inherit diff-row gutter padding", async () => {
  const html = highlightSyntax("operatorScope.isUnattached(operatorRoles)", "scope.ts");
  assert.equal(html, 'operatorScope.<span class="tok-fn">isUnattached</span>(operatorRoles)');

  const css = await readFile(new URL("../prototype/vedr.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.diff-row\s+span\b/);
  assert.match(css, /\.diff-row\s*>\s*span\b/);
});

test("Split preserves patch indices for both sides, unpaired additions and hunk actions", () => {
  const patchText = "@@ -1,2 +1,3 @@\n keep\n-old\n+new\n+extra\n@@ -8 +9 @@\n-last\n+next\n";
  const { html } = renderRichDiff({ patchText, filename: "a.js", mode: "split", selectable: true });
  assert.match(html, /diff-split-cell del/);
  assert.deepEqual([...html.matchAll(/data-hunk="(\d)" data-line="(\d)"/g)].map((m) => m.slice(1)),
    [["0","2"], ["0","3"], ["0","4"], ["1","6"], ["1","7"]]);
  assert.match(html, /aria-label="Indexer le bloc 2"/);
});
