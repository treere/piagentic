#!/usr/bin/env node
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  type ArgsDef,
  type CommandContext,
  defineCommand,
  renderUsage,
  runCommand,
  showUsage,
} from "citty";
import {
  CONFIG_DIR,
  CONFIG_FILE,
  defaultPipelineText,
  parsePipeline,
  resolvePipeline,
} from "./config.js";
import * as git from "./git.js";
import { DEFAULT_RUN_CONFIG, type RunConfig } from "./models.js";
import { slugify } from "./util.js";

/** Parsed-args accessors (citty passes camelCased keys, kebab aliases included). */
const strArg = (v: unknown): string => (typeof v === "string" ? v : "");
const numArg = (v: unknown, dflt: number): number =>
  parseInt(typeof v === "string" && v ? v : String(dflt), 10);
const daemonBaseOf = (a: { server?: unknown }): string =>
  strArg(a.server) || "http://127.0.0.1:8765";

function tokenHeaders(): Record<string, string> {
  const t = process.env.PIAGENTIC_TOKEN;
  return t ? { "x-piagentic-token": t } : {};
}
async function fetchJson(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...tokenHeaders(),
        ...(init?.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    throw new Error(
      `piagentic daemon not reachable at ${new URL(url).origin} — start it with: piagentic serve`,
    );
  }
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text };
  }
}

/** Daemon run payload (summarizeRun + enrichment) as the CLI consumes it. */
interface RunPayload {
  run_id: string;
  outcome?: string;
  status?: string;
  task?: string;
  workspace_dir?: string;
  iterations?: number;
  tokens_used?: number;
  started_at?: string;
  finished_at?: string;
  integration?: { branch?: string; commit?: string; prUrl?: string };
  plan?: { summary: string; steps: string[] } | null;
  test_report?: {
    passed: boolean;
    command: string;
    exitCode: number;
    outputTail: string;
  } | null;
  review?: { approved: boolean; risk: string; comments: string } | null;
  error?: string | null;
  warnings?: string[];
  events?: { ts: string; kind: string; step?: string; message?: string }[];
  awaiting_approval?: {
    step: string;
    prompt?: string | null;
    asked_at?: string;
    [k: string]: unknown;
  } | null;
}

function exportMarkdown(body: RunPayload, stepHistory: string[]): string {
  const lines = [
    `# Run ${body.run_id} — ${body.outcome}`,
    ``,
    `- Task: ${body.task}`,
    `- Workspace: ${body.workspace_dir}`,
    `- Steps: ${stepHistory.join(" → ") || "-"}`,
    `- Iterations: ${body.iterations}`,
    `- Tokens: ${body.tokens_used}`,
    `- Started: ${body.started_at}`,
    `- Finished: ${body.finished_at}`,
    `- Branch: ${body.integration?.branch}`,
    `- Commit: ${body.integration?.commit}`,
    `- PR: ${body.integration?.prUrl || "-"}`,
    ``,
    `## Plan`,
    body.plan
      ? `${body.plan.summary}\n\n${body.plan.steps.map((s) => `- ${s}`).join("\n")}`
      : "(none)",
    ``,
    `## Tests`,
    body.test_report
      ? `passed=${body.test_report.passed} command=${body.test_report.command} exit=${body.test_report.exitCode}\n\n\`\`\`\n${body.test_report.outputTail}\n\`\`\``
      : "(none)",
    ``,
    `## Review`,
    body.review
      ? `approved=${body.review.approved} risk=${body.review.risk}\n\n${body.review.comments}`
      : "(none)",
    ``,
    `## Error`,
    body.error || "(none)",
    ``,
    `## Warnings`,
    body.warnings?.length
      ? body.warnings.map((w) => `- ${w}`).join("\n")
      : "(none)",
  ];
  return lines.join("\n");
}

const MINIMAL_PIPELINE = `# piagentic pipeline (auto-discovered from .piagentic/pipeline.toml)
# Implicit agents planner/coder/reviewer are used unless overridden below.
# Declare your verification here: a command step with verify = true and your test argv.

[[steps]]
name = "plan"
uses = "agent.planner"
on_fail = "retry_step"
retry_from = "plan"

[[steps]]
name = "implement"
uses = "agent.coder"
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "test"
uses = "command"
verify = true
argv = ["npm", "test"]
# on_fail = "retry_step"
# retry_from = "implement"

[[steps]]
name = "review"
uses = "agent.reviewer"
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "integrate"
uses = "integrate"

[done_when]
plan = true
tests_passed = true
approved = true
committed = true
`;

