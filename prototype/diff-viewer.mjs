// IDE-grade Diff Engine: Split / Inline / Hunk modes, syntax highlighting, intra-line word diff,
// file tree builder, image diff modes (2-up / swipe / onion-skin), and intra-diff search.

import { patchRows } from "./git-graph.mjs";

/** @typedef {import("./git-graph.mjs").DiffLine} DiffLine */
/** @typedef {import("./git-graph.mjs").PatchRow} PatchRow */
/** @typedef {{path: string, status?: string}} FileEntry */
/** @template {FileEntry} T @typedef {{name: string, path: string, folders: Map<string, FileTree<T>>, files: (T & {leafName: string})[]}} FileTree */

/** @param {string | number | boolean | null | undefined} value */
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[/** @type {"&" | "<" | ">" | '"' | "'"} */ (char)]));

/** @type {Partial<Record<string, Set<string>>>} */
const LANG_KEYWORDS = {
  js: new Set([
    "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "delete",
    "do", "else", "export", "extends", "false", "finally", "for", "from", "function", "if",
    "import", "in", "instanceof", "interface", "let", "new", "null", "of", "return", "static",
    "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined", "var",
    "void", "while", "yield",
  ]),
  rs: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
    "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move",
    "mut", "pub", "ref", "return", "Self", "self", "static", "struct", "super", "trait", "true",
    "type", "unsafe", "use", "where", "while",
  ]),
  py: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif",
    "else", "except", "False", "finally", "for", "from", "global", "if", "import", "in", "is",
    "lambda", "None", "nonlocal", "not", "or", "pass", "raise", "return", "True", "try", "while",
    "with", "yield",
  ]),
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
    "false", "for", "func", "go", "goto", "if", "import", "interface", "map", "nil", "package",
    "range", "return", "select", "struct", "switch", "true", "type", "var",
  ]),
  sh: new Set([
    "case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "function", "if", "in",
    "local", "return", "set", "then", "until", "while",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "ON", "GROUP", "BY", "ORDER",
    "LIMIT", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "INDEX",
    "AND", "OR", "NOT", "NULL", "AS", "DISTINCT", "HAVING",
  ]),
};

export function detectLanguage(filename = "") {
  const lower = filename.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  if (["js", "mjs", "cjs", "jsx", "ts", "tsx"].includes(ext)) return "js";
  if (ext === "rs") return "rs";
  if (ext === "py") return "py";
  if (ext === "go") return "go";
  if (["sh", "bash", "zsh"].includes(ext)) return "sh";
  if (ext === "json") return "json";
  if (["css", "scss"].includes(ext)) return "css";
  if (["html", "htm", "xml", "svg"].includes(ext)) return "html";
  if (["yml", "yaml", "toml"].includes(ext)) return "yaml";
  if (ext === "sql") return "sql";
  if (ext === "md") return "md";
  return "plain";
}

export function isImagePath(filename = "") {
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(filename);
}

