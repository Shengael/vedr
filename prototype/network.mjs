const operations = {
  clone: {
    title: "Cloner un dépôt",
    description: "Vedr ouvre le dépôt après l’avoir copié dans un nouveau dossier.",
    submit: "Cloner",
    progress: "Clonage en cours…",
  },
  push: {
    title: "Publier la branche courante",
    description: "Vérifiez la destination avant d’envoyer vos commits. Le push s’effectue sans forcer la mise à jour.",
    submit: "Confirmer le push",
    progress: "Push en cours…",
  },
  pull: {
    title: "Mettre à jour la branche courante",
    description: "Le pull avance la branche par fast-forward. Si les branches ont divergé, la branche locale reste en place.",
    submit: "Lancer le pull",
    progress: "Pull en cours…",
  },
};

/** @param {string} source */
function suggestedFolder(source) {
  let path = source.trim().replaceAll("\\", "/");
  if (/^(https?|ssh|file):\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return "";
    }
  } else {
    path = path.replace(/^[^/\s:]+:/, "");
  }
  return (path.replace(/\/+$/, "").split("/").at(-1) || "").replace(/\.git$/i, "");
}

/** @typedef {keyof typeof operations} NetworkOperation */
/** @typedef {import("./git-tools-types.js").GitToolsResults} GitToolsResults */
/**
 * @param {{
 *   $: import("./git-tools-types.js").Selector,
 *   invoke?: NonNullable<Window["__TAURI__"]>["core"]["invoke"],
 *   git: <K extends keyof GitToolsResults>(action: K, params?: Record<string, unknown>) => Promise<GitToolsResults[K]>,
 *   repo: () => import("./app-types.js").Repo | null,
 *   session: () => number | null,
 *   busy: () => boolean,
 *   onUpdate: () => void,
 *   onSuccess: (operation: NetworkOperation, result: import("./git-tools-types.js").RemoteChange) => void | Promise<void>,
 *   profiles?: Pick<ReturnType<typeof import("./profiles.mjs").createProfilesController>, "activeProfile" | "accounts" | "searchRemoteRepos">
 * }} controls
 */