type AskFn = (q: string) => Promise<string | null>;
type GateDecision = "approve" | "revise" | "reject";

/**
 * Line-buffered stdin ask: lines arriving before the prompt (piped input)
 * are queued, and EOF resolves null instead of hanging.
 */
function makeAsk(): { ask: AskFn; close: () => void } {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const lines: string[] = [];
  const waiters: ((v: string | null) => void)[] = [];
  let closed = false;
  rl.on("line", (line) => {
    const w = waiters.shift();
    if (w) w(line);
    else lines.push(line);
  });
  rl.on("close", () => {
    closed = true;
    while (waiters.length) waiters.shift()?.(null);
  });
  const ask: AskFn = (q) => {
    process.stderr.write(q);
    if (lines.length) return Promise.resolve(lines.shift() as string);
    if (closed) return Promise.resolve(null);
    return new Promise<string | null>((res) => waiters.push(res));
  };
  return { ask, close: () => rl.close() };
}

function normalizeDecision(raw: string): GateDecision {
  const s = raw.trim().toLowerCase();
  return s.startsWith("rev")
    ? "revise"
    : s.startsWith("rej")
      ? "reject"
      : "approve";
}

/** Prompt approve/revise/reject (+feedback) for a pending gate. EOF rejects. */
async function promptGateAnswer(
  ask: AskFn,
  gate: { step: string; prompt?: string | null },
): Promise<{ decision: GateDecision; text?: string }> {
  const head = gate.prompt
    ? `Human gate at step '${gate.step}': ${gate.prompt}\n`
    : `Approval required for step '${gate.step}'.\n`;
  const raw = await ask(`${head}Approve, revise, or reject? [approve] `);
  if (raw === null) return { decision: "reject", text: "stdin closed" };
  const decision = normalizeDecision(raw);
  let text: string | undefined;
  if (decision === "revise" || gate.prompt) {
    const fb = await ask("Feedback for the model (optional, blank to skip): ");
    text = fb?.trim() || undefined;
  }
  return { decision, text };
}