/** @param {string} line */
export function highlightSyntax(line, filename = "") {
  const text = line;
  if (!text) return " ";
  const lang = detectLanguage(filename);
  if (lang === "plain") return esc(text);

  if (lang === "html") {
    return esc(text).replace(
      /(&lt;\/?)([a-zA-Z0-9:-]+)([^&]*?)(&gt;)/g,
      /** @type {(match: string, open: string, tag: string, attrs: string, close: string) => string} */
      ((_, open, tag, attrs, close) =>
        '<span class="tok-punct">' +
        open +
        '</span><span class="tok-kw">' +
        tag +
        "</span>" +
        attrs.replace(
          /([a-zA-Z0-9:-]+)(=)(&quot;[^&]*?&quot;)/g,
          '<span class="tok-type">$1</span>$2<span class="tok-str">$3</span>'
        ) +
        '<span class="tok-punct">' +
        close +
        "</span>")
    );
  }

  if (lang === "md") {
    if (/^\s*#{1,6}\s/.test(text)) return '<span class="tok-kw">' + esc(text) + "</span>";
    if (/^\s*```/.test(text)) return '<span class="tok-cmt">' + esc(text) + "</span>";
    return esc(text).replace(/(`[^`]+`)/g, '<span class="tok-str">$1</span>');
  }

  if (lang === "yaml") {
    const trimmed = text.trimStart();
    if (trimmed.startsWith("#")) return '<span class="tok-cmt">' + esc(text) + "</span>";
    const match = text.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/);
    if (match) {
      return (
        esc(match[1]) +
        '<span class="tok-type">' +
        esc(match[2]) +
        "</span>" +
        esc(match[3]) +
        '<span class="tok-str">' +
        esc(match[4]) +
        "</span>"
      );
    }
    return esc(text);
  }

  const keywords = LANG_KEYWORDS[lang];
  const tokenRegex =
    lang === "py" || lang === "sh"
      ? /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/gm
      : /(\/\/.*$|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/gm;

  let out = "";
  let last = 0;
  for (const match of text.matchAll(tokenRegex)) {
    const idx = match.index;
    if (idx > last) out += esc(text.slice(last, idx));
    const [full, comment, str, num, ident] = match;
    if (comment) {
      out += '<span class="tok-cmt">' + esc(comment) + "</span>";
    } else if (str) {
      out += '<span class="tok-str">' + esc(str) + "</span>";
    } else if (num) {
      out += '<span class="tok-num">' + esc(num) + "</span>";
    } else if (ident) {
      const check = lang === "sql" ? ident.toUpperCase() : ident;
      if (keywords?.has(check)) {
        out += '<span class="tok-kw">' + esc(ident) + "</span>";
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(ident)) {
        out += '<span class="tok-type">' + esc(ident) + "</span>";
      } else if (text[idx + full.length] === "(") {
        out += '<span class="tok-fn">' + esc(ident) + "</span>";
      } else {
        out += esc(ident);
      }
    } else {
      out += esc(full);
    }
    last = idx + full.length;
  }
  if (last < text.length) out += esc(text.slice(last));
  return out || " ";
}

/** @param {string} text */
function splitTokens(text) {
  return text.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g) || [];
}

/** @param {string} oldText @param {string} newText */
export function computeInlineDiff(oldText, newText) {
  const a = splitTokens(oldText);
  const b = splitTokens(newText);
  // Guard against quadratic blowup on huge minified lines.
  if (a.length * b.length > 16000) {
    return {
      leftHtml: '<mark class="diff-word-del">' + esc(oldText) + "</mark>",
      rightHtml: '<mark class="diff-word-add">' + esc(newText) + "</mark>",
    };
  }
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const leftParts = [];
  const rightParts = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) {
      leftParts.push({ same: true, text: a[i] });
      rightParts.push({ same: true, text: b[j] });
      i++;
      j++;
    } else if (j < n && (i === m || dp[i][j + 1] >= dp[i + 1][j])) {
      rightParts.push({ same: false, text: b[j] });
      j++;
    } else {
      leftParts.push({ same: false, text: a[i] });
      i++;
    }
  }
  /** @param {{same: boolean, text: string}[]} parts @param {string} cls */
  const renderParts = (parts, cls) => {
    let html = "";
    let buf = "";
    let bufSame = true;
    const flush = () => {
      if (!buf) return;
      html += bufSame ? esc(buf) : '<mark class="' + cls + '">' + esc(buf) + "</mark>";
      buf = "";
    };
    for (const part of parts) {
      if (part.same !== bufSame) {
        flush();
        bufSame = part.same;
      }
      buf += part.text;
    }
    flush();
    return html || " ";
  };
  return {
    leftHtml: renderParts(leftParts, "diff-word-del"),
    rightHtml: renderParts(rightParts, "diff-word-add"),
  };
}

/** @param {PatchRow[]} rows */
export function buildSplitRows(rows) {
  /** @type {(PatchRow & {kind: "header" | "hunk"} | {kind: "pair", left: DiffLine | null, right: DiffLine | null, inline?: ReturnType<typeof computeInlineDiff> | null})[]} */
  const out = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (row.kind === "header" || row.kind === "hunk") {
      out.push(row);
      i++;
      continue;
    }
    if (row.kind === "same" || row.kind === "context") {
      out.push({ kind: "pair", left: row, right: row });
      i++;
      continue;
    }
    const dels = [];
    const adds = [];
    for (let next = rows.at(i); next?.kind === "del"; next = rows.at(++i)) dels.push(next);
    for (let next = rows.at(i); next?.kind === "add"; next = rows.at(++i)) adds.push(next);
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      const left = dels.at(k) ?? null;
      const right = adds.at(k) ?? null;
      const inline = left && right ? computeInlineDiff(left.code, right.code) : null;
      out.push({ kind: "pair", left, right, inline });
    }
  }
  return out;
}

