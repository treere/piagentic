export type Phase = "plan" | "implement" | "test" | "review" | "integrate" | "done" | "failed" | "cancelled" | "suspended" | "approval";
export type Outcome = "DONE" | "FAILED" | "CANCELLED" | "SUSPENDED";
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

/** Planner output. `filesToTouch` drives the shared context pack; `kind` drives routing. */
export interface Plan {
  summary: string;
  kind: TaskKind;
  steps: string[];
  filesToTouch: string[];
}

/** Tester / verify-command output. `incomplete` means verification was never declared/passed. */
export interface TestReport {
  passed: boolean;
  incomplete: boolean;
  command: string;
  exitCode: number | null;
  outputTail: string;
  error: string;
}

/** Reviewer output, after deterministic risk floors are applied on top of the model's verdict. */
export interface ReviewVerdict {
  approved: boolean;
  comments: string;
  requestedChanges: string[];
  risk: Risk;
  riskReason: string;
  riskSignals: string[];
}

/** Integrator (git closure) output: commit/branch/publication facts for the run record. */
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

export interface CheckpointInfo {
  branch: string;
  commit: string;
  baseCommit: string;
  originalBranch: string;
  worktree: boolean;
  /** commit_to_base runs checkpoint onto a temp wip branch so the real branch can be released cleanly. */
  tempBranch?: boolean;
}

/** Everything needed to answer a suspended gate and resume the run later. */
export interface GateState {
  step: string;
  stepIndex: number;
  kind: "approval" | "stall";
  prompt: string;
  askedAt: string;
  deadlineAt: string | null;
  timeoutPolicy: "abort" | "approve";
  reviseFrom: string | null;
}

export interface AttemptRecord {
  step: string;
  ok: boolean;
  error: string;
  outputTail: string;
}

/** Persisted mid-run state for resuming a suspended run (artifacts + counters + checkpoint). */
export interface ResumeState {
  startedAt?: string;
  stepIndex: number;
  iterations: number;
  phaseHistory: string[];
  plan: Plan | null;
  testReport: TestReport | null;
  review: ReviewVerdict | null;
  tokensUsed: number;
  contextPack: string;
  attempts: AttemptRecord[];
  lastFailureLine: string;
  stallStreak: number;
  humanFeedback: string;
  checkpoint: CheckpointInfo | null;
}

export interface SuspensionInfo {
  gate: GateState;
  resume: ResumeState;
}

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
  suspension?: SuspensionInfo | null;
}

export function newRunId(): string {
  return Math.random().toString(16).slice(2, 14).padEnd(12, "0");
}

export function emptyResult(task: string, workspaceDir: string): RunResult {
  return {
    runId: newRunId(), outcome: "FAILED", phase: "failed", iterations: 0,
    task, workspaceDir, phaseHistory: [], plan: null, testReport: null,
    review: null, integration: { ...EMPTY_INTEGRATION }, error: "", warnings: [],
    pipelineSource: "", finishedAt: "", startedAt: new Date().toISOString(), tokensUsed: 0, suspension: null,
  };
}
