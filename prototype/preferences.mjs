// Serialize full-snapshot IPC writes. Rebase each patch on the last successful
// response so a rejected edit cannot leak into a later, unrelated save.
/**
 * @template {object} T
 * @param {() => Promise<T>} read
 * @param {(snapshot: T) => Promise<T>} write
 */
export function preferenceStore(read, write) {
  /** @type {Promise<T> | undefined} */
  let confirmed;
  /** @type {Promise<void>} */
  let tail = Promise.resolve();

  function load() {
    confirmed ??= read().catch((/** @type {unknown} */ error) => {
      confirmed = undefined;
      throw error;
    });
    return confirmed;
  }

  /** @param {Partial<T>} patch */
  function save(patch) {
    const result = tail.then(async () => {
      const current = await load();
      const saved = await write({ ...current, ...patch });
      confirmed = Promise.resolve(saved);
      return saved;
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  return { load, save };
}

/** @typedef {import("./preferences.js").AppSettings} AppSettings */
/** @typedef {{ action: "getSettings" } | { action: "saveSettings", settings: AppSettings }} PreferenceRequest */

/**
 * Validate the IPC response before using it as the next full snapshot.
 * @param {unknown} value
 * @returns {value is AppSettings}
 */
export function isAppSettings(value) {
  if (!value || typeof value !== "object") return false;
  /** @type {Partial<Record<string, {value: unknown}>>} */
  const fields = Object.getOwnPropertyDescriptors(value);
  for (const key of [
    "defaultBranchName",
    "sshPrivateKey",
    "sshPublicKey",
    "externalEditor",
    "externalMergeTool",
    "theme",
    "gpgFormat",
    "gpgProgram",
    "signingKey",
    "editorFont",
    "eol",
    "defaultDiffMode",
    "terminalShell",
    "gitlabOauthClientId",
    "gitlabSelfOauthClientId",
    "githubOauthClientId",
    "githubEnterpriseOauthClientId",
  ]) {
    if (typeof fields[key]?.value !== "string") return false;
  }
  for (const key of [
    "autoPrune",
    "keepSubmodulesUpdated",
    "lazyLoadCommits",
    "rememberTabs",
    "extendedActivityLogging",
    "proactiveConflictDetection",
    "syncGitconfigWithProfile",
    "useLocalSshAgent",
    "useDefaultCredentialManager",
    "notifyReadyToMerge",
    "notifyFetchErrors",
    "showAvatars",
    "smartBranchVisibility",
    "compactRows",
    "signCommitsByDefault",
    "signTagsByDefault",
    "syntaxHighlighting",
    "showLineNumbers",
    "wordWrap",
  ]) {
    if (typeof fields[key]?.value !== "boolean") return false;
  }
  for (const key of [
    "autoFetchIntervalMinutes",
    "initialCommitsInGraph",
    "editorFontSize",
    "tabSize",
    "terminalFontSize",
  ]) {
    if (typeof fields[key]?.value !== "number") return false;
  }
  const hooks = fields.repoSkipHooks?.value;
  return !!hooks && typeof hooks === "object" && !Array.isArray(hooks) &&
    Object.values(hooks).every((flag) => typeof flag === "boolean");
}

/**
 * @param {(command: "settings_request", args: {request: PreferenceRequest}) => Promise<unknown>} invoke
 */
export function appPreferences(invoke) {
  /** @param {PreferenceRequest} request */
  async function send(request) {
    const response = await invoke("settings_request", { request });
    if (!isAppSettings(response)) throw new Error("Réponse de préférences invalide.");
    return response;
  }
  return preferenceStore(
    () => send({ action: "getSettings" }),
    (settings) => send({ action: "saveSettings", settings }),
  );
}
