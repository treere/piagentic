import type { SessionFactory } from "./agent-session.js";
import { resolvePipeline } from "./config.js";
import {
  emptyResult,
  type GateState,
  type RecentTaskLister,
  type ResumeState,
  type RunConfig,
  TASK_KINDS,
  type TaskKind,
  type TaskSubmitter,
} from "./models.js";
import {
  type GateAnswer,
  prepareRun,
  type RunEvent,
  runTask,
  SUSPEND_GATE,
} from "./orchestrator.js";
import {
  type RunRecord,
  type RunStore,
  type StoredRequest,
  statusForOutcome,
} from "./store.js";
import { redactSecrets } from "./util.js";

interface ActiveRun {
  controller: AbortController;
}

export type AnswerApplied =
  "approve" | "revise" | "rejected" | "timeout-abort" | "timeout-auto-approve";

const MAX_SUBMITTED_TASKS = 20;
const TASK_PRIORITIES = ["low", "normal", "high", "urgent"];

export class Executor {
  private queues = new Map<string, string[]>(); // workspace -> runIds FIFO
  private active = new Map<string, ActiveRun>();
  private runningByWorkspace = new Set<string>();
  private listeners = new Set<(e: RunEvent) => void>();

  constructor(
    private store: RunStore,
    private sessionFactory: SessionFactory,
    private workers = 4,
    private defaultConfigPath: string | null = null,
  ) {}

