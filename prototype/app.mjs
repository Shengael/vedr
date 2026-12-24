import { ancestry, commitMenu, fileMenu, remoteBranchName, tipBranch } from "./commit-menu.mjs";
import { formText } from "./form-text.mjs";
import { ROW_HEIGHT, edgePath, layoutGraph, shortId, xFor } from "./git-graph.mjs";
import { activeBranchFolders, branchGroups, branchHints, groupCoLocatedRefs } from "./branch-tree.mjs";
import { createNetworkDialog } from "./network.mjs";
import { createRewriteEditor } from "./rewrite.mjs";
import { createTabManager } from "./tabs.mjs";
import { createRepoHub } from "./repo-hub.mjs";
import { createProfilesController } from "./profiles.mjs";
import { createConflictsController } from "./conflicts.mjs";
import { createTerminalController } from "./terminal.mjs";
import { createActivityController } from "./activity.mjs";
import { createLaunchpadController } from "./launchpad.mjs";
import { createMrPrController } from "./mr-pr.mjs";
import { authorAvatarHtml, createAdvancedToolsController } from "./advanced-tools.mjs";
import { createRepoSwitcher } from "./repo-switcher.mjs";
import { createSettingsController } from "./settings.mjs";
import {
  isImagePath,
  renderFileContentHtml,
  renderFileTreeHtml,
  renderImageDiffHtml,
  renderRichDiff,
} from "./diff-viewer.mjs";

/** @typedef {import("./app-types.js").TraceOrigin} TraceOrigin */
/** @typedef {import("./app-types.js").Tracking} Tracking */
/** @typedef {import("./app-types.js").Ref} Ref */
/** @typedef {import("./app-types.js").Commit} Commit */
/** @typedef {import("./app-types.js").Repo} Repo */
/** @typedef {import("./app-types.js").Opened} Opened */
/** @typedef {import("./app-types.js").ChangedFile} ChangedFile */
/** @typedef {import("./app-types.js").Comparison} Comparison */
/** @typedef {import("./app-types.js").CommitDetails} CommitDetails */
/** @typedef {import("./app-types.js").FileContent} FileContent */
/** @typedef {import("./app-types.js").BlameLine} BlameLine */
/** @typedef {import("./app-types.js").SearchHit} SearchHit */
/** @typedef {import("./app-types.js").Search} Search */
/** @typedef {import("./app-types.js").Stash} Stash */
/** @typedef {import("./app-types.js").GraphPreferences} GraphPreferences */
/** @typedef {import("./app-types.js").StashAction} StashAction */
/** @typedef {import("./app-types.js").PendingChange} PendingChange */
/** @typedef {import("./app-types.js").RewriteAction} RewriteAction */
/** @typedef {import("./app-types.js").GitResults} GitResults */
/** @typedef {import("./app-types.js").BranchAction} BranchAction */
/**
 * @param {string} selector
 * @param {ParentNode} root
 */
function $(selector, root = document) {
  const match = root.querySelector(selector);
  return match instanceof HTMLElement ? match : null;
}

/**
 * @param {EventTarget | null} target
 * @param {string} selector
 */
function closestElement(target, selector) {
  const match = target instanceof Element ? target.closest(selector) : null;
  return match instanceof HTMLElement ? match : null;
}

/**
 * @param {Element | null} element
 */
function activeHtmlElement(element = document.activeElement) {
  return element instanceof HTMLElement ? element : null;
}

/**
 * @template {keyof HTMLElementTagNameMap | "svg"} Tag
 * @param {string} selector
 * @param {Tag} tag
 * @returns {(HTMLElementTagNameMap & {svg: SVGSVGElement})[Tag]}
 */
function requiredElement(selector, tag) {
  const element = document.querySelector(selector);
  if (!element || element.localName !== tag) {
    throw new Error("Élément manquant : " + selector);
  }
  return /** @type {(HTMLElementTagNameMap & {svg: SVGSVGElement})[Tag]} */ (element);
}
/** @param {string} name */
const icon = (name, small = false) => '<svg class="icon' + (small ? ' small' : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
/** @param {unknown} value */
function formatMessage(value) {
  if (value == null) return "";
  if (value instanceof Error) return value.toString();
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint" || typeof value === "symbol") return String(value);
  return Object.prototype.toString.call(value);
}

/** @param {unknown} value */
const esc = (value) => formatMessage(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[/** @type {"&" | "<" | ">" | '"' | "'"} */ (char)]));
const invoke = window.__TAURI__?.core.invoke;
/** @param {string} command @param {Record<string, unknown>} args @returns {Promise<Opened | null> | undefined} */
function openPathInvoke(command, args) {
  return invoke?.(command, args);
}
const mac = /Mac/i.test(navigator.platform || navigator.userAgent);
/** @param {string} label */
function shortcutLabel(label) {
  return mac ? label : label.replaceAll("⌘", "Ctrl +").replaceAll("⇧", "Maj +").replaceAll("⌥", "Alt +");
}
if (!mac) {
  for (const element of document.querySelectorAll("[title*='⌘']")) {
    if (element instanceof HTMLElement) element.title = shortcutLabel(element.title);
  }
  for (const element of document.querySelectorAll("#search-shortcut, [data-switcher-action=open-folder] small")) {
    element.textContent = shortcutLabel(element.textContent || "");
  }
}
if (window.__TAURI_INTERNALS__ && mac) {
  document.body.classList.add("is-native-mac");
}
const WIP = "wip";
const WIP_AREAS = [
  ["staged", "Indexés", "HEAD → index"],
  ["unstaged", "Non indexés", "Index → copie de travail"],
  ["untracked", "Non suivis", "Nouveaux fichiers"],
];
const PAGE_SIZE = 200;
const WINDOW_LIMIT = 1800;
/** @param {Ref | null | undefined} ref */
const graphKey = (ref) => ref ? ref.kind + ":" + ref.name : "";
/** @param {string} path */
const prefKey = (path) => "vedr.graph:" + path;
const graphColumns = /** @type {const} */ (["author", "date", "sha"]);

/** @param {string} path @returns {GraphPreferences} */
function graphPreferences(path) {
  try {
    const value = localStorage.getItem(prefKey(path));
    /** @type {unknown} */
    const parsed = value === null ? null : JSON.parse(value);
    const saved = /** @type {Partial<GraphPreferences> | null} */ (parsed);
    return { pin: saved?.pin, columns: saved?.columns || {} };
  } catch {
    return { columns: {} };
  }
}

function saveGraphPreferences() {
  try {
    if (!state.repo) return;
    localStorage.setItem(prefKey(state.repo.path), JSON.stringify(state.preferences));
  } catch {
    // Keep the active settings even when persistent storage is unavailable.
  }
}

function applyGraphColumns() {
  const graph = requiredElement("#graph", "section");
  for (const column of graphColumns) {
    const value = state.preferences.columns[column];
    graph.setAttribute("data-column-" + column, value === true ? "show" : value === false ? "hide" : "auto");
  }
  syncColumnControls();
}

function syncColumnControls() {
  for (const column of graphColumns) {
    const control = requiredElement("#columns-options [data-column=" + column + "]", "input");
    const heading = $(".column-bar .col-" + column);
    if (heading) control.checked = getComputedStyle(heading).display !== "none";
  }
}

const dateFormat = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const state = {
  preferences: /** @type {GraphPreferences} */ ({ columns: {} }),
  defaultPrimary: /** @type {Ref | undefined} */ (undefined),
  refsByCommit: /** @type {Map<string, Ref[]>} */ (new Map()),
  savedGraphScroll: /** @type {number | undefined} */ (undefined),
  session: /** @type {number | null} */ (null), repo: /** @type {Repo | null} */ (null), offset: 0, commits: /** @type {Commit[]} */ ([]), more: false, loading: false, opening: false, switching: false, fetching: false,
  hasWip: false, worktreeOperation: /** @type {string | null} */ (null), commitDraft: "", stashes: /** @type {Stash[] | null} */ (null), activeStash: /** @type {Stash | null} */ (null),
  selected: /** @type {string | null} */ (null), graphFocus: /** @type {string | null} */ (null), range: /** @type {string[] | null} */ (null), choosing: false, comparison: /** @type {Comparison | null} */ (null), commit: /** @type {Commit | null} */ (null), inspectingWip: false,
  restore: /** @type {TraceOrigin | null} */ (null), fileKey: /** @type {string | null} */ (null), tab: "Diff", detail: /** @type {string | Commit[] | BlameLine[] | {error: string} | null} */ (null), inspector: false, inspectorBusy: false,
  commitDetails: /** @type {CommitDetails | null} */ (null), fileListMode: "path", viewAllFiles: false, allTreeFiles: /** @type {ChangedFile[] | null} */ (null),
  centralDiffOpen: false, branchPanelWasOpen: true,
  diffMode: "split", diffViewKind: "diff", diffIgnoreWhitespace: false, diffContextLines: 3, diffWordWrap: false,
  diffSearch: "", diffSearchIndex: 0, diffMatchCount: 0, diffHunkCount: 0, diffHunkIndex: 0,
  fileContentDetail: /** @type {FileContent | null} */ (null), imageDiff: /** @type {{beforeUrl: string | null, afterUrl: string | null} | null} */ (null), imageDiffMode: "2up", imageDiffRatio: 50,
  showAvatars: false, smartBranches: false, graphDepth: 200,
  externalEditor: (() => { try { return localStorage.getItem("vedr.editor") || "vscode"; } catch { return "vscode"; } })(),
  primary: /** @type {Ref | undefined} */ (undefined), spine: /** @type {Set<string> | null} */ (null), solo: /** @type {Ref | null} */ (null),
  filter: "all", scope: /** @type {Set<string> | null} */ (null), scopeBusy: false, query: "", search: /** @type {Search | null} */ (null), searching: false, match: -1,
  branchQuery: "", branchFolders: /** @type {Map<string, boolean>} */ (new Map()),
};
/** @type {ReturnType<typeof layoutGraph>} */
let layout = { nodes: [], edges: [], width: 1 };
/** @type {Commit[]} */
let visible = [];
/** @type {Map<string, Ref>} */
let hints = new Map();
let lastRows = "";
let rowSource = "";
let detailVersion = 0;
let searchVersion = 0;
let historyVersion = 0;
let wipVersion = 0;
let stashVersion = 0;
let pinVersion = 0;
/** @type {PendingChange | null} */
let pendingChange = null;
let searchTimer = 0;
let scrollFrame = 0;
let laneStep = 17;

const scroller = requiredElement("#graph-scroll", "div");
const list = requiredElement("#commit-list", "ol");
list.style.setProperty("--row-size", String(ROW_HEIGHT) + "px");
const lanes = requiredElement("#commit-lanes", "svg");
const inspector = requiredElement("#inspector", "section");
const centralDiff = requiredElement("#central-diff-view", "section");
const branchRail = requiredElement("#branch-rail", "aside");
const queryInput = requiredElement("#query", "input");
const compareButton = requiredElement("#compare-button", "button");
const filterButton = requiredElement("#filter-button", "button");
const filterOptions = requiredElement("#filter-options", "div");
const notice = requiredElement("#notice", "div");
let noticeTimer = 0;
function dismissNotice() {
  window.clearTimeout(noticeTimer);
  notice.hidden = true;
  notice.querySelectorAll("button:not(.icon-button)").forEach((button) => { button.remove(); });
}
function scheduleNotice() {
  window.clearTimeout(noticeTimer);
  if (!notice.hidden && !notice.matches(":hover, :focus-within")) {
    noticeTimer = window.setTimeout(dismissNotice, notice.querySelector("[data-reveal]") ? 10000 : 4500);
  }
}
notice.addEventListener("mouseenter", () => { window.clearTimeout(noticeTimer); });
notice.addEventListener("mouseleave", scheduleNotice);
notice.addEventListener("focusin", () => { window.clearTimeout(noticeTimer); });
notice.addEventListener("focusout", () => { queueMicrotask(scheduleNotice); });
const branchTree = requiredElement("#branch-tree", "div");
const branchQuery = requiredElement("#branch-query", "input");
const fetchButton = requiredElement("#fetch-repository", "button");
const restoreDialog = requiredElement("#restore-dialog", "dialog");
const checkoutDialog = requiredElement("#checkout-dialog", "dialog");
const checkoutName = requiredElement("#checkout-new-name", "input");
const checkoutCreate = requiredElement('[value="create"]', "button");
const rewriteDialog = requiredElement("#rewrite-dialog", "dialog");
const stashList = requiredElement("#stash-list", "div");
const stashFields = requiredElement("#stash-creation-fields", "div");
const stashMessage = requiredElement("#stash-message", "input");
const stashUntracked = requiredElement("#stash-untracked", "input");
const confirmChange = requiredElement("#confirm-restore", "button");
const commitFields = requiredElement("#commit-fields", "div");
const commitMessage = requiredElement("#commit-message", "textarea");
const rewrite = createRewriteEditor({
  $, esc, icon, state, git, busy: () => repositoryBusy() || restoreDialog.open,
  onStart: () => {
    notice.hidden = true;
    if (state.inspector) closeInspector(false, true);
  },
  onUpdate: () => { renderRows(); updateCompareAvailability(); renderHint(); },
  applyOperation: applyRewrite,
});

const profiles = createProfilesController({
  $, esc, icon, invoke,
  beforeProfileChange: async () => {
    if (repositoryBusy() || rewrite.editing) throw new Error("Terminez l’opération Git avant de changer de profil.");
    await tabs.flush();
  },
  onProfileChanged: async () => {
    const section = settingsCtrl.currentSection();
    settingsCtrl.close(true);
    state.opening = true;
    try {
      if (state.inspector) closeInspector(false);
      state.session = null;
      state.repo = null;
      detailVersion++;
      searchVersion++;
      clearTimeout(searchTimer);
      terminal.hide();
      dismissNotice();
      repoHub.reset();
      await mrPr.refresh();
      await tabs.releaseTabs();
      window.dispatchEvent(new CustomEvent("vedr:profile-changed"));
      await restoreProfileTabs();
      if (section) await settingsCtrl.open(section.startsWith("repo-") && !tabs.activeTab() ? "profiles" : section);
    } finally {
      state.opening = false;
      updateRepositoryControls();
    }
  },
  onOpenSettings: (section) => { void settingsCtrl.open(section || "general"); },
  onOpenNewWorkspace: () => { repoHub.openNewWorkspaceDialog(); },
  onStatus: showMessage,
  getRepoPath: () => state.repo?.path || null,
});

const conflicts = createConflictsController({
  $, esc, icon, git,
  onReload: async (opened, message) => {
    await loadRepository(opened);
    if (message) showMessage(message);
  },
  onStatus: showMessage,
});

const terminal = createTerminalController({
  $, esc, icon, invoke,
  getCwd: () => state.repo?.path || null,
  onStatus: showMessage,
});

const activity = createActivityController({
  $, esc, icon, git,
  onStatus: showMessage,
});

createLaunchpadController({
  $, esc, icon, invoke,
  onOpenRepoPath: (path) => openRepositoryPath(path),
  onOpenLaunchpadView: () => {
    tabs.setActiveView("launchpad");
    settingsCtrl.close(true);
    repoHub.hide();
    requiredElement("#repository-view", "div").hidden = true;
    $("#launchpad-view")?.removeAttribute("hidden");
    setActiveView("launchpad");
  },
  onStatus: showMessage,
  getActiveProfileId: () => profiles.activeProfile()?.id || null,
  getWorkspaces: () => repoHub.getSnapshot()?.state.workspaces || [],
  hasForgeAccounts: () => profiles.accounts().some((a) => a.hasToken),
});

const mrPr = createMrPrController({
  $, esc, icon, invoke, git,
  getRepo: () => state.repo,
  onCompareRange: async (from, to, label) => {
    state.choosing = false;
    state.range = [from, to];
    state.selected = state.graphFocus = to;
    state.restore = null;
    await inspect(from, to, null, false);
    if (currentFile()) openCentralDiff();
    showMessage("Diff MR/PR ouvert : " + label);
  },
  onReload: async (opened, message) => {
    if (opened) await loadRepository(opened);
    else await openRepository("refresh_repository");
    if (message) showMessage(message);
  },
  onStatus: showMessage,
});

const advancedTools = createAdvancedToolsController({
  $, esc, icon, git,
  getRepo: () => state.repo,
  onSelectCommit: async (id) => {
    await revealCommit(id, true);
    void selectCommit(id, false);
  },
  onReload: async (opened, message) => {
    await loadRepository(opened);
    if (message) showMessage(message);
  },
  onStatus: showMessage,
});

const network = createNetworkDialog({
  $, invoke, git, repo: () => state.repo, session: () => state.session,
  busy: () => repositoryBusy() || restoreDialog.open || rewriteDialog.open,
  onUpdate: updateRepositoryControls, onSuccess: applyNetworkResult, profiles,
});

const tabs = createTabManager({
  $, esc, icon, invoke,
  onSelectTab: (tab) => {
    void loadRepository({ session: tab.session, repo: tab.repo }, { keepRewrite: true, fromTab: true })
      .then(() => syncActiveRepository());
  },
  onCloseTab: async (_removed, next) => {
    if (next) {
      await loadRepository({ session: next.session, repo: next.repo }, { keepRewrite: true, fromTab: true });
    } else {
      state.session = null;
      state.repo = null;
      requiredElement("#repository-actions", "div").hidden = true;
      requiredElement("#branch-label", "span").hidden = true;
      requiredElement("#repo-name", "span").textContent = "Ouvrir un dépôt";
      queryInput.disabled = true;
      document.title = "Vedr — Historique Git";
      repoHub.show();
    }
  },
  onOpenHub: () => {
    settingsCtrl.close(true);
    setActiveView("hub");
    repoHub.show();
  },
  onOpenLaunchpad: () => {
    settingsCtrl.close(true);
    repoHub.hide();
    requiredElement("#repository-view", "div").hidden = true;
    const lp = requiredElement("#launchpad-view", "section");
    lp.hidden = false;
    setActiveView("launchpad");
    window.dispatchEvent(new CustomEvent("vedr:open-launchpad"));
  },
  onPersist: (payload) => repoHub.saveTabs(payload),
  onError: showMessage,
});

const repoHub = createRepoHub({
  $, esc, icon, invoke, tabs,
  onOpenPath: (path) => openRepositoryPath(path),
  onChooseFolder: () => openRepository(),
  onClone: () => { network.openClone(); },
  onStatus: showMessage,
  getActiveProfileId: () => window.__vedrActiveProfileId?.() || null,
});

/** @type {{ repos: number, workspaces: number }} */
let hubSummary = { repos: 0, workspaces: 0 };
/** @type {ReturnType<typeof setInterval> | null} */
let autoFetchTimer = null;

/** @param {"hub" | "launchpad" | "settings" | "repo"} view */
function setActiveView(view) {
  document.body.dataset.activeView = view;
  const countEl = requiredElement("#commit-count", "span");
  const pinEl = requiredElement("#pinned", "span");
  if (view === "repo") {
    if (state.repo) {
      const shown = visible.filter((item) => item.id !== WIP).length;
      countEl.textContent = String(shown) + (shown === 1 ? " commit affiché" : " commits affichés");
      pinEl.hidden = !state.primary;
    }
  } else {
    pinEl.hidden = true;
    if (view === "hub") {
      countEl.textContent = hubSummary.repos
        ? String(hubSummary.repos) + (hubSummary.repos === 1 ? " dépôt" : " dépôts") +
          (hubSummary.workspaces ? " · " + String(hubSummary.workspaces) + (hubSummary.workspaces === 1 ? " workspace" : " workspaces") : "")
        : "Gestion des dépôts";
    } else if (view === "launchpad") {
      countEl.textContent = "Launchpad";
    } else {
      countEl.textContent = "Préférences";
    }
  }
  renderHint();
}

window.addEventListener("vedr:hub-summary", (event) => {
  const detail = /** @type {CustomEvent<{ repos: number, workspaces: number } | null>} */ (event).detail;
  if (detail) hubSummary = detail;
  if (document.body.dataset.activeView === "hub") setActiveView("hub");
});
window.addEventListener("vedr:view-changed", (event) => {
  const detail = /** @type {CustomEvent<{ view?: "hub" | "launchpad" | "settings" | "repo" } | null>} */ (event).detail;
  if (detail?.view) setActiveView(detail.view);
});
window.addEventListener("vedr:open-settings", (event) => {
  const detail = /** @type {CustomEvent<{ section?: string } | null>} */ (event).detail;
  void settingsCtrl.open(detail?.section || "general");
});

