import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CONFIG_DIR, CONFIG_FILE } from "./config.js";
import {
  DEFAULT_RUN_CONFIG,
  type RunConfig,
  type RunResult,
} from "./models.js";
import type { RunEvent } from "./orchestrator.js";
import { redactSecrets } from "./util.js";

export function projectIdForPath(p: string): string {
  return createHash("sha256").update(resolve(p)).digest("hex").slice(0, 16);
}

export function isProjectDir(d: string): boolean {
  return (
    existsSync(join(d, ".git")) ||
    existsSync(join(d, CONFIG_DIR, "pipeline.toml")) ||
    existsSync(join(d, CONFIG_FILE))
  );
}

export function discoverProjects(root: string, depth = 3): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  const walk = (d: string, level: number) => {
    if (isProjectDir(d)) {
      out.push(resolve(d));
      return;
    }
    if (level <= 0) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.startsWith(".") || e === "node_modules") continue;
      const p = join(d, e);
      try {
        if (statSync(p).isDirectory()) walk(p, level - 1);
      } catch {
        /* ignore */
      }
    }
  };
  walk(root, depth);
  return out;
}

export function isAllowedWorkspace(
  ws: string,
  allowedRoots: string[],
): boolean {
  if (!allowedRoots.length) return true;
  const abs = resolve(ws);
  return allowedRoots.some(
    (r) => abs === resolve(r) || abs.startsWith(`${resolve(r)}/`),
  );
}

export interface SubmitBody {
  task?: string;
  dir?: string;
  workspace?: string;
  workspace_dir?: string;
  config?: Partial<RunConfig> & Record<string, unknown>;
  max_iterations?: number;
  max_tokens?: number;
  allow_push?: boolean;
  open_pr?: boolean;
  worktree?: boolean;
  model?: string | null;
  base_branch?: string;
  pipeline_name?: string;
  config_path?: string;
  task_kind?: RunConfig["taskKind"];
  skip_approvals?: boolean;
}

/** Map a submit body (HTTP wire shape, also used by the MCP submit tool) to a RunConfig. */
export function toRunConfig(body: SubmitBody): RunConfig {
  const c = body.config ?? {};
  const pick = <K extends keyof RunConfig>(
    camel: K,
    snake?: string,
  ): RunConfig[K] | undefined => {
    if (c[camel] !== undefined) return c[camel] as RunConfig[K];
    if (snake && c[snake] !== undefined) return c[snake] as RunConfig[K];
    return undefined;
  };
  return {
    ...DEFAULT_RUN_CONFIG,
    maxIterations:
      body.max_iterations ??
      pick("maxIterations") ??
      DEFAULT_RUN_CONFIG.maxIterations,
    maxTokens:
      body.max_tokens ?? pick("maxTokens") ?? DEFAULT_RUN_CONFIG.maxTokens,
    allowPush: body.allow_push ?? pick("allowPush") ?? false,
    openPr: body.open_pr ?? pick("openPr") ?? false,
    worktree: body.worktree ?? pick("worktree") ?? false,
    skipApprovals: body.skip_approvals ?? pick("skipApprovals") ?? false,
    taskKind: body.task_kind ?? pick("taskKind") ?? "auto",
    pipelineName: body.pipeline_name ?? pick("pipelineName") ?? "",
    baseBranch: body.base_branch ?? pick("baseBranch") ?? "",
    model: body.model ?? pick("model") ?? null,
    commandTimeout: pick("commandTimeout") ?? DEFAULT_RUN_CONFIG.commandTimeout,
    stallGateAfter: pick("stallGateAfter") ?? 0,
  };
}

export interface StoredRequest {
  task: string;
  workspaceDir: string;
  config: RunConfig;
  configPath: string | null;
  /** Set when this run was queued by another run's scoped submit_task tool. */
  parentRunId?: string;
  /** Triage priority recorded by the submitting agent, when applicable. */
  priority?: string;
}