/** Stream a run's SSE events; onData receives (raw data line, parsed event). */
async function streamEvents(
  base: string,
  id: string,
  signal: AbortSignal,
  onData: (raw: string, parsed: unknown) => void,
): Promise<void> {
  const res = await fetch(`${base}/runs/${id}/events`, {
    headers: tokenHeaders(),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`watch failed: ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i = buf.indexOf("\n\n");
    while (i >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (line) {
        const raw = line.slice(5).trim();
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(raw);
        } catch {
          /* keep raw only */
        }
        onData(raw, parsed);
      }
      i = buf.indexOf("\n\n");
    }
  }
}

function baseConfig(a: Record<string, unknown>): RunConfig {
  return {
    ...DEFAULT_RUN_CONFIG,
    maxIterations: numArg(a.maxIterations, DEFAULT_RUN_CONFIG.maxIterations),
    maxTokens: numArg(a.maxTokens, 0),
    allowPush: a.push === true,
    openPr: a.openPr === true,
    worktree: a.worktree === true,
    skipApprovals: a.skipApprovals === true,
    model: strArg(a.model) || null,
    baseBranch: strArg(a.baseBranch),
    pipelineName: strArg(a.pipelineName) || strArg(a.pipeline),
    stallGateAfter: numArg(a.stallGateAfter, 0),
    commandTimeout: numArg(a.commandTimeout, DEFAULT_RUN_CONFIG.commandTimeout),
    taskKind: (strArg(a.taskKind) || "auto") as RunConfig["taskKind"],
  };
}

let exitCode = 0;

/** Wrap a verb handler: `--help` shows usage, the return value becomes the exit code. */
function verb<const T extends ArgsDef>(
  name: string,
  description: string,
  args: T,
  run: (ctx: CommandContext<T>) => Promise<number>,
) {
  return defineCommand({
    meta: { name, description },
    args,
    run: async (ctx) => {
      if (ctx.args.help) {
        await showUsage(ctx.cmd);
        return;
      }
      exitCode = await run(ctx);
    },
  });
}

const S = (description: string) => ({ type: "string", description }) as const;
const B = (description: string) => ({ type: "boolean", description }) as const;
const POS = (description: string) =>
  ({ type: "positional", description, required: false }) as const;
const serverArg = () => S("Daemon base URL (default http://127.0.0.1:8765)");
const runArgs = () => ({
  task: S("Task text"),
  taskText: POS("Task text (positional alternative to --task)"),
  dir: S("Workspace directory"),
  config: S("Explicit pipeline config path"),
  model: S("Model override (provider/id)"),
  server: serverArg(),
  baseBranch: S("Base branch"),
  pipelineName: {
    type: "string",
    description: "Named pipeline",
    alias: "pipeline",
  } as const,
  maxIterations: S("Max iterations"),
  maxTokens: S("Max tokens"),
  taskKind: S("Task kind"),
  stallGateAfter: S("Stall gate after (seconds)"),
  commandTimeout: S("Command timeout (seconds)"),
  push: B("Push on success"),
  openPr: B("Open a PR"),
  worktree: B("Run in a git worktree"),
  skipApprovals: B("Skip approvals"),
});

const runCommand_ = verb(
  "run",
  "Submit a task to the daemon and attach to its events (gates prompt on stdin)",
  runArgs(),
  async ({ args }) => {
    const task = strArg(args.task) || strArg(args.taskText);
    const dir = resolve(strArg(args.dir) || ".");
    if (!task) {
      console.error("--task is required");
      return 2;
    }
    const base = daemonBaseOf(args);
    const { status, body: resp } = await fetchJson(`${base}/runs`, {
      method: "POST",
      body: JSON.stringify({
        task,
        dir,
        config: baseConfig(args),
        config_path: strArg(args.config) || undefined,
      }),
    });
    if (status !== 202) {
      console.error(JSON.stringify(resp));
      return 1;
    }
    const runId = (resp as { run_id: string }).run_id;
    const ac = new AbortController();
    const { ask, close } = makeAsk();
    const sse = streamEvents(base, runId, ac.signal, (_raw, ev) => {
      const e = ev as { kind?: string; step?: string } | null;
      if (
        e &&
        (e.kind === "step_started" ||
          e.kind === "step_finished" ||
          e.kind === "step_failed")
      )
        console.error(`[${e.step ?? ""}] ${e.kind}`);
    }).catch(() => {});
    let promptedKey = "";
    let final: RunPayload | null = null;
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, 400));
        const { body } = await fetchJson(`${base}/runs/${runId}`);
        final = body as RunPayload;
        const gate = final.awaiting_approval;
        if (gate) {
          const key = `${gate.step}:${gate.asked_at ?? ""}`;
          if (key !== promptedKey) {
            promptedKey = key;
            const ans = await promptGateAnswer(ask, gate);
            await fetchJson(`${base}/runs/${runId}/answer`, {
              method: "POST",
              body: JSON.stringify({ decision: ans.decision, text: ans.text }),
            });
          }
        }
        if (
          final.status &&
          ["DONE", "FAILED", "CANCELLED", "INTERRUPTED"].includes(final.status)
        )
          break;
      }
    } finally {
      ac.abort();
      close();
      void sse;
    }
    const f = final as RunPayload;
    console.log(
      JSON.stringify(
        {
          run_id: f.run_id,
          outcome: f.outcome,
          branch: f.integration?.branch,
          commit: f.integration?.commit,
          pr_url: f.integration?.prUrl,
          error: f.error,
          warnings: f.warnings,
        },
        null,
        2,
      ),
    );
    return f.status === "DONE" ? 0 : 1;
  },
);

const serveCommand = verb(
  "serve",
  "Start the daemon (sole owner of store, queue, workers and gates)",
  {
    port: S("Port (default 8765)"),
    host: S("Host (default 127.0.0.1)"),
    db: S("Store path (default .piagentic.db)"),
    workers: S("Worker pool size"),
    token: S("Auth token (or PIAGENTIC_TOKEN env)"),
    config: S("Daemon-default pipeline config path"),
  },
  async ({ args, rawArgs }) => {
    const { startService } = await import("./service.js");
    const allowedRoots: string[] = [];
    for (let i = 0; i < rawArgs.length; i++)
      if (rawArgs[i] === "--allowed-root" && rawArgs[i + 1])
        allowedRoots.push(rawArgs[i + 1]);
    const host = strArg(args.host) || "127.0.0.1";
    const port = parseInt(strArg(args.port) || "8765", 10);
    const token = process.env.PIAGENTIC_TOKEN || strArg(args.token) || null;
    const svc = await startService({
      storePath: strArg(args.db) || ".piagentic.db",
      port,
      host,
      workers: parseInt(strArg(args.workers) || "4", 10),
      token,
      allowedRoots,
      configPath: strArg(args.config) || null,
    });
    console.error(
      `piagentic service on http://${host}:${svc.port}/ (db ${strArg(args.db) || ".piagentic.db"})`,
    );
    if (!allowedRoots.length && host !== "127.0.0.1")
      console.error(
        "warning: no --allowed-root set; any directory is accepted",
      );
    process.on("SIGINT", async () => {
      await svc.close();
      process.exit(0);
    });
    return await new Promise<number>(() => {
      /* runs until killed */
    });
  },
);

