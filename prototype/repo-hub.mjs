import { closestControl } from "./navigation.mjs";
// Repository Management Hub (Open, Workspaces, Favorites, Recent, All) with batch Fetch/Pull/Close.

/** @param {import("./workspace-types.js").HubControls} controls */
export function createRepoHub({
  $,
  esc,
  icon,
  invoke,
  tabs,
  onOpenPath,
  onChooseFolder,
  onClone,
  onStatus,
  getActiveProfileId,
}) {
  const wsName = $("#ws-name");
  const wsRoot = $("#ws-root");
  const wsError = $("#ws-error");
  if (!(wsName instanceof HTMLInputElement) || !(wsRoot instanceof HTMLInputElement) || !wsError) {
    throw new Error("Formulaire de workspace incomplet.");
  }
  const fields = { name: wsName, root: wsRoot, error: wsError };
  const container = $("#repo-hub");
  const sectionsEl = $("#hub-sections");
  const searchInput = /** @type {HTMLInputElement | null} */ ($("#hub-search"));
  const wipToggle = /** @type {HTMLInputElement | null} */ ($("#hub-wip-toggle"));
  const wsDialog = /** @type {HTMLDialogElement | null} */ ($("#workspace-dialog"));
  /** @typedef {import("./workspace-types.js").HubResponses} Responses */
  /** @typedef {import("./workspace-types.js").Summary} Summary */
  /** @type {import("./workspace-types.js").HubSnapshot | null} */
  let snapshot = null;
  let query = "";
  let busy = false;
  let visible = false;

  /**
   * @template {keyof Responses} K
   * @param {K} action
   * @param {object} [params]
   * @returns {Promise<Responses[K]>}
   */
  async function workspaceCall(action, params = {}) {
    if (!invoke) throw new Error("Service de dépôts indisponible.");
    return /** @type {Promise<Responses[K]>} */ (invoke("workspace_request", { request: { action, ...params } }));
  }

  /** @param {unknown} error */
  function report(error) {
    onStatus(String(error));
  }

  let pendingRefreshes = 0;
  let refreshSeq = 0;

  function renderLoading() {
    if (!sectionsEl) return;
    const welcomeEl = $("#welcome");
    if (welcomeEl) welcomeEl.hidden = true;
    const skeletonRows = Array.from({ length: 5 }, () =>
      '<div class="hub-skeleton-row">' +
      '<span class="hub-sk-bar is-name"></span>' +
      '<span class="hub-sk-bar is-branch"></span>' +
      '<span class="hub-sk-bar is-meta"></span>' +
      "</div>"
    ).join("");
    sectionsEl.innerHTML =
      '<div class="hub-loading" role="status" aria-live="polite">' +
      '<div class="hub-loading-head">' +
      '<span class="hub-loading-spinner" aria-hidden="true"></span>' +
      "<span>Chargement des dépôts et workspaces…</span>" +
      "</div>" +
      '<div class="hub-skeleton-list" aria-hidden="true">' +
      skeletonRows +
      "</div>" +
      "</div>";
  }

  async function refresh(force = false) {
    if (!invoke) return;
    const seq = ++refreshSeq;
    const openPaths = tabs.tabs.map((t) => t.path);
    const coldStart = !snapshot && !force;
    if (!snapshot) renderLoading();
    pendingRefreshes++;
    sectionsEl?.setAttribute("aria-busy", "true");
    try {
      const data = await workspaceCall("hubSnapshot", {
        openPaths,
        includeWip: wipToggle ? wipToggle.checked : true,
        cachedOnly: coldStart,
      });
      if (seq !== refreshSeq) return;
      snapshot = data;
      if (wipToggle) wipToggle.checked = data.state.showWipSummary;
      render();
      if ((coldStart || force) && data.summaries.length) {
        const refreshed = await workspaceCall("refreshIndicators", {
          paths: data.summaries.map((s) => s.path),
          includeWip: wipToggle ? wipToggle.checked : true,
          force,
        });
        if (seq !== refreshSeq || snapshot !== data) return;
        data.summaries = refreshed;
        render();
      }
    } catch (error) {
      if (seq === refreshSeq) {
        if (!snapshot) render();
        onStatus("Impossible de charger Repository Management : " + String(error));
      }
    } finally {
      if (--pendingRefreshes === 0) sectionsEl?.removeAttribute("aria-busy");
    }
  }

  function show() {
    visible = true;
    document.body.dataset.activeView = "hub";
    if (container) container.hidden = false;
    $("#repository-view")?.setAttribute("hidden", "");
    $("#launchpad-view")?.setAttribute("hidden", "");
    $("#settings-view")?.setAttribute("hidden", "");
    if (!snapshot) renderLoading();
    void refresh(false);
    searchInput?.focus();
    window.dispatchEvent(new CustomEvent("vedr:view-changed", { detail: { view: "hub" } }));
  }

  function hide() {
    visible = false;
    if (container) container.hidden = true;
  }

  function summaryMap() {
    /** @type {Map<string, Summary>} */
    const map = new Map();
    for (const item of snapshot?.summaries || []) {
      map.set(item.path, item);
    }
    return map;
  }

  /** @param {Summary} summary */
  function matchesQuery(summary) {
    if (!query) return true;
    const needle = query.toLowerCase();
    return (
      summary.name.toLowerCase().includes(needle) ||
      (summary.group || "").toLowerCase().includes(needle) ||
      (summary.branch || "").toLowerCase().includes(needle) ||
      summary.path.toLowerCase().includes(needle)
    );
  }

  /** @param {Summary} summary */
  function renderRow(summary) {
    const open = tabs.findByPath(summary.path) != null;
    const wipTotal = summary.wipStaged + summary.wipUnstaged + summary.wipUntracked;
    const wipHtml =
      wipToggle?.checked && wipTotal > 0
        ? '<span class="hub-wip-badges" title="Modifications locales">' +
          (summary.wipStaged + summary.wipUnstaged > 0
            ? '<span class="hub-wip-mod">✎ ' + String(summary.wipStaged + summary.wipUnstaged) + "</span>"
            : "") +
          (summary.wipUntracked > 0
            ? '<span class="hub-wip-add">+ ' + String(summary.wipUntracked) + "</span>"
            : "") +
          "</span>"
        : "";
    const trackingHtml =
      (summary.ahead > 0
        ? '<span class="hub-track ahead" title="' + String(summary.ahead) + ' en avance">↑' + String(summary.ahead) + "</span>"
        : "") +
      (summary.behind > 0
        ? '<span class="hub-track behind" title="' + String(summary.behind) + ' en retard">↓' + String(summary.behind) + "</span>"
        : "");
    return (
      '<div class="hub-repo-row' +
      (open ? " is-open" : "") +
      '" data-repo-path="' +
      esc(summary.path) +
      '">' +
      '<button type="button" class="icon-button hub-fav" data-hub-fav="' +
      esc(summary.path) +
      '" aria-pressed="' +
      String(summary.favorite) +
      '" title="' +
      (summary.favorite ? "Retirer des favoris" : "Ajouter aux favoris") +
      '">' +
      (summary.favorite ? "★" : "☆") +
      "</button>" +
      '<button type="button" class="hub-repo-open" data-hub-open="' +
      esc(summary.path) +
      '">' +
      icon(summary.isWorktree ? "worktree" : "folder", true) +
      '<span class="hub-repo-ident">' +
      '<strong class="hub-repo-name">' +
      esc(summary.name) +
      (summary.isWorktree ? ' <span class="repo-tab-wt-badge">WT</span>' : "") +
      "</strong>" +
      '<span class="hub-repo-group" title="' +
      esc(summary.path) +
      '">' +
      esc(summary.group || summary.path) +
      "</span>" +
      "</span>" +
      '<span class="hub-repo-branch">' +
      (summary.branch
        ? icon("branch", true) + "<span>" + esc(summary.branch) + "</span>"
        : '<span class="muted">' + esc(summary.headShort || (summary.isBare ? "Nu" : "Vide")) + "</span>") +
      "</span>" +
      '<span class="hub-repo-metrics">' +
      trackingHtml +
      wipHtml +
      "</span>" +
      "</button>" +
      "</div>"
    );
  }

  /** @param {{id:string,title:string,paths:string[],actions?:{kind:string,label:string}[],open?:boolean,workspaceId?:string|null}} section */
  function renderSection({ id, title, paths, actions = [], open = true, workspaceId = null }) {
    const byPath = summaryMap();
    const items = paths
      .map((p) => byPath.get(p))
      .filter((s) => s !== undefined).filter((s) => !s.error && matchesQuery(s));
    if (query && !items.length) return "";
    const actionsHtml = actions
      .map(
        (act) =>
          '<button type="button" class="button hub-batch-btn' +
          (act.kind === "deleteWs" ? " danger" : "") +
          '" data-hub-batch="' +
          esc(act.kind) +
          '" data-hub-section="' +
          esc(id) +
          '"' +
          (workspaceId ? ' data-ws-id="' + esc(workspaceId) + '"' : "") +
          (busy ? " disabled" : "") +
          ">" +
          esc(act.label) +
          "</button>"
      )
      .join("");
    return (
      '<details class="hub-section" data-section-id="' +
      esc(id) +
      '"' +
      (open ? " open" : "") +
      ">" +
      '<summary class="hub-section-head">' +
      icon("chev", true) +
      '<span class="hub-section-title">' +
      esc(title) +
      "</span>" +
      '<span class="hub-section-count">' +
      String(items.length) +
      "</span>" +
      '<span class="hub-section-actions">' +
      actionsHtml +
      "</span>" +
      "</summary>" +
      '<div class="hub-section-body">' +
      (items.length
        ? items.map(renderRow).join("")
        : '<p class="hub-empty">Aucun dépôt dans cette section.</p>') +
      "</div>" +
      "</details>"
    );
  }

  /** @param {string} sectionId */
  function pathsForSection(sectionId) {
    if (!snapshot) return [];
    if (sectionId === "open") return tabs.tabs.map((t) => t.path);
    if (sectionId === "favorites") return snapshot.state.favorites;
    if (sectionId === "recent") return snapshot.state.recents;
    if (sectionId === "all") return snapshot.summaries.map((s) => s.path);
    if (sectionId.startsWith("ws:")) {
      const wsId = sectionId.slice(3);
      return snapshot.workspaceRepos[wsId] || [];
    }
    return [];
  }

  function render() {
    if (!sectionsEl) return;
    const activeProfileId = getActiveProfileId() || null;
    const openPaths = tabs.tabs.map((t) => t.path);
    const state = snapshot?.state || { workspaces: [], favorites: [], recents: [] };
    const allPaths = (snapshot?.summaries || []).map((s) => s.path);

    const blocks = [];
    if (openPaths.length) {
      blocks.push(
        renderSection({
          id: "open",
          title: "Dépôts ouverts",
          paths: openPaths,
          actions: [
            { kind: "fetch", label: "Tout fetch" },
            { kind: "pull", label: "Tout pull (FF)" },
            { kind: "closeAll", label: "Fermer les onglets" },
          ],
          open: true,
        })
      );
    }

    const workspaces = state.workspaces.filter(
      (ws) => !activeProfileId || !ws.profileId || ws.profileId === activeProfileId
    );
    for (const ws of workspaces) {
      const wsPaths = snapshot?.workspaceRepos[ws.id] || [];
      blocks.push(
        renderSection({
          id: "ws:" + ws.id,
          title: "Workspace · " + ws.name,
          paths: wsPaths,
          workspaceId: ws.id,
          actions: [
            { kind: "fetch", label: "Tout fetch" },
            { kind: "pull", label: "Tout pull (FF)" },
            { kind: "deleteWs", label: "Supprimer" },
          ],
          open: true,
        })
      );
    }

    if (state.favorites.length) {
      blocks.push(
        renderSection({
          id: "favorites",
          title: "Favoris",
          paths: state.favorites,
          actions: [{ kind: "fetch", label: "Tout fetch" }],
          open: true,
        })
      );
    }

    if (state.recents.length) {
      blocks.push(
        renderSection({
          id: "recent",
          title: "Récents",
          paths: state.recents,
          open: true,
        })
      );
    }

    if (allPaths.length) {
      blocks.push(
        renderSection({
          id: "all",
          title: "Tous les dépôts",
          paths: allPaths,
          open: !workspaces.length && !state.recents.length,
        })
      );
    }

    sectionsEl.innerHTML = blocks.filter(Boolean).join("");
    const welcomeEl = $("#welcome");
    if (welcomeEl) {
      const hasReposOrWs = allPaths.length > 0 || workspaces.length > 0;
      welcomeEl.hidden = hasReposOrWs;
      welcomeEl.classList.toggle("is-compact", hasReposOrWs);
    }
    window.dispatchEvent(new CustomEvent("vedr:hub-summary", {
      detail: { repos: allPaths.length, workspaces: workspaces.length },
    }));
  }

  /** @type {string | null} */
  let armedDeleteWsId = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let armedDeleteWsTimer = null;

  /** @param {string} kind @param {string} sectionId @param {string | undefined} wsId @param {HTMLElement | null} [trigger] */
  async function runBatch(kind, sectionId, wsId, trigger = null) {
    if (kind === "closeAll") {
      await tabs.closeAllTabs();
      await refresh(false);
      return;
    }
    if (kind === "deleteWs" && wsId) {
      if (armedDeleteWsId !== wsId) {
        armedDeleteWsId = wsId;
        if (armedDeleteWsTimer) clearTimeout(armedDeleteWsTimer);
        if (trigger) trigger.textContent = "Confirmer ?";
        onStatus("Cliquez à nouveau sur « Confirmer ? » pour retirer ce Workspace (les fichiers locaux restent intacts).");
        armedDeleteWsTimer = setTimeout(() => {
          armedDeleteWsId = null;
          if (trigger && trigger.isConnected) trigger.textContent = "Supprimer";
        }, 4500);
        return;
      }
      armedDeleteWsId = null;
      if (armedDeleteWsTimer) clearTimeout(armedDeleteWsTimer);
      await workspaceCall("deleteWorkspace", { id: wsId });
      await refresh(false);
      onStatus("Workspace retiré de Vedr (fichiers locaux conservés).");
      return;
    }
    const paths = pathsForSection(sectionId);
    if (!paths.length) return;
    busy = true;
    render();
    onStatus(
      (kind === "fetch" ? "Fetch groupé" : "Pull FF groupé") +
        " sur " +
        String(paths.length) +
        " dépôt(s)…"
    );
    try {
      const action = kind === "fetch" ? "batchFetch" : "batchPullFf";
      const outcomes = await workspaceCall(action, { paths });
      const okCount = outcomes.filter((o) => o.ok).length;
      const failCount = outcomes.length - okCount;
      onStatus(
        (kind === "fetch" ? "Fetch groupé" : "Pull FF groupé") +
          " terminé : " +
          String(okCount) +
          " réussi(s)" +
          (failCount ? ", " + String(failCount) + " échec(s)" : "") +
          "."
      );
      await refresh(true);
    } catch (error) {
      onStatus("Opération groupée interrompue : " + String(error));
    } finally {
      busy = false;
      render();
    }
  }

  searchInput?.addEventListener("input", () => {
    query = searchInput.value.trim();
    render();
  });

  wipToggle?.addEventListener("change", () => {
    void (async () => {
      await workspaceCall("setShowWipSummary", { enabled: wipToggle.checked });
      await refresh(false);
    })().catch(report);
  });

  $("#hub-refresh")?.addEventListener("click", () => { void refresh(true); });
  $("#hub-open-folder")?.addEventListener("click", () => { void onChooseFolder(); });
  $("#hub-clone")?.addEventListener("click", () => { void onClone(); });

  function openNewWorkspaceDialog() {
    if (!wsDialog) return;
    fields.name.value = "";
    fields.root.value = "";
    fields.error.hidden = true;
    wsDialog.showModal();
    fields.name.focus();
  }

  $("#hub-new-workspace")?.addEventListener("click", openNewWorkspaceDialog);

  $("#ws-choose-root")?.addEventListener("click", () => {
    void (async () => {
      if (!invoke) return;
      const folder = await invoke("choose_workspace_folder");
      if (typeof folder === "string" && folder) fields.root.value = folder;
    })().catch(report);
  });

  $("#ws-cancel")?.addEventListener("click", () => { wsDialog?.close(); });
  wsDialog?.querySelector("[data-ws-close]")?.addEventListener("click", () => { wsDialog.close(); });

  wsDialog?.querySelector("form")?.addEventListener("submit", (event) => {
    void (async () => {
      event.preventDefault();
      const name = fields.name.value.trim();
      const rootPath = fields.root.value.trim() || null;
      try {
        await workspaceCall("createWorkspace", {
          name,
          rootPath,
          repoPaths: [],
          profileId: getActiveProfileId() || null,
        });
        wsDialog.close();
        await refresh(false);
        onStatus("Workspace « " + name + " » créé.");
      } catch (error) {
        fields.error.textContent = String(error);
        fields.error.hidden = false;
      }
    })().catch(report);
  });

  sectionsEl?.addEventListener("click", (event) => {
    void (async () => {
      const batchBtn = closestControl(event, "[data-hub-batch]");
      if (batchBtn?.dataset.hubBatch && batchBtn.dataset.hubSection) {
        event.preventDefault();
        event.stopPropagation();
        await runBatch(batchBtn.dataset.hubBatch, batchBtn.dataset.hubSection, batchBtn.dataset.wsId, batchBtn);
        return;
      }
      const favBtn = closestControl(event, "[data-hub-fav]");
      if (favBtn) {
        event.stopPropagation();
        await workspaceCall("toggleFavorite", { path: favBtn.dataset.hubFav });
        await refresh(false);
        return;
      }
      const openBtn = closestControl(event, "[data-hub-open]");
      if (openBtn?.dataset.hubOpen) {
        await onOpenPath(openBtn.dataset.hubOpen);
      }
    })().catch(report);
  });

  // Pause background refreshes when window loses focus (GitHub Desktop pattern).
  window.addEventListener("blur", () => {
    workspaceCall("setBackgroundPaused", { paused: true }).catch(() => {});
  });
  window.addEventListener("focus", () => {
    workspaceCall("setBackgroundPaused", { paused: false }).catch(() => {});
  });

  return {
    show,
    hide,
    reset() {
      refreshSeq++;
      snapshot = null;
      query = "";
      if (searchInput) searchInput.value = "";
      renderLoading();
    },
    refresh,
    openNewWorkspaceDialog,
    isVisible: () => visible,
    getSnapshot: () => snapshot,
    saveTabs: (/** @type {import("./workspace-types.js").TabSnapshot} */ payload) => workspaceCall("saveTabs", payload),
    getState: () => workspaceCall("getState").catch(() => null),
  };
}
