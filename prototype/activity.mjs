// Activity Logs drawer/modal + Dedicated Git Hook Failed diagnostic modal.

/** @typedef {{command: string, durationMs: number, exitCode: number, ok: boolean, stdout: string, stderr: string, hookFailed: string | null, timestamp?: number}} ActivityEntry */
/** @typedef {() => void | Promise<void>} Retry */
/**
 * @param {{
 *   $: (selector: string) => Element | null,
 *   esc: (value: string) => string,
 *   icon: (name: string, small?: boolean) => string,
 *   git: ((command: "activityLogs", options: {limit: number}) => Promise<ActivityEntry[] | null | undefined>) &
 *        ((command: "clearActivityLogs") => Promise<unknown>),
 *   onStatus?: (message: string) => void,
 * }} dependencies
 */
export function createActivityController({ $, esc, icon, git, onStatus }) {
  const logsDialog = /** @type {HTMLDialogElement | null} */ ($("#activity-dialog"));
  const hookDialog = /** @type {HTMLDialogElement | null} */ ($("#hook-failed-dialog"));
  /** @type {ActivityEntry[]} */
  let entries = [];
  let filter = "";
  /** @type {Retry | null} */
  let pendingRetry = null;

  async function openLogs() {
    if (!logsDialog) return;
    try {
      entries = (await git("activityLogs", { limit: 150 })) ?? [];
    } catch {
      entries = [];
    }
    renderLogs();
    if (!logsDialog.open) logsDialog.showModal();
    const filterEl = logsDialog.querySelector("#activity-filter");
    if (filterEl instanceof HTMLInputElement) filterEl.focus();
  }

  function renderLogs() {
    if (!logsDialog) return;
    const needle = filter.toLowerCase();
    const shown = entries.filter(
      (e) =>
        !needle ||
        e.command.toLowerCase().includes(needle) ||
        e.stderr.toLowerCase().includes(needle) ||
        e.stdout.toLowerCase().includes(needle)
    );
    /** @param {number | undefined} ts */
    const formatTime = (ts) => {
      if (!ts) return "";
      const d = new Date(ts > 1e12 ? ts : ts * 1000);
      return Number.isNaN(d.getTime())
        ? ""
        : d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    };
    const rowsHtml = shown.length
      ? shown
          .map(
            (e) =>
              '<details class="activity-row' +
              (e.ok ? "" : " is-err") +
              '"><summary>' +
              icon("chev", true) +
              '<span class="activity-badge ' +
              (e.ok ? "ok" : e.hookFailed ? "hook" : "err") +
              '">' +
              (e.ok ? "OK" : e.hookFailed ? esc(e.hookFailed) : "ERR " + String(e.exitCode)) +
              "</span>" +
              '<code class="activity-cmd">' +
              esc(e.command) +
              "</code>" +
              (e.timestamp ? '<span class="activity-time">' + esc(formatTime(e.timestamp)) + "</span>" : "") +
              '<span class="activity-dur">' +
              String(e.durationMs) +
              " ms</span></summary>" +
              '<div class="activity-output">' +
              (e.stderr ? "<pre class=\"activity-stderr\">" + esc(e.stderr) + "</pre>" : "") +
              (e.stdout ? "<pre>" + esc(e.stdout) + "</pre>" : "") +
              (!e.stderr && !e.stdout ? '<span class="muted">Aucune sortie.</span>' : "") +
              "</div></details>"
          )
          .join("")
      : '<p class="dialog-hint">Aucune commande Git enregistrée pour l’instant.</p>';

    logsDialog.innerHTML =
      '<div class="pm-header"><h2>Journal d’activité (' +
      String(shown.length) +
      ')</h2><button type="button" class="icon-button" data-act-close aria-label="Fermer">' +
      icon("close") +
      "</button></div>" +
      '<div class="activity-bar">' +
      '<input id="activity-filter" type="search" aria-label="Filtrer les commandes Git" placeholder="Filtrer les commandes Git…" value="' +
      esc(filter) +
      '">' +
      '<button type="button" class="button" data-act-refresh>Actualiser</button>' +
      '<button type="button" class="button" data-act-clear>Effacer</button>' +
      "</div>" +
      '<div class="activity-list">' +
      rowsHtml +
      "</div>";
  }

  /**
   * @param {ActivityEntry | null | undefined} hookEntry
   * @param {Retry | null} [retryWithoutVerify]
   */
  function showHookFailed(hookEntry, retryWithoutVerify) {
    if (!hookDialog) return;
    pendingRetry = retryWithoutVerify ?? null;
    const hookName = hookEntry?.hookFailed || "hook Git";
    const output = [hookEntry?.stderr, hookEntry?.stdout].filter(Boolean).join("\n").trim() || "Sortie vide.";
    hookDialog.innerHTML =
      '<div class="pm-header"><h2>Échec du hook Git · ' +
      esc(hookName) +
      '</h2><button type="button" class="icon-button" data-hook-cancel aria-label="Fermer">' +
      icon("close") +
      "</button></div>" +
      '<p class="dialog-hint">La commande <code>' +
      esc(hookEntry?.command || "git") +
      "</code> a été interrompue par le hook <strong>" +
      esc(hookName) +
      "</strong>.</p>" +
      '<pre class="hook-output">' +
      esc(output) +
      "</pre>" +
      '<div class="restore-actions">' +
      '<button type="button" class="button" data-hook-cancel autofocus>Annuler</button>' +
      (pendingRetry
        ? '<button type="button" class="button danger" data-hook-bypass>Ignorer le hook (--no-verify)</button>'
        : "") +
      "</div>";
    if (!hookDialog.open) hookDialog.showModal();
  }

  /** @param {MouseEvent} event */
  async function handleLogClick(event) {
    if (!(event.target instanceof Element) || !logsDialog) return;
    const btn = event.target.closest("button");
    if (!btn) return;
    if (btn.hasAttribute("data-act-close")) {
      logsDialog.close();
    } else if (btn.hasAttribute("data-act-refresh")) {
      await openLogs();
    } else if (btn.hasAttribute("data-act-clear")) {
      await git("clearActivityLogs").catch(() => {});
      entries = [];
      renderLogs();
    }
  }

  logsDialog?.addEventListener("click", (event) => { void handleLogClick(event); });
  logsDialog?.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.id === "activity-filter") {
      filter = event.target.value;
      renderLogs();
      const next = logsDialog.querySelector("input#activity-filter");
      if (next instanceof HTMLInputElement) {
        next.focus();
        next.setSelectionRange(filter.length, filter.length);
      }
    }
  });

  /** @param {MouseEvent} event */
  async function handleHookClick(event) {
    if (!(event.target instanceof Element) || !hookDialog) return;
    const btn = event.target.closest("button");
    if (!btn) return;
    if (btn.hasAttribute("data-hook-cancel")) {
      pendingRetry = null;
      hookDialog.close();
    } else if (btn.hasAttribute("data-hook-bypass")) {
      const fn = pendingRetry;
      pendingRetry = null;
      hookDialog.close();
      try {
        await fn?.();
      } catch (err) {
        onStatus?.(String(err));
      }
    }
  }

  hookDialog?.addEventListener("click", (event) => { void handleHookClick(event); });

  return {
    openLogs,
    showHookFailed,
  };
}