const submitCommand = verb(
  "submit",
  "Submit a task to the daemon and exit",
  {
    ...runArgs(),
    taskText: POS("Task text (positional alternative to --task)"),
  },
  async ({ args }) => {
    const dir = resolve(strArg(args.dir) || ".");
    const body = {
      task: strArg(args.task) || strArg(args.taskText),
      dir,
      model: strArg(args.model) || undefined,
      max_iterations: numArg(args.maxIterations, 3),
      allow_push: args.push === true,
      open_pr: args.openPr === true,
      worktree: args.worktree === true,
      base_branch: strArg(args.baseBranch) || undefined,
      pipeline_name: strArg(args.pipelineName) || undefined,
      config_path: strArg(args.config) || undefined,
    };
    const { status, body: resp } = await fetchJson(
      `${daemonBaseOf(args)}/runs`,
      { method: "POST", body: JSON.stringify(body) },
    );
    console.log(JSON.stringify(resp));
    return status === 202 ? 0 : 1;
  },
);

const watchCommand = verb(
  "watch",
  "Stream a run's events until it finishes",
  { id: POS("Run id"), server: serverArg() },
  async ({ args }) => {
    const id = strArg(args.id);
    if (!id) {
      console.error("usage: watch <run-id>");
      return 2;
    }
    await streamEvents(
      daemonBaseOf(args),
      id,
      new AbortController().signal,
      (raw) => console.log(raw),
    );
    return 0;
  },
);

const statusCommand = verb(
  "status",
  "Show a run's status/result (latest run if no id given)",
  { id: POS("Run id"), server: serverArg() },
  async ({ args }) => {
    const id = strArg(args.id);
    const base = daemonBaseOf(args);
    if (id) {
      const { status, body } = await fetchJson(`${base}/runs/${id}`);
      if (status === 404) {
        console.error("run not found");
        return 1;
      }
      console.log(JSON.stringify(body, null, 2));
      return 0;
    }
    const { body } = await fetchJson(`${base}/runs`);
    const rows = body as RunPayload[];
    if (!Array.isArray(rows) || rows.length === 0) {
      console.error("no runs");
      return 1;
    }
    console.log(JSON.stringify(rows[0], null, 2));
    return 0;
  },
);

