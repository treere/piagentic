import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_RUN_CONFIG, type RunConfig } from "./models.js";
import { resolvePipeline } from "./config.js";
import { Executor } from "./executor.js";
import { RunStore, type RunRecord, type StoredRequest } from "./store.js";
import * as git from "./git.js";
import { slugify } from "./util.js";

export interface ServiceOptions {
  storePath: string;
  port: number;
  host: string;
  workers: number;
  token: string | null;
  allowedRoots: string[];
  configPath: string | null;
  sessionFactory?: import("./agent-session.js").SessionFactory;
}

export function projectIdForPath(p: string): string {
  return createHash("sha256").update(resolve(p)).digest("hex").slice(0, 16);
}
export function projectPathForId(store: RunStore, id: string, allowedRoots: string[]): string | null {
  for (const r of store.listRuns(undefined, 10000)) {
    if (projectIdForPath(r.result.workspaceDir) === id) return r.result.workspaceDir;
  }
  for (const root of allowedRoots) {
    for (const p of discoverProjects(root, 2)) if (projectIdForPath(p) === id) return p;
  }
  return null;
}
export function discoverProjects(root: string, depth = 2): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  const walk = (d: string, level: number) => {
    if (existsSync(join(d, ".git"))) { out.push(resolve(d)); return; }
    if (level <= 0) return;
    let entries: string[] = [];
    try { entries = readdirSync(d); } catch { return; }
    for (const e of entries) {
      if (e.startsWith(".") || e === "node_modules") continue;
      const p = join(d, e);
      try { if (statSync(p).isDirectory()) walk(p, level - 1); } catch { /* ignore */ }
    }
  };
  walk(root, depth);
  return out;
}

interface SubmitBody {
  task?: string; dir?: string; workspace?: string;
  config?: Partial<RunConfig> & Record<string, unknown>;
  max_iterations?: number; max_tokens?: number; allow_push?: boolean; open_pr?: boolean;
  worktree?: boolean; model?: string | null; base_branch?: string; pipeline_name?: string;
  task_kind?: RunConfig["taskKind"]; skip_approvals?: boolean;
}

function toRunConfig(body: SubmitBody): RunConfig {
  const c = body.config ?? {};
  const pick = <K extends keyof RunConfig>(camel: K, snake?: string): RunConfig[K] | undefined => {
    if (c[camel] !== undefined) return c[camel] as RunConfig[K];
    if (snake && c[snake] !== undefined) return c[snake] as RunConfig[K];
    return undefined;
  };
  return {
    ...DEFAULT_RUN_CONFIG,
    maxIterations: body.max_iterations ?? pick("maxIterations") ?? DEFAULT_RUN_CONFIG.maxIterations,
    maxTokens: body.max_tokens ?? pick("maxTokens") ?? DEFAULT_RUN_CONFIG.maxTokens,
    allowPush: body.allow_push ?? pick("allowPush") ?? false,
    openPr: body.open_pr ?? pick("openPr") ?? false,
    worktree: body.worktree ?? pick("worktree") ?? false,
    skipApprovals: body.skip_approvals ?? pick("skipApprovals") ?? false,
    taskKind: body.task_kind ?? pick("taskKind") ?? "auto",
    pipelineName: body.pipeline_name ?? pick("pipelineName") ?? "",
    baseBranch: body.base_branch ?? pick("baseBranch") ?? "",
    model: body.model ?? pick("model") ?? null,
    toolCallsLimit: pick("toolCallsLimit") ?? DEFAULT_RUN_CONFIG.toolCallsLimit,
    requestLimit: pick("requestLimit") ?? null,
    commandTimeout: pick("commandTimeout") ?? DEFAULT_RUN_CONFIG.commandTimeout,
    stallGateAfter: pick("stallGateAfter") ?? 0,
  };
}

