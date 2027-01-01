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
  CONFIG_DIR,
  CONFIG_FILE,
  defaultPipelineText,
  parsePipeline,
  resolvePipeline,
} from "./config.js";
import * as git from "./git.js";
import { DEFAULT_RUN_CONFIG, type RunConfig } from "./models.js";

import { slugify } from "./util.js";

interface Args {
  _: string[];
  opt: Map<string, string | boolean>;
}
function parseArgs(argv: string[]): Args {
  const skip = new Set([
    "--push",
    "--open-pr",
    "--worktree",
    "--skip-approvals",
    "--yes",
    "--raw",
    "--full",
    "--server",
    "--db",
  ]);
  void skip;
  const opt = new Map<string, string | boolean>();
  const positional: string[] = [];
  const isFlag = (k: string) =>
    [
      "push",
      "open-pr",
      "worktree",
      "skip-approvals",
      "yes",
      "raw",
      "full",
      "patch",
    ].includes(k);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (isFlag(key)) opt.set(key, true);
      else opt.set(key, argv[++i] ?? "");
    } else positional.push(a);
  }
  return { _: positional, opt };
}
const get = (a: Args, k: string, d = "") => {
  const v = a.opt.get(k);
  return typeof v === "string" ? v : d;
};
const has = (a: Args, k: string) => a.opt.get(k) === true;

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