const settingsCtrl = createSettingsController({
  $, esc, icon, invoke, profiles,
  getRepo: () => state.repo,
  git,
  onSettingsChanged: (next) => {
    const rootStyle = document.documentElement.style;
    if (next.externalEditor) {
      state.externalEditor = next.externalEditor;
      try { localStorage.setItem("vedr.editor", next.externalEditor); } catch { /* Continue with the active editor for this session. */ }
    }
    if (typeof next.showAvatars === "boolean") {
      state.showAvatars = next.showAvatars;
      const box = requiredElement("#opt-avatars", "input");
      box.checked = next.showAvatars;
    }
    if (typeof next.smartBranchVisibility === "boolean") {
      state.smartBranches = next.smartBranchVisibility;
      const box = requiredElement("#opt-smart-branches", "input");
      box.checked = next.smartBranchVisibility;
    }
    if (typeof next.compactRows === "boolean") {
      document.documentElement.classList.toggle("is-compact", next.compactRows);
    }
    if (typeof next.editorFont === "string" && next.editorFont.trim()) {
      const fontMap = {
        "JetBrains Mono": '"JetBrains Mono", ui-monospace, monospace',
        "SF Mono": '"SF Mono", ui-monospace, monospace',
        Menlo: "Menlo, ui-monospace, monospace",
        "Fira Code": '"Fira Code", "JetBrains Mono", ui-monospace, monospace',
      };
      const fontVal = fontMap[/** @type {keyof typeof fontMap} */ (next.editorFont)] || '"' + next.editorFont.replace(/"/g, "") + '", ui-monospace, monospace';
      rootStyle.setProperty("--diff-font-family", fontVal);
    }
    if (typeof next.editorFontSize === "number" && next.editorFontSize >= 9 && next.editorFontSize <= 24) {
      rootStyle.setProperty("--diff-font-size", String(next.editorFontSize) + "px");
    }
    if (typeof next.tabSize === "number" && next.tabSize >= 1 && next.tabSize <= 8) {
      rootStyle.setProperty("--diff-tab-size", String(next.tabSize));
    }
    if (typeof next.syntaxHighlighting === "boolean") {
      document.documentElement.classList.toggle("no-syntax-highlight", !next.syntaxHighlighting);
    }
    if (typeof next.showLineNumbers === "boolean") {
      document.documentElement.classList.toggle("hide-line-numbers", !next.showLineNumbers);
    }
    if (typeof next.terminalFontSize === "number" && next.terminalFontSize >= 9 && next.terminalFontSize <= 24) {
      rootStyle.setProperty("--terminal-font-size", String(next.terminalFontSize) + "px");
    }
    if (typeof next.autoFetchIntervalMinutes === "number") {
      if (autoFetchTimer) {
        clearInterval(autoFetchTimer);
        autoFetchTimer = null;
      }
      if (next.autoFetchIntervalMinutes > 0 && invoke) {
        const ms = Math.max(1, next.autoFetchIntervalMinutes) * 60_000;
        autoFetchTimer = setInterval(() => {
          void autoFetchActiveRepository();
        }, ms);
      }
    }
    if (typeof next.initialCommitsInGraph === "number" && next.initialCommitsInGraph >= 100) {
      state.graphDepth = next.initialCommitsInGraph;
    }
    if (next.defaultDiffMode && ["split", "inline", "hunk"].includes(next.defaultDiffMode)) {
      state.diffMode = next.defaultDiffMode;
    }
    if (typeof next.wordWrap === "boolean") {
      state.diffWordWrap = next.wordWrap;
    }
    if (state.repo) {
      rowSource = "";
      lastRows = "";
      renderRows();
      if (state.centralDiffOpen) renderCentralDiff();
    }
  },
  onExit: () => {
    const view = tabs.activeView();
    if (view === "launchpad") {
      $("#launchpad-view")?.removeAttribute("hidden");
      setActiveView("launchpad");
    } else if (state.repo && view && view !== "hub") {
      requiredElement("#repository-view", "div").hidden = false;
      setActiveView("repo");
    } else {
      setActiveView("hub");
      repoHub.show();
    }
  },
  onStatus: showMessage,
});

createRepoSwitcher({
  $, esc, icon, tabs, repoHub,
  getCurrentRepo: () => state.repo,
  onOpenPath: (path) => openRepositoryPath(path),
  onViewAll: () => {
    tabs.setActiveView("hub");
    settingsCtrl.close(true);
    setActiveView("hub");
    repoHub.show();
  },
  onChooseFolder: () => openRepository(),
  onClone: () => { network.openClone(); },
  onNewWorkspace: () => { repoHub.openNewWorkspaceDialog(); },
});

$("#settings-btn")?.addEventListener("click", () => {
  if (settingsCtrl.isOpen()) settingsCtrl.close();
  else void settingsCtrl.open("general");
});

window.addEventListener("vedr:app-menu", (event) => {
  const action = event.detail.action;
  if (action === "settings") {
    if (settingsCtrl.isOpen()) settingsCtrl.close();
    else void settingsCtrl.open("general");
  } else if (action === "open-folder") {
    void openRepository();
  } else if (action === "new-tab") {
    tabs.setActiveView("hub");
    settingsCtrl.close(true);
    setActiveView("hub");
    repoHub.show();
  } else if (action === "clone") {
    network.openClone();
  } else if (action === "new-workspace") {
    repoHub.openNewWorkspaceDialog();
  } else if (action === "close-tab") {
    const active = tabs.activeTab();
    if (active) void tabs.closeTab(active.id);
  } else if (action === "launchpad") {
    tabs.setActiveView("launchpad");
    settingsCtrl.close(true);
    repoHub.hide();
    requiredElement("#repository-view", "div").hidden = true;
    $("#launchpad-view")?.removeAttribute("hidden");
    setActiveView("launchpad");
    window.dispatchEvent(new CustomEvent("vedr:open-launchpad"));
  } else if (action === "refresh" && state.repo) {
    void openRepository("refresh_repository");
  } else if (action === "terminal") {
    void terminal.toggle();
  } else if (action === "logs") {
    void activity.openLogs();
  }
});

/**
 * @param {unknown} message
 */
function showMessage(message) {
  notice.querySelectorAll("button:not(.icon-button)").forEach((button) => { button.remove(); });
  requiredElement("#notice span", "span").textContent = String(message);
  notice.hidden = false;
  scheduleNotice();
}

/**
 * @template {keyof GitResults} Action
 * @param {Action} action
 * @param {Record<string, unknown>} params
 * @returns {Promise<GitResults[Action]>}
 */
function git(action, params = {}) {
  if (!invoke) return Promise.reject(new Error("Ouvrez Vedr.app pour utiliser Git."));
  return invoke("git_request", { session: state.session, request: { action, ...params } });
}

function repositoryBusy() {
  return state.opening || state.switching || state.fetching || Boolean(state.worktreeOperation) || requiredElement("#network-dialog", "dialog").open;
}

function updateRepositoryControls() {
  const busy = repositoryBusy();
  for (const id of [
    "welcome-open", "open-repository", "refresh-repository", "fetch-repository",
    "clone-repository", "clone-repository-open", "push-branch", "pull-branch",
  ]) {
    requiredElement("#" + id, "button").disabled = busy;
  }
  requiredElement("#repository-progress", "div").hidden = !(state.opening || state.switching || state.worktreeOperation);
  fetchButton.setAttribute("aria-busy", String(state.fetching));
  requiredElement("#fetch-repository span", "span").textContent = state.fetching ? "Fetch…" : "Fetch";
  rewrite.updateControls();
}

/**
 * @param {string} operation
 * @param {{opened: Opened, message: string}} result
 */
async function applyNetworkResult(operation, { opened, message }) {
  try {
    if (operation === "clone" || opened.repo.head !== state.repo?.head) {
      await loadRepository(opened);
    } else {
      await applyFetchSnapshot(opened);
    }
    showMessage(operation === "clone" ? "Dépôt cloné dans " + opened.repo.path + "." : message);
  } catch (error) {
    showMessage(message + "\nActualisation du dépôt impossible. Utilisez Actualiser.\n" + (error instanceof Error ? error.message : String(error)));
  }
}

/**
 * @param {RewriteAction} action
 * @param {Record<string, unknown>} params
 */
async function applyRewrite(action, params) {
  const label = {
    cherryPick: "Cherry-pick", interactiveRebase: "Rebase interactif",
    undoRewrite: "Annulation", redoRewrite: "Rétablissement",
  }[action];
  state.worktreeOperation = label + " en cours…";
  wipVersion++;
  updateRepositoryControls();
  renderInspector();
  showMessage(state.worktreeOperation);
  let succeeded = false;
  let message;
  try {
    const opened = await git(action, params);
    await loadRepository(opened, { keepRewrite: false });
    if (opened.repo.head) scrollToCommit(opened.repo.head);
    message = label + " · « " + String(opened.repo.branch) + " » actualisée.";
    succeeded = true;
  } catch (error) {
    message = label + " · Échec de l’opération.\n" + (error instanceof Error ? error.message : String(error));
  } finally {
    state.worktreeOperation = null;
    updateRepositoryControls();
    renderInspector();
    showMessage(message);
    await Promise.all([refreshWip(), refreshStashes(), rewrite.refreshStatus()]);
  }
  return succeeded;
}

/**
 * @param {string | undefined} path
 */
async function openRepositoryPath(path) {
  if (!invoke || !path) return;
  const existing = tabs.findByPath(path);
  if (existing) {
    tabs.addOrFocus({ session: existing.session, repo: existing.repo });
    await loadRepository({ session: existing.session, repo: existing.repo }, { keepRewrite: true, fromTab: true });
    void syncActiveRepository();
    return;
  }
  if (repositoryBusy() || rewriteDialog.open) return;
  state.opening = true;
  updateRepositoryControls();
  try {
    const opened = await openPathInvoke("open_repository_path", { path });
    if (opened) void loadRepository(opened);
  } catch (error) {
    showMessage(error);
  } finally {
    state.opening = false;
    updateRepositoryControls();
  }
}

async function restoreProfileTabs() {
  const saved = await repoHub.getState();
  const opened = [];
  if (saved) {
    for (const [index, tab] of saved.openTabs.entries()) {
      const status = $("#startup-status");
      if (status) status.textContent = "Restauration des onglets · " + String(index + 1) + " sur " + String(saved.openTabs.length);
      try {
        const res = await openPathInvoke("open_repository_path", { path: tab.path });
        if (res) opened.push(res);
      } catch {
        // Leave unavailable paths in the saved snapshot until the user edits the tab list.
      }
    }
  }
  tabs.restoreTabs(opened, saved);
  const active = tabs.activeTab();
  if (active) {
    await loadRepository(active, { fromTab: true });
    void repoHub.refresh(false);
  } else {
    requiredElement("#repository-actions", "div").hidden = true;
    requiredElement("#branch-label", "span").hidden = true;
    requiredElement("#repo-name", "span").textContent = "Ouvrir un dépôt";
    requiredElement("#open-repository", "button").title = "Ouvrir un dépôt";
    queryInput.value = "";
    queryInput.disabled = true;
    document.title = "Vedr — Historique Git";
    repoHub.show();
  }
}

async function openRepository(action = "choose_repository") {
  if (!invoke) {
    showMessage("Ouvrez Vedr.app pour choisir un dépôt local.");
    return;
  }
  if (repositoryBusy() || rewriteDialog.open) return;
  state.opening = true;
  updateRepositoryControls();
  try {
    let opened;
    if (action === "refresh_repository") {
      const currentPath = state.repo?.path;
      try {
        opened = await openPathInvoke("refresh_repository", { session: state.session });
      } catch (refreshError) {
        if (currentPath && /n[’']est plus ouvert/i.test(formatMessage(refreshError))) {
          opened = await openPathInvoke("open_repository_path", { path: currentPath });
        } else {
          throw refreshError;
        }
      }
    } else {
      opened = await openPathInvoke(action, {});
    }
    if (opened) {
      void loadRepository(opened);
    } else if (action === "startup_repository") {
      await restoreProfileTabs();
    }
  } catch (error) {
    showMessage(error);
  } finally {
    state.opening = false;
    updateRepositoryControls();
  }
}

/**
 * @param {Opened} opened
 */
function loadRepository({ session, repo }, { keepRewrite = true, fromTab = false } = {}) {
  const previousSession = state.session;
  const sameRepository = state.repo?.path === repo.path;
  const sameHead = sameRepository && state.repo?.branch === repo.branch && state.repo.head === repo.head;
  if (!fromTab) {
    if (sameRepository && previousSession) {
      tabs.updateSession(previousSession, { session, repo });
    } else {
      tabs.addOrFocus({ session, repo });
    }
  }
  settingsCtrl.close(true);
  repoHub.hide();
  $("#launchpad-view")?.setAttribute("hidden", "");
  $("#settings-view")?.setAttribute("hidden", "");
  historyVersion++;
  detailVersion++;
  clearTimeout(searchTimer);
  searchVersion++;
  const wasCentralOpen = state.centralDiffOpen;
  Object.assign(state, {
    session, repo, offset: 0, commits: repo.firstPage.commits, more: repo.firstPage.more, loading: false,
    hasWip: false, stashes: null, activeStash: null, selected: repo.head, graphFocus: repo.head, range: null, choosing: false, comparison: null, commit: null, inspectingWip: false,
    restore: null, fileKey: null, tab: "Diff", detail: null, inspector: false, inspectorBusy: false,
    commitDetails: null, viewAllFiles: false, allTreeFiles: null, centralDiffOpen: false, fileContentDetail: null, imageDiff: null,
    filter: "all", scope: null, scopeBusy: false, query: "", search: null, searching: false, match: -1,
  });
  centralDiff.hidden = true;
  centralDiff.innerHTML = "";
  requiredElement("#graph", "section").hidden = false;
  branchRail.hidden = true;
  if (wasCentralOpen) {
    requiredElement("#branch-panel", "aside").hidden = !state.branchPanelWasOpen;
    requiredElement("#show-branches", "button").hidden = state.branchPanelWasOpen;
  }
  if (!sameRepository) {
    state.branchQuery = branchQuery.value = "";
    state.branchFolders.clear();
    state.commitDraft = "";
    requiredElement("#stash-group", "details").open = true;
  }
  for (const key of activeBranchFolders(repo.branch)) state.branchFolders.set(key, true);
  const primary = repo.refs.find((ref) => ref.kind === "branch" && ref.name === "main")
    || repo.refs.find((ref) => ref.kind === "branch" && ref.name === "master")
    || repo.refs.find((ref) => ref.kind === "branch" && ref.name === repo.branch);
  state.defaultPrimary = primary;
  state.preferences = graphPreferences(repo.path);
  state.primary = repo.refs.find((ref) => graphKey(ref) === state.preferences.pin) || primary;
  state.spine = null;
  state.solo = null;
  applyGraphColumns();
  state.refsByCommit = new Map();
  for (const ref of repo.refs) {
    const refs = state.refsByCommit.get(ref.target) || [];
    refs.push(ref);
    state.refsByCommit.set(ref.target, refs);
  }
  requiredElement("#repo-name", "span").textContent = repo.name;
  requiredElement("#open-repository", "button").title = repo.path + shortcutLabel(" · Changer de dépôt (ou ⌘ O pour ouvrir un dossier)");
  requiredElement("#branch-label", "span").hidden = false;
  requiredElement("#branch-label span", "span").textContent = repo.branch || (repo.head ? "HEAD détachée" : "Sans commit");
  requiredElement("#branch-label", "span").title = [repo.branch, repo.path].filter(Boolean).join(" · ");
  requiredElement("#repository-actions", "div").hidden = false;
  requiredElement("#welcome", "section").hidden = true;
  requiredElement("#repository-view", "div").hidden = false;
  setActiveView("repo");
  notice.hidden = true;
  queryInput.value = "";
  queryInput.disabled = false;
  document.title = "Vedr — " + repo.name;
  scroller.scrollTop = 0;
  renderBranchTree();
  renderStashes();
  rowSource = "";
  rebuildGraph();
  renderInspector();
  renderSearch();
  rewrite.reset(keepRewrite && sameHead);
  if (!state.worktreeOperation) void rewrite.refreshStatus();
  void profiles.checkIdentityForRepo(repo.path);
  void refreshWorktreesList();
  void refreshUndoStatus();
  void conflicts.refresh();
  void mrPr.refresh().then(() => {
    if (repo !== state.repo) return;
    // Keep references under the pointer while forge metadata arrives.
    for (const row of list.querySelectorAll(".commit[data-commit]")) {
      const id = row.getAttribute("data-commit");
      if (!id || !state.refsByCommit.has(id)) continue;
      $(".mr-badge", row)?.remove();
      $(".message", row)?.insertAdjacentHTML("beforebegin", graphMrBadge(graphLabels(id)));
    }
  });
  void advancedTools.refreshRepoExtras();
  return Promise.all([refreshWip(), refreshStashes(), loadPinnedSpine()]);
}

/**
 * @param {Repo} prev
 * @param {Repo} next
 */
function repoSnapshotEqual(prev, next) {
  if (prev.head !== next.head || prev.branch !== next.branch || prev.refs.length !== next.refs.length) {
    return false;
  }
  for (let i = 0; i < prev.refs.length; i++) {
    const a = prev.refs[i];
    const b = next.refs[i];
    if (a.name !== b.name || a.target !== b.target || a.kind !== b.kind ||
        a.tracking?.upstream !== b.tracking?.upstream ||
        a.tracking?.ahead !== b.tracking?.ahead ||
        a.tracking?.behind !== b.tracking?.behind) {
      return false;
    }
  }
  return true;
}

/**
 * @param {Opened} opened
 */
async function applyFetchSnapshot(opened) {
  const { selected, graphFocus, range, choosing, comparison, commit, fileKey, tab, detail, inspector,
    inspectorBusy, filter, solo, query, restore, inspectingWip, activeStash } = state;
  await loadRepository(opened);
  if (selected && (selected !== WIP || state.hasWip)) state.selected = state.graphFocus = selected;
  if (query) state.query = queryInput.value = query;
  const updatedSolo = solo && opened.repo.refs.find((ref) => graphKey(ref) === graphKey(solo));
  if (filter === "focus" || updatedSolo) await applyFilter(filter, updatedSolo);
  else if (query) scheduleSearch();

  if (selected && (selected === WIP || !state.scope || state.scope.has(selected))) await revealCommit(selected, false);
  if (graphFocus && visible.some(({ id }) => id === graphFocus)) state.graphFocus = graphFocus;
  state.range = range;
  state.choosing = choosing;
  if (inspector && activeStash) {
    const stash = state.stashes?.find((entry) => entry.id === activeStash.id);
    if (stash) {
      state.fileKey = fileKey;
      await inspectStash(stash, true);
    }
  } else if (inspector && inspectingWip) {
    if (range?.length === 2 || state.hasWip) {
      state.fileKey = fileKey;
      await inspect(range?.length === 2 ? range[0] : null, range?.length === 2 ? range[1] : WIP, null, true);
    }
  } else if (inspector && comparison) {
    Object.assign(state, { comparison, commit, fileKey, tab, detail, inspector, inspectingWip: false });
    if (restore) {
      state.restore = { ...restore, offset: state.offset, commits: state.commits.slice(), more: state.more, scroll: scroller.scrollTop };
    }
    if (inspectorBusy) await loadDetail();
  } else if (inspector && (range?.length === 2 || commit)) {
    const to = range?.[1] || commit?.id;
    if (to) await inspect(range?.[0] || commit?.parents[0] || null, to, commit);
  }
  renderInspector();
  renderControls();
  renderRows();
  if (selected) scrollToCommit(selected);
}

/**
 * @param {number} targetSession
 * @param {string} targetPath
 * @param {Opened} opened
 */
function reconcileBackgroundSession(targetSession, targetPath, opened) {
  const existingTab = tabs.findByPath(targetPath);
  if (existingTab) {
    tabs.updateSession(targetSession, opened);
  } else if (invoke) {
    invoke("close_repository", { session: opened.session }).catch(() => {});
  }
}

async function autoFetchActiveRepository() {
  if (!invoke || !state.session || !state.repo || repositoryBusy() || document.hidden ||
      restoreDialog.open || checkoutDialog.open || rewriteDialog.open || branchOpsDialog.open) return;
  const targetSession = state.session;
  const targetRepo = state.repo;
  const targetPath = targetRepo.path;
  state.fetching = true;
  updateRepositoryControls();
  try {
    const { opened } = /** @type {{opened: Opened, updated: number, warnings: string[]}} */ (
      await invoke("fetch_repository", { session: targetSession })
    );
    if (state.session === targetSession) {
      if (repoSnapshotEqual(targetRepo, opened.repo)) {
        state.session = opened.session;
        state.repo = opened.repo;
        tabs.updateSession(targetSession, opened);
      } else {
        await applyFetchSnapshot(opened);
      }
    } else {
      reconcileBackgroundSession(targetSession, targetPath, opened);
    }
  } catch {
    // Silent background auto-fetch failure (offline, auth, etc.); do not disturb user.
  } finally {
    state.fetching = false;
    updateRepositoryControls();
  }
}

let syncingRepository = false;

async function syncActiveRepository() {
  if (syncingRepository || !invoke || !state.session || !state.repo || repositoryBusy() ||
      restoreDialog.open || checkoutDialog.open || rewriteDialog.open || branchOpsDialog.open) return;
  const targetSession = state.session;
  const targetPath = state.repo.path;
  syncingRepository = true;
  try {
    const opened = await git("refreshIfChanged");
    if (opened) {
      if (state.session === targetSession) {
        await applyFetchSnapshot(opened);
      } else {
        reconcileBackgroundSession(targetSession, targetPath, opened);
      }
      return;
    }
    if (state.session === targetSession) {
      await Promise.all([
        refreshWip(),
        refreshStashes(),
        !repositoryBusy() ? rewrite.refreshStatus() : Promise.resolve(),
      ]);
    }
  } catch (error) {
    if (state.session === targetSession && /n[’']est plus ouvert/i.test(formatMessage(error))) {
      try {
        const reopened = await openPathInvoke("open_repository_path", { path: targetPath });
        if (reopened && state.session === targetSession) {
          await applyFetchSnapshot(reopened);
        } else if (reopened) {
          reconcileBackgroundSession(targetSession, targetPath, reopened);
        }
      } catch {
        // Ignore silent recovery error; manual refresh will report it.
      }
    }
  } finally {
    syncingRepository = false;
  }
}

async function fetchRepository() {
  if (!invoke || !state.repo || !state.session || repositoryBusy()) return;
  const targetSession = state.session;
  const targetPath = state.repo.path;
  state.fetching = true;
  updateRepositoryControls();
  notice.hidden = true;
  try {
    const { opened, updated, warnings } = /** @type {{opened: Opened, updated: number, warnings: string[]}} */ (await invoke("fetch_repository", { session: targetSession }));
    if (state.session === targetSession) {
      await applyFetchSnapshot(opened);
      const summary = String(updated) + (updated === 1 ? " remote actualisé." : " remotes actualisés.");
      showMessage(warnings.length ? summary + "\n" + warnings.join("\n\n") : "Fetch terminé. " + summary);
    } else {
      reconcileBackgroundSession(targetSession, targetPath, opened);
    }
  } catch (error) {
    showMessage("Fetch indisponible.\n" + String(error));
  } finally {
    state.fetching = false;
    updateRepositoryControls();
  }
}

/**
 * @param {Tracking | undefined} tracking
 */
function trackingDescription(tracking) {
  if (!tracking) return "";
  const { ahead, behind, upstream } = tracking;
  const distance = [
    ahead ? String(ahead) + (ahead === 1 ? " commit d’avance" : " commits d’avance") : "",
    behind ? String(behind) + (behind === 1 ? " commit de retard" : " commits de retard") : "",
  ].filter(Boolean);
  return " · " + (distance.length ? distance.join(", ") + " sur " : "À jour avec ") + upstream;
}

/**
 * @param {string[]} glyphs
 * @param {Tracking | undefined} tracking
 */
function refIndicators(glyphs, tracking) {
  const counts = (/** @type {const} */ ([
    ["ahead", tracking?.ahead ?? 0],
    ["behind", tracking?.behind ?? 0],
  ])).filter(([, value]) => value > 0).map(([direction, value]) =>
    '<span class="tracking-count" data-tracking="' + direction + '">' + icon(direction, true) + String(value) + '</span>').join("");
  return '<span class="ref-indicators" aria-hidden="true">' +
    glyphs.filter(Boolean).map((glyph) => icon(glyph, true)).join("") + counts + '</span>';
}

/**
 * @param {Ref & {label: string}} ref
 */
function branchLeaf(ref, depth = 1) {
  const local = ref.kind === "branch";
  const active = local && ref.name === state.repo?.branch;
  const description = ref.name + (active ? " · branche locale active" : local ? " · branche locale" : " · référence distante") +
    trackingDescription(ref.tracking);
  const deleteBtn = local && !active
    ? branchAction(ref, "delete", "trash", "Supprimer la branche", false, "danger")
    : "";
  return '<div class="branch-row" style="--depth:' + String(depth) + '"' + (local ? ' draggable="true" data-drag-branch="' + esc(ref.name) + '"' : '') + '><button class="branch-leaf" data-branch-tip="' + ref.target + '" data-reference="' + esc(ref.name) +
    '"' + (local ? ' data-local-branch="' + esc(ref.name) + '"' : ' data-remote-branch="' + esc(ref.name) + '"') + (active ? ' aria-current="true"' : '') +
    ' aria-label="' + esc(description) + '" title="' + esc(description +
      (active ? "" : local ? " · Double-clic pour se placer sur cette branche · Clic droit pour plus d’options" :
        shortcutLabel(" · Double-clic ou ⌘ Entrée pour aligner la branche locale sur cette référence"))) + '">' +
    '<span class="ref-name">' + esc(ref.label) + '</span>' +
    refIndicators([active ? "check" : "", local ? "local" : "cloud"], ref.tracking) + '</button>' +
    branchAction(ref, "solo", "filter", "Solo", graphKey(state.solo) === graphKey(ref)) +
    branchAction(ref, "pin", "pin", "Épingler", state.preferences.pin === graphKey(ref)) +
    deleteBtn + "</div>";
}

/**
 * @param {Ref} ref
 * @param {string} action
 * @param {string} glyph
 * @param {string} label
 * @param {boolean} active
 */
function branchAction(ref, action, glyph, label, active, extraClass = "") {
  const title = label + " · " + ref.name;
  return '<button class="icon-button branch-action' + (extraClass ? " " + extraClass : "") + '" data-branch-action="' + action + '" data-branch-key="' +
    esc(graphKey(ref)) + '" aria-pressed="' + String(active) + '" aria-label="' + esc(title) + '" title="' + esc(title) + '">' +
    icon(glyph, true) + '</button>';
}

async function loadPinnedSpine() {
  const version = ++pinVersion;
  const tip = state.primary?.target;
  if (!tip || !state.commits.length || state.commits.some(({ id }) => id === tip)) return;
  const candidates = [...new Set(state.commits.flatMap(({ id, parents }) => [id, ...parents]))];
  try {
    const ids = await git("firstParent", { tip, candidates });
    if (version === pinVersion) {
      state.spine = new Set(ids);
      rebuildGraph();
    }
  } catch (error) {
    if (version === pinVersion) showMessage(error);
  }
}

/**
 * @param {Ref} ref
 */
function pinBranch(ref) {
  const key = graphKey(ref);
  state.preferences.pin = state.preferences.pin === key ? null : key;
  state.primary = state.preferences.pin ? ref : state.defaultPrimary;
  state.spine = null;
  saveGraphPreferences();
  renderBranchTree();
  rebuildGraph();
  void loadPinnedSpine();
}

/**
 * @param {import("./branch-tree.mjs").BranchFolder<Ref> & {kind?: string}} node
 * @param {boolean} filtering
 * @returns {string}
 */
function branchChildren(node, filtering, depth = 1) {
  const folders = [...node.folders.values()].map((folder) => {
    const open = filtering || (state.branchFolders.get(folder.key) ?? (node.kind === "remote"));
    return '<details class="branch-folder" style="--depth:' + String(depth) + '" data-folder="' + esc(folder.key) + '"' + (open ? " open" : "") +
      '><summary>' + icon("chev") + icon(node.kind === "remote" ? "cloud" : "folder") + '<span>' +
      esc(folder.name) + '</span></summary><div class="branch-children">' + branchChildren(folder, filtering, depth + 1) + '</div></details>';
  });
  return folders.join("") + node.branches.map((ref) => branchLeaf(ref, depth)).join("");
}

function renderBranchTree() {
  if (!state.repo) return;
  const actionFocus = activeHtmlElement()?.dataset.branchAction;
  const actionKey = activeHtmlElement()?.dataset.branchKey;
  const focused = activeHtmlElement()?.dataset.reference;
  const focusLocal = document.activeElement?.hasAttribute("data-local-branch");
  const scroll = branchTree.scrollTop;
  const filtering = Boolean(state.branchQuery.trim());
  requiredElement("#branch-groups", "div").innerHTML = branchGroups(state.repo.refs, state.branchQuery).map((group) => {
    const count = filtering ? String(group.count) + "/" + String(group.total) : group.total;
    const open = filtering || (state.branchFolders.get(group.key) ?? true);
    return '<details class="branch-group" data-folder="' + group.key + '"' + (open ? " open" : "") +
      '><summary>' + icon("chev") + icon(group.kind === "branch" ? "local" : "cloud", true) + '<span>' +
      group.name + '</span><span class="branch-count">' + String(count) + '</span></summary><div class="branch-children">' +
      (group.count ? branchChildren(group, filtering) : '<p class="branch-empty">' +
        (filtering ? 'Aucune branche correspondante.' : 'Aucune branche.') + '</p>') + '</div></details>';
  }).join("");
  branchTree.scrollTop = scroll;
  if (actionFocus) [...Array.from(branchTree.querySelectorAll("[data-branch-action]")).filter((node) => node instanceof HTMLElement)].find((item) =>
    item.dataset.branchAction === actionFocus && item.dataset.branchKey === actionKey)?.focus({ preventScroll: true });
  if (focused) [...Array.from(branchTree.querySelectorAll("[data-reference]")).filter((node) => node instanceof HTMLElement)].find((item) =>
    item.dataset.reference === focused && item.hasAttribute("data-local-branch") === focusLocal)?.focus({ preventScroll: true });
}

/**
 * @param {Stash} stash
 */
function stashTitle(stash) {
  return stash.subject.replace(/^(?:On|WIP on) [^:]+: /, "") || stash.selector;
}

function markActiveStash() {
  for (const row of Array.from(stashList.querySelectorAll("[data-stash-ref]")).filter((node) => node instanceof HTMLElement)) {
    row.setAttribute("aria-pressed", String(state.activeStash?.selector === row.dataset.stashRef));
  }
}

/**
 * @param {string | null} [error]
 */
function renderStashes(error = null) {
  const focused = activeHtmlElement()?.dataset.stashRef;
  const scroll = branchTree.scrollTop;
  const entries = state.stashes;
  requiredElement("#stash-count", "span").textContent = String(entries?.length ?? "");
  stashList.innerHTML = entries?.length ? entries.map((stash) =>
    '<button class="branch-leaf stash-leaf" data-stash-ref="' + esc(stash.selector) + '" title="' + esc(stash.subject) + '">' +
    '<span class="stash-subject">' + esc(stashTitle(stash)) + '</span><span class="stash-meta"><code>' + esc(stash.selector) +
    '</code><span>' + formatDate(stash.timestamp) + '</span></span></button>').join("") :
    '<p class="branch-empty"' + (!entries && !error ? ' role="status"' : "") + '>' +
    esc(error || (entries ? "Aucun stash." : "Lecture des stashs…")) + '</p>';
  markActiveStash();
  branchTree.scrollTop = scroll;
  if (focused) [...Array.from(stashList.querySelectorAll("[data-stash-ref]")).filter((node) => node instanceof HTMLElement)]
    .find((row) => row.dataset.stashRef === focused)?.focus({ preventScroll: true });
}

async function refreshStashes() {
  if (!state.repo || state.worktreeOperation || restoreDialog.open) return;
  const session = state.session;
  const version = ++stashVersion;
  try {
    const entries = await git("stashes");
    if (session !== state.session || version !== stashVersion || JSON.stringify(entries) === JSON.stringify(state.stashes)) return;
    state.stashes = entries;
    const active = state.activeStash;
    if (active) {
      const current = entries.find((entry) => entry.id === active.id && entry.selector === active.selector) ||
        entries.find((entry) => entry.id === active.id);
      if (current) {
        state.activeStash = current;
        renderInspector();
      } else {
        closeInspector(false);
        showMessage("Ce stash n’est plus disponible.");
      }
    }
    renderStashes();
  } catch (error) {
    if (session === state.session && version === stashVersion && !state.stashes) renderStashes(String(error));
  }
}

/**
 * @param {Stash} stash
 */
async function inspectStash(stash, keepFile = false) {
  const version = ++detailVersion;
  Object.assign(state, {
    activeStash: stash, range: null, choosing: false, comparison: null, commit: null, inspectingWip: false, restore: null,
    tab: "Diff", detail: null, inspector: true, inspectorBusy: true,
  });
  if (!keepFile) state.fileKey = null;
  markActiveStash();
  renderInspector();
  renderCentralDiff();
  renderControls();
  renderRows();
  try {
    const files = await git("stashFiles", { id: stash.id });
    if (version !== detailVersion) return;
    state.comparison = { from: null, to: stash.id, stash: true, files };
    if (!currentFile()) state.fileKey = files.length ? fileSelectionKey(files[0]) : null;
    if (currentFile()) openCentralDiff();
    await loadDetail();
  } catch (error) {
    if (version === detailVersion) {
      state.inspectorBusy = false;
      state.detail = { error: String(error) };
      renderInspector();
    }
  }
}

/**
 * @param {boolean} visible
 */
function setBranchPanel(visible) {
  requiredElement("#branch-panel", "aside").hidden = !visible;
  requiredElement("#show-branches", "button").hidden = visible;
  requiredElement("#show-branches", "button").setAttribute("aria-expanded", String(visible));
  rebuildGraph();
  (visible ? branchQuery : requiredElement("#show-branches", "button")).focus();
}

/**
 * @param {HTMLElement} element
 */
function checkoutBranch(element) {
  const branch = element.dataset.localBranch ?? element.dataset.remoteBranch;
  return switchBranch(branch, element.hasAttribute("data-remote-branch"));
}

/** @param {string | undefined} branch @param {boolean} remote */
async function switchBranch(branch, remote) {
  if (!invoke || !branch || !state.repo || repositoryBusy() || checkoutDialog.open || (!remote && branch === state.repo.branch)) return;
  const session = state.session;
  const localName = remote ? remoteBranchName(branch) : branch;
  const existingLocal = state.repo.refs.some((ref) => ref.kind === "branch" && ref.name === localName);
  let destination = branch;
  state.switching = true;
  branchTree.setAttribute("aria-busy", "true");
  updateRepositoryControls();
  try {
    const worktree = existingLocal ? await git("branchWorktree", { branch: localName }) : null;
    if (session !== state.session) return;

    let reset = false;
    let newName = null;
    if (worktree || (remote && existingLocal)) {
      requiredElement("#checkout-title", "h2").textContent = worktree ? "Branche active dans un autre worktree" : "Branche locale déjà présente";
      requiredElement("#checkout-description", "p").textContent = worktree
        ? "La branche « " + localName + " » est active dans « " + worktree + " »."
        : "La branche « " + localName + " » existe déjà. La réaligner sur « " + branch +
          " » retirera de son historique les commits présents uniquement en local.";
      requiredElement('#checkout-dialog [value="reset"]', "button").hidden = Boolean(worktree);
      requiredElement('#checkout-dialog [value="open"]', "button").hidden = !worktree;
      requiredElement("#checkout-dialog .checkout-fields", "div").hidden = !remote;
      checkoutCreate.hidden = !remote;
      checkoutName.value = "";
      checkoutCreate.disabled = true;
      checkoutDialog.returnValue = "cancel";
      await new Promise((resolve) => {
        checkoutDialog.addEventListener("close", resolve, { once: true });
        checkoutDialog.showModal();
      });
      if (session !== state.session) return;
      if (checkoutDialog.returnValue === "open" && worktree) {
        const opened = await git("openBranchWorktree", { branch: localName, path: worktree });
        void loadRepository(opened);
        return;
      }
      reset = checkoutDialog.returnValue === "reset" && !worktree;
      if (remote && checkoutDialog.returnValue === "create") newName = checkoutName.value.trim() || null;
      if (!reset && !newName) return;
    }
    destination = newName ?? branch;
    showMessage("Changement vers « " + destination + " »…");
    const { opened, warning } = /** @type {{opened: Opened, warning: string | null}} */ (await invoke("checkout_branch", { session, branch, remote, reset, newName }));
    void loadRepository(opened);
    if (opened.repo.head) scrollToCommit(opened.repo.head);
    if (warning) showMessage("Branche active : " + String(opened.repo.branch) + "\n" + warning);
  } catch (error) {
    showMessage("Checkout vers « " + destination + " » refusé.\n" + String(error));
  } finally {
    state.switching = false;
    branchTree.removeAttribute("aria-busy");
    updateRepositoryControls();
  }
}

function rebuildGraph() {
  closeRefList();
  const { scope, repo } = state;
  if (!repo) return;
  visible = scope ? state.commits.filter((commit) => scope.has(commit.id)) : state.commits;
  const headRow = state.repo?.head ? visible.findIndex(({ id }) => id === state.repo?.head) : 0;
  if (state.hasWip && headRow >= 0) {
    visible = visible.slice();
    visible.splice(headRow, 0, {
      id: WIP, parents: state.repo?.head ? [state.repo.head] : [],
      subject: "Modifications locales", author: "", timestamp: 0,
    });
  }
  const pinned = state.hasWip && headRow >= 0 && state.primary?.target === state.repo?.head ?
    WIP : state.primary?.target || visible[0]?.id;
  hints = branchHints(state.commits, repo, state.solo ?? state.primary, state.solo ? null : state.spine);
  layout = layoutGraph(visible, pinned, state.spine);
  laneStep = Math.max(6, Math.min(17, 170 / Math.max(1, layout.width - 1)));
  const width = Math.ceil(Math.max(68, xFor(layout.width, laneStep) + 10));
  requiredElement("#graph", "section").style.setProperty("--graph-width", String(width) + "px");
  lanes.style.width = String(width) + "px";
  lastRows = "";
  renderRows();
  renderPager();
  renderControls();
}

/** @param {string} id */
function graphLabels(id) {
  const labels = [];
  if (state.repo?.head === id && !state.repo.branch) labels.push({ name: "HEAD", style: "head", glyph: "check" });
  for (const ref of state.refsByCommit.get(id) || []) {
    const pinned = ref === state.primary;
    const active = ref.kind === "branch" && ref.name === state.repo?.branch;
    const mr = ref.kind === "branch" ? mrPr.getMrForBranch(ref.name) : null;
    if (state.filter === "focus" && ref.kind === "branch" && !pinned && ref !== state.defaultPrimary && ref.name !== state.repo?.branch) continue;
    if (state.filter === "focus" && ref.kind === "remote") continue;
    if (state.smartBranches && ref.kind === "remote" && !pinned && !mr) continue;
    labels.push({
      name: ref.name, local: ref.kind === "branch", remote: ref.kind === "remote", tracking: ref.tracking, mr,
      style: active ? "head" : pinned ? "pinned" : ref.kind === "branch" ? "" : ref.kind,
      glyph: active ? "check" : pinned ? "pin" : ref.kind === "tag" ? "tag" : ref.kind === "remote" ? "cloud" : "",
    });
  }
  return groupCoLocatedRefs(labels);
}

/** @param {ReturnType<typeof graphLabels>[number]} label @param {string} [tip] */
function graphBadge({ name, style, glyph, local, remote, remotes, tracking }, tip) {
  const tag = style === "tag";
  const attrs = local ? ' data-local-branch="' + esc(name) + '"' : remote ? ' data-remote-branch="' + esc(name) + '"' :
    tag ? ' data-tag="' + esc(name) + '"' : '';
  const description = name + (glyph === "pin" ? " · Branche de référence épinglée" : "") +
    (local ? (style === "head" ? " · Branche locale active" : " · Branche locale, double-clic pour s’y placer") :
      remote ? " · Référence distante, double-clic pour aligner la branche locale" :
      tag ? " · Tag, double-clic pour extraire le commit en HEAD détachée" : " · HEAD détachée") +
    trackingDescription(tracking) + (remotes.length ? "\nRéférences distantes : " + remotes.join(", ") : "");
  return (tip ? '<button type="button" data-branch-tip="' + tip + '"' : '<span') +
    ' class="ref ' + style + '"' + attrs + ' title="' + esc(description) + '">' +
    '<span class="ref-name">' + esc(remote && !tip ? remoteBranchName(name) : name) + '</span>' +
    refIndicators([glyph, local ? "local" : "", remotes.length ? "cloud" : ""], tracking) +
    (tip ? '</button>' : '</span>');
}

/** @param {ReturnType<typeof graphLabels>} labels */
function graphMrBadge(labels) {
  const mr = labels.find((label) => label.mr)?.mr;
  return mr ? '<span class="ref mr-badge" title="' + esc(mr.reference + " · " + mr.title) +
    '">' + esc(mr.reference) + '</span>' : "";
}

/**
 * @param {(typeof visible)[number]} commit
 */
function rowButton(commit) {
  if (commit.id === WIP) {
    return '<li><button class="commit row-layout is-wip" data-commit="wip" data-label="WIP · Modifications locales">' +
      '<span class="row-refs ref-column"><span class="ref wip">WIP</span></span><span aria-hidden="true"></span>' +
      '<span class="commit-content"><span class="endpoint" hidden></span><span class="message">' +
      'Modifications locales</span></span><span class="meta col-author"></span><span class="meta col-date"></span>' +
      '<span class="meta hash col-sha"></span></button></li>';
  }
  const labels = graphLabels(commit.id);
  const primary = labels[0] ? graphBadge(labels[0]) : "";
  const refs = labels.length > 1 ? '<span class="ref-stack">' + primary +
    '<span class="ref extra-refs">+' + String(labels.length - 1) + '</span></span>' : primary;
  const title = [commit.subject || "(message vide)", commit.parents.length > 1 ? "Fusion" : "", ...labels.map((ref) => ref.name +
    (ref.local ? (ref.style === "head" ? " (branche locale active)" : " (branche locale)") : ref.style === "remote" ? " (référence distante)" : "") +
    trackingDescription(ref.tracking) + (ref.remotes.length ? " · " + ref.remotes.join(", ") : "")),
    commit.author, commit.id].filter(Boolean).join(" · ");
  const avatar = state.showAvatars ? authorAvatarHtml(commit.author) : "";
  return '<li><button' + (labels.length > 1 ? ' aria-expanded="false" aria-keyshortcuts="Alt+ArrowDown"' : '') +
    ' class="commit row-layout' + (state.query ? " is-match" : "") +
    (commit.parents.length > 1 ? " is-merge" : "") + '" data-commit="' + commit.id + '" data-label="' + esc(title) + '">' +
    '<span class="row-refs ref-column">' + refs + '</span><span aria-hidden="true"></span><span class="commit-content">' +
    '<span class="endpoint" hidden></span>' + graphMrBadge(labels) + '<span class="message" title="' + esc(commit.subject) + '">' +
    highlight(commit.subject || "(message vide)") + '</span></span><span class="meta col-author">' + avatar +
    highlight(commit.author) + '</span><span class="meta col-date">' + formatDate(commit.timestamp) + '</span><span class="meta hash col-sha" title="' +
    commit.id + '">' + highlight(shortId(commit.id)) + '</span></button></li>';
}

/**
 * @param {number} timestamp
 */
function formatDate(timestamp) {
  const date = new Date(timestamp * 1000);
  return Number.isNaN(date.valueOf()) ? "—" : dateFormat.format(date);
}

/**
 * @param {string} value
 */
function highlight(value) {
  const q = state.query.trim().toLowerCase();
  const match = q ? value.toLowerCase().indexOf(q) : -1;
  if (match < 0) return esc(value);
  return esc(value.slice(0, match)) + "<mark>" + esc(value.slice(match, match + q.length)) + "</mark>" + esc(value.slice(match + q.length));
}

function renderRows() {
  const viewportRows = Math.ceil((scroller.clientHeight || 400) / ROW_HEIGHT);
  const start = Math.max(0, Math.floor(scroller.scrollTop / ROW_HEIGHT) - 5);
  const end = Math.min(visible.length, start + viewportRows + 12);
  const key = [start, end, state.selected, state.graphFocus, state.range?.join(), state.query, rewrite.version].join("|");
  if (key === lastRows) return;
  lastRows = key;
  const activeRow = activeHtmlElement()?.dataset.commit;
  syncRows(start, end);
  const y = start * ROW_HEIGHT;
  const height = Math.max(0, (end - start) * ROW_HEIGHT);
  lanes.style.top = String(y) + "px";
  lanes.setAttribute("height", String(height));
  const laneWidth = Number.parseInt(lanes.style.width, 10) || 140;
  lanes.setAttribute("viewBox", [0, y, laneWidth, height].join(" "));
  lanes.innerHTML = layout.edges.filter((edge) => edge.row < end && edge.end >= start)
    .map((edge) => '<path class="lane-edge' + (edge.merge ? ' merge-edge' : '') + '" stroke="var(--lane-' + edge.color + ')" d="' +
      edgePath(edge, laneStep) + '"' + (edge.continuation || visible[edge.row].id === WIP ? ' stroke-dasharray="3 3"' : "") + '/>').join("") +
    layout.nodes.slice(start, end).map((node) => {
      const shape = ' cx="' + String(xFor(node.lane, laneStep)) + '" cy="' + String((node.row * ROW_HEIGHT + ROW_HEIGHT / 2)) + '"';
      const color = "var(--lane-" + node.color + ")";
      if (visible[node.row].id === WIP) return '<circle class="wip-node"' + shape + ' r="5.6" stroke="var(--muted)"/>';
      return node.merge
        ? '<circle class="merge-node"' + shape + ' r="5.6" stroke="' + color + '"/><circle' + shape + ' r="2" fill="' + color + '"/>'
        : '<circle class="node"' + shape + ' r="4.7" fill="' + color + '"/>';
    }).join("");
  if (activeRow) $('[data-commit="' + activeRow + '"]', list)?.focus({ preventScroll: true });
}

/**
 * @param {number} start
 * @param {number} end
 */
function syncRows(start, end) {
  const source = JSON.stringify([state.session, state.filter, graphKey(state.primary), state.query]);
  if (source !== rowSource) {
    closeRefList();
    rowSource = source;
    list.innerHTML = '<li class="spacer" aria-hidden="true"></li><li class="spacer" aria-hidden="true"></li>';
  }
  const top = activeHtmlElement(list.firstElementChild);
  const bottom = activeHtmlElement(list.lastElementChild);
  if (!top || !bottom) return;
  top.style.height = String(start * ROW_HEIGHT) + "px";
  bottom.style.height = String(Math.max(0, visible.length - end) * ROW_HEIGHT) + "px";

  const window = visible.slice(start, end);
  const shown = new Set(window.map(({ id }) => id));
  /** @type {Map<string, HTMLElement>} */
  const mounted = new Map();
  for (const row of Array.from(list.querySelectorAll("[data-commit]")).filter((node) => node instanceof HTMLElement)) {
    const id = row.dataset.commit;
    if (id && shown.has(id)) mounted.set(id, row);
    else row.parentElement?.remove();
  }
  const focusId = state.graphFocus && shown.has(state.graphFocus) ? state.graphFocus : window[0]?.id;
  const template = document.createElement("template");
  /** @type {Element} */
  let next = bottom;
  // Keep mounted elements in place across selection and inspector resizing
  // so AppKit/WebKit can deliver a double-click to the same badge.
  for (let index = window.length - 1; index >= 0; index--) {
    const commit = window[index];
    let row = mounted.get(commit.id);
    if (!row) {
      template.innerHTML = rowButton(commit);
      row = activeHtmlElement(template.content.firstElementChild?.firstElementChild ?? null) ?? undefined;
    }
    const item = row?.parentElement;
    if (!row || !item) continue;
    if (item.nextElementSibling !== next) list.insertBefore(item, next);
    next = item;

    const node = layout.nodes[start + index];
    row.style.setProperty("--row-lane", "var(--lane-" + node.color + ")");
    row.style.setProperty("--node-x", String(xFor(node.lane, laneStep)) + "px");
    const cell = $(".ref-column", row);
    const hint = cell && !cell.firstElementChild ? hints.get(commit.id) : null;
    if (cell && hint) {
      cell.dataset.hint = hint.name;
      cell.title = "Historique de " + hint.name + " (premier parent)";
    } else if (cell?.dataset.hint) {
      delete cell.dataset.hint;
      cell.removeAttribute("title");
    }
    const selected = state.selected === commit.id;
    const end = state.range?.indexOf(commit.id) ?? -1;
    const marker = rewrite.marker(commit.id);
    row.classList.toggle("is-selected", selected);
    row.classList.toggle("is-rewrite-marked", Boolean(marker));
    row.tabIndex = focusId === commit.id ? 0 : -1;
    row.setAttribute("aria-pressed", String(selected || Boolean(marker)));
    row.setAttribute("aria-label", String(row.dataset.label) + (hint ? ", historique de " + hint.name : "") +
      (marker ? ", " + marker.label : end === 0 ? ", origine A" : end === 1 ? ", cible B" : ""));
    const endpoint = $(".endpoint", row);
    if (!endpoint) continue;
    endpoint.hidden = !marker && end < 0;
    endpoint.textContent = marker ? String(marker.badge) : (end === 0 ? "A" : end === 1 ? "B" : "");
  }
}

function renderPager() {
  let pager = $("#pager");
  if (!pager) {
    pager = document.createElement("div");
    pager.id = "pager";
    scroller.append(pager);
  }
  const before = state.offset > 0;
  pager.className = "graph-pager";
  pager.hidden = !before && !state.more && visible.length > 0;
  const message = visible.length ? "" : state.commits.length ? "Aucun commit affiché dans cette page pour les références sélectionnées." : "Ce dépôt ne contient aucun commit.";
  pager.innerHTML = (message ? '<span class="graph-message">' + esc(message) + '</span>' : "") +
    (before ? '<button class="button" data-page="first">Début de l’historique</button>' : "") +
    (state.more ? '<button class="button" data-page="more"' + (state.loading ? ' disabled aria-busy="true"' : "") + '>' +
      (state.loading ? "Chargement…" : "Charger la suite") + '</button>' : "");
}

function renderControls() {
  updateCompareAvailability();
  requiredElement("#compare-button span", "span").textContent = state.choosing ? "Annuler la comparaison" : "Comparer A/B";
  filterButton.disabled = state.scopeBusy || !state.repo?.head;
  requiredElement("#leave-solo", "button").hidden = !state.solo;
  requiredElement("#leave-solo", "button").disabled = state.scopeBusy;
  requiredElement("#filter-button span", "span").textContent = state.scopeBusy ? "Filtrage…" :
    state.solo ? "Solo · " + state.solo.name :
    state.filter === "focus" ? "Branche courante et principale" : "Toutes les références";
  filterButton.title = state.solo ? "Historique de " + state.solo.name : "";
  Array.from(filterOptions.querySelectorAll("[data-filter]")).filter((node) => node instanceof HTMLElement).forEach((button) => { button.setAttribute("aria-pressed", String(button.dataset.filter === state.filter)); });
  const commitCount = visible.length - Number(visible.some(({ id }) => id === WIP));
  requiredElement("#commit-count", "span").textContent = String(commitCount) + (commitCount === 1 ? " commit affiché" : " commits affichés") +
    (state.offset ? " · depuis " + String((state.offset + 1)) : "");
  const pin = requiredElement("#pinned", "span");
  pin.hidden = !state.primary;
  if (state.primary) {
    pin.innerHTML = icon("pin", true) + esc(state.primary.name) + " épinglée";
    pin.title = "Branche de référence épinglée à gauche du graphe";
  }
  renderHint();
}

function updateCompareAvailability() {
  compareButton.disabled = visible.length < 2 || Boolean(state.activeStash) || rewrite.choosing;
}

function renderHint() {
  const activeView = document.body.dataset.activeView || "repo";
  if (activeView === "hub") {
    requiredElement("#run-hint", "span").textContent = shortcutLabel("⌘ O ouvrir un dossier · ⌘ T nouvel onglet");
    return;
  }
  if (activeView === "launchpad") {
    requiredElement("#run-hint", "span").textContent = "Triage MR / PR, issues et WIPs locaux";
    return;
  }
  if (activeView === "settings") {
    requiredElement("#run-hint", "span").textContent = "Échap pour quitter les préférences";
    return;
  }
  if (rewrite.choosing) {
    requiredElement("#run-hint", "span").textContent = "Sélection dans le graphe pour l’opération en cours";
    return;
  }
  if (state.choosing) {
    requiredElement("#run-hint", "span").textContent = "Sélectionnez la deuxième borne de la comparaison";
    return;
  }
  if (state.query && state.search?.hits.length) {
    const top = scroller.scrollTop;
    const bottom = top + scroller.clientHeight;
    const start = Math.floor(top / ROW_HEIGHT);
    const end = Math.ceil(bottom / ROW_HEIGHT);
    const onscreen = new Set(visible.slice(start, end).map(({ id }) => id));
    const outside = state.search.hits.filter(({ commit }) => !onscreen.has(commit.id)).length;
    if (outside) {
      requiredElement("#run-hint", "span").textContent = String(outside) + (outside === 1 ? " résultat hors écran" : " résultats hors écran");
      return;
    }
  }
  requiredElement("#run-hint", "span").textContent = state.restore ? "Enquête dans le fichier · comparaison conservée" :
    state.range?.includes(WIP) ? "Comparaison du WIP en lecture seule" :
      state.range ? "Historique et Blame permettent de remonter au commit" :
      state.repo ? "Maj + clic pour comparer" : "Dépôt local";
}

/**
 * @param {number} offset
 */
async function changePage(offset, append = false) {
  if (state.loading || !state.repo) return false;
  const ticket = ++historyVersion;
  state.loading = true;
  renderPager();
  try {
    const page = await graphPage(offset, state.solo);
    if (ticket !== historyVersion) return false;
    if (append && state.commits.length < WINDOW_LIMIT) {
      state.commits.push(...page.commits);
    } else {
      state.offset = page.offset;
      state.commits = page.commits;
      scroller.scrollTop = 0;
    }
    state.more = page.more;
    state.spine = null;
    await loadPinnedSpine();
    return ticket === historyVersion;
  } catch (error) {
    if (ticket === historyVersion) showMessage(error);
    return false;
  } finally {
    if (ticket === historyVersion) {
      state.loading = false;
      rebuildGraph();
    }
  }
}

/**
 * @param {number} offset
 * @param {Ref | null} solo
 */
function graphPage(offset, solo) {
  const limit = state.graphDepth || PAGE_SIZE;
  return solo ? git("soloPage", { offset, limit, tip: solo.target }) :
    git("page", { offset, limit });
}

/**
 * @param {string} query
 * @param {Ref | null} [solo]
 */
function graphSearch(query, solo = state.solo) {
  if (solo) return git("soloSearch", { query, tip: solo.target });
  const scope = state.filter === "focus" ? focusTips() : [];
  return git("search", { query, scope });
}

function focusTips() {
  return [...new Set([state.repo?.head, state.defaultPrimary?.target].filter(Boolean))];
}

function loadMore() {
  if (!state.more || state.loading) return;
  return changePage(state.offset + state.commits.length, true);
}

/**
 * @param {string | null | undefined} id
 */
function scrollToCommit(id, focus = false) {
  const index = visible.findIndex((commit) => commit.id === id);
  if (index < 0) return false;
  const top = index * ROW_HEIGHT;
  if (top < scroller.scrollTop) scroller.scrollTop = top;
  if (top + ROW_HEIGHT > scroller.scrollTop + scroller.clientHeight) {
    scroller.scrollTop = top + ROW_HEIGHT - scroller.clientHeight;
  }
  if (focus) state.graphFocus = id ?? null;
  renderRows();
  if (focus) $('[data-commit="' + String(id) + '"]', list)?.focus({ preventScroll: true });
  return true;
}

/**
 * @param {string} id
 * @param {boolean} [focus]
 * @param {SearchHit | null} [hit]
 * @param {() => void} [onHidden]
 */
async function revealCommit(id, focus = true, hit = null, onHidden = () => { showReveal(id); }) {
  if (id === WIP) {
    if (scrollToCommit(id, focus)) return true;
    if (state.repo?.head) await revealCommit(state.repo.head, false);
    return scrollToCommit(id, focus);
  }
  if (state.scope && !state.scope.has(id)) {
    onHidden();
    return false;
  }
  if (scrollToCommit(id, focus)) return true;
  const session = state.session;
  const source = state.solo;
  const filter = state.filter;
  try {
    const located = hit || (await graphSearch(id)).hits.find(({ commit }) => commit.id === id);
    if (session !== state.session || source !== state.solo || filter !== state.filter) return false;
    if (!located) {
      if (source) onHidden();
      return false;
    }
    const loaded = await changePage(Math.max(0, located.offset - 15));
    return loaded && session === state.session && scrollToCommit(id, focus);
  } catch (error) {
    if (session === state.session) showMessage(error);
    return false;
  }
}

/**
 * @param {string} id
 * @param {() => Promise<unknown>} [reveal]
 */
function showReveal(id, reveal = () => revealCommit(id, true)) {
  showMessage("Ce commit est masqué par le filtre des références.");
  const button = document.createElement("button");
  button.className = "button";
  button.textContent = "Afficher ce commit";
  button.addEventListener("click", () => { void (async () => {
    notice.hidden = true;
    await applyFilter("all");
    await reveal();
  })(); }, { once: true });
  button.dataset.reveal = "";
  notice.insertBefore(button, notice.lastElementChild);
  scheduleNotice();
  button.focus();
}

/**
 * @param {string} filter
 * @param {Ref | null} [solo]
 */
async function applyFilter(filter, solo = null) {
  if (state.scopeBusy || !state.repo || (filter === state.filter && graphKey(solo) === graphKey(state.solo))) return;
  const session = state.session;
  notice.querySelectorAll("button:not(.icon-button)").forEach((button) => { button.remove(); });
  notice.hidden = true;
  state.scopeBusy = true;
  renderControls();
  try {
    const tips = filter === "focus" ? focusTips() : [];
    const resetPage = solo || state.solo;
    const [ids, page] = await Promise.all([
      tips.length ? git("scope", { tips }) : null,
      resetPage ? graphPage(0, solo) : null,
    ]);
    if (session !== state.session) return;
    if (page) {
      historyVersion++;
      Object.assign(state, { offset: page.offset, commits: page.commits, more: page.more, loading: false, spine: null });
      if (!state.inspector && !page.commits.some(({ id }) => id === state.selected)) {
        state.selected = state.graphFocus = page.commits[0]?.id || null;
      }
    }
    state.filter = filter;
    state.solo = solo;
    state.scope = ids ? new Set(ids) : null;
    scroller.scrollTop = 0;
    renderBranchTree();
    rebuildGraph();
    scheduleSearch();
    if (page) await loadPinnedSpine();
  } catch (error) {
    if (session === state.session) showMessage(error);
  } finally {
    if (session === state.session) {
      state.scopeBusy = false;
      renderControls();
    }
  }
}

function renderSearch() {
  const active = Boolean(state.query.trim());
  requiredElement("#search-controls", "div").hidden = !active;
  requiredElement("#search-shortcut", "kbd").hidden = active;
  const hits = state.search?.hits.length || 0;
  const count = requiredElement("#search-count", "span");
  count.setAttribute("aria-busy", String(state.searching));
  count.textContent = state.searching ? "…" :
    state.match >= 0 ? String((state.match + 1)) + "/" + String(hits) :
      String((state.search?.total || 0)) + " rés.";
  requiredElement("#search-count", "span").title = state.solo ? "Recherche dans " + state.solo.name : state.filter === "focus" ? "Recherche dans la branche courante et la branche principale" : "Recherche dans l’historique accessible depuis toutes les références";
  if ((state.search?.total || 0) > hits) requiredElement("#search-count", "span").title += " · Navigation limitée aux 200 premiers résultats";
  requiredElement("#next-match", "button").disabled = requiredElement("#previous-match", "button").disabled = !hits || state.searching;
  renderHint();
}

function scheduleSearch() {
  clearTimeout(searchTimer);
  const version = ++searchVersion;
  state.search = null;
  state.match = -1;
  const query = state.query.trim();
  state.searching = Boolean(query && state.repo);
  renderSearch();
  if (!state.searching) return;
  searchTimer = setTimeout(async () => {
    try {
      const results = await graphSearch(query);
      if (version === searchVersion) state.search = results;
    } catch (error) {
      if (version === searchVersion) showMessage(error);
    } finally {
      if (version === searchVersion) {
        state.searching = false;
        renderSearch();
      }
    }
  }, 220);
}

/**
 * @param {number} direction
 */
async function nextMatch(direction) {
  const hits = state.search?.hits;
  if (!hits?.length || state.loading) return;
  const origin = state.match === -1 && direction === -1 ? 0 : state.match;
  const position = (origin + direction + hits.length) % hits.length;
  const match = hits[position];
  if (await revealCommit(match.commit.id, false, match)) {
    state.match = position;
    state.selected = state.graphFocus = match.commit.id;
    renderRows();
    renderSearch();
  }
}

function beginCompare() {
  if (state.worktreeOperation || rewrite.choosing) return;
  if (state.choosing) {
    state.choosing = false;
    state.range = null;
    renderControls();
    renderRows();
    return;
  }
  const first = state.selected || visible[0]?.id;
  if (!first) return;
  state.range = [first];
  state.choosing = true;
  state.graphFocus = first;
  if (state.inspector) closeInspector(false, true);
  renderRows();
  renderControls();
  scrollToCommit(first, true);
}

/**
 * @param {string} id
 */
async function selectCommit(id, shifted = false) {
  if (state.worktreeOperation) return;
  if ((shifted || state.choosing) && (state.range?.[0] || state.selected)) {
    const from = state.choosing ? state.range?.[0] : state.selected;
    if (from && from !== id) {
      state.range = [from, id];
      state.choosing = false;
      state.selected = state.graphFocus = id;
      state.restore = null;
      scrollToCommit(id, true);
      await inspect(from, id);
      return;
    }
    if (state.choosing) return;
  }
  state.selected = state.graphFocus = id;
  state.range = null;
  state.choosing = false;
  state.restore = null;
  if (id === WIP) return inspect(null, WIP);
  const commit = state.commits.find((entry) => entry.id === id);
  if (commit) await inspect(commit.parents[0] || null, id, commit);
}

let menuToken = 0;
/** @type {({token: number, actions: Set<string>} & (
 *   {commit: Commit, ref?: Ref, remote?: Ref} | {file: ChangedFile, comparison: Comparison}
 * )) | null} */
let menuTarget = null;

if (invoke) {
  document.addEventListener("contextmenu", handleAction(async (event) => {
    if (closestElement(event.target, "input, textarea, [contenteditable]")) return;
    event.preventDefault();
    menuTarget = null;
    const token = ++menuToken;
    const { repo, session } = state;
    if (!repo || session === null || repositoryBusy() || rewrite.editing) return;
    const fileKey = closestElement(event.target, "[data-file]")?.dataset.file;
    const comparison = state.comparison;
    if (fileKey && comparison) {
      const file = displayedFiles().find((entry) => fileSelectionKey(entry) === fileKey);
      if (!file) return;
      const local = repo.hasWorktree && await git("localFileExists", { key: file.key });
      if (token !== menuToken || session !== state.session || comparison !== state.comparison || repositoryBusy()) return;
      const groups = fileMenu(comparison, file, { local, hasWorktree: repo.hasWorktree, editor: state.externalEditor });
      menuTarget = { token, comparison, file, actions: new Set(groups.flat().map((entry) => entry.action)) };
      await invoke("commit_context_menu", { session, id: comparison.to, token, groups });
      return;
    }
    const badge = closestElement(event.target, "[data-local-branch], [data-remote-branch], [data-tag]");
    const row = closestElement(event.target, "[data-commit]");
    const id = badge?.dataset.branchTip ?? row?.dataset.commit;
    if (!id || id === WIP) return;
    const refs = state.refsByCommit.get(id) ?? [];
    const kind = badge?.dataset.tag ? "tag" : badge?.dataset.localBranch ? "branch" : "remote";
    const ref = badge ? refs.find((r) => r.kind === kind
      && r.name === (badge.dataset.localBranch ?? badge.dataset.remoteBranch ?? badge.dataset.tag)) : tipBranch(refs, repo.branch);
    if (badge && !ref) return;
    const commit = state.commits.find((c) => c.id === id) ?? await git("commit", { id });
    if (session !== state.session || token !== menuToken) return;
    const anchor = state.choosing ? state.range?.[0] : state.selected;
    const canCompare = Boolean(anchor && anchor !== id);
    const { groups, remote } = commitMenu(repo, commit, ref, {
      connected: Boolean(mrPr.getOverview()?.connected), canCompare, pinned: state.preferences.pin === graphKey(ref), solo: graphKey(state.solo) === graphKey(ref),
      ...ancestry(state.commits, repo.head, id),
    });
    const actions = new Set(groups.flat().flatMap((entry) => entry.children?.map(([key]) => key) ?? [entry.action]));
    menuTarget = { token, commit, ref, remote, actions };
    await invoke("commit_context_menu", { session, id, token, groups, canCompare });
  }));
  window.addEventListener("vedr:commit-menu", handleAction(async ({ detail }) => {
    const { action, session, id, token } = detail;
    if (!menuTarget || menuTarget.token !== token || session !== state.session ||
        !menuTarget.actions.has(action) || repositoryBusy() || rewrite.editing || !state.repo) return;
    if ("file" in menuTarget) {
      const { comparison, file } = menuTarget;
      menuTarget = null;
      if (id !== comparison.to || comparison !== state.comparison || !displayedFiles().includes(file)) return;
      const { key } = file;
      if (action === "history" || action === "blame") {
        state.fileKey = fileSelectionKey(file);
        state.tab = action === "history" ? "Historique" : "Blame";
        openCentralDiff();
        await loadDetail();
      } else if (action === "copy-path") {
        const text = state.repo.hasWorktree ? state.repo.path + "/" + file.path : file.path;
        await invoke("copy_to_clipboard", { text });
        showMessage("Chemin du fichier copié.");
      } else if (action === "external-diff") {
        await git("externalDiff", {
          from: file.status === "A" ? null : comparison.from, to: file.status === "D" ? null : comparison.to,
          key, oldKey: file.oldKey,
        });
      } else if (action === "restore" || action === "trash") {
        confirmFileChange(action, file);
      } else {
        await git("openExternalEditor", { key, editor: action === "editor" ? state.externalEditor : action });
      }
      return;
    }
    if (menuTarget.commit.id !== id) return;
    const { ref, remote, commit } = menuTarget;
    menuTarget = null;
    const { repo } = state;
    const name = ref?.name;
    if (action === "open" || action === "compare") {
      if (!await revealCommit(id, false)) return;
      if (action === "open") state.choosing = false;
      await selectCommit(id, action === "compare");
    } else if (action === "checkout" && ref) {
      await switchBranch(ref.name, ref.kind === "remote");
    } else if (action === "detach") {
      await runBranchGitOp("checkoutCommit", { id });
    } else if (action === "pull" || action === "push") {
      network.open(action, $("#" + action + "-branch"));
    } else if (action === "ff" || action === "merge") {
      await runBranchGitOp("mergeBranch", { source: id, mode: action === "ff" ? "ff-only" : "default" });
    } else if (action === "rebase") {
      await runBranchGitOp("rebaseBranch", { onto: id });
    } else if (action === "branch") {
      openCreateBranchDialog(commit);
    } else if (action === "worktree" || action === "worktree-branch") {
      openAddWorktreeDialog(id, action === "worktree-branch" ? name : undefined);
    } else if (action === "cherry" || action === "interactive" || action === "reword" || action === "drop") {
      rewrite.startFromCommit(action, commit);
    } else if (action.startsWith("reset-")) {
      openResetDialog(id, action.slice(6));
    } else if (action === "revert") {
      await runBranchGitOp("revertCommit", { id });
    } else if (action === "pr" && ref) {
      const target = ref.kind === "remote" ? remoteBranchName(ref.name) : ref.name;
      await mrPr.openCreateDialog(repo.branch, target === repo.branch ? null : target);
    } else if (action === "rename" && name) {
      openRenameBranchDialog(name);
    } else if (action === "delete" && name) {
      openDeleteBranchDialog(name);
    } else if (action === "delete-remote" && remote) {
      const options = await git("remoteOptions");
      if (session !== state.session) return;
      const server = options.remotes.find((r) => r.name === remote.name.split("/")[0]);
      if (!server?.pushUrl || server.pushUrl !== server.fetchUrl) throw new Error("Vérifiez les adresses de fetch et de push du dépôt distant.");
      openMenuForm("delete-remote", "Supprimer « " + remote.name + " » sur le serveur ?",
        '<p class="dialog-hint">Cette suppression est irréversible sur ' + esc(server.pushUrl) + '.</p>' +
        hiddenField("remote", server.name) + hiddenField("branch", remoteBranchName(remote.name)) +
        hiddenField("url", server.pushUrl) + hiddenField("expected", remote.target), "Supprimer");
    } else if (action === "solo" && ref) {
      if (graphKey(state.solo) === graphKey(ref)) await applyFilter("all");
      else await applyFilter("solo", ref);
    } else if (action === "pin" && ref) {
      pinBranch(ref);
    } else if (action === "copy" || action === "copy-branch" || action === "copy-tag" || action === "patch") {
      const text = action === "patch" ? await git("commitPatch", { id }) : action === "copy" ? id : name;
      if (session !== state.session || !text) return;
      await invoke("copy_to_clipboard", { text });
      showMessage(action === "patch" ? "Patch copié." : action === "copy" ? "SHA copié." : action === "copy-tag" ? "Nom du tag copié." : "Nom de branche copié.");
    } else if (action === "branch-link" && remote) {
      await mrPr.copyForgeLink("branch", remoteBranchName(remote.name), remote.name.split("/")[0]);
    } else if (action === "commit-link") {
      await mrPr.copyForgeLink("commit", id, remote?.name.split("/")[0]);
    } else if (action === "tag" || action === "annotate") {
      openMenuForm("tag", "Créer un tag sur " + shortId(id), hiddenField("id", id) +
        '<label>Nom du tag<input name="name" required autocomplete="off"></label>' +
        (action === "annotate" ? '<label>Annotation<textarea name="message" rows="4" required></textarea></label>' : ""), "Créer");
    } else if (action === "apply") {
      openMenuForm("apply", "Appliquer un patch à la copie de travail",
        '<label>Contenu du patch<textarea name="patch" rows="9" spellcheck="false" required></textarea></label>', "Appliquer");
    } else if (action === "upstream" && ref) {
      openMenuForm("upstream", "Suivi de « " + ref.name + " »", '<label>Branche distante<select name="upstream" required>' +
        repo.refs.filter((r) => r.kind === "remote").map((r) =>
          '<option' + (r.name === (ref.tracking?.upstream ?? "origin/" + ref.name) ? " selected" : "") + '>' + esc(r.name) + '</option>'
        ).join("") + '</select></label>', "Définir le suivi");
    }
  }));
}

/** @param {string} name @param {string} value */
function hiddenField(name, value) {
  return '<input type="hidden" name="' + name + '" value="' + esc(value) + '">';
}

/** @param {string} action @param {string} title @param {string} fields @param {string} submit */
function openMenuForm(action, title, fields, submit) {
  branchOpsDialog.innerHTML = '<form id="' + action + '-form"><h2>' + esc(title) + '</h2><div class="network-fields">' +
    fields + '</div><div class="restore-actions"><button type="button" class="button" data-bo-close autofocus>Annuler</button>' +
    '<button type="submit" class="button ' + (action === "delete-remote" ? "danger" : "compare-button") + '">' + submit + '</button></div></form>';
  branchOpsDialog.showModal();
  $('input:not([type="hidden"]), textarea, select', branchOpsDialog)?.focus();
}

/**
 * @param {ChangedFile[]} files
 */
function applyWipStatus(files) {
  const hasWip = files.length > 0;
  if (state.repo) tabs.setWip(state.repo.path, hasWip, files.length);
  if (state.hasWip === hasWip) return;
  state.hasWip = hasWip;
  rewrite.updateControls();
  if (!hasWip) {
    if (state.selected === WIP) state.selected = state.repo?.head ?? null;
    if (state.graphFocus === WIP) state.graphFocus = state.repo?.head ?? null;
    if (state.choosing && state.range?.includes(WIP)) {
      state.choosing = false;
      state.range = null;
    }
  }
  rebuildGraph();
}

/**
 * @param {ChangedFile[]} files
 */
function updateWipInspector(files) {
  applyWipStatus(files);
  if (!files.length) {
    closeInspector();
    return;
  }
  state.comparison = { from: null, to: WIP, wip: true, files };
  if (!currentFile()) state.fileKey = fileSelectionKey(files[0]);
  return loadDetail();
}

async function refreshWip() {
  if (!state.repo?.hasWorktree || state.worktreeOperation || restoreDialog.open) return;
  const session = state.session;
  const version = ++wipVersion;
  const detail = detailVersion;
  try {
    const files = await git("worktree");
    if (session !== state.session || version !== wipVersion) return;
    if (state.inspector && state.comparison?.to === WIP && !state.comparison.from &&
        detail === detailVersion && !restoreDialog.matches("[open]")) {
      await updateWipInspector(files);
    } else {
      applyWipStatus(files);
    }
  } catch (error) {
    if (session === state.session && version === wipVersion) showMessage("Impossible de lire le WIP. " + formatMessage(error));
  }
}

/**
 * @param {string | null} from
 * @param {string} to
 * @param {Commit | null} [commit]
 */
async function inspect(from, to, commit = null, keepFile = false) {
  const version = ++detailVersion;
  if (state.activeStash) {
    state.activeStash = null;
    markActiveStash();
  }
  const wipSnapshot = to === WIP && !from ? ++wipVersion : null;
  if (!keepFile) state.fileKey = null;
  state.inspector = true;
  state.inspectorBusy = true;
  state.comparison = null;
  state.commit = commit;
  state.inspectingWip = from === WIP || to === WIP;
  state.tab = "Diff";
  state.detail = null;
  state.commitDetails = null;
  state.viewAllFiles = false;
  state.allTreeFiles = null;
  state.fileContentDetail = null;
  state.imageDiff = null;
  renderInspector();
  renderCentralDiff();
  renderRows();
  renderControls();
  try {
    const wip = from === WIP || to === WIP;
    const base = from === WIP ? to : from;
    const result = wip ? {
      from, to, wip, files: base ? await git("compareWorktree", { base, reverse: from === WIP }) :
        await git("worktree"),
    } : await git("compare", { from, to });
    if (version !== detailVersion) return;
    state.comparison = result;
    if (commit && !wip) {
      const commitSession = state.session;
      const commitId = commit.id;
      git("commitDetails", { id: commitId }).then((details) => {
        if (state.session === commitSession && state.commit?.id === commitId) {
          state.commitDetails = details;
          renderInspector();
        }
      }).catch(() => {});
    }
    if (wipSnapshot !== null && wipSnapshot === wipVersion) applyWipStatus(result.files);
    if (!currentFile()) state.fileKey = result.files.length ? fileSelectionKey(result.files[0]) : null;
    if ((state.range?.length === 2 || wip) && currentFile()) {
      openCentralDiff();
    }
    await loadDetail();
  } catch (error) {
    if (version === detailVersion) {
      state.inspectorBusy = false;
      state.detail = { error: String(error) };
      renderInspector();
    }
  }
}

/**
 * @param {ChangedFile} file
 */
function fileSelectionKey(file) {
  const group = file.area || file.source;
  return group ? group + "-" + file.key : file.key;
}

function displayedFiles() {
  if (state.viewAllFiles && state.allTreeFiles) return state.allTreeFiles;
  return state.comparison?.files || [];
}

function currentFile() {
  return displayedFiles().find((entry) => fileSelectionKey(entry) === state.fileKey);
}

async function loadDetail() {
  const version = ++detailVersion;
  const file = currentFile();
  const comparison = state.comparison;
  if (!comparison || !file) {
    state.inspectorBusy = false;
    renderInspector();
    renderCentralDiff();
    return;
  }
  const { from, to } = comparison;
  const useOld = file.status === "D" && from;
  const id = useOld ? from : to;
  const key = useOld ? file.oldKey || file.key : file.key;
  const tab = state.tab;
  const diffOpts = {
    ignoreWhitespace: state.diffIgnoreWhitespace,
    contextLines: state.diffContextLines,
  };
  state.inspectorBusy = true;
  state.detail = null;
  state.fileContentDetail = null;
  state.imageDiff = null;
  renderInspector();
  renderCentralDiff();
  try {
    if (state.diffViewKind === "file" && tab === "Diff") {
      const rev = to === WIP ? null : id;
      const content = await git("fileContent", { rev, key });
      if (version === detailVersion) state.fileContentDetail = content;
    } else if (state.viewAllFiles && tab === "Diff") {
      const content = await git("fileContent", { rev: to === WIP ? null : to, key: file.key });
      if (version === detailVersion) state.fileContentDetail = content;
    } else {
      const fileArgs = { key: file.key, oldKey: file.oldKey };
      const detail = comparison.stash ? await git("stashPatch", { ...fileArgs, id: to, source: file.source }) :
        comparison.wip ? await git("worktreePatch", {
        ...fileArgs, ...diffOpts, area: file.area, base: from === WIP ? to : from, reverse: from === WIP,
      }) : tab === "Diff" ? await git("patch", { from, to, ...fileArgs, ...diffOpts }) :
        await git(tab === "Historique" ? "history" : "blame", { id, key });
      if (version === detailVersion) state.detail = detail;
      if (version === detailVersion && tab === "Diff" && isImagePath(file.path) && !comparison.stash) {
        const beforeRev = comparison.wip ? (from === WIP ? to : (from || state.repo?.head || null)) : from;
        const afterRev = comparison.wip ? (from === WIP ? null : null) : to;
        const [beforeImg, afterImg] = await Promise.all([
          beforeRev && file.status !== "A"
            ? git("fileContent", { rev: beforeRev, key: file.oldKey || file.key }).catch(() => null)
            : Promise.resolve(null),
          file.status !== "D"
            ? git("fileContent", { rev: afterRev, key: file.key }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (version === detailVersion && (beforeImg?.imageDataUrl || afterImg?.imageDataUrl)) {
          state.imageDiff = {
            beforeUrl: beforeImg?.imageDataUrl || null,
            afterUrl: afterImg?.imageDataUrl || null,
          };
        }
      }
    }
  } catch (error) {
    if (version === detailVersion) state.detail = { error: String(error) };
  } finally {
    if (version === detailVersion) {
      state.inspectorBusy = false;
      renderInspector();
      renderCentralDiff();
    }
  }
}

/**
 * @param {string | null | undefined} id
 */
function endpointLabel(id) {
  return id === WIP ? "WIP" : shortId(id);
}

/**
 * @param {string} id
 * @param {string} letter
 */
function endpoint(id, letter) {
  const label = state.refsByCommit.get(id)?.find((ref) => ref.kind !== "remote")?.name;
  return '<button class="endpoint-link" data-jump="' + id + '" title="' + id + '"><span class="endpoint">' +
    letter + '</span><code>' + endpointLabel(id) + '</code>' + (label ? '<span class="endpoint-ref">' + esc(label) + '</span>' : "") + '</button>';
}

/**
 * @param {ChangedFile} file
 */
function fileItem(file) {
  const slash = file.path.lastIndexOf("/") + 1;
  const title = file.oldPath ? file.oldPath + " → " + file.path : file.path;
  const key = fileSelectionKey(file);
  const st = file.status[0] || "M";
  const badge = st === "A" ? "+" : st === "D" ? "−" : st;
  return '<button class="file-item" data-file="' + key + '" data-focus="file-' + key + '" aria-pressed="' +
    String(key === state.fileKey) + '" title="' + esc(title) + '">' + icon("file") + '<span class="file-name"><small>' + esc(file.path.slice(0, slash)) +
    '</small>' + esc(file.path.slice(slash)) + '</span><span class="change-count is-status-' + esc(st) + '">' + esc(badge) + '</span></button>';
}

/**
 * @param {ChangedFile[]} files
 * @param {boolean} directWip
 */
function fileGroups(files, directWip) {
  const controls = '<div class="file-pane-controls">' +
    '<button type="button" class="icon-button" data-file-view="path" aria-pressed="' + String(state.fileListMode === "path") + '" title="Liste par chemin">' + icon("list", true) + '</button>' +
    '<button type="button" class="icon-button" data-file-view="tree" aria-pressed="' + String(state.fileListMode === "tree") + '" title="Arborescence">' + icon("tree", true) + '</button>' +
    (!directWip && !state.activeStash && state.comparison?.to && state.comparison.to !== WIP
      ? '<button type="button" class="button" data-action="toggle-all-files" aria-pressed="' + String(state.viewAllFiles) + '" title="Afficher tous les fichiers du commit">Tous</button>'
      : "") +
    '</div>';
  if (!directWip) {
    const shown = displayedFiles();
    const listHtml = state.fileListMode === "tree"
      ? renderFileTreeHtml(shown, state.fileKey, fileSelectionKey, icon)
      : shown.map(fileItem).join("");
    return '<div class="pane-title"><span>' + (state.viewAllFiles ? "Tous les fichiers" : "Fichiers modifiés") + ' (' + String(shown.length) + ')</span>' + controls + '</div>' + listHtml;
  }
  return '<div class="pane-title"><span>Copie de travail (' + String(files.length) + ')</span>' + controls + '</div>' +
    WIP_AREAS.map(([area, label, meaning]) => {
    const entries = files.filter((file) => file.area === area);
    const body = state.fileListMode === "tree"
      ? renderFileTreeHtml(entries, state.fileKey, fileSelectionKey, icon)
      : entries.map(fileItem).join("");
    return '<section class="wip-files" data-area="' + area + '" aria-labelledby="wip-' + area + '">' +
      '<h3 class="pane-title" id="wip-' + area + '" title="' + meaning + '">' + label +
      '<span>' + String(entries.length) + '</span></h3>' + body + '</section>';
  }).join("");
}

/**
 * @param {ChangedFile | undefined} file
 */
function canRestoreFile(file) {
  return file && file.status !== "U" && (file.area === "staged" || file.area === "unstaged");
}

/**
 * @param {ChangedFile[]} files
 */
function trackedChanges(files) {
  return files.filter((file) => file.area !== "untracked");
}

/**
 * @param {ChangedFile[]} files
 */
function stagedFiles(files) {
  return files.filter((file) => file.area === "staged");
}

function directWipOpen() {
  return state.comparison?.wip && state.range?.length !== 2;
}

/**
 * @param {ChangedFile | undefined} file
 * @param {unknown} patch
 */
function canUpdateIndexSelection(file, patch) {
  if (!file || !["A", "M", "D"].includes(file.status) || file.oldKey || typeof patch !== "string") return false;
  const header = patch.split("\n@@ ", 1)[0];
  return /^index [0-9a-f]+\.\.[0-9a-f]+ 100(?:644|755)$/m.test(header) ||
    /^(?:new|deleted) file mode 100(?:644|755)$/m.test(header);
}

/**
 * @param {{hunkIndex: number, lineIndex: number | null} | null} [selection]
 */
async function updateIndexFile(selection = null) {
  const file = currentFile();
  if (!directWipOpen() || !file || file.status === "U" ||
      state.worktreeOperation || state.switching || state.opening || state.fetching) return;
  const expectedPatch = state.detail;
  if (selection && !canUpdateIndexSelection(file, expectedPatch)) return;
  const diff = centralDiff.querySelector(".diff-content") || inspector.querySelector(".diff-content");
  const scroll = selection && diff ? { top: diff.scrollTop, left: diff.scrollLeft } : null;
  const unstaging = file.area === "staged";
  const target = !selection ? "du fichier" : selection.lineIndex === null ? "du bloc" : "de la ligne";
  state.worktreeOperation = (unstaging ? "Désindexation " : "Indexation ") + target + "…";
  wipVersion++;
  updateRepositoryControls();
  notice.hidden = true;
  renderInspector();
  try {
    const args = { area: file.area, key: file.key };
    const files = await (selection ? git("updateIndexSelection", { ...args, ...selection, expectedPatch }) :
      git("updateIndexFile", args));
    const remaining = selection && files.find((entry) => entry.key === file.key &&
      (entry.area === file.area || file.area === "untracked" && entry.area === "unstaged"));
    const moved = files.find((entry) => entry.key === file.key &&
      (unstaging ? entry.area !== "staged" : entry.area === "staged"));
    const nextFile = remaining || moved;
    if (nextFile) state.fileKey = fileSelectionKey(nextFile);
    await updateWipInspector(files);
  } catch (error) {
    await inspect(null, WIP, null, true);
    showMessage(error instanceof Error ? error.message : String(error));
  } finally {
    state.worktreeOperation = null;
    updateRepositoryControls();
    renderInspector();
    renderCentralDiff();
    if (state.inspector) {
      const host = state.centralDiffOpen ? centralDiff : inspector;
      const currentDiff = host.querySelector(".diff-content");
      const sameArea = state.fileKey === fileSelectionKey(file);
      if (scroll && currentDiff && sameArea) {
        currentDiff.scrollTop = scroll.top;
        currentDiff.scrollLeft = scroll.left;
      }
      const hunk = selection && sameArea && $(
        '[data-action="index-selection"][data-hunk="' + String(selection.hunkIndex) + '"]:not([data-line])', host);
      (hunk || $('[data-action="index-file"]:enabled', host))?.focus({ preventScroll: true });
    }
  }
}

function confirmCommit() {
  if (!directWipOpen() || restoreDialog.open || state.worktreeOperation ||
      state.switching || state.opening || state.fetching) return;
  const files = state.comparison?.files ?? [];
  const count = stagedFiles(files).length;
  if (!count || files.some((file) => file.status === "U")) return;

  pendingChange = { session: state.session, kind: "createCommit" };
  requiredElement("#restore-title", "h2").textContent = "Créer un commit";
  requiredElement("#restore-path", "p").hidden = true;
  requiredElement("#restore-path", "p").textContent = "";
  requiredElement("#restore-description", "p").textContent = String(count) + (count === 1 ? " fichier indexé sera enregistré. " :
    " fichiers indexés seront enregistrés. ") + "Les changements non indexés resteront dans le WIP.";
  stashFields.hidden = true;
  commitFields.hidden = false;
  commitMessage.value = state.commitDraft;
  confirmChange.textContent = "Créer le commit";
  confirmChange.classList.remove("danger");
  confirmChange.disabled = !state.commitDraft.trim();
  notice.hidden = true;
  if (state.repo) void profiles.checkIdentityForRepo(state.repo.path);
  restoreDialog.showModal();
  commitMessage.focus();
}

commitMessage.addEventListener("input", () => {
  state.commitDraft = commitMessage.value;
  confirmChange.disabled = !state.commitDraft.trim();
});

/** @param {"restore" | "trash"} action @param {ChangedFile | undefined} file */
function confirmFileChange(action, file) {
  if (state.worktreeOperation || state.switching || state.opening || state.fetching || restoreDialog.open) return;
  const rev = state.comparison?.to;
  const trash = action === "trash";
  if (!state.repo?.hasWorktree || !file || !rev || (!trash && (rev === WIP || state.activeStash || file.status === "D"))) return;
  pendingChange = trash ? { session: state.session, kind: "trashFile", file } :
    { session: state.session, kind: "restoreCommitFile", file, commitId: rev };
  stashFields.hidden = true;
  commitFields.hidden = true;
  confirmChange.classList.add("danger");
  confirmChange.disabled = false;
  requiredElement("#restore-path", "p").hidden = false;
  requiredElement("#restore-path", "p").textContent = file.path;
  requiredElement("#restore-title", "h2").textContent = trash ? "Placer ce fichier dans la corbeille ?" : "Restaurer depuis le commit " + shortId(rev) + " ?";
  requiredElement("#restore-description", "p").textContent =
    trash ? "Le fichier de la copie de travail, avec ses modifications locales, sera déplacé dans la corbeille. L’index restera intact." :
    "La version du fichier dans le commit " + shortId(rev) + " remplacera le fichier dans votre copie de travail.";
  confirmChange.textContent = trash ? "Placer dans la corbeille" : "Restaurer cette version";
  restoreDialog.showModal();
}

/**
 * @param {boolean} all
 */
function confirmRestore(all) {
  if (state.worktreeOperation || state.switching || state.opening || state.fetching || restoreDialog.open ||
      state.range?.length === 2) return;
  const file = currentFile();
  const stash = state.activeStash;
  const tracked = trackedChanges(state.comparison?.files || []);
  if (stash) {
    if (all || !state.repo?.hasWorktree || !file || file.status === "D") return;
  } else if (!state.comparison?.wip ||
      (all ? !tracked.length || tracked.some((file) => file.status === "U") : !canRestoreFile(file))) {
    return;
  }

  if (!all && !file) return;
  pendingChange = { session: state.session, kind: "restore", all, file, stash };
  stashFields.hidden = true;
  commitFields.hidden = true;
  confirmChange.classList.add("danger");
  confirmChange.disabled = false;
  const path = requiredElement("#restore-path", "p");
  path.hidden = all;
  path.textContent = all || !file ? "" : stash ? file.path : file.oldPath ? file.oldPath + " → " + file.path : file.path;
  requiredElement("#restore-title", "h2").textContent = stash ? "Restaurer depuis " + stash.selector + " ?" :
    all ? "Annuler les modifications suivies ?" : "Restaurer ce fichier ?";
  requiredElement("#restore-description", "p").textContent = stash ?
    "La version du stash remplacera ce fichier dans la copie de travail. Cette action conserve l’index et le stash." :
    all ? "Les modifications indexées et non indexées seront perdues. Les ajouts indexés seront supprimés. Les fichiers non suivis et ignorés seront conservés." :
    file?.area === "unstaged" ?
      "Le fichier reviendra à sa version indexée. Les modifications déjà indexées seront conservées." :
      file?.status === "A" ?
        "Ce fichier a été ajouté à l’index. Il sera retiré de l’index et supprimé de la copie de travail." :
        "La version de HEAD remplacera le fichier dans l’index et la copie de travail. Ses modifications locales seront perdues.";
  confirmChange.textContent = all ? "Abandonner les modifications" : "Restaurer le fichier";
  restoreDialog.showModal();
}

/**
 * @param {StashAction} kind
 */
function confirmStashChange(kind) {
  if (state.worktreeOperation || state.switching || state.opening || state.fetching || restoreDialog.open ||
      !state.repo || (kind !== "dropStash" && !state.repo.hasWorktree)) return;
  const creating = kind === "createStash";
  const dropping = kind === "dropStash";
  const popping = kind === "popStash";
  const stash = state.activeStash;
  const files = state.comparison?.files || [];
  const tracked = creating ? trackedChanges(files) : [];
  if (creating ? !state.repo.head || !state.comparison?.wip || !files.length ||
      state.range?.length === 2 || tracked.some((file) => file.status === "U") : !stash) return;

  pendingChange = { session: state.session, kind, stash, hasTracked: Boolean(tracked.length) };
  requiredElement("#restore-path", "p").hidden = !dropping && !popping;
  requiredElement("#restore-path", "p").textContent = (dropping || popping) && stash ? stashTitle(stash) : "";
  stashFields.hidden = !creating;
  commitFields.hidden = true;
  notice.hidden = true;
  confirmChange.classList.toggle("danger", dropping || popping);
  confirmChange.disabled = false;
  if (creating) {
    requiredElement("#restore-title", "h2").textContent = "Créer un stash";
    requiredElement("#restore-description", "p").textContent = tracked.length ?
      "Les changements suivis seront mis de côté et retirés du WIP." :
      "Cochez l’option pour mettre de côté les fichiers non suivis.";
    stashMessage.value = "";
    stashUntracked.checked = false;
    stashUntracked.disabled = !files.some((file) => file.area === "untracked");
    confirmChange.disabled = !tracked.length;
    confirmChange.textContent = "Créer le stash";
  } else if (dropping && stash) {
    requiredElement("#restore-title", "h2").textContent = "Supprimer " + stash.selector + " ?";
    requiredElement("#restore-description", "p").textContent =
      "Cette entrée sera retirée de la liste des stashs. La copie de travail et l’index resteront intacts.";
    confirmChange.textContent = "Supprimer le stash";
  } else if (popping && stash) {
    requiredElement("#restore-title", "h2").textContent = "Pop sur " + stash.selector + " ?";
    requiredElement("#restore-description", "p").textContent =
      "Vedr réappliquera les fichiers et tentera de rétablir leur état indexé. Le stash sera supprimé uniquement si la réapplication réussit.";
    confirmChange.textContent = "Réappliquer et supprimer";
  } else {
    requiredElement("#restore-title", "h2").textContent = "Réappliquer " + String(stash?.selector) + " ?";
    requiredElement("#restore-description", "p").textContent =
      "Vedr réappliquera les fichiers du stash et tentera de rétablir leur état indexé. Des conflits peuvent apparaître dans le WIP. Le stash sera conservé.";
    confirmChange.textContent = "Réappliquer le stash";
  }
  restoreDialog.showModal();
}

stashUntracked.addEventListener("change", () => {
  if (pendingChange?.kind === "createStash") confirmChange.disabled = !pendingChange.hasTracked && !stashUntracked.checked;
});

restoreDialog.addEventListener("cancel", () => { pendingChange = null; });
requiredElement("#restore-dialog form", "form").addEventListener("submit", (event) => { void (async () => {
  event.preventDefault();
  const request = pendingChange;
  pendingChange = null;
  restoreDialog.close();
  if (!(event.submitter instanceof HTMLButtonElement) || event.submitter.value !== "restore" || !request || request.session !== state.session) return;
  const { stash, kind } = request;
  const stashChange = ["createStash", "applyStash", "dropStash", "popStash"].includes(kind);
  if (kind !== "dropStash") wipVersion++;
  state.worktreeOperation = {
    createStash: "Création du stash…", applyStash: "Réapplication du stash…", restore: "Restauration en cours…",
    restoreCommitFile: "Restauration depuis le commit…", trashFile: "Déplacement dans la corbeille…",
    dropStash: "Suppression du stash…", popStash: "Pop en cours…", createCommit: "Création du commit…",
  }[kind];
  updateRepositoryControls();
  renderInspector();
  let message;
  try {
    if (kind === "trashFile") {
      await git("trashFile", { key: request.file.key });
      message = "Fichier placé dans la corbeille.";
      return;
    }
    if (kind === "restoreCommitFile") {
      await git("restoreCommitFile", { id: request.commitId, key: request.file.key });
      message = "Fichier restauré depuis le commit " + shortId(request.commitId) + ".";
      return;
    }
    if (kind === "createCommit") {
      const msg = commitMessage.value;
      const res = await git("createCommitOptions", { message: msg, noVerify: false });
      if (res.result?.status === "hook_failed") {
        state.worktreeOperation = null;
        updateRepositoryControls();
        renderInspector();
        activity.showHookFailed(res.result.hookEntry, async () => {
          const forced = await git("createCommitOptions", { message: msg, noVerify: true });
          if (forced.opened) {
            state.commitDraft = "";
            await loadRepository(forced.opened);
            showMessage("Commit créé (--no-verify) · " + shortId(forced.opened.repo.head));
          }
        });
        message = res.result.message;
        return;
      }
      const opened = res.opened;
      if (!opened) throw new Error(res.result?.message || "Aucun commit créé.");
      state.commitDraft = "";
      state.worktreeOperation = null;
      await loadRepository(opened);
      const head = opened.repo.head;
      if (head) await revealCommit(head, true);
      message = "Commit créé · " + shortId(head);
      return;
    }
    if (kind === "createStash") {
      const created = await git("createStash", { message: stashMessage.value, includeUntracked: stashUntracked.checked });
      if (created) requiredElement("#stash-group", "details").open = true;
      message = created ? "Stash créé." : "Aucune modification à mettre de côté.";
      return;
    }
    if (kind === "applyStash" && stash) {
      await git("applyStash", { id: stash.id });
      message = "Stash réappliqué et conservé.";
      return;
    }
    if ((kind === "dropStash" || kind === "popStash") && stash) {
      const warning = await git(kind, { stash });
      if (warning) {
        message = "Stash réappliqué. Vedr n’a pas pu retirer l’entrée.\n" + warning;
      } else {
        closeInspector(false);
        (requiredElement("#branch-panel", "aside").hidden ? requiredElement("#show-branches", "button") : $("#stash-group summary"))?.focus();
        message = kind === "popStash" ? "Stash réappliqué puis supprimé." : "Stash supprimé.";
      }
      return;
    }
    if (kind !== "restore") return;
    const { all, file } = request;
    if (!all && !file) return;
    if (stash && file) {
      await git("restoreStashFile", { id: stash.id, source: file.source, key: file.key });
      message = "Fichier restauré depuis le stash.";
      return;
    }
    const remaining = await (all ? git("discardTrackedWorktree") :
      git("restoreWorktreeFile", { area: file?.area, key: file?.key }));
    await updateWipInspector(remaining);
    const tracked = trackedChanges(remaining);
    const pending = all ? tracked.length : file && remaining.some((entry) => fileSelectionKey(entry) === fileSelectionKey(file));
    message = pending ? "Le WIP contient encore des modifications suivies." :
      all ? "Modifications suivies annulées." : "Fichier restauré.";
  } catch (error) {
    // Git can report an error after updating some paths. Reread the actual WIP.
    if ((kind === "restore" && !stash) || kind === "createCommit") await inspect(null, WIP, null, true);
    message = String(error);
  } finally {
    state.worktreeOperation = null;
    updateRepositoryControls();
    renderInspector();
    if (state.inspector) $('[data-file][aria-pressed="true"]', inspector)?.focus({ preventScroll: true });
    showMessage(message);
    if (kind === "trashFile" && state.comparison?.wip && state.range?.length === 2) {
      await inspect(state.comparison.from, state.comparison.to, null, true);
    } else if ((stash || stashChange || kind === "restoreCommitFile" || kind === "trashFile") && kind !== "dropStash") {
      void refreshWip();
    }
    if (["createStash", "dropStash", "popStash"].includes(kind)) void refreshStashes();
  }
})(); });

/** @template {Event} E @param {(event: E) => Promise<void>} action */
function handleAction(action) {
  return (/** @type {E} */ event) => { action(event).catch(showMessage); };
}

// Re-read switching after async Git operations, which may change the active tab.
function isSwitching() {
  return state.switching;
}

function renderInspector() {
  inspector.hidden = !state.inspector;
  if (inspector.hidden) return;
  const focused = closestElement(document.activeElement, "#inspector") && activeHtmlElement()?.dataset.focus;
  const fileScroll = inspector.querySelector(".file-pane")?.scrollTop || 0;
  const comparison = state.comparison;
  const activeFile = currentFile();
  const files = comparison?.files || [];
  const wip = state.inspectingWip;
  const stash = state.activeStash;
  const directWip = wip && state.range?.length !== 2;
  const heading = state.range?.length === 2 ? '<div class="endpoints">' + endpoint(state.range[0], "A") +
    icon("arrow", true) + endpoint(state.range[1], "B") + '</div>' :
    stash ? '<strong class="commit-title" title="' + esc(stash.subject) + '">' + esc(stash.selector + " · " + stashTitle(stash)) + '</strong>' :
    directWip ? '<strong class="commit-title">WIP · Modifications locales</strong>' :
    '<strong class="commit-title" title="' + esc(state.commit?.subject) + '">' + shortId(state.commit?.id) + " · " +
      esc(state.commit?.subject || "(message vide)") + '</strong>';
  const commit = state.commit;
  const parent = commit && commit.parents.length > 1 ? '<label>Parent <select class="parent-select" id="parent-select" data-focus="parent">' +
    commit.parents.map((id, i) => '<option value="' + id + '"' + ((comparison?.from || commit.parents[0]) === id ? " selected" : "") + '>' +
      String(i + 1) + " · " + shortId(id) + '</option>').join("") + '</select></label>' : "";
  const tracked = directWip ? trackedChanges(files) : [];
  const blocked = state.worktreeOperation || state.inspectorBusy ? " disabled" : "";
  const discard = tracked.length ? '<button class="icon-button danger" data-action="discard-tracked" data-focus="discard-tracked"' +
    ' aria-label="Annuler les modifications suivies" title="' +
    (tracked.some((file) => file.status === "U") ? "Résolvez les conflits Git avant la restauration" : "Annuler les modifications suivies") + '"' +
    (tracked.some((file) => file.status === "U") ? " disabled" : blocked) + '>' + icon("trash") + '</button>' : "";
  const commitAction = directWip && stagedFiles(files).length ?
    '<button class="button commit-action" data-action="create-commit" data-focus="create-commit"' +
    (files.some((file) => file.status === "U") ? ' disabled title="Résolvez les conflits Git avant de créer un commit"' : blocked) +
    '>Créer un commit</button>' : "";
  const stashAction = directWip && files.length && state.repo?.head ?
    '<button class="button" data-action="create-stash" data-focus="create-stash"' +
    (tracked.some((file) => file.status === "U") ? ' disabled title="Résolvez les conflits Git avant de créer un stash"' : blocked) +
    '>' + icon("stash", true) + 'Créer un stash</button>' :
    stash && state.repo?.hasWorktree && comparison ?
      '<button class="button" data-action="apply-stash" data-focus="apply-stash"' + blocked +
      '>' + icon("back", true) + 'Réappliquer le stash</button>' +
      '<button class="button" data-action="pop-stash" data-focus="pop-stash" title="Réappliquer le stash et le supprimer en cas de réussite"' +
      blocked + '>Pop</button>' : "";
  const dropStash = stash ?
    '<button class="icon-button danger" data-action="drop-stash" data-focus="drop-stash" aria-label="Supprimer le stash" title="Supprimer le stash"' +
    blocked + '>' + icon("trash") + '</button>' : "";
  const expandDiffBtn = activeFile ?
    '<button class="button" data-action="open-central-diff" title="Ouvrir le diff en vue centrale Split">' + icon("split", true) +
    (state.centralDiffOpen ? "Graphe" : "Diff Split") + '</button>' : "";
  const commitOpsBtns = !wip && !stash && state.commit && state.repo?.hasWorktree ?
    '<button class="button" data-action="copy-forge-link" title="Copier le lien direct sur GitLab / GitHub">Lien Forge</button>' +
    '<button class="button" data-action="revert-commit" title="Annuler ce commit via git revert">Revert</button>' +
    '<button class="button danger" data-action="reset-commit" title="Reset (soft/mixed/hard) vers ce commit">Reset…</button>' : "";
  const commitMetaHtml = !wip && !stash && state.commit ? (() => {
    const d = state.commitDetails;
    const author = d?.author || state.commit.author || "";
    const email = d?.authorEmail ? " <" + d.authorEmail + ">" : "";
    const committed = formatDate(d?.timestamp ?? state.commit.timestamp);
    const authored = d ? formatDate(d.authorTimestamp) : committed;
    const body = d?.body ? '<pre class="inspector-commit-body">' + esc(d.body) + '</pre>' : "";
    const parents = (d?.parents || state.commit.parents || []).map((pid) =>
      '<button type="button" class="inspector-parent-link" data-jump="' + esc(pid) + '" title="Aller au parent ' + esc(pid) + '">Parent ' + shortId(pid) + '</button>'
    ).join("");
    return '<div class="inspector-commit-meta">' + body +
      '<div class="inspector-commit-sub"><span>' + esc(author + email) + '</span><span title="Date du commit">' +
      committed + '</span>' + (authored === committed ? "" : '<span title="Date d’auteur, conservée par un rebase ou un amend">Écrit le ' +
      authored + '</span>') + parents + '</div></div>';
  })() : "";
  const squashRangeBtn = state.range?.length === 2 && !wip && !stash && state.repo?.hasWorktree && state.repo.branch
    ? '<button class="button" data-action="squash-range" title="Fusionner (squash) les commits de cette plage">Squash…</button>'
    : "";
  const buttons = state.restore ? '<button class="button" data-action="back" data-focus="back">' + icon("back") + 'Retour à la comparaison</button>' :
    state.range?.length === 2 ? '<button class="button" data-action="swap" data-focus="swap">' + icon("swap") + 'Inverser A/B</button>' + squashRangeBtn : "";
  const fileHint = !state.centralDiffOpen && files.length
    ? '<p class="file-pane-hint">Cliquez sur un fichier pour ouvrir le diff en grand.</p>'
    : "";
  const inspectorError = !comparison && state.detail && typeof state.detail === "object" && "error" in state.detail
    ? '<p class="inspect-note" role="alert">' + esc(state.detail.error) + '</p>'
    : "";
  inspector.classList.toggle("is-central-open", state.centralDiffOpen);
  inspector.innerHTML = '<div id="resize-inspector" class="split-handle" role="separator" aria-orientation="vertical" aria-label="Largeur de l’inspecteur" tabindex="0"></div>' +
    '<header class="inspector-head"><div class="inspector-head-top">' + heading + '<span class="file-summary">' + (comparison ? String(files.length) + " fichier" + (files.length === 1 ? "" : "s") : "") +
    '</span><button class="icon-button" data-action="close" aria-label="Fermer l’inspecteur"' + (state.worktreeOperation ? " disabled" : "") + '>' +
    icon("close") + '</button></div><div class="inspector-actions">' + parent + buttons + expandDiffBtn + commitOpsBtns + commitAction + stashAction + dropStash + discard + '</div></header>' + commitMetaHtml +
    '<div class="inspect-body"><aside class="file-pane" aria-label="Fichiers modifiés">' + (inspectorError || fileGroups(files, directWip) + fileHint) +
    '</aside></div>';
  const pane = inspector.querySelector(".file-pane");
  if (pane) pane.scrollTop = fileScroll;
  if (focused) $('[data-focus="' + focused + '"]', inspector)?.focus({ preventScroll: true });
  configureSeparator();
}

function renderDetail(forCentral = false) {
  if (state.worktreeOperation) return '<p class="inspect-note" role="status">' + state.worktreeOperation + '</p>';
  if (state.inspectorBusy) return '<p class="inspect-note loading-note" role="status">Lecture Git en cours…</p>';
  const detail = state.detail;
  if (detail && typeof detail === "object" && "error" in detail) return '<p class="inspect-note" role="alert">' + esc(detail.error) + '</p>';
  const file = currentFile();
  if (!file) return '<p class="inspect-note">Aucune modification de fichier pour cet état.</p>';
  if (state.tab === "Diff") {
    if (state.diffViewKind === "file" || state.viewAllFiles) {
      const rendered = renderFileContentHtml(state.fileContentDetail, file.path, state.diffWordWrap, forCentral ? state.diffSearch : "");
      if (forCentral) state.diffMatchCount = rendered.matchCount;
      return rendered.html;
    }
    if (state.imageDiff && forCentral) {
      return renderImageDiffHtml(state.imageDiff.beforeUrl, state.imageDiff.afterUrl, state.imageDiffMode, state.imageDiffRatio);
    }
    if (typeof detail !== "string" || !detail) return '<p class="inspect-note">Diff vide.</p>';
    const selectable = directWipOpen() && canUpdateIndexSelection(file, state.detail);
    const mode = forCentral ? state.diffMode : "inline";
    const rendered = renderRichDiff({
      patchText: detail,
      filename: file.path,
      mode,
      wordWrap: forCentral && state.diffWordWrap,
      searchQuery: forCentral ? state.diffSearch : "",
      selectable,
      stagedArea: file.area === "staged",
    });
    if (forCentral) {
      state.diffHunkCount = rendered.hunkCount;
      state.diffMatchCount = rendered.matchCount;
    }
    return rendered.html;
  }
  if (!Array.isArray(detail) || !detail.length) return '<p class="inspect-note">Aucun résultat pour ce fichier.</p>';
  const bounded = detail.slice(0, 1500);
  const truncated = bounded.length < detail.length ? '<p class="inspect-note">1 500 premières lignes affichées.</p>' : "";
  if (state.tab === "Historique") {
    return '<div class="history-rows" aria-label="Historique du fichier">' + bounded.filter((entry) => "id" in entry).map((commit) =>
      '<button class="history-item" data-trace="' + commit.id + '" title="Voir le commit ' + commit.id +
      '" aria-pressed="' + String((state.selected === commit.id)) + '"><code class="history-hash">' + shortId(commit.id) +
      '</code><span class="history-message">' + esc(commit.subject || "(message vide)") +
      '</span><span class="history-date">' + formatDate(commit.timestamp) + '</span>' + icon("arrow", true) + '</button>').join("") + '</div>';
  }
  return '<div class="history-rows blame" aria-label="Attribution des lignes">' + bounded.filter((entry) => "commit" in entry).map((line) =>
    '<button class="history-item" data-trace="' + line.commit + '" title="' + esc(line.author + " · " + line.commit) +
    '"><code class="history-hash">' + shortId(line.commit) + '</code><span class="line-no">' + String(line.number) +
    '</span><code class="history-message">' + esc(line.content || " ") + '</code></button>').join("") + truncated + '</div>';
}

function openCentralDiff() {
  if (!state.inspector || !currentFile()) return;
  closeRefList();
  if (!state.centralDiffOpen) {
    state.savedGraphScroll = scroller.scrollTop;
    state.branchPanelWasOpen = !requiredElement("#branch-panel", "aside").hidden;
    state.centralDiffOpen = true;
    requiredElement("#graph", "section").hidden = true;
    centralDiff.hidden = false;
    requiredElement("#branch-panel", "aside").hidden = true;
    branchRail.hidden = false;
  }
  renderInspector();
  renderCentralDiff();
}

function closeCentralDiff() {
  if (!state.centralDiffOpen) return;
  state.centralDiffOpen = false;
  centralDiff.hidden = true;
  centralDiff.innerHTML = "";
  requiredElement("#graph", "section").hidden = false;
  branchRail.hidden = true;
  requiredElement("#branch-panel", "aside").hidden = !state.branchPanelWasOpen;
  requiredElement("#show-branches", "button").hidden = state.branchPanelWasOpen;
  renderInspector();
  rebuildGraph();
  if (typeof state.savedGraphScroll === "number") scroller.scrollTop = state.savedGraphScroll;
}

function renderCentralDiff() {
  if (!state.centralDiffOpen || !state.inspector) {
    centralDiff.hidden = true;
    return;
  }
  centralDiff.hidden = false;
  const file = currentFile();
  const wip = state.inspectingWip;
  const stash = state.activeStash;
  const directWip = wip && state.range?.length !== 2;
  const blocked = state.worktreeOperation || state.inspectorBusy ? " disabled" : "";
  const restorable = stash ? state.repo?.hasWorktree && file && file.status !== "D" :
    directWip && canRestoreFile(file);
  const commitRestorable = !stash && !wip && state.repo?.hasWorktree && file && file.status !== "D" && state.comparison?.to && state.comparison.to !== WIP;
  const displayId = stash ? (file?.source === "untracked" ? "Non suivi dans le stash" : shortId(stash.id)) :
    directWip && file ? WIP_AREAS.find(([area]) => area === file.area)?.[2] :
    state.restore ? state.selected : file?.status === "D" && state.tab !== "Diff" ? state.comparison?.from : state.comparison?.to;
  const bodyHtml = renderDetail(true);
  const activeSearchInput = centralDiff.querySelector("input#central-diff-search");
  const hadSearchFocus = activeSearchInput instanceof HTMLInputElement && document.activeElement === activeSearchInput;
  const searchSel = hadSearchFocus ? [activeSearchInput.selectionStart, activeSearchInput.selectionEnd] : null;
  const prevScroll = centralDiff.querySelector(".central-diff-body")?.scrollTop || 0;

  centralDiff.innerHTML =
    '<header class="central-diff-toolbar">' +
      '<button type="button" class="icon-button" data-central-action="close" title="Fermer le diff et revenir au graphe (Échap)" aria-label="Revenir au graphe">' + icon("close") + '</button>' +
      '<div class="file-heading central-diff-heading">' +
        icon("file") +
        '<strong class="central-diff-path" title="' + esc(file?.path) + '">' + esc(file?.path || "Aucun fichier") + '</strong>' +
        '<code title="' + esc(displayId) + '">' + (directWip || stash ? esc(displayId) : endpointLabel(displayId)) + '</code>' +
      '</div>' +
      '<div class="segmented" role="group" aria-label="Vue Diff ou Fichier">' +
        '<button type="button" data-diff-view-kind="diff" aria-pressed="' + String((state.diffViewKind === "diff")) + '">Diff</button>' +
        '<button type="button" data-diff-view-kind="file" aria-pressed="' + String((state.diffViewKind === "file")) + '">Fichier</button>' +
      '</div>' +
      (state.tab === "Diff" && state.diffViewKind === "diff"
        ? '<div class="segmented" role="group" aria-label="Mode de diff">' +
            '<button type="button" data-diff-mode="split" aria-pressed="' + String(state.diffMode === "split") + '">Split</button>' +
            '<button type="button" data-diff-mode="inline" aria-pressed="' + String((state.diffMode === "inline")) + '">Inline</button>' +
            '<button type="button" data-diff-mode="hunk" aria-pressed="' + String((state.diffMode === "hunk")) + '">Hunk</button>' +
          '</div>'
        : '') +
      '<div class="segmented tabs" role="group" aria-label="Analyse fichier">' +
        '<button type="button" data-tab="Diff" data-central-tab="Diff" aria-pressed="' + String((state.tab === "Diff")) + '">Changements</button>' +
        (!wip && !stash
          ? '<button type="button" data-tab="Historique" data-central-tab="Historique" aria-pressed="' + String((state.tab === "Historique")) + '">Historique</button>' +
            '<button type="button" data-tab="Blame" data-central-tab="Blame" aria-pressed="' + String((state.tab === "Blame")) + '">Blame</button>'
          : '') +
      '</div>' +
      '<button type="button" class="icon-button" data-central-action="prev-hunk" title="Bloc précédent (⌥ ↑)" aria-label="Bloc précédent">' + icon("up", true) + '</button>' +
      '<button type="button" class="icon-button" data-central-action="next-hunk" title="Bloc suivant (⌥ ↓)" aria-label="Bloc suivant">' + icon("chev", true) + '</button>' +
      '<label class="diff-search-inline">' + icon("search", true) +
        '<input id="central-diff-search" type="search" aria-label="Chercher dans le diff" placeholder="Chercher dans le diff…" value="' + esc(state.diffSearch) + '">' +
        (state.diffSearch ? '<span>' + String(state.diffMatchCount) + '</span>' : '') +
      '</label>' +
      '<button type="button" class="button" data-central-action="ignore-ws" aria-pressed="' + String(state.diffIgnoreWhitespace) + '" title="Masquer les changements d’espaces">Sans espaces</button>' +
      '<button type="button" class="button" data-central-action="expand-ctx" aria-pressed="' + String((state.diffContextLines > 3)) + '" title="Étendre le contexte">' +
        (state.diffContextLines <= 3 ? 'Contexte +20' : state.diffContextLines <= 20 ? 'Fichier complet' : 'Contexte 3') +
      '</button>' +
      '<button type="button" class="button" data-central-action="word-wrap" aria-label="Retour à la ligne" aria-pressed="' + String(state.diffWordWrap) + '" title="Retour à la ligne">' + icon("wrap", true) + '</button>' +
      (state.repo?.hasWorktree && file
        ? '<button type="button" class="button" data-central-action="open-editor" title="Éditer dans le dossier de travail">' + icon("external", true) + 'Éditer</button>'
        : '') +
      (directWip && file && file.status !== "U"
        ? '<button type="button" class="button" data-action="index-file" data-central-action="index-file"' + blocked + '>' + (file.area === "staged" ? "Désindexer" : "Indexer") + '</button>'
        : '') +
      (restorable
        ? '<button type="button" class="button" data-action="restore-file" data-central-action="restore-file"' + blocked + '>Restaurer le fichier</button>'
        : '') +
      (commitRestorable
        ? '<button type="button" class="button" data-action="restore-commit-file" data-central-action="restore-commit-file"' + blocked + '>Restaurer depuis ce commit</button>'
        : '') +
    '</header>' +
    '<div class="central-diff-body">' + bodyHtml + '</div>';

  const bodyEl = centralDiff.querySelector(".central-diff-body");
  if (bodyEl) bodyEl.scrollTop = prevScroll;
  if (hadSearchFocus) {
    const nextInput = centralDiff.querySelector("input#central-diff-search");
    if (nextInput instanceof HTMLInputElement) {
      nextInput.focus();
      if (searchSel) nextInput.setSelectionRange(searchSel[0], searchSel[1]);
    }
  }
}

/**
 * @param {number} direction
 */
function jumpHunk(direction) {
  const anchors = [...centralDiff.querySelectorAll("[data-hunk-anchor]")];
  if (!anchors.length) return;
  state.diffHunkIndex = (state.diffHunkIndex + direction + anchors.length) % anchors.length;
  anchors[state.diffHunkIndex].scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeInspector(focus = true, keepRange = false) {
  if (state.centralDiffOpen) closeCentralDiff();
  detailVersion++;
  const stash = state.activeStash;
  Object.assign(state, {
    inspector: false, inspectorBusy: false, comparison: null, detail: null, restore: null,
    activeStash: null, commitDetails: null, viewAllFiles: false, allTreeFiles: null,
  });
  if (stash) markActiveStash();
  if (!keepRange) state.range = null;
  renderInspector();
  renderCentralDiff();
  renderRows();
  renderControls();
  if (focus && stash) {
    const row = [...Array.from(stashList.querySelectorAll("[data-stash-ref]")).filter((node) => node instanceof HTMLElement)].find((item) => item.dataset.stashRef === stash.selector);
    (row ?? $("#stash-group summary"))?.focus();
  } else if (focus && state.selected) scrollToCommit(state.selected, true);
}

/**
 * @param {string} id
 */
async function traceCommit(id) {
  await traceVisible(id, traceOrigin());
}

function traceOrigin() {
  return {
    selected: state.selected, focus: state.graphFocus, offset: state.offset, commits: state.commits.slice(), more: state.more,
    scroll: state.centralDiffOpen && typeof state.savedGraphScroll === "number" ? state.savedGraphScroll : scroller.scrollTop,
    filter: state.filter, solo: state.solo, fileKey: state.fileKey, tab: state.tab,
    centralDiffOpen: state.centralDiffOpen,
  };
}

/**
 * @param {string} id
 * @param {TraceOrigin} previous
 */
async function traceVisible(id, previous) {
  const session = state.session;
  if (state.centralDiffOpen) closeCentralDiff();
  const onHidden = () => { showReveal(id, () => traceVisible(id, previous)); };
  if (!await revealCommit(id, true, null, onHidden) || session !== state.session) return;
  if (state.range?.length === 2 && !state.restore) state.restore = previous;
  state.selected = state.graphFocus = id;
  renderRows();
  renderInspector();
  renderHint();
  scrollToCommit(id, true);
}

async function returnToComparison() {
  const previous = state.restore;
  if (!previous) return;
  state.restore = null;
  if (previous.filter !== state.filter || graphKey(previous.solo) !== graphKey(state.solo)) {
    await applyFilter(previous.filter, previous.solo);
  }
  Object.assign(state, {
    selected: previous.selected, graphFocus: previous.focus, offset: previous.offset, commits: previous.commits,
    more: previous.more, fileKey: previous.fileKey, tab: previous.tab, spine: null,
  });
  rebuildGraph();
  scroller.scrollTop = previous.scroll;
  state.savedGraphScroll = previous.scroll;
  loadPinnedSpine().catch(showMessage);
  renderRows();
  if (previous.centralDiffOpen && currentFile()) {
    openCentralDiff();
    await loadDetail();
  } else {
    renderInspector();
  }
  ($('[data-tab="' + previous.tab + '"]', centralDiff) ||
    $('[data-focus="tab-' + previous.tab + '"]', inspector))?.focus({ preventScroll: true });
}

function configureSeparator() {
  const handle = $("#resize-inspector");
  if (!handle) return;
  const min = 260;
  const max = Math.round(innerWidth * .68);
  const width = () => inspector.getBoundingClientRect().width;
  /** @param {number} size */
  const setWidth = (size) => {
    const value = Math.round(Math.max(min, Math.min(size, max)));
    document.documentElement.style.setProperty("--inspector-width", String(value) + "px");
    handle.setAttribute("aria-valuenow", String(value));
    renderRows();
  };
  handle.setAttribute("aria-valuemin", String(min));
  handle.setAttribute("aria-valuemax", String(max));
  handle.setAttribute("aria-valuenow", String(Math.round(width())));
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    setWidth(width() + (event.key === "ArrowLeft" ? 24 : -24));
  });
  handle.addEventListener("pointerdown", (event) => {
    handle.setPointerCapture(event.pointerId);
    const x = event.clientX;
    const original = width();
    /** @param {PointerEvent} next */
    const move = (next) => { setWidth(original + x - next.clientX); };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", () => { handle.removeEventListener("pointermove", move); }, { once: true });
  });
}

function closeFilter() {
  filterOptions.hidden = true;
  filterButton.setAttribute("aria-expanded", "false");
}

requiredElement("#welcome-open", "button").addEventListener("click", () => { openRepository().catch(showMessage); });
requiredElement("#refresh-repository", "button").addEventListener("click", () => { openRepository("refresh_repository").catch(showMessage); });
fetchButton.addEventListener("click", () => { fetchRepository().catch(showMessage); });
for (const [id, operation] of /** @type {const} */ ([
  ["clone-repository", "clone"], ["clone-repository-open", "clone"],
  ["push-branch", "push"], ["pull-branch", "pull"],
])) {
  requiredElement("#" + id, "button").addEventListener("click", (event) => { network.open(operation, event.currentTarget); });
}
requiredElement("#hide-branches", "button").addEventListener("click", () => { setBranchPanel(false); });
requiredElement("#show-branches", "button").addEventListener("click", () => { setBranchPanel(true); });
branchQuery.addEventListener("input", () => {
  state.branchQuery = branchQuery.value;
  renderBranchTree();
});
branchTree.addEventListener("toggle", (event) => {
  if (event.target instanceof HTMLDetailsElement && event.target.dataset.folder && !state.branchQuery.trim() && event.target.isConnected) {
    state.branchFolders.set(event.target.dataset.folder, event.target.open);
  }
}, true);
stashList.addEventListener("click", (event) => {
  const row = closestElement(event.target, "[data-stash-ref]");
  if (!row || state.worktreeOperation || state.switching || state.fetching || state.opening) return;
  const stash = state.stashes?.find((entry) => entry.selector === row.dataset.stashRef);
  if (stash) inspectStash(stash).catch(showMessage);
});
branchTree.addEventListener("click", handleAction(async (event) => {
  const action = closestElement(event.target, "[data-branch-action]");
  if (action && state.repo) {
    const ref = state.repo.refs.find((item) => graphKey(item) === action.dataset.branchKey);
    if (!ref) return;
    if (action.dataset.branchAction === "solo") {
      if (graphKey(state.solo) === graphKey(ref)) await applyFilter("all");
      else await applyFilter("solo", ref);
    } else if (action.dataset.branchAction === "delete") {
      openDeleteBranchDialog(ref.name);
    } else {
      pinBranch(ref);
    }
    return;
  }
  const leaf = closestElement(event.target, "[data-branch-tip]");
  const tip = leaf?.dataset.branchTip;
  if (!tip || event.detail > 1 || state.switching) return;
  const session = state.session;
  if (await revealCommit(tip, false) && session === state.session && !isSwitching()) {
    selectCommit(tip, event.shiftKey).catch(showMessage);
  }
}));
branchTree.addEventListener("dblclick", (event) => {
  const leaf = closestElement(event.target, "[data-local-branch], [data-remote-branch]");
  if (leaf) checkoutBranch(leaf).catch(showMessage);
});
branchTree.addEventListener("keydown", (event) => {
  const leaf = closestElement(event.target, "[data-local-branch], [data-remote-branch]");
  if (leaf && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    checkoutBranch(leaf).catch(showMessage);
  }
});
checkoutName.addEventListener("input", () => {
  checkoutCreate.disabled = !checkoutName.value.trim();
});
checkoutName.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  checkoutCreate.click();
});
notice.lastElementChild?.addEventListener("click", dismissNotice);
compareButton.addEventListener("click", beginCompare);
queryInput.addEventListener("input", () => {
  state.query = queryInput.value;
  lastRows = "";
  renderRows();
  scheduleSearch();
});
queryInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  nextMatch(event.shiftKey ? -1 : 1).catch(showMessage);
});
requiredElement("#next-match", "button").addEventListener("click", () => { nextMatch(1).catch(showMessage); });
requiredElement("#previous-match", "button").addEventListener("click", () => { nextMatch(-1).catch(showMessage); });
filterButton.addEventListener("click", () => {
  filterOptions.hidden = !filterOptions.hidden;
  filterButton.setAttribute("aria-expanded", String(!filterOptions.hidden));
  if (!filterOptions.hidden) $('[aria-pressed="true"]', filterOptions)?.focus();
});
filterOptions.addEventListener("click", (event) => {
  const option = closestElement(event.target, "[data-filter]");
  const filter = option?.dataset.filter;
  if (!filter) return;
  closeFilter();
  applyFilter(filter).catch(showMessage);
  filterButton.focus();
});
const columnsButton = requiredElement("#columns-button", "button");
const columnsOptions = requiredElement("#columns-options", "div");

/**
 * @param {boolean} open
 */
function toggleColumns(open) {
  columnsOptions.hidden = !open;
  columnsButton.setAttribute("aria-expanded", String(open));
  if (open) {
    syncColumnControls();
    $("input", columnsOptions)?.focus();
  }
}

columnsButton.addEventListener("click", () => { toggleColumns(Boolean(columnsOptions.hidden)); });
columnsOptions.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  const target = event.target;
  const column = graphColumns.find((key) => key === target.dataset.column);
  if (!column) return;
  state.preferences.columns[column] = event.target.checked;
  applyGraphColumns();
  saveGraphPreferences();
});
requiredElement("#reset-columns", "button").addEventListener("click", () => {
  state.preferences.columns = {};
  applyGraphColumns();
  saveGraphPreferences();
});
requiredElement("#leave-solo", "button").addEventListener("click", handleAction(async () => {
  await applyFilter("all");
  filterButton.focus();
}));
document.addEventListener("click", (event) => {
  if (!closestElement(event.target, "#filter-button, #filter-options")) closeFilter();
  if (!closestElement(event.target, "#columns-button, #columns-options")) toggleColumns(false);
});