export type RunStatus =
  | "queued"
  | "running"
  | "AWAITING_HUMAN"
  | "DONE"
  | "FAILED"
  | "CANCELLED"
  | "INTERRUPTED";

/** Map a run outcome to its stored status (single source for api + executor). */
export function statusForOutcome(outcome: RunResult["outcome"]): RunStatus {
  return outcome === "DONE"
    ? "DONE"
    : outcome === "CANCELLED"
      ? "CANCELLED"
      : outcome === "SUSPENDED"
        ? "AWAITING_HUMAN"
        : "FAILED";
}

/** Canonical run payload for API/CLI consumers (single source; service enriches further). */
export function summarizeRun(rec: RunRecord) {
  const r = rec.result;
  const cfg = rec.request?.config;
  return {
    run_id: r.runId,
    id: r.runId,
    task: r.task,
    workspace: r.workspaceDir,
    workspace_dir: r.workspaceDir,
    // Dashboard contract: queued/running/suspended runs report those as the outcome.
    outcome:
      rec.status === "queued"
        ? "QUEUED"
        : rec.status === "running"
          ? "RUNNING"
          : rec.status === "AWAITING_HUMAN"
            ? "SUSPENDED"
            : r.outcome,
    status: rec.status,
    iterations: r.iterations,
    plan: r.plan,
    test_report: r.testReport,
    review: r.review,
    integration: r.integration,
    error: r.error,
    warnings: r.warnings,
    pipeline_source: r.pipelineSource,
    started_at: r.startedAt,
    finished_at: r.finishedAt,
    created_at: r.startedAt,
    tokens_used: r.tokensUsed,
    ...(cfg
      ? {
          max_iterations: cfg.maxIterations,
          max_tokens: cfg.maxTokens,
          model: cfg.model,
          task_kind: cfg.taskKind,
          allow_push: cfg.allowPush,
          open_pr: cfg.openPr,
          worktree: cfg.worktree,
          skip_approvals: cfg.skipApprovals,
          pipeline_name: cfg.pipelineName,
          base_branch: cfg.baseBranch,
        }
      : {}),
  };
}

export interface RunRecord {
  result: RunResult;
  request: StoredRequest | null;
  status: RunStatus;
  promoted: boolean;
}

