"use strict";

/** @param {string} selector */
function $(selector) {
  const element = document.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw Error("Élément absent : " + selector);
  return element;
}
/** @param {string} name */
const icon = (name, small = false) => '<svg class="icon' + (small ? ' small' : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
/** @param {string} value */
const esc = (value) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] ?? char));
const rowHeight = 35;
const sessionPath = "src/auth/session.ts";
const testPath = "tests/auth/session.test.ts";
const configPath = "config/session.ts";
const baseCommit = "ec94192";
const headCommit = "a73fc04";
const suspectCommit = "b107d35";

/** @typedef {"main" | "fix" | "refresh" | "perf" | "docs"} Lane */
/** @type {[string, string, string, Lane, string[], [string, string][], string, string][]} */
const commitRows = [
  ["wip", "", "2 modifications locales", "fix", [headCommit], [["WIP", "wip"]], "", ""],
  ["34b6e21", "34b6e21", "Ajuste la journalisation des requêtes expirées", "main", ["bf2142d"], [["main", "pinned"], ["origin/main", ""]], "Camille T.", "16 déc., 11:24"],
  [headCommit, headCommit, "Ajuste la durée de session après renouvellement", "fix", [suspectCommit], [["HEAD", "head"], ["fix/session-timeout", ""]], "Alex M.", "16 déc., 11:06"],
  ["891ac32", "891ac32", "Met en cache les clés de signature", "perf", ["ed1f0c2"], [["perf/key-cache", ""]], "Nora B.", "16 déc., 10:48"],
  [suspectCommit, suspectCommit, "Ajoute un test de renouvellement de session", "fix", ["8a123e7"], [], "Alex M.", "16 déc., 10:18"],
  ["bf2142d", "bf2142d", "Fusionne la rotation des jetons", "main", ["8a123e7", "bd8ae52"], [], "Camille T.", "16 déc., 09:44"],
  ["f23bc3e", "f23bc3e", "Documente l’expiration côté client", "docs", ["9d02cf8"], [["docs/auth", ""]], "Jules R.", "16 déc., 09:20"],
  ["bd8ae52", "bd8ae52", "Sépare la rotation du renouvellement de session", "refresh", ["ed1f0c2"], [["feature/token-rotation", ""]], "Nora B.", "15 déc., 17:12"],
  ["8a123e7", "8a123e7", "Normalise les réponses 401", "main", ["40bf312"], [], "Camille T.", "15 déc., 16:50"],
  ["ed1f0c2", "ed1f0c2", "Ajoute une fenêtre de rotation des jetons", "refresh", ["40bf312"], [], "Nora B.", "15 déc., 15:02"],
  ["40bf312", "40bf312", "Expose le statut du service d’authentification", "main", [baseCommit], [], "Alex M.", "15 déc., 14:36"],
  ["9d02cf8", "9d02cf8", "Précise le format des erreurs HTTP", "docs", [baseCommit], [], "Jules R.", "15 déc., 13:47"],
  [baseCommit, baseCommit, "Publie la version 1.8.0", "main", ["0a179c2"], [["v1.8.0", "tag"]], "Camille T.", "15 déc., 11:04"],
  ["0a179c2", "0a179c2", "Fusionne le suivi des jetons révoqués", "main", ["67fd912", "3dc2e41"], [], "Camille T.", "15 déc., 10:40"],
  ["3dc2e41", "3dc2e41", "Nettoie les entrées de révocation périmées", "refresh", ["631feb3"], [], "Nora B.", "15 déc., 09:54"],
  ["67fd912", "67fd912", "Distingue les erreurs de transport et de session", "main", ["631feb3"], [], "Alex M.", "12 déc., 17:28"],
  ["631feb3", "631feb3", "Prépare le stockage des jetons révoqués", "main", ["5acd4ee"], [], "Nora B.", "12 déc., 16:03"],
  ["5acd4ee", "5acd4ee", "Homogénéise les délais de requête", "main", ["24d7f0b"], [], "Camille T.", "12 déc., 14:12"],
  ["24d7f0b", "24d7f0b", "Ajoute les métriques du middleware", "main", ["2b42472"], [], "Alex M.", "12 déc., 11:36"],
  ["2b42472", "2b42472", "Publie la version 1.7.4", "main", ["ae5f128"], [["v1.7.4", "tag"]], "Camille T.", "11 déc., 17:52"],
  ["ae5f128", "ae5f128", "Vérifie la durée de session au démarrage", "main", ["c01ea13"], [], "Alex M.", "11 déc., 15:18"],
  ["c01ea13", "c01ea13", "Centralise les paramètres d’authentification", "main", [], [], "Camille T.", "11 déc., 10:03"]
];
const commits = commitRows.map(([id, sha, message, lane, parents, refs, author, date]) => ({ id, sha, message, lane, parents, refs, author, date }));

