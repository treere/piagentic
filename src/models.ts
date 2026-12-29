export type Phase = "plan" | "implement" | "test" | "review" | "integrate" | "done" | "failed" | "cancelled";
export type Outcome = "DONE" | "FAILED" | "CANCELLED";
export type TaskKind = "bugfix" | "feature" | "refactor" | "docs" | "chore";
export type Risk = "low" | "medium" | "high";
export const TASK_KINDS: TaskKind[] = ["bugfix", "feature", "refactor", "docs", "chore"];
export const RISK_ORDER: Record<string, number> = { low: 0, medium: 1, high: 2 };

export interface RunConfig {
  maxIterations: number;
  maxTokens: number; // 0 = unlimited
  toolCallsLimit: number; // per model call; 0 = unlimited (informational with Pi)
  requestLimit: number | null;
  commandTimeout: number; // seconds
  allowPush: boolean;
  openPr: boolean;
  worktree: boolean;
  skipApprovals: boolean;
  taskKind: TaskKind | "auto";
  pipelineName: string;
  stallGateAfter: number;
  baseBranch: string;
  model: string | null; // Pi model string "provider/id"
}

export const DEFAULT_RUN_CONFIG: RunConfig = {
  maxIterations: 3,
  maxTokens: 0,
  toolCallsLimit: 100,
  requestLimit: null,
  commandTimeout: 120,
  allowPush: false,
  openPr: false,
  worktree: false,
  skipApprovals: false,
  taskKind: "auto",
  pipelineName: "",
  stallGateAfter: 0,
  baseBranch: "",
  model: null,
};

export interface Plan {
  summary: string;
  kind: TaskKind;
  steps: string[];
  filesToTouch: string[];
  verifyPlan: string[];
}

export interface CodeChange {
  summary: string;
  changedFiles: string[];
}

export interface TestReport {
  passed: boolean;
  incomplete: boolean;
  command: string;
  exitCode: number | null;
  outputTail: string;
  error: string;
}

export interface ReviewVerdict {
  approved: boolean;
  comments: string;
  requestedChanges: string[];
  risk: Risk;
  riskReason: string;
  riskSignals: string[];
}

export interface IntegrationResult {
  committed: boolean;
  branch: string;
  commit: string;
  baseCommit: string;
  merged: boolean;
  mergedInto: string;
  mergeCommit: string;
  pushed: boolean;
  prUrl: string;
  error: string;
}

export const EMPTY_INTEGRATION: IntegrationResult = {
  committed: false, branch: "", commit: "", baseCommit: "", merged: false,
  mergedInto: "", mergeCommit: "", pushed: false, prUrl: "", error: "",
};

export interface RunResult {
  runId: string;
  outcome: Outcome;
  phase: Phase;
  iterations: number;
  task: string;
  workspaceDir: string;
  phaseHistory: string[];
  plan: Plan | null;
  testReport: TestReport | null;
  review: ReviewVerdict | null;
  integration: IntegrationResult;
  error: string;
  warnings: string[];
  pipelineSource: string;
  finishedAt: string;
  startedAt: string;
  tokensUsed: number;
}

export function newRunId(): string {
  return Math.random().toString(16).slice(2, 14).padEnd(12, "0");
}

export function emptyResult(task: string, workspaceDir: string): RunResult {
  return {
    runId: newRunId(), outcome: "FAILED", phase: "failed", iterations: 0,
    task, workspaceDir, phaseHistory: [], plan: null, testReport: null,
    review: null, integration: { ...EMPTY_INTEGRATION }, error: "", warnings: [],
    pipelineSource: "", finishedAt: "", startedAt: new Date().toISOString(), tokensUsed: 0,
  };
}
