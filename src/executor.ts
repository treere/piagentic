import { emptyResult, type RunConfig } from "./models.js";
import { runTask, type RunEvent } from "./orchestrator.js";
import type { SessionFactory } from "./agent-session.js";
import { RunStore, memoryDigest, type RunRecord, type StoredRequest } from "./store.js";
import { resolvePipeline } from "./config.js";

interface ActiveRun {
  controller: AbortController;
  approveResolve: ((ok: boolean) => void) | null;
  approveStep: string;
}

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

  onEvent(cb: (e: RunEvent) => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit(e: RunEvent) { for (const cb of this.listeners) { try { cb(e); } catch { /* ignore */ } } }

  isActive(runId: string): boolean { return this.active.has(runId); }
  activeCount(): number { return this.active.size; }
  queuedCount(): number { let n = 0; for (const q of this.queues.values()) n += q.length; return n; }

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
    const rec: RunRecord = { result, request: req, status: "queued", promoted: false };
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
    return this.submit(structuredClone(rec.request));
  }

  promote(runId: string): boolean {
    for (const [ws, q] of this.queues) {
      const i = q.indexOf(runId);
      if (i >= 0) { q.splice(i, 1); q.unshift(runId); this.queues.set(ws, q); this.pump(ws); return true; }
    }
    return false;
  }

  updateQueued(runId: string, patch: { task?: string; workspaceDir?: string; config?: Partial<RunConfig>; configPath?: string | null }): RunRecord | null {
    const rec = this.store.getRun(runId);
    if (!rec || rec.status !== "queued" || !rec.request) return null;
    rec.request = { ...rec.request, ...patch, config: { ...rec.request.config, ...(patch.config ?? {}) } };
    rec.result.task = rec.request.task;
    this.store.upsertRun(rec);
    return rec;
  }

  cancel(runId: string): boolean {
    const a = this.active.get(runId);
    if (a) { a.controller.abort(); a.approveResolve?.(false); return true; }
    // queued: remove from queue and mark cancelled
    for (const [ws, q] of this.queues) {
      const i = q.indexOf(runId);
      if (i >= 0) {
        q.splice(i, 1); this.queues.set(ws, q);
        const rec = this.store.getRun(runId);
        if (rec) {
          rec.status = "CANCELLED"; rec.result.outcome = "CANCELLED"; rec.result.phase = "cancelled";
          rec.result.error = "cancelled while queued"; rec.result.finishedAt = new Date().toISOString();
          this.store.upsertRun(rec);
        }
        return true;
      }
    }
    return false;
  }

  pendingApproval(runId: string): string | null {
    const a = this.active.get(runId);
    return a?.approveResolve ? a.approveStep : null;
  }

  approve(runId: string, ok: boolean): boolean {
    const a = this.active.get(runId);
    if (!a?.approveResolve) return false;
    const step = a.approveStep;
    a.approveResolve(ok);
    a.approveResolve = null;
    const e: RunEvent = {
      runId, ts: new Date().toISOString(),
      kind: ok ? "approval_granted" : "approval_rejected",
      step, message: ok ? "approved" : "rejected", data: { step, ok },
    };
    this.store.addEvent(e);
    this.emit(e);
    return true;
  }

  resumeQueue(workspace: string): void {
    this.store.setQueuePaused(workspace, false);
    this.pump(workspace);
  }

  queueSnapshot(): RunRecord[] {
    const out: RunRecord[] = [];
    for (const q of this.queues.values()) for (const id of q) { const r = this.store.getRun(id); if (r) out.push(r); }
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
    if (!rec0?.request) { this.pump(workspace); return; }
    const req = rec0.request;
    this.runningByWorkspace.add(workspace);
    const controller = new AbortController();
    const active: ActiveRun = { controller, approveResolve: null, approveStep: "" };
    this.active.set(runId, active);
    rec0.status = "running";
    // keep the preallocated run id? runTask generates a new one; simpler: let runTask own ids and remap.
    this.store.upsertRun(rec0);

    const onEvent = (e: RunEvent) => {
      this.store.addEvent(e);
      this.emit(e);
    };
    try {
      const pipeline = resolvePipeline(req.workspaceDir, this.defaultConfigPath ?? req.configPath, req.config.pipelineName);
      const result = await runTask(req.task, req.workspaceDir, req.config, {
        pipeline,
        sessionFactory: this.sessionFactory,
        signal: controller.signal,
        memoryDigest: memoryDigest(this.store, req.workspaceDir),
        onEvent: (e) => onEvent({ ...e, runId }),
        approve: (_rid, step) => new Promise<boolean>((resolve) => {
          active.approveResolve = resolve; active.approveStep = step;
          onEvent({ runId, ts: new Date().toISOString(), kind: "approval_requested", step, message: `approval requested for step '${step}'` });
        }),
      });
      const rec: RunRecord = { result: { ...result, runId }, request: req, status: result.outcome, promoted: false };
      this.store.upsertRun(rec);
      if (result.outcome !== "DONE" && pipeline.project.pauseQueueOnFailure) {
        this.store.setQueuePaused(workspace, true);
      }
    } catch (e) {
      const rec = this.store.getRun(runId);
      if (rec) {
        rec.status = controller.signal.aborted ? "CANCELLED" : "FAILED";
        rec.result.outcome = rec.status;
        rec.result.phase = rec.status === "CANCELLED" ? "cancelled" : "failed";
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

export function configFromStored(c: RunConfig): RunConfig { return { ...c }; }