function baseConfig(args: Args): RunConfig {
  return {
    ...DEFAULT_RUN_CONFIG,
    maxIterations: parseInt(
      get(args, "max-iterations", String(DEFAULT_RUN_CONFIG.maxIterations)),
      10,
    ),
    maxTokens: parseInt(get(args, "max-tokens", "0"), 10),
    allowPush: has(args, "push"),
    openPr: has(args, "open-pr"),
    worktree: has(args, "worktree"),
    skipApprovals: has(args, "skip-approvals"),
    model: get(args, "model") || null,
    baseBranch: get(args, "base-branch"),
    pipelineName: get(args, "pipeline-name"),
    stallGateAfter: parseInt(get(args, "stall-gate-after", "0"), 10),
    commandTimeout: parseInt(
      get(args, "command-timeout", String(DEFAULT_RUN_CONFIG.commandTimeout)),
      10,
    ),
    taskKind: (get(args, "task-kind") as RunConfig["taskKind"]) || "auto",
  };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv);
  const cmd = args._[0] ?? "help";
  const dbPath = get(args, "db", ".piagentic.db");
  const server = get(args, "server");
  const daemonBase = () => server || "http://127.0.0.1:8765";

  switch (cmd) {
    case "run": {
      const task = get(args, "task", args._[1] ?? "");
      const dir = resolve(get(args, "dir", "."));
      if (!task) {
        console.error("--task is required");
        return 2;
      }
      const base = daemonBase();
      const { status, body: resp } = await fetchJson(`${base}/runs`, {
        method: "POST",
        body: JSON.stringify({
          task,
          dir,
          config: baseConfig(args),
          config_path: get(args, "config") || undefined,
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
                body: JSON.stringify({
                  decision: ans.decision,
                  text: ans.text,
                }),
              });
            }
          }
          if (
            final.status &&
            ["DONE", "FAILED", "CANCELLED", "INTERRUPTED"].includes(
              final.status,
            )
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
    }
    case "serve": {
      const { startService } = await import("./service.js");
      const allowedRoots: string[] = [];
      for (let i = 0; i < argv.length; i++)
        if (argv[i] === "--allowed-root") allowedRoots.push(argv[i + 1]);
      const host = get(args, "host", "127.0.0.1");
      const port = parseInt(get(args, "port", "8765"), 10);
      const token = process.env.PIAGENTIC_TOKEN || get(args, "token") || null;
      const svc = await startService({
        storePath: dbPath,
        port,
        host,
        workers: parseInt(get(args, "workers", "4"), 10),
        token,
        allowedRoots,
        configPath: get(args, "config") || null,
      });
      console.error(
        `piagentic service on http://${host}:${svc.port}/ (db ${dbPath})`,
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
    }
    case "submit": {
      const dir = resolve(get(args, "dir", "."));
      const body = {
        task: get(args, "task"),
        dir,
        model: get(args, "model") || undefined,
        max_iterations: parseInt(get(args, "max-iterations", "3"), 10),
        allow_push: has(args, "push"),
        open_pr: has(args, "open-pr"),
        worktree: has(args, "worktree"),
        base_branch: get(args, "base-branch") || undefined,
        config_path: get(args, "config") || undefined,
      };
      const { status, body: resp } = await fetchJson(`${daemonBase()}/runs`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      console.log(JSON.stringify(resp));
      return status === 202 ? 0 : 1;
    }
    case "watch": {
      const id = args._[1];
      await streamEvents(
        daemonBase(),
        id,
        new AbortController().signal,
        (raw) => console.log(raw),
      );
      return 0;
    }
    case "status": {
      const id = args._[1];
      if (id) {
        const { status, body } = await fetchJson(`${daemonBase()}/runs/${id}`);
        if (status === 404) {
          console.error("run not found");
          return 1;
        }
        console.log(JSON.stringify(body, null, 2));
        return 0;
      }
      const { body } = await fetchJson(`${daemonBase()}/runs`);
      const rows = body as RunPayload[];
      if (!Array.isArray(rows) || rows.length === 0) {
        console.error("no runs");
        return 1;
      }
      console.log(JSON.stringify(rows[0], null, 2));
      return 0;
    }
    case "history": {
      const id = args._[1];
      if (id) {
        const { status, body } = await fetchJson(`${daemonBase()}/runs/${id}`);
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
      const outcome = get(args, "outcome");
      const ws = get(args, "workspace");
      const since = get(args, "since");
      let sinceMs = 0;
      const m = since.match(/^(\d+)([dh])$/);
      if (m)
        sinceMs =
          Date.now() -
          parseInt(m[1], 10) * (m[2] === "d" ? 86400_000 : 3600_000);
      const qs = ws ? `?workspace=${encodeURIComponent(resolve(ws))}` : "";
      const { body } = await fetchJson(`${daemonBase()}/runs${qs}`);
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
    }
    case "export": {
      const id = args._[1];
      const { status, body } = await fetchJson(`${daemonBase()}/runs/${id}`);
      if (status === 404) {
        console.error("run not found");
        return 1;
      }
      const payload = body as RunPayload;
      const out = get(args, "out");
      if (get(args, "format") === "json") {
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
    }
    case "stats": {
      const ws = get(args, "workspace");
      const qs = ws ? `?workspace=${encodeURIComponent(resolve(ws))}` : "";
      const { status, body } = await fetchJson(`${daemonBase()}/stats${qs}`);
      if (status !== 200) {
        console.error(JSON.stringify(body));
        return 1;
      }
      console.log(JSON.stringify(body, null, 2));
      return 0;
    }
    case "prune": {
      const older = get(args, "older-than", "90d");
      const m = older.match(/^(\d+)d$/);
      const days = m ? parseInt(m[1], 10) : 90;
      const { status, body } = await fetchJson(`${daemonBase()}/prune`, {
        method: "POST",
        body: JSON.stringify({
          older_than_days: days,
          dry_run: !has(args, "yes"),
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
    }
    case "queue": {
      if (args._[1] === "promote" && args._[2]) {
        const { status, body } = await fetchJson(
          `${daemonBase()}/runs/${args._[2]}/promote`,
          { method: "POST" },
        );
        console.log(JSON.stringify(body));
        return status === 200 ? 0 : 1;
      }
      if (has(args, "resume")) {
        const { status } = await fetchJson(`${daemonBase()}/queue/resume`, {
          method: "POST",
          body: JSON.stringify({
            workspace: resolve(get(args, "workspace", ".")),
          }),
        });
        console.log(`resume: ${status}`);
        return status === 200 ? 0 : 1;
      }
      const { status, body } = await fetchJson(`${daemonBase()}/queue`);
      if (status !== 200) {
        console.error(JSON.stringify(body));
        return 1;
      }
      console.log(JSON.stringify(body, null, 2));
      return 0;
    }
    case "cancel": {
      const id = args._[1];
      if (!id) {
        console.error("usage: cancel <run-id>");
        return 2;
      }
      const { status, body } = await fetchJson(`${daemonBase()}/runs/${id}`, {
        method: "DELETE",
      });
      console.log(JSON.stringify(body));
      return status < 300 ? 0 : 1;
    }
    case "retry": {
      const id = args._[1];
      if (!id) {
        console.error("usage: retry <run-id>");
        return 2;
      }
      const { status, body } = await fetchJson(
        `${daemonBase()}/runs/${id}/retry`,
        { method: "POST" },
      );
      console.log(JSON.stringify(body));
      return status === 202 ? 0 : 1;
    }
    case "diff": {
      const id = args._[1];
      if (!id) {
        console.error("usage: diff <run-id>");
        return 2;
      }
      const { status, body } = await fetchJson(
        `${daemonBase()}/runs/${id}/diff`,
      );
      if (status === 404) {
        console.error("run not found");
        return 1;
      }
      if (status !== 200) {
        console.error(JSON.stringify(body));
        return 1;
      }
      if (has(args, "patch"))
        console.log((body as { diff?: string }).diff ?? "");
      else console.log(JSON.stringify(body, null, 2));
      return 0;
    }
    case "answer": {
      const id = args._[1];
      if (!id) {
        console.error(
          "usage: answer <run-id> [--decision approve|revise|reject] [--feedback text]",
        );
        return 2;
      }
      const { status, body } = await fetchJson(`${daemonBase()}/runs/${id}`);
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
        get(args, "decision") || get(args, "answer"),
      );
      let feedback = get(args, "feedback") || get(args, "text") || undefined;
      if (!get(args, "decision") && !get(args, "answer")) {
        const { ask, close } = makeAsk();
        const ans = await promptGateAnswer(ask, gate);
        close();
        decision = ans.decision;
        feedback = ans.text;
      }
      const { status: aStatus, body: aBody } = await fetchJson(
        `${daemonBase()}/runs/${id}/answer`,
        {
          method: "POST",
          body: JSON.stringify({ decision, text: feedback }),
        },
      );
      console.log(JSON.stringify(aBody));
      return aStatus === 200 ? 0 : 1;
    }
    case "projects": {
      const { status, body } = await fetchJson(`${daemonBase()}/projects`);
      if (status !== 200) {
        console.error(JSON.stringify(body));
        return 1;
      }
      console.log(JSON.stringify(body, null, 2));
      return 0;
    }
    case "project": {
      const sub = args._[1];
      if (sub === "add") {
        const target = args._[2] || get(args, "dir", ".");
        const { status, body } = await fetchJson(`${daemonBase()}/projects`, {
          method: "POST",
          body: JSON.stringify({ path: resolve(target) }),
        });
        console.log(JSON.stringify(body));
        return status < 300 ? 0 : 1;
      }
      if (sub === "remove") {
        const id = args._[2];
        if (!id) {
          console.error("usage: project remove <project-id>");
          return 2;
        }
        const { status, body } = await fetchJson(
          `${daemonBase()}/projects/${id}`,
          { method: "DELETE" },
        );
        console.log(JSON.stringify(body));
        return status < 300 ? 0 : 1;
      }
      console.error("usage: project add <path> | project remove <project-id>");
      return 2;
    }
    case "config": {
      const dir = resolve(get(args, "dir", "."));
      const pipeline = resolvePipeline(dir, get(args, "config") || null);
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
      if (has(args, "raw")) {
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
    }
    case "init": {
      const dir = resolve(get(args, "dir", "."));
      const devDir = join(dir, CONFIG_DIR);
      mkdirSync(devDir, { recursive: true });
      const pipelinePath = join(devDir, "pipeline.toml");
      if (existsSync(pipelinePath)) {
        console.log(`${pipelinePath} already exists; left untouched`);
        return 0;
      }
      writeFileSync(
        pipelinePath,
        has(args, "full") ? defaultPipelineText() : MINIMAL_PIPELINE,
      );
      if (has(args, "full")) {
        mkdirSync(join(devDir, "agents"), { recursive: true });
        mkdirSync(join(devDir, "skills", "example"), { recursive: true });
        writeFileSync(
          join(devDir, "skills", "example", "SKILL.md"),
          "# Example skill\n\nDescribe when/how an agent should use this skill.\n",
        );
      }
      console.log(
        `scaffolded ${pipelinePath}${has(args, "full") ? " (full: built-in pipeline copy + example skill)" : " (minimal)"}`,
      );
      return 0;
    }
    case "validate-config": {
      const target = args._[1];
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
    }
    case "cleanup-branches": {
      const dir = resolve(get(args, "dir", "."));
      const branches = git.listAgentBranches(dir, true);
      for (const b of branches) console.log(b);
      if (has(args, "yes")) for (const b of branches) git.deleteBranch(dir, b);
      console.log(
        has(args, "yes")
          ? `deleted ${branches.length}`
          : `${branches.length} merged agent branch(es) (pass --yes to delete)`,
      );
      return 0;
    }
    case "mcp": {
      const { main: mcpMain } = await import("./mcp-server.js");
      const mcpArgv: string[] = [];
      if (server) mcpArgv.push("--server", server);
      for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        if (flag === "--transport" || flag === "--host" || flag === "--port") {
          mcpArgv.push(flag, argv[i + 1]);
        }
      }
      await mcpMain(mcpArgv);
      // mcpMain resolved as soon as the transport connected; park here
      // (returning would let main()'s process.exit kill the server).
      await new Promise(() => {});
      return 0;
    }
    default:
      console.log(`piagentic — automatic software factory (Pi embedded)

Usage (run-related commands talk to the daemon; start it with \`piagentic serve\`):
  piagentic run --task "..." --dir /path/to/repo [--config f.toml] [--model provider/id] [--push] [--open-pr] [--worktree] [--server URL]
  piagentic serve [--port 8765] [--host 127.0.0.1] [--db .piagentic.db] [--workers N] [--allowed-root DIR]...
  piagentic submit --task "..." --dir ./repo [--server URL]
  piagentic watch <run-id> [--server URL]
  piagentic status <run-id> [--server URL]
  piagentic cancel <run-id> [--server URL]
  piagentic answer <run-id> [--decision approve|revise|reject] [--feedback text] [--server URL]
  piagentic diff <run-id> [--patch] [--server URL]
  piagentic retry <run-id> [--server URL]
  piagentic history [--outcome DONE] [--workspace path] [--since 7d] [--server URL]
  piagentic export <run-id> [--format markdown|json] [--out file] [--server URL]
  piagentic stats [--workspace path] [--server URL]
  piagentic prune --older-than 90d [--yes] [--server URL]
  piagentic queue [--server URL] [--resume] | queue promote <run-id>
  piagentic projects [--server URL]
  piagentic project add <path> [--server URL]
  piagentic project remove <project-id> [--server URL]
  piagentic config --dir ./repo [--raw]
  piagentic init [--dir ./repo] [--full]
  piagentic validate-config <file-or-dir>
  piagentic cleanup-branches --dir ./repo [--yes]
  piagentic mcp [--server URL] [--transport stdio|http] [--host H] [--port N]
`);
      return cmd === "help" ? 0 : 2;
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
