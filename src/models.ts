type Outcome = "DONE" | "FAILED" | "CANCELLED" | "SUSPENDED";
export type TaskKind = "bugfix" | "feature" | "refactor" | "docs" | "chore";
export const TASK_KINDS: readonly string[] = [
  "bugfix",
  "feature",
  "refactor",
  "docs",
  "chore",
];

/** Input for the scoped native `submit_task` tool (declared via agent `tools`). */
export interface TriageTaskInput {
  title: string;
  description: string;
  kind: string;
  priority: string;
}
export type TaskSubmitter = (
  t: TriageTaskInput,
) => Promise<{ run_id: string } | { error: string }>;

export interface RecentTaskInfo {
  run_id: string;
  title: string;
  status: string;
}
export type RecentTaskLister = (limit: number) => Promise<RecentTaskInfo[]>;
type Risk = "low" | "medium" | "high";
export const RISK_ORDER: Record<string, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

export interface RunConfig {
  maxIterations: number;
  maxTokens: number; // 0 = unlimited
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
interface TestReport {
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
interface IntegrationResult {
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

const EMPTY_INTEGRATION: IntegrationResult = {
  committed: false,
  branch: "",
  commit: "",
  baseCommit: "",
  merged: false,
  mergedInto: "",
  mergeCommit: "",
  pushed: false,
  prUrl: "",
  error: "",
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

interface AttemptRecord {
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
  /** Warnings accumulated before suspension (optional: absent in older persisted suspensions). */
  warnings?: string[];
}

interface SuspensionInfo {
  gate: GateState;
  resume: ResumeState;
}

export interface RunResult {
  runId: string;
  outcome: Outcome;
  iterations: number;
  task: string;
  workspaceDir: string;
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

function newRunId(): string {
  return Math.random().toString(16).slice(2, 14).padEnd(12, "0");
}

export function emptyResult(task: string, workspaceDir: string): RunResult {
  return {
    runId: newRunId(),
    outcome: "FAILED",
    iterations: 0,
    task,
    workspaceDir,
    plan: null,
    testReport: null,
    review: null,
    integration: { ...EMPTY_INTEGRATION },
    error: "",
    warnings: [],
    pipelineSource: "",
    finishedAt: "",
    startedAt: new Date().toISOString(),
    tokensUsed: 0,
    suspension: null,
  };
}
