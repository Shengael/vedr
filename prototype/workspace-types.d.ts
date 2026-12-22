import type { Opened } from "./app-types.js";

export interface PersistedTab {
  path: string;
  isWorktree: boolean;
  mainWorktree: string | null;
  pinned: boolean;
}
export interface Tab extends PersistedTab, Opened {
  name: string;
  branch: string | null;
  hasWip: boolean;
  wipCount: number;
  id: string;
}
export interface TabSnapshot {
  tabs: PersistedTab[];
  activeTab: string | null;
}
export interface WorkspaceState {
  openTabs: PersistedTab[];
  activeTab: string | null;
  showWipSummary: boolean;
  favorites: string[];
  recents: string[];
  workspaces: { id: string; name: string; profileId: string | null }[];
}
export interface Summary {
  path: string;
  name: string;
  group: string;
  isWorktree: boolean;
  isBare: boolean;
  branch: string | null;
  headShort: string | null;
  ahead: number;
  behind: number;
  wipStaged: number;
  wipUnstaged: number;
  wipUntracked: number;
  favorite: boolean;
  error: string | null;
}
export interface HubSnapshot {
  state: WorkspaceState;
  workspaceRepos: Partial<Record<string, string[]>>;
  summaries: Summary[];
}
export interface HubResponses {
  getState: WorkspaceState;
  hubSnapshot: HubSnapshot;
  refreshIndicators: Summary[];
  batchFetch: {ok: boolean}[];
  batchPullFf: {ok: boolean}[];
  saveTabs: unknown;
  setShowWipSummary: unknown;
  setBackgroundPaused: unknown;
  createWorkspace: unknown;
  deleteWorkspace: unknown;
  toggleFavorite: unknown;
}
interface Controls {
  $: (selector: string) => HTMLElement | null;
  esc: (value: string) => string;
  icon: (name: string, small?: boolean) => string;
}
type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
type Action = (() => void) | (() => Promise<unknown>);
export interface TabControls extends Controls {
  invoke?: Invoke;
  onSelectTab: (tab: Tab) => void;
  onCloseTab: (removed: Tab, next: Tab | null) => Promise<void>;
  onOpenHub: Action;
  onOpenLaunchpad: Action;
  onError: (error: unknown) => void;
  onPersist: (snapshot: TabSnapshot) => Promise<unknown>;
}
interface Navigation extends Controls {
  tabs: ReturnType<typeof import("./tabs.mjs").createTabManager>;
  onOpenPath: (path: string) => Promise<unknown>;
  onChooseFolder: Action;
  onClone: Action;
}
export interface HubControls extends Navigation {
  invoke?: Invoke;
  onStatus: (message: string) => void;
  getActiveProfileId: () => string | null;
}
export interface SwitcherControls extends Navigation {
  repoHub: ReturnType<typeof import("./repo-hub.mjs").createRepoHub>;
  getCurrentRepo: () => {path: string} | null;
  onViewAll: Action;
  onNewWorkspace: Action;
}