const historyCommand = verb(
  "history",
  "List runs (or one run's timeline) from the daemon",
  {
    id: POS("Run id (omit to list)"),
    server: serverArg(),
    outcome: S("Filter by outcome"),
    workspace: S("Filter by workspace path"),
    since: S("Filter runs since (e.g. 7d, 12h)"),
  },
  async ({ args }) => {
    const base = daemonBaseOf(args);
    const id = strArg(args.id);
    if (id) {
      const { status, body } = await fetchJson(`${base}/runs/${id}`);
      if (status === 404) {
        console.error("run not found");
        return 1;
      }
      const payload = body as RunPayload;
      const { events, ...summary } = payload;
      console.log(
        JSON.stringify(
          {
            ...summary,
            branch: payload.integration?.branch,
            commit: payload.integration?.commit,
            pr_url: payload.integration?.prUrl,
          },
          null,
          2,
        ),
      );
      console.log("\n--- events ---");
      for (const ev of events ?? [])
        console.log(
          `[${ev.ts}] ${ev.kind} ${ev.step ?? ""} ${ev.message ?? ""}`,
        );
      return 0;
    }
    const outcome = strArg(args.outcome);
    const ws = strArg(args.workspace);
    const since = strArg(args.since);
    let sinceMs = 0;
    const m = since.match(/^(\d+)([dh])$/);
    if (m)
      sinceMs =
        Date.now() - parseInt(m[1], 10) * (m[2] === "d" ? 86400_000 : 3600_000);
    const qs = ws ? `?workspace=${encodeURIComponent(resolve(ws))}` : "";
    const { body } = await fetchJson(`${base}/runs${qs}`);
    const rows = (body as RunPayload[]).filter(
      (r) =>
        (!outcome || r.outcome === outcome) &&
        (!sinceMs || Date.parse(r.started_at ?? "") >= sinceMs),
    );
    for (const r of rows)
      console.log(
        `${r.run_id} ${r.outcome} ${slugify(r.task ?? "").slice(0, 40)} ${r.started_at}`,
      );
    return 0;
  },
);

const exportCommand = verb(
  "export",
  "Export a run as Markdown (default) or JSON",
  {
    id: POS("Run id"),
    server: serverArg(),
    format: S("Output format: markdown|json"),
    out: S("Write to file instead of stdout"),
  },
  async ({ args }) => {
    const id = strArg(args.id);
    if (!id) {
      console.error("usage: export <run-id>");
      return 2;
    }
    const { status, body } = await fetchJson(
      `${daemonBaseOf(args)}/runs/${id}`,
    );
    if (status === 404) {
      console.error("run not found");
      return 1;
    }
    const payload = body as RunPayload;
    const out = strArg(args.out);
    if (strArg(args.format) === "json") {
      const text = JSON.stringify(payload, null, 2);
      if (out) writeFileSync(out, text);
      else console.log(text);
      return 0;
    }
    const stepHistory = (payload.events ?? [])
      .filter((x) => x.kind === "step_started")
      .map((x) => x.step ?? "")
      .filter(Boolean);
    const md = exportMarkdown(payload, stepHistory);
    if (out) writeFileSync(out, md);
    else console.log(md);
    return 0;
  },
);

const statsCommand = verb(
  "stats",
  "Aggregate run statistics from the daemon",
  { server: serverArg(), workspace: S("Scope to a workspace path") },
  async ({ args }) => {
    const ws = strArg(args.workspace);
    const qs = ws ? `?workspace=${encodeURIComponent(resolve(ws))}` : "";
    const { status, body } = await fetchJson(
      `${daemonBaseOf(args)}/stats${qs}`,
    );
    if (status !== 200) {
      console.error(JSON.stringify(body));
      return 1;
    }
    console.log(JSON.stringify(body, null, 2));
    return 0;
  },
);

const pruneCommand = verb(
  "prune",
  "Delete terminal runs older than a cutoff (preview unless --yes)",
  {
    server: serverArg(),
    olderThan: S("Age cutoff (e.g. 90d)"),
    yes: B("Actually delete (default is a dry-run preview)"),
  },
  async ({ args }) => {
    const older = strArg(args.olderThan) || "90d";
    const m = older.match(/^(\d+)d$/);
    const days = m ? parseInt(m[1], 10) : 90;
    const { status, body } = await fetchJson(`${daemonBaseOf(args)}/prune`, {
      method: "POST",
      body: JSON.stringify({
        older_than_days: days,
        dry_run: args.yes !== true,
      }),
    });
    if (status !== 200) {
      console.error(JSON.stringify(body));
      return 1;
    }
    const { count, deleted } = body as { count: number; deleted: boolean };
    console.log(
      `${count} run(s) ${deleted ? "deleted" : "would be deleted (pass --yes)"}`,
    );
    return 0;
  },
);

