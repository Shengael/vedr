import type { Opened, Repo } from "./app-types.js";
import type { AppSettings } from "./preferences.js";
import type { PersistedTab, Summary, WorkspaceState } from "./workspace-types.js";

export type ForgeKind = "gitlab" | "github";
export type AuthMode = "pat" | "oauth";
export type CiState = "success" | "failed" | "running" | "pending" | "none";

export interface ForgeAccount {
  id: string;
  name: string;
  provider: ForgeKind;
  baseUrl: string;
  username: string | null;
  profileId: string | null;
  hasToken: boolean;
  authMode: AuthMode;
  oauthClientId: string | null;
  tokenExpiresAt: number | null;
}

export interface Profile {
  id: string;
  name: string;
  color: string;
  gitName: string;
  gitEmail: string;
  signingKey: string | null;
  defaultCloneDir: string | null;
  folderPatterns: string[];
  remotePatterns: string[];
  openTabs: PersistedTab[];
  activeTab: string | null;
}

export interface ProfilesState {
  activeProfileId: string;
  profiles: Profile[];
  accounts: ForgeAccount[];
}

export interface DiscoveredIdentity {
  source: string;
  gitdir: string | null;
  name: string | null;
  email: string | null;
  signingKey: string | null;
}

export interface IdentityCheck {
  repoPath: string;
  effectiveName: string | null;
  effectiveEmail: string | null;
  effectiveSigningKey: string | null;
  expectedName: string | null;
  expectedEmail: string | null;
  expectedProfileId: string | null;
  expectedProfileName: string | null;
  matches: boolean;
  reason: string | null;
}

export interface ConfigPreview {
  targetFile: string;
  auxiliaryFile: string | null;
  addedSnippet: string;
  auxiliaryContent: string | null;
  alreadyPresent: boolean;
}

export interface ForgeUser {
  username: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
}

export interface ForgeRepo {
  id: string;
  name: string;
  fullPath: string;
  description: string | null;
  defaultBranch: string | null;
  httpsUrl: string;
  sshUrl: string;
  webUrl: string;
  private: boolean;
  provider: ForgeKind;
  accountId: string;
}

export interface ForgeMergeRequest {
  id: string;
  number: number;
  reference: string;
  title: string;
  description: string;
  state: string;
  draft: boolean;
  author: string;
  assignees: string[];
  reviewers: string[];
  labels: string[];
  sourceBranch: string;
  targetBranch: string;
  projectPath: string;
  projectName: string;
  webUrl: string;
  createdAt: string;
  updatedAt: string;
  additions: number | null;
  deletions: number | null;
  ciState: CiState;
  ciUrl: string | null;
  approved: boolean;
  approvalsCount: number;
  mergeable: boolean;
  hasConflicts: boolean;
  provider: ForgeKind;
  accountId: string;
  baseUrl: string;
}

export interface ForgeIssue {
  id: string;
  number: number;
  reference: string;
  title: string;
  state: string;
  author: string;
  assignees: string[];
  labels: string[];
  projectPath: string;
  webUrl: string;
  updatedAt: string;
  provider: ForgeKind;
  accountId: string;
}

export interface RepoSummary extends Summary {
  mainWorktree: string | null;
  remoteUrl: string | null;
  open: boolean;
  lastOpened: number | null;
}

export interface RepoSettings {
  repoPath: string;
  hooksPath: string;
  skipHooksByDefault: boolean;
  userName: string;
  userEmail: string;
  signCommits: boolean;
  signingKey: string;
  encoding: string;
  sparsePatterns: string[];
}

export interface SshKeyEntry {
  name: string;
  publicPath: string;
  privatePath: string;
}

export interface LaunchpadGroups {
  readyToMerge: ForgeMergeRequest[];
  failingCi: ForgeMergeRequest[];
  needsMyReview: ForgeMergeRequest[];
  unassignedReviewers: ForgeMergeRequest[];
  waitingForReview: ForgeMergeRequest[];
  draft: ForgeMergeRequest[];
}

export interface LaunchpadNotification {
  id: string;
  kind: string;
  mrId: string;
  title: string;
  subtitle: string;
  projectName: string;
  reference: string;
  webUrl: string;
  timestamp: number;
  read: boolean;
}

export interface WatchedTarget {
  path: string;
  kind: string;
  count: number;
}

export interface LaunchpadFeed {
  groups: LaunchpadGroups;
  watchedMrs: ForgeMergeRequest[];
  watchedProjects: string[];
  suggestedProjects: string[];
  suggestedTargets: WatchedTarget[];
  allMrs: ForgeMergeRequest[];
  snoozedMrs: ForgeMergeRequest[];
  issues: ForgeIssue[];
  wips: RepoSummary[];
  notifications: string[];
  inAppNotifications: LaunchpadNotification[];
  unreadNotifications: number;
  errors: string[];
}