/** @template {FileEntry} T @param {T[]} files @returns {FileTree<T>} */
export function buildFileTree(files) {
  /** @type {FileTree<T>} */
  const root = { name: "", path: "", folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      let folder = node.folders.get(seg);
      if (!folder) {
        folder = {
          name: seg,
          path: parts.slice(0, i + 1).join("/"),
          folders: new Map(),
          files: [],
        };
        node.folders.set(seg, folder);
      }
      node = folder;
    }
    node.files.push({ ...file, leafName: parts[parts.length - 1] });
  }
  return root;
}

/** @template {FileEntry} T @param {T[]} files @param {string | null} activeKey @param {(file: T) => string} fileSelectionKey @param {(name: string, small?: boolean) => string} iconFn */
export function renderFileTreeHtml(files, activeKey, fileSelectionKey, iconFn) {
  const tree = buildFileTree(files);
  /** @param {FileTree<T>} node @returns {string} */
  const renderNode = (node) => {
    let html = "";
    const sortedFolders = [...node.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const folder of sortedFolders) {
      html +=
        '<details class="inspector-tree-folder" open><summary>' +
        iconFn("chev", true) +
        iconFn("folder", true) +
        "<span>" +
        esc(folder.name) +
        "</span></summary><div class=\"inspector-tree-children\">" +
        renderNode(folder) +
        "</div></details>";
    }
    const sortedFiles = [...node.files].sort((a, b) => a.leafName.localeCompare(b.leafName));
    for (const file of sortedFiles) {
      const key = fileSelectionKey(file);
      html +=
        '<button class="file-item" data-file="' +
        esc(key) +
        '" aria-pressed="' +
        String(key === activeKey) +
        '" title="' +
        esc(file.path) +
        '">' +
        iconFn("file", true) +
        '<span class="file-name">' +
        esc(file.leafName) +
        '</span><span class="change-count is-status-' +
        esc((file.status || "M")[0].toUpperCase()) +
        '">' +
        esc(file.status || "M") +
        "</span></button>";
    }
    return html;
  };
  return renderNode(tree);
}

/** @param {string} html @param {string} query */
function applySearchHighlight(html, query) {
  if (!query) return { html, count: 0 };
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp("(" + escapedQuery + ")", "gi");
  let count = 0;
  // Highlight only text nodes (outside HTML tags).
  const out = html.replace(/(<[^>]+>)|([^<]+)/g, (match) => {
    if (match.startsWith("<")) return match;
    return match.replace(regex, (m) => {
      count++;
      return '<mark class="diff-search-hit" data-diff-hit="' + (String(count - 1)) + '">' + m + "</mark>";
    });
  });
  return { html: out, count };
}

