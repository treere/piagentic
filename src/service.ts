import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CONFIG_DIR,
  CONFIG_FILE,
  defaultPipelineText,
  listNamedPipelines,
  minimalPipelineText,
  parsePipeline,
  resolvePipeline,
  summarizePipeline,
} from "./config.js";
import { Executor } from "./executor.js";
import * as git from "./git.js";
import { createDaemonMcpServer } from "./mcp-server.js";
import { DEFAULT_RUN_CONFIG, type RunConfig } from "./models.js";
import {
  computeStats,
  discoverProjects,
  isProjectDir,
  projectIdForPath,
  type RunRecord,
  RunStore,
  type StoredRequest,
  summarizeRun,
} from "./store.js";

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

function projectPathForId(
  store: RunStore,
  id: string,
  allowedRoots: string[],
): string | null {
  for (const p of store.listProjectPaths())
    if (projectIdForPath(p) === id) return p;
  for (const r of store.listRuns(undefined, 10000)) {
    if (projectIdForPath(r.result.workspaceDir) === id)
      return r.result.workspaceDir;
  }
  for (const root of allowedRoots) {
    for (const p of discoverProjects(root, 2))
      if (projectIdForPath(p) === id) return p;
  }
  return null;
}
interface SubmitBody {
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

function toRunConfig(body: SubmitBody): RunConfig {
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

export async function startService(opts: ServiceOptions): Promise<{
  close(): Promise<void>;
  executor: Executor;
  store: RunStore;
  port: number;
}> {
  if (
    opts.host !== "127.0.0.1" &&
    opts.host !== "localhost" &&
    opts.host !== "::1" &&
    !opts.token
  ) {
    throw new Error(
      "binding beyond loopback requires a token (set PIAGENTIC_TOKEN or pass --token)",
    );
  }
  const store = new RunStore(opts.storePath);
  store.markInterruptedRunning();
  const factory =
    opts.sessionFactory ??
    (await import("./agent-session.js")).piSessionFactory;
  const executor = new Executor(store, factory, opts.workers, opts.configPath);
  executor.restoreQueue();
  // Seed the project registry once at startup: allowed-root scan plus
  // every workspace already present in run history.
  for (const root of opts.allowedRoots)
    for (const p of discoverProjects(root)) store.registerProject(p);
  for (const r of store.listRuns(undefined, 10000))
    store.registerProject(r.result.workspaceDir);

  const uiDir = join(dirname(fileURLToPath(import.meta.url)), "ui");
  const terminal = new Set(["DONE", "FAILED", "CANCELLED", "INTERRUPTED"]);

  const authorized = (req: IncomingMessage, url: URL): boolean => {
    if (!opts.token) return true;
    const header = req.headers["x-piagentic-token"];
    return (
      header === opts.token || url.searchParams.get("token") === opts.token
    );
  };

  const currentStepFor = (id: string): string | null => {
    // Only step lifecycle events matter here: agent_event/progress rows vastly
    // outnumber them, so scanning the first 1000 events lost the marker.
    const last = store.lastStepEvent(id);
    if (last?.kind !== "step_started") return null;
    if (typeof last.step === "string" && last.step) return last.step;
    const ds = last.data?.step;
    return typeof ds === "string" ? ds : null;
  };
  const queuePositions = (): Map<string, number> => {
    const out = new Map<string, number>();
    const counters = new Map<string, number>();
    for (const rec of executor.queueSnapshot()) {
      const ws = rec.result.workspaceDir;
      const n = (counters.get(ws) ?? 0) + 1;
      counters.set(ws, n);
      out.set(rec.result.runId, n);
    }
    return out;
  };
  const enrich = (rec: RunRecord, qpos?: Map<string, number>) => ({
    ...summarizeRun(rec),
    project_id: projectIdForPath(rec.result.workspaceDir),
    current_step:
      rec.status === "running" ? currentStepFor(rec.result.runId) : null,
    awaiting_approval: (() => {
      const g = executor.pendingApproval(rec.result.runId);
      if (!g) return null;
      return {
        step: g.step,
        kind: g.kind,
        prompt: g.prompt,
        asked_at: g.askedAt,
        deadline_at: g.deadlineAt,
        overdue: !!g.deadlineAt && Date.now() > Date.parse(g.deadlineAt),
        revise_from: g.reviseFrom,
      };
    })(),
    queue_position: qpos?.get(rec.result.runId) ?? null,
  });

  const sendJson = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolveBody, reject) => {
      let data = "";
      req.on("data", (d) => {
        data += String(d);
        if (data.length > 1024 * 1024) req.destroy();
      });
      req.on("end", () => {
        try {
          resolveBody(data ? JSON.parse(data) : {});
        } catch (e) {
          reject(e);
        }
      });
      req.on("error", reject);
    });