const byId = Object.fromEntries(commits.map((commit) => [commit.id, commit]));
const startFiles = {
  [sessionPath]: [
    'import { sessionConfig } from "../../config/session";',
    'import { nowInSeconds } from "../time";',
    '',
    'export function renewSession(session: Session): Session {',
    '  const now = nowInSeconds();',
    '  const timeoutSeconds = sessionConfig.timeoutSeconds;',
    '',
    '  return {',
    '    ...session,',
    '    renewedAt: now,',
    '    expiresAt: now + timeoutSeconds,',
    '  };',
    '}'
  ],
  [testPath]: [
    'import { renewSession } from "../../src/auth/session";',
    '',
    'test("conserve l’identifiant", () => {',
    '  expect(renewSession(session).id).toBe(session.id);',
    '});'
  ],
  [configPath]: [
    'export const sessionConfig = {',
    '  timeoutSeconds: 300,',
    '  cookieName: "transit_session",',
    '};'
  ]
};

/** @typedef {Partial<Record<string, string[]>>} FileTree */
/** @type {Partial<Record<string, FileTree>>} */
const changes = {
  "ae5f128": { [configPath]: [...startFiles[configPath], '', 'Object.freeze(sessionConfig);'] },
  "5acd4ee": { [testPath]: [...startFiles[testPath], '', 'const timeoutSeconds = 300;'] },
  "40bf312": { [testPath]: [...startFiles[testPath], '', 'test("expose le statut du service", () => {', '  expect(session.status).toBe("active");', '});'] },
  "67fd912": { [sessionPath]: startFiles[sessionPath] },
  [suspectCommit]: { [testPath]: [...startFiles[testPath], '', 'test("renouvelle l’expiration de la session", () => {', '  const renewed = renewSession(session);', '  expect(renewed.expiresAt).toBeGreaterThan(renewed.renewedAt);', '});'] },
  [headCommit]: {
    [sessionPath]: startFiles[sessionPath].map((line) => line.includes("const timeoutSeconds") ? '  const timeoutSeconds = sessionConfig.renewalTimeoutSeconds;' : line),
    [configPath]: [...startFiles[configPath].slice(0, 2), '  renewalTimeoutSeconds: 30,', ...startFiles[configPath].slice(2), '', 'Object.freeze(sessionConfig);']
  },
  "wip": { [sessionPath]: [...startFiles[sessionPath].slice(0, 5), '  const timeoutSeconds = sessionConfig.timeoutSeconds;', ...startFiles[sessionPath].slice(6), '', '// Vérifier le délai utilisé après renouvellement.'], [configPath]: startFiles[configPath] },
  "34b6e21": { "src/http/log.ts": ['export const logExpiry = (id: string) => logger.info({ id }, "expired");'] },
  "bd8ae52": { "src/auth/rotation.ts": ['export const rotationWindowSeconds = 120;'] },
  "bf2142d": { "src/auth/rotation.ts": ['export const rotationWindowSeconds = 120;'] },
  "891ac32": { "src/auth/key-cache.ts": ['export const keyCache = new Map<string, CryptoKey>();'] },
  "f23bc3e": { "docs/auth.md": ['# Authentification', 'Le client renouvelle sa session avant l’expiration.'] }
};

/** @type {Map<string, FileTree>} */
const treeCache = new Map();
/** @param {string | undefined} id @returns {FileTree} */
function tree(id) {
  if (!id) return startFiles;
  const cached = treeCache.get(id);
  if (cached) return cached;
  const files = { ...tree(byId[id].parents[0]), ...changes[id] };
  treeCache.set(id, files);
  return files;
}

const url = new URLSearchParams(location.search);
const initialView = url.get("etat") ?? "";
/**
 * @type {{
 *   selected: string, range: [string, string] | null, inspector: "file" | "comparison" | "commit" | null,
 *   tab: string, file: string, filter: string, query: string, match: number, parent: number,
 *   hiddenTrace: string | null,
 *   returning: { selected:string, file:string, scroll:number, filter:string, focus:string } | null
 * }}
 */
