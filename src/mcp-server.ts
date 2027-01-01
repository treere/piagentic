#!/usr/bin/env node
import { createServer } from "node:http";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

/**
 * Stateless MCP shim: every tool is a translation onto the daemon HTTP
 * API. The daemon (`piagentic serve`) is the sole owner of the store,
 * executor queue and gates; this process owns nothing.
 */
export function createMcpControlServer(opts: {
  serverUrl: string;
  token?: string | null;
}) {
  const base = opts.serverUrl.replace(/\/$/, "");
  const server = new McpServer({ name: "piagentic", version: "0.1.0" });
  const text = (v: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }],
  });

  async function api(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: unknown }> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          ...(opts.token ? { "x-piagentic-token": opts.token } : {}),
          ...(init?.headers as Record<string, string> | undefined),
        },
      });
    } catch {
      throw new Error(
        `piagentic daemon not reachable at ${base} — start it with: piagentic serve`,
      );
    }
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  }
  const fail = (status: number, body: unknown, fallback: string) => {
    throw new Error(
      (body as { error?: string } | null)?.error ??
        `${fallback} (daemon ${status})`,
    );
  };

  server.tool(
    "projects_list",
    "List discovered projects with ids",
    {},
    async () => {
      const { status, body } = await api("/projects");
      if (status !== 200) fail(status, body, "projects request failed");
      return text(
        (body as { id: string; path: string; name?: string }[]).map((p) => ({
          id: p.id,
          path: p.path,
          name: p.name ?? String(p.path).split("/").pop(),
        })),
      );
    },
  );
  server.tool(
    "project_runs",
    "List runs for a project id or workspace path",
    { project: z.string() },
    async ({ project }) => {
      const { body: projects } = await api("/projects");
      const proj = Array.isArray(projects)
        ? (projects as { id: string; path: string }[]).find(
            (p) => p.id === project,
          )
        : undefined;
      const ws = proj?.path ?? project;
      const { status, body } = await api(
        `/runs?workspace=${encodeURIComponent(resolve(ws))}`,
      );
      if (status !== 200) fail(status, body, "runs request failed");
      return text(
        (body as { run_id: string; outcome?: string; task?: string }[]).map(
          (r) => ({
            run_id: r.run_id,
            outcome: r.outcome,
            task: r.task,
          }),
        ),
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
      const { status, body } = await api("/runs", {
        method: "POST",
        body: JSON.stringify({
          task,
          dir: resolve(dir),
          model,
          worktree: !!worktree,
          allow_push: !!push,
          open_pr: !!open_pr,
          max_iterations,
        }),
      });
      if (status >= 400) fail(status, body, "submit failed");
      const b = body as { run_id: string; queue_position?: number | null };
      return text({
        run_id: b.run_id,
        status: "queued",
        queue_position: b.queue_position ?? null,
      });
    },
  );
  server.tool(
    "run_status",
    "Get a run's status/result by id",
    { run_id: z.string() },
    async ({ run_id }) => {
      const { status, body } = await api(`/runs/${run_id}`);
      if (status === 404) return text({ error: "not found" });
      if (status !== 200) fail(status, body, "status request failed");
      const b = body as {
        outcome?: string;
        status?: string;
        error?: unknown;
        integration?: unknown;
      };
      return text({
        run_id,
        outcome: b.outcome,
        status: b.status,
        error: b.error,
        integration: b.integration,
      });
    },
  );
  server.tool(
    "run_events",
    "Get stored events for a run",
    { run_id: z.string() },
    async ({ run_id }) => {
      const { status, body } = await api(`/runs/${run_id}`);
      if (status === 404) return text([]);
      if (status !== 200) fail(status, body, "events request failed");
      return text((body as { events?: unknown[] }).events ?? []);
    },
  );
  server.tool(
    "run_retry",
    "Resubmit a finished run with its stored parameters",
    { run_id: z.string() },
    async ({ run_id }) => {
      const { status, body } = await api(`/runs/${run_id}/retry`, {
        method: "POST",
      });
      const rid = (body as { run_id?: string } | null)?.run_id;
      return text(
        status < 300 && rid ? { run_id: rid } : { error: "cannot retry" },
      );
    },
  );
  server.tool(
    "run_cancel",
    "Cancel an active or queued run",
    { run_id: z.string() },
    async ({ run_id }) => {
      const { status, body } = await api(`/runs/${run_id}`, {
        method: "DELETE",
      });
      return text({
        ok: (body as { ok?: boolean } | null)?.ok ?? status < 300,
      });
    },
  );
  server.tool(
    "run_diff",
    "Get branch diff (stat + patch) for a run",
    { run_id: z.string() },
    async ({ run_id }) => {
      const { status, body } = await api(`/runs/${run_id}/diff`);
      if (status === 404) return text({ error: "not found" });
      if (status !== 200) fail(status, body, "diff request failed");
      return text(body);
    },
  );
  server.tool(
    "stats_summary",
    "Run statistics, optionally scoped to a workspace",
    { workspace: z.string().optional() },
    async ({ workspace }) => {
      const qs = workspace
        ? `?workspace=${encodeURIComponent(resolve(workspace))}`
        : "";
      const { status, body } = await api(`/stats${qs}`);
      if (status !== 200) fail(status, body, "stats request failed");
      return text(body);
    },
  );
  server.tool("queue_list", "List queued runs", {}, async () => {
    const { status, body } = await api("/queue");
    if (status !== 200) fail(status, body, "queue request failed");
    return text(
      (
        body as {
          queue: { run_id: string; workspace: string; task: string }[];
        }
      ).queue.map((r) => ({
        run_id: r.run_id,
        workspace: r.workspace,
        task: r.task,
      })),
    );
  });
  server.tool(
    "queue_update",
    "Edit a queued run's task/config",
    { run_id: z.string(), task: z.string().optional() },
    async ({ run_id, task }) => {
      const { status } = await api(`/runs/${run_id}`, {
        method: "PATCH",
        body: JSON.stringify(task ? { task } : {}),
      });
      return text(status === 200 ? { ok: true } : { error: "not queued" });
    },
  );
  server.tool(
    "queue_promote",
    "Move a queued run to the front of its workspace queue",
    { run_id: z.string() },
    async ({ run_id }) => {
      const { status, body } = await api(`/runs/${run_id}/promote`, {
        method: "POST",
      });
      return text({
        ok: (body as { ok?: boolean } | null)?.ok ?? status === 200,
      });
    },
  );
  server.tool(
    "queue_resume",
    "Resume a paused workspace queue",
    { workspace: z.string() },
    async ({ workspace }) => {
      const { status } = await api("/queue/resume", {
        method: "POST",
        body: JSON.stringify({ workspace: resolve(workspace) }),
      });
      return text({ ok: status === 200 });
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
    async ({ run_id, decision, text: answerText }) => {
      const { body } = await api(`/runs/${run_id}/answer`, {
        method: "POST",
        body: JSON.stringify({ decision, text: answerText }),
      });
      return text(body);
    },
  );
  return { server };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  let serverUrl = "http://127.0.0.1:8765";
  let transport = "stdio";
  let host = "127.0.0.1";
  let port = 8766;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--server") serverUrl = argv[++i];
    else if (argv[i] === "--transport") transport = argv[++i];
    else if (argv[i] === "--host") host = argv[++i];
    else if (argv[i] === "--port") port = parseInt(argv[++i], 10);
  }
  const { server } = createMcpControlServer({
    serverUrl,
    token: process.env.PIAGENTIC_TOKEN || null,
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