  const checkAllowed = (ws: string): boolean => {
    if (!opts.allowedRoots.length) return true;
    const abs = resolve(ws);
    return opts.allowedRoots.some(
      (r) => abs === resolve(r) || abs.startsWith(`${resolve(r)}/`),
    );
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      // static UI
      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(readFileSync(join(uiDir, "index.html"), "utf8"));
      }
      if (req.method === "GET" && path === "/app.js") {
        res.writeHead(200, { "content-type": "text/javascript" });
        return res.end(readFileSync(join(uiDir, "app.js"), "utf8"));
      }
      if (req.method === "GET" && path === "/styles.css") {
        res.writeHead(200, { "content-type": "text/css" });
        return res.end(readFileSync(join(uiDir, "styles.css"), "utf8"));
      }
      if (!authorized(req, url))
        return sendJson(res, 401, { error: "unauthorized" });

      if (req.method === "GET" && path === "/health") {
        return sendJson(res, 200, {
          ok: true,
          active: executor.activeCount(),
          queued: executor.queuedCount(),
          workers: opts.workers,
        });
      }

      if (req.method === "GET" && path === "/stats") {
        const ws = url.searchParams.get("workspace") ?? undefined;
        return sendJson(
          res,
          200,
          computeStats(store, ws ? resolve(ws) : undefined),
        );
      }

      if (req.method === "POST" && path === "/prune") {
        const body = await readBody(req).catch(
          () => ({}) as Record<string, unknown>,
        );
        const days =
          typeof body.older_than_days === "number" && body.older_than_days >= 0
            ? body.older_than_days
            : 90;
        const dryRun = body.dry_run !== false;
        if (dryRun) {
          const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
          const count = store
            .listRuns(undefined, 100000)
            .filter(
              (r) =>
                r.result.startedAt < cutoff &&
                !["queued", "running"].includes(r.status),
            ).length;
          return sendJson(res, 200, { count, deleted: false });
        }
        const count = store.prune(days);
        return sendJson(res, 200, { count, deleted: true });
      }

      if (path === "/mcp") {
        const mcpServer = createDaemonMcpServer({
          store,
          executor,
          allowedRoots: opts.allowedRoots,
        });
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        await mcpServer.server.connect(transport);
        await transport.handleRequest(req, res);
        return;
      }

      if (req.method === "POST" && path === "/validate-config") {
        const body = await readBody(req).catch(
          () => ({}) as Record<string, unknown>,
        );
        const rawPath = String(body.path ?? "");
        if (!rawPath) return sendJson(res, 422, { error: "path is required" });
        const p = resolve(rawPath);
        if (!existsSync(p))
          return sendJson(res, 422, {
            error: `config path not found: ${p}`,
          });
        try {
          let source: string;
          if (!p.endsWith(".toml")) {
            source = resolvePipeline(p, opts.configPath).source;
          } else {
            parsePipeline(readFileSync(p, "utf8"), p, dirname(p));
            source = p;
          }
          return sendJson(res, 200, { valid: true, source });
        } catch (e) {
          return sendJson(res, 422, { error: (e as Error).message });
        }
      }

