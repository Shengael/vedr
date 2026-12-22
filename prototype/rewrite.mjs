import { shortId } from "./git-graph.mjs";

const kinds = {
  pick: "Rejouer (pick)",
  reword: "Modifier le message (reword)",
  squash: "Fusionner les messages (squash)",
  fixup: "Fusionner sans message (fixup)",
  drop: "Écarter (drop)",
};

/**
 * @param {string} value
 * @returns {value is import("./rewrite-types.js").StepKind}
 */
function isStepKind(value) {
  return Object.hasOwn(kinds, value);
}

/** @param {import("./rewrite-types.js").RewriteControls} controls */
export function createRewriteEditor({ $, esc, icon, state, git, busy, onStart, onUpdate, applyOperation }) {
  /**
   * @template {keyof HTMLElementTagNameMap} Tag
   * @param {string} selector
   * @param {Tag} tag
   * @returns {HTMLElementTagNameMap[Tag]}
   */
  function required(selector, tag) {
    const element = $(selector);
    if (!element || element.localName !== tag) throw new Error("Élément manquant : " + selector);
    return /** @type {HTMLElementTagNameMap[Tag]} */ (element);
  }

  const menu = required("#rewrite-menu", "div");
  const menuButton = required("#rewrite-menu-button", "button");
  const options = required("#rewrite-options", "div");
  const cherryButton = required("#rewrite-cherry", "button");
  const rebaseButton = required("#rewrite-rebase", "button");
  const squash = $("#rewrite-squash");
  const squashButton = squash instanceof HTMLButtonElement ? squash : null;
  const squashAllButton = $("#rewrite-squash-all");
  const undoButton = required("#rewrite-undo", "button");
  const redoButton = required("#rewrite-redo", "button");
  const availability = required("#rewrite-availability", "p");
  const editor = required("#rewrite-editor", "section");
  const heading = required("#rewrite-title", "h2");
  const instruction = required("#rewrite-instruction", "p");
  const error = required("#rewrite-error", "p");
  const stepsList = required("#rewrite-steps", "ol");
  const baseControls = required(".rewrite-base-controls", "div");
  const pickBase = required("#rewrite-pick-base", "button");
  const pickOnto = required("#rewrite-pick-onto", "button");
  const ontoInput = required("#rewrite-onto", "select");
  const apply = required("#rewrite-apply", "button");
  const cancel = required("#rewrite-cancel", "button");
  const dialog = required("#rewrite-dialog", "dialog");
  /** @type {import("./rewrite-types.js").RewriteDraft | null} */
  let draft = null;
  /** @type {import("./rewrite-types.js").PendingRewrite | null} */
  let pending = null;
  /** @type {import("./rewrite-types.js").RewriteStatus} */
  let status = { undo: null, redo: null };
  let statusVersion = 0;
  let statusError = "";
  let version = 0;
  /** @type {Map<string, {badge: string | number, label: string}>} */
  let markers = new Map();

  /** @param {boolean} open */
  function setMenu(open) {
    options.hidden = !open;
    menuButton.setAttribute("aria-expanded", String(open));
  }

  function unavailable() {
    if (!state.repo?.hasWorktree || !state.repo.branch || !state.repo.head) {
      return "Placez-vous sur une branche locale avec au moins un commit.";
    }
    return "";
  }

  function updateControls() {
    const reason = unavailable();
    const blocked = Boolean(reason || busy());
    menuButton.disabled = busy();
    editor.inert = busy();
    cherryButton.disabled = rebaseButton.disabled = blocked || Boolean(draft);
    if (squashButton) squashButton.disabled = blocked || Boolean(draft);
    undoButton.disabled = blocked || Boolean(draft) || !status.undo;
    redoButton.disabled = blocked || Boolean(draft) || !status.redo;
    undoButton.textContent = status.undo ? "Annuler · " + status.undo : "Annuler la réécriture";
    redoButton.textContent = status.redo ? "Rétablir · " + status.redo : "Rétablir la réécriture";
    availability.textContent = reason || (draft ? "Fermez l’éditeur pour lancer une autre opération." : statusError);
    availability.hidden = !availability.textContent;
    updateApply();
  }

  async function refreshStatus() {
    const check = ++statusVersion;
    if (!state.repo?.hasWorktree || !state.repo.branch || !state.repo.head) return;
    try {
      const current = await git("rewriteStatus");
      if (check !== statusVersion) return;
      status = current;
      statusError = "";
    } catch (failure) {
      if (check !== statusVersion) return;
      status = { undo: null, redo: null };
      statusError = "Historique d’annulation indisponible. " + (failure instanceof Error ? failure.message : String(failure));
    }
    updateControls();
  }

  /** @param {boolean} keepDraft */
  function reset(keepDraft) {
    if (!keepDraft) draft = null;
    pending = null;
    if (dialog.open) dialog.close();
    status = { undo: null, redo: null };
    statusError = "";
    statusVersion++;
    setMenu(false);
    error.hidden = true;
    updateEditor();
  }

  function validation() {
    if (!draft?.steps.length || draft.loading || draft.picking === "base") return null;
    const first = draft.steps.find((step) => step.kind !== "drop");
    if (first?.kind === "squash" || first?.kind === "fixup") {
      return "Le premier commit conservé doit être rejoué seul.";
    }
    if (draft.steps.some((step) => step.kind === "reword" && !step.reword.trim())) {
      return "Saisissez un message pour chaque étape reword.";
    }
    return "";
  }

  function updateApply() {
    if (!draft) return;
    const invalid = validation();
    apply.disabled = invalid !== "" || Boolean(unavailable() || busy()) || Boolean(draft.picking);
    const message = draft.error || invalid || unavailable();
    error.textContent = message;
    error.hidden = !message;
  }

  /** @param {import("./rewrite-types.js").RewriteDraft} current @param {import("./rewrite-types.js").RewriteStep} step @param {number} index */
  function stepRow(current, step, index) {
    const label = step.subject || "(message vide)";
    /** @param {string} direction @param {string} text @param {string} glyph @param {boolean} disabled */
    const arrow = (direction, text, glyph, disabled) =>
      '<button class="icon-button" data-rewrite-' + direction + ' aria-label="' + esc(text + " · " + label) +
      '" title="' + text + '"' + (disabled ? " disabled" : "") + '>' + icon(glyph, true) + '</button>';
    const enabled = current.kind === "rebase" || current.kind === "squash";
    const editing = step.kind === "reword" || step.kind === "squash";
    return '<li data-rewrite-step="' + esc(step.id) + '" data-kind="' + step.kind + '">' +
      '<div class="rewrite-step-main"><code title="' + esc(step.id) + '">' + shortId(step.id) + '</code>' +
      '<span class="rewrite-subject" title="' + esc(label) + '">' + esc(label) + '</span>' +
      (enabled ? '<select data-rewrite-kind aria-label="' + esc("Action · " + label) + '">' +
        Object.entries(kinds).map(([kind, text]) => '<option value="' + kind + '"' +
          (step.kind === kind ? ' selected' : '') + '>' + text + '</option>').join("") + '</select>' : "") +
      '<div class="rewrite-step-actions">' + arrow("up", "Monter", "up", index === 0) +
      arrow("down", "Descendre", "chev", index === current.steps.length - 1) +
      (enabled ? "" : arrow("remove", "Retirer", "close", false)) + '</div></div>' +
      (editing ? '<textarea data-rewrite-message aria-label="' + esc("Message · " + label) +
        '" placeholder="' + (step.kind === "squash" ? "Message facultatif · vide pour combiner les messages" : "Nouveau message") +
        '" rows="2" spellcheck="true">\n' + esc(step.kind === "reword" ? step.reword : step.squash) + '</textarea>' : "") + '</li>';
  }

  function updateEditor() {
    version++;
    editor.hidden = !draft;
    editor.setAttribute("aria-busy", String(Boolean(draft?.loading)));
    menuButton.classList.toggle("rewrite-active", Boolean(draft));
    markers = new Map();
    const current = draft;
    if (current && state.repo) {
      const rebase = current.kind === "rebase" || current.kind === "squash";
      const isSquashMode = current.kind === "squash";
      heading.textContent = (isSquashMode ? "Squash de commits" : rebase ? "Rebase interactif" : "Cherry-pick") + " sur " + (state.repo.branch ?? "");
      baseControls.hidden = !rebase;
      if (squashAllButton) {
        squashAllButton.hidden = !rebase || current.steps.length < 2 || current.loading;
      }
      if (rebase) {
        pickBase.textContent = current.base ? "Base exclue · " + shortId(current.base) : "Choisir la base exclue";
        pickBase.title = current.base ? "Changer la base exclue · " + current.base : "Choisir la base exclue";
        pickBase.setAttribute("aria-pressed", String(current.picking === "base"));
        pickOnto.setAttribute("aria-pressed", String(current.picking === "onto"));
        pickOnto.disabled = ontoInput.disabled = !current.base || current.loading;
        const refs = state.repo.refs;
        const choices = [{ target: current.base, name: "Base actuelle" }];
        if (current.onto && current.onto !== current.base && !refs.some((ref) => ref.target === current.onto)) {
          choices.push({ target: current.onto, name: "Commit du graphe" });
        }
        choices.push(...refs.filter((ref) => ref.target !== current.base));
        ontoInput.innerHTML = choices.filter((ref) => ref.target).map((ref) => '<option value="' +
          esc(ref.target ?? "") + '">' + esc(ref.name + " · " + shortId(ref.target)) + '</option>').join("");
        ontoInput.value = current.onto || "";
        if (current.base) markers.set(current.base, { badge: "Base", label: "base exclue" });
        if (current.onto && current.onto !== current.base) markers.set(current.onto, { badge: "Cible", label: "nouvelle base" });
      } else {
        markers = new Map(current.steps.map(({ id }, index) => [id, { badge: index + 1, label: "cherry-pick, étape " + String(index + 1) }]));
      }
      const count = current.steps.length;
      const order = count ? String(count) + (count === 1 ? " commit" : " commits") + " · ordre d’application de haut en bas." : "";
      const prompt = current.picking === "base"
        ? (isSquashMode
            ? "Sélectionnez dans le graphe le commit parent juste AVANT les commits à squash (il sera conservé comme base)."
            : "Sélectionnez dans le graphe un ancêtre de HEAD. Il sera exclu du rebase.")
        : current.picking === "onto" ? "Sélectionnez la nouvelle base dans le graphe." :
        current.loading ? "Chargement des commits à rejouer…" :
        isSquashMode ? order + " Le 1er message sera le message final du commit fusionné." :
        rebase ? order : "Cliquez sur les commits du graphe pour les ajouter ou les retirer. " + order;
      instruction.textContent = prompt;
      stepsList.hidden = !count;
      stepsList.innerHTML = current.steps.map((step, index) => stepRow(current, step, index)).join("");
    }
    onUpdate();
    updateControls();
  }

  function graphFocus() {
    $('[data-commit][tabindex="0"]')?.focus({ preventScroll: true });
  }

  /** @param {import("./rewrite-types.js").RewriteDraft} targetDraft */
  function applySquashAllToDraft(targetDraft) {
    const active = targetDraft.steps.filter((s) => s.kind !== "drop");
    if (active.length < 2) return;
    const combined = active
      .map((s) => (s.message || s.subject || "").trim())
      .filter(Boolean)
      .join("\n\n");
    let firstSeen = false;
    for (const step of targetDraft.steps) {
      if (step.kind === "drop") continue;
      if (!firstSeen) {
        firstSeen = true;
        step.kind = "reword";
        step.reword = combined || step.subject || "";
      } else {
        step.kind = "fixup";
      }
    }
  }

  /** @param {string} id @param {"drop" | "reword"} [preset] */
  async function loadPlan(id, preset) {
    if (!draft || !state.repo) return;
    if (id === state.repo.head) {
      draft.error = "Choisissez un commit antérieur à HEAD pour définir la plage.";
      updateApply();
      return;
    }
    const plan = draft;
    const request = ++plan.request;
    Object.assign(plan, { loading: true, error: "", picking: null });
    updateEditor();
    try {
      const commits = await git("rebasePlan", { base: id });
      if (draft !== plan || request !== plan.request) return;
      /** @type {import("./rewrite-types.js").RewriteStep[]} */
      const steps = commits.map((commit) => ({ ...commit, kind: "pick", reword: commit.message, squash: "" }));
      if (preset && steps.length === 1) steps[0].kind = preset;
      Object.assign(plan, {
        base: id,
        onto: id,
        steps,
        error: commits.length
          ? (plan.kind === "squash" && commits.length < 2 ? "Sélectionnez une base plus ancienne pour fusionner au moins 2 commits." : "")
          : "Aucun commit à rejouer après cette base.",
      });
      if (plan.kind === "squash" && plan.steps.length >= 2) {
        applySquashAllToDraft(plan);
      }
    } catch (failure) {
      if (draft !== plan || request !== plan.request) return;
      plan.error = "Base indisponible. " + (failure instanceof Error ? failure.message : String(failure));
      plan.picking = "base";
    } finally {
      if (draft === plan && request === plan.request) {
        plan.loading = false;
        updateEditor();
      }
    }
  }

  /** @param {import("./rewrite-types.js").EditorKind} kind @param {string | null} presetBase @param {"drop" | "reword"} [preset] */
  function start(kind, presetBase = null, preset) {
    if (!state.repo) return;
    setMenu(false);
    onStart();
    const isRebaseLike = kind === "rebase" || kind === "squash";
    draft = { kind, steps: [], base: null, onto: null, picking: isRebaseLike ? "base" : null, request: 0, loading: false, error: "" };
    updateEditor();
    heading.focus();
    const initialBase = presetBase || (isRebaseLike && state.selected && state.selected !== "wip" && state.selected !== state.repo.head ? state.selected : null);
    if (isRebaseLike && initialBase) {
      void loadPlan(initialBase, preset);
    }
  }

  /** @param {import("./rewrite-types.js").SelectedCommit | null | undefined} commit */
  function selectCommit(commit) {
    if (!draft || (draft.kind !== "cherry" && !draft.picking)) return false;
    if (!commit || busy()) return true;
    if (draft.kind === "cherry") {
      const index = draft.steps.findIndex(({ id }) => id === commit.id);
      if (index >= 0) draft.steps.splice(index, 1);
      else if (commit.parents.length > 1) {
        draft.error = "Sélectionnez un commit sans fusion pour le cherry-pick.";
        updateApply();
        return true;
      } else draft.steps.push({ ...commit, kind: "pick", message: "", reword: "", squash: "" });
      draft.error = "";
      updateEditor();
    } else if (draft.picking === "base") {
      void loadPlan(commit.id);
    } else {
      draft.onto = commit.id;
      draft.picking = null;
      draft.error = "";
      updateEditor();
    }
    return true;
  }

  /** @param {import("./app-types.js").RewriteAction} action @param {string} title @param {string} description @param {Record<string, unknown>} params */
  function confirm(action, title, description, params = {}) {
    setMenu(false);
    pending = { action, params, session: state.session };
    required("#rewrite-confirm-title", "h2").textContent = title;
    required("#rewrite-confirm-description", "p").textContent = description;
    dialog.showModal();
  }

  menuButton.addEventListener("click", () => {
    setMenu(Boolean(options.hidden));
    if (!options.hidden) void refreshStatus();
  });
  document.addEventListener("click", (event) => {
    if (!options.hidden && !(event.target instanceof Node && menu.contains(event.target))) setMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !options.hidden) {
      event.preventDefault();
      event.stopPropagation();
      setMenu(false);
      menuButton.focus();
    }
  }, true);
  cherryButton.addEventListener("click", () => { start("cherry"); });
  rebaseButton.addEventListener("click", () => { start("rebase"); });
  squashButton?.addEventListener("click", () => { start("squash"); });
  squashAllButton?.addEventListener("click", () => {
    if (!draft || draft.steps.length < 2) return;
    applySquashAllToDraft(draft);
    draft.error = "";
    updateEditor();
  });
  cancel.addEventListener("click", () => {
    draft = null;
    updateEditor();
    menuButton.focus();
  });
  undoButton.addEventListener("click", () => { confirm("undoRewrite", "Annuler · " + (status.undo ?? ""),
    "Rétablir l’état de la branche « " + (state.repo?.branch ?? "") + " » avant cette opération ?"); });
  redoButton.addEventListener("click", () => { confirm("redoRewrite", "Rétablir · " + (status.redo ?? ""),
    "Rétablir l’état de la branche « " + (state.repo?.branch ?? "") + " » après cette opération ?"); });

  pickBase.addEventListener("click", () => {
    if (!draft) return;
    draft.picking = draft.picking === "base" && draft.base ? null : "base";
    draft.request++;
    draft.loading = false;
    draft.error = "";
    updateEditor();
    if (draft.picking) graphFocus();
  });
  pickOnto.addEventListener("click", () => {
    if (!draft) return;
    draft.picking = draft.picking === "onto" ? null : "onto";
    draft.error = "";
    updateEditor();
    if (draft.picking) graphFocus();
  });
  ontoInput.addEventListener("change", () => {
    if (!draft) return;
    draft.onto = ontoInput.value;
    draft.picking = null;
    draft.error = "";
    updateEditor();
  });

  stepsList.addEventListener("click", (event) => {
    if (!draft || !(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    const row = button?.closest("[data-rewrite-step]");
    if (!button || !(row instanceof HTMLElement)) return;
    const id = row.dataset.rewriteStep;
    if (!id) return;
    const index = draft.steps.findIndex((step) => step.id === id);
    const selector = button.hasAttribute("data-rewrite-remove") ? "[data-rewrite-remove]" :
      button.hasAttribute("data-rewrite-up") ? "[data-rewrite-up]" : "[data-rewrite-down]";
    const delta = selector === "[data-rewrite-up]" ? -1 : 1;
    const [step] = draft.steps.splice(index, 1);
    const removing = selector === "[data-rewrite-remove]";
    if (!removing) draft.steps.splice(index + delta, 0, step);
    draft.error = "";
    const focusIndex = removing ? Math.min(index, draft.steps.length - 1) : index + delta;
    const top = stepsList.scrollTop;
    updateEditor();
    stepsList.scrollTop = top;
    const next = stepsList.children.item(focusIndex);
    const control = next?.querySelector(selector + ":not(:disabled)") || next?.querySelector("button:not(:disabled)");
    (control instanceof HTMLElement ? control : cancel).focus();
  });
  stepsList.addEventListener("change", (event) => {
    if (!draft || !(event.target instanceof HTMLSelectElement) || !event.target.matches("[data-rewrite-kind]")) return;
    const id = event.target.closest("li")?.dataset.rewriteStep;
    const index = draft.steps.findIndex((step) => step.id === id);
    const kind = event.target.value;
    if (index < 0 || !isStepKind(kind)) return;
    draft.steps[index].kind = kind;
    draft.error = "";
    const top = stepsList.scrollTop;
    updateEditor();
    stepsList.scrollTop = top;
    const control = stepsList.children.item(index)?.querySelector("[data-rewrite-kind]");
    if (control instanceof HTMLSelectElement) control.focus();
  });
  stepsList.addEventListener("input", (event) => {
    if (!draft || !(event.target instanceof HTMLTextAreaElement) || !event.target.matches("[data-rewrite-message]")) return;
    const id = event.target.closest("li")?.dataset.rewriteStep;
    const step = draft.steps.find((entry) => entry.id === id);
    if (!step || (step.kind !== "reword" && step.kind !== "squash")) return;
    step[step.kind] = event.target.value;
    draft.error = "";
    updateApply();
  });
  apply.addEventListener("click", () => {
    if (!draft) return;
    const count = draft.steps.length;
    const branch = "« " + (state.repo?.branch ?? "") + " »";
    const commits = String(count) + (count === 1 ? " commit" : " commits");
    const execution = " Les commits créés sont sans signature et les hooks Git ne s’exécutent pas. En cas de conflit, l’opération s’interrompt avant la mise à jour de la branche.";
    if (draft.kind === "cherry") {
      confirm("cherryPick", "Appliquer le cherry-pick ?",
        "Appliquer " + commits + " sur " + branch + " dans l’ordre affiché." + execution,
        { ids: draft.steps.map(({ id }) => id) });
    } else {
      const dropped = draft.steps.filter(({ kind }) => kind === "drop").length;
      const removal = dropped === count ? " Tous les commits de la plage seront retirés." :
        dropped ? " " + String(dropped) + (dropped === 1 ? " commit sera retiré." : " commits seront retirés.") : "";
      confirm("interactiveRebase", "Appliquer le rebase interactif ?",
        "Réécrire " + branch + " à partir de " + shortId(draft.onto) + " selon le plan de " + commits + "." + removal +
        " L’historique local change, y compris les commits de la plage déjà partagés." + execution,
        { base: draft.base, onto: draft.onto, steps: draft.steps.map(({ id, kind, reword, squash }) => ({
          id, kind, message: kind === "reword" ? reword : kind === "squash" && squash.trim() ? squash : null,
        })) });
    }
  });

  dialog.addEventListener("cancel", () => { pending = null; });
  dialog.querySelector("form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const request = pending;
    pending = null;
    dialog.close();
    if (!(event.submitter instanceof HTMLButtonElement) || event.submitter.value !== "apply" || !request || request.session !== state.session || busy() || unavailable()) return;
    void applyOperation(request.action, request.params).then((succeeded) => {
      if (succeeded || !draft) menuButton.focus({ preventScroll: true });
      else apply.focus({ preventScroll: true });
    }).catch((/** @type {unknown} */ failure) => { console.error(failure); });
  });
  dialog.addEventListener("close", () => {
    if (draft && !apply.disabled) apply.focus({ preventScroll: true });
    else menuButton.focus({ preventScroll: true });
  });

  return {
    refreshStatus, reset, selectCommit, updateControls,
    get editing() { return Boolean(draft); },
    /** @param {"cherry" | "interactive" | "drop" | "reword"} action @param {import("./rewrite-types.js").SelectedCommit} commit */
    startFromCommit(action, commit) {
      if (draft || busy() || unavailable()) return;
      if (action === "cherry") {
        start("cherry");
        selectCommit(commit);
      } else if (action === "interactive") start("rebase", commit.id);
      else start("rebase", commit.parents[0], action);
    },
    /** @param {string | null} baseId */
    startSquash: (baseId = null) => { start("squash", baseId); },
    /** @param {string} id */
    marker: (id) => markers.get(id),
    get choosing() { return draft?.kind === "cherry" || Boolean(draft?.picking); },
    get version() { return version; },
  };
}