// A sibling of the commit button keeps each expanded reference independently actionable.
const refList = document.createElement("div");
refList.className = "ref-list";
refList.popover = "manual";
refList.setAttribute("role", "group");
refList.setAttribute("aria-label", "Branches et tags du commit");

function closeRefList(restoreFocus = false) {
  const row = refList.previousElementSibling;
  if (row?.getAttribute("aria-expanded") !== "true") return;
  // Removing a focused button fires focusout synchronously.
  row.setAttribute("aria-expanded", "false");
  refList.remove();
  if (restoreFocus && row instanceof HTMLElement) row.focus({ preventScroll: true });
}

/** @param {HTMLElement} row */
function openRefList(row, keyboard = false) {
  const id = row.dataset.commit;
  const stack = $(".ref-stack", row);
  if (!id || !stack || !row.parentElement) return;
  if (refList.previousElementSibling !== row) {
    closeRefList();
    const bounds = scroller.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    const above = rect.bottom - bounds.top;
    const below = bounds.top + scroller.clientHeight - rect.top;
    refList.innerHTML = graphLabels(id).map((label) => graphBadge(label, id)).join("");
    // The first click can resize the graph when it opens the inspector. Keep the
    // menu anchored in the viewport so the second click hits the same reference.
    refList.style.minWidth = String(stack.offsetWidth) + "px";
    refList.style.maxWidth = String(Math.min(560, scroller.clientWidth - 20)) + "px";
    refList.style.setProperty("--row-lane", row.style.getPropertyValue("--row-lane"));
    refList.style.setProperty("--ref-left", String(Math.max(bounds.left, stack.getBoundingClientRect().left)) + "px");
    refList.style.setProperty("--ref-top", String(rect.top) + "px");
    refList.style.setProperty("--ref-bottom", String(window.innerHeight - rect.bottom) + "px");
    row.parentElement.append(refList);
    if (CSS.supports("selector(:popover-open)")) refList.showPopover();
    const up = refList.scrollHeight > below && above > below;
    refList.classList.toggle("opens-up", up);
    refList.style.maxHeight = String(Math.floor(up ? above : below)) + "px";
    refList.scrollTop = 0;
    row.setAttribute("aria-expanded", "true");
  }
  if (keyboard) $("button", refList)?.focus({ preventScroll: true });
}