      if (req.method === "POST" && path === "/init") {
        const body = await readBody(req).catch(
          () => ({}) as Record<string, unknown>,
        );
        const dir = resolve(String(body.dir ?? ""));
        if (!dir) return sendJson(res, 422, { error: "dir is required" });
        if (!checkAllowed(dir))
          return sendJson(res, 422, {
            error: `workspace outside allowed roots: ${dir}`,
          });
        const full = body.full === true;
        const devDir = join(dir, CONFIG_DIR);
        mkdirSync(devDir, { recursive: true });
        const pipelinePath = join(devDir, "pipeline.toml");
        if (existsSync(pipelinePath))
          return sendJson(res, 200, {
            created: false,
            path: pipelinePath,
            message: `${pipelinePath} already exists; left untouched`,
          });
        writeFileSync(
          pipelinePath,
          full ? defaultPipelineText() : minimalPipelineText(),
        );
        if (full) {
          mkdirSync(join(devDir, "agents"), { recursive: true });
          mkdirSync(join(devDir, "skills", "example"), { recursive: true });
          writeFileSync(
            join(devDir, "skills", "example", "SKILL.md"),
            "# Example skill\n\nDescribe when/how an agent should use this skill.\n",
          );
        }
        return sendJson(res, 200, {
          created: true,
          path: pipelinePath,
          message: `scaffolded ${pipelinePath}${full ? " (full: built-in pipeline copy + example skill)" : " (minimal)"}`,
        });
      }

      if (req.method === "POST" && path === "/cleanup-branches") {
        const body = await readBody(req).catch(
          () => ({}) as Record<string, unknown>,
        );
        const dir = resolve(String(body.dir ?? ""));
        if (!dir || !existsSync(dir))
          return sendJson(res, 422, {
            error: `workspace not found: ${dir}`,
          });
        if (!checkAllowed(dir))
          return sendJson(res, 422, {
            error: `workspace outside allowed roots: ${dir}`,
          });
        if (!git.isRepo(dir))
          return sendJson(res, 422, { error: "not a git repo" });
        const branches = git.listAgentBranches(dir, true);
        const dry = body.dry_run !== false;
        if (!dry) for (const b of branches) git.deleteBranch(dir, b);
        return sendJson(res, 200, {
          branches,
          deleted: dry ? 0 : branches.length,
          dry_run: dry,
        });
      }

      if (req.method === "POST" && path === "/runs") {
        const body = (await readBody(req)) as SubmitBody;
        const ws = body.dir ?? body.workspace ?? body.workspace_dir;
        if (!body.task || !ws)
          return sendJson(res, 422, {
            error: "task and dir/workspace are required",
          });
        const absWs = resolve(ws);
        if (!existsSync(absWs))
          return sendJson(res, 422, { error: `workspace not found: ${absWs}` });
        if (!checkAllowed(absWs))
          return sendJson(res, 422, {
            error: `workspace outside allowed roots: ${absWs}`,
          });
        // busy check: any queued/running run for this workspace that is active (worktree mode may parallelize -> only reject in-place)
        const cfg = toRunConfig(body);
        const configPath = body.config_path
          ? resolve(body.config_path)
          : opts.configPath;
        let pipeline: ReturnType<typeof resolvePipeline>;
        try {
          pipeline = resolvePipeline(absWs, configPath, cfg.pipelineName);
        } catch (e) {
          return sendJson(res, 422, { error: (e as Error).message });
        }
        if (pipeline.project.worktreeSupported === false && cfg.worktree) {
          return sendJson(res, 422, {
            error: "worktree not supported for this project",
          });
        }
        const stored: StoredRequest = {
          task: body.task,
          workspaceDir: absWs,
          config: cfg,
          configPath,
        };
        const rec = executor.submit(stored);
        store.registerProject(absWs);
        return sendJson(res, 202, {
          run_id: rec.result.runId,
          id: rec.result.runId,
          queue_position: queuePositions().get(rec.result.runId) ?? null,
        });
      }

      if (req.method === "GET" && path === "/runs") {
        const wsFilter = url.searchParams.get("workspace") ?? undefined;
        const qpos = queuePositions();
        return sendJson(
          res,
          200,
          store.listRuns(wsFilter).map((r) => enrich(r, qpos)),
        );
      }