function summarize(rec: RunRecord) {
  const r = rec.result;
  return {
    run_id: r.runId, id: r.runId, task: r.task, workspace: r.workspaceDir, workspace_dir: r.workspaceDir,
    outcome: r.outcome, phase: r.phase, status: rec.status, iterations: r.iterations,
   phase_history: r.phaseHistory, plan: r.plan, test_report: r.testReport, review: r.review,
    integration: r.integration, error: r.error, warnings: r.warnings,
    pipeline_source: r.pipelineSource, started_at: r.startedAt, finished_at: r.finishedAt,
    tokens_used: r.tokensUsed, project_id: projectIdForPath(r.workspaceDir),
  };
}

export async function startService(opts: ServiceOptions): Promise<{ close(): Promise<void>; executor: Executor; store: RunStore; port: number }> {
  if (opts.host !== "127.0.0.1" && opts.host !== "localhost" && opts.host !== "::1" && !opts.token) {
    throw new Error("binding beyond loopback requires a token (set DEV_SWARM_TOKEN or pass --token)");
  }
  const store = new RunStore(opts.storePath);
  store.markInterruptedRunning();
  const factory = opts.sessionFactory ?? (await import("./agent-session.js")).piSessionFactory;
  const executor = new Executor(store, factory, opts.workers, opts.configPath);
  executor.restoreQueue();

  const uiDir = join(dirname(fileURLToPath(import.meta.url)), "ui");
  const terminal = new Set(["DONE", "FAILED", "CANCELLED", "INTERRUPTED"]);

  const authorized = (req: IncomingMessage, url: URL): boolean => {
    if (!opts.token) return true;
    const header = req.headers["x-devswarm-token"];
    return header === opts.token || url.searchParams.get("token") === opts.token;
  };

  const sendJson = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage): Promise<Record<string, unknown>> => new Promise((resolveBody, reject) => {
    let data = "";
    req.on("data", (d) => { data += String(d); if (data.length > 1024 * 1024) req.destroy(); });
    req.on("end", () => { try { resolveBody(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });

  const checkAllowed = (ws: string): boolean => {
    if (!opts.allowedRoots.length) return true;
    const abs = resolve(ws);
    return opts.allowedRoots.some((r) => abs === resolve(r) || abs.startsWith(resolve(r) + "/"));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      // static UI
      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html" }); return res.end(readFileSync(join(uiDir, "index.html"), "utf8"));
      }
      if (req.method === "GET" && path === "/app.js") {
        res.writeHead(200, { "content-type": "text/javascript" }); return res.end(readFileSync(join(uiDir, "app.js"), "utf8"));
      }
      if (req.method === "GET" && path === "/styles.css") {
        res.writeHead(200, { "content-type": "text/css" }); return res.end(readFileSync(join(uiDir, "styles.css"), "utf8"));
      }
      if (!authorized(req, url)) return sendJson(res, 401, { error: "unauthorized" });

      if (req.method === "GET" && path === "/health") {
        return sendJson(res, 200, { ok: true, active: executor.activeCount(), queued: executor.queuedCount(), workers: opts.workers });
      }

      if (req.method === "POST" && path === "/runs") {
        const body = (await readBody(req)) as SubmitBody;
        const ws = body.dir ?? body.workspace;
        if (!body.task || !ws) return sendJson(res, 422, { error: "task and dir/workspace are required" });
        const absWs = resolve(ws);
        if (!existsSync(absWs)) return sendJson(res, 422, { error: `workspace not found: ${absWs}` });
        if (!checkAllowed(absWs)) return sendJson(res, 422, { error: `workspace outside allowed roots: ${absWs}` });
        // busy check: any queued/running run for this workspace that is active (worktree mode may parallelize -> only reject in-place)
        const cfg = toRunConfig(body);
        let pipeline;
        try { pipeline = resolvePipeline(absWs, opts.configPath, cfg.pipelineName); }
        catch (e) { return sendJson(res, 422, { error: (e as Error).message }); }
        if (pipeline.project.worktreeSupported === false && cfg.worktree) {
          return sendJson(res, 422, { error: "worktree not supported for this project" });
        }
        const useWt = cfg.worktree || pipeline.project.worktreeDefault;
        if (!useWt && !pipeline.project.commitToBase) {
          const busy = [...store.listByStatus("running"), ...executor.queueSnapshot()]
            .some((r) => r.result.workspaceDir === absWs);
          if (busy) return sendJson(res, 409, { error: "workspace busy" });
        }
        const stored: StoredRequest = { task: body.task, workspaceDir: absWs, config: cfg, configPath: opts.configPath };
        const rec = executor.submit(stored);
        return sendJson(res, 202, { run_id: rec.result.runId, id: rec.result.runId });
      }

      if (req.method === "GET" && path === "/runs") {
        const wsFilter = url.searchParams.get("workspace") ?? undefined;
        return sendJson(res, 200, store.listRuns(wsFilter).map(summarize));
      }

      if (req.method === "GET" && path === "/runs/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        const wsFilter = url.searchParams.get("workspace") ?? undefined;
        const send = () => { res.write(`data: ${JSON.stringify(store.listRuns(wsFilter).map(summarize))}\n\n`); };
        send();
        const timer = setInterval(send, 1000);
        req.on("close", () => clearInterval(timer));
        return;
      }

      if (req.method === "GET" && path === "/queue") {
        return sendJson(res, 200, executor.queueSnapshot().map(summarize));
      }
      if (req.method === "POST" && path === "/queue/resume") {
        const body = await readBody(req);
        const ws = String(body.workspace ?? body.dir ?? "");
        if (!ws) return sendJson(res, 422, { error: "workspace required" });
        executor.resumeQueue(resolve(ws));
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "GET" && path === "/projects") {
        const seen = new Map<string, string>();
        for (const r of store.listRuns(undefined, 10000)) seen.set(projectIdForPath(r.result.workspaceDir), r.result.workspaceDir);
        for (const root of opts.allowedRoots) for (const p of discoverProjects(root)) seen.set(projectIdForPath(p), p);
        const projects = [...seen.entries()].map(([id, p]) => {
          const runs = store.listRuns(p, 50).map(summarize);
          return { id, path: p, name: p.split("/").pop(), runs, run_count: runs.length, last_activity: runs[0]?.started_at ?? null };
        }).sort((a, b) => String(b.last_activity ?? "").localeCompare(String(a.last_activity ?? "")));
        return sendJson(res, 200, projects);
      }

      const projectMatch = path.match(/^\/projects\/([^/]+)(?:\/(config|memory(?:\/(.+))?))?$/);
      if (projectMatch && (path.startsWith("/projects/"))) {
        const pid = decodeURIComponent(projectMatch[1]);
        const p = projectPathForId(store, pid, opts.allowedRoots) ?? (existsSync(pid) ? pid : null);
        if (!p) return sendJson(res, 404, { error: "project not found" });
        if (path.endsWith("/config")) {
          let cfgInfo: unknown = null;
          try {
            const pipeline = resolvePipeline(p, opts.configPath);
            const components: string[] = [];
            const devDir = join(p, ".devswarm");
            if (existsSync(devDir)) {
              const walk = (d: string) => { for (const e of readdirSync(d)) { const fp = join(d, e); if (statSync(fp).isDirectory()) walk(fp); else components.push(fp.slice(p.length + 1)); } };
              walk(devDir);
            }
            cfgInfo = {
              source: pipeline.source,
              agents: pipeline.agents.map((a) => ({ name: a.name, role: a.role, model: a.model })),
              steps: pipeline.steps.map((s) => ({ name: s.name, uses: s.uses, argv: s.argv, verify: s.verify })),
              project: pipeline.project,
              mcp_servers: Object.keys(pipeline.mcpServers),
              components,
            };
          } catch (e) { cfgInfo = { error: (e as Error).message }; }
          return sendJson(res, 200, cfgInfo);
        }
        if (path.includes("/memory")) {
          if (req.method === "GET") return sendJson(res, 200, store.listMemory(p));
          const entryId = decodeURIComponent(projectMatch[3] ?? "");
          if (req.method === "DELETE") {
            const ok = entryId ? store.deleteMemory(entryId) : false;
            if (entryId && !ok) return sendJson(res, 404, { error: "memory entry not found" });
            if (!entryId) store.clearMemory(p);
            return sendJson(res, 200, { ok: true });
          }
        }
        return sendJson(res, 404, { error: "not found" });
      }

      const runMatch = path.match(/^\/runs\/([^/]+)(?:\/(events|diff|retry|approve|promote))?$/);
      if (runMatch) {
        const id = decodeURIComponent(runMatch[1]);
        const action = runMatch[2];
        const rec = store.getRun(id);
        if (!rec) return sendJson(res, 404, { error: "run not found" });
        if (req.method === "GET" && !action) return sendJson(res, 200, { ...summarize(rec), events: store.listEvents(id, 0, 1000).map((x) => x.event) });
        if (req.method === "DELETE" && !action) {
          if (!terminal.has(rec.status) && (executor.isActive(id) || rec.status === "queued")) {
            const ok = executor.cancel(id);
            return sendJson(res, ok ? 202 : 409, { ok, run_id: id });
          }
          return sendJson(res, 409, { error: "run is not active" });
        }
        if (req.method === "GET" && action === "events") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
          let after = 0;
          const tick = () => {
            const evs = store.listEvents(id, after, 500);
            for (const { id: eid, event } of evs) { after = eid; res.write(`data: ${JSON.stringify(event)}\n\n`); }
            const cur = store.getRun(id);
            if (cur && terminal.has(cur.status) && !executor.isActive(id)) {
              const rest = store.listEvents(id, after, 500);
              for (const { id: eid, event } of rest) res.write(`data: ${JSON.stringify(event)}\n\n`);
              res.end(); return;
            }
          };
          tick();
          const timer = setInterval(tick, 400);
          req.on("close", () => clearInterval(timer));
          return;
        }
        if (req.method === "GET" && action === "diff") {
          const ws = rec.result.workspaceDir;
          if (!git.isRepo(ws)) return sendJson(res, 409, { error: "not a git repo" });
          const branch = rec.result.integration.branch;
          const base = rec.result.integration.baseCommit || "HEAD";
          if (branch && branch !== git.currentBranch(ws) && git.branchExists(ws, branch)) {
            const d = git.branchDiff(ws, branch, base);
            return sendJson(res, 200, { stat: d.stat, patch: d.patch, truncated: d.truncated });
          }
          return sendJson(res, 200, { stat: git.diffStat(ws), patch: git.workingTreeDiff(ws, 100000), truncated: false });
        }
        if (req.method === "POST" && action === "retry") {
          const nr = executor.retry(id);
          if (!nr) return sendJson(res, 409, { error: "run cannot be retried" });
          return sendJson(res, 202, { run_id: nr.result.runId, id: nr.result.runId });
        }
        if (req.method === "POST" && action === "approve") {
          const body = await readBody(req);
          const ok = executor.approve(id, body.approved !== false);
          return sendJson(res, ok ? 200 : 409, { ok });
        }
        if (req.method === "POST" && action === "promote") {
          const ok = executor.promote(id);
          return sendJson(res, ok ? 200 : 409, { ok });
        }
        if (req.method === "PATCH" && !action) {
          const body = (await readBody(req)) as unknown as Partial<StoredRequest>;
          const updated = executor.updateQueued(id, body);
          return updated ? sendJson(res, 200, summarize(updated)) : sendJson(res, 409, { error: "run is not queued" });
        }
      }

      return sendJson(res, 404, { error: "not found" });
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: (e as Error).message });
      else res.end();
    }
  });

  await new Promise<void>((r) => server.listen(opts.port, opts.host, r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;
  return {
    executor, store, port,
    close: () => new Promise<void>((r) => { server.close(() => r()); store.close(); }),
  };
}

export { slugify, dirname as _dirname };