list.addEventListener("pointerover", (event) => {
  const stack = closestElement(event.target, ".ref-stack");
  const row = stack?.closest(".commit");
  if (row instanceof HTMLElement && event.pointerType !== "touch") openRefList(row);
});
document.addEventListener("pointerover", (event) => {
  if (!refList.isConnected || !(event.target instanceof Node) || refList.contains(event.target)) return;
  if (!closestElement(event.target, ".ref-stack") && !refList.querySelector(":focus-visible")) closeRefList();
});
refList.addEventListener("focusout", (event) => {
  if (!(event.relatedTarget instanceof Node && refList.contains(event.relatedTarget))) closeRefList();
});
window.addEventListener("blur", () => { closeRefList(); });

scroller.addEventListener("scroll", () => {
  closeRefList();
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const viewport = $(".column-viewport");
    if (viewport) viewport.scrollLeft = scroller.scrollLeft;
    renderRows();
    renderHint();
    if (state.filter !== "focus" && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120) {
      loadMore()?.catch(showMessage);
    }
  });
}, { passive: true });
scroller.addEventListener("click", (event) => {
  const row = closestElement(event.target, "[data-commit]");
  if (row && closestElement(event.target, ".extra-refs")) {
    openRefList(row, true);
    return;
  }
  const id = row?.dataset.commit ?? closestElement(event.target, ".ref-list button")?.dataset.branchTip;
  if (id && event.detail < 2 && !state.switching) {
    if (!rewrite.selectCommit(state.commits.find((commit) => commit.id === id))) selectCommit(id, event.shiftKey).catch(showMessage);
    else {
      state.graphFocus = id;
      renderRows();
    }
  }
  const pager = closestElement(event.target, "[data-page]");
  if (pager?.dataset.page === "first") changePage(0).catch(showMessage);
  else if (pager?.dataset.page === "more") loadMore()?.catch(showMessage);
});
/** @param {HTMLElement} badge */
function checkoutGraphRef(badge) {
  if (rewrite.choosing || rewrite.editing || repositoryBusy() || !state.repo?.hasWorktree) return;
  const id = badge.dataset.branchTip ?? badge.closest(".commit")?.getAttribute("data-commit");
  closeRefList();
  if (badge.dataset.tag && id) void runBranchGitOp("checkoutCommit", { id });
  else checkoutBranch(badge).catch(showMessage);
}

