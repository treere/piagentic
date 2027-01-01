import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Executor } from "./executor.js";
import * as git from "./git.js";
import { DEFAULT_RUN_CONFIG, type RunConfig } from "./models.js";
import { computeStats, projectIdForPath, type RunStore } from "./store.js";

/**
 * MCP control tools bound directly to the daemon's store/executor.
 * The daemon mounts this at `/mcp` (Streamable HTTP, stateless); there
 * is no separate MCP process any more.
 */
export function createDaemonMcpServer(opts: {
  store: RunStore;
  executor: Executor;
  allowedRoots: string[];
}) {
  const { store, executor } = opts;
  const server = new McpServer({ name: "piagentic", version: "0.1.0" });
  const text = (v: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }],
  });
  const checkAllowed = (ws: string) =>
    !opts.allowedRoots.length ||
    opts.allowedRoots.some(
      (r) =>
        resolve(ws) === resolve(r) || resolve(ws).startsWith(`${resolve(r)}/`),
    );

  server.tool(
    "projects_list",
    "List registered projects with ids",
    {},
    async () =>
      text(
        store.listProjectPaths().map((p) => ({
          id: projectIdForPath(p),
          path: p,
          name: p.split("/").pop(),
        })),
      ),
  );
  server.tool(
    "project_runs",
    "List runs for a project id or workspace path",
    { project: z.string() },
    async ({ project }) => {
      const hit = store
        .listProjectPaths()
        .find((p) => projectIdForPath(p) === project);
      const ws = hit ?? project;
      return text(
        store.listRuns(resolve(ws), 100).map((r) => ({
          run_id: r.result.runId,
          outcome: r.result.outcome,
          task: r.result.task,
        })),
      );
    },
  );
  server.tool(
    "run_submit",
    "Submit a task to a workspace (async). Push/PR/worktree off unless requested.",
    {
      task: z.string(),
      dir: z.string(),
      model: z.string().optional(),
      worktree: z.boolean().optional(),
      push: z.boolean().optional(),
      open_pr: z.boolean().optional(),
      max_iterations: z.number().int().optional(),
    },
    async ({ task, dir, model, worktree, push, open_pr, max_iterations }) => {
      if (!checkAllowed(dir))
        throw new Error(`workspace outside allowed roots: ${dir}`);
      const config: RunConfig = {
        ...DEFAULT_RUN_CONFIG,
        model: model ?? null,
        worktree: !!worktree,
        allowPush: !!push,
        openPr: !!open_pr,
        maxIterations: max_iterations ?? DEFAULT_RUN_CONFIG.maxIterations,
      };
      const ws = resolve(dir);
      const rec = executor.submit({
        task,
        workspaceDir: ws,
        config,
        configPath: null,
      });
      store.registerProject(ws);
      const idx = executor
        .queueSnapshot()
        .filter((r) => r.result.workspaceDir === ws)
        .findIndex((r) => r.result.runId === rec.result.runId);
      return text({
        run_id: rec.result.runId,
        status: "queued",
        queue_position: idx >= 0 ? idx + 1 : null,
      });
    },
  );
  server.tool(
    "run_status",
    "Get a run's status/result by id",
    { run_id: z.string() },
    async ({ run_id }) => {
      const r = store.getRun(run_id);
      return text(
        r
          ? {
              run_id,
              outcome: r.result.outcome,
              status: r.status,
              error: r.result.error,
              integration: r.result.integration,
            }
          : { error: "not found" },
      );
    },
  );
  server.tool(
    "run_events",
    "Get stored events for a run",
    { run_id: z.string() },
    async ({ run_id }) =>
      text(store.listEvents(run_id, 0, 1000).map((x) => x.event)),
  );
  server.tool(
    "run_retry",
    "Resubmit a finished run with its stored parameters",
    { run_id: z.string() },
    async ({ run_id }) => {
      const r = executor.retry(run_id);
      return text(r ? { run_id: r.result.runId } : { error: "cannot retry" });
    },
  );
  server.tool(
    "run_cancel",
    "Cancel an active or queued run",
    { run_id: z.string() },
    async ({ run_id }) => text({ ok: executor.cancel(run_id) }),
  );
  server.tool(
    "run_diff",
    "Get branch diff (stat + patch) for a run",
    { run_id: z.string() },
    async ({ run_id }) => {
      const r = store.getRun(run_id);
      if (!r) return text({ error: "not found" });
      const ws = r.result.workspaceDir;
      if (!git.isRepo(ws)) return text({ error: "not a git repo" });
      const branch = r.result.integration.branch;
      const base = r.result.integration.baseCommit || "HEAD";
      const files = (range: string) =>
        git
          .diffNumstat(ws, range)
          .map((f) => ({ path: f.path, additions: f.add, deletions: f.del }));
      if (branch && git.branchExists(ws, branch)) {
        const d = git.branchDiff(ws, branch, base);
        return text({
          files: files(`${base}...${branch}`),
          base,
          diff: d.patch,
          stat: d.stat,
          truncated: d.truncated,
        });
      }
      return text({
        files: files("HEAD"),
        base: "HEAD",
        diff: git.workingTreeDiff(ws, 100000),
        truncated: false,
      });
    },
  );
  server.tool(
    "stats_summary",
    "Run statistics, optionally scoped to a workspace",
    { workspace: z.string().optional() },
    async ({ workspace }) =>
      text(computeStats(store, workspace ? resolve(workspace) : undefined)),
  );
  server.tool("queue_list", "List queued runs", {}, async () =>
    text(
      executor.queueSnapshot().map((r) => ({
        run_id: r.result.runId,
        workspace: r.result.workspaceDir,
        task: r.result.task,
      })),
    ),
  );
  server.tool(
    "queue_update",
    "Edit a queued run's task/config",
    { run_id: z.string(), task: z.string().optional() },
    async ({ run_id, task }) => {
      const r = executor.updateQueued(run_id, task ? { task } : {});
      return text(r ? { ok: true } : { error: "not queued" });
    },
  );
  server.tool(
    "queue_promote",
    "Move a queued run to the front of its workspace queue",
    { run_id: z.string() },
    async ({ run_id }) => text({ ok: executor.promote(run_id) }),
  );
  server.tool(
    "queue_resume",
    "Resume a paused workspace queue",
    { workspace: z.string() },
    async ({ workspace }) => {
      executor.resumeQueue(resolve(workspace));
      return text({ ok: true });
    },
  );
  server.tool(
    "run_answer",
    "Answer a suspended run's human gate with a decision and optional feedback text that reaches the model on resume",
    {
      run_id: z.string(),
      decision: z.enum(["approve", "revise", "reject"]),
      text: z.string().optional(),
    },
    async ({ run_id, decision, text: answerText }) =>
      text(executor.answer(run_id, { decision, text: answerText })),
  );
  return { server };
}
