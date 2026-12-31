#!/usr/bin/env node
import { createServer } from "node:http";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { Executor } from "./executor.js";
import * as git from "./git.js";
import { DEFAULT_RUN_CONFIG, type RunConfig } from "./models.js";
import {
  discoverProjects,
  projectIdForPath,
  projectPathForId,
} from "./service.js";
import { computeStats, RunStore } from "./store.js";

export async function createMcpControlServer(opts: {
  storePath: string;
  allowedRoots: string[];
  sessionFactory?: import("./agent-session.js").SessionFactory;
}) {
  const store = new RunStore(opts.storePath);
  store.markInterruptedRunning();
  const factory =
    opts.sessionFactory ??
    (await import("./agent-session.js")).piSessionFactory;
  const executor = new Executor(store, factory, 4);
  executor.restoreQueue();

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

  const projectList = () => {
    const seen = new Map<string, string>();
    for (const r of store.listRuns(undefined, 10000))
      seen.set(projectIdForPath(r.result.workspaceDir), r.result.workspaceDir);
    for (const root of opts.allowedRoots)
      for (const p of discoverProjects(root)) seen.set(projectIdForPath(p), p);
    return [...seen.entries()].map(([id, p]) => ({
      id,
      path: p,
      name: p.split("/").pop(),
    }));
  };

  server.tool(
    "projects_list",
    "List discovered projects with ids",
    {},
    async () => text(projectList()),
  );
  server.tool(
    "project_runs",
    "List runs for a project id or workspace path",
    { project: z.string() },
    async ({ project }) => {
      const p = projectPathForId(store, project, opts.allowedRoots) ?? project;
      return text(
        store.listRuns(resolve(p), 100).map((r) => ({
          run_id: r.result.runId,
          outcome: r.result.outcome,
          phase: r.result.phase,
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
      const rec = executor.submit({
        task,
        workspaceDir: resolve(dir),
        config,
        configPath: null,
      });
      return text({ run_id: rec.result.runId, status: "queued" });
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
              phase: r.result.phase,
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
      const branch = r.result.integration.branch;
      if (branch && git.branchExists(ws, branch)) {
        const d = git.branchDiff(
          ws,
          branch,
          r.result.integration.baseCommit || "HEAD",
        );
        return text({
          stat: d.stat,
          patch: d.patch.slice(0, 50000),
          truncated: d.truncated,
        });
      }
      return text({
        stat: git.diffStat(ws),
        patch: git.workingTreeDiff(ws, 50000),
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
    "run_approve",
    "Resolve a human approval gate for a run",
    { run_id: z.string(), approved: z.boolean() },
    async ({ run_id, approved }) =>
      text(
        executor.answer(run_id, { decision: approved ? "approve" : "reject" }),
      ),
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
  return { server, store, executor };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const allowedRoots: string[] = [];
  let db = ".piagentic.db";
  let transport = "stdio";
  let host = "127.0.0.1";
  let port = 8766;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--allowed-root") allowedRoots.push(argv[++i]);
    else if (argv[i] === "--db") db = argv[++i];
    else if (argv[i] === "--transport") transport = argv[++i];
    else if (argv[i] === "--host") host = argv[++i];
    else if (argv[i] === "--port") port = parseInt(argv[++i], 10);
  }
  const { server } = await createMcpControlServer({
    storePath: db,
    allowedRoots,
  });
  if (transport === "http") {
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
      throw new Error(
        "HTTP MCP transport binds loopback only; use stdio for other hosts",
      );
    }
    const httpServer = createServer(async (req, res) => {
      const t = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(t);
      await t.handleRequest(req, res);
    });
    httpServer.listen(port, host);
  } else {
    await server.connect(new StdioServerTransport());
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
