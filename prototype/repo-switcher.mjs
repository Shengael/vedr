import { closestControl } from "./navigation.mjs";
// GitKraken-style searchable Repository Quick-Switcher popover anchored under #open-repository.

/** @param {import("./workspace-types.js").SwitcherControls} controls */
export function createRepoSwitcher({
  $,
  esc,
  icon,
  tabs,
  repoHub,
  getCurrentRepo,
  onOpenPath,
  onViewAll,
  onChooseFolder,
  onClone,
  onNewWorkspace,
}) {
  const trigger = $("#open-repository");
  const popover = $("#repo-switcher-popover");
  const search = popover?.querySelector("input#repo-switcher-search");
  let open = false;
  let query = "";
  let selectedIndex = 0;

  function collectRepos() {
    const snap = repoHub.getSnapshot();
    /** @type {Map<string, import("./workspace-types.js").Summary>} */
    const summaries = new Map();
    for (const s of snap?.summaries || []) {
      summaries.set(s.path, s);
    }
    /** @param {string} p */
    const canonicalPath = (p) =>
      p.replace(/\/+$/, "").replace(/^\/private(\/(?:tmp|var)\b)/, "$1");
    const seen = new Set();
    /** @type {{name:string, path:string, branch:string, group:string}[]} */
    const ordered = [];
    /** @param {string} repoPath */
    const pushPath = (repoPath) => {
      if (!repoPath) return;
      const key = canonicalPath(repoPath);
      if (seen.has(key)) return;
      seen.add(key);
      const s = summaries.get(repoPath);
      const tab = tabs.findByPath(repoPath);
      // Exclude missing/errored directories and linked worktrees from the project selector.
      if (s?.error) return;
      if (s?.isWorktree || tab?.isWorktree) return;
      if (snap && !s && !tab) return;
      const name =
        s?.name ||
        tab?.name ||
        repoPath.split(/[\\/]/).filter(Boolean).pop() ||
        repoPath;
      ordered.push({
        path: repoPath,
        name,
        branch: s?.branch || tab?.branch || "",
        group: s?.group || "",
      });
    };

    for (const p of snap?.state.recents || []) pushPath(p);
    for (const t of tabs.tabs) pushPath(t.path);
    for (const p of snap?.state.favorites || []) pushPath(p);
    for (const s of snap?.summaries || []) pushPath(s.path);

    const needle = query.trim().toLowerCase();
    if (!needle) return ordered;
    return ordered.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) ||
        item.group.toLowerCase().includes(needle) ||
        item.branch.toLowerCase().includes(needle) ||
        item.path.toLowerCase().includes(needle)
    );
  }

  function render() {
    if (!popover) return;
    if (!open) {
      popover.hidden = true;
      trigger?.setAttribute("aria-expanded", "false");
      return;
    }
    const currentPath = getCurrentRepo()?.path || null;
    const repos = collectRepos();
    const visible = repos.slice(0, 12);
    if (selectedIndex >= visible.length) selectedIndex = Math.max(0, visible.length - 1);

    const listEl = popover.querySelector("#repo-switcher-list");
    const labelEl = popover.querySelector("#repo-switcher-label");
    if (labelEl) {
      labelEl.textContent = query.trim()
        ? "Résultats (" + String(repos.length) + ")"
        : "Récemment ouverts";
    }
    const currentKey = currentPath ? currentPath.replace(/\/+$/, "").replace(/^\/private(\/(?:tmp|var)\b)/, "$1") : null;
    if (listEl) {
      if (!visible.length) {
        listEl.innerHTML =
          '<p class="repo-switcher-empty">' +
          (query.trim()
            ? "Aucun dépôt ne correspond à « " + esc(query.trim()) + " »."
            : "Aucun dépôt récent. Ouvrez un dossier ou créez un Workspace.") +
          "</p>";
      } else {
        listEl.innerHTML = visible
          .map((item, idx) => {
            const itemKey = item.path.replace(/\/+$/, "").replace(/^\/private(\/(?:tmp|var)\b)/, "$1");
            const isCurrent = currentKey !== null && itemKey === currentKey;
            const isActive = idx === selectedIndex;
            return (
              '<button type="button" class="repo-switcher-item' +
              (isActive ? " is-highlighted" : "") +
              (isCurrent ? " is-current" : "") +
              '" data-switch-path="' +
              esc(item.path) +
              '" title="' +
              esc(item.path) +
              '">' +
              '<span class="repo-switcher-item-main">' +
              icon("folder", true) +
              '<span class="repo-switcher-item-name">' +
              esc(item.name) +
              "</span>" +
              (isCurrent ? '<span class="repo-switcher-active-pill" aria-label="Dépôt actif">✓</span>' : "") +
              "</span>" +
              '<span class="repo-switcher-item-meta">' +
              (item.branch ? esc(item.branch) : esc(item.group)) +
              "</span>" +
              "</button>"
            );
          })
          .join("");
      }
    }

    popover.hidden = false;
    trigger?.setAttribute("aria-expanded", "true");
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      popover.style.top = String(Math.round(rect.bottom + 6)) + "px";
      popover.style.left = String(Math.max(8, Math.round(rect.left))) + "px";
    }
  }

  function show() {
    open = true;
    query = "";
    selectedIndex = 0;
    const input = search instanceof HTMLInputElement ? search : null;
    if (input) input.value = "";
    render();
    input?.focus();
    // Refresh snapshot asynchronously so workspaces & newly opened recents are always up to date
    void repoHub.refresh(false).then(() => {
      if (open) render();
    });
  }

  function hide(restoreFocus = false) {
    if (!open) return;
    open = false;
    render();
    if (restoreFocus) trigger?.focus();
  }

  trigger?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (open) hide(false);
    else show();
  });

  popover?.addEventListener("click", (event) => {
    event.stopPropagation();
    const repoBtn = closestControl(event, "[data-switch-path]");
    if (repoBtn?.dataset.switchPath) {
      const targetPath = repoBtn.dataset.switchPath;
      hide(false);
      void onOpenPath(targetPath);
      return;
    }
    const actionBtn = closestControl(event, "[data-switcher-action]");
    if (!actionBtn) return;
    const action = actionBtn.dataset.switcherAction;
    hide(false);
    if (action === "view-all") void onViewAll();
    else if (action === "open-folder") void onChooseFolder();
    else if (action === "clone") void onClone();
    else if (action === "new-workspace") void onNewWorkspace();
  });

  if (search instanceof HTMLInputElement) search.addEventListener("input", () => {
    query = search.value;
    selectedIndex = 0;
    render();
  });

  if (search instanceof HTMLInputElement) search.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      hide(true);
      return;
    }
    if (!popover) return;
    const items = [...popover.querySelectorAll("[data-switch-path]")];
    if (!items.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      selectedIndex = (selectedIndex + 1) % items.length;
      render();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      selectedIndex = (selectedIndex - 1 + items.length) % items.length;
      render();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = items[selectedIndex];
      if (chosen instanceof HTMLElement && chosen.dataset.switchPath) {
        const targetPath = chosen.dataset.switchPath;
        hide(false);
        void onOpenPath(targetPath);
      }
    }
  });

  document.addEventListener("click", (event) => {
    if (open && event.target instanceof Node && !popover?.contains(event.target) && !trigger?.contains(event.target)) {
      hide(false);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (open && event.key === "Escape") {
      hide(true);
    }
  });

  return {
    show,
    hide,
    isOpen: () => open,
  };
}