export class RunStore {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:")
      mkdirSync(dirname(path) || ".", { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;",
    );
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, workspace TEXT NOT NULL, task TEXT NOT NULL,
        outcome TEXT, status TEXT NOT NULL,
        payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runs_ws ON runs(workspace, created_at DESC);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL,
        ts TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, id);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS projects (
        path TEXT PRIMARY KEY, registered_at TEXT NOT NULL
      );
    `);
  }
  close(): void {
    this.db.close();
  }

  /** Add a workspace to the daemon's project registry (idempotent). */
  registerProject(path: string): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO projects(path, registered_at) VALUES (?, ?)",
      )
      .run(path, new Date().toISOString());
  }

  /** All registered project paths, sorted. */
  listProjectPaths(): string[] {
    const rows = this.db
      .prepare("SELECT path FROM projects ORDER BY path")
      .all() as { path: string }[];
    return rows.map((r) => r.path);
  }

  /** Remove a project from the registry (run history is untouched). */
  unregisterProject(path: string): boolean {
    const r = this.db.prepare("DELETE FROM projects WHERE path = ?").run(path);
    return Number(r.changes) > 0;
  }

  upsertRun(rec: RunRecord): void {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT created_at FROM runs WHERE id = ?")
      .get(rec.result.runId) as { created_at: string } | undefined;
    this.db
      .prepare(`
      INSERT INTO runs(id, workspace, task, outcome, status, payload, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET outcome=excluded.outcome,
        status=excluded.status, payload=excluded.payload, updated_at=excluded.updated_at
    `)
      .run(
        rec.result.runId,
        rec.result.workspaceDir,
        rec.result.task,
        rec.result.outcome,
        rec.status,
        JSON.stringify(rec),
        existing?.created_at ?? now,
        now,
      );
  }
  getRun(id: string): RunRecord | null {
    const row = this.db
      .prepare("SELECT payload FROM runs WHERE id = ?")
      .get(id) as { payload: string } | undefined;
    return row ? (JSON.parse(row.payload) as RunRecord) : null;
  }
  listRuns(workspace?: string, limit = 200): RunRecord[] {
    const rows = (
      workspace
        ? this.db
            .prepare(
              "SELECT payload FROM runs WHERE workspace = ? ORDER BY created_at DESC LIMIT ?",
            )
            .all(workspace, limit)
        : this.db
            .prepare(
              "SELECT payload FROM runs ORDER BY created_at DESC LIMIT ?",
            )
            .all(limit)
    ) as { payload: string }[];
    return rows.map((r) => JSON.parse(r.payload) as RunRecord);
  }
  listByStatus(status: RunStatus): RunRecord[] {
    const rows = this.db
      .prepare(
        "SELECT payload FROM runs WHERE status = ? ORDER BY created_at ASC",
      )
      .all(status) as { payload: string }[];
    return rows.map((r) => JSON.parse(r.payload) as RunRecord);
  }
  markInterruptedRunning(): void {
    this.db
      .prepare("UPDATE runs SET status='INTERRUPTED' WHERE status='running'")
      .run();
  }
  deleteRun(id: string): void {
    this.db.prepare("DELETE FROM runs WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM events WHERE run_id = ?").run(id);
  }
  prune(olderThanDays: number): number {
    const cutoff = new Date(
      Date.now() - olderThanDays * 86400_000,
    ).toISOString();
    const rows = this.db
      .prepare(
        "SELECT id FROM runs WHERE created_at < ? AND status NOT IN ('queued','running')",
      )
      .all(cutoff) as { id: string }[];
    for (const r of rows) this.deleteRun(r.id);
    return rows.length;
  }

  addEvent(e: RunEvent): void {
    this.db
      .prepare(
        "INSERT INTO events(run_id, ts, kind, payload) VALUES (?, ?, ?, ?)",
      )
      .run(
        e.runId,
        e.ts,
        e.kind,
        JSON.stringify({
          ...e,
          message: e.message ? redactSecrets(e.message) : e.message,
        }),
      );
  }
  /** Latest step lifecycle event for a run (ignores the much more numerous agent/progress rows). */
  lastStepEvent(runId: string): RunEvent | null {
    const row = this.db
      .prepare(
        "SELECT payload FROM events WHERE run_id = ? AND kind IN ('step_started','step','step_skipped','step_finished','step_failed') ORDER BY id DESC LIMIT 1",
      )
      .get(runId) as { payload: string } | undefined;
    return row ? (JSON.parse(row.payload) as RunEvent) : null;
  }

  listEvents(
    runId: string,
    afterId = 0,
    limit = 500,
  ): { id: number; event: RunEvent }[] {
    const rows = this.db
      .prepare(
        "SELECT id, payload FROM events WHERE run_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
      )
      .all(runId, afterId, limit) as { id: number; payload: string }[];
    return rows.map((r) => ({
      id: r.id,
      event: JSON.parse(r.payload) as RunEvent,
    }));
  }
  lastEventId(runId: string): number {
    const row = this.db
      .prepare("SELECT MAX(id) AS m FROM events WHERE run_id = ?")
      .get(runId) as { m: number | null };
    return row?.m ?? 0;
  }
  /** Per-step token usage rows (workspace, model, in/out) from `step` events that carry usage. */
  stepTokenTotals(
    workspace?: string,
  ): { workspace: string; model: string; input: number; output: number }[] {
    const rows = (
      workspace
        ? this.db
            .prepare(
              "SELECT e.payload AS payload, r.workspace AS workspace FROM events e JOIN runs r ON r.id = e.run_id WHERE e.kind = 'step' AND r.workspace = ?",
            )
            .all(workspace)
        : this.db
            .prepare(
              "SELECT e.payload AS payload, r.workspace AS workspace FROM events e JOIN runs r ON r.id = e.run_id WHERE e.kind = 'step'",
            )
            .all()
    ) as { payload: string; workspace: string }[];
    const out: {
      workspace: string;
      model: string;
      input: number;
      output: number;
    }[] = [];
    for (const row of rows) {
      let data: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(row.payload) as {
          data?: Record<string, unknown>;
        };
        data = parsed.data ?? {};
      } catch {
        continue;
      }
      const tin = data.tokens_in;
      if (typeof tin !== "number") continue; // provider omitted usage: unknown, never fabricated
      out.push({
        workspace: row.workspace,
        model:
          typeof data.model === "string" && data.model ? data.model : "unknown",
        input: tin,
        output: typeof data.tokens_out === "number" ? data.tokens_out : 0,
      });
    }
    return out;
  }

  setQueuePaused(workspace: string, paused: boolean): void {
    this.db
      .prepare(
        "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(`paused:${workspace}`, paused ? "1" : "0");
  }
  isQueuePaused(workspace: string): boolean {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(`paused:${workspace}`) as { value: string } | undefined;
    return row?.value === "1";
  }
}

export interface Stats {
  total: number;
  done: number;
  failed: number;
  cancelled: number;
  successRate: number;
  avgIterations: number;
  avgDurationMs: number;
  topFailingSteps: { step: string; count: number }[];
  tokens: {
    input: number;
    output: number;
    byModel: { model: string; tokens: number }[];
    byWorkspace: { workspace: string; tokens: number }[];
  };
}
export function computeStats(store: RunStore, workspace?: string): Stats {
  const runs = store.listRuns(workspace, 10000).map((r) => r.result);
  const total = runs.length;
  const done = runs.filter((r) => r.outcome === "DONE").length;
  const failed = runs.filter((r) => r.outcome === "FAILED").length;
  const cancelled = runs.filter((r) => r.outcome === "CANCELLED").length;
  const dur = runs
    .map((r) =>
      r.finishedAt && r.startedAt
        ? Date.parse(r.finishedAt) - Date.parse(r.startedAt)
        : 0,
    )
    .filter((x) => x > 0);
  const failing: Record<string, number> = {};
  for (const r of runs)
    if (r.error) {
      const m = r.error.match(/step '([^']+)'/);
      const k = m ? m[1] : "other";
      failing[k] = (failing[k] ?? 0) + 1;
    }
  const tokRows = store.stepTokenTotals(workspace);
  let tokIn = 0,
    tokOut = 0;
  const byModel = new Map<string, number>();
  const byWorkspace = new Map<string, number>();
  for (const r of tokRows) {
    tokIn += r.input;
    tokOut += r.output;
    byModel.set(r.model, (byModel.get(r.model) ?? 0) + r.input + r.output);
    byWorkspace.set(
      r.workspace,
      (byWorkspace.get(r.workspace) ?? 0) + r.input + r.output,
    );
  }
  const desc = (a: { tokens: number }, b: { tokens: number }) =>
    b.tokens - a.tokens;
  return {
    total,
    done,
    failed,
    cancelled,
    successRate: total ? done / total : 0,
    avgIterations: total
      ? runs.reduce((a, r) => a + r.iterations, 0) / total
      : 0,
    avgDurationMs: dur.length ? dur.reduce((a, b) => a + b, 0) / dur.length : 0,
    topFailingSteps: Object.entries(failing)
      .map(([step, count]) => ({ step, count }))
      .sort((a, b) => b.count - a.count),
    tokens: {
      input: tokIn,
      output: tokOut,
      byModel: [...byModel.entries()]
        .map(([model, tokens]) => ({ model, tokens }))
        .sort(desc)
        .slice(0, 5),
      byWorkspace: [...byWorkspace.entries()]
        .map(([ws, tokens]) => ({ workspace: ws, tokens }))
        .sort(desc)
        .slice(0, 10),
    },
  };
}