      if (req.method === "GET" && path === "/runs/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const wsFilter = url.searchParams.get("workspace") ?? undefined;
        let version = 0;
        let lastJson = "";
        const send = (force = false) => {
          const qpos = queuePositions();
          const runs = store.listRuns(wsFilter).map((r) => enrich(r, qpos));
          const key = JSON.stringify(runs);
          if (!force && key === lastJson) return;
          lastJson = key;
          res.write(`data: ${JSON.stringify({ version, runs })}\n\n`);
          version++;
        };
        send(true);
        const timer = setInterval(() => send(), 1000);
        req.on("close", () => clearInterval(timer));
        return;
      }

      if (req.method === "GET" && path === "/queue") {
        const counters = new Map<string, number>();
        const queue = executor.queueSnapshot().map((rec) => {
          const ws = rec.result.workspaceDir;
          const pos = (counters.get(ws) ?? 0) + 1;
          counters.set(ws, pos);
          return {
            run_id: rec.result.runId,
            task: rec.result.task,
            workspace: ws,
            position_in_workspace: pos,
            enqueued_at: rec.result.startedAt,
            paused: store.isQueuePaused(ws),
          };
        });
        const pausedWorkspaces = [
          ...new Set(
            executor
              .queueSnapshot()
              .filter((r) => store.isQueuePaused(r.result.workspaceDir))
              .map((r) => r.result.workspaceDir),
          ),
        ];
        return sendJson(res, 200, {
          queue,
          paused_workspaces: pausedWorkspaces,
        });
      }
      if (req.method === "POST" && path === "/queue/resume") {
        const body = await readBody(req).catch(
          () => ({}) as Record<string, unknown>,
        );
        const ws = String(body.workspace ?? body.dir ?? "");
        if (ws) {
          executor.resumeQueue(resolve(ws));
          return sendJson(res, 200, { ok: true, resumed: 1 });
        }
        const paused = [
          ...new Set(
            executor
              .queueSnapshot()
              .filter((r) => store.isQueuePaused(r.result.workspaceDir))
              .map((r) => r.result.workspaceDir),
          ),
        ];
        for (const w of paused) executor.resumeQueue(w);
        return sendJson(res, 200, { ok: true, resumed: paused.length });
      }

      if (req.method === "GET" && path === "/projects") {
        const projects = store.listProjectPaths().map((p) => {
          const id = projectIdForPath(p);
          const recs = store.listRuns(p, 10000);
          const last = recs[0]?.result;
          let cfgInfo: {
            has_config: boolean;
            config_source: string;
            worktree_supported: boolean;
            worktree_default: boolean;
            base_branch: string;
            pipelines: string[];
          } = {
            has_config: false,
            config_source: "default",
            worktree_supported: true,
            worktree_default: false,
            base_branch: "",
            pipelines: [],
          };
          try {
            const pipeline = resolvePipeline(p, opts.configPath);
            cfgInfo = {
              has_config: pipeline.source !== "default",
              config_source: pipeline.source,
              worktree_supported: pipeline.project.worktreeSupported,
              worktree_default: pipeline.project.worktreeDefault,
              base_branch: pipeline.project.baseBranch,
              pipelines: listNamedPipelines(p),
            };
          } catch {
            /* keep defaults */
          }
          return {
            id,
            path: p,
            name: p.split("/").pop(),
            active: recs.some(
              (r) => r.status === "running" || r.status === "queued",
            ),
            last_outcome: last
              ? recs[0].status === "queued"
                ? "QUEUED"
                : recs[0].status === "running"
                  ? "RUNNING"
                  : last.outcome
              : null,
            missing: !existsSync(p),
            runs: recs.length,
            run_count: recs.length,
            tokens: store
              .stepTokenTotals(p)
              .reduce((a, r) => a + r.input + r.output, 0),
            last_at: last?.startedAt ?? null,
            last_activity: last?.startedAt ?? null,
            ...cfgInfo,
          };
        });
        projects.sort((a, b) =>
          String(b.last_at ?? "").localeCompare(String(a.last_at ?? "")),
        );
        return sendJson(res, 200, projects);
      }

