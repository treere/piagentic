import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startService } from "../src/service.js";
import { makeRepo, waitFor } from "./helpers/repo.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

const SIMPLE_PIPELINE = `
[[steps]]
name = "implement"
uses = "agent.coder"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`;

const GATED_PIPELINE = `
[[steps]]
name = "implement"
uses = "agent.coder"
gate = true
gate_prompt = "Approve implementation"
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "integrate"
uses = "integrate"

[done_when]
plan = false
tests_passed = false
approved = false
committed = true

[project]
commit_to_base = true
`;

let svc: Awaited<ReturnType<typeof startService>>;
let base: string;

function writePipeline(repo: string, text: string): void {
  const dir = join(repo, ".piagentic");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pipeline.toml"), text);
  spawnSync("git", ["add", "-A"], { cwd: repo });
  spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
}

// Async spawn is essential: spawnSync would block this process's event
// loop, and the in-process daemon could never answer the CLI.
function runCli(
  args: string[],
  input?: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.PIAGENTIC_TOKEN;
    const child = spawn(
      join(process.cwd(), "node_modules/.bin/tsx"),
      [join(process.cwd(), "src/cli.ts"), ...args],
      { env },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", () => resolve({ status: -1, stdout, stderr }));
    child.on("close", (code) => resolve({ status: code, stdout, stderr }));
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

beforeAll(async () => {
  const { factory } = scriptedFactory(() => ({
    writes: { "hello.txt": "hello\n" },
    text: json({ summary: "ok", changed_files: ["hello.txt"] }),
  }));
  svc = await startService({
    storePath: join(tmpdir(), `piagentic-cli-test-${process.pid}.db`),
    port: 0,
    host: "127.0.0.1",
    workers: 2,
    token: null,
    allowedRoots: [tmpdir()],
    configPath: null,
    sessionFactory: factory,
  });
  base = `http://127.0.0.1:${svc.port}`;
});

afterAll(async () => {
  await svc.close();
});

describe("CLI as daemon client", () => {
  it("run attaches to a daemon run and exits 0 on DONE", async () => {
    const repo = makeRepo({ prefix: "piagentic-cli-run-" });
    writePipeline(repo, SIMPLE_PIPELINE);
    const r = await runCli([
      "run",
      "--task",
      "Add hello",
      "--dir",
      repo,
      "--server",
      base,
    ]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as { outcome: string; run_id: string };
    expect(out.outcome).toBe("DONE");
    expect(typeof out.run_id).toBe("string");
  }, 60000);

  it("run prompts at a daemon gate on stdin and completes", async () => {
    const repo = makeRepo({ prefix: "piagentic-cli-gate-" });
    writePipeline(repo, GATED_PIPELINE);
    const r = await runCli(
      ["run", "--task", "Add hello", "--dir", repo, "--server", base],
      "approve\n\n",
    );
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).outcome).toBe("DONE");
  }, 60000);

  it("answer verb resolves a suspended run from the terminal", async () => {
    const repo = makeRepo({ prefix: "piagentic-cli-ans-" });
    writePipeline(repo, GATED_PIPELINE);
    const sub = await fetch(`${base}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "Add hello", dir: repo }),
    });
    expect(sub.status).toBe(202);
    const { run_id } = (await sub.json()) as { run_id: string };
    await waitFor(async () => {
      const r = await fetch(`${base}/runs/${run_id}`);
      const b = (await r.json()) as { status: string };
      return b.status === "AWAITING_HUMAN" ? true : undefined;
    });
    const r = await runCli([
      "answer",
      run_id,
      "--decision",
      "approve",
      "--server",
      base,
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('"ok":true');
    await waitFor(async () => {
      const resp = await fetch(`${base}/runs/${run_id}`);
      const b = (await resp.json()) as { status: string };
      return b.status === "DONE" ? true : undefined;
    });
  }, 60000);

  it("status shows one run in detail and history lists runs", async () => {
    const repo = makeRepo({ prefix: "piagentic-cli-detail-" });
    writePipeline(repo, SIMPLE_PIPELINE);
    const run = await runCli([
      "run",
      "--task",
      "Add hello",
      "--dir",
      repo,
      "--server",
      base,
    ]);
    expect(run.status).toBe(0);
    const { run_id } = JSON.parse(run.stdout) as { run_id: string };

    const st = await runCli(["status", run_id, "--server", base]);
    expect(st.status).toBe(0);
    const detail = JSON.parse(st.stdout) as {
      run_id: string;
      events?: unknown[];
    };
    expect(detail.run_id).toBe(run_id);
    expect(Array.isArray(detail.events)).toBe(true);

    const hist = await runCli([
      "history",
      "--workspace",
      repo,
      "--server",
      base,
    ]);
    expect(hist.status).toBe(0);
    expect(hist.stdout).toContain(run_id);
  }, 60000);

  it("config, init and validate-config go through the daemon", async () => {
    const repo = makeRepo({ prefix: "piagentic-cli-local-ops-" });
    writePipeline(repo, SIMPLE_PIPELINE);

    const add = await runCli(["project", "add", repo, "--server", base]);
    expect(add.status).toBe(0);

    const cfg = await runCli(["config", "--dir", repo, "--server", base]);
    expect(cfg.status).toBe(0);
    const parsed = JSON.parse(cfg.stdout) as {
      config: { steps: { name: string }[]; mcp_servers: unknown };
    };
    expect(parsed.config.steps[0].name).toBe("implement");
    expect(typeof parsed.config.mcp_servers).toBe("object");

    const val = await runCli(["validate-config", repo, "--server", base]);
    expect(val.status).toBe(0);
    expect(val.stdout).toContain("valid");

    const fresh = join(tmpdir(), `piagentic-cli-init-${process.pid}`);
    const init = await runCli(["init", "--dir", fresh, "--server", base]);
    expect(init.status).toBe(0);
    expect(existsSync(join(fresh, ".piagentic", "pipeline.toml"))).toBe(true);
    const initAgain = await runCli(["init", "--dir", fresh, "--server", base]);
    expect(initAgain.stdout).toContain("already exists");
  }, 60000);

  it("errors clearly when the daemon is unreachable", async () => {
    const r = await runCli([
      "status",
      "abc123",
      "--server",
      "http://127.0.0.1:9",
    ]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("daemon not reachable");
  }, 60000);
});
