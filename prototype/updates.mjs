/**
 * @param {import("./forge-contracts.js").Invoke | undefined} invoke
 * @param {(value: unknown) => string} esc
 * @param {() => void} redraw
 */
export function updatePanel(invoke, esc, redraw) {
  /** @type {import("./forge-contracts.js").UpdateStatus | null} */
  let build = null;
  /** @type {string[]} */
  let versions = [];
  let nightly = false;
  let selected = "";
  let busy = "";
  let error = "";
  let page = 0;
  let more = false;

  function choices() {
    return versions.filter(version => version.includes("-nightly.") === nightly);
  }

  async function check(older = false) {
    if (!invoke || busy) return;
    busy = "Recherche des versions…";
    error = "";
    redraw();
    try {
      if (!build) {
        /** @type {import("./forge-contracts.js").UpdateStatus} */
        const status = await invoke("update_status", {});
        build = status;
        nightly = build.version.includes("-nightly.");
      }
      if (!build.enabled) return;
      const next = older ? page + 1 : 1;
      /** @type {import("./forge-contracts.js").UpdateCatalog} */
      const result = await invoke("list_updates", { page: next });
      versions = [...new Set([...(older ? versions : []), ...result.versions])]
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      page = next;
      more = result.more;
      if (!older || !selected) selected = choices()[0] ?? "";
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = "";
      redraw();
    }
  }

  /** @param {HTMLSelectElement} field */
  function change(field) {
    if (busy) return;
    if (field.id === "update-channel") {
      nightly = field.value === "nightly";
      selected = choices()[0] ?? "";
    } else if (field.id === "update-version") {
      selected = field.value;
    } else return;
    error = "";
    redraw();
    document.getElementById(field.id)?.focus();
  }

  async function notes() {
    if (!invoke || !choices().includes(selected)) return;
    const url = "https://github.com/Shengael/vedr/releases/tag/v" + encodeURIComponent(selected);
    try {
      await invoke("launchpad_request", { request: { action: "openExternalUrl", url } });
    } catch (reason) {
      error = String(reason);
      redraw();
    }
  }

  async function install() {
    if (!invoke || busy || !build?.enabled || selected === build.version || !choices().includes(selected)) return;
    busy = "Confirmation, téléchargement et vérification de la signature…";
    error = "";
    redraw();
    try {
      await invoke("install_update", { version: selected });
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = "";
      redraw();
    }
  }

  function html() {
    const disabled = busy ? " disabled" : "";
    const options = choices().map((version, index) =>
      '<option value="' + esc(version) + '"' + (version === selected ? " selected" : "") + ">" +
      esc(version) + (index === 0 ? " · dernière" : "") + (version === build?.version ? " · installée" : "") + "</option>"
    ).join("");
    return '<section class="settings-section"><h1>Mises à jour</h1>' +
      (build ? '<div class="settings-card"><h3>Vedr ' + esc(build.version) + '</h3><span class="settings-lead">Version installée · ' +
        (build.version.includes("-nightly.") ? "Nightly" : "Stable") + "</span></div>" : "") +
      (build && !build.enabled ? '<p class="settings-lead">Les mises à jour intégrées nécessitent une installation officielle de Vedr.</p>' :
        '<div class="settings-form-rows">' +
        '<div class="settings-row"><label for="update-channel">Canal</label><div class="settings-control">' +
        '<select id="update-channel"' + disabled + '><option value="stable">Stable</option><option value="nightly"' +
        (nightly ? " selected" : "") + '>Nightly</option></select><small>' +
        (nightly ? "Versions de développement quotidiennes, potentiellement instables." : "Versions stables publiées.") +
        '</small></div></div><div class="settings-row"><label for="update-version">Version</label><div class="settings-control">' +
        '<select id="update-version"' + (options ? disabled : " disabled") + '>' +
        (options || "<option>Aucune version chargée</option>") + '</select>' +
        (selected && selected === build?.version ? "<small>Cette version est déjà installée.</small>" : "") +
        '</div></div></div><div class="settings-bar">' +
        '<button type="button" class="button" id="update-check"' + disabled + '>Vérifier</button>' +
        (more ? '<button type="button" class="button" id="update-older"' + disabled + '>Versions précédentes</button>' : "") +
        (selected ? '<button type="button" class="button" id="update-notes"' + disabled + '>Notes de version ↗</button>' : "") +
        '<button type="button" class="button compare-button" id="update-install"' +
        (!selected || selected === build?.version ? " disabled" : disabled) + '>Installer et redémarrer…</button></div>') +
      '<p role="status" class="' + (error ? "settings-feedback is-error" : "settings-lead") + '">' +
      esc(error || busy || (page && !options ? "Aucune version de ce canal dans les publications chargées." : "")) + "</p></section>";
  }

  return { html, check, change, notes, install };
}
