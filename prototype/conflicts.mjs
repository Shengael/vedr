// Guided Conflict Resolver (1=Mine, 2=Theirs, 3=Both, 4=Theirs first, auto-next file,
// binary & delete/modify handling, Continue/Skip/Abort) + git merge-tree preview.

/** @typedef {import("./git-tools-types.js").GitToolsResults} GitToolsResults */
/**
 * @param {{
 *   $: import("./git-tools-types.js").Selector,
 *   esc: import("./git-tools-types.js").Escape,
 *   icon: import("./git-tools-types.js").Icon,
 *   git: <K extends keyof GitToolsResults>(action: K, params?: Record<string, unknown>) => Promise<GitToolsResults[K]>,
 *   onReload: (opened: import("./app-types.js").Opened, message: string) => void | Promise<void>,
 *   onStatus?: import("./git-tools-types.js").Status
 * }} options
 */
export function createConflictsController({ $, esc, icon, git, onReload, onStatus }) {
  const banner = /** @type {HTMLElement | null} */ ($("#conflict-banner"));
  const dialog = /** @type {HTMLDialogElement | null} */ ($("#conflict-dialog"));
  /** @type {import("./git-tools-types.js").OperationState | null} */
  let opState = null;
  /** @type {import("./git-tools-types.js").ConflictFile | null} */
  let activeFile = null;
  /** @type {Map<number, string>} */
  let choices = new Map(); // blockId -> "ours" | "theirs" | "both" | "theirs_first"
  let activeBlockIndex = 0;

  async function refresh() {
    try {
      opState = await git("operationState");
      renderBanner();
      return opState;
    } catch {
      opState = null;
      renderBanner();
      return null;
    }
  }

  function renderBanner() {
    if (!banner) return;
    if (!opState || (opState.kind === "none" && !opState.conflicts.length)) {
      banner.hidden = true;
      banner.innerHTML = "";
      return;
    }
    const kindLabels = {
      merging: "Fusion en cours",
      rebasing: "Rebase en cours",
      "cherry-picking": "Cherry-pick en cours",
      reverting: "Revert en cours",
      none: "Conflits Git détectés",
    };
    const progress =
      opState.step && opState.total ? ` (${String(opState.step)}/${String(opState.total)})` : "";
    const count = opState.conflicts.length;
    const canSkip = ["rebasing", "cherry-picking", "reverting"].includes(opState.kind);
    banner.hidden = false;
    banner.innerHTML =
      '<div class="conflict-banner-info">' +
      icon("conflict", true) +
      "<strong>" +
      esc((kindLabels[opState.kind] || opState.kind) + progress) +
      "</strong>" +
      "<span>" +
      (count
        ? String(count) + " fichier(s) en conflit restant(s)"
        : "Tous les conflits sont résolus — prêt à continuer.") +
      "</span></div>" +
      '<div class="conflict-banner-actions">' +
      (count
        ? '<button type="button" class="button compare-button" data-conflict-open>Résoudre les conflits</button>'
        : "") +
      (opState.kind !== "none"
        ? '<button type="button" class="button' +
          (count ? "" : " compare-button") +
          '" data-op-control="continue"' +
          (count ? " disabled" : "") +
          ">Continuer</button>" +
          (canSkip
            ? '<button type="button" class="button" data-op-control="skip">Ignorer (Skip)</button>'
            : "") +
          '<button type="button" class="button danger" data-op-control="abort">Abandonner (Abort)</button>'
        : "") +
      "</div>";
  }

  /** @param {string | null} fileKey */
  async function openResolver(fileKey = null) {
    if (!opState) await refresh();
    if (!opState?.conflicts.length) {
      onStatus?.("Aucun fichier en conflit.");
      return;
    }
    const targetKey = fileKey || opState.conflicts[0].key;
    await loadConflictFile(targetKey);
    if (dialog && !dialog.open) dialog.showModal();
  }

  /** @param {string} key */
  async function loadConflictFile(key) {
    activeFile = await git("readConflictFile", { key });
    choices = new Map();
    activeBlockIndex = 0;
    renderDialog();
  }

  function conflictBlocks() {
    return (activeFile?.blocks || []).filter((b) => b.type === "conflict");
  }

  function assembleResolvedText() {
    if (!activeFile) return "";
    return activeFile.blocks
      .map((block) => {
        if (block.type === "plain") return block.text;
        const choice = choices.get(block.id) || "ours";
        if (choice === "ours") return block.ours;
        if (choice === "theirs") return block.theirs;
        if (choice === "both") return block.ours + block.theirs;
        return block.theirs + block.ours;
      })
      .join("");
  }

  function allBlocksResolved() {
    const conflicts = conflictBlocks();
    return conflicts.length > 0 && conflicts.every((b) => choices.has(b.id));
  }

  /** @param {number} blockId @param {string} choice */
  function chooseBlock(blockId, choice) {
    choices.set(blockId, choice);
    const list = conflictBlocks();
    const idx = list.findIndex((b) => b.id === blockId);
    if (idx >= 0 && idx + 1 < list.length) activeBlockIndex = idx + 1;
    renderDialog();
  }

  function renderDialog() {
    if (!dialog || !activeFile) return;
    const file = activeFile;
    const filesHtml = (opState?.conflicts || [])
      .map(
        (f) =>
          '<button type="button" class="file-item" data-cf-file="' +
          esc(f.key) +
          '" aria-pressed="' +
          String(f.key === file.key) +
          '">' +
          icon("conflict", true) +
          '<span class="file-name">' +
          esc(f.path) +
          '</span><span class="change-count">' +
          esc(f.code) +
          "</span></button>"
      )
      .join("");

    const kindLabel = {
      delete_modify: "supprimé d’un côté, modifié de l’autre",
      both_deleted: "supprimé des deux côtés",
    };
    const choiceLabel = (/** @type {string} */ c) => {
      if (c === "ours") return file.oursLabel;
      if (c === "theirs") return file.theirsLabel;
      if (c === "both") return "Les deux";
      if (c === "theirs_first") return file.theirsLabel + " puis " + file.oursLabel;
      return c;
    };
    let editorHtml;
    if (file.binary || file.kind === "delete_modify" || file.kind === "both_deleted") {
      editorHtml =
        '<div class="conflict-special">' +
        "<p><strong>" +
        (file.binary
          ? "Conflit sur fichier binaire"
          : "Conflit suppression / modification (" +
            esc(kindLabel[/** @type {keyof typeof kindLabel} */ (file.kind)] || file.kind) +
            ")") +
        "</strong></p>" +
        "<p>Choisissez la version à conserver pour marquer ce fichier comme résolu :</p>" +
        '<div class="conflict-special-actions">' +
        '<button type="button" class="button" data-cf-special="ours">Garder ' +
        esc(file.oursLabel) +
        "</button>" +
        '<button type="button" class="button" data-cf-special="theirs">Garder ' +
        esc(file.theirsLabel) +
        "</button>" +
        '<button type="button" class="button danger" data-cf-special="delete">Supprimer le fichier</button>' +
        "</div></div>";
    } else {
      const cBlocks = conflictBlocks();
      editorHtml =
        '<div class="conflict-shortcuts-hint">Raccourcis clavier sur le bloc actif : <kbd>1</kbd> ' +
        esc(file.oursLabel) +
        ' · <kbd>2</kbd> ' +
        esc(file.theirsLabel) +
        ' · <kbd>3</kbd> Les deux · <kbd>4</kbd> ' +
        esc(file.theirsLabel) +
        " d’abord</div>" +
        '<div class="conflict-blocks">' +
        file.blocks
          .map((block) => {
            if (block.type === "plain") {
              return '<pre class="conflict-plain">' + esc(block.text) + "</pre>";
            }
            const idx = cBlocks.findIndex((b) => b.id === block.id);
            const selected = choices.get(block.id);
            const active = idx === activeBlockIndex;
            const resolvedPreview = selected
              ? selected === "ours"
                ? block.ours
                : selected === "theirs"
                  ? block.theirs
                  : selected === "both"
                    ? [block.ours, block.theirs].filter(Boolean).join("\n")
                    : [block.theirs, block.ours].filter(Boolean).join("\n")
              : null;
            return (
              '<div class="conflict-hunk' +
              (active ? " is-active" : "") +
              (selected ? " is-resolved" : "") +
              '" data-cf-block="' +
              String(block.id) +
              '">' +
              '<div class="conflict-hunk-bar">' +
              "<span>Conflit #" +
              (String(idx + 1)) +
              (selected ? " · Résolu (" + esc(choiceLabel(selected)) + ")" : "") +
              "</span>" +
              '<div class="conflict-hunk-btns">' +
              '<button type="button" class="button" data-cf-pick="ours" data-block="' +
              String(block.id) +
              '" aria-pressed="' +
              String(selected === "ours") +
              '">1 · ' +
              esc(file.oursLabel) +
              "</button>" +
              '<button type="button" class="button" data-cf-pick="theirs" data-block="' +
              String(block.id) +
              '" aria-pressed="' +
              String(selected === "theirs") +
              '">2 · ' +
              esc(file.theirsLabel) +
              "</button>" +
              '<button type="button" class="button" data-cf-pick="both" data-block="' +
              String(block.id) +
              '" aria-pressed="' +
              String(selected === "both") +
              '">3 · Les deux</button>' +
              '<button type="button" class="button" data-cf-pick="theirs_first" data-block="' +
              String(block.id) +
              '" aria-pressed="' +
              String(selected === "theirs_first") +
              '">4 · ' +
              esc(file.theirsLabel) +
              " d’abord</button>" +
              "</div></div>" +
              '<div class="conflict-sides">' +
              '<div class="conflict-side ours"><header>' +
              esc(block.oursLabel) +
              "</header><pre>" +
              esc(block.ours || "(vide)") +
              "</pre></div>" +
              '<div class="conflict-side theirs"><header>' +
              esc(block.theirsLabel) +
              "</header><pre>" +
              esc(block.theirs || "(vide)") +
              "</pre></div>" +
              "</div>" +
              (resolvedPreview !== null
                ? '<div class="conflict-preview"><header>Résultat retenu</header><pre>' +
                  esc(resolvedPreview || "(vide)") +
                  "</pre></div>"
                : "") +
              "</div>"
            );
          })
          .join("") +
        "</div>";
    }

    dialog.innerHTML =
      '<div class="pm-header"><h2>Résolveur de conflits · ' +
      esc(file.path) +
      '</h2><div class="conflict-header-actions">' +
      '<button type="button" class="button" data-cf-editor>' +
      icon("external", true) +
      "Éditeur externe</button>" +
      '<button type="button" class="icon-button" data-cf-close aria-label="Fermer">' +
      icon("close") +
      "</button></div></div>" +
      '<div class="conflict-layout">' +
      '<aside class="conflict-file-list">' +
      filesHtml +
      "</aside>" +
      '<section class="conflict-editor">' +
      editorHtml +
      "</section></div>" +
      '<div class="restore-actions">' +
      '<button type="button" class="button" data-cf-close>Fermer</button>' +
      (!file.binary && file.kind === "content"
        ? '<button type="button" class="button compare-button" data-cf-save' +
          (allBlocksResolved() ? "" : " disabled") +
          ">Marquer résolu & suivant</button>"
        : "") +
      "</div>";
  }

  async function saveResolvedAndAdvance() {
    if (!activeFile || !dialog) return;
    const content = assembleResolvedText();
    opState = await git("resolveConflictText", { key: activeFile.key, content });
    renderBanner();
    if (opState.conflicts.length > 0) {
      await loadConflictFile(opState.conflicts[0].key);
      onStatus?.("Fichier résolu. Passage au fichier conflictuel suivant.");
    } else {
      dialog.close();
      onStatus?.("Tous les conflits sont résolus. Cliquez sur Continuer pour finaliser l’opération.");
    }
  }

  /** @param {string} control */
  async function runOpControl(control) {
    try {
      const res = await git("operationControl", { control });
      await onReload(res.opened, res.message);
      await refresh();
    } catch (err) {
      onStatus?.("Échec : " + String(err));
      await refresh();
    }
  }

  banner?.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-conflict-open]")) {
      void openResolver();
      return;
    }
    const control = event.target.closest("[data-op-control]");
    if (control instanceof HTMLButtonElement && control.dataset.opControl) {
      void runOpControl(control.dataset.opControl);
    }
  });

  dialog?.addEventListener("click", (event) => { void handleDialogClick(event); });

  /** @param {Event} event */
  async function handleDialogClick(event) {
    const btn = event.target instanceof Element ? event.target.closest("button") : null;
    if (!btn || !dialog) return;
    if (btn.hasAttribute("data-cf-close")) {
      dialog.close();
      return;
    }
    if (btn.dataset.cfFile) {
      await loadConflictFile(btn.dataset.cfFile);
      return;
    }
    if (btn.dataset.cfPick) {
      chooseBlock(Number(btn.dataset.block), btn.dataset.cfPick);
      return;
    }
    if (btn.hasAttribute("data-cf-save")) {
      await saveResolvedAndAdvance();
      return;
    }
    if (btn.dataset.cfSpecial && activeFile) {
      opState = await git("resolveConflictSpecial", {
        key: activeFile.key,
        choice: btn.dataset.cfSpecial,
      });
      renderBanner();
      if (opState.conflicts.length > 0) {
        await loadConflictFile(opState.conflicts[0].key);
      } else {
        dialog.close();
        onStatus?.("Conflit résolu.");
      }
      return;
    }
    if (btn.hasAttribute("data-cf-editor") && activeFile) {
      git("openExternalEditor", { key: activeFile.key, line: 1 }).catch(/** @param {unknown} e */ (e) => onStatus?.(String(e)));
    }
  }

  dialog?.addEventListener("keydown", (event) => {
    if (!dialog.open || !activeFile || activeFile.binary) return;
    if (event.target instanceof Element && event.target.closest("input, textarea")) return;
    const list = conflictBlocks();
    const block = list.at(activeBlockIndex);
    if (!block) return;
    if (event.key === "1") {
      event.preventDefault();
      chooseBlock(block.id, "ours");
    } else if (event.key === "2") {
      event.preventDefault();
      chooseBlock(block.id, "theirs");
    } else if (event.key === "3") {
      event.preventDefault();
      chooseBlock(block.id, "both");
    } else if (event.key === "4") {
      event.preventDefault();
      chooseBlock(block.id, "theirs_first");
    } else if (event.key === "Enter" && allBlocksResolved()) {
      event.preventDefault();
      void saveResolvedAndAdvance();
    }
  });

  return {
    refresh,
    openResolver,
    runOpControl,
    getState: () => opState,
  };
}