const state = {
  selected: initialView === "historique" ? suspectCommit : headCommit,
  range: ["comparaison", "historique"].includes(initialView) ? [baseCommit, headCommit] : null,
  inspector: initialView === "historique" ? "file" : initialView === "comparaison" ? "comparison" : null,
  tab: initialView === "historique" ? "Historique" : "Diff",
  file: initialView === "historique" ? testPath : sessionPath,
  filter: url.get("refs") === "liees" ? "focus" : "all",
  query: url.get("q") || "",
  match: -1,
  parent: 0,
  hiddenTrace: null,
  returning: initialView === "historique" ? { selected: headCommit, file: testPath, scroll: 0, filter: "all", focus: "tab-Historique" } : null,
};

const queryInput = /** @type {HTMLInputElement} */ ($("#query"));
const graphScroll = $("#graph-scroll");
const list = $("#commit-list");
const graphSvg = document.querySelector("svg#commit-lanes");
if (!(graphSvg instanceof SVGSVGElement)) throw Error("Graphe absent.");
const lanes = graphSvg;
const inspector = $("#inspector");
const filterButton = $("#filter-button");
const filterOptions = $("#filter-options");
const compareButton = $("#compare-button");
const laneX = { main: 22, fix: 49, refresh: 76, perf: 103, docs: 130 };
/** @param {string} str */
const fold = (str) => str.toLocaleLowerCase("fr");
const visible = () => state.filter === "all" ? commits : commits.filter(({ lane }) => lane === "main" || lane === "fix");
const currentMatches = () => state.query.trim()
  ? visible().filter(({ message, sha, author }) => fold([message, sha, author].join(" ")).includes(fold(state.query.trim())))
  : [];

/** @param {string} value */
function highlighted(value) {
  const query = state.query.trim();
  const index = query ? fold(value).indexOf(fold(query)) : -1;
  if (index < 0) return esc(value);
  return esc(value.slice(0, index)) + "<mark>" + esc(value.slice(index, index + query.length)) + "</mark>" + esc(value.slice(index + query.length));
}

/** @param {Element | null | undefined} element */
function focusElement(element) {
  if (element instanceof HTMLElement) element.focus({ preventScroll: true });
}

