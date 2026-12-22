import { closestControl } from "./navigation.mjs";
// Persistent multi-repository & worktree tab bar with drag-and-drop reordering and keyboard shortcuts.

/** @param {import("./workspace-types.js").TabControls} controls */
export function createTabManager({
  $,
  esc,
  icon,
  invoke,
  onSelectTab,
  onCloseTab,
  onOpenHub,
  onOpenLaunchpad,
  onPersist,
  onError,
}) {
  const bar = $("#tab-bar");
  const list = $("#tab-list");
  /** @type {import("./workspace-types.js").Tab[]} */
  const tabs = [];
  /** @type {string | null} */
  let activeId = null; // tab.id | "hub" | "launchpad"
  /** @type {string | null} */
  let draggingId = null;

  /** @param {string} path */
  function findByPath(path) {
    return tabs.find((tab) => tab.path === path) || null;
  }

  /** @param {string | null | undefined} id */
  function findById(id) {
    return tabs.find((tab) => tab.id === id) || null;
  }

  function activeTab() {
    return findById(activeId);
  }

  /** @param {import("./app-types.js").Opened} opened */
  function addOrFocus(opened) {
    const existing = findByPath(opened.repo.path);
    if (existing) {
      existing.session = opened.session;
      existing.repo = opened.repo;
      existing.name = opened.repo.name;
      existing.branch = opened.repo.branch;
      existing.isWorktree = opened.repo.isWorktree;
      existing.mainWorktree = opened.repo.mainWorktree || null;
      activeId = existing.id;
      render();
      persist();
      return existing;
    }
    const tab = {
      id: "tab:" + opened.repo.path,
      path: opened.repo.path,
      name: opened.repo.name,
      branch: opened.repo.branch,
      session: opened.session,
      repo: opened.repo,
      isWorktree: opened.repo.isWorktree,
      mainWorktree: opened.repo.mainWorktree || null,
      hasWip: false,
      wipCount: 0,
      pinned: false,
    };
    tabs.push(tab);
    activeId = tab.id;
    render();
    persist();
    return tab;
  }

  /** @param {number | null} oldSession @param {import("./app-types.js").Opened} opened */
  function updateSession(oldSession, opened) {
    const tab = tabs.find((item) => item.session === oldSession) || findByPath(opened.repo.path);
    if (!tab) return addOrFocus(opened);
    tab.session = opened.session;
    tab.repo = opened.repo;
    tab.name = opened.repo.name;
    tab.branch = opened.repo.branch;
    tab.isWorktree = opened.repo.isWorktree;
    tab.mainWorktree = opened.repo.mainWorktree || null;
    render();
    return tab;
  }

  /** @param {string} path @param {boolean} hasWip */
  function setWip(path, hasWip, count = 0) {
    const tab = findByPath(path);
    if (!tab) return;
    if (tab.hasWip === hasWip && tab.wipCount === count) return;
    tab.hasWip = hasWip;
    tab.wipCount = count;
    render();
  }

  /** @param {string} viewId */
  function setActiveView(viewId) {
    activeId = viewId;
    render();
    persist();
  }

  /** @param {string} id */
  async function closeTab(id) {
    const index = tabs.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [removed] = tabs.splice(index, 1);
    if (invoke && removed.session) {
      invoke("close_repository", { session: removed.session }).catch(() => {});
    }
    if (activeId === id) {
      const next = tabs.at(Math.min(index, tabs.length - 1)) ?? null;
      activeId = next ? next.id : "hub";
      render();
      persist();
      await onCloseTab(removed, next);
    } else {
      render();
      persist();
      await onCloseTab(removed, null);
    }
  }

  async function closeAllTabs() {
    const copy = [...tabs];
    tabs.length = 0;
    for (const tab of copy) {
      if (invoke && tab.session) {
        invoke("close_repository", { session: tab.session }).catch(() => {});
      }
    }
    activeId = "hub";
    render();
    persist();
    await onOpenHub();
  }

  let restoring = false;
  let pending = Promise.resolve();
  function persist() {
    if (restoring) return;
    const payload = {
      tabs: tabs.map((tab) => ({
        path: tab.path,
        isWorktree: tab.isWorktree,
        mainWorktree: tab.mainWorktree,
        pinned: tab.pinned,
      })),
      activeTab: activeTab()?.path || null,
    };
    pending = pending.catch(() => {}).then(async () => { await onPersist(payload); });
    void pending.catch(onError);
  }

  async function releaseTabs() {
    const old = tabs.splice(0);
    activeId = "hub";
    render();
    if (invoke) await Promise.all(old.map((tab) => invoke("close_repository", { session: tab.session })));
  }

  /** @param {import("./app-types.js").Opened[]} opened @param {import("./workspace-types.js").WorkspaceState | null} saved */
  function restoreTabs(opened, saved) {
    restoring = true;
    try {
      for (const repo of opened) {
        const tab = addOrFocus(repo);
        tab.pinned = saved?.openTabs.find((item) => item.path === tab.path)?.pinned ?? false;
      }
      const activePath = saved?.activeTab;
      activeId = (activePath && findByPath(activePath)?.id) || "hub";
      render();
    } finally {
      restoring = false;
    }
  }

  function render() {
    if (!bar || !list) return;
    const launchpadBtn = $("#tab-launchpad");
    if (launchpadBtn) {
      launchpadBtn.setAttribute("aria-pressed", String(activeId === "launchpad"));
      launchpadBtn.classList.toggle("is-active", activeId === "launchpad");
    }
    const newTabBtn = $("#tab-new");
    if (newTabBtn) {
      newTabBtn.setAttribute("aria-pressed", String(activeId === "hub"));
      newTabBtn.classList.toggle("is-active", activeId === "hub");
    }
    list.innerHTML = tabs
      .map((tab, index) => {
        const active = tab.id === activeId;
        const wtClass = tab.isWorktree ? " is-worktree" : "";
        const tooltip = [
          tab.name,
          tab.branch ? "(" + tab.branch + ")" : "",
          tab.isWorktree ? "Worktree lié" : "",
          tab.path,
        ]
          .filter(Boolean)
          .join(" · ");
        const wipDot = tab.hasWip
          ? '<span class="tab-wip-dot" title="' +
            esc(tab.wipCount ? String(tab.wipCount) + " fichier(s) modifié(s)" : "Modifications locales") +
            '" aria-label="Modifications locales"></span>'
          : "";
        return (
          '<div class="repo-tab' +
          (active ? " is-active" : "") +
          wtClass +
          '" role="presentation" draggable="true" data-tab-id="' +
          esc(tab.id) +
          '" data-tab-index="' +
          String(index) +
          '" title="' +
          esc(tooltip) +
          '">' +
          '<button type="button" role="tab" aria-selected="' +
          String(active) +
          '" class="repo-tab-select" data-tab-select="' +
          esc(tab.id) +
          '">' +
          icon(tab.isWorktree ? "worktree" : "folder", true) +
          '<span class="repo-tab-name">' +
          esc(tab.name) +
          "</span>" +
          (tab.isWorktree ? '<span class="repo-tab-wt-badge">WT</span>' : "") +
          wipDot +
          "</button>" +
          '<button type="button" class="repo-tab-close" data-tab-close="' +
          esc(tab.id) +
          '" aria-label="Fermer ' +
          esc(tab.name) +
          '">' +
          icon("close", true) +
          "</button></div>"
        );
      })
      .join("");
  }

  if (list) {
    list.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const tabButtons = [...list.querySelectorAll('.repo-tab-select[role="tab"]')].filter(
        (el) => el instanceof HTMLElement
      );
      const currentIdx = tabButtons.indexOf(/** @type {HTMLElement} */ (document.activeElement));
      if (currentIdx < 0 || tabButtons.length < 2) return;
      event.preventDefault();
      const nextIdx = (currentIdx + (event.key === "ArrowRight" ? 1 : -1) + tabButtons.length) % tabButtons.length;
      tabButtons[nextIdx].focus();
      tabButtons[nextIdx].click();
    });
    list.addEventListener("click", (event) => {
      const closeBtn = closestControl(event, "[data-tab-close]");
      if (closeBtn?.dataset.tabClose) {
        event.stopPropagation();
        void closeTab(closeBtn.dataset.tabClose);
        return;
      }
      const selectBtn = closestControl(event, "[data-tab-select]");
      if (selectBtn) {
        const tab = findById(selectBtn.dataset.tabSelect);
        if (tab) {
          activeId = tab.id;
          render();
          persist();
          onSelectTab(tab);
        }
      }
    });

    list.addEventListener("auxclick", (event) => {
      if (event.button !== 1) return;
      const tabEl = closestControl(event, "[data-tab-id]");
      if (tabEl?.dataset.tabId) {
        event.preventDefault();
        void closeTab(tabEl.dataset.tabId);
      }
    });

    list.addEventListener("dragstart", (event) => {
      const tabEl = closestControl(event, "[data-tab-id]");
      if (!tabEl?.dataset.tabId || !event.dataTransfer) return;
      draggingId = tabEl.dataset.tabId;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", draggingId);
      tabEl.classList.add("is-dragging");
    });

    list.addEventListener("dragover", (event) => {
      if (!draggingId) return;
      const target = closestControl(event, "[data-tab-id]");
      if (!target || target.dataset.tabId === draggingId) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      list.querySelectorAll(".is-drop-target").forEach((el) => { el.classList.remove("is-drop-target"); });
      target.classList.add("is-drop-target");
    });

    list.addEventListener("drop", (event) => {
      if (!draggingId) return;
      event.preventDefault();
      const target = closestControl(event, "[data-tab-id]");
      list.querySelectorAll(".is-drop-target").forEach((el) => { el.classList.remove("is-drop-target"); });
      if (!target) return;
      const fromIndex = tabs.findIndex((item) => item.id === draggingId);
      const toIndex = tabs.findIndex((item) => item.id === target.dataset.tabId);
      if (fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex) {
        const [moved] = tabs.splice(fromIndex, 1);
        tabs.splice(toIndex, 0, moved);
        render();
        persist();
      }
      draggingId = null;
    });

    list.addEventListener("dragend", () => {
      draggingId = null;
      list.querySelectorAll(".is-dragging, .is-drop-target").forEach((el) => {
        el.classList.remove("is-dragging", "is-drop-target");
      });
    });
  }

  $("#tab-new")?.addEventListener("click", () => {
    activeId = "hub";
    render();
    void onOpenHub();
  });

  $("#tab-launchpad")?.addEventListener("click", () => {
    activeId = "launchpad";
    render();
    void onOpenLaunchpad();
  });

  /** @param {KeyboardEvent} event */
  function handleShortcut(event) {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
    const key = event.key.toLowerCase();
    if (key === "t") {
      event.preventDefault();
      activeId = "hub";
      render();
      void onOpenHub();
      return true;
    }
    const current = activeTab();
    if (key === "w" && current) {
      event.preventDefault();
      void closeTab(current.id);
      return true;
    }
    if (key >= "1" && key <= "9") {
      const idx = Number(key) - 1;
      if (tabs[idx]) {
        event.preventDefault();
        activeId = tabs[idx].id;
        render();
        persist();
        onSelectTab(tabs[idx]);
        return true;
      }
    }
    return false;
  }

  return {
    tabs,
    activeTab,
    activeView: () => activeId,
    findByPath,
    findById,
    addOrFocus,
    updateSession,
    setWip,
    setActiveView,
    closeTab,
    closeAllTabs, releaseTabs, restoreTabs, flush: () => pending,
    render,
    handleShortcut,
  };
}
