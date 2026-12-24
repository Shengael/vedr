import type { GitToolsResults } from "./git-tools-types.js";

export interface Tracking {
  upstream: string;
  ahead: number;
  behind: number;
}
export interface Ref {
  name: string;
  target: string;
  kind: string;
  tracking?: Tracking;
}
export interface Commit {
  id: string;
  parents: string[];
  author: string;
  timestamp: number;
  subject: string;
}
export interface Page {
  offset: number;
  commits: Commit[];
  more: boolean;
}
export interface Repo {
  name: string;
  path: string;
  head: string | null;
  hasWorktree: boolean;
  isWorktree: boolean;
  mainWorktree?: string;
  branch: string | null;
  refs: Ref[];
  firstPage: Page;
}
export type RepoInfo = Repo;
export interface Opened {
  session: number;
  repo: Repo;
}
export interface ChangedFile {
  path: string;
  key: string;
  oldKey: string | null;
  oldPath: string | null;
  status: string;
  area?: 'staged' | 'unstaged' | 'untracked' | 'comparison';
  source?: 'tracked' | 'untracked';
}
export interface Comparison {
  from: string | null;
  to: string;
  files: ChangedFile[];
  wip?: boolean;
  stash?: boolean;
}
export interface CommitDetails extends Commit {
  authorEmail: string;
  authorTimestamp: number;
  body: string;
}
export interface FileContent {
  path: string;
  binary: boolean;
  truncated: boolean;
  imageDataUrl: string | null;
  content: string;
  lines: number;
}
export interface BlameLine {
  commit: string;
  number: number;
  author: string;
  content: string;
}
export interface SearchHit {
  offset: number;
  commit: Commit;
}
export interface Search {
  hits: SearchHit[];
  total: number;
}
export interface Stash {
  id: string;
  selector: string;
  subject: string;
  timestamp: number;
}
export interface GraphPreferences {
  pin?: string | null;
  columns: Partial<Record<'author' | 'date' | 'sha', boolean>>;
}
export type StashAction = 'createStash' | 'applyStash' | 'dropStash' | 'popStash';
export type PendingChange = {session: number | null} & (
  | {kind: 'createCommit'; stash?: undefined}
  | {kind: 'trashFile'; file: ChangedFile; stash?: undefined}
  | {kind: 'restoreCommitFile'; file: ChangedFile; commitId: string; stash?: undefined}
  | {kind: 'restore'; all: boolean; file?: ChangedFile; stash: Stash | null}
  | {kind: StashAction; stash: Stash | null; hasTracked: boolean}
);
export type RewriteAction = 'cherryPick' | 'interactiveRebase' | 'undoRewrite' | 'redoRewrite';
export interface Worktree {
  path: string;
  name: string;
  branch: string | null;
  isMain: boolean;
  isDetached: boolean;
  locked: boolean;
}
export interface OperationResult {
  status: string;
  message: string;
  hookEntry?: import("./activity.mjs").ActivityEntry | null;
}
export interface BranchOutcome {
  opened: Opened | null;
  result: OperationResult | null;
  message?: string;
}
export interface GitResults extends GitToolsResults {
  rewriteStatus: import("./rewrite-types.js").RewriteStatus;
  rebasePlan: import("./rewrite-types.js").PlannedCommit[];
  cherryPick: Opened;
  interactiveRebase: Opened;
  undoRewrite: Opened;
  redoRewrite: Opened;
  firstParent: string[];
  stashes: Stash[];
  stashFiles: ChangedFile[];
  branchWorktree: string | null;
  openBranchWorktree: Opened;
  soloPage: Page;
  page: Page;
  soloSearch: Search;
  search: Search;
  scope: string[];
  worktree: ChangedFile[];
  compareWorktree: ChangedFile[];
  compare: Comparison;
  commitDetails: CommitDetails;
  fileContent: FileContent;
  stashPatch: string;
  worktreePatch: string;
  patch: string;
  history: Commit[];
  blame: BlameLine[];
  updateIndexSelection: ChangedFile[];
  updateIndexFile: ChangedFile[];
  activityLogs: import("./activity.mjs").ActivityEntry[];
  clearActivityLogs: null;
  startBranchFromIssue: {opened: Opened; branch: string};
  restoreStashFile: null;
  restoreCommitFile: null;
  createCommitOptions: BranchOutcome;
  createStash: boolean;
  applyStash: null;
  dropStash: null;
  popStash: string | null;
  discardTrackedWorktree: ChangedFile[];
  restoreWorktreeFile: ChangedFile[];
  treeFiles: ChangedFile[];
  worktreesList: Worktree[];
  undoStatus: {undo: string | null; redo: string | null};
  worktreeRemove: Worktree[];
  mergeTreePreview: {clean: boolean; conflictingFiles: string[]};
  worktreeAdd: Worktree;
  worktreePrune: null;
  worktreeLock: null;
  commit: Commit;
  checkoutCommit: BranchOutcome;
  createTag: BranchOutcome;
  setUpstream: BranchOutcome;
  deleteRemoteBranch: BranchOutcome;
  commitPatch: string;
  applyPatch: BranchOutcome;
  createBranch: BranchOutcome;
  deleteBranch: BranchOutcome;
  renameBranch: BranchOutcome;
  resetBranch: BranchOutcome;
  revertCommit: BranchOutcome;
  squashRange: BranchOutcome;
  mergeBranch: BranchOutcome;
  rebaseBranch: BranchOutcome;
  fastForwardBranch: BranchOutcome;
  undoOp: BranchOutcome;
  redoOp: BranchOutcome;
  refreshIfChanged: Opened | null;
}
export type BranchAction = {[K in keyof GitResults]: GitResults[K] extends BranchOutcome ? K : never}[keyof GitResults];

export interface TraceOrigin {
  selected: string | null;
  focus: string | null;
  offset: number;
  commits: Commit[];
  more: boolean;
  scroll: number;
  filter: string;
  solo: Ref | null;
  fileKey: string | null;
  tab: string;
  centralDiffOpen: boolean;
}