function renderGraph() {
  const shown = visible();
  const matches = new Set(currentMatches().map(({ id }) => id));
  const indices = new Map(shown.map(({ id }, index) => [id, index]));
  const rowFocus = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.commit : undefined;
  const scroll = graphScroll.scrollTop;
  /** @type {string[]} */
  const svgEdges = [];
  /** @type {string[]} */
  const svgNodes = [];
  shown.forEach((commit, index) => {
    const x = laneX[commit.lane];
    const y = index * rowHeight + rowHeight / 2;
    const color = "var(--lane-" + commit.lane + ")";
    commit.parents.forEach((parent, parentIndex) => {
      const parentRow = indices.get(parent);
      if (parentRow === undefined) return;
      const parentX = laneX[byId[parent].lane];
      const parentY = parentRow * rowHeight + rowHeight / 2;
      const curve = Math.min(parentY - y, 34);
      let path = "M " + String(x) + " " + String(y);
      if (x === parentX) {
        path += " V " + String(parentY);
      } else if (parentIndex) {
        path += " C " + String(x) + " " + String(y + curve / 2) + ", " + String(parentX) + " " + String(y + curve / 2) +
          ", " + String(parentX) + " " + String(y + curve) + " V " + String(parentY);
      } else {
        path += " V " + String(parentY - curve) + " C " + String(x) + " " + String(parentY - curve / 2) +
          ", " + String(parentX) + " " + String(parentY - curve / 2) + ", " + String(parentX) + " " + String(parentY);
      }
      svgEdges.push('<path class="lane-edge' + (parentIndex ? ' merge-edge' : '') + '" d="' + path + '" stroke="' + (parentIndex ? "var(--lane-" + byId[parent].lane + ")" : color) + '"' + (commit.id === "wip" ? ' stroke-dasharray="3 4"' : '') + '/>');
    });
    if (commit.parents.length > 1 || commit.id === "wip") {
      svgNodes.push('<circle class="' + (commit.id === "wip" ? "wip-node" : "merge-node") + '" cx="' + String(x) + '" cy="' + String(y) + '" r="5.6" stroke="' + color + '"/>');
      if (commit.id !== "wip") svgNodes.push('<circle cx="' + String(x) + '" cy="' + String(y) + '" r="2" fill="' + color + '"/>');
    } else {
      svgNodes.push('<circle class="node" cx="' + String(x) + '" cy="' + String(y) + '" r="5" fill="' + color + '"/>');
    }
  });
  lanes.setAttribute("height", String(shown.length * rowHeight));
  lanes.innerHTML = svgEdges.join("") + svgNodes.join("");

  const tabStop = indices.has(state.selected) ? state.selected : shown.at(0)?.id;
  list.innerHTML = shown.map((commit) => {
    const end = state.range?.indexOf(commit.id) ?? -1;
    const marker = end === -1 ? "" : '<span class="endpoint">' + (end === 0 ? "A" : "B") + '</span>';
    const refs = commit.refs.filter(([label]) => state.filter === "all" || label !== "origin/main");
    const refHtml = refs.map(([label, kind]) => '<span class="ref ' + kind + '" title="' + esc(label) + '">' +
      (kind === "pinned" ? icon("pin") : kind === "tag" ? icon("tag") : "") + '<span>' + esc(label) + '</span></span>').join("");
    const description = [commit.message, commit.parents.length > 1 ? "Fusion" : "", refs.map(([label]) => label).join(", "), commit.author, commit.date, commit.sha].filter(Boolean).join(" · ");
    return '<li><button type="button" class="commit row-layout' + (state.selected === commit.id ? " is-selected" : "") +
      (matches.has(commit.id) ? " is-match" : "") + (commit.parents.length > 1 ? " is-merge" : "") + (commit.id === "wip" ? " is-wip" : "") +
      '" data-commit="' + commit.id + '" tabindex="' + (tabStop === commit.id ? "0" : "-1") + '" aria-pressed="' + String(state.selected === commit.id) +
      '" aria-label="' + esc(description + (end === 0 ? ", origine A" : end === 1 ? ", cible B" : "")) + '"><span aria-hidden="true"></span>' +
      '<span class="commit-content">' + marker + '<span class="message" title="' + esc(commit.message) + '">' + highlighted(commit.message) +
      '</span><span class="row-refs">' + refHtml + '</span></span><span class="meta">' + highlighted(commit.author) +
      '</span><span class="meta">' + esc(commit.date) + '</span><span class="meta hash">' + highlighted(commit.sha) + '</span></button></li>';
  }).join("");
  graphScroll.scrollTop = scroll;
  if (rowFocus) focusElement(list.querySelector('[data-commit="' + rowFocus + '"]'));

  const count = shown.filter(({ id }) => id !== "wip").length;
  $("#commit-count").textContent = String(count) + " commits";
  $("#filter-button span").textContent = state.filter === "focus" ? "4 refs masquées" : "Toutes les références";
  filterOptions.querySelectorAll("[data-filter]").forEach((button) => { button.setAttribute("aria-pressed", String(button.getAttribute("data-filter") === state.filter)); });
  syncSearch();
  syncHint();
}

function syncSearch() {
  const matches = currentMatches();
  const searching = Boolean(state.query.trim());
  $("#search-controls").hidden = !searching;
  $("#search-shortcut").hidden = searching;
  $("#search-count").textContent = matches.length > 0
    ? (state.match < 0 ? String(matches.length) + " rés." : String(state.match + 1) + "/" + String(matches.length))
    : "0 résultat";
  for (const id of ["#previous-match", "#next-match"]) $(id).toggleAttribute("disabled", !matches.length);
}

function syncHint() {
  const hint = $("#run-hint");
  if (state.query.trim()) {
    const graph = graphScroll.getBoundingClientRect();
    const matches = [...list.querySelectorAll(".is-match")];
    const hidden = matches.filter((row) => {
      const bounds = row.getBoundingClientRect();
      return bounds.bottom <= graph.top || bounds.top >= graph.bottom;
    }).length;
    if (hidden) {
      hint.textContent = String(hidden) + (hidden === 1 ? " résultat hors écran" : " résultats hors écran");
      return;
    }
  }
  hint.textContent = state.returning ? "Enquête dans le fichier · comparaison conservée" : state.range
    ? "Historique et Blame permettent de remonter au commit" : "Maj + clic pour comparer deux commits";
}

/** @param {number} direction */
function moveMatch(direction) {
  const matches = currentMatches();
  if (!matches.length) return;
  const origin = state.match === -1 && direction === -1 ? 0 : state.match;
  state.match = (origin + direction + matches.length) % matches.length;
  state.selected = matches[state.match].id;
  renderGraph();
  scrollCommit(state.selected);
}