const queueCommand = verb(
  "queue",
  "List the daemon queue, resume a paused workspace, or promote a run",
  {
    action: POS("Action (promote)"),
    target: POS("Run id (for promote)"),
    server: serverArg(),
    resume: B("Resume a paused workspace queue"),
    workspace: S("Workspace (for --resume)"),
  },
  async ({ args }) => {
    const base = daemonBaseOf(args);
    if (strArg(args.action) === "promote" && strArg(args.target)) {
      const { status, body } = await fetchJson(
        `${base}/runs/${strArg(args.target)}/promote`,
        { method: "POST" },
      );
      console.log(JSON.stringify(body));
      return status === 200 ? 0 : 1;
    }
    if (args.resume === true) {
      const { status } = await fetchJson(`${base}/queue/resume`, {
        method: "POST",
        body: JSON.stringify({
          workspace: resolve(strArg(args.workspace) || "."),
        }),
      });
      console.log(`resume: ${status}`);
      return status === 200 ? 0 : 1;
    }
    const { status, body } = await fetchJson(`${base}/queue`);
    if (status !== 200) {
      console.error(JSON.stringify(body));
      return 1;
    }
    console.log(JSON.stringify(body, null, 2));
    return 0;
  },
);

const cancelCommand = verb(
  "cancel",
  "Cancel an active or queued run",
  { id: POS("Run id"), server: serverArg() },
  async ({ args }) => {
    const id = strArg(args.id);
    if (!id) {
      console.error("usage: cancel <run-id>");
      return 2;
    }
    const { status, body } = await fetchJson(
      `${daemonBaseOf(args)}/runs/${id}`,
      { method: "DELETE" },
    );
    console.log(JSON.stringify(body));
    return status < 300 ? 0 : 1;
  },
);

const retryCommand = verb(
  "retry",
  "Resubmit a finished run with its stored parameters",
  { id: POS("Run id"), server: serverArg() },
  async ({ args }) => {
    const id = strArg(args.id);
    if (!id) {
      console.error("usage: retry <run-id>");
      return 2;
    }
    const { status, body } = await fetchJson(
      `${daemonBaseOf(args)}/runs/${id}/retry`,
      { method: "POST" },
    );
    console.log(JSON.stringify(body));
    return status === 202 ? 0 : 1;
  },
);

const diffCommand = verb(
  "diff",
  "Show a run's branch diff (JSON, or --patch for the raw patch)",
  {
    id: POS("Run id"),
    server: serverArg(),
    patch: B("Print only the patch text"),
  },
  async ({ args }) => {
    const id = strArg(args.id);
    if (!id) {
      console.error("usage: diff <run-id>");
      return 2;
    }
    const { status, body } = await fetchJson(
      `${daemonBaseOf(args)}/runs/${id}/diff`,
    );
    if (status === 404) {
      console.error("run not found");
      return 1;
    }
    if (status !== 200) {
      console.error(JSON.stringify(body));
      return 1;
    }
    if (args.patch === true)
      console.log((body as { diff?: string }).diff ?? "");
    else console.log(JSON.stringify(body, null, 2));
    return 0;
  },
);

const answerCommand = verb(
  "answer",
  "Answer a suspended run's gate (prompts on stdin without --decision)",
  {
    id: POS("Run id"),
    server: serverArg(),
    decision: S("approve|revise|reject"),
    answer: S("Alias for --decision"),
    feedback: S("Feedback text for the model"),
    text: S("Alias for --feedback"),
  },
  async ({ args }) => {
    const id = strArg(args.id);
    if (!id) {
      console.error(
        "usage: answer <run-id> [--decision approve|revise|reject] [--feedback text]",
      );
      return 2;
    }
    const base = daemonBaseOf(args);
    const { status, body } = await fetchJson(`${base}/runs/${id}`);
    if (status === 404) {
      console.error("run not found");
      return 1;
    }
    const gate = (body as RunPayload).awaiting_approval;
    if (!gate) {
      console.error("run is not waiting at a gate");
      return 1;
    }
    let decision = normalizeDecision(
      strArg(args.decision) || strArg(args.answer),
    );
    let feedback = strArg(args.feedback) || strArg(args.text) || undefined;
    if (!strArg(args.decision) && !strArg(args.answer)) {
      const { ask, close } = makeAsk();
      const ans = await promptGateAnswer(ask, gate);
      close();
      decision = ans.decision;
      feedback = ans.text;
    }
    const { status: aStatus, body: aBody } = await fetchJson(
      `${base}/runs/${id}/answer`,
      {
        method: "POST",
        body: JSON.stringify({ decision, text: feedback }),
      },
    );
    console.log(JSON.stringify(aBody));
    return aStatus === 200 ? 0 : 1;
  },
);