list.addEventListener("dblclick", (event) => {
  const badge = closestElement(event.target, "[data-local-branch], [data-remote-branch], [data-tag]");
  if (badge) checkoutGraphRef(badge);
});
list.addEventListener("keydown", (event) => {
  const entry = closestElement(event.target, ".ref-list button");
  if (entry) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      checkoutGraphRef(entry);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const forward = (event.key === "ArrowDown") !== refList.classList.contains("opens-up");
      const next = forward ? entry.nextElementSibling : entry.previousElementSibling;
      if (next instanceof HTMLElement) next.focus();
    }
    return;
  }
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  const row = closestElement(event.target, "[data-commit]");
  if (!row) return;
  if (event.altKey && event.key === "ArrowDown" && row.hasAttribute("aria-expanded")) {
    event.preventDefault();
    openRefList(row, true);
    return;
  }
  closeRefList();
  const current = visible.findIndex(({ id }) => id === row.dataset.commit);
  const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 :
    Math.max(0, Math.min(visible.length - 1, current + (event.key === "ArrowUp" ? -1 : 1)));
  event.preventDefault();
  scrollToCommit(visible[next].id, true);
});
inspector.addEventListener("click", handleAction(async (event) => {
  const button = closestElement(event.target, "button");
  if (!button || state.worktreeOperation) return;
  if (button.dataset.file) {
    state.fileKey = button.dataset.file;
    openCentralDiff();
    loadDetail().catch(showMessage);
  } else if (button.dataset.fileView) {
    state.fileListMode = button.dataset.fileView;
    renderInspector();
  } else if (button.dataset.action === "toggle-all-files") {
    state.viewAllFiles = !state.viewAllFiles;
    if (state.viewAllFiles && !state.allTreeFiles && state.comparison?.to && state.comparison.to !== WIP) {
      try {
        state.allTreeFiles = await git("treeFiles", { rev: state.comparison.to });
      } catch (error) {
        state.viewAllFiles = false;
        showMessage("Impossible de lister tous les fichiers : " + String(error));
      }
    }
    const files = displayedFiles();
    if (!currentFile() && files.length) state.fileKey = fileSelectionKey(files[0]);
    loadDetail().catch(showMessage);
  } else if (button.dataset.action === "open-central-diff") {
    if (state.centralDiffOpen) closeCentralDiff();
    else openCentralDiff();
  } else if (button.dataset.action === "open-editor") {
    const file = currentFile();
    if (file) git("openExternalEditor", { key: file.key, line: 1, editor: state.externalEditor }).catch(showMessage);
  } else if (button.dataset.action === "restore-commit-file") {
    confirmFileChange("restore", currentFile());
  } else if (button.dataset.action === "revert-commit" && state.commit) {
    runBranchGitOp("revertCommit", { id: state.commit.id }).catch(showMessage);
  } else if (button.dataset.action === "copy-forge-link" && state.commit) {
    mrPr.copyForgeLink("commit", state.commit.id).catch(showMessage);
  } else if (button.dataset.action === "reset-commit" && state.commit) {
    openResetDialog(state.commit.id);
  } else if (button.dataset.tab) {
    state.tab = button.dataset.tab;
    loadDetail().catch(showMessage);
  } else if (button.dataset.trace) {
    traceCommit(button.dataset.trace).catch(showMessage);
  } else if (button.dataset.jump) {
    revealCommit(button.dataset.jump).catch(showMessage);
  } else if (button.dataset.action === "restore-file" || button.dataset.action === "discard-tracked") {
    confirmRestore(button.dataset.action === "discard-tracked");
  } else if (button.dataset.action === "index-file") {
    updateIndexFile().catch(showMessage);
  } else if (button.dataset.action === "index-selection") {
    updateIndexFile({ hunkIndex: Number(button.dataset.hunk), lineIndex: button.hasAttribute("data-line") ? Number(button.dataset.line) : null }).catch(showMessage);
  } else if (button.dataset.action === "create-commit") {
    confirmCommit();
  } else if (button.dataset.action === "create-stash") {
    confirmStashChange("createStash");
  } else if (button.dataset.action === "apply-stash") {
    confirmStashChange("applyStash");
  } else if (button.dataset.action === "pop-stash") {
    confirmStashChange("popStash");
  } else if (button.dataset.action === "drop-stash") {
    confirmStashChange("dropStash");
  } else if (button.dataset.action === "back") {
    returnToComparison().catch(showMessage);
  } else if (button.dataset.action === "squash-range" && state.range?.length === 2) {
    const [a, b] = state.range;
    const idxA = state.commits.findIndex((c) => c.id === a);
    const idxB = state.commits.findIndex((c) => c.id === b);
    const older = idxA >= 0 && idxB >= 0 ? (idxA > idxB ? a : b) : a;
    if (state.centralDiffOpen) closeCentralDiff();
    rewrite.startSquash(older);
  } else if (button.dataset.action === "swap" && state.range?.length === 2) {
    const [a, b] = state.range;
    state.range = [b, a];
    state.selected = state.graphFocus = a;
    state.restore = null;
    inspect(b, a, null, true).catch(showMessage);
  } else if (button.dataset.action === "close") {
    closeInspector();
  }
}));
inspector.addEventListener("dblclick", (event) => {
  const fileBtn = closestElement(event.target, "[data-file]");
  if (fileBtn?.dataset.file) {
    state.fileKey = fileBtn.dataset.file;
    openCentralDiff();
    loadDetail().catch(showMessage);
  }
});
inspector.addEventListener("change", (event) => {
  if (event.target instanceof HTMLSelectElement && event.target.id === "parent-select" && state.commit) inspect(event.target.value, state.commit.id, state.commit, true).catch(showMessage);
});