/** @param {string} id */
function scrollCommit(id, focus = false) {
  const button = list.querySelector('[data-commit="' + id + '"]');
  if (!(button instanceof HTMLElement)) return;
  if (focus) button.focus({ preventScroll: true });
  const buttonBox = button.getBoundingClientRect();
  const graphBox = graphScroll.getBoundingClientRect();
  if (buttonBox.bottom > graphBox.bottom || buttonBox.top < graphBox.top) {
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function revealComparison() {
  if (!state.range) return;
  const rows = state.range
    .map((id) => list.querySelector('[data-commit="' + id + '"]'))
    .filter((row) => row !== null);
  if (rows.length === 2) {
    const graph = graphScroll.getBoundingClientRect();
    const bounds = rows.map((row) => row.getBoundingClientRect());
    const top = Math.min(...bounds.map((rect) => rect.top));
    const bottom = Math.max(...bounds.map((rect) => rect.bottom));
    if (bottom - top <= graph.height) {
      if (top < graph.top) graphScroll.scrollTop += top - graph.top;
      if (bottom > graph.bottom) graphScroll.scrollTop += bottom - graph.bottom;
      return;
    }
  }
  scrollCommit(state.selected);
}

/** @param {[string, string]} range */
function openComparison(range = [baseCommit, headCommit]) {
  state.range = range;
  state.selected = range[1];
  state.inspector = "comparison";
  state.file = sessionPath;
  state.tab = "Diff";
  state.hiddenTrace = null;
  state.returning = null;
  renderAll();
  revealComparison();
}

/** @param {string} id */
function selectCommit(id, shift = false) {
  if (shift && state.selected && id !== state.selected) {
    openComparison([state.selected, id]);
  } else {
    state.selected = id;
    state.inspector = "commit";
    state.parent = 0;
    state.returning = null;
    state.hiddenTrace = null;
    state.range = null;
    state.tab = "Diff";
    renderAll();
  }
  scrollCommit(id, true);
}

/** @param {string[]} before @param {string[]} after */
function diffLines(before, after) {
  const matrix = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      matrix[i][j] = before[i] === after[j] ? 1 + matrix[i + 1][j + 1] : Math.max(matrix[i + 1][j], matrix[i][j + 1]);
    }
  }
  /** @type {{kind:"same"|"add"|"del",left:number|"",right:number|"",code:string}[]} */
  const lines = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      lines.push({ kind: "same", left: i + 1, right: j + 1, code: before[i] });
      i++;
      j++;
    } else if (i < before.length && (j >= after.length || matrix[i + 1][j] >= matrix[i][j + 1])) {
      lines.push({ kind: "del", left: i + 1, right: "", code: before[i++] });
    } else {
      lines.push({ kind: "add", left: "", right: j + 1, code: after[j++] });
    }
  }
  return lines;
}

/** @param {string | undefined} from @param {string} to */
function changedFiles(from, to) {
  const before = tree(from);
  const after = tree(to);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((path) => {
    const lines = diffLines(before[path] || [], after[path] || []);
    const add = lines.filter(({ kind }) => kind === "add").length;
    const del = lines.filter(({ kind }) => kind === "del").length;
    return add || del ? [{ path, lines, add, del }] : [];
  });
}

/** @param {string} id @param {string} label */
function endpointButton(id, label) {
  const commit = byId[id];
  const ref = commit.refs.find(([, kind]) => ["tag", "head", "wip"].includes(kind))?.[0] || "";
  return '<button class="endpoint-link" data-jump="' + id + '" title="' + esc(commit.message) +
    '"><span class="endpoint">' + label + '</span><code>' + esc(commit.sha || "WIP") +
    '</code>' + (ref ? '<span class="endpoint-ref">' + esc(ref) + '</span>' : "") + '</button>';
}

/** @typedef {ReturnType<typeof changedFiles>[number]} DemoFile */
/** @param {DemoFile[]} files @param {string | undefined} active */
function fileList(files, active) {
  return '<aside class="file-pane"><div class="pane-title"><span>Fichiers modifiés</span><span>' + String(files.length) + '</span></div>' +
    files.map((file) => {
      const slash = file.path.lastIndexOf("/") + 1;
      return '<button class="file-item" data-file="' + esc(file.path) + '" title="' + esc(file.path) + '" aria-pressed="' + String(file.path === active) +
        '">' + icon("file") + '<span class="file-name"><small>' + esc(file.path.slice(0, slash)) + '</small>' + esc(file.path.slice(slash)) +
        '</span><span class="change-count">+' + String(file.add) + " −" + String(file.del) + "</span></button>";
    }).join("") + "</aside>";
}