      if (req.method === "POST" && path === "/projects") {
        const body = await readBody(req).catch(
          () => ({}) as Record<string, unknown>,
        );
        const raw = String(body.path ?? body.dir ?? body.workspace ?? "");
        if (!raw) return sendJson(res, 422, { error: "path is required" });
        const p = resolve(raw);
        if (!existsSync(p))
          return sendJson(res, 422, { error: `project path not found: ${p}` });
        if (!checkAllowed(p))
          return sendJson(res, 422, {
            error: `workspace outside allowed roots: ${p}`,
          });
        if (!isProjectDir(p))
          return sendJson(res, 422, {
            error: `not a git repo and no .piagentic config: ${p}`,
          });
        store.registerProject(p);
        return sendJson(res, 200, {
          ok: true,
          id: projectIdForPath(p),
          path: p,
          name: p.split("/").pop(),
        });
      }

      const projectMatch = path.match(/^\/projects\/([^/]+)(?:\/(config))?$/);
      if (projectMatch && path.startsWith("/projects/")) {
        const pid = decodeURIComponent(projectMatch[1]);
        const p =
          projectPathForId(store, pid, opts.allowedRoots) ??
          (existsSync(pid) ? pid : null);
        if (!p) return sendJson(res, 404, { error: "project not found" });
        if (req.method === "DELETE" && !projectMatch[2]) {
          if (!store.unregisterProject(p))
            return sendJson(res, 404, { error: "project not found" });
          return sendJson(res, 200, { ok: true, id: pid, path: p });
        }
        if (path.endsWith("/config")) {
          let cfgInfo: unknown = null;
          try {
            const pipelineName =
              url.searchParams.get("pipeline_name") || undefined;
            const pipeline = resolvePipeline(
              p,
              url.searchParams.get("config_path") || opts.configPath,
              pipelineName || undefined,
            );
            const files: { path: string; content: string }[] = [];
            const addFile = (fp: string) => {
              try {
                files.push({
                  path: fp.slice(p.length + 1),
                  content: readFileSync(fp, "utf8").slice(0, 8000),
                });
              } catch {
                /* ignore */
              }
            };
            let foundDir = false;
            for (const name of [CONFIG_DIR]) {
              const devDir = join(p, name);
              if (!existsSync(devDir)) continue;
              foundDir = true;
              const walk = (d: string) => {
                for (const e of readdirSync(d)) {
                  const fp = join(d, e);
                  if (statSync(fp).isDirectory()) walk(fp);
                  else addFile(fp);
                }
              };
              walk(devDir);
            }
            if (!foundDir) {
              for (const name of [CONFIG_FILE]) {
                if (existsSync(join(p, name))) {
                  addFile(join(p, name));
                  break;
                }
              }
            }
            cfgInfo = {
              source: pipeline.source,
              warnings: pipeline.warnings,
              config: summarizePipeline(pipeline),
              files,
              components: files.map((f) => f.path),
            };
          } catch (e) {
            cfgInfo = {
              error: (e as Error).message,
              config: {},
              files: [],
              warnings: [],
            };
          }
          return sendJson(res, 200, cfgInfo);
        }
        return sendJson(res, 404, { error: "not found" });
      }

