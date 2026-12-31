import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Executor } from "../src/executor.js";
import { RunStore } from "../src/store.js";
import { DEFAULT_RUN_CONFIG, emptyResult } from "../src/models.js";
import type { SessionFactory } from "../src/agent-session.js";

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-exec-"));
  const g = (...a: string[]) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "Tester");
  writeFileSync(join(dir, "README.md"), "# demo\n");
  g("add", "-A");
  g("commit", "-m", "init");
  return dir;
}
function commitPipeline(repo: string, pipeline: string): string {
  const cfgPath = join(repo, "pipeline.toml");
  writeFileSync(cfgPath, pipeline);
  spawnSync("git", ["add", "-A"], { cwd: repo });
  spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
  return cfgPath;
}
async function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 20000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
const taskOf = (prompt: string): string => prompt.match(/^Task: (.+)$/m)?.[1]?.trim() ?? "?";

/** Coder fake: records start order, optionally blocks on a gate promise, writes <slug>.txt. */
function coderFactory(opts: { entered?: string[]; order?: string[]; block?: Promise<void>; contentFor?: (task: string) => string } = {}): SessionFactory {
  return async (req) => {
    let text = "";
    return {
      async prompt(t: string) {
        const task = taskOf(t);
        opts.entered?.push(task);
        if (opts.block) await opts.block;
        opts.order?.push(task);
        const content = opts.contentFor ? opts.contentFor(task) : "done\n";
        const file = `${task.replace(/\W+/g, "-")}.txt`;
        writeFileSync(join(req.cwd, file), content);
        text = JSON.stringify({ summary: "ok", changed_files: [file] });
      },
      lastText: () => text,
      usage: () => ({ input: 1, output: 1 }),
      dispose() {},
      abort() {},
    };
  };
}

const SIMPLE_PIPELINE = `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "integrate"
uses = "agent.integrator"
phase = "integrate"

[done_when]
plan = false
tests_passed = false
approved = false
committed = true
`;