centralDiff.addEventListener("click", (event) => {
  const button = closestElement(event.target, "button");
  if (!button) return;
  if (button.dataset.centralAction === "close") {
    closeCentralDiff();
  } else if (button.dataset.diffMode) {
    state.diffMode = button.dataset.diffMode;
    renderCentralDiff();
  } else if (button.dataset.diffViewKind) {
    state.diffViewKind = button.dataset.diffViewKind;
    loadDetail().catch(showMessage);
  } else if (button.dataset.centralTab || button.dataset.tab) {
    state.tab = button.dataset.centralTab || button.dataset.tab || state.tab;
    state.diffViewKind = "diff";
    loadDetail().catch(showMessage);
  } else if (button.dataset.centralAction === "prev-hunk") {
    jumpHunk(-1);
  } else if (button.dataset.centralAction === "next-hunk") {
    jumpHunk(1);
  } else if (button.dataset.centralAction === "ignore-ws") {
    state.diffIgnoreWhitespace = !state.diffIgnoreWhitespace;
    loadDetail().catch(showMessage);
  } else if (button.dataset.centralAction === "expand-ctx") {
    state.diffContextLines = state.diffContextLines <= 3 ? 20 : state.diffContextLines <= 20 ? 2000 : 3;
    loadDetail().catch(showMessage);
  } else if (button.dataset.centralAction === "word-wrap") {
    state.diffWordWrap = !state.diffWordWrap;
    renderCentralDiff();
  } else if (button.dataset.centralAction === "open-editor") {
    const file = currentFile();
    if (file) git("openExternalEditor", { key: file.key, line: 1, editor: state.externalEditor }).catch(showMessage);
  } else if (button.dataset.centralAction === "restore-file") {
    confirmRestore(false);
  } else if (button.dataset.centralAction === "restore-commit-file") {
    confirmFileChange("restore", currentFile());
  } else if (button.dataset.centralAction === "index-file") {
    updateIndexFile().catch(showMessage);
  } else if (button.dataset.action === "index-selection") {
    updateIndexFile({ hunkIndex: Number(button.dataset.hunk), lineIndex: button.hasAttribute("data-line") ? Number(button.dataset.line) : null }).catch(showMessage);
  } else if (button.dataset.trace) {
    traceCommit(button.dataset.trace).catch(showMessage);
  } else if (button.dataset.imgMode) {
    state.imageDiffMode = button.dataset.imgMode;
    renderCentralDiff();
  }
});
centralDiff.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  if (event.target.id === "central-diff-search") {
    state.diffSearch = event.target.value;
    state.diffSearchIndex = 0;
    renderCentralDiff();
  } else if (event.target.hasAttribute("data-img-slider")) {
    state.imageDiffRatio = Number(event.target.value);
    renderCentralDiff();
  }
});
branchRail.addEventListener("click", () => {
  requiredElement("#branch-panel", "aside").hidden = false;
  branchRail.hidden = true;
  requiredElement("#show-branches", "button").hidden = true;
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && refList.isConnected) {
    event.preventDefault();
    closeRefList(refList.contains(document.activeElement));
    return;
  }
  if (rewriteDialog.open || restoreDialog.open || checkoutDialog.open || network.dialog.open) return;
  if (tabs.handleShortcut(event)) return;
  if (event.metaKey || event.ctrlKey) {
    const key = event.key.toLowerCase();
    if (key === "/") {
      event.preventDefault();
      openShortcutsDialog();
      return;
    }
    if (key === ",") {
      event.preventDefault();
      if (settingsCtrl.isOpen()) settingsCtrl.close();
      else settingsCtrl.open("general").catch(showMessage);
      return;
    }
    if (key === "o") { event.preventDefault(); openRepository().catch(showMessage); }
    if (key === "r" && state.repo) { event.preventDefault(); openRepository("refresh_repository").catch(showMessage); }
    if (key === "f" && state.repo) {
      event.preventDefault();
      if (state.centralDiffOpen) {
        const diffInput = $("#central-diff-search");
        diffInput?.focus();
        if (diffInput instanceof HTMLInputElement) diffInput.select();
      } else {
        queryInput.focus();
        queryInput.select();
      }
    }
  }
  if (event.key === "Escape" && settingsCtrl.isOpen()) {
    settingsCtrl.close();
    return;
  }
  if (event.altKey && state.centralDiffOpen && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    event.preventDefault();
    jumpHunk(event.key === "ArrowUp" ? -1 : 1);
    return;
  }
  if (event.key === "Escape" && state.centralDiffOpen) {
    closeCentralDiff();
    return;
  }
  if (event.key === "Escape" && !columnsOptions.hidden) {
    toggleColumns(false);
    columnsButton.focus();
  } else if (event.key === "Escape" && !filterOptions.hidden) {
    closeFilter();
    filterButton.focus();
  } else if (event.key === "Escape" && state.choosing) {
    beginCompare();
  }
});
window.addEventListener("focus", () => {
  if (!state.repo) return;
  if (!repositoryBusy() && !restoreDialog.open && !checkoutDialog.open && !rewriteDialog.open && !branchOpsDialog.open) {
    void syncActiveRepository();
  } else {
    refreshWip().catch(showMessage);
    refreshStashes().catch(showMessage);
  }
});
window.addEventListener("resize", () => {
  if (!state.repo) return;
  rebuildGraph();
});

