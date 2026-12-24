(async () => {
  const wait = async (check, label) => {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const notice = document.querySelector("#notice:not([hidden])")?.textContent || "";
    const inspection = document.querySelector("#inspector:not([hidden])")?.textContent?.slice(0, 400) || "";
    throw Error([label, notice, inspection].filter(Boolean).join(" · "));
  };
  const button = (selector) => document.querySelector(selector);
  const row = (fragment) => [...document.querySelectorAll("[data-commit]")].find((item) => item.textContent.includes(fragment));
  const report = (error) => window.__TAURI__.core.invoke("native_smoke_report", { error });
  const capture = async (state) => {
    if (window.__VEDR_NATIVE_CAPTURE__) {
      await document.fonts.ready;
      await Promise.race([
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        new Promise((resolve) => setTimeout(resolve, 300)),
      ]);
    }
    await window.__TAURI__.core.invoke("native_smoke_capture", { state });
  };
  try {
    await wait(() => button("#repo-name")?.textContent === "transit-api", "Ouverture native du dépôt");
    await wait(() => row("Ajuste la durée") && row("v1.8.0") && button(".merge-node"), "Graphe natif");
    await capture("graphe");
    button("#settings-btn").click();
    await wait(() => button('[data-settings-nav="ui"]'), "Préférences natives");
    button('[data-settings-nav="updates"]').click();
    const status = await window.__TAURI__.core.invoke("update_status");
    if (status.enabled || !status.version) throw Error("Installation interdite dans la version de test");
    await wait(() => button(".settings-section h3")?.textContent === "Vedr " + status.version &&
      !button("#update-install"), "Version installée et isolation des mises à jour");
    button('[data-settings-nav="ui"]').click();
    await wait(() => button("#theme-picker"), "Sélecteur de thème");
    for (const id of ["ocean-light", "vedr"]) {
      button(id === "vedr" ? "[data-family=vedr]" : "[data-family=ocean]").click();
      button(id === "vedr" ? "[data-scheme=dark]" : "[data-scheme=light]").click();
      await wait(() => document.documentElement.dataset.theme === id &&
        getComputedStyle(document.documentElement).colorScheme === (id === "vedr" ? "dark" : "light"), "Palette " + id);
      await capture("preferences-" + id);
    }
    await wait(() => button("#settings-feedback")?.textContent.includes("enregistrées"), "Sauvegarde du thème");
    button("#settings-exit").click();
    await wait(() => !button("#repository-view").hidden, "Retour au graphe");
    const remoteMain = (action) => button('[data-branch-key="remote:origin/main"][data-branch-action="' + action + '"]');
    remoteMain("pin").click();
    await wait(() => button("#pinned")?.textContent.includes("origin/main épinglée") &&
      remoteMain("pin").getAttribute("aria-pressed") === "true", "Épingle d’une branche distante");
    remoteMain("solo").click();
    await wait(() => button("#filter-button").textContent.includes("Solo · origin/main") &&
      row("v1.8.0") && !row("Ajuste la durée"), "Solo garde les ancêtres de la branche distante");
    button("#columns-button").click();
    button('[data-column="sha"]').click();
    await wait(() => getComputedStyle(button(".commit .col-sha")).display === "none", "Masquer la colonne SHA");
    await capture("solo-colonnes");
    button("#reset-columns").click();
    await wait(() => getComputedStyle(button(".commit .col-sha")).display !== "none", "Rétablir les colonnes");
    button("#leave-solo").click();
    await wait(() => button("#filter-button").textContent.includes("Toutes les références") &&
      row("Ajuste la durée"), "Quitter Solo rétablit les autres branches");
    remoteMain("pin").click();
    await wait(() => remoteMain("pin").getAttribute("aria-pressed") === "false", "Retirer l’épingle distante");
    row("v1.8.0").click();
    button("#compare-button").click();
    row("Ajuste la durée").click();
    await wait(() => button(".diff-row.add")?.textContent.includes("30"), "Diff réel via IPC");
    await capture("comparaison");
    [...document.querySelectorAll("[data-file]")].find((item) => item.textContent.includes("session.test.ts")).click();
    button("[data-tab=Historique]").click();
    await wait(() => button("[data-trace]")?.textContent.includes("Ajoute un test"), "Historique réel via IPC");
    button("[data-trace]").click();
    await wait(() => button(".is-selected")?.textContent.includes("Ajoute un test"), "Navigation vers le commit source");
    await capture("historique");
    button("[data-action=back]").click();
    await wait(() => button(".file-heading")?.textContent.includes("session.test.ts") && button(".endpoints"), "Retour à A/B");
    button("#fetch-repository").click();
    await wait(() => button("#notice")?.textContent.includes("Fetch terminé") &&
      button('[data-local-branch="fix/session-timeout"] [data-tracking="behind"]')?.textContent === "4" &&
      button(".endpoints"), "Fetch natif avec recalcul des écarts et comparaison conservée");
    const branch = button('[data-reference="main"]');
    branch.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    await wait(() => button('#branch-label span')?.textContent === "main" &&
      button('[data-reference="main"]')?.getAttribute("aria-current") === "true", "Checkout de la branche locale");
    await capture("branches");
    await wait(() => button('[data-commit="wip"]'), "Présence du WIP");
    const wip = button('[data-commit="wip"]');
    if (!wip.parentElement.nextElementSibling.querySelector('.head [class="ref-name"]')?.textContent.includes("main")) {
      throw Error("Le WIP doit précéder HEAD");
    }
    wip.click();
    await wait(() => button('[data-area="untracked"] [data-file]'), "Fichier non suivi présent");
    button('[data-area="untracked"] [data-file]').click();
    await wait(() => button('[data-area="untracked"] .file-name')?.textContent === "notes-wip.txt" &&
      button(".diff-row.add")?.textContent.includes("Brouillon WKWebView"), "Diff du WIP via IPC natif");
    await capture("wip");
    button("#compare-button").click();
    row("v1.8.0").click();
    await wait(() => button('.endpoint-link[data-jump="wip"] code')?.textContent === "WIP" &&
      !button(".inspect-note[role=status]"), "Comparaison du WIP avec un commit ancien");
    button("[data-action=swap]").click();
    await wait(() => button(".endpoint-link:last-child code")?.textContent === "WIP" &&
      !button(".inspect-note[role=status]") && !button(".inspect-note[role=alert]"), "Inversion de la comparaison WIP");
    wip.click();
    await wait(() => button('[data-action="restore-file"]:enabled'), "Restauration disponible dans le WIP");
    button('[data-action="restore-file"]').click();
    await wait(() => button("#restore-dialog")?.open, "Confirmation native WebKit");
    if (document.activeElement?.value !== "cancel") throw Error("Le focus doit être sur Annuler");
    button('#restore-dialog [value="cancel"]').click();
    await wait(() => !button("#restore-dialog").open, "Annuler la restauration");
    button('[data-action="discard-tracked"]').click();
    await wait(() => button("#restore-dialog").open, "Confirmation de la poubelle");
    await capture("restauration");
    button("#confirm-restore").click();
    await wait(() => button("#notice").textContent.includes("Modifications suivies annulées.") &&
      !button('[data-action="discard-tracked"]') && button('[data-area="untracked"] [data-file]'), "Valider la poubelle via IPC");
    await wait(() => button('[data-stash-ref="stash@{0}"]'), "Liste native des stashs");
    button('[data-stash-ref="stash@{0}"]').click();
    await wait(() => button(".commit-title")?.textContent.includes("Stash natif Vedr") &&
      [...document.querySelectorAll(".diff-row.add")].some((row) => row.textContent.includes("transit-api-stash")), "Diff du stash via IPC natif");
    await capture("stash");
    button('[data-action="restore-file"]').click();
    await wait(() => button("#restore-dialog")?.open &&
      button("#restore-title").textContent.includes("stash@{0}"), "Confirmation de la restauration du stash");
    button("#confirm-restore").click();
    await wait(() => button("#notice").textContent.includes("Fichier restauré depuis le stash") &&
      button('[data-stash-ref="stash@{0}"]')?.getAttribute("aria-pressed") === "true", "Restauration et stash conservé");
    button('[data-commit="wip"]').click();
    await wait(() => button('[data-action="create-stash"]:enabled'), "Création autorisée dans le WIP");
    button('[data-action="create-stash"]').click();
    await wait(() => button("#restore-dialog").open && !button("#stash-untracked").disabled, "Choix des fichiers non suivis");
    button("#stash-message").value = "Stash créé depuis le WIP";
    button("#stash-untracked").click();
    await capture("creation-stash");
    button("#confirm-restore").click();
    await wait(() => button("#stash-count")?.textContent === "2" && !button('[data-commit="wip"]'), "Stash créé et WIP vidé");
    button('[data-stash-ref="stash@{0}"]').click();
    await wait(() => button('[data-action="apply-stash"]:enabled'), "Réapplication disponible dans l’inspecteur");
    button('[data-action="apply-stash"]').click();
    await wait(() => button("#restore-dialog").open && button("#restore-title").textContent.includes("Réappliquer"), "Confirmation de la réapplication");
    button("#confirm-restore").click();
    await wait(() => button("#notice").textContent.includes("Stash réappliqué et conservé.") &&
      button('[data-commit="wip"]') && button("#stash-count").textContent === "2", "Réapplication via IPC et stash conservé");
    button('[data-commit="wip"]').click();
    await wait(() => button('[data-action="create-stash"]:enabled'), "Préparer un stash pour Pop");
    button('[data-action="create-stash"]').click();
    button("#stash-message").value = "Stash à réappliquer puis supprimer";
    button("#stash-untracked").click();
    button("#confirm-restore").click();
    await wait(() => button("#stash-count").textContent === "3" && !button('[data-commit="wip"]'), "Nouveau stash et WIP propre");
    button('[data-stash-ref="stash@{1}"]').click();
    await wait(() => button('[data-action="drop-stash"]:enabled'), "Suppression disponible");
    button('[data-action="drop-stash"]').click();
    await wait(() => button("#restore-title").textContent.includes("Supprimer stash@{1}"), "Confirmation de la suppression");
    button('#restore-dialog [value="cancel"]').click();
    if (button("#stash-count").textContent !== "3") throw Error("Annuler doit préserver les stashs");
    button('[data-action="drop-stash"]').click();
    button("#confirm-restore").click();
    await wait(() => button("#stash-count").textContent === "2" &&
      button("#notice").textContent.includes("Stash supprimé."), "Suppression du seul stash sélectionné");
    button('[data-stash-ref="stash@{0}"]').click();
    await wait(() => button('[data-action="pop-stash"]:enabled'), "Pop disponible");
    button('[data-action="pop-stash"]').click();
    await wait(() => button("#restore-title").textContent.includes("Pop sur stash@{0}"), "Confirmation du Pop");
    await capture("pop-stash");
    button("#confirm-restore").click();
    await wait(() => button("#notice").textContent.includes("Stash réappliqué puis supprimé.") &&
      button('[data-commit="wip"]') && button("#stash-count").textContent === "1", "Pop via IPC et suppression du seul stash réappliqué");
    button('[data-commit="wip"]').click();
    const stageAction = () => button('[data-action="index-file"]:enabled');
    await wait(() => stageAction()?.textContent === "Indexer" &&
      button('[data-area="unstaged"] .file-name')?.textContent === "package.json", "Indexation disponible");
    stageAction().click();
    await wait(() => stageAction()?.textContent === "Désindexer", "Indexation via IPC");
    stageAction().click();
    await wait(() => stageAction()?.textContent === "Indexer" &&
      !button('[data-action="create-commit"]'), "Désindexation du fichier via IPC");
    const blockAction = () => button('[data-action="index-selection"]:not([data-line])');
    await wait(() => blockAction()?.textContent === "Indexer le bloc", "Indexation d’un bloc disponible");
    await capture("indexation-partielle");
    blockAction().click();
    await wait(() => blockAction()?.textContent === "Désindexer le bloc", "Indexation du bloc via IPC");
    blockAction().click();
    await wait(() => blockAction()?.textContent === "Indexer le bloc" &&
      !button('[data-action="create-commit"]'), "Désindexation du bloc via IPC");
    blockAction().click();
    await wait(() => blockAction()?.textContent === "Désindexer le bloc", "Bloc à nouveau indexé");
    const draftLine = [...document.querySelectorAll(".diff-row.add")].find((row) => row.textContent.includes('"brouillon"'));
    draftLine.querySelector('[data-action="index-selection"][data-line]').click();
    await wait(() => blockAction()?.textContent === "Désindexer le bloc" &&
      button('[data-area="unstaged"] .file-name')?.textContent === "package.json" &&
      button('[data-action="create-commit"]:enabled'), "Désindexation d’une ligne et commit partiel disponibles");
    button('[data-action="create-commit"]').click();
    await wait(() => button("#restore-dialog").open && document.activeElement?.id === "commit-message", "Message de commit");
    button("#commit-message").value = "Commit natif Vedr";
    button("#commit-message").dispatchEvent(new Event("input", { bubbles: true }));
    await capture("creation-commit");
    button("#confirm-restore").click();
    await wait(() => button("#notice").textContent.includes("Commit créé") &&
      button(".is-selected")?.textContent.includes("Commit natif Vedr"), "Nouveau commit visible dans le graphe");
    const dragBar = button("#tab-bar");
    if (dragBar?.getAttribute("data-tauri-drag-region") !== "deep") {
      throw Error("La barre supérieure doit autoriser le déplacement et le double-clic");
    }
    await window.__TAURI_INTERNALS__.invoke("plugin:window|is_maximized");
    await window.__TAURI_INTERNALS__.invoke("plugin:window|internal_toggle_maximize");
    await window.__TAURI_INTERNALS__.invoke("plugin:window|internal_toggle_maximize");
    await report(null);
  } catch (error) {
    await report(String(error));
  }
})();
