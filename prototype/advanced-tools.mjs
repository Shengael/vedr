// Advanced Git tools: Diff content search (-S / -G), guided git bisect assistant,
// Submodules & Git LFS sidebar sections, and high-contrast deterministic Author Avatars.

const AVATAR_COLORS = ["#0284c7", "#7c3aed", "#059669", "#d97706", "#e11d48", "#0d9488", "#4f46e5"];

export function authorAvatarHtml(author = "") {
  const clean = (author || "?").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  const initials =
    parts.length >= 2
      ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
      : clean.slice(0, 2).toUpperCase() || "?";
  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) | 0;
  const bg = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
  return (
    '<span class="author-avatar" style="background:' +
    bg +
    '" aria-hidden="true">' +
    initials.replace(/</g, "&lt;") +
    "</span>"
  );
}

/** @typedef {import("./git-tools-types.js").GitToolsResults} GitToolsResults */
/** @typedef {import("./git-tools-types.js").BisectStatus} BisectStatus */
/**
 * @param {{
 *   $: import("./git-tools-types.js").Selector,
 *   esc: import("./git-tools-types.js").Escape,
 *   icon: import("./git-tools-types.js").Icon,
 *   git: <K extends keyof GitToolsResults>(action: K, params?: Record<string, unknown>) => Promise<GitToolsResults[K]>,
 *   getRepo: () => import("./app-types.js").Repo | null,
 *   onSelectCommit?: (id: string) => void | Promise<void>,
 *   onReload: (opened: import("./app-types.js").Opened, message: string) => void | Promise<void>,
 *   onStatus?: import("./git-tools-types.js").Status
 * }} options
 */
