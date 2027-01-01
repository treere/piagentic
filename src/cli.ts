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
import { runTaskEntry } from "./api.js";
import {
  CONFIG_DIR,
  CONFIG_FILE,
  defaultPipelineText,
  LEGACY_CONFIG_DIR,
  LEGACY_CONFIG_FILE,
  parsePipeline,
  resolvePipeline,
} from "./config.js";
import * as git from "./git.js";
import { DEFAULT_RUN_CONFIG, type RunConfig } from "./models.js";
import { computeStats, type RunRecord, RunStore } from "./store.js";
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
  const t = process.env.DEV_SWARM_TOKEN;
  return t ? { "x-piagentic-token": t } : {};
}
async function fetchJson(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...tokenHeaders(),
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text };
  }
}

function summarize(r: RunRecord) {
  const x = r.result;
  return {
    run_id: x.runId,
    outcome: x.outcome,
    phase: x.phase,
    status: r.status,
    iterations: x.iterations,
    task: x.task,
    workspace: x.workspaceDir,
    branch: x.integration.branch,
    commit: x.integration.commit,
    pr_url: x.integration.prUrl,
    error: x.error,
    started_at: x.startedAt,
    finished_at: x.finishedAt,
    tokens_used: x.tokensUsed,
    pipeline_source: x.pipelineSource,
  };
}

function exportMarkdown(rec: RunRecord, stepHistory: string[]): string {
  const r = rec.result;
  const lines = [
    `# Run ${r.runId} — ${r.outcome}`,
    ``,
    `- Task: ${r.task}`,
    `- Workspace: ${r.workspaceDir}`,
    `- Phase: ${r.phase} (history: ${stepHistory.join(" → ") || "-"})`,
    `- Iterations: ${r.iterations}`,
    `- Tokens: ${r.tokensUsed}`,
    `- Started: ${r.startedAt}`,
    `- Finished: ${r.finishedAt}`,
    `- Branch: ${r.integration.branch}`,
    `- Commit: ${r.integration.commit}`,
    `- PR: ${r.integration.prUrl || "-"}`,
    ``,
    `## Plan`,
    r.plan
      ? `${r.plan.summary}\n\n${r.plan.steps.map((s) => `- ${s}`).join("\n")}`
      : "(none)",
    ``,
    `## Tests`,
    r.testReport
      ? `passed=${r.testReport.passed} command=${r.testReport.command} exit=${r.testReport.exitCode}\n\n\`\`\`\n${r.testReport.outputTail}\n\`\`\``
      : "(none)",
    ``,
    `## Review`,
    r.review
      ? `approved=${r.review.approved} risk=${r.review.risk}\n\n${r.review.comments}`
      : "(none)",
    ``,
    `## Error`,
    r.error || "(none)",
    ``,
    `## Warnings`,
    r.warnings.length ? r.warnings.map((w) => `- ${w}`).join("\n") : "(none)",
  ];
  return lines.join("\n");
}

const MINIMAL_PIPELINE = `# piagentic pipeline (auto-discovered from .piagentic/pipeline.toml)
# Built-in agents planner/coder/reviewer/integrator are used unless overridden below.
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
uses = "agent.integrator"

[done_when]
plan = true
tests_passed = true
approved = true
committed = true
`;