const branchOpsDialog = requiredElement("#branch-ops-dialog", "dialog");

async function refreshWorktreesList() {
  const listEl = requiredElement("#worktrees-list", "div");
  const countEl = requiredElement("#worktrees-count", "span");
  if (!state.repo) return;
  try {
    const entries = await git("worktreesList");
    countEl.textContent = String(entries.length);
    listEl.innerHTML = entries.map((wt) =>
      '<div class="wt-row" data-wt-path="' + esc(wt.path) + '">' +
        '<button type="button" class="wt-open-btn" data-wt-open="' + esc(wt.path) + '" title="' + esc(wt.path) + '">' +
          '<span class="wt-row-top">' +
            icon("worktree", true) +
            '<strong>' + esc(wt.name) + (wt.isMain ? ' (principal)' : '') + '</strong>' +
            (wt.locked ? '<span class="wt-lock-indicator" aria-label="Verrouillé">' + icon("lock", true) + '</span>' : '') +
          '</span>' +
          '<small class="wt-row-branch">' + esc(wt.branch || (wt.isDetached ? "HEAD détachée" : "")) + '</small>' +
        '</button>' +
        (!wt.isMain
          ? '<div class="wt-row-actions">' +
              '<button type="button" class="icon-button" data-wt-lock="' + esc(wt.path) + '" data-locked="' + String(wt.locked) + '" aria-label="' + (wt.locked ? "Déverrouiller le worktree" : "Verrouiller le worktree") + '" title="' + (wt.locked ? "Déverrouiller" : "Verrouiller") + '">' + icon(wt.locked ? "unlock" : "lock", true) + '</button>' +
              '<button type="button" class="icon-button danger" data-wt-remove="' + esc(wt.path) + '" aria-label="Supprimer le worktree" title="Supprimer le worktree">' + icon("trash", true) + '</button>' +
            '</div>'
          : '') +
      '</div>'
    ).join("") || '<p class="branch-empty">Aucun worktree.</p>';
  } catch {
    countEl.textContent = "0";
  }
}