export function createAdvancedToolsController({
  $,
  esc,
  icon,
  git,
  getRepo,
  onSelectCommit,
  onReload,
  onStatus,
}) {
  const bisectBanner = /** @type {HTMLElement | null} */ ($("#bisect-banner"));
  const diffSearchDialog = /** @type {HTMLDialogElement | null} */ ($("#diff-search-dialog"));
  const submodulesList = /** @type {HTMLElement | null} */ ($("#submodules-list"));
  const submodulesCount = /** @type {HTMLElement | null} */ ($("#submodules-count"));
  const lfsInfo = /** @type {HTMLElement | null} */ ($("#lfs-info"));
  /** @type {BisectStatus | null} */
  let bisectState = null;

  async function refreshRepoExtras() {
    if (!getRepo()) return;
    await Promise.all([refreshBisect(), refreshSubmodules(), refreshLfs()]);
  }

  async function refreshBisect() {
    try {
      bisectState = await git("bisectStatus");
      renderBisectBanner();
    } catch {
      bisectState = null;
      renderBisectBanner();
    }
  }

  function renderBisectBanner() {
    if (!bisectBanner) return;
    if (!bisectState?.active) {
      bisectBanner.hidden = true;
      bisectBanner.innerHTML = "";
      return;
    }
    bisectBanner.hidden = false;
    bisectBanner.innerHTML =
      '<div class="conflict-banner-info">' +
      "<strong>git bisect actif · commit " +
      esc(bisectState.currentCommit || "HEAD") +
      "</strong>" +
      "<span>" +
      esc(bisectState.message || "") +
      "</span></div>" +
      '<div class="conflict-banner-actions">' +
      '<button type="button" class="button" data-bisect-step="good">Good ✓</button>' +
      '<button type="button" class="button danger" data-bisect-step="bad">Bad ✗</button>' +
      '<button type="button" class="button" data-bisect-step="skip">Skip</button>' +
      '<button type="button" class="button" data-bisect-reset>Terminer (Reset)</button>' +
      "</div>";
  }

  async function refreshSubmodules() {
    if (!submodulesList) return;
    try {
      const items = await git("submodulesList");
      if (submodulesCount) submodulesCount.textContent = String(items.length);
      submodulesList.innerHTML = items.length
        ? items
            .map(
              (sm) =>
                '<div class="wt-row"><span class="wt-open-btn"><strong>' +
                esc(sm.path) +
                "</strong><small>" +
                esc(sm.status) +
                " · " +
                esc(sm.commit.slice(0, 7)) +
                "</small></span></div>"
            )
            .join("")
        : '<p class="branch-empty">Aucun sous-module.</p>';
    } catch {
      if (submodulesCount) submodulesCount.textContent = "0";
    }
  }

  async function refreshLfs() {
    if (!lfsInfo) return;
    try {
      const lfs = await git("lfsStatus");
      const countEl = /** @type {HTMLElement | null} */ ($("#lfs-count"));
      if (countEl) countEl.textContent = String(lfs.files.length || lfs.patterns.length);
      if (!lfs.installed && !lfs.patterns.length) {
        lfsInfo.innerHTML = '<p class="branch-empty">Git LFS inactif.</p>';
        return;
      }
      lfsInfo.innerHTML =
        '<div class="lfs-summary">' +
        "<small>" +
        (lfs.installed ? "git-lfs détecté" : "git-lfs absent") +
        " · " +
        String(lfs.patterns.length) +
        " motif(s) · " +
        String(lfs.files.length) +
        " fichier(s)</small>" +
        (lfs.installed
          ? '<button type="button" class="button sidebar-mini-btn" data-lfs-pull>LFS Pull</button>'
          : "") +
        "</div>";
    } catch {
      lfsInfo.innerHTML = '<p class="branch-empty">Git LFS inactif.</p>';
    }
  }

  function openDiffSearchDialog() {
    if (!diffSearchDialog || !getRepo()) return;
    diffSearchDialog.innerHTML =
      '<form id="diff-content-search-form" novalidate>' +
      '<div class="pm-header"><h2>Rechercher dans le contenu des diffs (git log -S / -G)</h2>' +
      '<button type="button" class="icon-button" data-ds-close aria-label="Fermer">' +
      icon("close") +
      "</button></div>" +
      '<div class="activity-bar">' +
      '<input id="ds-query" name="query" type="search" placeholder="Ex. sessionTimeout ou regex…" required autocomplete="off">' +
      '<label class="hub-wip-toggle"><input name="regex" type="checkbox"> Regex (-G)</label>' +
      '<button type="submit" class="button compare-button">Rechercher</button>' +
      "</div>" +
      '<div id="ds-results" class="activity-list"><p class="dialog-hint">Trouvez les commits qui ont ajouté, supprimé ou modifié une chaîne exacte ou une expression régulière.</p></div>' +
      "</form>";
    diffSearchDialog.showModal();
    const query = diffSearchDialog.querySelector("#ds-query");
    if (query instanceof HTMLInputElement) query.focus();
  }

  function openBisectStartDialog(defaultBad = "HEAD", defaultGood = "") {
    if (!diffSearchDialog || !getRepo()) return;
    diffSearchDialog.innerHTML =
      '<form id="bisect-start-form" novalidate>' +
      '<div class="pm-header"><h2>Démarrer git bisect</h2>' +
      '<button type="button" class="icon-button" data-ds-close aria-label="Fermer">' +
      icon("close") +
      "</button></div>" +
      '<p class="dialog-hint">Indiquez un commit défectueux (bad) et un ancien commit sain (good).</p>' +
      '<div class="pm-grid">' +
      '<label>Commit défectueux (bad)<input name="bad" value="' +
      esc(defaultBad) +
      '" required></label>' +
      '<label>Commit sain (good)<input name="good" value="' +
      esc(defaultGood) +
      '" placeholder="SHA ou tag (ex. v1.0.0)" required></label>' +
      "</div>" +
      '<div class="restore-actions">' +
      '<button type="button" class="button" data-ds-close>Annuler</button>' +
      '<button type="submit" class="button compare-button">Démarrer bisect</button>' +
      "</div></form>";
    diffSearchDialog.showModal();
    const good = diffSearchDialog.querySelector('input[name="good"]');
    if (good instanceof HTMLInputElement) good.focus();
  }

  bisectBanner?.addEventListener("click", (event) => { void handleBisectClick(event); });

  /** @param {Event} event */
  async function handleBisectClick(event) {
    if (!(event.target instanceof Element)) return;
    const step = event.target.closest("[data-bisect-step]");
    const verdict = step instanceof HTMLButtonElement ? step.dataset.bisectStep : undefined;
    if (!verdict && !event.target.closest("[data-bisect-reset]")) return;
    try {
      const res = verdict ? await git("bisectStep", { verdict }) : await git("bisectReset");
      bisectState = res.bisect;
      await onReload(res.opened, res.bisect.message);
      renderBisectBanner();
    } catch (err) {
      onStatus?.(String(err));
    }
  }

  diffSearchDialog?.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-ds-close]")) {
      diffSearchDialog.close();
      return;
    }
    const hit = event.target.closest("[data-ds-commit]");
    if (hit instanceof HTMLButtonElement && hit.dataset.dsCommit) {
      const id = hit.dataset.dsCommit;
      diffSearchDialog.close();
      void onSelectCommit?.(id);
    }
  });

  diffSearchDialog?.addEventListener("submit", (event) => { void handleSearchSubmit(event); });

  /** @param {FormData} data @param {string} key */
  function formText(data, key) {
    const value = data.get(key);
    return typeof value === "string" ? value.trim() : "";
  }

  /** @param {Event} event */
  async function handleSearchSubmit(event) {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || !diffSearchDialog) return;
    const formId = event.target.id;
    const fd = new FormData(event.target);
    if (formId === "diff-content-search-form") {
      const query = formText(fd, "query");
      const regex = fd.get("regex") === "on";
      const resultsEl = diffSearchDialog.querySelector("#ds-results");
      if (!query || !resultsEl) return;
      resultsEl.innerHTML = '<p class="dialog-hint">Recherche en cours…</p>';
      try {
        const commits = await git("searchDiffContent", { query, regex, limit: 50 });
        resultsEl.innerHTML = commits.length
          ? commits
              .map(
                (c) =>
                  '<button type="button" class="history-item" data-ds-commit="' +
                  esc(c.id) +
                  '"><code class="history-hash">' +
                  esc(c.id.slice(0, 8)) +
                  '</code><span class="history-message">' +
                  esc(c.subject) +
                  '</span><span class="history-date">' +
                  esc(c.author) +
                  "</span></button>"
              )
              .join("")
          : '<p class="dialog-hint">Aucun commit ne correspond à cette recherche dans les diffs.</p>';
      } catch (err) {
        resultsEl.innerHTML = '<p class="dialog-error">' + esc(String(err)) + "</p>";
      }
    } else if (formId === "bisect-start-form") {
      const bad = formText(fd, "bad");
      const good = formText(fd, "good");
      diffSearchDialog.close();
      try {
        const res = await git("bisectStart", { bad, good });
        bisectState = res.bisect;
        await onReload(res.opened, res.bisect.message);
        renderBisectBanner();
      } catch (err) {
        onStatus?.("Bisect échoué : " + String(err));
      }
    }
  }

  $("#submodule-update-btn")?.addEventListener("click", () => { void updateSubmodules(); });

  async function updateSubmodules() {
    try {
      await git("submoduleUpdate", { init: true });
      await refreshSubmodules();
      onStatus?.("Sous-modules mis à jour (--init --recursive).");
    } catch (err) {
      onStatus?.(String(err));
    }
  }

  lfsInfo?.addEventListener("click", (event) => { void handleLfsClick(event); });

  /** @param {Event} event */
  async function handleLfsClick(event) {
    if (!(event.target instanceof Element) || !event.target.closest("[data-lfs-pull]")) return;
    try {
      const msg = await git("lfsPull");
      await refreshLfs();
      onStatus?.(msg);
    } catch (err) {
      onStatus?.(String(err));
    }
  }

  return {
    refreshRepoExtras,
    openDiffSearchDialog,
    openBisectStartDialog,
  };
}