/** @param {{patchText: string | null, filename: string, mode?: string, wordWrap?: boolean, searchQuery?: string, selectable?: boolean, stagedArea?: boolean}} options */
export function renderRichDiff({
  patchText,
  filename,
  mode = "split", // "split" | "inline" | "hunk"
  wordWrap = false,
  searchQuery = "",
  selectable = false,
  stagedArea = false,
}) {
  if (!patchText) {
    return { html: '<p class="inspect-note">Diff vide.</p>', hunkCount: 0, matchCount: 0 };
  }
  const rows = patchRows(patchText);
  const hasHunks = rows.some((r) => r.kind === "hunk");
  const shown = hasHunks
    ? rows.filter((r) => r.kind !== "header" || !/^(?:index |--- |\+\+\+ )/.test(r.code))
    : rows;
  const verb = stagedArea ? "Désindexer" : "Indexer";
  const wrapClass = wordWrap ? " is-wrapped" : "";
  let hunkCount = 0;
  let totalMatches = 0;

  /** @param {string} rawCode @param {string | null} preHighlighted */
  const highlightCell = (rawCode, preHighlighted = null) => {
    const base = preHighlighted ?? highlightSyntax(rawCode, filename);
    const { html, count } = applySearchHighlight(base, searchQuery);
    totalMatches += count;
    return html;
  };

  if (mode === "split" && hasHunks && !selectable) {
    const splitRows = buildSplitRows(shown);
    const body = splitRows
      .map((item) => {
        if (item.kind === "header") {
          return '<div class="diff-header">' + esc(item.code) + "</div>";
        }
        if (item.kind === "hunk") {
          const idx = hunkCount++;
          return (
            '<div class="diff-hunk" data-hunk-anchor="' +
            String(idx) +
            '"><span>' +
            esc(item.code) +
            "</span></div>"
          );
        }
        const left = item.left;
        const right = item.right;
        const leftCls = left ? (left.kind === "del" ? "del" : "context") : "hatch";
        const rightCls = right ? (right.kind === "add" ? "add" : "context") : "hatch";
        const leftCode = left
          ? highlightCell(left.code, item.inline?.leftHtml || null)
          : "";
        const rightCode = right
          ? highlightCell(right.code, item.inline?.rightHtml || null)
          : "";
        return (
          '<div class="diff-split-row">' +
          '<div class="diff-split-cell ' +
          leftCls +
          ' diff-row"><span class="line-no">' +
          (String(left ? left.left : "")) +
          '</span><span class="sign">' +
          (left?.kind === "del" ? "−" : "") +
          "</span><code>" +
          leftCode +
          "</code></div>" +
          '<div class="diff-split-cell ' +
          rightCls +
          ' diff-row"><span class="line-no">' +
          (String(right ? right.right : "")) +
          '</span><span class="sign">' +
          (right?.kind === "add" ? "+" : "") +
          "</span><code>" +
          rightCode +
          "</code></div>" +
          "</div>"
        );
      })
      .join("");
    return {
      html: '<div class="diff-content diff-mode-split' + wrapClass + '">' + body + "</div>",
      hunkCount,
      matchCount: totalMatches,
    };
  }

  // Inline or Hunk mode (supports partial staging when selectable is true).
  const isHunkMode = mode === "hunk";
  const body = shown
    .map((row) => {
      if (row.kind === "header") {
        if (isHunkMode) return "";
        return '<div class="diff-header">' + esc(row.code) + "</div>";
      }
      if (row.kind === "hunk") {
        const idx = hunkCount++;
        const action = selectable
          ? '<button class="button" data-action="index-selection" data-hunk="' +
            String(row.hunkIndex) +
            '" aria-label="' +
            verb +
            " le bloc " +
            (String(row.hunkIndex + 1)) +
            '">' +
            verb +
            " le bloc</button>"
          : "";
        return (
          '<div class="diff-hunk" data-hunk-anchor="' +
          String(idx) +
          '">' +
          action +
          "<span>" +
          esc(row.code) +
          "</span></div>"
        );
      }
      if (isHunkMode && (row.kind === "same" || row.kind === "context")) return "";
      const label =
        verb +
        " la ligne " +
        (row.kind === "add" ? String(row.right) + " ajoutée" : String(row.left) + " supprimée");
      const action =
        selectable && row.lineIndex !== undefined
          ? '<button class="index-line" data-action="index-selection" data-hunk="' +
            String(row.hunkIndex) +
            '" data-line="' +
            String(row.lineIndex) +
            '" title="' +
            label +
            '" aria-label="' +
            label +
            '"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8' +
            (stagedArea ? "" : "M8 4v8") +
            '"/></svg></button>'
          : "";
      return (
        '<div class="diff-row ' +
        row.kind +
        '">' +
        action +
        '<span class="line-no">' +
        String(row.left) +
        '</span><span class="line-no">' +
        String(row.right) +
        '</span><span class="sign">' +
        (row.kind === "add" ? "+" : row.kind === "del" ? "−" : "") +
        "</span><code>" +
        highlightCell(row.code) +
        "</code></div>"
      );
    })
    .join("");

  return {
    html:
      '<div class="diff-content diff-mode-' +
      mode +
      (selectable ? " has-index-selection" : "") +
      wrapClass +
      '">' +
      body +
      "</div>",
    hunkCount,
    matchCount: totalMatches,
  };
}