      const runMatch = path.match(
        /^\/runs\/([^/]+)(?:\/(events|diff|retry|answer|promote))?$/,
      );
      if (runMatch) {
        const id = decodeURIComponent(runMatch[1]);
        const action = runMatch[2];
        const rec = store.getRun(id);
        if (!rec) return sendJson(res, 404, { error: "run not found" });
        if (req.method === "GET" && !action)
          return sendJson(res, 200, {
            ...enrich(rec, queuePositions()),
            events: store.listEvents(id, 0, 1000).map((x) => x.event),
          });
        if (req.method === "DELETE" && !action) {
          if (
            !terminal.has(rec.status) &&
            (executor.isActive(id) ||
              rec.status === "queued" ||
              rec.status === "AWAITING_HUMAN")
          ) {
            const ok = executor.cancel(id);
            return sendJson(res, ok ? 202 : 409, { ok, run_id: id });
          }
          return sendJson(res, 409, { error: "run is not active" });
        }
        if (req.method === "GET" && action === "events") {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          let after = 0;
          const tick = () => {
            const evs = store.listEvents(id, after, 500);
            for (const { id: eid, event } of evs) {
              after = eid;
              res.write(`id: ${eid}\ndata: ${JSON.stringify(event)}\n\n`);
            }
            const cur = store.getRun(id);
            if (cur && terminal.has(cur.status) && !executor.isActive(id)) {
              const rest = store.listEvents(id, after, 500);
              for (const { id: eid, event } of rest)
                res.write(`id: ${eid}\ndata: ${JSON.stringify(event)}\n\n`);
              res.end();
              return;
            }
          };
          tick();
          const timer = setInterval(tick, 400);
          req.on("close", () => clearInterval(timer));
          return;
        }
        if (req.method === "GET" && action === "diff") {
          const ws = rec.result.workspaceDir;
          if (!git.isRepo(ws))
            return sendJson(res, 409, { error: "not a git repo" });
          return sendJson(
            res,
            200,
            git.runDiff(
              ws,
              rec.result.integration.branch,
              rec.result.integration.baseCommit,
            ),
          );
        }
        if (req.method === "POST" && action === "retry") {
          const nr = executor.retry(id);
          if (!nr)
            return sendJson(res, 409, { error: "run cannot be retried" });
          return sendJson(res, 202, {
            run_id: nr.result.runId,
            id: nr.result.runId,
          });
        }
        if (req.method === "POST" && action === "answer") {
          const body = await readBody(req);
          const rawDecision =
            body.decision === "reject"
              ? "reject"
              : body.decision === "revise"
                ? "revise"
                : "approve";
          const text =
            typeof body.text === "string" && body.text ? body.text : undefined;
          const res2 = executor.answer(id, {
            decision: rawDecision as "approve" | "revise" | "reject",
            text,
          });
          return sendJson(
            res,
            res2.ok ? 200 : 409,
            res2.ok
              ? { ok: true, applied: res2.applied }
              : { error: "run is not waiting at a gate" },
          );
        }
        if (req.method === "POST" && action === "promote") {
          const ok = executor.promote(id);
          return sendJson(res, ok ? 200 : 409, { ok });
        }
        if (req.method === "PATCH" && !action) {
          const body = (await readBody(req)) as unknown as Record<
            string,
            unknown
          >;
          const cfg = (body.config ?? {}) as Record<string, unknown>;
          const patch: { task?: string; config?: Partial<RunConfig> } = {
            ...(typeof body.task === "string" ? { task: body.task } : {}),
            config: {
              ...(cfg as Partial<RunConfig>),
              ...(body.max_iterations !== undefined
                ? { maxIterations: body.max_iterations as number }
                : {}),
              ...(body.task_kind !== undefined
                ? { taskKind: body.task_kind as RunConfig["taskKind"] }
                : {}),
              ...(body.model !== undefined
                ? { model: body.model as string | null }
                : {}),
              ...(body.skip_approvals !== undefined
                ? { skipApprovals: body.skip_approvals as boolean }
                : {}),
              ...(body.allow_push !== undefined
                ? { allowPush: body.allow_push as boolean }
                : {}),
              ...(body.open_pr !== undefined
                ? { openPr: body.open_pr as boolean }
                : {}),
              ...(body.worktree !== undefined
                ? { worktree: body.worktree as boolean }
                : {}),
              ...(body.pipeline_name !== undefined
                ? { pipelineName: body.pipeline_name as string }
                : {}),
              ...(body.base_branch !== undefined
                ? { baseBranch: body.base_branch as string }
                : {}),
            } as Partial<RunConfig>,
          };
          const updated = executor.updateQueued(id, patch);
          return updated
            ? sendJson(res, 200, enrich(updated, queuePositions()))
            : sendJson(res, 409, { error: "run is not queued" });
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
    executor,
    store,
    port,
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r());
        store.close();
      }),
  };
}