const projectsCommand = verb(
  "projects",
  "List the daemon's project registry",
  { server: serverArg() },
  async ({ args }) => {
    const { status, body } = await fetchJson(`${daemonBaseOf(args)}/projects`);
    if (status !== 200) {
      console.error(JSON.stringify(body));
      return 1;
    }
    console.log(JSON.stringify(body, null, 2));
    return 0;
  },
);

const projectCommand = verb(
  "project",
  "Register or unregister a project in the daemon registry",
  {
    action: POS("Action: add|remove"),
    target: POS("Path (add) or project id (remove)"),
    server: serverArg(),
    dir: S("Project path (add alternative)"),
  },
  async ({ args }) => {
    const base = daemonBaseOf(args);
    const action = strArg(args.action);
    if (action === "add") {
      const target = strArg(args.target) || strArg(args.dir) || ".";
      const { status, body } = await fetchJson(`${base}/projects`, {
        method: "POST",
        body: JSON.stringify({ path: resolve(target) }),
      });
      console.log(JSON.stringify(body));
      return status < 300 ? 0 : 1;
    }
    if (action === "remove") {
      const id = strArg(args.target);
      if (!id) {
        console.error("usage: project remove <project-id>");
        return 2;
      }
      const { status, body } = await fetchJson(`${base}/projects/${id}`, {
        method: "DELETE",
      });
      console.log(JSON.stringify(body));
      return status < 300 ? 0 : 1;
    }
    console.error("usage: project add <path> | project remove <project-id>");
    return 2;
  },
);

const configCommand = verb(
  "config",
  "Show the resolved pipeline config for a workspace (local files)",
  {
    dir: S("Workspace directory"),
    config: S("Explicit pipeline config path"),
    raw: B("Also list config files on disk"),
  },
  async ({ args }) => {
    const dir = resolve(strArg(args.dir) || ".");
    const pipeline = resolvePipeline(dir, strArg(args.config) || null);
    console.log(
      JSON.stringify(
        {
          source: pipeline.source,
          agents: pipeline.agents.map((a) => ({
            name: a.name,
            capture_as: a.captureAs,
            model: a.model,
            tools: a.tools,
          })),
          steps: pipeline.steps.map((s) => ({
            name: s.name,
            uses: s.uses,
            argv: s.argv,
            on_fail: s.onFail,
            retry_from: s.retryFrom,
            verify: s.verify,
            model: s.model,
          })),
          done_when: pipeline.doneWhen,
          project: pipeline.project,
          mcp_servers: pipeline.mcpServers,
          warnings: pipeline.warnings,
        },
        null,
        2,
      ),
    );
    if (args.raw === true) {
      for (const name of [CONFIG_DIR]) {
        const devDir = join(dir, name);
        if (existsSync(devDir))
          console.log(`\n${name} files:\n${walkFiles(devDir).join("\n")}`);
      }
      for (const name of [CONFIG_FILE]) {
        const flat = join(dir, name);
        if (existsSync(flat)) console.log(`\n${name}`);
      }
    }
    return 0;
  },
);

const initCommand = verb(
  "init",
  "Scaffold a minimal pipeline config in a workspace (local files)",
  {
    dir: S("Workspace directory"),
    full: B("Full scaffold with example skill"),
  },
  async ({ args }) => {
    const dir = resolve(strArg(args.dir) || ".");
    const devDir = join(dir, CONFIG_DIR);
    mkdirSync(devDir, { recursive: true });
    const pipelinePath = join(devDir, "pipeline.toml");
    if (existsSync(pipelinePath)) {
      console.log(`${pipelinePath} already exists; left untouched`);
      return 0;
    }
    writeFileSync(
      pipelinePath,
      args.full === true ? defaultPipelineText() : MINIMAL_PIPELINE,
    );
    if (args.full === true) {
      mkdirSync(join(devDir, "agents"), { recursive: true });
      mkdirSync(join(devDir, "skills", "example"), { recursive: true });
      writeFileSync(
        join(devDir, "skills", "example", "SKILL.md"),
        "# Example skill\n\nDescribe when/how an agent should use this skill.\n",
      );
    }
    console.log(
      `scaffolded ${pipelinePath}${args.full === true ? " (full: built-in pipeline copy + example skill)" : " (minimal)"}`,
    );
    return 0;
  },
);

