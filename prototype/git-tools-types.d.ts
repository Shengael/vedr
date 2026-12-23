import type { Commit, Opened } from "./app-types.js";

export type Selector = (selector: string) => Element | null;
export type Escape = (value: string | number | boolean | null | undefined) => string;
export type Icon = (name: string, small?: boolean) => string;
export type Status = (message: string) => void;

export interface BisectStatus {
  active: boolean;
  currentCommit: string | null;
  message: string;
}

export interface BisectChange {
  opened: Opened;
  bisect: BisectStatus;
}

export interface OperationState {
  kind: "none" | "merging" | "rebasing" | "cherry-picking" | "reverting";
  step: number | null;
  total: number | null;
  conflicts: { key: string; path: string; code: string }[];
}

export interface ConflictFile {
  key: string;
  path: string;
  binary: boolean;
  kind: "content" | "delete_modify" | "both_added" | "both_deleted";
  oursLabel: string;
  theirsLabel: string;
  blocks: ({ type: "plain"; text: string } | {
    type: "conflict";
    id: number;
    ours: string;
    theirs: string;
    oursLabel: string;
    theirsLabel: string;
  })[];
}

export interface RemoteOptions {
  remotes: {name: string; fetchUrl: string | null; pushUrl: string | null}[];
  remote: string | null;
  branch: string | null;
  hasUpstream: boolean;
}

export interface RemoteChange {
  opened: Opened;
  message: string;
}

export interface GitToolsResults {
  bisectStatus: BisectStatus;
  bisectStep: BisectChange;
  bisectStart: BisectChange;
  bisectReset: BisectChange;
  submodulesList: {path: string; commit: string; status: string}[];
  submoduleUpdate: string;
  lfsStatus: {installed: boolean; patterns: string[]; files: string[]};
  lfsPull: string;
  searchDiffContent: Commit[];
  operationState: OperationState;
  readConflictFile: ConflictFile;
  resolveConflictText: OperationState;
  resolveConflictSpecial: OperationState;
  operationControl: RemoteChange;
  localFileExists: boolean;
  trashFile: null;
  externalDiff: null;
  openExternalEditor: null;
  remoteOptions: RemoteOptions;
  pushBranch: RemoteChange;
  pullBranch: RemoteChange;
}
