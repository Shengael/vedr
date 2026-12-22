// Cross-repo Launchpad dashboard:
// - Priority "My MR/PRs" (6 actionable groups + direct Merge)
// - Whitelisted "Projets suivis" (all open MRs on managed projects even when unassigned)
// - Lightweight in-app visual notification bell for new / updated MRs
// - WIPs, My Issues, All, Snoozed, and workspace/forge/label/text filters.

/** @param {import("./forge-contracts.js").LaunchpadControls} options */
export function createLaunchpadController({
  $,
  esc,
  icon,
  invoke,
  onOpenRepoPath,
  onOpenLaunchpadView,
  onStatus,
  getActiveProfileId,
  getWorkspaces,
  hasForgeAccounts,
}) {
  const containerElement = $("#launchpad-view");
  const container = containerElement instanceof HTMLElement ? containerElement : null;
  const badgeElement = $("#launchpad-badge");
  const badge = badgeElement instanceof HTMLElement ? badgeElement : null;
  const notifBtnElement = $("#notifications-btn");
  const notifBtn = notifBtnElement instanceof HTMLElement ? notifBtnElement : null;
  const notifBadgeElement = $("#notifications-badge");
  const notifBadge = notifBadgeElement instanceof HTMLElement ? notifBadgeElement : null;
  const notifPopoverElement = $("#notifications-popover");
  const notifPopover = notifPopoverElement instanceof HTMLElement ? notifPopoverElement : null;

  let activeTab = "mrs"; // "mrs" | "watched" | "wips" | "issues" | "all" | "snoozed"
  let forgeFilter = "all";
  let workspaceFilter = "all";
  let labelFilter = "";
  let textFilter = "";
  let whitelistOpen = false;
  let whitelistQuery = "";
  let wlDropdownOpen = false;
  let wlHighlightIndex = 0;
  let wlFetchingCount = 0;
  let notifOpen = false;
  /** @type {import("./forge-contracts.js").LaunchpadFeed | null} */
  let feed = null;
  let loading = false;
  let lastUnread = 0;

  /**
   * @template {keyof import("./forge-contracts.js").LaunchpadResponses} Action
   * @param {Action} action
   * @param {Record<string, unknown>} params
   * @returns {Promise<import("./forge-contracts.js").LaunchpadResponses[Action] | null>}
   */
  async function call(action, params = {}) {
    if (!invoke) return null;
    return invoke("launchpad_request", { request: { action, ...params } });
  }

  /** @param {Pick<import("./forge-contracts.js").LaunchpadFeed, "inAppNotifications" | "unreadNotifications"> | null} data */
  function updateNotificationUi(data) {
    const unread = data?.unreadNotifications || 0;
    if (notifBadge) {
      notifBadge.textContent = unread > 99 ? "99+" : String(unread);
      notifBadge.hidden = unread === 0;
    }
    if (notifBtn) {
      notifBtn.classList.toggle("has-unread", unread > 0);
    }
    if (unread > lastUnread && data?.inAppNotifications.length) {
      const latest = data.inAppNotifications.at(0);
      if (latest) {
        onStatus?.("Launchpad · " + latest.title + " (" + latest.subtitle + ")");
      }
    }
    lastUnread = unread;
    if (notifOpen) renderNotificationsPopover();
  }

  function renderNotificationsPopover() {
    if (!notifPopover) return;
    if (!notifOpen) {
      notifPopover.hidden = true;
      notifBtn?.setAttribute("aria-expanded", "false");
      return;
    }
    const items = feed?.inAppNotifications || [];
    const unreadCount = items.filter((n) => !n.read).length;
    /** @param {number} ts */
    const formatRelative = (ts) => {
      if (!ts) return "";
      const sec = Math.max(0, Math.round((Date.now() - ts * 1000) / 1000));
      if (sec < 60) return "à l’instant";
      const min = Math.round(sec / 60);
      if (min < 60) return "il y a " + String(min) + " min";
      const h = Math.round(min / 60);
      return h < 24 ? "il y a " + String(h) + " h" : "il y a " + String(Math.round(h / 24)) + " j";
    };
    const listHtml = items.length
      ? items
          .map(
            (n) =>
              '<button type="button" class="notif-item' +
              (n.read ? "" : " is-unread") +
              '" data-notif-jump="' +
              esc(n.mrId) +
              '">' +
              '<span class="notif-dot ' +
              (n.kind === "new_mr" ? "is-new" : "is-updated") +
              '" aria-hidden="true"></span>' +
              '<span class="notif-body">' +
              '<strong class="notif-title">' +
              esc(n.title) +
              "</strong>" +
              '<span class="notif-sub">' +
              esc(n.subtitle) +
              (n.timestamp ? " · " + formatRelative(n.timestamp) : "") +
              "</span></span></button>"
          )
          .join("")
      : '<p class="notif-empty">Aucune nouvelle activité MR / PR depuis l’ouverture de Vedr.</p>';

    notifPopover.innerHTML =
      '<div class="notif-head">' +
      "<strong>Notifications MR / PR</strong>" +
      '<div class="notif-head-actions">' +
      '<button type="button" class="button sidebar-mini-btn" data-notif-action="read-all"' +
      (unreadCount === 0 ? " disabled" : "") +
      ">Tout lu</button>" +
      '<button type="button" class="button sidebar-mini-btn" data-notif-action="clear"' +
      (items.length === 0 ? " disabled" : "") +
      ">Effacer</button>" +
      "</div></div>" +
      '<div class="notif-list">' +
      listHtml +
      "</div>";

    notifPopover.hidden = false;
    notifBtn?.setAttribute("aria-expanded", "true");
    if (notifBtn) {
      const rect = notifBtn.getBoundingClientRect();
      notifPopover.style.top = String(Math.round(rect.bottom + 5)) + "px";
      notifPopover.style.right = String(Math.max(8, Math.round(window.innerWidth - rect.right))) + "px";
    }
  }

  async function refresh({ silent = false } = {}) {
    if (!invoke || loading) return;
    loading = true;
    const profileId = getActiveProfileId?.();
    try {
      if (!silent) render();
      const data = await call("getFeed", {
        profileId: getActiveProfileId?.() || null,
        workspaceId: workspaceFilter === "all" ? null : workspaceFilter,
        forge: forgeFilter,
        label: labelFilter || null,
        query: textFilter || null,
      });
      if (data && profileId === getActiveProfileId?.()) {
        feed = data;
        const readyCount = data.groups.readyToMerge.length;
        if (badge) {
          badge.textContent = String(readyCount);
          badge.hidden = readyCount === 0;
        }
        updateNotificationUi(data);
        if (!silent && data.notifications.length) {
          onStatus?.("Launchpad · " + data.notifications[0]);
        }
      }
    } catch (err) {
      if (!silent) onStatus?.("Launchpad indisponible : " + String(err));
    } finally {
      loading = false;
      try {
        if (!silent || (container && !container.hidden)) render();
      } catch (renderErr) {
        onStatus?.("Erreur d’affichage du Launchpad : " + String(renderErr));
      }
    }
  }

  /** @param {import("./forge-contracts.js").CiState | undefined} state */
  function ciPill(state) {
    const map = {
      success: ["ci-ok", "CI ✓"],
      failed: ["ci-fail", "CI ✗"],
      running: ["ci-run", "CI ⟳"],
      pending: ["ci-wait", "CI …"],
      none: ["ci-none", "—"],
    };
    const [cls, text] = (state && state in map ? map[state] : map.none);
    return '<span class="lp-ci ' + cls + '">' + text + "</span>";
  }

  /** @param {import("./forge-contracts.js").ForgeMergeRequest} mr */
  function renderMrCard(mr, { allowMerge = false, snoozed = false, watched = false } = {}) {
    const stats =
      mr.additions != null || mr.deletions != null
        ? '<span class="lp-stats"><span class="add">+' +
          String(mr.additions ?? 0) +
          '</span> <span class="del">−' +
          String(mr.deletions ?? 0) +
          "</span></span>"
        : "";
    const labels = (Array.isArray(mr.labels) ? mr.labels : [])
      .slice(0, 4)
      .map((l) => '<span class="lp-label">' + esc(l) + "</span>")
      .join("");
    const reviewers = Array.isArray(mr.reviewers) ? mr.reviewers : [];
    const mergeControls = allowMerge
      ? '<div class="lp-merge-group">' +
        '<select class="lp-merge-method" data-lp-method="' +
        esc(mr.id) +
        '" aria-label="Méthode de merge"><option value="merge">Merge</option><option value="squash">Squash</option><option value="rebase">Rebase</option></select>' +
        '<button type="button" class="button compare-button" data-lp-merge="' +
        esc(mr.id) +
        '" data-account="' +
        esc(mr.accountId) +
        '" data-project="' +
        esc(mr.projectPath) +
        '" data-number="' +
        String(mr.number) +
        '">Merger</button></div>'
      : "";
    return (
      '<article class="lp-card' +
      (watched ? " is-watched" : "") +
      '" data-mr-id="' +
      esc(mr.id) +
      '">' +
      '<div class="lp-card-main">' +
      '<div class="lp-card-top">' +
      '<span class="lp-provider">' +
      esc(mr.provider === "gitlab" ? "GitLab" : "GitHub") +
      "</span>" +
      (watched ? '<span class="lp-watched-pill">Suivi</span>' : "") +
      '<code class="lp-ref">' +
      esc((mr.projectName || "") + (mr.reference || "")) +
      "</code>" +
      '<strong class="lp-title">' +
      esc(mr.title) +
      "</strong>" +
      ciPill(mr.ciState) +
      stats +
      "</div>" +
      '<div class="lp-card-meta">' +
      "<span>@" +
      esc(mr.author) +
      "</span>" +
      "<span><code>" +
      esc(mr.sourceBranch) +
      "</code> → <code>" +
      esc(mr.targetBranch) +
      "</code></span>" +
      (reviewers.length ? "<span>Relecteurs : " + esc(reviewers.join(", ")) + "</span>" : "") +
      labels +
      "</div></div>" +
      '<div class="lp-card-actions">' +
      mergeControls +
      (mr.webUrl
        ? '<button type="button" class="button" data-lp-open-url="' +
          esc(mr.webUrl) +
          '" title="Ouvrir la MR / PR dans le navigateur">' +
          icon("external", true) +
          "Ouvrir</button>"
        : "") +
      (mr.ciState === "failed" && mr.ciUrl
        ? '<button type="button" class="button" data-lp-open-url="' +
          esc(mr.ciUrl) +
          '" title="Ouvrir les logs CI dans le navigateur">Logs CI</button>'
        : "") +
      '<button type="button" class="button" data-lp-' +
      (snoozed ? "unsnooze" : "snooze") +
      '="' +
      esc(mr.id) +
      '">' +
      (snoozed ? "Réactiver" : "Mettre en pause") +
      "</button>" +
      "</div></article>"
    );
  }

  /** @param {string} id @param {string} title @param {import("./forge-contracts.js").ForgeMergeRequest[]} items */
  function renderGroup(id, title, items, opts = {}) {
    if (!items.length) return "";
    return (
      '<details class="hub-section lp-group" data-lp-group="' +
      esc(id) +
      '" open>' +
      '<summary class="hub-section-head">' +
      icon("chev", true) +
      '<span class="hub-section-title">' +
      esc(title) +
      '</span><span class="hub-section-count">' +
      String(items.length) +
      "</span></summary>" +
      '<div class="lp-group-body">' +
      items.map((mr) => renderMrCard(mr, opts)).join("") +
      "</div></details>"
    );
  }

  /** @param {unknown} entry */
  function bareTarget(entry) {
    const raw = typeof entry === "string" ? entry.trim() : "";
    if (raw.startsWith("group:")) return { path: raw.slice(6), isGroup: true };
    if (raw.startsWith("project:")) return { path: raw.slice(8), isGroup: false };
    const knownGroup = (feed?.suggestedTargets || []).some(
      (t) => t.kind === "group" && t.path.toLowerCase() === raw.toLowerCase()
    );
    return { path: raw, isGroup: knownGroup || !raw.includes("/") };
  }

  function filteredSuggestions() {
    const watchedBare = new Set(
      (feed?.watchedProjects || []).map((e) => bareTarget(e).path.toLowerCase())
    );
    const allTargets = (feed?.suggestedTargets || []).filter(
      (t) => !watchedBare.has(t.path.toLowerCase())
    );
    const needle = whitelistQuery.trim().toLowerCase();
    if (!needle) return allTargets.slice(0, 15);
    return allTargets
      .filter((t) => t.path.toLowerCase().includes(needle))
      .slice(0, 15);
  }

  function renderWlDropdownHtml() {
    if (!wlDropdownOpen) return "";
    const items = filteredSuggestions();
    const typed = whitelistQuery.trim();
    const rows = items.map((t, idx) => {
      const value = t.kind === "group" ? "group:" + t.path : t.path;
      const badgeHtml =
        t.kind === "group"
          ? '<span class="lp-wl-kind is-group">GROUPE</span>'
          : '<span class="lp-wl-kind is-project">PROJET</span>';
      const meta = t.kind === "group" ? String(t.count) + " dépôt" + (t.count > 1 ? "s" : "") : "";
      return (
        '<button type="button" class="lp-wl-option' +
        (idx === wlHighlightIndex ? " is-highlighted" : "") +
        '" data-wl-pick="' +
        esc(value) +
        '">' +
        badgeHtml +
        '<span class="lp-wl-opt-path">' +
        esc(t.path) +
        "</span>" +
        (meta ? '<span class="lp-wl-opt-meta">' + esc(meta) + "</span>" : "") +
        "</button>"
      );
    });
    if (
      typed &&
      !items.some((t) => t.path.toLowerCase() === typed.toLowerCase())
    ) {
      rows.push(
        '<button type="button" class="lp-wl-option is-custom" data-wl-pick="' +
          esc(typed) +
          '"><span class="lp-wl-kind is-group">+</span><span class="lp-wl-opt-path">Ajouter « ' +
          esc(typed) +
          " » (groupe ou projet)</span></button>"
      );
    }
    if (!rows.length) {
      return '<div id="lp-wl-dropdown" class="lp-wl-dropdown"><p class="lp-wl-empty">Tapez un groupe (ex. affluences/affluences-services) ou un projet…</p></div>';
    }
    return '<div id="lp-wl-dropdown" class="lp-wl-dropdown" role="listbox">' + rows.join("") + "</div>";
  }

  function updateWlDropdownInPlace() {
    const host = container?.querySelector("#lp-wl-dropdown-host");
    if (!host) return;
    host.innerHTML = renderWlDropdownHtml();
  }

  /** @param {import("./forge-contracts.js").ForgeMergeRequest} mr @param {string} entry */
  function mrMatchesEntry(mr, entry) {
    const { path, isGroup } = bareTarget(entry);
    const mp = (mr.projectPath || "").toLowerCase();
    const target = path.toLowerCase();
    if (!target) return false;
    if (mp === target) return true;
    return isGroup && mp.startsWith(target + "/");
  }

  /** @param {string} rawTarget */
  async function addWhitelistEntry(rawTarget) {
    const trimmed = rawTarget.trim();
    if (!trimmed) return;
    try {
      const updatedList = await call("addWatchedProject", { projectPath: trimmed });
      if (!feed) {
        whitelistQuery = "";
        wlDropdownOpen = false;
        await refresh();
        return;
      }
      if (Array.isArray(updatedList)) {
        feed.watchedProjects = updatedList;
      }
      const { path: displayPath } = bareTarget(trimmed);
      whitelistQuery = "";
      wlDropdownOpen = false;
      wlHighlightIndex = 0;
      wlFetchingCount++;
      render();
      onStatus?.("Ajouté à la Whitelist : " + displayPath);

      // Fast incremental fetch: 1 single Forge API request (zero WIP/disk rescan!)
      try {
        const res = await call("fetchWatchedTarget", {
          target: trimmed,
          profileId: getActiveProfileId?.() || null,
          forge: forgeFilter,
        });
        if (res) {
          const myIds = new Set();
          for (const list of Object.values({ ...feed.groups })) {
            for (const m of list) myIds.add(m.id);
          }
          const existingWatched = new Set(feed.watchedMrs.map((m) => m.id));
          const snoozedIds = new Set(feed.snoozedMrs.map((m) => m.id));
          const added = res.mrs.filter(
            (m) => !myIds.has(m.id) && !existingWatched.has(m.id) && !snoozedIds.has(m.id)
          );
          if (added.length) {
            feed.watchedMrs = [...added, ...feed.watchedMrs].sort((a, b) =>
              (b.updatedAt || "").localeCompare(a.updatedAt || "")
            );
            const allIds = new Set(feed.allMrs.map((m) => m.id));
            for (const m of added) {
              if (!allIds.has(m.id)) feed.allMrs.push(m);
            }
          }
          if (Array.isArray(res.inAppNotifications)) {
            feed.inAppNotifications = res.inAppNotifications;
            feed.unreadNotifications = res.unreadNotifications || 0;
            updateNotificationUi(feed);
          }
        }
      } catch (err) {
        onStatus?.("Erreur chargement MR pour " + displayPath + " : " + String(err));
      } finally {
        wlFetchingCount = Math.max(0, wlFetchingCount - 1);
        render();
      }
    } catch (err) {
      onStatus?.(String(err));
    }
  }

  /** @param {string} rawTarget */
  async function removeWhitelistEntry(rawTarget) {
    try {
      const updatedList = await call("removeWatchedProject", { projectPath: rawTarget });
      if (!feed) return;
      feed.watchedProjects = Array.isArray(updatedList) ? updatedList : [];
      const remaining = feed.watchedProjects;
      /** @param {import("./forge-contracts.js").ForgeMergeRequest} mr */
      const keepWatched = (mr) => remaining.some((entry) => mrMatchesEntry(mr, entry));
      const removedIds = new Set(
        feed.watchedMrs.filter((mr) => !keepWatched(mr)).map((mr) => mr.id)
      );
      feed.watchedMrs = feed.watchedMrs.filter((mr) => !removedIds.has(mr.id));
      feed.allMrs = feed.allMrs.filter((mr) => !removedIds.has(mr.id));
      render();
      onStatus?.("Retiré de la Whitelist : " + bareTarget(rawTarget).path);
    } catch (err) {
      onStatus?.(String(err));
    }
  }

  function renderWhitelistPanel() {
    if (!whitelistOpen) return "";
    const watched = feed?.watchedProjects || [];
    const pillsHtml = watched.length
      ? watched
          .map((entry) => {
            const { path, isGroup } = bareTarget(entry);
            return (
              '<span class="lp-wl-pill' +
              (isGroup ? " is-group" : "") +
              '">' +
              (isGroup ? '<span class="lp-wl-kind is-group">GROUPE</span>' : "") +
              "<code>" +
              esc(path) +
              '</code><button type="button" class="icon-button" data-wl-remove="' +
              esc(entry) +
              '" aria-label="Retirer ' +
              esc(path) +
              '">×</button></span>'
            );
          })
          .join("")
      : '<span class="muted">Aucun groupe ou projet suivi. Recherchez un groupe (ex. <code>affluences/affluences-services</code>) ou un projet ci-dessous.</span>';

    return (
      '<section id="lp-whitelist-panel" class="lp-whitelist-panel" aria-label="Whitelist des groupes et projets suivis">' +
      '<div class="lp-wl-head"><strong>Groupes &amp; projets suivis (Whitelist)</strong><small class="muted">Affiche toutes les MR ouvertes sous vos MR prioritaires' +
      (wlFetchingCount > 0 ? " · Chargement des MR…" : "") +
      "</small></div>" +
      '<div class="lp-wl-pills">' +
      pillsHtml +
      "</div>" +
      '<form id="lp-wl-form" class="lp-wl-form">' +
      '<div class="lp-wl-combo">' +
      '<input id="lp-wl-input" name="projectPath" type="text" role="combobox" aria-autocomplete="list" aria-expanded="' +
      String(wlDropdownOpen) +
      '" placeholder="Rechercher un groupe (ex. affluences/affluences-services) ou un projet…" value="' +
      esc(whitelistQuery) +
      '" autocomplete="off" spellcheck="false">' +
      '<div id="lp-wl-dropdown-host">' +
      renderWlDropdownHtml() +
      "</div></div>" +
      '<button type="submit" class="button compare-button">+ Ajouter</button>' +
      "</form>" +
      "</section>"
    );
  }

  function render() {
    if (!container) return;
    const workspaces = getWorkspaces?.() || [];
    const g = feed?.groups || {
      readyToMerge: [],
      failingCi: [],
      needsMyReview: [],
      unassignedReviewers: [],
      waitingForReview: [],
      draft: [],
    };
    const mrsTotal =
      g.readyToMerge.length +
      g.failingCi.length +
      g.needsMyReview.length +
      g.unassignedReviewers.length +
      g.waitingForReview.length +
      g.draft.length;
    const watchedMrs = feed?.watchedMrs || [];
    const watchedCount = feed?.watchedProjects.length || 0;

    /** @param {number} n */
    const countSuffix = (n) => (feed ? ' <span class="lp-tab-count">' + String(n) + "</span>" : "");
    const tabsHtml =
      '<div class="segmented lp-tabs" role="tablist" aria-label="Vues du Launchpad">' +
      [
        ["mrs", "Mes MR / PR", mrsTotal],
        ["watched", "Projets suivis", watchedMrs.length],
        ["wips", "WIPs", feed?.wips.length || 0],
        ["issues", "Mes issues", feed?.issues.length || 0],
        ["all", "Toutes", feed?.allMrs.length || 0],
        ["snoozed", "En pause", feed?.snoozedMrs.length || 0],
      ]
        .map(
          ([id, label, count]) =>
            '<button type="button" role="tab" data-lp-tab="' +
            String(id) +
            '" aria-selected="' +
            String(activeTab === id) +
            '">' +
            String(label) +
            countSuffix(Number(count)) +
            "</button>"
        )
        .join("") +
      "</div>";

    let body;
    if (loading && !feed) {
      body =
        '<div class="lp-loading-state" role="status" aria-live="polite">' +
        '<div class="lp-loading-hero">' +
        '<span class="lp-spinner" aria-hidden="true"></span>' +
        '<strong class="lp-loading-title">Synchronisation du Launchpad…</strong>' +
        '<p class="lp-loading-sub">Récupération des Merge / Pull Requests, issues et WIPs locaux.</p>' +
        "</div>" +
        '<div class="lp-skeleton-list" aria-hidden="true">' +
        '<div class="lp-skeleton-card"><span class="lp-skel-line is-short"></span><span class="lp-skel-line is-long"></span><span class="lp-skel-line is-mid"></span></div>' +
        '<div class="lp-skeleton-card"><span class="lp-skel-line is-short"></span><span class="lp-skel-line is-long"></span><span class="lp-skel-line is-mid"></span></div>' +
        '<div class="lp-skeleton-card"><span class="lp-skel-line is-short"></span><span class="lp-skel-line is-long"></span><span class="lp-skel-line is-mid"></span></div>' +
        "</div></div>";
    } else if (activeTab === "mrs") {
      const priorityHtml = [
        renderGroup("ready", "Prêtes à merger", g.readyToMerge, { allowMerge: true }),
        renderGroup("failing", "CI en échec", g.failingCi),
        renderGroup("review", "À relire", g.needsMyReview),
        renderGroup("unassigned", "Sans relecteur", g.unassignedReviewers),
        renderGroup("waiting", "En attente de revue", g.waitingForReview),
        renderGroup("draft", "Brouillons", g.draft),
      ]
        .filter(Boolean)
        .join("");
      const watchedSection = renderGroup(
        "watched",
        "Projets suivis (Whitelist · non affecté)",
        watchedMrs,
        { watched: true, allowMerge: false }
      );
      body =
        priorityHtml + watchedSection ||
        '<div class="lp-empty-state"><p>Aucune MR / PR ouverte. Connectez un compte GitLab ou GitHub ou ajoutez des projets à votre Whitelist.</p>' +
        '<div class="lp-empty-actions"><button type="button" class="button compare-button" data-lp-open-integrations>Configurer GitLab / GitHub…</button>' +
        '<button type="button" class="button" data-lp-toggle-wl>Gérer la Whitelist</button></div></div>';
    } else if (activeTab === "watched") {
      body = watchedMrs.length
        ? '<div class="lp-group-body">' +
          watchedMrs.map((mr) => renderMrCard(mr, { watched: true })).join("") +
          "</div>"
        : '<p class="inspect-note">' +
          (watchedCount
            ? "Aucune autre MR ouverte sur vos " + String(watchedCount) + " projet(s) suivi(s)."
            : "Aucun projet dans la Whitelist. Cliquez sur « Whitelist » ci-dessus pour suivre les projets que vous gérez.") +
          "</p>";
    } else if (activeTab === "wips") {
      const wips = feed?.wips || [];
      body = wips.length
        ? '<div class="hub-section"><div class="hub-section-body">' +
          wips
            .map((s) => {
              const modCount = s.wipStaged + s.wipUnstaged;
              return (
                '<div class="hub-repo-row"><button type="button" class="hub-repo-open" data-lp-open-repo="' +
                esc(s.path) +
                '">' +
                icon(s.isWorktree ? "worktree" : "folder", true) +
                '<span class="hub-repo-ident"><strong class="hub-repo-name">' +
                esc(s.name) +
                '</strong><span class="hub-repo-group" title="' +
                esc(s.path) +
                '">' +
                esc(s.group || s.path) +
                '</span></span><span class="hub-repo-branch">' +
                icon("branch", true) +
                "<span>" +
                esc(s.branch || "") +
                '</span></span><span class="hub-repo-metrics">' +
                (modCount > 0 ? '<span class="hub-wip-mod">✎ ' + String(modCount) + "</span>" : "") +
                (s.wipUntracked > 0 ? '<span class="hub-wip-add">+ ' + String(s.wipUntracked) + "</span>" : "") +
                "</span></button></div>"
              );
            })
            .join("") +
          "</div></div>"
        : '<p class="inspect-note">Aucun dépôt avec modifications locales dans le Workspace actif.</p>';
    } else if (activeTab === "issues") {
      const issues = feed?.issues || [];
      body = issues.length
        ? '<div class="lp-group-body">' +
          issues
            .map(
              (iss) =>
                '<article class="lp-card"><div class="lp-card-main"><div class="lp-card-top">' +
                '<span class="lp-provider">' +
                esc(iss.provider.toUpperCase()) +
                '</span><code class="lp-ref">' +
                esc(iss.reference) +
                '</code><strong class="lp-title">' +
                esc(iss.title) +
                '</strong></div><div class="lp-card-meta"><span>' +
                esc(iss.projectPath) +
                "</span><span>@" +
                esc(iss.author) +
                "</span></div></div>" +
                (iss.webUrl
                  ? '<div class="lp-card-actions"><button type="button" class="button" data-lp-open-url="' +
                    esc(iss.webUrl) +
                    '" title="Ouvrir l’issue dans le navigateur">' +
                    icon("external", true) +
                    "Ouvrir</button></div>"
                  : "") +
                "</article>"
            )
            .join("") +
          "</div>"
        : '<p class="inspect-note">Aucune issue assignée.</p>';
    } else if (activeTab === "all") {
      body = feed?.allMrs.length
        ? '<div class="lp-group-body">' +
          feed.allMrs.map((mr) => renderMrCard(mr, { allowMerge: mr.mergeable && !mr.draft })).join("") +
          "</div>"
        : '<p class="inspect-note">Aucune MR / PR.</p>';
    } else {
      body = feed?.snoozedMrs.length
        ? '<div class="lp-group-body">' +
          feed.snoozedMrs.map((mr) => renderMrCard(mr, { snoozed: true })).join("") +
          "</div>"
        : '<p class="inspect-note">Aucun élément mis en pause.</p>';
    }

    const errorsHtml = feed?.errors.length
      ? '<div class="dialog-error">' + feed.errors.map(esc).join("\n") + "</div>"
      : "";
    const hasActiveFilters =
      workspaceFilter !== "all" || forgeFilter !== "all" || Boolean(labelFilter) || Boolean(textFilter);

    container.innerHTML =
      '<div class="lp-header">' +
      '<div class="lp-header-top">' +
      '<div class="lp-title-row"><h1>Launchpad</h1>' +
      tabsHtml +
      "</div>" +
      '<button type="button" class="button" data-lp-refresh' +
      (loading ? ' disabled aria-busy="true"' : "") +
      ">" +
      (loading ? "Actualisation…" : "Actualiser") +
      "</button>" +
      "</div>" +
      '<div class="lp-header-filters">' +
      '<button type="button" id="lp-whitelist-toggle" class="button' +
      (whitelistOpen ? " compare-button" : "") +
      '" data-lp-toggle-wl aria-expanded="' +
      String(whitelistOpen) +
      '">Whitelist (' +
      String(watchedCount) +
      ")</button>" +
      '<select id="lp-workspace-filter" aria-label="Filtrer par Workspace"><option value="all">Tous les Workspaces</option>' +
      workspaces
        .map(
          (w) =>
            '<option value="' +
            esc(w.id) +
            '"' +
            (workspaceFilter === w.id ? " selected" : "") +
            ">" +
            esc(w.name) +
            "</option>"
        )
        .join("") +
      "</select>" +
      '<select id="lp-forge-filter" aria-label="Filtrer par Forge">' +
      [
        ["all", "Toutes les forges"],
        ["gitlab", "GitLab"],
        ["github", "GitHub"],
      ]
        .map(
          ([v, l]) =>
            '<option value="' + v + '"' + (forgeFilter === v ? " selected" : "") + ">" + l + "</option>"
        )
        .join("") +
      "</select>" +
      '<input id="lp-label-filter" type="search" aria-label="Filtrer par label" placeholder="Label…" value="' +
      esc(labelFilter) +
      '">' +
      '<input id="lp-text-filter" type="search" aria-label="Filtrer les MR et PR" placeholder="Filtrer MR / PR…" value="' +
      esc(textFilter) +
      '">' +
      (hasActiveFilters
        ? '<button type="button" class="button" data-lp-reset-filters>Réinitialiser</button>'
        : "") +
      "</div></div>" +
      renderWhitelistPanel() +
      errorsHtml +
      '<div class="lp-content">' +
      body +
      "</div>";
  }

  container?.addEventListener("click", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      const btn = event.target.closest("button");
      if (!btn) return;
      if (btn.dataset.lpTab) {
        activeTab = btn.dataset.lpTab;
        render();
      } else if (btn.hasAttribute("data-lp-toggle-wl")) {
        whitelistOpen = !whitelistOpen;
        wlDropdownOpen = false;
        render();
        const input = container.querySelector("#lp-wl-input");
        if (whitelistOpen && input instanceof HTMLElement) input.focus();
      } else if (btn.dataset.wlPick) {
        await addWhitelistEntry(btn.dataset.wlPick);
      } else if (btn.dataset.wlRemove) {
        await removeWhitelistEntry(btn.dataset.wlRemove);
      } else if (btn.hasAttribute("data-lp-reset-filters")) {
        workspaceFilter = "all";
        forgeFilter = "all";
        labelFilter = "";
        textFilter = "";
        await refresh();
      } else if (btn.hasAttribute("data-lp-open-integrations")) {
        window.dispatchEvent(new CustomEvent("vedr:open-settings", { detail: { section: "integrations" } }));
      } else if (btn.hasAttribute("data-lp-refresh")) {
        await refresh();
      } else if (btn.dataset.lpOpenRepo) {
        await onOpenRepoPath?.(btn.dataset.lpOpenRepo);
      } else if (btn.dataset.lpOpenUrl) {
        try {
          await call("openExternalUrl", { url: btn.dataset.lpOpenUrl });
        } catch (err) {
          onStatus?.("Impossible d’ouvrir le lien : " + String(err));
        }
      } else if (btn.dataset.lpSnooze) {
        await call("snooze", { id: btn.dataset.lpSnooze });
        await refresh();
      } else if (btn.dataset.lpUnsnooze) {
        await call("unsnooze", { id: btn.dataset.lpUnsnooze });
        await refresh();
      } else if (btn.dataset.lpMerge) {
        const id = btn.dataset.lpMerge;
        const select = container.querySelector('[data-lp-method="' + id.replace(/"/g, '\\"') + '"]');
        const method = select instanceof HTMLSelectElement ? select.value || "merge" : "merge";
        if (btn.dataset.lpMergeArmed !== "true") {
          btn.dataset.lpMergeArmed = "true";
          btn.textContent = "Confirmer " + method + " ?";
          setTimeout(() => {
            if (btn.isConnected && btn.dataset.lpMergeArmed === "true") {
              delete btn.dataset.lpMergeArmed;
              btn.textContent = "Merger";
            }
          }, 4500);
          return;
        }
        delete btn.dataset.lpMergeArmed;
        try {
          const msg = await call("mergeMr", {
            accountId: btn.dataset.account,
            projectPath: btn.dataset.project,
            number: Number(btn.dataset.number),
            method,
          });
          if (msg !== null) onStatus?.(msg);
          await refresh();
        } catch (err) {
          onStatus?.("Merge refusé : " + String(err));
        }
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  container?.addEventListener("mousedown", (event) => {
    if (!(event.target instanceof Element)) return;
    const opt = event.target.closest("[data-wl-pick]");
    if (opt instanceof HTMLElement && opt.dataset.wlPick) {
      event.preventDefault();
      void addWhitelistEntry(opt.dataset.wlPick);
    }
  });

  container?.addEventListener("focusin", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.id === "lp-wl-input") {
      wlDropdownOpen = true;
      wlHighlightIndex = 0;
      event.target.setAttribute("aria-expanded", "true");
      updateWlDropdownInPlace();
    }
  });

  container?.addEventListener("focusout", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.id === "lp-wl-input") {
      const target = event.target;
      setTimeout(() => {
        if (!container.querySelector(".lp-wl-combo")?.contains(document.activeElement)) {
          wlDropdownOpen = false;
          target.setAttribute("aria-expanded", "false");
          updateWlDropdownInPlace();
        }
      }, 100);
    }
  });

  container?.addEventListener("submit", (event) => {
    void (async () => {
      if (!(event.target instanceof HTMLFormElement)) return;
      if (event.target.getAttribute("id") !== "lp-wl-form") return;
      event.preventDefault();
      const input = container.querySelector("#lp-wl-input");
      const projectPath = input instanceof HTMLInputElement ? input.value.trim() : "";
      if (!projectPath) return;
      await addWhitelistEntry(projectPath);
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  container?.addEventListener("input", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.id === "lp-wl-input") {
      if (!(event.target instanceof HTMLInputElement)) return;
      whitelistQuery = event.target.value;
      wlDropdownOpen = true;
      wlHighlightIndex = 0;
      updateWlDropdownInPlace();
    }
  });

  container?.addEventListener("change", (event) => {
    if (!(event.target instanceof Element)) return;
    if (!(event.target instanceof HTMLSelectElement)) return;
    if (event.target.id === "lp-workspace-filter") {
      workspaceFilter = event.target.value;
      void refresh();
    } else if (event.target.id === "lp-forge-filter") {
      forgeFilter = event.target.value;
      void refresh();
    }
  });

  container?.addEventListener("keydown", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.id === "lp-wl-input") {
      const options = container.querySelectorAll("#lp-wl-dropdown [data-wl-pick]");
      const selected = options[wlHighlightIndex];
      if (event.key === "ArrowDown" && options.length) {
        event.preventDefault();
        wlDropdownOpen = true;
        wlHighlightIndex = (wlHighlightIndex + 1) % options.length;
        updateWlDropdownInPlace();
        return;
      }
      if (event.key === "ArrowUp" && options.length) {
        event.preventDefault();
        wlDropdownOpen = true;
        wlHighlightIndex = (wlHighlightIndex - 1 + options.length) % options.length;
        updateWlDropdownInPlace();
        return;
      }
      if (event.key === "Escape" && wlDropdownOpen) {
        event.preventDefault();
        wlDropdownOpen = false;
        updateWlDropdownInPlace();
        return;
      }
      if (event.key === "Enter" && wlDropdownOpen && selected instanceof HTMLElement && selected.dataset.wlPick) {
        event.preventDefault();
        void addWhitelistEntry(selected.dataset.wlPick);
        return;
      }
    }
    if (event.key === "Enter" && (event.target.id === "lp-label-filter" || event.target.id === "lp-text-filter")) {
      const label = container.querySelector("#lp-label-filter");
      labelFilter = label instanceof HTMLInputElement ? label.value : "";
      const text = container.querySelector("#lp-text-filter");
      textFilter = text instanceof HTMLInputElement ? text.value : "";
      void refresh();
    }
  });

  notifBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    notifOpen = !notifOpen;
    renderNotificationsPopover();
  });

  notifPopover?.addEventListener("click", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      event.stopPropagation();
      const actionBtn = event.target.closest("[data-notif-action]");
      if (actionBtn instanceof HTMLElement) {
        const action = actionBtn.dataset.notifAction;
        if (action === "read-all") {
          await call("markNotificationsRead");
          if (feed) {
            feed.inAppNotifications = feed.inAppNotifications.map((n) => ({ ...n, read: true }));
            feed.unreadNotifications = 0;
          }
          updateNotificationUi(feed);
        } else if (action === "clear") {
          await call("clearNotifications");
          if (feed) {
            feed.inAppNotifications = [];
            feed.unreadNotifications = 0;
          }
          updateNotificationUi(feed);
        }
        return;
      }
      const itemBtn = event.target.closest("[data-notif-jump]");
      if (itemBtn instanceof HTMLElement) {
        const mrId = itemBtn.dataset.notifJump;
        if (!mrId) return;
        notifOpen = false;
        renderNotificationsPopover();
        await call("markNotificationsRead").catch(() => {});
        if (feed) {
          feed.inAppNotifications = feed.inAppNotifications.map((n) => ({ ...n, read: true }));
          feed.unreadNotifications = 0;
          updateNotificationUi(feed);
        }
        onOpenLaunchpadView?.();
        activeTab = "mrs";
        render();
        setTimeout(() => {
          const card = container?.querySelector('[data-mr-id="' + mrId.replace(/"/g, '\\"') + '"]');
          card?.scrollIntoView({ behavior: "smooth", block: "center" });
          card?.classList.add("is-flash");
          setTimeout(() => card?.classList.remove("is-flash"), 1600);
        }, 60);
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (notifOpen && !notifPopover?.contains(event.target) && !notifBtn?.contains(event.target)) {
      notifOpen = false;
      renderNotificationsPopover();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (notifOpen && event.key === "Escape") {
      notifOpen = false;
      renderNotificationsPopover();
      notifBtn?.focus();
    }
  });

  window.addEventListener("vedr:open-launchpad", () => { void refresh(); });
  window.addEventListener("vedr:profile-changed", () => {
    feed = null;
    workspaceFilter = "all";
    if (badge) badge.hidden = true;
    updateNotificationUi(null);
    if (container && !container.hidden) void refresh();
  });

  // Lightweight background MR/PR poll every 2 minutes when app is visible & a forge account is connected.
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (!hasForgeAccounts?.()) return;
    void refresh({ silent: true });
  }, 120000);

  return {
    refresh,
    getFeed: () => feed,
  };
}
