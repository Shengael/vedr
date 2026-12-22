import { formText } from "./form-text.mjs";
// Repository-scoped MR/PR & Issues sidebar, graph MR/PR badges, live MR/PR creation modal
// (merge-tree + templates + auto-push), View changes in !N/#N -> Vedr A/B comparison,
// Start branch from issue, and Copy Forge URL.

/** @param {import("./forge-contracts.js").MrPrControls} options */
export function createMrPrController({
  $,
  esc,
  icon,
  invoke,
  git,
  getRepo,
  onCompareRange,
  onReload,
  onStatus,
}) {
  const prListElement = $("#pr-list");
  const prList = prListElement instanceof HTMLElement ? prListElement : null;
  const prCountElement = $("#pr-count");
  const prCount = prCountElement instanceof HTMLElement ? prCountElement : null;
  const issuesListElement = $("#issues-list");
  const issuesList = issuesListElement instanceof HTMLElement ? issuesListElement : null;
  const issuesCountElement = $("#issues-count");
  const issuesCount = issuesCountElement instanceof HTMLElement ? issuesCountElement : null;
  const createDialogElement = $("#mr-create-dialog");
  const createDialog = createDialogElement instanceof HTMLDialogElement ? createDialogElement : null;

  /** @type {import("./forge-contracts.js").RepoForgeOverview | null} */
  let overview = null;
  /** @type {Map<string, import("./forge-contracts.js").ForgeMergeRequest>} */
  let mrByBranch = new Map();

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

  async function refresh() {
    const repo = getRepo();
    if (!repo || !invoke) {
      overview = null;
      mrByBranch.clear();
      renderSidebar();
      return;
    }
    try {
      const result = await call("repoForgeOverview", { repoPath: repo.path });
      if (repo !== getRepo()) return;
      overview = result;
      mrByBranch = new Map();
      for (const mr of overview?.mergeRequests || []) {
        if (mr.sourceBranch) mrByBranch.set(mr.sourceBranch, mr);
      }
      renderSidebar();
    } catch {
      if (repo !== getRepo()) return;
      overview = null;
      mrByBranch.clear();
      renderSidebar();
    }
  }

  /** @param {string} branchName */
  function getMrForBranch(branchName) {
    return mrByBranch.get(branchName) || null;
  }

  function renderSidebar() {
    if (!prList || !issuesList) return;
    const mrs = overview?.mergeRequests || [];
    const issues = overview?.issues || [];
    if (prCount) prCount.textContent = String(mrs.length);
    if (issuesCount) issuesCount.textContent = String(issues.length);
    const prCreateBtn = $("#pr-create-btn");
    if (prCreateBtn instanceof HTMLButtonElement) {
      const canCreate = Boolean(overview?.connected);
      prCreateBtn.disabled = !canCreate;
      prCreateBtn.title = canCreate ? "Créer une Merge / Pull Request" : "Connectez un compte GitLab ou GitHub dans Préférences → Intégrations";
    }

    prList.innerHTML = mrs.length
      ? mrs
          .map(
            (mr) =>
              '<div class="pr-row" data-pr-num="' +
              String(mr.number) +
              '">' +
              '<div class="pr-row-head">' +
              '<span class="pr-badge">' +
              esc(mr.reference) +
              "</span>" +
              '<strong title="' +
              esc(mr.title) +
              '">' +
              esc(mr.title) +
              "</strong></div>" +
              '<div class="pr-row-actions">' +
              '<button type="button" class="button sidebar-mini-btn" data-pr-view="' +
              String(mr.number) +
              '" title="Ouvrir le diff de la MR/PR dans la comparaison A/B">View changes</button>' +
              '<button type="button" class="button sidebar-mini-btn" data-pr-checkout="' +
              String(mr.number) +
              '" title="Récupérer la branche">Checkout</button>' +
              "</div></div>"
          )
          .join("")
      : '<p class="branch-empty">' +
        (overview?.connected ? "Aucune MR/PR ouverte." : "Aucune forge liée.") +
        "</p>";

    issuesList.innerHTML = issues.length
      ? issues
          .map(
            (iss) =>
              '<div class="pr-row">' +
              '<div class="pr-row-head"><span class="pr-badge">' +
              esc(iss.reference) +
              '</span><strong title="' +
              esc(iss.title) +
              '">' +
              esc(iss.title) +
              "</strong></div>" +
              '<div class="pr-row-actions">' +
              '<button type="button" class="button sidebar-mini-btn" data-issue-branch="' +
              String(iss.number) +
              '" data-issue-title="' +
              esc(iss.title) +
              '">Start branch</button>' +
              "</div></div>"
          )
          .join("")
      : '<p class="branch-empty">' +
        (overview?.connected ? "Aucune issue ouverte." : "Aucune forge liée.") +
        "</p>";
  }

  /** @param {string | null} sourceOverride @param {string | null} targetOverride */
  async function openCreateDialog(sourceOverride = null, targetOverride = null) {
    const repo = getRepo();
    if (!repo || !createDialog) return;
    const localBranches = repo.refs.filter((r) => r.kind === "branch").map((r) => r.name);
    const source = sourceOverride || repo.branch || localBranches[0] || "";
    const defaultTarget = targetOverride ||
      localBranches.find((b) => b === "main" || b === "master" || b === "develop") ||
      localBranches[0] ||
      "main";
    /** @type {import("./forge-contracts.js").MrPrPreview | null} */
    let preview;
    try {
      preview = await call("mrPrPreview", {
        repoPath: repo.path,
        sourceBranch: source,
        targetBranch: defaultTarget,
      });
    } catch {
      preview = null;
    }
    if (getRepo() !== repo) return;
    const mt = preview?.mergePreview;
    const mergeBox = mt
      ? mt.clean
        ? '<div class="merge-preview-box is-clean">✓ Prédiction git merge-tree : fusion propre sans conflit.</div>'
        : '<div class="merge-preview-box is-conflict">⚠ Conflits prédits sur ' +
          String(mt.conflictingFiles.length) +
          " fichier(s) : " +
          esc(mt.conflictingFiles.join(", ")) +
          "</div>"
      : "";
    const commitsHtml = preview?.commits.length
      ? '<div class="pm-discovered"><h4>' +
        String(preview.commits.length) +
        " commit(s) inclus" +
        (preview.diffstat ? " · " + esc(preview.diffstat) : "") +
        "</h4>" +
        preview.commits
          .slice(0, 8)
          .map(([sha, subj]) => '<div class="pm-disc-row"><code>' + esc(sha) + "</code><span>" + esc(subj) + "</span></div>")
          .join("") +
        "</div>"
      : "";

    createDialog.innerHTML =
      '<form id="mr-create-form" novalidate>' +
      '<div class="pm-header"><h2>Créer une Merge / Pull Request</h2>' +
      '<button type="button" class="icon-button" data-mr-close aria-label="Fermer">' +
      icon("close") +
      "</button></div>" +
      mergeBox +
      '<div class="pm-grid">' +
      '<label>Branche source<input name="sourceBranch" value="' +
      esc(source) +
      '" required></label>' +
      '<label>Branche cible<input name="targetBranch" value="' +
      esc(defaultTarget) +
      '" required></label>' +
      '<label style="grid-column:1/-1">Titre<input name="title" value="' +
      esc(preview?.commits.at(0)?.[1] || source) +
      '" required></label>' +
      '<label style="grid-column:1/-1">Description' +
      (preview?.templateSource ? " (template " + esc(preview.templateSource) + ")" : "") +
      '<textarea name="description" rows="5">' +
      esc(preview?.templateBody || "") +
      "</textarea></label>" +
      '<label>Labels (virgules)<input name="labels" placeholder="backend, urgent"></label>' +
      '<label class="network-checkbox"><input name="draft" type="checkbox"> Marquer comme Draft</label>' +
      (preview && preview.unpushedCommits > 0
        ? '<label class="network-checkbox" style="grid-column:1/-1"><input name="autoPush" type="checkbox" checked> Pousser automatiquement ' +
          String(preview.unpushedCommits) +
          " commit(s) non publiés avant la création</label>"
        : "") +
      "</div>" +
      commitsHtml +
      '<div class="restore-actions">' +
      '<button type="button" class="button" data-mr-close>Annuler</button>' +
      '<button type="submit" class="button compare-button"' +
      (overview?.accountId ? "" : ' disabled title="Connectez un compte GitLab/GitHub pour ce dépôt"') +
      ">Créer la MR / PR</button></div></form>";
    createDialog.showModal();
  }

  /** @param {string} kind @param {string} target */
  async function copyForgeLink(kind, target, remote = "origin") {
    const repo = getRepo();
    if (!repo) return;
    try {
      const url = await call("buildForgeUrl", { repoPath: repo.path, kind, target, remote });
      if (url === null) return null;
      await invoke?.("copy_to_clipboard", { text: url });
      onStatus?.("Lien Forge copié : " + url);
      return url;
    } catch (err) {
      onStatus?.(String(err));
      return null;
    }
  }

  prList?.addEventListener("click", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      const repo = getRepo();
      if (!repo || !overview) return;
      const viewBtn = event.target.closest("[data-pr-view]");
      if (viewBtn instanceof HTMLElement) {
        const num = Number(viewBtn.dataset.prView);
        const mr = overview.mergeRequests.find((m) => m.number === num);
        if (!mr) return;
        try {
          const cmp = await call("prepareMrPrComparison", {
            repoPath: repo.path,
            provider: mr.provider,
            number: mr.number,
            sourceBranch: mr.sourceBranch,
            targetBranch: mr.targetBranch,
            reference: mr.reference,
            title: mr.title,
          });
          if (!cmp) return;
          await onCompareRange(cmp.from, cmp.to, cmp.reference + " · " + cmp.title);
        } catch (err) {
          onStatus?.("Impossible d’ouvrir le diff de la MR/PR : " + String(err));
        }
        return;
      }
      const coBtn = event.target.closest("[data-pr-checkout]");
      if (coBtn instanceof HTMLElement) {
        const num = Number(coBtn.dataset.prCheckout);
        const mr = overview.mergeRequests.find((m) => m.number === num);
        if (!mr) return;
        try {
          const msg = await call("checkoutMrPr", {
            repoPath: repo.path,
            provider: mr.provider,
            number: mr.number,
            sourceBranch: mr.sourceBranch,
          });
          if (msg !== null) onStatus?.(msg);
          await onReload();
        } catch (err) {
          onStatus?.(String(err));
        }
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  issuesList?.addEventListener("click", (event) => {
    void (async () => {
      if (!(event.target instanceof Element)) return;
      const btn = event.target.closest("[data-issue-branch]");
      if (!(btn instanceof HTMLElement)) return;
      try {
        const res = await git("startBranchFromIssue", {
          number: Number(btn.dataset.issueBranch),
          title: btn.dataset.issueTitle || "",
        });
        await onReload(res.opened, "Branche créée depuis l’issue : " + res.branch);
      } catch (err) {
        onStatus?.(String(err));
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  $("#pr-create-btn")?.addEventListener("click", () => { void openCreateDialog(); });

  createDialog?.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-mr-close]")) createDialog.close();
  });

  createDialog?.addEventListener("submit", (event) => {
    void (async () => {
      if (!(event.target instanceof HTMLFormElement)) return;
      event.preventDefault();
      const repo = getRepo();
      if (!repo || !overview?.accountId || !overview.projectPath) return;
      const fd = new FormData(event.target);
      try {
        const created = await call("createMrPr", {
          repoPath: repo.path,
          accountId: overview.accountId,
          autoPush: fd.get("autoPush") === "on",
          params: {
            projectPath: overview.projectPath,
            sourceBranch: formText(fd, "sourceBranch").trim(),
            targetBranch: formText(fd, "targetBranch").trim(),
            title: formText(fd, "title").trim(),
            description: formText(fd, "description"),
            draft: fd.get("draft") === "on",
            labels: formText(fd, "labels")
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            reviewers: [],
            assignees: [],
          },
        });
        if (!created) return;
        createDialog.close();
        onStatus?.("MR/PR créée : " + created.reference + " · " + created.title);
        await refresh();
      } catch (err) {
        onStatus?.("Création MR/PR échouée : " + String(err));
      }
    })().catch((/** @type {unknown} */ error) => { onStatus?.(String(error)); });
  });

  return {
    refresh,
    getMrForBranch,
    openCreateDialog,
    copyForgeLink,
    getOverview: () => overview,
  };
}