  onEvent(cb: (e: RunEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
  private emit(e: RunEvent) {
    for (const cb of this.listeners) {
      try {
        cb(e);
      } catch {
        /* ignore */
      }
    }
  }

  isActive(runId: string): boolean {
    return this.active.has(runId);
  }
  activeCount(): number {
    return this.active.size;
  }
  queuedCount(): number {
    let n = 0;
    for (const q of this.queues.values()) n += q.length;
    return n;
  }

  /** Re-enqueue persisted queued runs after restart; running ones were marked INTERRUPTED by caller. */
  restoreQueue(): void {
    for (const rec of this.store.listByStatus("queued")) {
      const ws = rec.result.workspaceDir;
      const q = this.queues.get(ws) ?? [];
      if (!q.includes(rec.result.runId)) q.push(rec.result.runId);
      this.queues.set(ws, q);
    }
    for (const ws of this.queues.keys()) this.pump(ws);
  }

  submit(req: StoredRequest): RunRecord {
    const result = emptyResult(req.task, req.workspaceDir);
    const rec: RunRecord = {
      result,
      request: req,
      status: "queued",
      promoted: false,
    };
    this.store.upsertRun(rec);
    const q = this.queues.get(req.workspaceDir) ?? [];
    q.push(result.runId);
    this.queues.set(req.workspaceDir, q);
    this.pump(req.workspaceDir);
    return rec;
  }

  retry(runId: string): RunRecord | null {
    const rec = this.store.getRun(runId);
    if (!rec?.request) return null;
    if (rec.status === "queued" || rec.status === "running") return rec;
    if (rec.status === "AWAITING_HUMAN") return null;
    return this.submit(structuredClone(rec.request));
  }

  promote(runId: string): boolean {
    for (const [ws, q] of this.queues) {
      const i = q.indexOf(runId);
      if (i >= 0) {
        q.splice(i, 1);
        q.unshift(runId);
        this.queues.set(ws, q);
        this.pump(ws);
        return true;
      }
    }
    return false;
  }

  updateQueued(
    runId: string,
    patch: {
      task?: string;
      workspaceDir?: string;
      config?: Partial<RunConfig>;
      configPath?: string | null;
    },
  ): RunRecord | null {
    const rec = this.store.getRun(runId);
    if (rec?.status !== "queued" || !rec?.request) return null;
    rec.request = {
      ...rec.request,
      ...patch,
      config: { ...rec.request.config, ...(patch.config ?? {}) },
    };
    rec.result.task = rec.request.task;
    this.store.upsertRun(rec);
    return rec;
  }

  cancel(runId: string): boolean {
    const suspended = this.store.getRun(runId);
    if (suspended?.status === "AWAITING_HUMAN") {
      // Workspace was already checkpointed/cleaned at suspend time.
      suspended.status = "CANCELLED";
      suspended.result.outcome = "CANCELLED";
      suspended.result.error = "cancelled while suspended";
      suspended.result.finishedAt = new Date().toISOString();
      suspended.result.suspension = null;
      this.store.upsertRun(suspended);
      const e: RunEvent = {
        runId,
        ts: new Date().toISOString(),
        kind: "cancelled",
        message: "cancelled while suspended",
      };
      this.store.addEvent(e);
      this.emit(e);
      this.pump(suspended.result.workspaceDir);
      return true;
    }
    const a = this.active.get(runId);
    if (a) {
      a.controller.abort();
      return true;
    }
    // queued: remove from queue and mark cancelled
    for (const [ws, q] of this.queues) {
      const i = q.indexOf(runId);
      if (i >= 0) {
        q.splice(i, 1);
        this.queues.set(ws, q);
        const rec = this.store.getRun(runId);
        if (rec) {
          rec.status = "CANCELLED";
          rec.result.outcome = "CANCELLED";
          rec.result.error = "cancelled while queued";
          rec.result.finishedAt = new Date().toISOString();
          this.store.upsertRun(rec);
        }
        return true;
      }
    }
    return false;
  }

  pendingApproval(runId: string): GateState | null {
    const rec = this.store.getRun(runId);
    return rec?.status === "AWAITING_HUMAN"
      ? (rec.result.suspension?.gate ?? null)
      : null;
  }

  /**
   * Answer a suspended run's gate. Applies the lazy timeout policy against
   * the persisted deadline, records the (redacted) feedback, and either
   * fails the run (reject / timeout-abort) or re-enqueues it at the front
   * of its workspace queue with adjusted resume state.
   */
  answer(
    runId: string,
    ans: GateAnswer,
  ): { ok: boolean; applied?: AnswerApplied } {
    const rec = this.store.getRun(runId);
    const susp = rec?.result.suspension;
    if (
      rec?.status !== "AWAITING_HUMAN" ||
      !susp?.gate ||
      !susp.resume ||
      !rec?.request
    )
      return { ok: false };
    const gate = susp.gate;
    const ws = rec.result.workspaceDir;
    const emitEv = (
      kind: string,
      message: string,
      data?: Record<string, unknown>,
    ) => {
      const e: RunEvent = {
        runId,
        ts: new Date().toISOString(),
        kind,
        step: gate.step,
        message,
        data: { step: gate.step, ...(data ?? {}) },
      };
      this.store.addEvent(e);
      this.emit(e);
    };
    const finishFailed = (error: string) => {
      rec.status = "FAILED";
      rec.result.outcome = "FAILED";
      rec.result.error = error;
      rec.result.finishedAt = new Date().toISOString();
      rec.result.suspension = null;
      this.store.upsertRun(rec);
      this.pump(ws);
    };

    let decision = ans.decision;
    let applied: AnswerApplied =
      ans.decision === "reject" ? "rejected" : ans.decision;
    if (gate.deadlineAt && Date.now() > Date.parse(gate.deadlineAt)) {
      if (gate.timeoutPolicy === "abort") {
        emitEv("approval_timeout", `gate timed out at step '${gate.step}'`, {
          decision: "reject",
        });
        finishFailed(`approval timeout at gate '${gate.step}'`);
        return { ok: true, applied: "timeout-abort" };
      }
      decision = "approve";
      applied = "timeout-auto-approve";
      emitEv("approval_granted", "auto-approved on gate timeout", {
        decision: "approve",
        auto: true,
      });
    } else if (decision === "reject") {
      emitEv("approval_rejected", ans.text ?? "rejected", {
        decision: "reject",
        text: ans.text ? redactSecrets(ans.text) : undefined,
      });
      finishFailed(`gate rejected at step '${gate.step}'`);
      return { ok: true, applied: "rejected" };
    } else {
      emitEv("approval_granted", ans.text ?? "approved", {
        decision,
        text: ans.text ? redactSecrets(ans.text) : undefined,
      });
    }

    const resume: ResumeState = { ...susp.resume };
    if (ans.text) resume.humanFeedback = ans.text;
    if (decision === "revise") {
      let target = gate.stepIndex;
      try {
        const pipeline = resolvePipeline(
          ws,
          rec.request.configPath ?? this.defaultConfigPath,
          rec.request.config.pipelineName,
        );
        const byName = gate.reviseFrom
          ? pipeline.steps.findIndex((s) => s.name === gate.reviseFrom)
          : -1;
        const authorIdx = pipeline.steps.findIndex(
          (s) => s.name === "author-proposal",
        );
        target =
          byName >= 0 ? byName : authorIdx >= 0 ? authorIdx : gate.stepIndex;
      } catch {
        /* keep the gate step as fallback */
      }
      resume.iterations++;
      if (resume.iterations > rec.request.config.maxIterations) {
        finishFailed(`revise budget exhausted at gate '${gate.step}'`);
        return { ok: true, applied: "rejected" };
      }
      resume.stepIndex = target;
    } else {
      resume.stepIndex = gate.stepIndex;
      if (gate.kind === "stall") resume.stallStreak = 0;
    }
    rec.status = "queued";
    rec.promoted = true;
    // Carry the adjusted resume state (feedback/target) for the re-enqueued
    // run; execute() reads it from result.suspension.resume.
    rec.result.suspension = { gate, resume };
    this.store.upsertRun(rec);
    const q = this.queues.get(ws) ?? [];
    q.unshift(runId);
    this.queues.set(ws, q);
    this.pump(ws);
    return { ok: true, applied };
  }

  resumeQueue(workspace: string): void {
    this.store.setQueuePaused(workspace, false);
    this.pump(workspace);
  }

  queueSnapshot(): RunRecord[] {
    const out: RunRecord[] = [];
    for (const q of this.queues.values())
      for (const id of q) {
        const r = this.store.getRun(id);
        if (r) out.push(r);
      }
    return out;
  }

  private pump(workspace: string): void {
    if (this.runningByWorkspace.has(workspace)) return;
    if (this.active.size >= this.workers) return;
    if (this.store.isQueuePaused(workspace)) return;
    const q = this.queues.get(workspace) ?? [];
    const runId = q.shift();
    this.queues.set(workspace, q);
    if (!runId) return;
    void this.execute(workspace, runId);
  }

  private async execute(workspace: string, runId: string): Promise<void> {
    const rec0 = this.store.getRun(runId);
    if (!rec0?.request) {
      this.pump(workspace);
      return;
    }
    const req = rec0.request;
    this.runningByWorkspace.add(workspace);
    const controller = new AbortController();
    const active: ActiveRun = { controller };
    this.active.set(runId, active);
    rec0.status = "running";
    // keep the preallocated run id? runTask generates a new one; simpler: let runTask own ids and remap.
    this.store.upsertRun(rec0);

    const onEvent = (e: RunEvent) => {
      this.store.addEvent(e);
      this.emit(e);
    };
    // Scoped native tools for triage-style agents: submissions are
    // bounded (enum validation, per-run cap, duplicate titles) and
    // linked to this run as their parent.
    let submittedCount = 0;
    const taskSubmitter: TaskSubmitter = async (t) => {
      if (!t.title?.trim()) return { error: "title is required" };
      if (!TASK_KINDS.includes(t.kind))
        return {
          error: `invalid kind '${t.kind}' (allowed: ${TASK_KINDS.join(", ")})`,
        };
      if (!TASK_PRIORITIES.includes(t.priority))
        return {
          error: `invalid priority '${t.priority}' (allowed: ${TASK_PRIORITIES.join(", ")})`,
        };
      if (submittedCount >= MAX_SUBMITTED_TASKS)
        return {
          error: `submission cap reached (${MAX_SUBMITTED_TASKS} tasks per run)`,
        };
      const norm = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
      const title = norm(t.title);
      const dup = this.store
        .listRuns(req.workspaceDir, 50)
        .find((r) => norm(r.result.task.split("\n")[0] ?? "") === title);
      if (dup)
        return {
          error: `duplicate of run ${dup.result.runId} (${dup.status})`,
        };
      submittedCount++;
      const child = this.submit({
        task: `${t.title.trim()}\n\n${t.description.trim()}`.trim(),
        workspaceDir: req.workspaceDir,
        config: { ...req.config, taskKind: t.kind as TaskKind },
        configPath: req.configPath,
        parentRunId: runId,
        priority: t.priority,
      });
      return { run_id: child.result.runId };
    };
    const recentTaskLister: RecentTaskLister = async (limit) =>
      this.store
        .listRuns(req.workspaceDir, Math.min(Math.max(limit || 20, 1), 100))
        .map((r) => ({
          run_id: r.result.runId,
          title: r.result.task,
          status: r.status,
        }));

    try {
      const { pipeline, env } = prepareRun(
        req.workspaceDir,
        req.configPath ?? this.defaultConfigPath,
        req.config.pipelineName,
      );
      const result = await runTask(req.task, req.workspaceDir, req.config, {
        pipeline,
        sessionFactory: this.sessionFactory,
        signal: controller.signal,
        env,
        onEvent: (e) => onEvent({ ...e, runId }),
        resume: rec0.result.suspension?.resume ?? undefined,
        humanGate: async () => SUSPEND_GATE,
        taskSubmitter,
        recentTaskLister,
      });
      const mapped = { ...result, runId };
      if (result.outcome === "SUSPENDED" && result.suspension) {
        const rec: RunRecord = {
          result: mapped,
          request: req,
          status: "AWAITING_HUMAN",
          promoted: false,
        };
        this.store.upsertRun(rec);
      } else {
        const status = statusForOutcome(result.outcome);
        const rec: RunRecord = {
          result: mapped,
          request: req,
          status,
          promoted: false,
        };
        this.store.upsertRun(rec);
        if (
          (result.outcome === "FAILED" || result.outcome === "CANCELLED") &&
          pipeline.project.pauseQueueOnFailure
        ) {
          this.store.setQueuePaused(workspace, true);
        }
      }
    } catch (e) {
      const rec = this.store.getRun(runId);
      if (rec) {
        rec.status = controller.signal.aborted ? "CANCELLED" : "FAILED";
        rec.result.outcome = rec.status;
        rec.result.error = (e as Error).message;
        rec.result.finishedAt = new Date().toISOString();
        this.store.upsertRun(rec);
      }
    } finally {
      this.active.delete(runId);
      this.runningByWorkspace.delete(workspace);
      this.pump(workspace);
    }
  }
}