/** @param {DemoFile | undefined} file */
function diffView(file) {
  if (!file) return '<p class="inspect-note">Aucune modification de fichier pour cet état de démonstration.</p>';
  const changed = file.lines.findIndex(({ kind }) => kind !== "same");
  const start = Math.max(0, changed - 3);
  const last = file.lines.findLastIndex(({ kind }) => kind !== "same");
  const rows = file.lines.slice(start, last + 4);
  const oldStart = rows.find(({ left }) => left)?.left || 0;
  const newStart = rows.find(({ right }) => right)?.right || 0;
  return '<div class="diff-content"><div class="diff-hunk">@@ −' + String(oldStart) + "," + String(rows.filter(({ left }) => left).length) +
    " +" + String(newStart) + "," + String(rows.filter(({ right }) => right).length) + " @@</div>" + rows.map((row) =>
    '<div class="diff-row ' + row.kind + '"><span class="line-no">' + String(row.left) + '</span><span class="line-no">' +
    String(row.right) + '</span><span class="sign">' + (row.kind === "add" ? "+" : row.kind === "del" ? "−" : "") + '</span><code>' +
    esc(row.code || " ") + "</code></div>").join("") + "</div>";
}

/** @param {string} id */
function commitLineage(id) {
  const lineage = [];
  while (id) {
    lineage.push(byId[id]);
    id = byId[id].parents[0];
  }
  return lineage;
}

/** @param {string | undefined} path @param {string} target */
function fileHistory(path, target) {
  if (!path) return [];
  return commitLineage(target).filter(({ id }) => {
    const previous = byId[id].parents[0];
    return path in (changes[id] || {}) && JSON.stringify(tree(id)[path]) !== JSON.stringify(tree(previous)[path]);
  });
}

/** @param {DemoFile | undefined} file @param {string} target */
function historyView(file, target) {
  const history = fileHistory(file?.path, target);
  if (!history.length) return '<p class="inspect-note">Aucun commit ne modifie ce fichier dans cet historique de démonstration.</p>';
  return '<div class="history-rows" aria-label="Historique du fichier">' + history.map((entry) =>
    '<button class="history-item" data-trace="' + entry.id + '" aria-pressed="' + String(state.inspector === "file" && state.selected === entry.id) +
    '" title="Voir ce commit dans le graphe"><code class="history-hash">' + esc(entry.sha || "WIP") +
    '</code><span class="history-message">' + esc(entry.message) +
    '</span><span class="history-date">' + esc(entry.date) + "</span>" + icon("arrow", true) + "</button>").join("") + "</div>";
}

/** @param {DemoFile | undefined} file @param {string} target */
function blameView(file, target) {
  if (!file) return '<p class="inspect-note">Sélectionnez un fichier.</p>';
  const lines = tree(target)[file.path] || [];
  const history = fileHistory(file.path, target);
  if (!lines.length) return '<p class="inspect-note">Ce fichier est absent de la version examinée.</p>';
  const lineage = commitLineage(target);
  return '<div class="history-rows"><p class="blame-info">Blame · ' + esc(byId[target].sha || "WIP") + '</p>' + lines.map((line, index) => {
    let source = target;
    let position = index + 1;
    for (const candidate of lineage) {
      const parent = candidate.parents[0];
      if (!parent) break;
      const match = diffLines(tree(parent)[file.path] || [], tree(candidate.id)[file.path] || [])
        .find(({ right }) => right === position);
      if (!match?.left) break;
      source = parent;
      position = match.left;
    }
    const label = byId[source].sha || "WIP";
    const hint = history.some(({ id }) => id === source) ? "Voir le commit " + label : "Voir la version " + label;
    return '<button class="history-item" data-trace="' + source + '" title="' + hint + '"><code class="history-hash">' + label +
      '</code><span class="history-date">' + String(index + 1) + '</span><code class="history-message">' + esc(line || " ") + "</code></button>";
  }).join("") + "</div>";
}