export interface RepoForgeOverview {
  connected: boolean;
  accountId: string | null;
  provider: ForgeKind | null;
  projectPath: string | null;
  webUrl: string | null;
  mergeRequests: ForgeMergeRequest[];
  issues: ForgeIssue[];
  error: string | null;
}

export interface MrPrPreview {
  sourceBranch: string;
  targetBranch: string;
  templateBody: string;
  templateSource: string | null;
  commits: [string, string][];
  diffstat: string;
  mergePreview: MergePreview;
  unpushedCommits: number;
}

export interface MrPrComparison {
  from: string;
  to: string;
  reference: string;
  title: string;
}

export interface MergePreview {
  clean: boolean;
  treeId: string | null;
  conflictingFiles: string[];
}

export interface LfsStatus {
  installed: boolean;
  patterns: string[];
  files: string[];
}

export interface OAuthStartResponse {
  sessionId: string;
  provider: ForgeKind;
  authorizeUrl: string;
  redirectUri: string | null;
  userCode: string | null;
  verificationUri: string | null;
  expiresIn: number | null;
}
export type Invoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>;

export interface ControllerUi {
  $: (selector: string) => Element | null;
  esc: (value: unknown) => string;
  icon: (name: string, small?: boolean) => string;
  invoke?: Invoke;
  onStatus?: (message: string) => void;
}

export interface ProfileResponses {
  getState: ProfilesState;
  setActiveProfile: ProfilesState;
  saveProfile: ProfilesState;
  deleteProfile: ProfilesState;
  saveForgeAccount: ProfilesState;
  deleteForgeAccount: ProfilesState;
  checkRepoIdentity: IdentityCheck;
  discoverIdentities: DiscoveredIdentity[];
  applyRepoIdentity: unknown;
  previewIncludeIf: ConfigPreview;
  writeIncludeIf: unknown;
  previewSshConfig: ConfigPreview;
  applySshConfig: unknown;
  testForgeAccount: ForgeUser;
  searchRemoteRepos: ForgeRepo[];
  startOAuthLogin: OAuthStartResponse;
  cancelOAuthLogin: unknown;
  pollOAuthLogin:
    | { status: "pending" }
    | { status: "completed"; account: ForgeAccount }
    | { status: "error"; error: string };
}

export interface SettingsResponses {
  listSshKeys: SshKeyEntry[];
  getRepoSettings: RepoSettings;
  saveRepoSettings: RepoSettings;
}

export interface LaunchpadResponses {
  getFeed: LaunchpadFeed;
  addWatchedProject: string[];
  removeWatchedProject: string[];
  fetchWatchedTarget: Pick<LaunchpadFeed, "inAppNotifications" | "unreadNotifications"> & {
    target: string;
    mrs: ForgeMergeRequest[];
  };
  openExternalUrl: unknown;
  snooze: unknown;
  unsnooze: unknown;
  mergeMr: string;
  markNotificationsRead: unknown;
  clearNotifications: unknown;
  repoForgeOverview: RepoForgeOverview;
  mrPrPreview: MrPrPreview;
  buildForgeUrl: string;
  prepareMrPrComparison: MrPrComparison;
  checkoutMrPr: string;
  createMrPr: ForgeMergeRequest;
}

export interface ProfilesControls extends ControllerUi {
  beforeProfileChange?: () => Promise<void>;
  onProfileChanged?: () => Promise<void>;
  onOpenSettings?: (section: string) => void;
  onOpenNewWorkspace?: () => void;
  getRepoPath?: () => string | null;
}

export interface UpdateStatus {
  version: string;
  enabled: boolean;
}

export interface UpdateCatalog {
  versions: string[];
  more: boolean;
}

export interface SettingsControls extends ControllerUi {
  profiles: ReturnType<typeof import("./profiles.mjs").createProfilesController>;
  getRepo: () => Pick<Repo, "name" | "path"> | null;
  git?: (action: "lfsStatus") => Promise<LfsStatus>;
  onSettingsChanged?: (settings: AppSettings) => void;
  onExit?: () => void;
}

export interface LaunchpadControls extends ControllerUi {
  onOpenRepoPath?: (path: string) => Promise<unknown>;
  onOpenLaunchpadView?: () => void;
  getActiveProfileId?: () => string | null;
  getWorkspaces?: () => WorkspaceState["workspaces"];
  hasForgeAccounts?: () => boolean;
}

export interface MrPrControls extends ControllerUi {
  git: (
    action: "startBranchFromIssue",
    params: { number: number; title: string },
  ) => Promise<{ opened: Opened; branch: string }>;
  getRepo: () => Pick<Repo, "path" | "branch" | "refs"> | null;
  onCompareRange: (from: string, to: string, label: string) => void | Promise<void>;
  onReload: (opened?: Opened, message?: string) => void | Promise<void>;
}