/** @param {{imageDataUrl?: string | null, binary?: boolean, content: string, truncated?: boolean} | null} fileContent @param {string} filename */
export function renderFileContentHtml(fileContent, filename, wordWrap = false, searchQuery = "") {
  if (!fileContent) return { html: '<p class="inspect-note">Fichier indisponible.</p>', matchCount: 0 };
  if (fileContent.imageDataUrl) {
    return {
      html:
        '<div class="image-file-preview"><img src="' +
        esc(fileContent.imageDataUrl) +
        '" alt="' +
        esc(filename) +
        '"></div>',
      matchCount: 0,
    };
  }
  if (fileContent.binary) {
    return { html: '<p class="inspect-note">Fichier binaire non affichable en texte.</p>', matchCount: 0 };
  }
  const lines = fileContent.content.split("\n");
  let matchCount = 0;
  const rows = lines
    .map((line, i) => {
      const highlighted = highlightSyntax(line, filename);
      const { html, count } = applySearchHighlight(highlighted, searchQuery);
      matchCount += count;
      return (
        '<div class="diff-row context"><span class="line-no">' +
        (String(i + 1)) +
        '</span><span class="line-no"></span><span class="sign"></span><code>' +
        html +
        "</code></div>"
      );
    })
    .join("");
  const note = fileContent.truncated
    ? '<p class="inspect-note">Fichier volumineux tronqué à 512 Ko.</p>'
    : "";
  return {
    html:
      '<div class="diff-content diff-mode-file' +
      (wordWrap ? " is-wrapped" : "") +
      '">' +
      rows +
      note +
      "</div>",
    matchCount,
  };
}

/** @param {string | null} beforeUrl @param {string | null} afterUrl */
export function renderImageDiffHtml(beforeUrl, afterUrl, mode = "2up", ratio = 50) {
  const safeRatio = Math.max(0, Math.min(100, ratio || 50));
  const modeLabels = { "2up": "Côte à côte", swipe: "Rideau", onion: "Pelure d’oignon" };
  const controls =
    '<div class="image-diff-controls">' +
    Object.entries(modeLabels)
      .map(
        ([m, label]) =>
          '<button type="button" class="button" data-img-mode="' +
          m +
          '" aria-pressed="' +
          String(m === mode) +
          '">' +
          label +
          "</button>"
      )
      .join("") +
    (mode !== "2up"
      ? '<label class="image-diff-slider"><span>' +
        String(safeRatio) +
        '%</span><input type="range" min="0" max="100" value="' +
        String(safeRatio) +
        '" data-img-slider></label>'
      : "") +
    "</div>";
  if (mode === "2up") {
    return (
      controls +
      '<div class="image-diff-2up">' +
      '<figure><figcaption>Avant</figcaption>' +
      (beforeUrl ? '<img src="' + esc(beforeUrl) + '" alt="Avant">' : '<span class="muted">Absent</span>') +
      "</figure>" +
      '<figure><figcaption>Après</figcaption>' +
      (afterUrl ? '<img src="' + esc(afterUrl) + '" alt="Après">' : '<span class="muted">Supprimé</span>') +
      "</figure>" +
      "</div>"
    );
  }
  if (mode === "swipe") {
    return (
      controls +
      '<div class="image-diff-stage">' +
      (beforeUrl ? '<img class="img-base" src="' + esc(beforeUrl) + '" alt="Avant">' : "") +
      (afterUrl
        ? '<img class="img-overlay" style="clip-path: inset(0 ' +
          (String(100 - safeRatio)) +
          '% 0 0)" src="' +
          esc(afterUrl) +
          '" alt="Après">'
        : "") +
      "</div>"
    );
  }
  return (
    controls +
    '<div class="image-diff-stage">' +
    (beforeUrl ? '<img class="img-base" src="' + esc(beforeUrl) + '" alt="Avant">' : "") +
    (afterUrl
      ? '<img class="img-overlay" style="opacity: ' +
        String(safeRatio / 100) +
        '" src="' +
        esc(afterUrl) +
        '" alt="Après">'
      : "") +
    "</div>"
  );
}