function renderInspector() {
  inspector.hidden = !state.inspector;
  if (inspector.hidden) return;
  const focusKey = document.activeElement?.closest("#inspector [data-focus]")?.getAttribute("data-focus");
  const viewingRange = state.range;
  const commit = byId[state.selected];
  const from = viewingRange ? viewingRange[0] : commit.parents[state.parent];
  const to = viewingRange ? viewingRange[1] : commit.id;
  const files = changedFiles(from, to);
  const file = files.find(({ path }) => path === state.file) || files.at(0);
  if (file) state.file = file.path;
  const heading = viewingRange ? '<div class="endpoints">' + endpointButton(from, "A") + icon("arrow", true) +
    endpointButton(to, "B") + '</div>' : '<strong title="' + esc(commit.message) + '">' + esc(commit.sha || "WIP") +
    ' · ' + esc(commit.message) + '</strong>';
  const tabs = ["Diff", "Historique", "Blame"].map((tab) =>
    '<button data-tab="' + tab + '" data-focus="tab-' + tab + '" aria-pressed="' + String(state.tab === tab) + '">' + tab + '</button>').join("");
  const displayedVersion = state.inspector === "file" ? commit : byId[to];
  const parentChoice = !viewingRange && commit.parents.length > 1 ? '<label>Parent <select class="parent-select" id="parent-select">' +
    commit.parents.map((id, index) => '<option value="' + String(index) + '"' + (index === state.parent ? ' selected' : '') + '>' + String(index + 1) + ' · ' + id + '</option>').join("") + '</select></label>' : "";
  const content = state.tab === "Historique" ? historyView(file, to) : state.tab === "Blame" ? blameView(file, to) : diffView(file);

  inspector.innerHTML =
    '<div class="split-handle" id="split-handle" role="separator" aria-label="Hauteur de l’inspecteur" aria-orientation="horizontal" tabindex="0"></div>' +
    '<header class="inspector-head">' + heading + '<span class="file-summary">' + String(files.length) + ' fichier' + (files.length === 1 ? "" : "s") + '</span>' +
    parentChoice + '<div class="inspector-actions">' +
    (state.hiddenTrace ? '<button class="button" data-action="show-trace" data-focus="show-trace">Afficher le commit masqué</button>' :
      state.returning ? '<button class="button" data-action="back" data-focus="back">' + icon("back") + 'Retour à la comparaison</button>' :
      viewingRange ? '<button class="button" data-action="swap" data-focus="swap">' + icon("swap") + 'Inverser A/B</button>' : "") +
    '<button class="icon-button" data-action="close" aria-label="Fermer l’inspecteur">' + icon("close") + '</button></div></header>' +
    '<div class="inspect-body">' + fileList(files, file?.path) + '<section class="file-view" aria-label="Détail du fichier">' +
    '<div class="file-heading">' + icon("file") + '<strong title="' + esc(file?.path || "") + '">' + esc(file?.path || "Aucun fichier") +
    '</strong><code>' + esc(displayedVersion.sha || "WIP") + '</code><nav class="tabs" aria-label="Vue du fichier">' + tabs +
    '</nav></div>' + content + "</section></div>";

  if (focusKey) focusElement(inspector.querySelector('[data-focus="' + focusKey + '"]'));
  setSeparator();
}

function renderAll() {
  renderGraph();
  renderInspector();
  syncHint();
}

/** @param {string} id */
function traceCommit(id, show = false) {
  if (!visible().some((commit) => commit.id === id) && !show) {
    state.hiddenTrace = id;
    renderInspector();
    focusElement(inspector.querySelector('[data-action="show-trace"]'));
    return;
  }
  if (state.range && !state.returning) {
    state.returning = { selected: state.selected, file: state.file, scroll: graphScroll.scrollTop, filter: state.filter, focus: "tab-" + state.tab };
  }
  if (show) state.filter = "all";
  state.hiddenTrace = null;
  state.selected = id;
  state.inspector = state.range ? "file" : "commit";
  state.parent = 0;
  renderAll();
  scrollCommit(id, true);
}

function returnToRange() {
  const previous = state.returning;
  if (!previous) return;
  state.returning = null;
  state.inspector = "comparison";
  state.selected = previous.selected;
  state.file = previous.file;
  state.filter = previous.filter;
  state.tab = "Diff";
  renderAll();
  graphScroll.scrollTop = previous.scroll;
  focusElement(inspector.querySelector('[data-focus="' + previous.focus + '"]'));
}

