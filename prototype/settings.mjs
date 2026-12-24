import { updatePanel } from "./updates.mjs";
import { formText } from "./form-text.mjs";
import { applyTheme, families, themeChoice, themeId } from "./themes.mjs";
import { appPreferences } from "./preferences.mjs";

// Full-page GitKraken-inspired Preferences view for Vedr.
// Connects directly to Rust SettingsManager, ProfileManager (macOS Keychain), and live Git repo config.

const GLOBAL_SECTIONS = [
  { id: "general", label: "Général", icon: "settings", group: "Général" },
  { id: "updates", label: "Mises à jour", icon: "cloud", group: "Général" },
  { id: "notifications", label: "Notifications", icon: "bell", group: "Général" },
  { id: "profiles", label: "Profils", icon: "user", group: "Comptes & Sécurité" },
  { id: "integrations", label: "Intégrations", icon: "plug", group: "Comptes & Sécurité" },
  { id: "ssh", label: "SSH", icon: "shield", group: "Comptes & Sécurité" },
  { id: "signing", label: "Signature de commits", icon: "check", group: "Comptes & Sécurité" },
  { id: "ui", label: "Apparence UI", icon: "columns", group: "Interface & Outils" },
  { id: "editor", label: "Éditeur & Diff", icon: "diff", group: "Interface & Outils" },
  { id: "terminal", label: "Terminal intégré", icon: "terminal", group: "Interface & Outils" },
  { id: "external", label: "Outils externes", icon: "external", group: "Interface & Outils" },
];

const REPO_SECTIONS = [
  { id: "repo-hooks", label: "Git Hooks", icon: "terminal" },
  { id: "repo-commit", label: "Commit", icon: "branch" },
  { id: "repo-lfs", label: "LFS", icon: "cloud" },
  { id: "repo-sparse", label: "Sparse Checkout", icon: "folder" },
];

/** @typedef {import("./preferences.js").AppSettings} AppSettings */
/** @typedef {import("./forge-contracts.js").OAuthStartResponse & {tabId: string}} OAuthPending */
/** @typedef {{id: string, provider: import("./forge-contracts.js").ForgeKind, label: string, defaultUrl: string, selfHosted: boolean, clientIdKey: "githubOauthClientId" | "githubEnterpriseOauthClientId" | "gitlabOauthClientId" | "gitlabSelfOauthClientId"}} IntegrationProvider */
/** @type {IntegrationProvider[]} */
const INTEGRATION_PROVIDERS = [
  { id: "github", provider: "github", label: "GitHub", defaultUrl: "https://github.com", selfHosted: false, clientIdKey: "githubOauthClientId" },
  { id: "github-enterprise", provider: "github", label: "GitHub Enterprise", defaultUrl: "https://github.company.com", selfHosted: true, clientIdKey: "githubEnterpriseOauthClientId" },
  { id: "gitlab", provider: "gitlab", label: "GitLab", defaultUrl: "https://gitlab.com", selfHosted: false, clientIdKey: "gitlabOauthClientId" },
  { id: "gitlab-self", provider: "gitlab", label: "GitLab Self-Managed", defaultUrl: "https://gitlab.company.com", selfHosted: true, clientIdKey: "gitlabSelfOauthClientId" },
];