function openShortcutsDialog() {
  const dlg = $("#shortcuts-dialog");
  if (!(dlg instanceof HTMLDialogElement)) return;
  if (dlg.open) {
    dlg.close();
    return;
  }
  const shortcuts = [
    ["⌘ T", "Ouvrir un nouvel onglet / Gestion des dépôts"],
    ["⌘ W", "Fermer l’onglet courant"],
    ["⌘ 1 – 9", "Basculer vers l’onglet 1 à 9"],
    ["⌘ O", "Ouvrir un dossier Git local"],
    ["⌘ F", "Rechercher dans le graphe ou le diff ouvert"],
    ["⌘ R", "Actualiser le dépôt courant"],
    ["⌘ Z / ⇧ ⌘ Z", "Annuler / Rétablir la dernière opération Git"],
    ["Ctrl + `", "Afficher ou masquer le terminal intégré"],
    ["⌘ ,", "Ouvrir les Préférences"],
    ["Maj + clic", "Comparer deux commits (A / B)"],
    ["⌥ ↓", "Afficher les branches et tags du commit sélectionné"],
    ["⌥ ↑ / ⌥ ↓", "Aller au bloc précédent / suivant dans le diff"],
    ["1 / 2 / 3 / 4", "Choisir la résolution d’un conflit actif"],
    ["Échap", "Fermer le diff plein écran, un menu ou les Préférences"],
  ];
  dlg.innerHTML =
    '<div class="pm-header"><h2>Raccourcis clavier</h2><button type="button" class="icon-button" data-shortcuts-close aria-label="Fermer">' +
    icon("close") +
    "</button></div>" +
    '<div class="shortcuts-list">' +
    shortcuts
      .map(([k, d]) => '<div class="shortcut-row"><span>' + esc(d) + "</span><kbd>" + esc(shortcutLabel(k)) + "</kbd></div>")
      .join("") +
    "</div>";
  dlg.showModal();
  dlg.querySelector("[data-shortcuts-close]")?.addEventListener("click", () => { dlg.close(); });
}

$("#shortcuts-btn")?.addEventListener("click", openShortcutsDialog);

async function refreshUndoStatus() {
  const undoBtn = requiredElement("#undo-op-btn", "button");
  const redoBtn = requiredElement("#redo-op-btn", "button");
  if (!state.repo) return;
  try {
    const status = await git("undoStatus");
    undoBtn.disabled = !status.undo;
    undoBtn.title = status.undo ? "Annuler : " + status.undo : "Rien à annuler";
    redoBtn.disabled = !status.redo;
    redoBtn.title = status.redo ? "Rétablir : " + status.redo : "Rien à rétablir";
  } catch {
    undoBtn.disabled = redoBtn.disabled = true;
  }
}

/**
 * @param {BranchAction} action
 * @param {Record<string, unknown>} params
 */
async function runBranchGitOp(action, params) {
  try {
    const session = state.session;
    const res = await git(action, params);
    if (session !== state.session) return;
    if (res.opened) await loadRepository(res.opened);
    const result = res.result;
    if (result?.status === "conflict") {
      showMessage(result.message);
      await conflicts.refresh();
      await conflicts.openResolver();
    } else if (result?.status === "hook_failed") {
      activity.showHookFailed(result.hookEntry);
    } else {
      showMessage(result?.message || res.message || "Opération terminée.");
    }
    refreshUndoStatus().catch(showMessage);
    refreshWorktreesList().catch(showMessage);
  } catch (err) {
    showMessage(String(err));
  }
}

/** @param {Commit} [target] */
function openCreateBranchDialog(target) {
  if (!state.repo) return;
  const selectedCommit = target ?? (state.selected && state.selected !== WIP
    ? state.commits.find((c) => c.id === state.selected)
    : null);
  const defaultStart = target?.id ?? (
    state.selected && state.selected !== WIP && state.selected !== state.repo.head
      ? shortId(state.selected)
      : (state.repo.branch || shortId(state.repo.head) || "HEAD"));
  const startHint = selectedCommit?.subject
    ? '<p class="network-hint">Commit : <code>' + shortId(selectedCommit.id) + "</code> · " + esc(selectedCommit.subject) + "</p>"
    : "";
  branchOpsDialog.innerHTML =
    '<form id="create-branch-form" novalidate>' +
      '<div class="pm-header"><h2>Nouvelle branche</h2><button type="button" class="icon-button" data-bo-close aria-label="Fermer">' + icon("close") + '</button></div>' +
      '<div class="network-fields">' +
        '<label>Nom de la branche<input name="name" placeholder="feat/ma-branche" required autocomplete="off"></label>' +
        '<label>Point de départ (optionnel)<input name="startPoint" value="' + esc(defaultStart) + '"></label>' +
        startHint +
        '<label class="network-checkbox"><input name="checkout" type="checkbox" checked> Basculer sur la nouvelle branche</label>' +
      '</div>' +
      '<div class="restore-actions">' +
        '<button type="button" class="button" data-bo-close>Annuler</button>' +
        '<button type="submit" class="button compare-button">Créer</button>' +
      '</div>' +
    '</form>';
  branchOpsDialog.showModal();
  $('input[name="name"]', branchOpsDialog)?.focus();
}

/** @param {string} [id] @param {string} [branch] */
function openAddWorktreeDialog(id, branch) {
  if (!state.repo) return;
  const baseDir = state.repo.path.split("/").slice(0, -1).join("/");
  branchOpsDialog.innerHTML =
    '<form id="add-worktree-form" novalidate>' +
      '<h2>Nouveau Worktree</h2>' +
      (id && !branch ? hiddenField("startPoint", id) + '<p class="dialog-hint">Depuis le commit ' + shortId(id) + '</p>' : "") +
      '<div class="network-fields">' +
        '<label>Branche<input name="branch" value="' + esc(branch ?? "") + '"' + (branch ? " readonly" : "") + ' placeholder="hotfix/session" required autocomplete="off"></label>' +
        '<label>Chemin du dossier<input name="path" value="' + esc(baseDir + "/" + state.repo.name + "-wt") + '" required></label>' +
        (id ? (branch ? "" : hiddenField("createNew", "on")) : '<label class="network-checkbox"><input name="createNew" type="checkbox" checked> Créer une nouvelle branche</label>') +
      '</div>' +
      '<div class="restore-actions">' +
        '<button type="button" class="button" data-bo-close>Annuler</button>' +
        '<button type="submit" class="button compare-button">Créer & ouvrir</button>' +
      '</div>' +
    '</form>';
  branchOpsDialog.showModal();
  $('input[name="branch"]', branchOpsDialog)?.focus();
}

/**
 * @param {string} branchName
 * @param {{force?: boolean, error?: string | null}} [options]
 */
function openDeleteBranchDialog(branchName, { force = false, error = null } = {}) {
  if (!state.repo) return;
  branchOpsDialog.innerHTML =
    '<form id="delete-branch-form" novalidate>' +
      '<h2>Supprimer la branche « ' + esc(branchName) + ' » ?</h2>' +
      '<p class="dialog-hint">La branche locale sera supprimée (annulable via Undo).</p>' +
      (error ? '<p class="dialog-error" role="alert">' + esc(error) + '</p>' : '') +
      '<input type="hidden" name="name" value="' + esc(branchName) + '">' +
      '<div class="network-fields">' +
        '<label class="network-checkbox"><input name="force" type="checkbox"' + (force ? ' checked' : '') + '> Forcer la suppression (-D) même si non fusionnée</label>' +
      '</div>' +
      '<div class="restore-actions">' +
        '<button type="button" class="button" data-bo-close autofocus>Annuler</button>' +
        '<button type="submit" class="button danger">Supprimer</button>' +
      '</div>' +
    '</form>';
  branchOpsDialog.showModal();
}

/**
 * @param {string} oldName
 */
function openRenameBranchDialog(oldName) {
  if (!state.repo) return;
  branchOpsDialog.innerHTML =
    '<form id="rename-branch-form" novalidate>' +
      '<h2>Renommer la branche</h2>' +
      '<input type="hidden" name="oldName" value="' + esc(oldName) + '">' +
      '<div class="network-fields">' +
        '<label>Nouveau nom<input name="newName" value="' + esc(oldName) + '" required autocomplete="off"></label>' +
      '</div>' +
      '<div class="restore-actions">' +
        '<button type="button" class="button" data-bo-close>Annuler</button>' +
        '<button type="submit" class="button compare-button">Renommer</button>' +
      '</div>' +
    '</form>';
  branchOpsDialog.showModal();
  const inp = branchOpsDialog.querySelector('input[name="newName"]');
  if (!(inp instanceof HTMLInputElement)) return;
  inp.focus();
  inp.select();
}

/**
 * @param {string} wtPath
 * @param {string} errorText
 */
function openForceRemoveWorktreeDialog(wtPath, errorText) {
  branchOpsDialog.innerHTML =
    '<form id="force-remove-worktree-form" novalidate>' +
      '<h2>Forcer la suppression du worktree ?</h2>' +
      '<p class="dialog-hint">' + esc(wtPath) + '</p>' +
      '<p class="dialog-error" role="alert">' + esc(errorText) + '</p>' +
      '<input type="hidden" name="path" value="' + esc(wtPath) + '">' +
      '<div class="restore-actions">' +
        '<button type="button" class="button" data-bo-close autofocus>Annuler</button>' +
        '<button type="submit" class="button danger">Forcer la suppression (--force)</button>' +
      '</div>' +
    '</form>';
  branchOpsDialog.showModal();
}

/**
 * @param {string} wtPath
 */
async function removeWorktreePath(wtPath, force = false) {
  const isCurrent = state.repo?.path === wtPath;
  try {
    const remaining = await git("worktreeRemove", { path: wtPath, force });
    const openTab = tabs.findByPath(wtPath);
    const mainWt = Array.isArray(remaining) ? remaining.find((w) => w.isMain) : null;
    if (isCurrent) {
      if (openTab) await tabs.closeTab(openTab.id);
      if (mainWt?.path && state.repo?.path !== mainWt.path) {
        await openRepositoryPath(mainWt.path);
      }
    } else {
      if (openTab) await tabs.closeTab(openTab.id);
      await refreshWorktreesList();
    }
    repoHub.refresh(false).catch(showMessage);
    showMessage("Worktree supprimé.");
  } catch (err) {
    const msg = String(err);
    if (!force && /--force|modified|untracked|dirty/i.test(msg)) {
      openForceRemoveWorktreeDialog(wtPath, msg);
    } else {
      showMessage(msg);
    }
  }
}

/**
 * @param {string} commitId
 */
function openResetDialog(commitId, mode = "mixed") {
  if (!state.repo) return;
  branchOpsDialog.innerHTML =
    '<form id="reset-branch-form" novalidate>' +
      '<h2>Reset vers ' + shortId(commitId) + '</h2>' +
      '<p class="dialog-hint">Choisissez la portée du reset sur la branche courante.</p>' +
      '<input type="hidden" name="target" value="' + esc(commitId) + '">' +
      '<div class="network-fields">' +
        '<label>Mode<select name="mode"><option value="soft">Soft (conserve index & copie de travail)</option><option value="mixed" selected>Mixed (réinitialise l’index)</option><option value="hard">Hard (écrase index & copie de travail)</option></select></label>' +
      '</div>' +
      '<div class="restore-actions">' +
        '<button type="button" class="button" data-bo-close autofocus>Annuler</button>' +
        '<button type="submit" class="button danger">Confirmer le reset</button>' +
      '</div>' +
    '</form>';
  requiredElement("#reset-branch-form select", "select").value = mode;
  branchOpsDialog.showModal();
}

/**
 * @param {string} sourceBranch
 * @param {string} targetBranch
 */
async function openBranchDropDialog(sourceBranch, targetBranch) {
  if (!state.repo) return;
  let previewHtml;
  try {
    const preview = await git("mergeTreePreview", { ours: targetBranch, theirs: sourceBranch });
    previewHtml = preview.clean
      ? '<div class="merge-preview-box is-clean">✓ Prédiction git merge-tree : fusion propre sans conflit.</div>'
      : '<div class="merge-preview-box is-conflict">⚠ Prédiction git merge-tree : conflits attendus sur ' +
          String(preview.conflictingFiles.length) + ' fichier(s) (' + esc(preview.conflictingFiles.slice(0, 4).join(", ")) + ').</div>';
  } catch {
    previewHtml = "";
  }
  branchOpsDialog.innerHTML =
    '<div><h2>' + esc(sourceBranch) + ' → ' + esc(targetBranch) + '</h2>' +
      previewHtml +
      '<div class="restore-actions">' +
        '<button type="button" class="button" data-bo-close>Annuler</button>' +
        '<button type="button" class="button" data-drop-op="ff" data-src="' + esc(sourceBranch) + '" data-dst="' + esc(targetBranch) + '">Fast-forward (' + esc(targetBranch) + ')</button>' +
        '<button type="button" class="button" data-drop-op="rebase" data-src="' + esc(sourceBranch) + '" data-dst="' + esc(targetBranch) + '">Rebaser sur ' + esc(targetBranch) + '</button>' +
        '<button type="button" class="button compare-button" data-drop-op="merge" data-src="' + esc(sourceBranch) + '" data-dst="' + esc(targetBranch) + '">Fusionner dans courante</button>' +
      '</div></div>';
  branchOpsDialog.showModal();
}

branchOpsDialog.addEventListener("click", handleAction(async (event) => {
  const btn = closestElement(event.target, "button");
  if (!btn) return;
  if (btn.hasAttribute("data-bo-close")) {
    branchOpsDialog.close();
    return;
  }
  if (btn.dataset.dropOp) {
    const { dropOp, src, dst } = btn.dataset;
    branchOpsDialog.close();
    if (dropOp === "ff") await runBranchGitOp("fastForwardBranch", { branch: dst, target: src });
    else if (dropOp === "merge") await runBranchGitOp("mergeBranch", { source: src, mode: "default" });
    else if (dropOp === "rebase") await runBranchGitOp("rebaseBranch", { onto: dst });
  }
}));

branchOpsDialog.addEventListener("submit", handleAction(async (event) => {
  event.preventDefault();
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  const formId = form.getAttribute("id");
  const fd = new FormData(form);
  branchOpsDialog.close();
  if (formId === "tag-form") {
    await runBranchGitOp("createTag", { id: formText(fd, "id"), name: formText(fd, "name"), message: fd.get("message") });
  } else if (formId === "apply-form") {
    await runBranchGitOp("applyPatch", { patch: formText(fd, "patch") });
  } else if (formId === "upstream-form") {
    await runBranchGitOp("setUpstream", { upstream: formText(fd, "upstream") });
  } else if (formId === "delete-remote-form") {
    await runBranchGitOp("deleteRemoteBranch", Object.fromEntries(fd));
  } else if (formId === "create-branch-form") {
    await runBranchGitOp("createBranch", {
      name: formText(fd, "name").trim(),
      startPoint: formText(fd, "startPoint").trim() || null,
      checkout: fd.get("checkout") === "on",
    });
  } else if (formId === "add-worktree-form") {
    try {
      const wt = await git("worktreeAdd", {
        path: formText(fd, "path").trim(),
        branch: formText(fd, "branch").trim(),
        createNewBranch: fd.get("createNew") === "on",
        startPoint: formText(fd, "startPoint") || null,
      });
      await refreshWorktreesList();
      if (wt.path) await openRepositoryPath(wt.path);
      showMessage("Worktree créé : " + wt.name);
    } catch (err) {
      showMessage(String(err));
    }
  } else if (formId === "delete-branch-form") {
    const name = formText(fd, "name").trim();
    const force = fd.get("force") === "on";
    try {
      const res = await git("deleteBranch", { name, force });
      if (res.opened) await loadRepository(res.opened);
      showMessage(res.result?.message || "Branche supprimée.");
      refreshUndoStatus().catch(showMessage);
      refreshWorktreesList().catch(showMessage);
    } catch (err) {
      const msg = String(err);
      if (!force && /not fully merged|-D/i.test(msg)) {
        openDeleteBranchDialog(name, { force: true, error: msg });
      } else {
        showMessage(msg);
      }
    }
  } else if (formId === "rename-branch-form") {
    const oldName = formText(fd, "oldName").trim();
    const newName = formText(fd, "newName").trim();
    if (newName && newName !== oldName) {
      await runBranchGitOp("renameBranch", { oldName, newName });
    }
  } else if (formId === "force-remove-worktree-form") {
    const wtPath = formText(fd, "path").trim();
    if (wtPath) await removeWorktreePath(wtPath, true);
  } else if (formId === "reset-branch-form") {
    await runBranchGitOp("resetBranch", {
      target: formText(fd, "target"),
      mode: formText(fd, "mode") || "mixed",
    });
  }
}));

$("#undo-op-btn")?.addEventListener("click", () => { runBranchGitOp("undoOp", {}).catch(showMessage); });
$("#redo-op-btn")?.addEventListener("click", () => { runBranchGitOp("redoOp", {}).catch(showMessage); });
$("#create-branch-btn")?.addEventListener("click", () => { openCreateBranchDialog(); });
$("#terminal-toggle")?.addEventListener("click", () => { terminal.toggle().catch(showMessage); });
$("#activity-logs-btn")?.addEventListener("click", () => { activity.openLogs().catch(showMessage); });
$("#worktree-add-btn")?.addEventListener("click", () => { openAddWorktreeDialog(); });
$("#worktree-prune-btn")?.addEventListener("click", handleAction(async () => {
  try {
    await git("worktreePrune");
    await refreshWorktreesList();
    showMessage("Worktrees obsolètes nettoyés (prune).");
  } catch (err) {
    showMessage(String(err));
  }
}));
$("#worktrees-list")?.addEventListener("click", handleAction(async (event) => {
  const openBtn = closestElement(event.target, "[data-wt-open]");
  if (openBtn) {
    await openRepositoryPath(openBtn.dataset.wtOpen);
    return;
  }
  const lockBtn = closestElement(event.target, "[data-wt-lock]");
  if (lockBtn) {
    const locked = lockBtn.dataset.locked === "true";
    await git("worktreeLock", { path: lockBtn.dataset.wtLock, lock: !locked, reason: null }).catch(showMessage);
    await refreshWorktreesList();
    return;
  }
  const remBtn = closestElement(event.target, "[data-wt-remove]");
  if (remBtn?.dataset.wtRemove) {
    await removeWorktreePath(remBtn.dataset.wtRemove, false);
  }
}));

// Drag-and-drop a local branch onto another local branch -> Merge / Rebase / Fast-forward dialog
/** @type {string | null} */
let draggedBranch = null;
branchTree.addEventListener("dragstart", (event) => {
  const row = closestElement(event.target, "[data-drag-branch]");
  if (!row) return;
  draggedBranch = row.dataset.dragBranch ?? null;
  if (!event.dataTransfer || !draggedBranch) return;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", draggedBranch);
});
branchTree.addEventListener("dragover", (event) => {
  if (!draggedBranch) return;
  const row = closestElement(event.target, "[data-drag-branch]");
  if (!row?.dataset.dragBranch || row.dataset.dragBranch === draggedBranch) return;
  event.preventDefault();
  branchTree.querySelectorAll(".is-drop-branch").forEach((el) => { el.classList.remove("is-drop-branch"); });
  row.classList.add("is-drop-branch");
});
branchTree.addEventListener("drop", (event) => {
  if (!draggedBranch) return;
  const row = closestElement(event.target, "[data-drag-branch]");
  branchTree.querySelectorAll(".is-drop-branch").forEach((el) => { el.classList.remove("is-drop-branch"); });
  if (!row?.dataset.dragBranch || row.dataset.dragBranch === draggedBranch) return;
  event.preventDefault();
  const src = draggedBranch;
  draggedBranch = null;
  openBranchDropDialog(src, row.dataset.dragBranch).catch(showMessage);
});
branchTree.addEventListener("dragend", () => {
  draggedBranch = null;
  branchTree.querySelectorAll(".is-drop-branch").forEach((el) => { el.classList.remove("is-drop-branch"); });
});

$("#tool-diff-search")?.addEventListener("click", () => {
  requiredElement("#rewrite-options", "div").hidden = true;
  advancedTools.openDiffSearchDialog();
});
$("#tool-bisect")?.addEventListener("click", () => {
  requiredElement("#rewrite-options", "div").hidden = true;
  advancedTools.openBisectStartDialog(state.repo?.head || "HEAD", "");
});
$("#opt-avatars")?.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  state.showAvatars = event.target.checked;
  rowSource = "";
  lastRows = "";
  renderRows();
});
$("#opt-smart-branches")?.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  state.smartBranches = event.target.checked;
  rowSource = "";
  lastRows = "";
  renderRows();
});
$("#opt-graph-depth")?.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  state.graphDepth = Math.max(50, Math.min(1000, Number(event.target.value) || 200));
  if (state.repo) changePage(0).catch(showMessage);
});

// Trackpad jitter fallback for macOS double-click maximize on #tab-bar:
// Tauri's drag.js only triggers internal_toggle_maximize when clientX/Y match
// to the exact pixel (0px drift). Handle 1..6px drift cleanly without double-toggling.
{
  const tabBarEl = requiredElement("#tab-bar", "nav");
  /** @type {{x: number, y: number} | null} */
  let dblDown = null;
  /** @param {EventTarget | null} target */
  const isTabBarDragTarget = (target) => {
    if (!(target instanceof Element) || !tabBarEl.contains(target)) return false;
    if (target.closest('[data-tauri-drag-region="false"]')) return false;
    if (target.closest('button, a, input, select, textarea, [role="tab"], [role="button"]')) return false;
    return true;
  };
  tabBarEl.addEventListener("mousedown", (e) => {
    if (e.button === 0 && e.detail === 2 && isTabBarDragTarget(e.target)) {
      dblDown = { x: e.clientX, y: e.clientY };
    } else {
      dblDown = null;
    }
  });
  tabBarEl.addEventListener("mouseup", (e) => {
    if (!dblDown) return;
    const dx = e.clientX - dblDown.x;
    const dy = e.clientY - dblDown.y;
    dblDown = null;
    if (
      e.button === 0 &&
      e.detail === 2 &&
      (dx !== 0 || dy !== 0) &&
      Math.hypot(dx, dy) <= 6 &&
      isTabBarDragTarget(e.target)
    ) {
      window.__TAURI_INTERNALS__?.invoke("plugin:window|internal_toggle_maximize").catch(() => {});
    }
  });
}

function finishStartup() {
  const splash = requiredElement("#startup", "div");
  splash.inert = true;
  splash.classList.add("ready");
}

queryInput.disabled = true;
if (invoke) {
  invoke("app_env").then((env) => {
    const badge = requiredElement("#env-badge", "span");
    if (env === "dev") {
      badge.textContent = "DEV";
      badge.hidden = false;
    }
  }).catch(() => {});
  profiles.load().catch(showMessage);
  settingsCtrl.load().catch(showMessage);
  openRepository("startup_repository").catch(showMessage).finally(finishStartup);
} else {
  finishStartup();
  requiredElement("#welcome-open", "button").disabled = requiredElement("#open-repository", "button").disabled = true;
  requiredElement("#welcome p", "p").textContent = "Lancez l’application Vedr pour ouvrir ou cloner un dépôt Git.";
}