describe("executor queue controls", () => {
  it("promote moves a queued run to the front; cancel removes a queued run without executing it", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(repo, SIMPLE_PIPELINE);
    let release!: () => void;
    const block = new Promise<void>((r) => { release = r; });
    const entered: string[] = [];
    const order: string[] = [];
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, coderFactory({ entered, order, block }), 4, cfgPath);
    const submit = (task: string) => exec.submit({ task, workspaceDir: repo, config: { ...DEFAULT_RUN_CONFIG }, configPath: cfgPath });

    const r1 = submit("first");
    await waitFor(() => entered.length >= 1 || undefined);
    const r2 = submit("second");
    const r3 = submit("third");
    expect(store.getRun(r2.result.runId)?.status).toBe("queued");
    expect(exec.promote(r3.result.runId)).toBe(true);
    const r4 = submit("fourth");
    expect(exec.cancel(r4.result.runId)).toBe(true);
    expect(store.getRun(r4.result.runId)?.status).toBe("CANCELLED");

    release();
    await waitFor(() => store.getRun(r1.result.runId)?.status === "DONE" || undefined);
    await waitFor(() => store.getRun(r3.result.runId)?.status === "DONE" || undefined);
    await waitFor(() => store.getRun(r2.result.runId)?.status === "DONE" || undefined);
    expect(order).toEqual(["first", "third", "second"]);
    expect(entered).not.toContain("fourth");
    store.close();
  }, 60000);

  it("pause_queue_on_failure holds the queue until resumed", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(repo, `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "test"
uses = "agent.tester"
phase = "test"
argv = ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs'; process.exit(readFileSync('result.txt','utf8').includes('bad') ? 1 : 0)"]

[done_when]
plan = false
tests_passed = true
approved = false
committed = false

[project]
pause_queue_on_failure = true
`);
    const factory: SessionFactory = async (req) => {
      let text = "";
      return {
        async prompt(t: string) {
          writeFileSync(join(req.cwd, "result.txt"), taskOf(t).includes("bad") ? "bad" : "good");
          text = JSON.stringify({ summary: "ok", changed_files: ["result.txt"] });
        },
        lastText: () => text,
        usage: () => ({ input: 1, output: 1 }),
        dispose() {},
        abort() {},
      };
    };
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, factory, 4, cfgPath);
    const r1 = exec.submit({ task: "bad task", workspaceDir: repo, config: { ...DEFAULT_RUN_CONFIG }, configPath: cfgPath });
    await waitFor(() => store.getRun(r1.result.runId)?.status === "FAILED" || undefined);
    expect(store.isQueuePaused(repo)).toBe(true);

    const r2 = exec.submit({ task: "good task", workspaceDir: repo, config: { ...DEFAULT_RUN_CONFIG }, configPath: cfgPath });
    await new Promise((r) => setTimeout(r, 300));
    expect(store.getRun(r2.result.runId)?.status).toBe("queued");

    exec.resumeQueue(repo);
    await waitFor(() => store.getRun(r2.result.runId)?.status === "DONE" || undefined);
    store.close();
  }, 60000);

  it("queued runs survive a restart (paused state included) and resume afterwards", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(repo, `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "test"
uses = "agent.tester"
phase = "test"
argv = ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs'; process.exit(readFileSync('result.txt','utf8').includes('bad') ? 1 : 0)"]

[done_when]
plan = false
tests_passed = true
approved = false
committed = false

[project]
pause_queue_on_failure = true
`);
    const contentFor = (task: string) => (task.includes("bad") ? "bad" : "good");
    const factory: SessionFactory = async (req) => {
      let text = "";
      return {
        async prompt(t: string) {
          writeFileSync(join(req.cwd, "result.txt"), contentFor(taskOf(t)));
          text = JSON.stringify({ summary: "ok", changed_files: ["result.txt"] });
        },
        lastText: () => text,
        usage: () => ({ input: 1, output: 1 }),
        dispose() {},
        abort() {},
      };
    };
    const dbPath = `${repo}-runs.db`;
    const store1 = new RunStore(dbPath);
    const exec1 = new Executor(store1, factory, 4, cfgPath);
    const r1 = exec1.submit({ task: "bad task", workspaceDir: repo, config: { ...DEFAULT_RUN_CONFIG }, configPath: cfgPath });
    await waitFor(() => store1.getRun(r1.result.runId)?.status === "FAILED" || undefined);
    const r2 = exec1.submit({ task: "good task", workspaceDir: repo, config: { ...DEFAULT_RUN_CONFIG }, configPath: cfgPath });
    await new Promise((r) => setTimeout(r, 200));
    expect(store1.getRun(r2.result.runId)?.status).toBe("queued");
    store1.close();

    const store2 = new RunStore(dbPath);
    store2.markInterruptedRunning();
    const exec2 = new Executor(store2, factory, 4, cfgPath);
    exec2.restoreQueue();
    expect(store2.getRun(r2.result.runId)?.status).toBe("queued");
    expect(store2.isQueuePaused(repo)).toBe(true);
    exec2.resumeQueue(repo);
    await waitFor(() => store2.getRun(r2.result.runId)?.status === "DONE" || undefined);
    store2.close();
  }, 60000);

  it("retry resubmits a failed run with its stored parameters under a new id", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(repo, `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "test"
uses = "agent.tester"
phase = "test"
argv = ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs'; process.exit(readFileSync('result.txt','utf8').includes('bad') ? 1 : 0)"]

[done_when]
plan = false
tests_passed = true
approved = false
committed = false
`);
    let calls = 0;
    const factory: SessionFactory = async (req) => {
      let text = "";
      return {
        async prompt() {
          calls++;
          writeFileSync(join(req.cwd, "result.txt"), calls === 1 ? "bad" : "good");
          text = JSON.stringify({ summary: "ok", changed_files: ["result.txt"] });
        },
        lastText: () => text,
        usage: () => ({ input: 1, output: 1 }),
        dispose() {},
        abort() {},
      };
    };
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, factory, 4, cfgPath);
    const r1 = exec.submit({ task: "task", workspaceDir: repo, config: { ...DEFAULT_RUN_CONFIG }, configPath: cfgPath });
    await waitFor(() => store.getRun(r1.result.runId)?.status === "FAILED" || undefined);
    const retried = exec.retry(r1.result.runId);
    expect(retried).toBeTruthy();
    expect(retried!.result.runId).not.toBe(r1.result.runId);
    await waitFor(() => store.getRun(retried!.result.runId)?.status === "DONE" || undefined);
    expect(store.getRun(r1.result.runId)?.status).toBe("FAILED");
    expect(readFileSync(join(repo, "result.txt"), "utf8")).toBe("good");
    store.close();
  }, 60000);
});

describe("store sweeps", () => {
  it("markInterruptedRunning moves running rows to INTERRUPTED (column status)", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-sweep-"));
    const store = new RunStore(join(dir, "runs.db"));
    const rec = { result: emptyResult("t", dir), request: null, status: "running" as const, promoted: false };
    store.upsertRun(rec);
    store.markInterruptedRunning();
    expect(store.listByStatus("INTERRUPTED").map((r) => r.result.runId)).toContain(rec.result.runId);
    store.close();
  });
});