const validateConfigCommand = verb(
  "validate-config",
  "Validate a pipeline config file or workspace directory (local files)",
  { target: POS("Config file or directory") },
  async ({ args }) => {
    const target = strArg(args.target);
    if (!target) {
      console.error("usage: validate-config <file-or-dir>");
      return 2;
    }
    const p = resolve(target);
    try {
      if (existsSync(p) && !p.endsWith(".toml")) resolvePipeline(p);
      else {
        const text = readFileSync(p, "utf8");
        parsePipeline(text, p, join(p, ".."));
      }
      console.log("valid");
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return 1;
    }
  },
);

const cleanupBranchesCommand = verb(
  "cleanup-branches",
  "List (or delete with --yes) merged agent branches in a workspace",
  { dir: S("Workspace directory"), yes: B("Delete the listed branches") },
  async ({ args }) => {
    const dir = resolve(strArg(args.dir) || ".");
    const branches = git.listAgentBranches(dir, true);
    for (const b of branches) console.log(b);
    if (args.yes === true) for (const b of branches) git.deleteBranch(dir, b);
    console.log(
      args.yes === true
        ? `deleted ${branches.length}`
        : `${branches.length} merged agent branch(es) (pass --yes to delete)`,
    );
    return 0;
  },
);

const mcpCommand = verb(
  "mcp",
  "Start the MCP control shim (stateless client of the daemon)",
  {
    server: serverArg(),
    transport: S("stdio|http"),
    host: S("HTTP transport host"),
    port: S("HTTP transport port"),
  },
  async ({ args }) => {
    const { main: mcpMain } = await import("./mcp-server.js");
    const mcpArgv: string[] = [];
    if (strArg(args.server)) mcpArgv.push("--server", strArg(args.server));
    if (strArg(args.transport))
      mcpArgv.push("--transport", strArg(args.transport));
    if (strArg(args.host)) mcpArgv.push("--host", strArg(args.host));
    if (strArg(args.port)) mcpArgv.push("--port", strArg(args.port));
    await mcpMain(mcpArgv);
    // mcpMain resolved as soon as the transport connected; park here
    // (returning would let main()'s process.exit kill the server).
    await new Promise(() => {});
    return 0;
  },
);

const rootCommand = defineCommand({
  meta: {
    name: "piagentic",
    version: "0.1.0",
    description:
      "piagentic — automatic software factory (Pi embedded). Run-related commands talk to the daemon; start it with `piagentic serve`.",
  },
  subCommands: {
    run: runCommand_,
    serve: serveCommand,
    submit: submitCommand,
    watch: watchCommand,
    status: statusCommand,
    history: historyCommand,
    export: exportCommand,
    stats: statsCommand,
    prune: pruneCommand,
    queue: queueCommand,
    cancel: cancelCommand,
    retry: retryCommand,
    diff: diffCommand,
    answer: answerCommand,
    projects: projectsCommand,
    project: projectCommand,
    config: configCommand,
    init: initCommand,
    "validate-config": validateConfigCommand,
    "cleanup-branches": cleanupBranchesCommand,
    mcp: mcpCommand,
  },
});

export async function main(
  argv: string[] = process.argv.slice(2),
): Promise<number> {
  exitCode = 0;
  const first = argv[0];
  try {
    if (!first || first === "help" || first === "--help" || first === "-h") {
      console.log(await renderUsage(rootCommand));
      return 0;
    }
    await runCommand(rootCommand, { rawArgs: argv });
    return exitCode;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "E_UNKNOWN_COMMAND" || code === "E_NO_COMMAND") {
      console.log(await renderUsage(rootCommand));
      return first && !first.startsWith("-") ? 2 : 0;
    }
    throw e;
  }
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const rec = (d: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const name of entries) {
      const p = join(d, name);
      try {
        if (statSync(p).isDirectory()) rec(p);
        else out.push(p);
      } catch {
        /* ignore */
      }
    }
  };
  rec(dir);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