async function stdinGate(
  req: import("./orchestrator.js").GateRequest,
): Promise<import("./orchestrator.js").GateAnswer> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const ask = (q: string): Promise<string> =>
    new Promise((res) => rl.question(q, res));
  const head = req.prompt
    ? `Human gate at step '${req.step}': ${req.prompt}\n`
    : `Approval required for step '${req.step}'.\n`;
  const raw = (await ask(`${head}Approve, revise, or reject? [approve] `))
    .trim()
    .toLowerCase();
  const decision = raw.startsWith("rev")
    ? ("revise" as const)
    : raw.startsWith("rej")
      ? ("reject" as const)
      : ("approve" as const);
  let text: string | undefined;
  if (decision === "revise" || req.prompt) {
    text =
      (
        await ask("Feedback for the model (optional, blank to skip): ")
      ).trim() || undefined;
  }
  rl.close();
  return { decision, text };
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

  switch (cmd) {
    case "run": {
      const task = get(args, "task", args._[1] ?? "");
      const dir = resolve(get(args, "dir", "."));
      if (!task) {
        console.error("--task is required");
        return 2;
      }
      const { piSessionFactory } = await import("./agent-session.js");
      const result = await runTaskEntry(task, dir, baseConfig(args), {
        configPath: get(args, "config") || null,
        storePath: get(args, "store-dir", ".piagentic_runs")
          ? join(get(args, "store-dir", ".piagentic_runs"), "runs.db")
          : dbPath,
        sessionFactory: piSessionFactory,
        humanGate: stdinGate,
        onEvent: (e) => {
          if (e.kind === "step_started")
            console.error(`[${result0(e)}] ${e.step}`);
        },
      });
      function result0(e: { phase?: string }) {
        return e.phase ?? "…";
      }
      console.log(
        JSON.stringify(
          {
            run_id: result.runId,
            outcome: result.outcome,
            phase: result.phase,
            branch: result.integration.branch,
            commit: result.integration.commit,
            pr_url: result.integration.prUrl,
            error: result.error,
            warnings: result.warnings,
          },
          null,
          2,
        ),
      );
      return result.outcome === "DONE" ? 0 : 1;
    }
    case "serve": {
      const { startService } = await import("./service.js");
      const allowedRoots: string[] = [];
      for (let i = 0; i < argv.length; i++)
        if (argv[i] === "--allowed-root") allowedRoots.push(argv[i + 1]);
      const host = get(args, "host", "127.0.0.1");
      const port = parseInt(get(args, "port", "8765"), 10);
      const token = process.env.DEV_SWARM_TOKEN || get(args, "token") || null;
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
      };
      const { status, body: resp } = await fetchJson(
        `${server || "http://127.0.0.1:8765"}/runs`,
        { method: "POST", body: JSON.stringify(body) },
      );
      console.log(JSON.stringify(resp));
      return status === 202 ? 0 : 1;
    }
    case "watch": {
      const id = args._[1];
      const base = server || "http://127.0.0.1:8765";
      const res = await fetch(`${base}/runs/${id}/events`, {
        headers: tokenHeaders(),
      });
      if (!res.ok || !res.body) {
        console.error(`watch failed: ${res.status}`);
        return 1;
      }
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
          if (line) console.log(line.slice(5).trim());
          i = buf.indexOf("\n\n");
        }
      }
      return 0;
    }
    case "status": {
      const id = args._[1];
      if (server) {
        const { body } = await fetchJson(`${server}/runs/${id}`);
        console.log(JSON.stringify(body, null, 2));
        return 0;
      }
      const store = new RunStore(dbPath);
      const rec = id ? store.getRun(id) : store.listRuns(undefined, 1)[0];
      store.close();
      if (!rec) {
        console.error("run not found");
        return 1;
      }
      console.log(JSON.stringify(summarize(rec), null, 2));
      return 0;
    }
    case "history": {
      const store = new RunStore(dbPath);
      const id = args._[1];
      if (id) {
        const rec = store.getRun(id);
        if (!rec) {
          store.close();
          console.error("run not found");
          return 1;
        }
        console.log(JSON.stringify(summarize(rec), null, 2));
        console.log("\n--- events ---");
        for (const { event } of store.listEvents(id, 0, 1000))
          console.log(
            `[${event.ts}] ${event.kind} ${event.step ?? ""} ${event.message ?? ""}`,
          );
        store.close();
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
      const rows = store
        .listRuns(ws ? resolve(ws) : undefined, 1000)
        .filter(
          (r) =>
            (!outcome || r.result.outcome === outcome) &&
            (!sinceMs || Date.parse(r.result.startedAt) >= sinceMs),
        );
      for (const r of rows)
        console.log(
          `${r.result.runId} ${r.result.outcome} ${r.result.phase} ${slugify(r.result.task).slice(0, 40)} ${r.result.startedAt}`,
        );
      store.close();
      return 0;
    }
    case "export": {
      const id = args._[1];
      const store = new RunStore(dbPath);
      const rec = store.getRun(id);
      const stepHistory = id
        ? store
            .listEvents(id, 0, 10000)
            .filter((x) => x.event.kind === "step_started")
            .map((x) => x.event.step ?? "")
            .filter(Boolean)
        : [];
      store.close();
      if (!rec) {
        console.error("run not found");
        return 1;
      }
      const md = exportMarkdown(rec, stepHistory);
      const out = get(args, "out");
      if (out) writeFileSync(out, md);
      else console.log(md);
      return 0;
    }
    case "stats": {
      const store = new RunStore(dbPath);
      const ws = get(args, "workspace");
      const s = computeStats(store, ws ? resolve(ws) : undefined);
      store.close();
      console.log(JSON.stringify(s, null, 2));
      return 0;
    }
    case "prune": {
      const older = get(args, "older-than", "90d");
      const m = older.match(/^(\d+)d$/);
      const days = m ? parseInt(m[1], 10) : 90;
      const store = new RunStore(dbPath);
      let n: number;
      if (has(args, "yes")) {
        n = store.prune(days);
      } else {
        const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
        n = store
          .listRuns(undefined, 100000)
          .filter(
            (r) =>
              r.result.startedAt < cutoff &&
              !["queued", "running"].includes(r.status),
          ).length;
      }
      store.close();
      console.log(
        `${n} run(s) ${has(args, "yes") ? "deleted" : "would be deleted (pass --yes)"}`,
      );
      return 0;
    }
    case "queue": {
      if (server) {
        if (has(args, "resume")) {
          const { status } = await fetchJson(`${server}/queue/resume`, {
            method: "POST",
            body: JSON.stringify({
              workspace: resolve(get(args, "workspace", ".")),
            }),
          });
          console.log(`resume: ${status}`);
          return status === 200 ? 0 : 1;
        }
        const { body } = await fetchJson(`${server}/queue`);
        console.log(JSON.stringify(body, null, 2));
        return 0;
      }
      const store = new RunStore(dbPath);
      const rows = [
        ...store.listByStatus("queued"),
        ...store.listByStatus("running"),
      ];
      for (const r of rows)
        console.log(`${r.result.runId} ${r.status} ${r.result.task}`);
      store.close();
      return 0;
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
              role: a.role,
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
        for (const name of [CONFIG_DIR, LEGACY_CONFIG_DIR]) {
          const devDir = join(dir, name);
          if (existsSync(devDir))
            console.log(`\n${name} files:\n${walkFiles(devDir).join("\n")}`);
        }
        for (const name of [CONFIG_FILE, LEGACY_CONFIG_FILE]) {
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
      const mcpArgv = ["--db", dbPath];
      for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        if (
          flag === "--allowed-root" ||
          flag === "--transport" ||
          flag === "--host" ||
          flag === "--port"
        ) {
          mcpArgv.push(flag, argv[i + 1]);
        }
      }
      await mcpMain(mcpArgv);
      return 0;
    }
    default:
      console.log(`piagentic — automatic software factory (Pi embedded)

Usage:
  piagentic run --task "..." --dir /path/to/repo [--config f.toml] [--model provider/id] [--push] [--open-pr] [--worktree]
  piagentic serve [--port 8765] [--host 127.0.0.1] [--db .piagentic.db] [--workers N] [--allowed-root DIR]...
  piagentic submit --task "..." --dir ./repo [--server URL]
  piagentic watch <run-id> [--server URL]
  piagentic status <run-id> [--db f] [--server URL]
  piagentic history [--outcome DONE] [--workspace path] [--since 7d] [--db f]
  piagentic export <run-id> [--format markdown] [--out file] [--db f]
  piagentic stats [--workspace path] [--db f]
  piagentic prune --older-than 90d [--yes] [--db f]
  piagentic queue [--db f | --server URL] [--resume]
  piagentic config --dir ./repo [--raw]
  piagentic init [--dir ./repo] [--full]
  piagentic validate-config <file-or-dir>
  piagentic cleanup-branches --dir ./repo [--yes]
  piagentic mcp [--db f] [--allowed-root DIR]...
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
      console.error(e);
      process.exit(1);
    });
}
