import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionFactory } from "../src/agent-session.js";
import { Executor } from "../src/executor.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import { RunStore } from "../src/store.js";
import { loadDotEnv } from "../src/util.js";

const FLAG = "PIAGENTIC_TEST_FLAG_XYZ";
const origCwd = process.cwd();
const savedFlag = process.env[FLAG];

afterEach(() => {
  process.chdir(origCwd);
  if (savedFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = savedFlag;
});

function makeRepo(envContent: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-env-"));
  const g = (...a: string[]) =>
    spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "Tester");
  writeFileSync(join(dir, "README.md"), "# demo\n");
  if (envContent !== null) writeFileSync(join(dir, ".env"), envContent);
  g("add", "-A");
  g("commit", "-m", "init");
  return dir;
}

function pipelineFor(expected: string, envKey = FLAG): string {
  return `
[[steps]]
name = "check-env"
uses = "command"
phase = "test"
argv = ["node", "-e", "process.exit(process.env.${envKey} === '${expected}' ? 0 : 1)"]
verify = true

[done_when]
plan = false
tests_passed = true
approved = false
committed = false
`;
}

function commitPipeline(repo: string, pipeline: string): string {
  const cfgPath = join(repo, "pipeline.toml");
  writeFileSync(cfgPath, pipeline);
  spawnSync("git", ["add", "-A"], { cwd: repo });
  spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
  return cfgPath;
}

const noSession: SessionFactory = async () => {
  throw new Error("command-only pipeline must not create sessions");
};

async function waitForStatus(
  store: RunStore,
  id: string,
  status: string,
): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    if (store.getRun(id)?.status === status) return;
    if (Date.now() - t0 > 20000)
      throw new Error(`run ${id} never reached ${status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("loadDotEnv loader", () => {
  it("workspace .env wins over cwd .env; cwd used only when workspace has none", () => {
    const ws = makeRepo(`${FLAG}=from-workspace\nOTHER=ws\n`);
    const cwdDir = makeRepo(`${FLAG}=from-cwd\nCWDONLY=1\n`);
    const prev = process.cwd();
    process.chdir(cwdDir);
    try {
      const env = loadDotEnv(ws);
      expect(env[FLAG]).toBe("from-workspace");
      expect(env.CWDONLY).toBeUndefined();
      const bare = makeRepo(null);
      expect(loadDotEnv(bare)[FLAG]).toBe("from-cwd");
    } finally {
      process.chdir(prev);
    }
  });
});

describe("workspace .env per run (executor/service path)", () => {
  it("command steps see the workspace .env value", async () => {
    delete process.env[FLAG];
    const repo = makeRepo(`${FLAG}=from-env-file\n`);
    const cfgPath = commitPipeline(repo, pipelineFor("from-env-file"));
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, noSession, 2, cfgPath);
    const rec = exec.submit({
      task: "check env",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitForStatus(store, rec.result.runId, "DONE");
    store.close();
  }, 60000);

  it("real process env wins per-key over the file", async () => {
    process.env[FLAG] = "from-real-env";
    const repo = makeRepo(`${FLAG}=from-file\n`);
    const cfgPath = commitPipeline(repo, pipelineFor("from-real-env"));
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, noSession, 2, cfgPath);
    const rec = exec.submit({
      task: "check env",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitForStatus(store, rec.result.runId, "DONE");
    store.close();
  }, 60000);

  it("two workspaces keep separate values; process.env unchanged afterwards", async () => {
    delete process.env[FLAG];
    const repoA = makeRepo(`${FLAG}=value-a\n`);
    const repoB = makeRepo(`${FLAG}=value-b\n`);
    const cfgA = commitPipeline(repoA, pipelineFor("value-a"));
    const cfgB = commitPipeline(repoB, pipelineFor("value-b"));
    const store = new RunStore(`${repoA}-runs.db`);
    const exec = new Executor(store, noSession, 2, null);
    const ra = exec.submit({
      task: "check a",
      workspaceDir: repoA,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgA,
    });
    await waitForStatus(store, ra.result.runId, "DONE");
    const rb = exec.submit({
      task: "check b",
      workspaceDir: repoB,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgB,
    });
    await waitForStatus(store, rb.result.runId, "DONE");
    expect(process.env[FLAG]).toBeUndefined();
    store.close();
  }, 60000);
});
