import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionFactory } from "../src/agent-session.js";
import { runTaskEntry } from "../src/api.js";
import { Executor } from "../src/executor.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import { type GateRequest, SUSPEND_GATE } from "../src/orchestrator.js";
import { startService } from "../src/service.js";
import { RunStore } from "../src/store.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-suspend-"));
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
const git = (dir: string, ...a: string[]) =>
  spawnSync("git", a, { cwd: dir, encoding: "utf8" }).stdout;

async function waitFor<T>(
  fn: () =>
    | T
    | undefined
    | null
    | false
    | Promise<T | undefined | null | false>,
  timeoutMs = 20000,
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Fake Pi factory: coder writes code.txt (or other.txt for "other" tasks), JSON summary. */
function coderFactory(prompts?: string[]): SessionFactory {
  const { factory } = scriptedFactory(({ prompt }) => {
    prompts?.push(prompt);
    const file = prompt.includes("Task: other") ? "other.txt" : "code.txt";
    return {
      usage: { input: 1, output: 1 },
      writes: { [file]: "done\n" },
      text: json({ summary: "ok", changed_files: [file] }),
    };
  });
  return factory;
}

const GATED_PIPELINE = `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
gate = true
gate_prompt = "Approve implementation"
on_fail = "retry_step"
retry_from = "implement"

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

describe("suspend + resume (orchestrator)", () => {
  it("suspends at a gate with a clean workspace, lets another run proceed, then resumes with feedback", async () => {
    const repo = makeRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, GATED_PIPELINE);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "pipeline");
    const prompts: string[] = [];

    const suspended = await runTaskEntry(
      "Add code",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: coderFactory(prompts),
        humanGate: async () => SUSPEND_GATE,
      },
    );
    expect(suspended.outcome).toBe("SUSPENDED");
    expect(suspended.suspension?.gate.step).toBe("implement");
    expect(suspended.suspension?.gate.prompt).toBe("Approve implementation");
    expect(suspended.suspension?.resume.checkpoint?.branch).toBe(
      suspended.integration.branch,
    );
    // Workspace released: back on main, clean tree, nothing implemented yet.
    expect(git(repo, "branch", "--show-current").trim()).toBe("main");
    expect(git(repo, "status", "--porcelain").trim()).toBe("");
    expect(existsSync(join(repo, "code.txt"))).toBe(false);

    // Another run on the same workspace proceeds meanwhile (approvals skipped).
    const other = await runTaskEntry(
      "other task",
      repo,
      { ...DEFAULT_RUN_CONFIG, skipApprovals: true },
      {
        configPath: cfgPath,
        sessionFactory: coderFactory(prompts),
      },
    );
    expect(other.outcome).toBe("DONE");

    // Resume the suspended run with human feedback in the coder brief.
    const resumeBase = suspended.suspension?.resume;
    if (!resumeBase) throw new Error("expected suspension resume state");
    const resumed = await runTaskEntry(
      "Add code",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: coderFactory(prompts),
        resume: {
          ...resumeBase,
          humanFeedback: "use the existing helper",
        },
        humanGate: async () => ({ decision: "approve" }),
      },
    );
    expect(resumed.outcome).toBe("DONE");
    // Wall-clock duration must span the suspension, not restart at resume.
    expect(suspended.suspension?.resume.startedAt).toBe(suspended.startedAt);
    expect(resumed.startedAt).toBe(suspended.startedAt);
    expect(prompts.some((p) => p.includes("use the existing helper"))).toBe(
      true,
    );
    const shown = git(repo, "show", `${suspended.integration.branch}:code.txt`);
    expect(shown).toContain("done");
  }, 60000);

  it("consent gate: revise re-authors with feedback before implementing", async () => {
    const repo = makeRepo();
    const pipeline = `
[[steps]]
name = "author"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
gate = true
gate_prompt = "Approve the authored proposal before implementation"
gate_revise_from = "author"
on_fail = "retry_step"
retry_from = "implement"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`;
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, pipeline);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "pipeline");

    const prompts: string[] = [];
    const { factory } = scriptedFactory(({ prompt, sessionCall }) => {
      prompts.push(prompt);
      const writes: Record<string, string> =
        sessionCall === 1
          ? { "proposal.txt": "v1\n" }
          : sessionCall === 2
            ? { "proposal.txt": "v2\n" }
            : { "code.txt": "code\n" };
      return { writes, text: json({ summary: "ok", changed_files: [] }) };
    });
    let gateCalls = 0;
    const gates: GateRequest[] = [];
    const result = await runTaskEntry(
      "Add the thing",
      repo,
      { ...DEFAULT_RUN_CONFIG, maxIterations: 3 },
      {
        configPath: cfgPath,
        sessionFactory: factory,
        humanGate: async (req) => {
          gates.push(req);
          gateCalls++;
          return gateCalls === 1
            ? { decision: "revise", text: "make the proposal shorter" }
            : { decision: "approve" };
        },
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(gateCalls).toBe(2);
    expect(result.iterations).toBe(1);
    expect(prompts[0]).not.toContain("make the proposal shorter");
    expect(prompts[1]).toContain("make the proposal shorter");
    expect(readFileSync(join(repo, "proposal.txt"), "utf8")).toContain("v2");
    expect(existsSync(join(repo, "code.txt"))).toBe(true);
    expect(gates[0].step).toBe("implement");
  }, 60000);
});

describe("executor + service suspend/resume", () => {
  it("suspends durably, frees the workspace, and resumes on answer (with restart survival)", async () => {
    const repo = makeRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, GATED_PIPELINE);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "pipeline");
    const dbPath = `${repo}-runs.db`; // outside the repo: checkpoint commits must not sweep the live db

    const store1 = new RunStore(dbPath);
    const exec1 = new Executor(store1, coderFactory(), 2, cfgPath);
    const rec = exec1.submit({
      task: "Add code",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    const suspended = await waitFor(() => {
      const r = store1.getRun(rec.result.runId);
      return r?.status === "AWAITING_HUMAN" ? r : undefined;
    });
    expect(suspended.result.suspension?.gate.step).toBe("implement");
    expect(git(repo, "branch", "--show-current").trim()).toBe("main");

    // Simulate a service restart: new executor over the same store file.
    store1.close();
    const store2 = new RunStore(dbPath);
    store2.markInterruptedRunning();
    const exec2 = new Executor(store2, coderFactory(), 2, cfgPath);
    exec2.restoreQueue();
    expect(store2.getRun(rec.result.runId)?.status).toBe("AWAITING_HUMAN");

    // Another run proceeds while the first is suspended.
    const rec2 = exec2.submit({
      task: "other task",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG, skipApprovals: true },
      configPath: cfgPath,
    });
    await waitFor(
      () => store2.getRun(rec2.result.runId)?.status === "DONE" || undefined,
    );

    const ans = exec2.answer(rec.result.runId, {
      decision: "approve",
      text: "looks good",
    });
    expect(ans.ok).toBe(true);
    const done = await waitFor(() => {
      const r = store2.getRun(rec.result.runId);
      return r?.status === "DONE" ? r : undefined;
    });
    expect(done.result.integration.branch).toBeTruthy();
    const evs = store2
      .listEvents(rec.result.runId, 0, 1000)
      .map((x) => x.event);
    expect(
      evs.some(
        (e) =>
          e.kind === "approval_granted" &&
          String(e.data?.text ?? "").includes("looks good"),
      ),
    ).toBe(true);
    expect(evs.some((e) => e.kind === "run_suspended")).toBe(true);
    expect(evs.some((e) => e.kind === "run_resumed")).toBe(true);
    store2.close();
  }, 60000);

  it("lazy gate timeout: abort policy fails the run when answered late", async () => {
    const repo = makeRepo();
    const pipeline = GATED_PIPELINE.replace(
      'gate_prompt = "Approve implementation"',
      'gate_prompt = "Approve implementation"\ngate_timeout = 1\ngate_on_timeout = "abort"',
    );
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, pipeline);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "pipeline");
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, coderFactory(), 2, cfgPath);
    const rec = exec.submit({
      task: "Add code",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitFor(
      () =>
        store.getRun(rec.result.runId)?.status === "AWAITING_HUMAN" ||
        undefined,
    );
    await new Promise((r) => setTimeout(r, 1200));
    const ans = exec.answer(rec.result.runId, { decision: "approve" });
    expect(ans).toMatchObject({ ok: true, applied: "timeout-abort" });
    const failed = await waitFor(() => {
      const r = store.getRun(rec.result.runId);
      return r?.status === "FAILED" ? r : undefined;
    });
    expect(failed.result.error).toContain("approval timeout");
    const evs = store.listEvents(rec.result.runId, 0, 1000).map((x) => x.event);
    expect(evs.some((e) => e.kind === "approval_timeout")).toBe(true);
    store.close();
  }, 60000);

  const CTB_PIPELINE = `${GATED_PIPELINE}\n[project]\ncommit_to_base = true\n`;
  const wipBranch = (repo: string) =>
    git(repo, "branch", "--list", "agent/*-wip")
      .trim()
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)[0];

  it("commit_to_base: suspend parks checkpoint on a temp branch, resume fast-forwards", async () => {
    const repo = makeRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, CTB_PIPELINE);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "pipeline");
    const baseCommit = git(repo, "rev-parse", "main").trim();
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, coderFactory(), 2, cfgPath);
    const rec = exec.submit({
      task: "Add code",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitFor(
      () =>
        store.getRun(rec.result.runId)?.status === "AWAITING_HUMAN" ||
        undefined,
    );
    // Workspace released cleanly: back on main at the pre-run commit, temp branch holds the checkpoint.
    expect(git(repo, "branch", "--show-current").trim()).toBe("main");
    expect(git(repo, "rev-parse", "main").trim()).toBe(baseCommit);
    expect(git(repo, "status", "--porcelain").trim()).toBe("");
    const temp = wipBranch(repo);
    expect(temp).toBeTruthy();

    expect(exec.answer(rec.result.runId, { decision: "approve" }).ok).toBe(
      true,
    );
    const done = await waitFor(() => {
      const r = store.getRun(rec.result.runId);
      return r?.status === "DONE" ? r : undefined;
    });
    expect(done.result.integration.mergedInto).toBe("main");
    expect(git(repo, "show", "main:code.txt")).toContain("done");
    expect(
      git(repo, "log", "--merges", "--oneline", `${baseCommit}..main`).trim(),
    ).toBe("");
    expect(git(repo, "branch", "--show-current").trim()).toBe("main");
    // Temp wip branch is cleaned up after a successful fast-forward.
    expect(wipBranch(repo)).toBeFalsy();
    store.close();
  }, 60000);

  it("commit_to_base: branch moved during suspension fails integrate cleanly, temp branch preserved", async () => {
    const repo = makeRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, CTB_PIPELINE);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "pipeline");
    const store = new RunStore(`${repo}-runs.db`);
    const exec = new Executor(store, coderFactory(), 2, cfgPath);
    const rec = exec.submit({
      task: "Add code",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG },
      configPath: cfgPath,
    });
    await waitFor(
      () =>
        store.getRun(rec.result.runId)?.status === "AWAITING_HUMAN" ||
        undefined,
    );
    const temp = wipBranch(repo);
    expect(temp).toBeTruthy();

    // Another run commits to main while the first is suspended.
    const rec2 = exec.submit({
      task: "other task",
      workspaceDir: repo,
      config: { ...DEFAULT_RUN_CONFIG, skipApprovals: true },
      configPath: cfgPath,
    });
    await waitFor(
      () => store.getRun(rec2.result.runId)?.status === "DONE" || undefined,
    );
    expect(git(repo, "show", "main:other.txt")).toContain("done");

    expect(exec.answer(rec.result.runId, { decision: "approve" }).ok).toBe(
      true,
    );
    const failed = await waitFor(() => {
      const r = store.getRun(rec.result.runId);
      return r?.status === "FAILED" ? r : undefined;
    });
    expect(failed.result.error).toContain("cannot fast-forward");
    expect(failed.result.integration.branch).toBe(temp);
    expect(git(repo, "show", `${temp}:code.txt`)).toContain("done");
    expect(git(repo, "show", "main:code.txt")).toBe("");
    store.close();
  }, 60000);

  it("HTTP: answer endpoint shape, 404/409 semantics, legacy /approve gone", async () => {
    const repo = makeRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, GATED_PIPELINE);
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "pipeline");
    const svc = await startService({
      storePath: `${repo}-runs.db`,
      port: 0,
      host: "127.0.0.1",
      workers: 2,
      token: null,
      allowedRoots: [repo],
      configPath: cfgPath,
      sessionFactory: coderFactory(),
    });
    const base = `http://127.0.0.1:${svc.port}`;
    try {
      const submit = await fetch(`${base}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: "Add code", dir: repo }),
      });
      expect(submit.status).toBe(202);
      const { run_id: runId } = (await submit.json()) as { run_id: string };

      type RunDetail = {
        outcome?: string;
        awaiting_approval?: { step: string; prompt: string; overdue: boolean };
      };
      const detail = await waitFor<RunDetail>(
        async (): Promise<RunDetail | undefined> => {
          const r = await fetch(`${base}/runs/${runId}`);
          const j = (await r.json()) as RunDetail;
          return j.outcome === "SUSPENDED" ? j : undefined;
        },
      );
      expect(detail.awaiting_approval?.step).toBe("implement");
      expect(detail.awaiting_approval?.prompt).toBe("Approve implementation");
      expect(detail.awaiting_approval?.overdue).toBe(false);

      const unknown = await fetch(`${base}/runs/nope1234/answer`, {
        method: "POST",
        body: JSON.stringify({ decision: "approve" }),
      });
      expect(unknown.status).toBe(404);

      const answered = await fetch(`${base}/runs/${runId}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "approve", text: "go ahead" }),
      });
      expect(answered.status).toBe(200);
      expect(await answered.json()).toMatchObject({
        ok: true,
        applied: "approve",
      });

      await waitFor(async () => {
        const r = await fetch(`${base}/runs/${runId}`);
        const j = (await r.json()) as { outcome?: string };
        return j.outcome === "DONE" ? true : undefined;
      });

      const late = await fetch(`${base}/runs/${runId}/answer`, {
        method: "POST",
        body: JSON.stringify({ decision: "approve" }),
      });
      expect(late.status).toBe(409);

      const legacy = await fetch(`${base}/runs/${runId}/approve`, {
        method: "POST",
        body: JSON.stringify({ decision: "approve" }),
      });
      expect(legacy.status).toBe(404);
    } finally {
      await svc.close();
    }
  }, 60000);
});
