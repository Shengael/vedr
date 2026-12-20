import { formText } from "./form-text.mjs";
// Profiles (Affluences / Shengael), Git identity guardrail (~/.gitconfig + includeIf),
// Forge accounts (GitLab / GitHub via macOS Keychain), and SSH multi-account assistant.

/** @param {import("./forge-contracts.js").ProfilesControls} options */
export function createProfilesController({
  $,
  esc,
  icon,
  invoke,
  onProfileChanged,
  onOpenSettings,
  onOpenNewWorkspace,
  onStatus,
  getRepoPath,
}) {
  const slotElement = $("#profile-slot");
  const slot = slotElement instanceof HTMLElement ? slotElement : null;
  const dialogElement = $("#profiles-dialog");
  const dialog = dialogElement instanceof HTMLDialogElement ? dialogElement : null;
  /** @type {import("./forge-contracts.js").ProfilesState} */
  let state = { activeProfileId: "affluences", profiles: [], accounts: [] };
  let activeTab = "profiles"; // "profiles" | "accounts" | "ssh"
  let menuOpen = false;
  /** @type {import("./forge-contracts.js").DiscoveredIdentity[]} */
  let discovered = [];
  /** @type {import("./forge-contracts.js").ConfigPreview | null} */
  let includePreview = null;
  /** @type {import("./forge-contracts.js").ConfigPreview | null} */
  let sshPreview = null;
  /** @type {import("./forge-contracts.js").IdentityCheck | null} */
  let lastIdentityCheck = null;

  /**
   * @template {keyof import("./forge-contracts.js").ProfileResponses} Action
   * @param {Action} action
   * @param {Record<string, unknown>} params
   * @returns {Promise<import("./forge-contracts.js").ProfileResponses[Action] | null>}
   */
  async function call(action, params = {}) {
    if (!invoke) return null;
    return invoke("profile_request", { request: { action, ...params } });
  }

  function activeProfile() {
    return state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles.at(0) || null;
  }

  async function load() {
    if (!invoke) return;
    try {
      const data = await call("getState");
      if (data) {
        state = data;
        renderSwitcher();
        window.__vedrActiveProfileId = () => state.activeProfileId;
      }
    } catch (error) {
      onStatus?.("Profils indisponibles : " + String(error));
    }
  }

  function renderSwitcher() {
    if (!slot) return;
    const current = activeProfile();
    const label = current?.name || "Profil";
    const color = current?.color || "#2DD4BF";
    const items = state.profiles
      .map(
        (p) =>
          '<button type="button" data-select-profile="' +
          esc(p.id) +
          '" aria-pressed="' +
          String(p.id === state.activeProfileId) +
          '"><span class="profile-dot" style="background:' +
          esc(p.color || "#2DD4BF") +
          '"></span><span>' +
          esc(p.name) +
          "</span>" +
          (p.gitEmail ? '<small class="muted">' + esc(p.gitEmail) + "</small>" : "") +
          (p.id === state.activeProfileId ? '<span class="profile-active-check" aria-hidden="true">✓</span>' : "") +
          "</button>"
      )
      .join("");
    slot.innerHTML =
      '<div class="profile-menu-wrap">' +
      '<button type="button" id="profile-switcher-btn" class="profile-switcher-btn" aria-haspopup="menu" aria-expanded="' +
      String(menuOpen) +
      '" title="Changer de profil (Pro / Perso)">' +
      '<span class="profile-dot" style="background:' +
      esc(color) +
      '"></span><span>' +
      esc(label) +
      "</span>" +
      icon("chev", true) +
      "</button>" +
      '<div id="profile-dropdown" class="filter-options profile-dropdown" role="menu"' +
      (menuOpen ? "" : " hidden") +
      ">" +
      '<div class="dropdown-section-label">Profils</div>' +
      items +
      "<hr>" +
      '<button type="button" role="menuitem" data-open-settings="general">Préférences… <small class="muted">⌘ ,</small></button>' +
      '<button type="button" role="menuitem" data-open-settings="profiles">Gérer profils &amp; identités…</button>' +
      '<button type="button" role="menuitem" data-open-settings="integrations">Intégrations GitLab / GitHub…</button>' +
      '<button type="button" role="menuitem" data-open-settings="ssh">Assistant SSH…</button>' +
      "</div></div>";
    if (menuOpen) {
      const btn = slot.querySelector("#profile-switcher-btn");
      const dd = slot.querySelector("#profile-dropdown");
      if (btn && dd instanceof HTMLElement) {
        const rect = btn.getBoundingClientRect();
        dd.style.top = String(Math.round(rect.bottom + 5)) + "px";
        dd.style.right = String(Math.max(8, Math.round(window.innerWidth - rect.right))) + "px";
      }
    }
  }

  /** @param {string | undefined} id */
  async function switchProfile(id) {
    menuOpen = false;
    const updated = await call("setActiveProfile", { id });
    if (updated) {
      state = updated;
      renderSwitcher();
      onProfileChanged?.(activeProfile());
      const repoPath = getRepoPath?.();
      if (repoPath) await checkIdentityForRepo(repoPath);
      onStatus?.("Profil actif : " + (activeProfile()?.name || id || ""));
    }
  }

  /** @param {string | null | undefined} repoPath */
  async function checkIdentityForRepo(repoPath) {
    if (!invoke || !repoPath) {
      lastIdentityCheck = null;
      renderIdentityGuard();
      return null;
    }
    try {
      const check = await call("checkRepoIdentity", {
        repoPath,
        profileId: state.activeProfileId,
      });
      lastIdentityCheck = check;
      renderIdentityGuard();
      return check;
    } catch {
      lastIdentityCheck = null;
      renderIdentityGuard();
      return null;
    }
  }

  function renderIdentityGuard() {
    const bannerElement = $("#identity-guard-banner");
  const banner = bannerElement instanceof HTMLElement ? bannerElement : null;
    if (!banner) return;
    if (!lastIdentityCheck || lastIdentityCheck.matches || !lastIdentityCheck.expectedEmail) {
      banner.hidden = true;
      banner.innerHTML = "";
      return;
    }
    banner.hidden = false;
    banner.innerHTML =
      '<div class="identity-guard-text">' +
      "<strong>Identité Git différente du profil « " +
      esc(lastIdentityCheck.expectedProfileName || "") +
      " »</strong>" +
      "<span>" +
      esc(lastIdentityCheck.reason || "") +
      "</span></div>" +
      '<div class="identity-guard-actions">' +
      '<button type="button" class="button" data-identity-apply="repo">Appliquer au dépôt</button>' +
      '<button type="button" class="button" data-identity-apply="includeif">Créer règle includeIf</button>' +
      "</div>";
  }

  async function openModal(tab = "profiles") {
    menuOpen = false;
    renderSwitcher();
    activeTab = tab;
    includePreview = null;
    sshPreview = null;
    if (tab === "profiles") {
      discovered = (await call("discoverIdentities").catch(() => [])) || [];
    }
    renderModal();
    if (dialog && !dialog.open) dialog.showModal();
  }

  function renderModal() {
    if (!dialog) return;
    const current = activeProfile() || {
      id: "",
      name: "",
      color: "#2DD4BF",
      gitName: "",
      gitEmail: "",
      signingKey: "",
      defaultCloneDir: "",
      folderPatterns: [],
      remotePatterns: [],
    };
    const tabsHtml =
      '<div class="segmented" role="tablist" aria-label="Sections profils">' +
      [
        ["profiles", "Profils & Identités"],
        ["accounts", "GitLab / GitHub (Trousseau)"],
        ["ssh", "Assistant SSH"],
      ]
        .map(
          ([id, label]) =>
            '<button type="button" role="tab" data-pm-tab="' +
            id +
            '" aria-selected="' +
            String(activeTab === id) +
            '">' +
            label +
            "</button>"
        )
        .join("") +
      "</div>";

    let body;
    if (activeTab === "profiles") {
      const profilePills = state.profiles
        .map(
          (p) =>
            '<button type="button" class="button" data-pm-select-profile="' +
            esc(p.id) +
            '" aria-pressed="' +
            String(p.id === current.id) +
            '"><span class="profile-dot" style="background:' +
            esc(p.color) +
            '"></span>' +
            esc(p.name) +
            "</button>"
        )
        .join("");
      const discoveredHtml = discovered.length
        ? '<div class="pm-discovered"><h4>Identités détectées dans ~/.gitconfig</h4>' +
          discovered
            .map(
              (d) =>
                '<div class="pm-disc-row"><span><strong>' +
                esc(d.name || "—") +
                "</strong> &lt;" +
                esc(d.email || "—") +
                "&gt;</span><small>" +
                esc(d.gitdir ? "includeIf " + d.gitdir : "Global") +
                "</small></div>"
            )
            .join("") +
          "</div>"
        : "";
      const previewHtml = includePreview
        ? '<div class="pm-preview"><strong>Aperçu ' +
          esc(includePreview.targetFile) +
          "</strong><pre>" +
          esc(includePreview.addedSnippet) +
          "</pre>" +
          (includePreview.auxiliaryContent
            ? "<strong>Fichier " +
              esc(includePreview.auxiliaryFile) +
              "</strong><pre>" +
              esc(includePreview.auxiliaryContent) +
              "</pre>"
            : "") +
          '<button type="button" class="button compare-button" data-pm-write-includeif>Confirmer l’écriture includeIf</button></div>'
        : "";
      body =
        '<div class="pm-profile-pills">' +
        profilePills +
        '<button type="button" class="button" data-pm-new-profile>+ Nouveau profil</button></div>' +
        '<form id="pm-profile-form" class="pm-form">' +
        '<input type="hidden" name="id" value="' +
        esc(current.id) +
        '">' +
        '<div class="pm-grid">' +
        '<label>Nom du profil<input name="name" value="' +
        esc(current.name) +
        '" required></label>' +
        '<label>Couleur<span class="color-field-wrap"><input type="color" class="color-swatch-input" value="' +
        esc(/^#[0-9a-f]{6}$/i.test(current.color || "") ? current.color : "#2DD4BF") +
        '" aria-label="Choisir une couleur"><input name="color" value="' +
        esc(current.color || "#2DD4BF") +
        '"></span></label>' +
        '<label>Git user.name<input name="gitName" value="' +
        esc(current.gitName || "") +
        '" placeholder="Prénom Nom"></label>' +
        '<label>Git user.email<input name="gitEmail" value="' +
        esc(current.gitEmail || "") +
        '" placeholder="moi@affluences.com"></label>' +
        '<label>Clé de signature (optionnel)<input name="signingKey" value="' +
        esc(current.signingKey || "") +
        '"></label>' +
        '<label>Dossier de clonage par défaut<input name="defaultCloneDir" value="' +
        esc(current.defaultCloneDir || "") +
        '" placeholder="/Users/moi/Documents/work"></label>' +
        '<label>Motifs de dossiers (virgules)<input name="folderPatterns" value="' +
        esc(current.folderPatterns.join(", ")) +
        '" placeholder="work, affluences"></label>' +
        '<label>Motifs de remotes (virgules)<input name="remotePatterns" value="' +
        esc(current.remotePatterns.join(", ")) +
        '" placeholder="gitlab.com/affluences"></label>' +
        "</div>" +
        '<div class="pm-form-actions">' +
        '<button type="submit" class="button compare-button">Enregistrer le profil</button>' +
        '<button type="button" class="button" data-pm-preview-includeif>Aperçu règle includeIf</button>' +
        (state.profiles.length > 1
          ? '<button type="button" class="button danger" data-pm-delete-profile="' +
            esc(current.id) +
            '">Supprimer</button>'
          : "") +
        "</div>" +
        "</form>" +
        previewHtml +
        discoveredHtml;
    } else if (activeTab === "accounts") {
      const listHtml = state.accounts.length
        ? state.accounts
            .map(
              (acc) =>
                '<div class="pm-account-row">' +
                '<div><strong>' +
                esc(acc.name) +
                '</strong> <span class="tab-badge">' +
                esc(acc.provider.toUpperCase()) +
                "</span>" +
                '<div class="muted">' +
                esc(acc.baseUrl) +
                (acc.username ? " · @" + esc(acc.username) : "") +
                (acc.hasToken ? " · Trousseau macOS ✓" : " · Sans jeton") +
                "</div></div>" +
                '<div class="pm-account-actions">' +
                '<button type="button" class="button" data-pm-test-account="' +
                esc(acc.id) +
                '">Tester</button>' +
                '<button type="button" class="button danger" data-pm-delete-account="' +
                esc(acc.id) +
                '">Supprimer</button>' +
                "</div></div>"
            )
            .join("")
        : '<p class="dialog-hint">Aucun compte GitLab ou GitHub connecté. Les jetons sont stockés exclusivement dans le Trousseau macOS.</p>';
      body =
        '<div class="pm-accounts-list">' +
        listHtml +
        "</div>" +
        '<form id="pm-account-form" class="pm-form">' +
        "<h4>Connecter un compte GitLab / GitHub</h4>" +
        '<div class="pm-grid">' +
        '<label>Provider<select name="provider"><option value="gitlab">GitLab (REST v4)</option><option value="github">GitHub (REST v3)</option></select></label>' +
        '<label>Nom du compte<input name="name" placeholder="Affluences GitLab" required></label>' +
        '<label>URL de l’instance<input name="baseUrl" value="https://gitlab.com" required></label>' +
        '<label>Profil associé<select name="profileId">' +
        state.profiles
          .map(
            (p) =>
              '<option value="' +
              esc(p.id) +
              '"' +
              (p.id === state.activeProfileId ? " selected" : "") +
              ">" +
              esc(p.name) +
              "</option>"
          )
          .join("") +
        "</select></label>" +
        '<label style="grid-column:1/-1">Jeton d’accès personnel (stocké dans le Trousseau macOS)<input name="token" type="password" placeholder="glpat-... ou ghp_..." required autocomplete="off"></label>' +
        "</div>" +
        '<div class="pm-form-actions"><button type="submit" class="button compare-button">Enregistrer dans le Trousseau</button></div>' +
        "</form>";
    } else {
      body =
        '<p class="dialog-hint">Configurez un alias SSH multi-comptes avec aperçu exact avant toute écriture dans <code>~/.ssh/config</code>.</p>' +
        '<form id="pm-ssh-form" class="pm-form">' +
        '<div class="pm-grid">' +
        '<label>Alias Host<input name="hostAlias" placeholder="gitlab-affluences" required></label>' +
        '<label>HostName<input name="hostname" placeholder="gitlab.com" required></label>' +
        '<label style="grid-column:1/-1">Clé privée (IdentityFile)<input name="identityFile" placeholder="~/.ssh/id_ed25519_affluences" required></label>' +
        "</div>" +
        '<div class="pm-form-actions"><button type="submit" class="button">Prévisualiser ~/.ssh/config</button></div>' +
        "</form>" +
        (sshPreview
          ? '<div class="pm-preview"><strong>Aperçu des lignes ajoutées à ' +
            esc(sshPreview.targetFile) +
            "</strong><pre>" +
            esc(sshPreview.addedSnippet) +
            "</pre>" +
            (sshPreview.alreadyPresent
              ? '<p class="dialog-hint">Cet alias existe déjà dans ~/.ssh/config.</p>'
              : '<button type="button" class="button compare-button" data-pm-apply-ssh>Appliquer dans ~/.ssh/config</button>') +
            "</div>"
          : "");
    }

    dialog.innerHTML =
      '<div class="pm-header"><h2>Profils, Identités & Comptes Forge</h2>' +
      '<button type="button" class="icon-button" data-pm-close aria-label="Fermer">' +
      icon("close") +
      "</button></div>" +
      tabsHtml +
      '<div class="pm-body">' +
      body +
      '</div><p id="pm-feedback" class="dialog-hint" role="status" hidden></p>';
  }

  /** @param {string} text */
  function showFeedback(text, isError = false) {
    const el = dialog?.querySelector("#pm-feedback");
    if (!(el instanceof HTMLElement)) return;
    el.textContent = text;
    el.className = isError ? "dialog-error" : "dialog-hint";
    el.hidden = false;
  }

  slot?.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("#profile-switcher-btn")) {
      event.stopPropagation();
      menuOpen = !menuOpen;
      renderSwitcher();
      return;
    }
    const sel = event.target.closest("[data-select-profile]");
    if (sel instanceof HTMLElement) {
      event.stopPropagation();
      void switchProfile(sel.dataset.selectProfile);
      return;
    }
    const settingsBtn = event.target.closest("[data-open-settings]");
    if (settingsBtn instanceof HTMLElement) {
      event.stopPropagation();
      menuOpen = false;
      renderSwitcher();
      onOpenSettings?.(settingsBtn.dataset.openSettings || "general");
      return;
    }
    const wsBtn = event.target.closest("[data-open-workspace-dialog]");
    if (wsBtn instanceof HTMLElement) {
      event.stopPropagation();
      menuOpen = false;
      renderSwitcher();
      onOpenNewWorkspace?.();
      return;
    }
    const modalBtn = event.target.closest("[data-open-profiles-modal]");
    if (modalBtn instanceof HTMLElement) {
      event.stopPropagation();
      void openModal(modalBtn.dataset.openProfilesModal);
    }
  });

  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (menuOpen && !slot?.contains(event.target)) {
      menuOpen = false;
      renderSwitcher();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menuOpen) {
      menuOpen = false;
      renderSwitcher();
      const switcher = slot?.querySelector("#profile-switcher-btn");
      if (switcher instanceof HTMLElement) switcher.focus();
    }
  });

  $("#identity-guard-banner")?.addEventListener("click", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      const btn = event.target.closest("[data-identity-apply]");
      if (!(btn instanceof HTMLElement) || !lastIdentityCheck) return;
      const mode = btn.dataset.identityApply;
      if (mode === "repo") {
        try {
          await call("applyRepoIdentity", {
            repoPath: lastIdentityCheck.repoPath,
            name: lastIdentityCheck.expectedName || activeProfile()?.gitName || "Dev",
            email: lastIdentityCheck.expectedEmail,
            signingKey: activeProfile()?.signingKey || null,
          });
          await checkIdentityForRepo(lastIdentityCheck.repoPath);
          onStatus?.("Identité Git appliquée localement au dépôt.");
        } catch (err) {
          onStatus?.("Échec d’application de l’identité : " + String(err));
        }
      } else if (mode === "includeif") {
        const parentDir = lastIdentityCheck.repoPath.split("/").slice(0, -1).join("/") + "/";
        try {
          includePreview = await call("previewIncludeIf", {
            profileSlug: lastIdentityCheck.expectedProfileId || "profile",
            gitdirPrefix: parentDir,
            name: lastIdentityCheck.expectedName || activeProfile()?.gitName || "Dev",
            email: lastIdentityCheck.expectedEmail,
            signingKey: activeProfile()?.signingKey || null,
          });
          await openModal("profiles");
        } catch (err) {
          onStatus?.(String(err));
        }
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  dialog?.addEventListener("input", (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    if (event.target.classList.contains("color-swatch-input")) {
      const hexInput = event.target.parentElement?.querySelector('input[name="color"]');
      if (hexInput instanceof HTMLInputElement) hexInput.value = event.target.value.toUpperCase();
    } else if (event.target.name === "color" && /^#[0-9a-f]{6}$/i.test(event.target.value.trim())) {
      const swatch = event.target.parentElement?.querySelector(".color-swatch-input");
      if (swatch instanceof HTMLInputElement) swatch.value = event.target.value.trim();
    }
  });

  dialog?.addEventListener("click", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      const btn = event.target.closest("button");
      if (!btn) return;
      if (btn.hasAttribute("data-pm-close")) {
        dialog.close();
        return;
      }
      if (btn.dataset.pmTab) {
        activeTab = btn.dataset.pmTab;
        if (activeTab === "profiles") {
          discovered = (await call("discoverIdentities").catch(() => [])) || [];
        }
        renderModal();
        return;
      }
      if (btn.dataset.pmSelectProfile) {
        await switchProfile(btn.dataset.pmSelectProfile);
        renderModal();
        return;
      }
      if (btn.hasAttribute("data-pm-new-profile")) {
        const name = "Profil " + String(state.profiles.length + 1);
        const updated = await call("saveProfile", {
          profile: {
            id: "profile-" + String(Date.now()),
            name,
            color: "#38BDF8",
            gitName: "",
            gitEmail: "",
            signingKey: null,
            defaultCloneDir: null,
            folderPatterns: [],
            remotePatterns: [],
            openTabs: [],
            activeTab: null,
          },
        });
        if (updated) {
          state = updated;
          const newest = state.profiles.at(-1);
          if (newest) await switchProfile(newest.id);
          renderModal();
        }
        return;
      }
      if (btn.dataset.pmDeleteProfile) {
        try {
          state = await call("deleteProfile", { id: btn.dataset.pmDeleteProfile }) ?? state;
          renderSwitcher();
          renderModal();
        } catch (err) {
          showFeedback(String(err), true);
        }
        return;
      }
      if (btn.hasAttribute("data-pm-preview-includeif")) {
        const form = dialog.querySelector("#pm-profile-form");
        if (!(form instanceof HTMLFormElement)) return;
        const fd = new FormData(form);
        const cloneDir = formText(fd, "defaultCloneDir").trim();
        const repoPath = getRepoPath?.();
        const prefix = cloneDir || (repoPath ? repoPath.split("/").slice(0, -1).join("/") + "/" : "~/Documents/work/");
        try {
          includePreview = await call("previewIncludeIf", {
            profileSlug: formText(fd, "id") || "profile",
            gitdirPrefix: prefix,
            name: formText(fd, "gitName"),
            email: formText(fd, "gitEmail"),
            signingKey: formText(fd, "signingKey").trim() || null,
          });
          renderModal();
        } catch (err) {
          showFeedback(String(err), true);
        }
        return;
      }
      if (btn.hasAttribute("data-pm-write-includeif") && includePreview) {
        const form = dialog.querySelector("#pm-profile-form");
        if (!(form instanceof HTMLFormElement)) return;
        const fd = new FormData(form);
        const cloneDir = formText(fd, "defaultCloneDir").trim();
        const repoPath = getRepoPath?.();
        const prefix = cloneDir || (repoPath ? repoPath.split("/").slice(0, -1).join("/") + "/" : "~/Documents/work/");
        try {
          await call("writeIncludeIf", {
            profileSlug: formText(fd, "id") || "profile",
            gitdirPrefix: prefix,
            name: formText(fd, "gitName"),
            email: formText(fd, "gitEmail"),
            signingKey: formText(fd, "signingKey").trim() || null,
          });
          includePreview = null;
          discovered = (await call("discoverIdentities").catch(() => [])) || [];
          renderModal();
          showFeedback("Règle includeIf enregistrée dans ~/.gitconfig.");
          if (repoPath) await checkIdentityForRepo(repoPath);
        } catch (err) {
          showFeedback(String(err), true);
        }
        return;
      }
      if (btn.dataset.pmTestAccount) {
        try {
          const user = await call("testForgeAccount", { id: btn.dataset.pmTestAccount });
          if (!user) return;
          await load();
          renderModal();
          showFeedback("Connexion réussie : @" + user.username + (user.name ? " (" + user.name + ")" : ""));
        } catch (err) {
          showFeedback("Connexion échouée : " + String(err), true);
        }
        return;
      }
      if (btn.dataset.pmDeleteAccount) {
        state = await call("deleteForgeAccount", { id: btn.dataset.pmDeleteAccount }) ?? state;
        renderModal();
        showFeedback("Compte supprimé du Trousseau macOS.");
        return;
      }
      if (btn.hasAttribute("data-pm-apply-ssh") && sshPreview) {
        const form = dialog.querySelector("#pm-ssh-form");
        if (!(form instanceof HTMLFormElement)) return;
        const fd = new FormData(form);
        try {
          await call("applySshConfig", {
            hostAlias: formText(fd, "hostAlias"),
            hostname: formText(fd, "hostname"),
            identityFile: formText(fd, "identityFile"),
          });
          sshPreview = null;
          renderModal();
          showFeedback("Configuration SSH mise à jour.");
        } catch (err) {
          showFeedback(String(err), true);
        }
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  dialog?.addEventListener("change", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target instanceof HTMLSelectElement && event.target.name === "provider") {
      const urlInput = dialog.querySelector('#pm-account-form input[name="baseUrl"]');
      if (urlInput instanceof HTMLInputElement) {
        urlInput.value = event.target.value === "github" ? "https://github.com" : "https://gitlab.com";
      }
    }
  });

  dialog?.addEventListener("submit", (event) => {
    void (async () => {
      if (!(event.target instanceof HTMLFormElement)) return;
      event.preventDefault();
      const form = event.target;
      const formId = form.getAttribute("id");
      const fd = new FormData(form);
      if (formId === "pm-profile-form") {
        /** @param {FormDataEntryValue | null} raw */
        const splitList = (raw) =>
          (typeof raw === "string" ? raw : "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        const current = activeProfile();
        try {
          state = await call("saveProfile", {
            profile: {
              id: formText(fd, "id") || current?.id || "",
              name: formText(fd, "name"),
              color: formText(fd, "color") || "#2DD4BF",
              gitName: formText(fd, "gitName"),
              gitEmail: formText(fd, "gitEmail"),
              signingKey: formText(fd, "signingKey").trim() || null,
              defaultCloneDir: formText(fd, "defaultCloneDir").trim() || null,
              folderPatterns: splitList(fd.get("folderPatterns")),
              remotePatterns: splitList(fd.get("remotePatterns")),
              openTabs: current?.openTabs || [],
              activeTab: current?.activeTab || null,
            },
          }) ?? state;
          renderSwitcher();
          renderModal();
          showFeedback("Profil enregistré.");
          const repoPath = getRepoPath?.();
          if (repoPath) await checkIdentityForRepo(repoPath);
        } catch (err) {
          showFeedback(String(err), true);
        }
      } else if (formId === "pm-account-form") {
        try {
          state = await call("saveForgeAccount", {
            id: null,
            name: formText(fd, "name"),
            provider: formText(fd, "provider") || "gitlab",
            baseUrl: formText(fd, "baseUrl"),
            username: null,
            profileId: formText(fd, "profileId") || null,
            token: formText(fd, "token"),
          }) ?? state;
          renderModal();
          showFeedback("Compte enregistré (jeton stocké dans le Trousseau macOS).");
        } catch (err) {
          showFeedback(String(err), true);
        }
      } else if (formId === "pm-ssh-form") {
        try {
          sshPreview = await call("previewSshConfig", {
            hostAlias: formText(fd, "hostAlias"),
            hostname: formText(fd, "hostname"),
            identityFile: formText(fd, "identityFile"),
          });
          renderModal();
        } catch (err) {
          showFeedback(String(err), true);
        }
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  return {
    load,
    call,
    getState: () => state,
    activeProfile,
    accounts: () => state.accounts,
    openModal,
    switchProfile,
    checkIdentityForRepo,
    /** @param {string} accountId @param {string} query */
    searchRemoteRepos: (accountId, query) => call("searchRemoteRepos", { accountId, query }),
  };
}
