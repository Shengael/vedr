import type { Commit, Repo, RewriteAction } from "./app-types.js";

export interface PlannedCommit {
  id: string;
  subject: string;
  message: string;
}

export interface RewriteStatus {
  undo: string | null;
  redo: string | null;
}

export interface RewriteControls {
  $: (selector: string) => HTMLElement | null;
  esc: (value: string) => string;
  icon: (name: string, small?: boolean) => string;
  state: { repo: Repo | null; selected: string | null; session: number | null };
  git: <Action extends keyof RewriteResponses>(
    action: Action,
    params?: Record<string, unknown>,
  ) => Promise<RewriteResponses[Action]>;
  busy: () => boolean;
  onStart: () => void;
  onUpdate: () => void;
  applyOperation: (action: RewriteAction, params: Record<string, unknown>) => Promise<boolean>;
}

interface RewriteResponses {
  rewriteStatus: RewriteStatus;
  rebasePlan: PlannedCommit[];
}

export type EditorKind = "cherry" | "rebase" | "squash";
export type StepKind = "pick" | "reword" | "squash" | "fixup" | "drop";

export interface RewriteStep extends PlannedCommit {
  kind: StepKind;
  reword: string;
  squash: string;
}

export interface RewriteDraft {
  kind: EditorKind;
  steps: RewriteStep[];
  base: string | null;
  onto: string | null;
  picking: "base" | "onto" | null;
  request: number;
  loading: boolean;
  error: string;
}

export interface PendingRewrite {
  action: RewriteAction;
  params: Record<string, unknown>;
  session: number | null;
}

export type SelectedCommit = Pick<Commit, "id" | "parents" | "subject">;