export function createNetworkDialog({ $, invoke, git, repo, session, busy, onUpdate, onSuccess, profiles }) {
  /**
   * @template {keyof HTMLElementTagNameMap} Tag
   * @param {string} selector
   * @param {Tag} tag
   * @returns {HTMLElementTagNameMap[Tag]}
   */
  function required(selector, tag) {
    const element = $(selector);
    if (!(element instanceof HTMLElement) || element.localName !== tag) {
      throw new Error("Élément du formulaire réseau introuvable : " + selector);
    }
    return /** @type {HTMLElementTagNameMap[Tag]} */ (element);
  }

  const dialog = required("#network-dialog", "dialog");
  const form = required("#network-dialog form", "form");
  const source = required("#clone-source", "input");
  const parent = required("#clone-parent", "input");
  const name = required("#clone-name", "input");
  const remote = required("#network-remote", "select");
  const branch = required("#network-branch", "input");
  const url = required("#network-url", "code");
  const upstream = required("#push-set-upstream", "input");
  const submit = required("#network-submit", "button");
  const cancel = required("#network-cancel", "button");
  const chooseParent = required("#choose-clone-parent", "button");
  const errorNote = required("#network-error", "p");
  const progressNote = required("#network-progress", "p");
  const shallowCheck = required("#clone-shallow", "input");
  const depthInput = required("#clone-depth", "input");
  const sparseCheck = required("#clone-sparse", "input");
  const sparsePathsInput = required("#clone-sparse-paths", "input");
  const forgePicker = required("#clone-forge-picker", "div");
  const forgeAccountSelect = required("#clone-forge-account", "select");
  const forgeSearchInput = required("#clone-forge-search", "input");
  const forgeProtoSelect = required("#clone-forge-proto", "select");
  const forgeResults = required("#clone-forge-results", "div");
  let activeCloneProvider = "url";
  /** @type {number | undefined} */
  let forgeSearchTimer;
  /** @type {NetworkOperation | null} */
  let operation = null;
  /** @type {import("./git-tools-types.js").RemoteOptions | null} */
  let options = null;
  let working = false;
  let nameEdited = false;
  /** @type {HTMLElement | null} */
  let trigger = null;
  let opening = 0;
  /** @type {number | null} */
  let confirmedSession = null;

  /** @param {string} message */
  function showError(message) {
    errorNote.textContent = message;
    errorNote.hidden = !message;
  }

  function showProgress(message = "", cancellable = false) {
    working = Boolean(message);
    submit.setAttribute("aria-busy", String(working));
    progressNote.textContent = message;
    progressNote.hidden = !working;
    for (const control of [source, parent, name, remote, branch, upstream, chooseParent]) {
      control.disabled = working;
    }
    cancel.disabled = working && !cancellable;
    updateSubmit();
  }

  function updateSubmit() {
    const ready = operation === "clone"
      ? source.value.trim() && parent.value.trim() && name.value.trim()
      : remote.value && branch.value.trim() && url.textContent;
    submit.disabled = working || !ready;
  }

  function updateDestination() {
    required("#clone-target", "dl").hidden = !parent.value.trim() || !name.value.trim();
    const root = parent.value.trim().replace(/\/+$/, "");
    required("#clone-destination", "code").textContent = root + "/" + name.value.trim();
  }

  function updateCrossBranchWarning() {
    const warn = $("#network-cross-branch-warning");
    if (!(warn instanceof HTMLElement)) return;
    const localBranch = repo()?.branch || "";
    const targetBranch = branch.value.trim();
    const mismatch = operation === "push" && Boolean(localBranch) && Boolean(targetBranch) && targetBranch !== localBranch;
    warn.hidden = !mismatch;
    if (mismatch) {
      const msgEl = warn.querySelector("[data-cross-branch-text]");
      const useBtn = warn.querySelector("[data-use-local-branch]");
      if (msgEl) {
        msgEl.textContent = "Attention : vous publiez « " + localBranch + " » vers une branche distante différente (« " + targetBranch + " »).";
      }
      if (useBtn) {
        useBtn.textContent = "Utiliser « " + localBranch + " »";
      }
    }
  }

  function updateRemote() {
    if (!options) return;
    const selected = options.remotes.find(({ name }) => name === remote.value);
    const destination = selected?.[operation === "push" ? "pushUrl" : "fetchUrl"];
    url.textContent = destination || "";
    required("#network-target", "dl").hidden = !destination;
    branch.value = (selected?.name === options.remote ? options.branch : repo()?.branch) || "";
    upstream.checked = !options.hasUpstream;
    required("#push-upstream-label", "label").hidden = operation !== "push" || !destination;
    showError(destination ? "" : "Ce dépôt distant ne possède pas d’URL utilisable pour cette opération. Vérifiez sa configuration Git.");
    updateCrossBranchWarning();
    updateSubmit();
  }

  async function loadRemotes() {
    const current = repo();
    if (!current?.hasWorktree || !current.branch || !current.head) {
      showError("Cette opération nécessite une copie de travail et une branche courante avec au moins un commit.");
      return;
    }
    const request = opening;
    showProgress("Lecture des dépôts distants…", true);
    try {
      const result = await git("remoteOptions");
      if (request !== opening || !dialog.open) return;
      options = result;
      if (!options.remotes.length) {
        showError("Aucun dépôt distant configuré. Ajoutez-en un dans la configuration Git du dépôt.");
        return;
      }
      remote.replaceChildren(...options.remotes.map(({ name }) => new Option(name, name)));
      remote.value = options.remote || options.remotes[0].name;
      if (!remote.value) remote.selectedIndex = 0;
      required("#network-choices", "div").hidden = false;
      updateRemote();
    } catch (error) {
      if (request === opening && dialog.open) {
        showError("Impossible de lire les dépôts distants.\n" + (error instanceof Error ? error.message : String(error)));
      }
    } finally {
      if (request === opening && dialog.open) showProgress();
    }
  }

  /** @param {NetworkOperation} kind @param {EventTarget | null} button */
  function open(kind, button) {
    if (!invoke || busy() || dialog.open) return;
    opening++;
    operation = kind;
    confirmedSession = session();
    trigger = button instanceof HTMLElement ? button : null;
    options = null;
    nameEdited = false;
    form.reset();
    remote.replaceChildren();
    url.textContent = "";
    showError("");
    showProgress();
    const clone = kind === "clone";
    const current = repo();
    required("#clone-fields", "div").hidden = !clone;
    required("#remote-fields", "div").hidden = clone;
    required("#network-choices", "div").hidden = true;
    required("#network-target", "dl").hidden = true;
    required("#push-upstream-label", "label").hidden = true;
    const warn = $("#network-cross-branch-warning");
    if (warn instanceof HTMLElement) warn.hidden = true;
    required("#network-auth", "details").open = false;
    required("#network-repository", "code").textContent = current?.path || "";
    required("#network-local-branch", "code").textContent = current?.branch || "HEAD détachée";
    required("#network-url-label", "dt").textContent = kind === "push" ? "Destination du push" : "Source du pull";
    required("#network-title", "h2").textContent = operations[kind].title;
    required("#network-description", "p").textContent = operations[kind].description;
    submit.textContent = operations[kind].submit;
    updateDestination();
    if (clone) {
      activeCloneProvider = "url";
      syncCloneProviderUi();
      const defaultDir = profiles?.activeProfile()?.defaultCloneDir;
      if (defaultDir && !parent.value.trim()) {
        parent.value = defaultDir;
        updateDestination();
      }
      depthInput.disabled = true;
      sparsePathsInput.disabled = true;
    }
    dialog.showModal();
    if (clone) source.focus();
    else {
      cancel.focus();
      void loadRemotes();
    }
    onUpdate();
  }

  async function selectParent() {
    if (!invoke) return;
    showProgress("Sélection du dossier parent…");
    showError("");
    try {
      const path = await (/** @type {Promise<string | null>} */ (invoke("choose_clone_parent")));
      if (path) parent.value = path;
      updateDestination();
    } catch (error) {
      showError("Impossible de choisir le dossier parent.\n" + (error instanceof Error ? error.message : String(error)));
    } finally {
      showProgress();
      chooseParent.focus();
    }
  }

  form.addEventListener("submit", (event) => { void submitOperation(event); });

  /** @param {SubmitEvent} event */
  async function submitOperation(event) {
    event.preventDefault();
    if (!invoke || !operation || submit.disabled || event.submitter !== submit) return;
    const kind = operation;
    const clone = operation === "clone";
    const push = operation === "push";
    if (!clone && confirmedSession !== session()) {
      showError("Le dépôt courant a changé. Rouvrez ce formulaire pour vérifier la destination.");
      submit.disabled = true;
      return;
    }
    const sourceValue = source.value.trim();
    if (clone && /^(?:https?:\/\/[^/]*@|ssh:\/\/[^/]*:[^/]*@)/i.test(sourceValue)) {
      showError("Saisissez une URL sans identifiant HTTPS, mot de passe ni jeton.");
      source.focus();
      return;
    }
    const params = clone
      ? {
          source: sourceValue,
          parent: parent.value.trim(),
          name: name.value.trim(),
          ...(shallowCheck.checked ? { depth: Math.max(1, Number(depthInput.value) || 1) } : {}),
          ...(sparseCheck.checked
            ? {
                sparse: true,
                sparsePaths: sparsePathsInput.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              }
            : {}),
        }
      : { remote: remote.value, branch: branch.value.trim(), url: url.textContent, ...(push ? { setUpstream: upstream.checked } : {}) };
    showError("");
    showProgress(operations[operation].progress);
    /** @type {import("./git-tools-types.js").RemoteChange} */
    let result;
    try {
      result = clone
        ? { opened: await (/** @type {Promise<import("./app-types.js").Opened>} */ (invoke("clone_repository", params))), message: "Clonage terminé." }
        : await git(push ? "pushBranch" : "pullBranch", params);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      showError(msg);
      if (/auth|401|403|permission|denied|refus|accès|ssh|credential|token/i.test(msg)) {
        required("#network-auth", "details").open = true;
      }
      showProgress();
      cancel.focus();
      return;
    }
    try {
      await onSuccess(kind, result);
    } finally {
      showProgress();
      dialog.close();
    }
  }

  branch.addEventListener("keydown", (event) => {
    if (operation === "push" && event.key === "Enter") event.preventDefault();
  });
  for (const control of [source, parent, name, branch]) {
    control.addEventListener("input", () => {
      if (control === name) nameEdited = Boolean(name.value.trim());
      if (control === source && !nameEdited) name.value = suggestedFolder(source.value);
      if (control === branch) updateCrossBranchWarning();
      if (operation === "clone" || url.textContent) showError("");
      updateDestination();
      updateSubmit();
    });
  }
  remote.addEventListener("change", updateRemote);
  chooseParent.addEventListener("click", () => { void selectParent(); });
  cancel.addEventListener("click", () => { dialog.close(); });
  dialog.querySelector("[data-network-close]")?.addEventListener("click", () => { if (!cancel.disabled) dialog.close(); });
  dialog.querySelector("[data-use-local-branch]")?.addEventListener("click", () => {
    const localBranch = repo()?.branch;
    if (!localBranch) return;
    branch.value = localBranch;
    updateCrossBranchWarning();
    updateSubmit();
    branch.focus();
  });
  dialog.addEventListener("cancel", (event) => {
    if (cancel.disabled) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    form.reset();
    required("#clone-destination", "code").textContent = "";
    confirmedSession = null;
    onUpdate();
    if (trigger?.getClientRects().length) trigger.focus();
    else required("#open-repository", "button").focus();
  });
  function syncCloneProviderUi() {
    $("#clone-providers")?.querySelectorAll("[data-clone-provider]").forEach((btn) => {
      if (btn instanceof HTMLElement) btn.setAttribute("aria-selected", String(btn.dataset.cloneProvider === activeCloneProvider));
    });
    const isForge = activeCloneProvider !== "url";
    forgePicker.hidden = !isForge;
    if (!isForge) return;
    const matching = (profiles?.accounts() || []).filter((acc) => acc.provider === activeCloneProvider);
    forgeAccountSelect.replaceChildren(
      ...matching.map((acc) => new Option(acc.name + " (" + acc.baseUrl + ")", acc.id))
    );
    if (!matching.length) {
      forgeResults.innerHTML =
        '<p class="network-hint">Aucun compte ' +
        activeCloneProvider.toUpperCase() +
        " configuré. Ajoutez-le via le sélecteur de profil en haut à droite.</p>";
      return;
    }
    void loadForgeRepos();
  }

  async function loadForgeRepos() {
    if (!profiles || !forgeAccountSelect.value) return;
    forgeResults.innerHTML = '<p class="network-hint">Recherche sur la forge…</p>';
    try {
      const repos = await profiles.searchRemoteRepos(forgeAccountSelect.value, forgeSearchInput.value);
      if (!repos?.length) {
        forgeResults.innerHTML = '<p class="network-hint">Aucun dépôt trouvé.</p>';
        return;
      }
      forgeResults.innerHTML = repos
        .map((r) => {
          const cloneUrl = forgeProtoSelect.value === "ssh" ? r.sshUrl : r.httpsUrl;
          return (
            '<button type="button" class="forge-repo-item" data-forge-url="' +
            cloneUrl.replace(/"/g, "&quot;") +
            '" data-forge-name="' +
            r.name.replace(/"/g, "&quot;") +
            '"><strong>' +
            r.fullPath.replace(/</g, "&lt;") +
            "</strong>" +
            (r.description ? "<small>" + r.description.replace(/</g, "&lt;") + "</small>" : "") +
            "</button>"
          );
        })
        .join("");
    } catch (err) {
      forgeResults.innerHTML = '<p class="dialog-error">' + String(err).replace(/</g, "&lt;") + "</p>";
    }
  }

  $("#clone-providers")?.addEventListener("click", (event) => {
    const btn = event.target instanceof Element ? event.target.closest("[data-clone-provider]") : null;
    if (!(btn instanceof HTMLElement) || !btn.dataset.cloneProvider) return;
    activeCloneProvider = btn.dataset.cloneProvider;
    syncCloneProviderUi();
  });
  forgeAccountSelect.addEventListener("change", () => { void loadForgeRepos(); });
  forgeProtoSelect.addEventListener("change", () => { void loadForgeRepos(); });
  forgeSearchInput.addEventListener("input", () => {
    clearTimeout(forgeSearchTimer);
    forgeSearchTimer = setTimeout(() => { void loadForgeRepos(); }, 220);
  });
  forgeResults.addEventListener("click", (event) => {
    const item = event.target instanceof Element ? event.target.closest("[data-forge-url]") : null;
    if (!(item instanceof HTMLElement) || !item.dataset.forgeUrl) return;
    source.value = item.dataset.forgeUrl;
    if (!nameEdited) name.value = item.dataset.forgeName || suggestedFolder(source.value);
    updateDestination();
    updateSubmit();
  });
  shallowCheck.addEventListener("change", () => {
    depthInput.disabled = !shallowCheck.checked;
  });
  sparseCheck.addEventListener("change", () => {
    sparsePathsInput.disabled = !sparseCheck.checked;
  });

  /** @param {EventTarget | null} [btn] */
  function openClone(btn = null) {
    open("clone", btn);
  }

  return { open, openClone, dialog };
}