function setSeparator() {
  const handle = $("#split-handle");
  /** @param {number} height */
  const resize = (height) => {
    const bounded = Math.round(Math.max(169, Math.min(height, innerHeight * .64)));
    document.documentElement.style.setProperty("--inspector-size", String(bounded) + "px");
    handle.setAttribute("aria-valuenow", String(bounded));
  };
  handle.setAttribute("aria-valuemin", "169");
  handle.setAttribute("aria-valuemax", String(Math.round(innerHeight * .64)));
  handle.setAttribute("aria-valuenow", String(Math.round(inspector.getBoundingClientRect().height)));
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    resize(inspector.getBoundingClientRect().height + (event.key === "ArrowUp" ? 20 : -20));
  });
  handle.addEventListener("pointerdown", (event) => {
    handle.setPointerCapture(event.pointerId);
    const start = event.clientY;
    const height = inspector.getBoundingClientRect().height;
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", () => { handle.removeEventListener("pointermove", move); }, { once: true });
    /** @param {PointerEvent} next */
    function move(next) { resize(height + start - next.clientY); }
  });
}

graphScroll.addEventListener("scroll", syncHint, { passive: true });

list.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const row = event.target.closest("[data-commit]");
  if (row instanceof HTMLElement && row.dataset.commit) selectCommit(row.dataset.commit, event.shiftKey);
});

list.addEventListener("keydown", (event) => {
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  if (!(event.target instanceof Element)) return;
  const row = event.target.closest("[data-commit]");
  if (!(row instanceof HTMLElement)) return;
  const shown = visible();
  const current = shown.findIndex(({ id }) => id === row.dataset.commit);
  const next = event.key === "Home" ? 0 : event.key === "End" ? shown.length - 1 :
    Math.max(0, Math.min(shown.length - 1, current + (event.key === "ArrowUp" ? -1 : 1)));
  event.preventDefault();
  row.tabIndex = -1;
  const target = list.querySelector('[data-commit="' + shown[next].id + '"]');
  if (target instanceof HTMLElement) target.tabIndex = 0;
  scrollCommit(shown[next].id, true);
});

inspector.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.file) {
    state.file = button.dataset.file;
    state.hiddenTrace = null;
    renderInspector();
    focusElement([...inspector.querySelectorAll("[data-file]")].find((item) => item.getAttribute("data-file") === state.file));
  } else if (button.dataset.tab) {
    state.tab = button.dataset.tab;
    state.hiddenTrace = null;
    renderInspector();
  } else if (button.dataset.trace) {
    traceCommit(button.dataset.trace);
  } else if (button.dataset.jump) {
    if (!visible().some(({ id }) => id === button.dataset.jump)) {
      state.filter = "all";
      renderGraph();
    }
    scrollCommit(button.dataset.jump, true);
  } else if (button.dataset.action === "back") {
    returnToRange();
  } else if (button.dataset.action === "show-trace") {
    if (state.hiddenTrace) traceCommit(state.hiddenTrace, true);
  } else if (button.dataset.action === "swap") {
    state.range?.reverse();
    renderAll();
  } else if (button.dataset.action === "close") {
    state.inspector = null;
    state.range = null;
    state.returning = null;
    state.hiddenTrace = null;
    renderAll();
    scrollCommit(state.selected, true);
  }
});

inspector.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLSelectElement) || event.target.id !== "parent-select") return;
  state.parent = Number(event.target.value);
  renderInspector();
  $("#parent-select").focus({ preventScroll: true });
});

filterButton.addEventListener("click", () => {
  filterOptions.hidden = !filterOptions.hidden;
  filterButton.setAttribute("aria-expanded", String(!filterOptions.hidden));
  if (!filterOptions.hidden) focusElement(filterOptions.querySelector('[aria-pressed="true"]'));
});

function closeFilter() {
  filterOptions.hidden = true;
  filterButton.setAttribute("aria-expanded", "false");
}
filterOptions.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const option = event.target.closest("[data-filter]");
  if (!(option instanceof HTMLElement) || !option.dataset.filter) return;
  state.filter = option.dataset.filter;
  state.match = -1;
  closeFilter();
  renderGraph();
  filterButton.focus();
});
document.addEventListener("click", (event) => {
  if (event.target instanceof Element && !event.target.closest(".filter")) closeFilter();
});

queryInput.value = state.query;
queryInput.addEventListener("input", () => {
  state.query = queryInput.value;
  state.match = -1;
  renderGraph();
});
queryInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  moveMatch(event.shiftKey ? -1 : 1);
});
$("#next-match").addEventListener("click", () => { moveMatch(1); });
$("#previous-match").addEventListener("click", () => { moveMatch(-1); });
compareButton.addEventListener("click", () => { openComparison(); });
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
    event.preventDefault();
    queryInput.focus();
    queryInput.select();
  }
  if (event.key === "Escape" && !filterOptions.hidden) {
    closeFilter();
    filterButton.focus();
  }
});

renderAll();
if (state.range) requestAnimationFrame(revealComparison);
