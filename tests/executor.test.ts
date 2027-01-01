import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionFactory } from "../src/agent-session.js";
import { Executor } from "../src/executor.js";
import { DEFAULT_RUN_CONFIG, emptyResult } from "../src/models.js";
import { RunStore } from "../src/store.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-exec-"));
  const g = (...a: string[]) =>
    spawnSync("git", a, { cwd: dir, encoding: "utf8" });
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
async function waitFor<T>(
  fn: () => T | undefined | null | false,
  timeoutMs = 20000,
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
const taskOf = (prompt: string): string =>
  prompt.match(/^Task: (.+)$/m)?.[1]?.trim() ?? "?";

/** Coder fake: records start order, optionally blocks on a gate promise, writes <slug>.txt. */
function coderFactory(
  opts: {
    entered?: string[];
    order?: string[];
    block?: Promise<void>;
    contentFor?: (task: string) => string;
  } = {},
): SessionFactory {
  const { factory } = scriptedFactory(({ prompt }) => {
    const task = taskOf(prompt);
    opts.entered?.push(task);
    const file = `${task.replace(/\W+/g, "-")}.txt`;
    const content = opts.contentFor ? opts.contentFor(task) : "done\n";
    return {
      awaitUntil: opts.block?.then(() => {
        opts.order?.push(task);
      }),
      writes: { [file]: content },
      usage: { input: 1, output: 1 },
      text: json({ summary: "ok", changed_files: [file] }),
    };
  });
  return factory;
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
    const block = new Promise<void>((r) => {
      release = r;
    });
    const entered: string[] = [];
    const order: string[] = [];
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(
      store,
      coderFactory({ entered, order, block }),
      4,
      cfgPath,
    );
    const submit = (task: string) =>
      exec.submit({
        task,
        workspaceDir: repo,
        config: { ...DEFAULT_RUN_CONFIG },
        configPath: cfgPath,
      });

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
    await waitFor(
      () => store.getRun(r1.result.runId)?.status === "DONE" || undefined,
    );
    await waitFor(
      () => store.getRun(r3.result.runId)?.status === "DONE" || undefined,
    );
    await waitFor(
      () => store.getRun(r2.result.runId)?.status === "DONE" || undefined,
    );
    expect(order).toEqual(["first", "third", "second"]);
    expect(entered).not.toContain("fourth");
    store.close();
  }, 60000);

  it("pause_queue_on_failure holds the queue until resumed", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "test"
uses = "command"
verify = true
phase = "test"
argv = ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs'; process.exit(readFileSync('result.txt','utf8').includes('bad') ? 1 : 0)"]

[done_when]
plan = false
tests_passed = true
approved = false
committed = false

[project]
pause_queue_on_failure = true
`,
    );
    const { factory } = scriptedFactory(({ prompt }) => ({
      writes: { "result.txt": taskOf(prompt).includes("bad") ? "bad" : "good" },
      usage: { input: 1, output: 1 },
      text: json({ summary: "ok", changed_files: ["result.txt"] }),
    }));
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, factory, 4, cfgPath);
    const r1 = exec.submit({
      task: "bad task",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitFor(
      () => store.getRun(r1.result.runId)?.status === "FAILED" || undefined,
    );
    expect(store.isQueuePaused(repo)).toBe(true);

    const r2 = exec.submit({
      task: "good task",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(store.getRun(r2.result.runId)?.status).toBe("queued");

    exec.resumeQueue(repo);
    await waitFor(
      () => store.getRun(r2.result.runId)?.status === "DONE" || undefined,
    );
    store.close();
  }, 60000);

  it("queued runs survive a restart (paused state included) and resume afterwards", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "test"
uses = "command"
verify = true
phase = "test"
argv = ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs'; process.exit(readFileSync('result.txt','utf8').includes('bad') ? 1 : 0)"]

[done_when]
plan = false
tests_passed = true
approved = false
committed = false

[project]
pause_queue_on_failure = true
`,
    );
    const contentFor = (task: string) =>
      task.includes("bad") ? "bad" : "good";
    const { factory } = scriptedFactory(({ prompt }) => ({
      writes: { "result.txt": contentFor(taskOf(prompt)) },
      usage: { input: 1, output: 1 },
      text: json({ summary: "ok", changed_files: ["result.txt"] }),
    }));
    const dbPath = `${repo}-runs.db`;
    const store1 = new RunStore(dbPath);
    const exec1 = new Executor(store1, factory, 4, cfgPath);
    const r1 = exec1.submit({
      task: "bad task",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitFor(
      () => store1.getRun(r1.result.runId)?.status === "FAILED" || undefined,
    );
    const r2 = exec1.submit({
      task: "good task",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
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
    await waitFor(
      () => store2.getRun(r2.result.runId)?.status === "DONE" || undefined,
    );
    store2.close();
  }, 60000);

  it("retry resubmits a failed run with its stored parameters under a new id", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "test"
uses = "command"
verify = true
phase = "test"
argv = ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs'; process.exit(readFileSync('result.txt','utf8').includes('bad') ? 1 : 0)"]

[done_when]
plan = false
tests_passed = true
approved = false
committed = false
`,
    );
    let calls = 0;
    const { factory } = scriptedFactory(() => {
      calls++;
      return {
        writes: { "result.txt": calls === 1 ? "bad" : "good" },
        usage: { input: 1, output: 1 },
        text: json({ summary: "ok", changed_files: ["result.txt"] }),
      };
    });
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, factory, 4, cfgPath);
    const r1 = exec.submit({
      task: "task",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitFor(
      () => store.getRun(r1.result.runId)?.status === "FAILED" || undefined,
    );
    const retried = exec.retry(r1.result.runId);
    expect(retried).toBeTruthy();
    expect(retried?.result.runId).not.toBe(r1.result.runId);
    await waitFor(
      () =>
        (retried ? store.getRun(retried.result.runId) : undefined)?.status ===
          "DONE" || undefined,
    );
    expect(store.getRun(r1.result.runId)?.status).toBe("FAILED");
    expect(readFileSync(join(repo, "result.txt"), "utf8")).toBe("good");
    store.close();
  }, 60000);
});

describe("store sweeps", () => {
  it("markInterruptedRunning moves running rows to INTERRUPTED (column status)", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-sweep-"));
    const store = new RunStore(join(dir, "runs.db"));
    const rec = {
      result: emptyResult("t", dir),
      request: null,
      status: "running" as const,
      promoted: false,
    };
    store.upsertRun(rec);
    store.markInterruptedRunning();
    expect(
      store.listByStatus("INTERRUPTED").map((r) => r.result.runId),
    ).toContain(rec.result.runId);
    store.close();
  });
});