/** @param {import("./forge-contracts.js").SettingsControls} options */
export function createSettingsController({
  $,
  esc,
  icon,
  invoke,
  profiles,
  getRepo,
  git,
  onSettingsChanged,
  onExit,
  onStatus,
}) {
  const viewElement = $("#settings-view");
  const view = viewElement instanceof HTMLElement ? viewElement : null;
  let visible = false;
  let activeSection = "general";
  const updates = updatePanel(invoke, esc, () => {
    if (activeSection === "updates") render();
  });
  let activeProviderTab = "github";
  let navFilter = "";
  /** @type {AppSettings | null} */
  let settings = null;
  /** @type {import("./forge-contracts.js").RepoSettings | null} */
  let repoSettings = null;
  /** @type {import("./forge-contracts.js").LfsStatus | null} */
  let lfsStatus = null;
  /** @type {import("./forge-contracts.js").SshKeyEntry[]} */
  let sshKeys = [];
  /** @type {import("./forge-contracts.js").DiscoveredIdentity[]} */
  let discoveredIdentities = [];
  /** @type {string | null} */
  let editingProfileId = null;
  /** @type {import("./forge-contracts.js").ConfigPreview | null} */
  let includePreview = null;
  /** @type {import("./forge-contracts.js").ConfigPreview | null} */
  let sshPreview = null;
  /** @type {{text: string, isError: boolean} | null} */
  let feedback = null;
  let feedbackTimer = 0;
  /** @type {OAuthPending | null} */
  let oauthPending = null; // { sessionId, provider, tabId, userCode, verificationUri, authorizeUrl, redirectUri }
  /** @type {number | null} */
  let oauthTimer = null;

  function stopOAuthPolling(cancelRemote = false) {
    if (oauthTimer) {
      clearInterval(oauthTimer);
      oauthTimer = null;
    }
    const sid = oauthPending?.sessionId;
    oauthPending = null;
    if (cancelRemote && sid) {
      profiles.call("cancelOAuthLogin", { sessionId: sid }).catch(() => {});
    }
  }

  /** @param {OAuthPending} pending */
  function startOAuthPolling(pending) {
    stopOAuthPolling(false);
    oauthPending = pending;
    const stepMs = window.__VEDR_FAST_POLL ? 150 : 1200;
    oauthTimer = setInterval(() => {
      void (async () => {
        if (!oauthPending || oauthPending.sessionId !== pending.sessionId) {
          stopOAuthPolling(false);
          return;
        }
        try {
          const res = await profiles.call("pollOAuthLogin", { sessionId: pending.sessionId });
          if (!res || res.status === "pending") return;
          stopOAuthPolling(false);
          if (res.status === "completed") {
            await profiles.load();
            render();
            const uname = res.account.username ? " (@" + res.account.username + ")" : "";
            setFeedback("Compte connecté via navigateur (OAuth · coffre du système)" + uname + ".");
            onStatus?.("Compte Forge connecté via OAuth.");
          } else {
            render();
            setFeedback(res.error || "Connexion OAuth interrompue.", true);
          }
        } catch (err) {
          stopOAuthPolling(false);
          render();
          setFeedback("Erreur OAuth : " + String(err), true);
        }
      })();
    }, stepMs);
  }

  /**
   * @template {keyof import("./forge-contracts.js").SettingsResponses} Action
   * @param {Action} action
   * @param {Record<string, unknown>} params
   * @returns {Promise<import("./forge-contracts.js").SettingsResponses[Action] | null>}
   */
  async function callSettings(action, params = {}) {
    if (!invoke) return null;
    return invoke("settings_request", { request: { action, ...params } });
  }

  const store = appPreferences((command, args) => invoke ? invoke(command, args) : Promise.reject(new Error("Préférences indisponibles.")));
  let revision = 0;

  async function load() {
    if (!invoke) return null;
    const requested = revision;
    try {
      const data = await store.load();
      if (requested === revision) {
        settings = { ...data, theme: applyTheme(data.theme) };
        onSettingsChanged?.(settings);
      }
      return settings;
    } catch (error) {
      setFeedback(String(error), true);
      return null;
    }
  }

  /** @param {Partial<AppSettings>} patch */
  async function saveSettings(patch) {
    const requested = ++revision;
    if (patch.theme !== undefined) applyTheme(patch.theme);
    try {
      const saved = await store.save(patch);
      if (requested !== revision) return;
      settings = { ...saved, theme: applyTheme(saved.theme) };
      onSettingsChanged?.(settings);
      setFeedback("Préférences enregistrées.", false);
    } catch (err) {
      if (requested !== revision) return;
      await load();
      if (requested !== revision) return;
      const picker = view?.querySelector("#theme-picker");
      if (picker) picker.innerHTML = themePicker(settings?.theme ?? "vedr");
      setFeedback("Erreur d’enregistrement : " + String(err), true);
    }
  }

  /** @param {string} text */
  function setFeedback(text, isError = false) {
    window.clearTimeout(feedbackTimer);
    if (text && !isError) feedbackTimer = window.setTimeout(() => { setFeedback(""); }, 4500);
    feedback = text ? { text, isError } : null;
    const banner = view?.querySelector("#settings-feedback");
    if (banner instanceof HTMLElement) {
      if (!feedback) {
        banner.hidden = true;
      } else {
        banner.textContent = feedback.text;
        banner.className = "settings-feedback" + (feedback.isError ? " is-error" : "");
        banner.hidden = false;
      }
    }
  }

  /** @param {string} section */
  async function loadSectionData(section) {
    if (!invoke) return;
    if (section === "updates") {
      void updates.check();
    } else if (section === "profiles") {
      await profiles.load();
      discoveredIdentities = (await profiles.call("discoverIdentities").catch(() => [])) || [];
    } else if (section === "integrations") {
      await profiles.load();
    } else if (section === "ssh") {
      sshKeys = (await callSettings("listSshKeys").catch(() => [])) || [];
    } else if (section.startsWith("repo-")) {
      const repo = getRepo();
      if (repo?.path) {
        repoSettings = await callSettings("getRepoSettings", { repoPath: repo.path }).catch(() => null);
        if (section === "repo-lfs" && git) {
          lfsStatus = await git("lfsStatus").catch(() => null);
        }
      } else {
        repoSettings = null;
        lfsStatus = null;
      }
    }
  }

  async function open(section = "general") {
    visible = true;
    document.body.dataset.activeView = "settings";
    activeSection = section;
    feedback = null;
    editingProfileId = null;
    includePreview = null;
    sshPreview = null;
    if (!settings) await load();
    await loadSectionData(section);
    $("#repo-hub")?.setAttribute("hidden", "");
    $("#launchpad-view")?.setAttribute("hidden", "");
    $("#repository-view")?.setAttribute("hidden", "");
    if (view) view.hidden = false;
    $("#settings-btn")?.setAttribute("aria-pressed", "true");
    $("#settings-btn")?.classList.add("is-active");
    render();
    window.dispatchEvent(new CustomEvent("vedr:view-changed", { detail: { view: "settings" } }));
  }

  function close(silent = false) {
    if (!visible) return;
    stopOAuthPolling(true);
    visible = false;
    if (view) view.hidden = true;
    $("#settings-btn")?.setAttribute("aria-pressed", "false");
    $("#settings-btn")?.classList.remove("is-active");
    if (!silent) onExit?.();
  }

  /** @param {IntegrationProvider} tabMeta */
  function matchingAccountsForTab(tabMeta) {
    const accounts = profiles.accounts();
    return accounts.filter((acc) => {
      if (acc.provider !== tabMeta.provider) return false;
      const lower = (acc.baseUrl || "").toLowerCase();
      const isCloud =
        tabMeta.provider === "github"
          ? lower.includes("github.com")
          : lower.includes("gitlab.com");
      return tabMeta.selfHosted ? !isCloud : isCloud;
    });
  }

  function renderGeneralSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    return (
      '<div class="settings-section">' +
      "<h1>Général</h1>" +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-autofetch">Intervalle Auto-Fetch (min)</label><div class="settings-control"><input id="set-autofetch" type="number" min="0" max="60" data-setting="autoFetchIntervalMinutes" value="' +
      esc(s.autoFetchIntervalMinutes ?? 5) +
      '"><small>Entre 0 et 60 minutes (0 désactive l’auto-fetch).</small></div></div>' +
      '<div class="settings-row"><label for="set-autoprune">Auto-Prune</label><div class="settings-control"><label class="settings-check"><input id="set-autoprune" type="checkbox" data-setting="autoPrune"' +
      (s.autoPrune ? " checked" : "") +
      "> Supprimer les références distantes obsolètes au fetch</label></div></div>" +
      '<div class="settings-row"><label for="set-submodules">Sous-modules à jour</label><div class="settings-control"><label class="settings-check"><input id="set-submodules" type="checkbox" data-setting="keepSubmodulesUpdated"' +
      (s.keepSubmodulesUpdated ? " checked" : "") +
      "> Mettre à jour les sous-modules automatiquement après checkout/pull</label></div></div>" +
      '<div class="settings-row"><label for="set-default-branch">Branche par défaut</label><div class="settings-control"><input id="set-default-branch" type="text" data-setting="defaultBranchName" value="' +
      esc(s.defaultBranchName || "main") +
      '"><small>Nom de branche utilisé lors de l’initialisation d’un nouveau dépôt.</small></div></div>' +
      '<div class="settings-row"><label for="set-commits-depth">Commits initiaux dans le graphe</label><div class="settings-control"><input id="set-commits-depth" type="number" min="100" max="5000" step="100" data-setting="initialCommitsInGraph" value="' +
      esc(s.initialCommitsInGraph ?? 200) +
      '"><small>Entre 100 et 5000 commits chargés par page.</small></div></div>' +
      '<div class="settings-row"><label for="set-lazy-load">Chargement progressif du graphe</label><div class="settings-control"><label class="settings-check"><input id="set-lazy-load" type="checkbox" data-setting="lazyLoadCommits"' +
      (s.lazyLoadCommits !== false ? " checked" : "") +
      "> Charger automatiquement la suite en défilant</label></div></div>" +
      '<div class="settings-row"><label for="set-remember-tabs">Mémoriser les onglets</label><div class="settings-control"><label class="settings-check"><input id="set-remember-tabs" type="checkbox" data-setting="rememberTabs"' +
      (s.rememberTabs !== false ? " checked" : "") +
      "> Restaurer les dépôts ouverts au redémarrage</label></div></div>" +
      '<div class="settings-row"><label for="set-ext-log">Journalisation étendue</label><div class="settings-control"><label class="settings-check"><input id="set-ext-log" type="checkbox" data-setting="extendedActivityLogging"' +
      (s.extendedActivityLogging ? " checked" : "") +
      "> Enregistrer le détail complet dans Activity Logs</label></div></div>" +
      '<div class="settings-row"><label for="set-proactive-conflict">Détection proactive de conflits</label><div class="settings-control"><label class="settings-check"><input id="set-proactive-conflict" type="checkbox" data-setting="proactiveConflictDetection"' +
      (s.proactiveConflictDetection !== false ? " checked" : "") +
      "> Prédire les conflits via <code>git merge-tree</code> avant fusion / MR / PR</label></div></div>" +
      "</div></div>"
    );
  }

  function renderProfilesSection() {
    const pState = profiles.getState();
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    const rows = pState.profiles
      .map((p) => {
        const active = p.id === pState.activeProfileId;
        return (
          '<tr class="' +
          (active ? "is-active-profile" : "") +
          '">' +
          '<td><span class="profile-dot" style="background:' +
          esc(p.color || "#2DD4BF") +
          '"></span> <strong>' +
          esc(p.name) +
          "</strong>" +
          (active ? ' <span class="tab-badge">Actif</span>' : "") +
          "</td>" +
          "<td>" +
          esc(p.gitName || "—") +
          "</td>" +
          '<td class="mono">' +
          esc(p.gitEmail || "—") +
          "</td>" +
          '<td><div class="settings-table-actions">' +
          (!active
            ? '<button type="button" class="button" data-set-activate-profile="' + esc(p.id) + '">Activer</button>'
            : "") +
          '<button type="button" class="button" data-set-edit-profile="' +
          esc(p.id) +
          '">Modifier</button>' +
          (pState.profiles.length > 1 && !active
            ? '<button type="button" class="button danger" data-set-delete-profile="' +
              esc(p.id) +
              '">Supprimer</button>'
            : "") +
          "</div></td></tr>"
        );
      })
      .join("");

    const editing =
      editingProfileId != null
        ? pState.profiles.find((p) => p.id === editingProfileId) || {
            id: "",
            name: "",
            color: "#38BDF8",
            gitName: "",
            gitEmail: "",
            signingKey: "",
            defaultCloneDir: "",
            folderPatterns: [],
            remotePatterns: [],
          }
        : null;

    const editorHtml = editing
      ? '<form id="set-profile-form" class="pm-form" style="margin-top:14px">' +
        "<h4>" +
        (editing.id ? "Modifier le profil « " + esc(editing.name) + " »" : "Nouveau profil") +
        "</h4>" +
        '<input type="hidden" name="id" value="' +
        esc(editing.id) +
        '">' +
        '<div class="pm-grid">' +
        '<label>Nom du profil<input name="name" value="' +
        esc(editing.name) +
        '" required></label>' +
        '<label>Couleur<input name="color" value="' +
        esc(editing.color || "#2DD4BF") +
        '"></label>' +
        '<label>Author Name (user.name)<input name="gitName" value="' +
        esc(editing.gitName || "") +
        '" placeholder="Luis Valdez"></label>' +
        '<label>Author Email (user.email)<input name="gitEmail" value="' +
        esc(editing.gitEmail || "") +
        '" placeholder="luis@affluences.com"></label>' +
        '<label>Clé de signature (optionnel)<input name="signingKey" value="' +
        esc(editing.signingKey || "") +
        '"></label>' +
        '<label>Dossier de clonage par défaut<input name="defaultCloneDir" value="' +
        esc(editing.defaultCloneDir || "") +
        '" placeholder="/Users/moi/Documents/work"></label>' +
        '<label>Motifs de dossiers (virgules)<input name="folderPatterns" value="' +
        esc(editing.folderPatterns.join(", ")) +
        '" placeholder="work, affluences"></label>' +
        '<label>Motifs de remotes (virgules)<input name="remotePatterns" value="' +
        esc(editing.remotePatterns.join(", ")) +
        '" placeholder="gitlab.com/affluences"></label>' +
        "</div>" +
        '<div class="pm-form-actions">' +
        '<button type="button" class="button" data-set-cancel-profile>Annuler</button>' +
        '<button type="button" class="button" data-set-preview-includeif>Aperçu includeIf</button>' +
        '<button type="submit" class="button compare-button">Enregistrer le profil</button>' +
        "</div></form>" +
        (includePreview
          ? '<div class="pm-preview" style="margin-top:10px"><strong>Aperçu ' +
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
            '<button type="button" class="button compare-button" data-set-write-includeif>Écrire dans ~/.gitconfig</button></div>'
          : "")
      : "";

    const discoveredHtml = discoveredIdentities.length
      ? '<div class="pm-discovered" style="margin-top:16px"><h4>Identités détectées dans ~/.gitconfig</h4>' +
        discoveredIdentities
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

    return (
      '<div class="settings-section">' +
      "<h1>Profils</h1>" +
      '<p class="settings-lead">Chaque profil retrouve ses onglets, ses workspaces, ses favoris, ses dépôts récents et ses comptes GitHub et GitLab. Le changement de profil conserve les fichiers et les modifications locales.</p>' +
      '<div class="settings-card">' +
      '<label class="settings-check"><input type="checkbox" data-setting="syncGitconfigWithProfile"' +
      (s.syncGitconfigWithProfile ? " checked" : "") +
      "> Garder mon <code>.gitconfig</code> synchronisé avec les préférences de profil</label>" +
      "</div>" +
      '<div class="settings-bar"><button type="button" class="button compare-button" data-set-add-profile>+ Ajouter un profil</button></div>' +
      '<div class="settings-table-wrap"><table class="settings-table"><thead><tr><th>Nom du profil</th><th>Nom d’auteur</th><th>Email d’auteur</th><th></th></tr></thead><tbody>' +
      rows +
      "</tbody></table></div>" +
      editorHtml +
      discoveredHtml +
      "</div>"
    );
  }

  function renderSshSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    const keysHtml = sshKeys.length
      ? '<div class="settings-card" style="margin-top:14px"><h3>Clés SSH détectées dans ~/.ssh</h3>' +
        sshKeys
          .map(
            (k) =>
              '<div class="pm-disc-row"><span><strong>' +
              esc(k.name) +
              '</strong> <small class="muted">' +
              esc(k.privatePath || k.publicPath) +
              "</small></span>" +
              '<button type="button" class="button" data-set-pick-ssh="' +
              esc(k.privatePath || "") +
              '" data-set-pick-pub="' +
              esc(k.publicPath || "") +
              '">Utiliser</button></div>'
          )
          .join("") +
        "</div>"
      : "";

    return (
      '<div class="settings-section">' +
      "<h1>SSH</h1>" +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-ssh-agent">Agent SSH local</label><div class="settings-control"><label class="settings-check"><input id="set-ssh-agent" type="checkbox" data-setting="useLocalSshAgent"' +
      (s.useLocalSshAgent !== false ? " checked" : "") +
      "> Utiliser l’agent SSH du système (ssh-agent)</label></div></div>" +
      '<div class="settings-row"><label for="set-ssh-priv">Clé privée SSH</label><div class="settings-control"><input id="set-ssh-priv" type="text" data-setting="sshPrivateKey" value="' +
      esc(s.sshPrivateKey || "") +
      '" placeholder="~/.ssh/id_ed25519"></div></div>' +
      '<div class="settings-row"><label for="set-ssh-pub">Clé publique SSH</label><div class="settings-control"><input id="set-ssh-pub" type="text" data-setting="sshPublicKey" value="' +
      esc(s.sshPublicKey || "") +
      '" placeholder="~/.ssh/id_ed25519.pub"></div></div>' +
      '<div class="settings-row"><label for="set-cred-mgr">Git Credential Manager</label><div class="settings-control"><label class="settings-check"><input id="set-cred-mgr" type="checkbox" data-setting="useDefaultCredentialManager"' +
      (s.useDefaultCredentialManager !== false ? " checked" : "") +
      "> Utiliser le gestionnaire d’identifiants Git par défaut</label></div></div>" +
      "</div>" +
      keysHtml +
      '<form id="set-ssh-alias-form" class="pm-form" style="margin-top:16px">' +
      "<h4>Assistant multi-comptes ~/.ssh/config</h4>" +
      '<div class="pm-grid">' +
      '<label>Alias Host<input name="hostAlias" placeholder="gitlab-affluences" required></label>' +
      '<label>HostName<input name="hostname" placeholder="gitlab.com" required></label>' +
      '<label style="grid-column:1/-1">IdentityFile<input name="identityFile" value="' +
      esc(s.sshPrivateKey || "~/.ssh/id_ed25519") +
      '" required></label>' +
      "</div>" +
      '<div class="pm-form-actions"><button type="submit" class="button">Prévisualiser ~/.ssh/config</button></div>' +
      "</form>" +
      (sshPreview
        ? '<div class="pm-preview" style="margin-top:10px"><strong>Aperçu ' +
          esc(sshPreview.targetFile) +
          "</strong><pre>" +
          esc(sshPreview.addedSnippet) +
          "</pre>" +
          (sshPreview.alreadyPresent
            ? '<p class="dialog-hint">Cet alias est déjà présent dans ~/.ssh/config.</p>'
            : '<button type="button" class="button compare-button" data-set-apply-ssh>Appliquer dans ~/.ssh/config</button>') +
          "</div>"
        : "") +
      "</div>"
    );
  }

  function renderIntegrationsSection() {
    const pState = profiles.getState();
    const currentTab =
      INTEGRATION_PROVIDERS.find((p) => p.id === activeProviderTab) || INTEGRATION_PROVIDERS[0];
    const connected = matchingAccountsForTab(currentTab);

    const connectedCards = connected.length
      ? connected
          .map(
            (acc) =>
              '<div class="int-account-card">' +
              '<div class="int-account-ident">' +
              "<strong>" +
              esc(acc.name) +
              "</strong>" +
              '<span class="muted">' +
              (acc.username ? "@" + esc(acc.username) + " · " : "") +
              esc(acc.baseUrl) +
              "</span>" +
              "</div>" +
              '<span class="int-status-badge">' +
              (acc.hasToken
                ? acc.authMode === "oauth"
                  ? "✓ Connecté (OAuth · coffre du système)"
                  : "✓ Connecté (PAT · coffre du système)"
                : "Sans jeton") +
              "</span>" +
              '<div class="int-account-actions">' +
              '<button type="button" class="button" data-int-test="' +
              esc(acc.id) +
              '">Tester</button>' +
              '<button type="button" class="button danger" data-int-disconnect="' +
              esc(acc.id) +
              '">Déconnecter</button>' +
              "</div></div>"
          )
          .join("")
      : '<p class="settings-lead">Aucun compte ' +
        esc(currentTab.label) +
        " connecté. Connectez-vous via votre navigateur (OAuth) ou avec un Personal Access Token ci-dessous.</p>";

    const savedClientId = settings?.[currentTab.clientIdKey] || "";
    const profileName = profiles.activeProfile()?.name || pState.activeProfileId;
    const profileField = '<input type="hidden" name="profileId" value="' + esc(pState.activeProfileId) + '">';
    const defaultAccountName = profileName + " " + currentTab.label;

    const pendingForTab = oauthPending && oauthPending.tabId === currentTab.id ? oauthPending : null;
    const oauthPendingHtml = pendingForTab
      ? '<div class="oauth-pending-box" role="status">' +
        (pendingForTab.userCode
          ? '<div class="oauth-device-code-row">' +
            "<span>Code GitHub (copié dans le presse-papiers) :</span>" +
            '<code id="oauth-user-code" class="oauth-user-code">' +
            esc(pendingForTab.userCode) +
            "</code>" +
            '<button type="button" class="button" data-copy-text="' +
            esc(pendingForTab.userCode) +
            '">Copier</button></div>' +
            '<p class="dialog-hint">Collez ce code sur <strong>' +
            esc(pendingForTab.verificationUri || "https://github.com/login/device") +
            "</strong> puis validez dans le navigateur.</p>"
          : '<p class="dialog-hint"><strong>En attente de validation dans votre navigateur…</strong> Autorisez Vedr sur ' +
            esc(currentTab.label) +
            " puis revenez ici (la redirection vers <code>" +
            esc(pendingForTab.redirectUri || "http://127.0.0.1:41839/callback") +
            "</code> est automatique).</p>") +
        '<div class="pm-form-actions"><button type="button" class="button danger" data-oauth-cancel>Annuler la connexion</button></div>' +
        "</div>"
      : "";

    const oauthGuideHtml =
      currentTab.provider === "gitlab"
        ? '<details class="oauth-guide"><summary>Configuration unique (30 sec, sans validation) sur GitLab</summary>' +
          "<ol>" +
          "<li>Ouvrez <strong>Avatar → Preferences → Applications → Add new application</strong> sur GitLab.</li>" +
          '<li>Redirect URI : <code>http://127.0.0.1:41839/callback</code> <button type="button" class="button sidebar-mini-btn" data-copy-text="http://127.0.0.1:41839/callback">Copier</button></li>' +
          "<li>Décochez <strong>Confidential</strong> (mode PKCE public, aucun secret requis).</li>" +
          "<li>Cochez les scopes <code>api</code> et <code>read_user</code>, puis collez l’<strong>Application ID</strong> ci-dessus (mémorisé automatiquement).</li>" +
          "</ol></details>"
        : '<details class="oauth-guide"><summary>Configuration unique (30 sec, sans validation) sur GitHub</summary>' +
          "<ol>" +
          "<li>Ouvrez <strong>Settings → Developer settings → OAuth Apps → New OAuth App</strong> sur GitHub.</li>" +
          "<li>Renseignez un nom (ex. <code>Vedr</code>), Homepage/Callback URL quelconque (ex. <code>http://127.0.0.1:41839/callback</code>).</li>" +
          "<li>Dans les paramètres de l’app créée, cochez <strong>Enable Device Flow</strong> (aucun Client Secret requis).</li>" +
          "<li>Collez le <strong>Client ID</strong> ci-dessus (mémorisé automatiquement).</li>" +
          "</ol></details>";

    const tokenPlaceholder =
      currentTab.provider === "github" ? "ghp_… ou github_pat_…" : "glpat-…";
    const tokenScopeHint =
      currentTab.provider === "github"
        ? "Scopes recommandés : repo, read:user"
        : "Scopes recommandés : api, read_user";

    const subNavTabs = INTEGRATION_PROVIDERS.map((prov) => {
      const count = matchingAccountsForTab(prov).length;
      return (
        '<button type="button" role="tab" aria-selected="' +
        String(activeProviderTab === prov.id) +
        '" data-int-provider="' +
        esc(prov.id) +
        '">' +
        esc(prov.label) +
        (count > 0 ? ' <span class="int-connected-dot" aria-label="Connecté">●</span>' : "") +
        "</button>"
      );
    }).join("");

    return (
      '<div class="settings-section">' +
      "<h1>Intégrations · " + esc(profileName) + "</h1>" +
      '<p class="settings-lead">Ces connexions sont réservées au profil ' + esc(profileName) + '. Changez de profil pour gérer ses autres comptes.</p>' +
      '<div class="segmented settings-int-tabs" role="tablist" aria-label="Fournisseurs Git">' +
      subNavTabs +
      "</div>" +
      '<div class="int-accounts-list">' +
      connectedCards +
      "</div>" +
      oauthPendingHtml +
      '<form id="set-oauth-form" class="pm-form oauth-card" style="margin-top:8px">' +
      "<h4>Connexion via navigateur (OAuth · recommandé)</h4>" +
      '<input type="hidden" name="provider" value="' +
      esc(currentTab.provider) +
      '">' +
      '<input type="hidden" name="tabId" value="' +
      esc(currentTab.id) +
      '">' +
      '<input type="hidden" name="clientIdKey" value="' +
      esc(currentTab.clientIdKey) +
      '">' +
      '<div class="pm-grid">' +
      '<label>Nom du compte<input name="name" value="' +
      esc(defaultAccountName) +
      '" required></label>' +
      '<label>URL de l’instance<input name="baseUrl" value="' +
      esc(currentTab.defaultUrl) +
      '" required></label>' +
      profileField +
      "<label>" +
      (currentTab.provider === "gitlab" ? "Application ID (GitLab)" : "Client ID (GitHub OAuth App)") +
      '<input name="clientId" value="' +
      esc(savedClientId) +
      '" placeholder="' +
      esc(currentTab.provider === "gitlab" ? "ex. 8f4a2c..." : "ex. Ov23li...") +
      '" required autocomplete="off"></label>' +
      "</div>" +
      oauthGuideHtml +
      '<div class="pm-form-actions"><button type="submit" class="button compare-button"' +
      (pendingForTab ? " disabled" : "") +
      ">Se connecter via le navigateur</button></div>" +
      "</form>" +
      '<form id="set-integration-form" class="pm-form" style="margin-top:14px">' +
      "<h4>Alternative : Personal Access Token (PAT)</h4>" +
      '<input type="hidden" name="provider" value="' +
      esc(currentTab.provider) +
      '">' +
      '<div class="pm-grid">' +
      '<label>Nom du compte<input name="name" placeholder="' +
      esc(defaultAccountName) +
      '" required></label>' +
      '<label>URL de l’instance<input name="baseUrl" value="' +
      esc(currentTab.defaultUrl) +
      '" required></label>' +
      profileField +
      '<label>Personal Access Token<input name="token" type="password" placeholder="' +
      esc(tokenPlaceholder) +
      '" required autocomplete="off"></label>' +
      "</div>" +
      '<p class="dialog-hint">' +
      esc(tokenScopeHint) +
      " · Le jeton est stocké exclusivement dans le coffre du système.</p>" +
      '<div class="pm-form-actions"><button type="submit" class="button">Enregistrer le PAT dans le coffre du système</button></div>' +
      "</form>" +
      "</div>"
    );
  }

  function renderExternalSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    return (
      '<div class="settings-section">' +
      "<h1>Outils externes</h1>" +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-ext-editor">Éditeur externe</label><div class="settings-control"><select id="set-ext-editor" data-setting="externalEditor">' +
      [
        ["vscode", "Visual Studio Code (code)"],
        ["cursor", "Cursor (cursor)"],
        ["zed", "Zed (zed)"],
        ["system", "Application par défaut du système"],
      ]
        .map(
          ([val, lbl]) =>
            '<option value="' + val + '"' + (s.externalEditor === val ? " selected" : "") + ">" + lbl + "</option>"
        )
        .join("") +
      "</select></div></div>" +
      '<div class="settings-row"><label for="set-ext-merge">Outil de fusion externe</label><div class="settings-control"><select id="set-ext-merge" data-setting="externalMergeTool">' +
      [
        ["vedr", "Résolveur intégré Vedr"],
        ["vscode", "Visual Studio Code"],
        ["opendiff", "FileMerge (opendiff)"],
      ]
        .map(
          ([val, lbl]) =>
            '<option value="' + val + '"' + (s.externalMergeTool === val ? " selected" : "") + ">" + lbl + "</option>"
        )
        .join("") +
      "</select></div></div>" +
      "</div></div>"
    );
  }

  function renderNotificationsSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    return (
      '<div class="settings-section">' +
      "<h1>Notifications</h1>" +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-notif-ready">MR / PR prêtes à merger</label><div class="settings-control"><label class="settings-check"><input id="set-notif-ready" type="checkbox" data-setting="notifyReadyToMerge"' +
      (s.notifyReadyToMerge !== false ? " checked" : "") +
      "> Afficher un badge et alerter quand une MR/PR est approuvée et CI verte</label></div></div>" +
      '<div class="settings-row"><label for="set-notif-fetch">Erreurs Fetch / Sync</label><div class="settings-control"><label class="settings-check"><input id="set-notif-fetch" type="checkbox" data-setting="notifyFetchErrors"' +
      (s.notifyFetchErrors !== false ? " checked" : "") +
      "> Signaler les échecs réseau dans la barre de statut</label></div></div>" +
      "</div></div>"
    );
  }

  /** @param {string} id */
  function preview(id) {
    return '<svg data-theme="' + id + '" viewBox="0 0 204 90" aria-hidden="true">' +
      '<path fill="var(--panel)" d="M0 0H204V15H0ZM0 15H47V90H0ZM157 15H204V90H157Z"/>' +
      '<path stroke="var(--border)" d="M0 15H204M47 15V90M157 15V90"/>' +
      '<path fill="var(--selected)" d="M48 37H156V52H48ZM5 25H42V33H5Z"/>' +
      '<path stroke="var(--muted)" stroke-linecap="round" stroke-width="3" opacity=".55" d="M10 42H32M10 51H37M10 60H27M85 28H134M85 60H122M85 75H139M167 29H192M167 39H184M10 8H25M36 8H55"/>' +
      '<path stroke="var(--text)" stroke-width="3" stroke-linecap="round" d="M85 44H145"/>' +
      '<path stroke="var(--teal)" fill="none" stroke-width="1.8" d="M60 16V90M60 28C60 36 73 32 73 44V60C73 70 60 66 60 75"/>' +
      '<g fill="var(--teal)"><circle cx="60" cy="28" r="3"/><circle cx="73" cy="60" r="3"/><circle cx="60" cy="75" r="3"/><rect x="166" y="58" width="28" height="9" rx="3"/></g>' +
      '<circle fill="var(--amber)" cx="73" cy="44" r="4"/></svg>';
  }

  /** @param {string} id */
  function themePicker(id) {
    const { family, mode } = themeChoice(id);
    const light = preview(themeId(family, "light"));
    const dark = preview(themeId(family, "dark"));
    const modes = [["system", "Système", light + dark], ["light", "Clair", light], ["dark", "Sombre", dark]];
    return '<h2>Mode d’affichage</h2><div class="scheme-grid" role="group" aria-label="Mode d’affichage">' +
      modes.map(([key, label, art]) => '<button type="button" data-scheme="' + key + '" aria-pressed="' +
        String(key === mode) + '"><span class="scheme-preview">' + art + '</span>' + label + '</button>').join("") +
      '</div><h2>Thèmes</h2><div class="palette-grid" role="group" aria-label="Thèmes">' +
      families.map(([key, label]) => '<button type="button" data-family="' + key + '" aria-pressed="' + String(key === family) +
        '"><span class="palette-pair" aria-hidden="true"><span data-theme="' + themeId(key, "light") +
        '"></span><span data-theme="' + themeId(key, "dark") + '"></span></span><span>' + label + '</span>' +
        (family === key ? icon("check", true) : "") + '</button>').join("") + '</div>';
  }

  function renderUiSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    return (
      '<div class="settings-section">' +
      '<h1>Apparence</h1><div id="theme-picker">' + themePicker(s.theme || "vedr") + '</div>' +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-ui-avatars">Avatars d’auteurs</label><div class="settings-control"><label class="settings-check"><input id="set-ui-avatars" type="checkbox" data-setting="showAvatars"' +
      (s.showAvatars ? " checked" : "") +
      "> Afficher les avatars des auteurs dans le graphe de commits</label></div></div>" +
      '<div class="settings-row"><label for="set-ui-smart">Smart Branch Visibility</label><div class="settings-control"><label class="settings-check"><input id="set-ui-smart" type="checkbox" data-setting="smartBranchVisibility"' +
      (s.smartBranchVisibility ? " checked" : "") +
      "> Masquer les badges distants redondants pour alléger le graphe</label></div></div>" +
      '<div class="settings-row"><label for="set-ui-compact">Densité compacte</label><div class="settings-control"><label class="settings-check"><input id="set-ui-compact" type="checkbox" data-setting="compactRows"' +
      (s.compactRows ? " checked" : "") +
      "> Réduire l’espacement des listes secondaires</label></div></div>" +
      "</div></div>"
    );
  }

  function renderSigningSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    return (
      '<div class="settings-section">' +
      "<h1>Signature de commits</h1>" +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-gpg-fmt">Format de signature</label><div class="settings-control"><select id="set-gpg-fmt" data-setting="gpgFormat">' +
      '<option value="openpgp"' +
      (s.gpgFormat !== "ssh" ? " selected" : "") +
      '>OPENPGP</option><option value="ssh"' +
      (s.gpgFormat === "ssh" ? " selected" : "") +
      ">SSH</option></select></div></div>" +
      '<div class="settings-row"><label for="set-gpg-prog">Programme GPG</label><div class="settings-control"><input id="set-gpg-prog" type="text" data-setting="gpgProgram" value="' +
      esc(s.gpgProgram || "gpg") +
      '" placeholder="gpg"></div></div>' +
      '<div class="settings-row"><label for="set-sign-key">Clé de signature</label><div class="settings-control"><input id="set-sign-key" type="text" data-setting="signingKey" value="' +
      esc(s.signingKey || "") +
      '" placeholder="ID de clé GPG ou chemin clé SSH .pub"></div></div>' +
      '<div class="settings-row"><label for="set-sign-commits">Commits signés par défaut</label><div class="settings-control"><label class="settings-check"><input id="set-sign-commits" type="checkbox" data-setting="signCommitsByDefault"' +
      (s.signCommitsByDefault ? " checked" : "") +
      "> Signer les commits automatiquement</label></div></div>" +
      '<div class="settings-row"><label for="set-sign-tags">Tags signés par défaut</label><div class="settings-control"><label class="settings-check"><input id="set-sign-tags" type="checkbox" data-setting="signTagsByDefault"' +
      (s.signTagsByDefault ? " checked" : "") +
      "> Signer les tags automatiquement</label></div></div>" +
      "</div></div>"
    );
  }

  function renderEditorSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    return (
      '<div class="settings-section">' +
      "<h1>Éditeur & Diff</h1>" +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-ed-font">Police monospace</label><div class="settings-control"><select id="set-ed-font" data-setting="editorFont">' +
      ["JetBrains Mono", "SF Mono", "Monaco", "Menlo"]
        .map(
          (f) => '<option value="' + f + '"' + (s.editorFont === f ? " selected" : "") + ">" + f + "</option>"
        )
        .join("") +
      "</select></div></div>" +
      '<div class="settings-row"><label for="set-ed-size">Taille de police (px)</label><div class="settings-control"><input id="set-ed-size" type="number" min="9" max="24" data-setting="editorFontSize" value="' +
      esc(s.editorFontSize ?? 12) +
      '"></div></div>' +
      '<div class="settings-row"><label for="set-ed-tab">Taille de tabulation</label><div class="settings-control"><input id="set-ed-tab" type="number" min="1" max="8" data-setting="tabSize" value="' +
      esc(s.tabSize ?? 4) +
      '"></div></div>' +
      '<div class="settings-row"><label for="set-ed-eol">Fin de ligne</label><div class="settings-control"><select id="set-ed-eol" data-setting="eol">' +
      '<option value="LF"' +
      (s.eol !== "CRLF" ? " selected" : "") +
      '>LF</option><option value="CRLF"' +
      (s.eol === "CRLF" ? " selected" : "") +
      ">CRLF</option></select></div></div>" +
      '<div class="settings-row"><label for="set-ed-diff">Mode Diff par défaut</label><div class="settings-control"><select id="set-ed-diff" data-setting="defaultDiffMode">' +
      [
        ["split", "Split (côte à côte)"],
        ["inline", "Inline (unifié)"],
        ["hunk", "Hunk (blocs)"],
      ]
        .map(
          ([v, l]) =>
            '<option value="' + v + '"' + (s.defaultDiffMode === v ? " selected" : "") + ">" + l + "</option>"
        )
        .join("") +
      "</select></div></div>" +
      '<div class="settings-row"><label for="set-ed-hl">Coloration syntaxique</label><div class="settings-control"><label class="settings-check"><input id="set-ed-hl" type="checkbox" data-setting="syntaxHighlighting"' +
      (s.syntaxHighlighting !== false ? " checked" : "") +
      "> Activer la coloration syntaxique dans les diffs</label></div></div>" +
      '<div class="settings-row"><label for="set-ed-ln">Numéros de ligne</label><div class="settings-control"><label class="settings-check"><input id="set-ed-ln" type="checkbox" data-setting="showLineNumbers"' +
      (s.showLineNumbers !== false ? " checked" : "") +
      "> Afficher les numéros de ligne</label></div></div>" +
      '<div class="settings-row"><label for="set-ed-wrap">Retour à la ligne (Word Wrap)</label><div class="settings-control"><label class="settings-check"><input id="set-ed-wrap" type="checkbox" data-setting="wordWrap"' +
      (s.wordWrap ? " checked" : "") +
      "> Activer le retour à la ligne automatique</label></div></div>" +
      "</div></div>"
    );
  }

  function renderTerminalSection() {
    /** @type {Partial<AppSettings>} */
    const s = settings || {};
    return (
      '<div class="settings-section">' +
      "<h1>Terminal intégré</h1>" +
      '<div class="settings-form-rows">' +
      '<div class="settings-row"><label for="set-term-shell">Shell</label><div class="settings-control"><input id="set-term-shell" type="text" data-setting="terminalShell" value="' +
      esc(s.terminalShell || "/bin/zsh") +
      '"></div></div>' +
      '<div class="settings-row"><label for="set-term-size">Taille de police (px)</label><div class="settings-control"><input id="set-term-size" type="number" min="9" max="24" data-setting="terminalFontSize" value="' +
      esc(s.terminalFontSize ?? 12) +
      '"></div></div>' +
      "</div></div>"
    );
  }

  function renderRepoHooksSection() {
    const repo = getRepo();
    if (!repo || !repoSettings) {
      return '<div class="settings-section"><h1>Git Hooks</h1><p class="settings-lead">Ouvrez un dépôt pour configurer ses hooks Git.</p></div>';
    }
    return (
      '<div class="settings-section">' +
      "<h1>Git Hooks · " +
      esc(repo.name) +
      "</h1>" +
      '<p class="settings-lead">Configurez le répertoire des hooks Git (ex. <code>.husky/_</code>) pour ce dépôt et ses worktrees liés.</p>' +
      '<form id="set-repo-hooks-form" class="settings-form-rows">' +
      '<div class="settings-row"><label for="repo-hooks-path">Répertoire Git Hooks</label><div class="settings-control"><input id="repo-hooks-path" name="hooksPath" type="text" value="' +
      esc(repoSettings.hooksPath || "") +
      '" placeholder=".husky/_ ou .git/hooks"><small>Laissez vide pour utiliser <code>.git/hooks</code> par défaut.</small></div></div>' +
      '<div class="settings-row"><label for="repo-skip-hooks">Ignorer les hooks</label><div class="settings-control"><label class="settings-check"><input id="repo-skip-hooks" name="skipHooks" type="checkbox"' +
      (repoSettings.skipHooksByDefault ? " checked" : "") +
      "> Ignorer les hooks Git par défaut lors des commits</label></div></div>" +
      '<div class="pm-form-actions"><button type="submit" class="button compare-button">Enregistrer pour ce dépôt</button></div>' +
      "</form></div>"
    );
  }

  function renderRepoCommitSection() {
    const repo = getRepo();
    if (!repo || !repoSettings) {
      return '<div class="settings-section"><h1>Commit</h1><p class="settings-lead">Ouvrez un dépôt pour configurer son identité locale.</p></div>';
    }
    return (
      '<div class="settings-section">' +
      "<h1>Commit · " +
      esc(repo.name) +
      "</h1>" +
      '<p class="settings-lead">Configuration Git locale (<code>.git/config</code>) prioritaire pour ce dépôt.</p>' +
      '<form id="set-repo-commit-form" class="settings-form-rows">' +
      '<div class="settings-row"><label for="repo-user-name">user.name</label><div class="settings-control"><input id="repo-user-name" name="userName" type="text" value="' +
      esc(repoSettings.userName || "") +
      '" placeholder="Hérite du profil / .gitconfig"></div></div>' +
      '<div class="settings-row"><label for="repo-user-email">user.email</label><div class="settings-control"><input id="repo-user-email" name="userEmail" type="text" value="' +
      esc(repoSettings.userEmail || "") +
      '" placeholder="Hérite du profil / .gitconfig"></div></div>' +
      '<div class="settings-row"><label for="repo-sign-commits">Signature des commits</label><div class="settings-control"><label class="settings-check"><input id="repo-sign-commits" name="signCommits" type="checkbox"' +
      (repoSettings.signCommits ? " checked" : "") +
      "> Activer <code>commit.gpgsign</code> sur ce dépôt</label></div></div>" +
      '<div class="pm-form-actions">' +
      '<button type="button" class="button" data-repo-fill-profile>Remplir depuis le profil actif</button>' +
      '<button type="submit" class="button compare-button">Enregistrer dans .git/config</button>' +
      "</div></form></div>"
    );
  }

  function renderRepoLfsSection() {
    const repo = getRepo();
    if (!repo) {
      return '<div class="settings-section"><h1>Git LFS</h1><p class="settings-lead">Ouvrez un dépôt pour consulter son état Git LFS.</p></div>';
    }
    return (
      '<div class="settings-section">' +
      "<h1>Git LFS · " +
      esc(repo.name) +
      "</h1>" +
      '<div class="settings-card">' +
      (lfsStatus
        ? "<p><strong>Git LFS installé :</strong> " +
          (lfsStatus.installed ? "Oui ✓" : "Non") +
          "</p><p><strong>Fichiers suivis :</strong> " +
          esc(lfsStatus.files.length) +
          "</p>"
        : "<p class='muted'>État Git LFS indisponible.</p>") +
      "</div></div>"
    );
  }

  function renderRepoSparseSection() {
    const repo = getRepo();
    if (!repo || !repoSettings) {
      return '<div class="settings-section"><h1>Sparse Checkout</h1><p class="settings-lead">Ouvrez un dépôt pour consulter les règles Sparse Checkout.</p></div>';
    }
    const pats = repoSettings.sparsePatterns;
    return (
      '<div class="settings-section">' +
      "<h1>Sparse Checkout · " +
      esc(repo.name) +
      "</h1>" +
      '<div class="settings-card">' +
      (pats.length
        ? "<p>Motifs Sparse Checkout actifs :</p><pre>" + esc(pats.join("\n")) + "</pre>"
        : "<p class='muted'>Sparse Checkout n’est pas actif sur ce dépôt (tous les fichiers sont extraits).</p>") +
      "</div></div>"
    );
  }

  function renderBody() {
    switch (activeSection) {
      case "updates":
        return updates.html();
      case "general":
        return renderGeneralSection();
      case "profiles":
        return renderProfilesSection();
      case "ssh":
        return renderSshSection();
      case "integrations":
        return renderIntegrationsSection();
      case "external":
        return renderExternalSection();
      case "notifications":
        return renderNotificationsSection();
      case "ui":
        return renderUiSection();
      case "signing":
        return renderSigningSection();
      case "editor":
        return renderEditorSection();
      case "terminal":
        return renderTerminalSection();
      case "repo-hooks":
        return renderRepoHooksSection();
      case "repo-commit":
        return renderRepoCommitSection();
      case "repo-lfs":
        return renderRepoLfsSection();
      case "repo-sparse":
        return renderRepoSparseSection();
      default:
        return renderGeneralSection();
    }
  }

  function render() {
    if (!view || !visible) return;
    const pState = profiles.getState();
    const repo = getRepo();
    const profileOptions = pState.profiles
      .map(
        (p) =>
          '<option value="' +
          esc(p.id) +
          '"' +
          (p.id === pState.activeProfileId ? " selected" : "") +
          ">" +
          esc(p.name) +
          "</option>"
      )
      .join("");

    const needle = navFilter.trim().toLowerCase();
    const groups = ["Général", "Comptes & Sécurité", "Interface & Outils"];
    const navHtml = groups
      .map((grp) => {
        const items = GLOBAL_SECTIONS.filter(
          (item) => item.group === grp && (!needle || item.label.toLowerCase().includes(needle) || grp.toLowerCase().includes(needle))
        );
        if (!items.length) return "";
        return (
          '<div class="settings-nav-group-label">' +
          esc(grp) +
          "</div>" +
          items
            .map(
              (item) =>
                '<button type="button" class="settings-nav-item' +
                (activeSection === item.id ? " is-active" : "") +
                '" data-settings-nav="' +
                item.id +
                '">' +
                icon(item.icon, true) +
                "<span>" +
                esc(item.label) +
                "</span></button>"
            )
            .join("")
        );
      })
      .join("");

    const filteredRepoSections = REPO_SECTIONS.filter(
      (item) => !needle || item.label.toLowerCase().includes(needle) || "dépôt".includes(needle)
    );
    const repoNavHtml =
      repo && filteredRepoSections.length
        ? '<div class="settings-nav-group-label">Préférences du dépôt</div>' +
          '<div class="settings-repo-pill">' +
          icon("folder", true) +
          "<span>" +
          esc(repo.name) +
          "</span></div>" +
          filteredRepoSections
            .map(
              (item) =>
                '<button type="button" class="settings-nav-item' +
                (activeSection === item.id ? " is-active" : "") +
                '" data-settings-nav="' +
                item.id +
                '">' +
                icon(item.icon, true) +
                "<span>" +
                esc(item.label) +
                "</span></button>"
            )
            .join("")
        : "";

    const activeFilter = view.querySelector("#settings-nav-filter");
    const hadFilterFocus = activeFilter instanceof HTMLInputElement && document.activeElement === activeFilter;
    const filterSel = hadFilterFocus ? [activeFilter.selectionStart, activeFilter.selectionEnd] : null;

    view.innerHTML =
      '<aside class="settings-sidebar">' +
      '<button type="button" id="settings-exit" class="settings-exit-btn">' +
      icon("back", true) +
      "<span>Quitter les préférences</span></button>" +
      '<label class="settings-nav-search">' +
      icon("search", true) +
      '<input id="settings-nav-filter" type="search" aria-label="Filtrer les préférences" placeholder="Filtrer…" value="' +
      esc(navFilter) +
      '" autocomplete="off"></label>' +
      '<div class="settings-profile-box">' +
      '<label for="settings-profile-select">Profil actif</label>' +
      '<select id="settings-profile-select">' +
      profileOptions +
      "</select></div>" +
      '<nav class="settings-nav" aria-label="Sections des préférences">' +
      navHtml +
      repoNavHtml +
      "</nav></aside>" +
      '<div class="settings-main">' +
      '<p id="settings-feedback" class="settings-feedback' +
      (feedback?.isError ? " is-error" : "") +
      '" role="status"' +
      (feedback ? "" : " hidden") +
      ">" +
      esc(feedback?.text || "") +
      "</p>" +
      renderBody() +
      "</div>";

    if (hadFilterFocus) {
      const nextFilter = view.querySelector("#settings-nav-filter");
      if (nextFilter instanceof HTMLInputElement) {
        nextFilter.focus({ preventScroll: true });
        if (filterSel && filterSel[0] !== null && filterSel[1] !== null) {
          nextFilter.setSelectionRange(filterSel[0], filterSel[1]);
        }
      }
    }
  }

  view?.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.id === "settings-nav-filter") {
      navFilter = event.target.value;
      render();
    }
  });

  view?.addEventListener("click", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      const btn = event.target.closest("button");
      if (!btn) return;
      if (btn.id === "update-check") return updates.check();
      if (btn.id === "update-older") return updates.check(true);
      if (btn.id === "update-notes") return updates.notes();
      if (btn.id === "update-install") return updates.install();
      if (btn.id === "settings-exit") {
        close();
        return;
      }
      if (btn.dataset.settingsNav) {
        activeSection = btn.dataset.settingsNav;
        feedback = null;
        await loadSectionData(activeSection);
        render();
        return;
      }
      if (btn.dataset.intProvider) {
        activeProviderTab = btn.dataset.intProvider;
        feedback = null;
        render();
        return;
      }
      if (btn.dataset.setActivateProfile) {
        await profiles.switchProfile(btn.dataset.setActivateProfile);
        render();
        return;
      }
      if (btn.dataset.setEditProfile) {
        editingProfileId = btn.dataset.setEditProfile;
        includePreview = null;
        render();
        return;
      }
      if (btn.hasAttribute("data-set-add-profile")) {
        editingProfileId = "";
        includePreview = null;
        render();
        return;
      }
      if (btn.hasAttribute("data-set-cancel-profile")) {
        editingProfileId = null;
        includePreview = null;
        render();
        return;
      }
      if (btn.dataset.scheme || btn.dataset.family) {
        const picker = view.querySelector("#theme-picker");
        if (!picker) return;
        const family = btn.dataset.family ?? picker.querySelector('[data-family][aria-pressed="true"]')?.getAttribute("data-family");
        const mode = btn.dataset.scheme ?? picker.querySelector('[data-scheme][aria-pressed="true"]')?.getAttribute("data-scheme");
        if (!family || !mode) return;
        const picked = themeId(family, mode);
        picker.innerHTML = themePicker(picked);
        const selector = btn.dataset.scheme ? '[data-scheme][aria-pressed="true"]' : '[data-family][aria-pressed="true"]';
        picker.querySelector(selector)?.closest("button")?.focus({ preventScroll: true });
        await saveSettings({ theme: picked });
        return;
      }
      if (btn.dataset.setDeleteProfile) {
        if (btn.dataset.armed !== "true") {
          btn.dataset.armed = "true";
          btn.textContent = "Confirmer ?";
          setFeedback("Cliquez à nouveau sur « Confirmer ? » pour supprimer ce profil.");
          setTimeout(() => {
            if (btn.isConnected && btn.dataset.armed === "true") {
              delete btn.dataset.armed;
              btn.textContent = "Supprimer";
            }
          }, 4500);
          return;
        }
        try {
          await profiles.call("deleteProfile", { id: btn.dataset.setDeleteProfile });
          await profiles.load();
          if (editingProfileId === btn.dataset.setDeleteProfile) editingProfileId = null;
          render();
          setFeedback("Profil supprimé.");
        } catch (err) {
          setFeedback(String(err), true);
        }
        return;
      }
      if (btn.hasAttribute("data-set-preview-includeif")) {
        const form = view.querySelector("#set-profile-form");
        if (!(form instanceof HTMLFormElement)) return;
        const fd = new FormData(form);
        const cloneDir = formText(fd, "defaultCloneDir").trim();
        const repoPath = getRepo()?.path;
        const prefix = cloneDir || (repoPath ? repoPath.split("/").slice(0, -1).join("/") + "/" : "~/Documents/work/");
        try {
          includePreview = await profiles.call("previewIncludeIf", {
            profileSlug: formText(fd, "id") || formText(fd, "name") || "profile",
            gitdirPrefix: prefix,
            name: formText(fd, "gitName"),
            email: formText(fd, "gitEmail"),
            signingKey: formText(fd, "signingKey").trim() || null,
          });
          render();
        } catch (err) {
          setFeedback(String(err), true);
        }
        return;
      }
      if (btn.hasAttribute("data-set-write-includeif") && includePreview) {
        const form = view.querySelector("#set-profile-form");
        if (!(form instanceof HTMLFormElement)) return;
        const fd = new FormData(form);
        const cloneDir = formText(fd, "defaultCloneDir").trim();
        const repoPath = getRepo()?.path;
        const prefix = cloneDir || (repoPath ? repoPath.split("/").slice(0, -1).join("/") + "/" : "~/Documents/work/");
        try {
          await profiles.call("writeIncludeIf", {
            profileSlug: formText(fd, "id") || formText(fd, "name") || "profile",
            gitdirPrefix: prefix,
            name: formText(fd, "gitName"),
            email: formText(fd, "gitEmail"),
            signingKey: formText(fd, "signingKey").trim() || null,
          });
          includePreview = null;
          discoveredIdentities = (await profiles.call("discoverIdentities").catch(() => [])) || [];
          render();
          setFeedback("Règle includeIf écrite dans ~/.gitconfig.");
        } catch (err) {
          setFeedback(String(err), true);
        }
        return;
      }
      if (btn.hasAttribute("data-set-pick-ssh")) {
        await saveSettings({
          sshPrivateKey: btn.dataset.setPickSsh || "",
          sshPublicKey: btn.dataset.setPickPub || "",
        });
        render();
        return;
      }
      if (btn.hasAttribute("data-set-apply-ssh") && sshPreview) {
        const form = view.querySelector("#set-ssh-alias-form");
        if (!(form instanceof HTMLFormElement)) return;
        const fd = new FormData(form);
        try {
          await profiles.call("applySshConfig", {
            hostAlias: formText(fd, "hostAlias"),
            hostname: formText(fd, "hostname"),
            identityFile: formText(fd, "identityFile"),
          });
          sshPreview = null;
          render();
          setFeedback("Configuration ~/.ssh/config mise à jour.");
        } catch (err) {
          setFeedback(String(err), true);
        }
        return;
      }
      if (btn.hasAttribute("data-oauth-cancel")) {
        stopOAuthPolling(true);
        render();
        setFeedback("Connexion OAuth annulée.");
        return;
      }
      if (btn.dataset.copyText) {
        navigator.clipboard.writeText(btn.dataset.copyText).catch(() => {});
        setFeedback("Copié dans le presse-papiers : " + btn.dataset.copyText);
        return;
      }
      if (btn.dataset.intTest) {
        try {
          const user = await profiles.call("testForgeAccount", { id: btn.dataset.intTest });
          if (!user) return;
          await profiles.load();
          render();
          setFeedback("Connexion réussie : @" + user.username + (user.name ? " (" + user.name + ")" : ""));
        } catch (err) {
          setFeedback("Échec de connexion : " + String(err), true);
        }
        return;
      }
      if (btn.dataset.intDisconnect) {
        if (btn.dataset.armed !== "true") {
          btn.dataset.armed = "true";
          btn.textContent = "Confirmer ?";
          setFeedback("Cliquez à nouveau sur « Confirmer ? » pour déconnecter ce compte et supprimer le jeton du coffre du système.");
          setTimeout(() => {
            if (btn.isConnected && btn.dataset.armed === "true") {
              delete btn.dataset.armed;
              btn.textContent = "Déconnecter";
            }
          }, 4500);
          return;
        }
        try {
          await profiles.call("deleteForgeAccount", { id: btn.dataset.intDisconnect });
          await profiles.load();
          render();
          setFeedback("Compte déconnecté et supprimé du coffre du système.");
        } catch (err) {
          setFeedback(String(err), true);
        }
        return;
      }
      if (btn.hasAttribute("data-repo-fill-profile")) {
        const active = profiles.activeProfile();
        if (active) {
          const nameInput = view.querySelector("#repo-user-name");
          const emailInput = view.querySelector("#repo-user-email");
          if (nameInput instanceof HTMLInputElement && active.gitName) nameInput.value = active.gitName;
          if (emailInput instanceof HTMLInputElement && active.gitEmail) emailInput.value = active.gitEmail;
          setFeedback("Champs pré-remplis depuis le profil « " + active.name + " ». Cliquez sur Enregistrer pour appliquer.");
        }
      }
    })().catch((/** @type {unknown} */ error) => { setFeedback(String(error), true); });
  });

  view?.addEventListener("change", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      const target = event.target;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) return;
      if (target instanceof HTMLSelectElement && target.id.startsWith("update-")) {
        updates.change(target);
        return;
      }
      if (target.id === "settings-profile-select") {
        await profiles.switchProfile(target.value);
        render();
        return;
      }
      const key = target.dataset.setting;
      if (!key) return;
      let value;
      if (target instanceof HTMLInputElement && target.type === "checkbox") value = target.checked;
      else if (target.type === "number") value = Number(target.value) || 0;
      else value = target.value;
      await saveSettings({ [key]: value });
    })().catch((/** @type {unknown} */ error) => { setFeedback(String(error), true); });
  });

  view?.addEventListener("submit", (event) => {
    void (async () => {
      if (!(event.target instanceof HTMLFormElement)) return;
      event.preventDefault();
      const form = event.target;
      const formId = form.getAttribute("id");
      const fd = new FormData(form);

      if (formId === "set-profile-form") {
        /** @param {FormDataEntryValue | null} raw */
        const splitList = (raw) =>
          (typeof raw === "string" ? raw : "")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
        const existing = profiles.getState().profiles.find((p) => p.id === formText(fd, "id"));
        try {
          await profiles.call("saveProfile", {
            profile: {
              id: formText(fd, "id"),
              name: formText(fd, "name"),
              color: formText(fd, "color") || "#2DD4BF",
              gitName: formText(fd, "gitName"),
              gitEmail: formText(fd, "gitEmail"),
              signingKey: formText(fd, "signingKey").trim() || null,
              defaultCloneDir: formText(fd, "defaultCloneDir").trim() || null,
              folderPatterns: splitList(fd.get("folderPatterns")),
              remotePatterns: splitList(fd.get("remotePatterns")),
              openTabs: existing?.openTabs || [],
              activeTab: existing?.activeTab || null,
            },
          });
          await profiles.load();
          editingProfileId = null;
          render();
          setFeedback("Profil enregistré.");
        } catch (err) {
          setFeedback(String(err), true);
        }
      } else if (formId === "set-oauth-form") {
        const clientId = formText(fd, "clientId").trim();
        const clientIdKey = formText(fd, "clientIdKey");
        const tabId = formText(fd, "tabId") || activeProviderTab;
        const provider = formText(fd, "provider") || "gitlab";
        try {
          if (clientId && clientIdKey) {
            await saveSettings({ [clientIdKey]: clientId });
          }
          const started = await profiles.call("startOAuthLogin", {
            name: formText(fd, "name"),
            provider,
            baseUrl: formText(fd, "baseUrl"),
            clientId,
            profileId: formText(fd, "profileId") || null,
          });
          if (started?.sessionId) {
            startOAuthPolling({ ...started, tabId });
            render();
            setFeedback(
              started.userCode
                ? "Navigateur ouvert — collez le code " + started.userCode + " sur GitHub."
                : "Navigateur ouvert — validez l’autorisation sur GitLab."
            );
          }
        } catch (err) {
          setFeedback("Impossible de démarrer OAuth : " + String(err), true);
        }
      } else if (formId === "set-integration-form") {
        try {
          await profiles.call("saveForgeAccount", {
            id: null,
            name: formText(fd, "name"),
            provider: formText(fd, "provider") || "gitlab",
            baseUrl: formText(fd, "baseUrl"),
            username: null,
            profileId: formText(fd, "profileId") || null,
            token: formText(fd, "token"),
          });
          await profiles.load();
          render();
          setFeedback("Compte connecté et jeton enregistré dans le coffre du système.");
          onStatus?.("Compte Forge connecté.");
        } catch (err) {
          setFeedback(String(err), true);
        }
      } else if (formId === "set-ssh-alias-form") {
        try {
          sshPreview = await profiles.call("previewSshConfig", {
            hostAlias: formText(fd, "hostAlias"),
            hostname: formText(fd, "hostname"),
            identityFile: formText(fd, "identityFile"),
          });
          render();
        } catch (err) {
          setFeedback(String(err), true);
        }
      } else if (formId === "set-repo-hooks-form") {
        const repo = getRepo();
        if (!repo) return;
        try {
          repoSettings = await callSettings("saveRepoSettings", {
            repoPath: repo.path,
            hooksPath: formText(fd, "hooksPath"),
            skipHooksByDefault: fd.get("skipHooks") === "on",
            userName: null,
            userEmail: null,
            signCommits: null,
            signingKey: null,
          });
          render();
          setFeedback("Configuration Git Hooks enregistrée pour " + repo.name + ".");
        } catch (err) {
          setFeedback(String(err), true);
        }
      } else if (formId === "set-repo-commit-form") {
        const repo = getRepo();
        if (!repo) return;
        try {
          repoSettings = await callSettings("saveRepoSettings", {
            repoPath: repo.path,
            hooksPath: null,
            skipHooksByDefault: null,
            userName: formText(fd, "userName"),
            userEmail: formText(fd, "userEmail"),
            signCommits: fd.get("signCommits") === "on",
            signingKey: null,
          });
          await profiles.checkIdentityForRepo(repo.path);
          render();
          setFeedback("Identité locale enregistrée dans .git/config.");
        } catch (err) {
          setFeedback(String(err), true);
        }
      }
    })().catch((/** @type {unknown} */ error) => { setFeedback(String(error), true); });
  });

  return {
    load,
    open,
    close,
    isOpen: () => visible,
    currentSection: () => visible ? activeSection : null,
    getSettings: () => settings,
  };
}
