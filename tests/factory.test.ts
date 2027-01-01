import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type {
  SessionFactory,
  SessionLike,
  SessionRequest,
} from "../src/agent-session.js";
import { runTaskEntry } from "../src/api.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import type { RunEvent } from "../src/orchestrator.js";
import { RunStore } from "../src/store.js";
import {
  json,
  scriptedFactory,
  sessionFromScript,
} from "./helpers/scripted-pi.js";

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-repo-"));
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

const PIPELINE = `
[[steps]]
name = "plan"
uses = "agent.planner"
phase = "plan"

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "test"
uses = "command"
phase = "test"
verify = true
argv = ["node", "-e", "process.exit(0)"]
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "review"
uses = "agent.reviewer"
phase = "review"
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "integrate"
uses = "integrate"
phase = "integrate"

[done_when]
plan = true
tests_passed = true
approved = true
committed = true
`;

const scripted = scriptedFactory(({ role, cwd, sessionCall }) => {
  const usage = { input: 10, output: 5 };
  if (role === "planner") {
    return {
      usage,
      text: json({
        summary: "add hello",
        kind: "feature",
        steps: ["write file"],
        files_to_touch: ["hello.txt"],
        verify_plan: ["node -e ok"],
      }),
    };
  }
  if (role === "coder") {
    return {
      usage,
      writes: { "hello.txt": sessionCall === 1 ? "bad\n" : "hello\n" },
      text: json({ summary: "wrote hello", changed_files: ["hello.txt"] }),
    };
  }
  // reviewer
  const content = readFileSync(join(cwd, "hello.txt"), "utf8");
  return {
    usage,
    text: content.includes("hello")
      ? json({
          approved: true,
          comments: "looks good",
          requested_changes: [],
          risk: "low",
          risk_reason: "",
        })
      : json({
          approved: false,
          comments: "content is wrong",
          requested_changes: ["write hello"],
          risk: "low",
          risk_reason: "",
        }),
  };
});

describe("automatic software factory (fake Pi sessions)", () => {
  let repo: string;
  let cfgPath: string;
  const factory: SessionFactory = scripted.factory;

  beforeAll(() => {
    repo = makeRepo();
    cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, PIPELINE);
  });

  it("runs plan→implement→test→review→integrate with retry and commits on a task branch", async () => {
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG, maxIterations: 3 },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    // Token accounting regression: usage is summed across sessions
    // (planner+coder+reviewer, 15 each), including each session's first call.
    expect(result.tokensUsed).toBe(45);
    expect(result.plan?.summary).toBe("add hello");
    expect(result.iterations).toBeGreaterThanOrEqual(1); // reviewer rejected first attempt
    expect(scripted.callsFor("coder").length).toBeGreaterThanOrEqual(2);
    expect(result.integration.committed).toBe(true);
    expect(result.integration.branch).toMatch(/^agent\//);
    expect(result.integration.commit).toBeTruthy();
    expect(existsSync(join(repo, "hello.txt"))).toBe(true);
    expect(readFileSync(join(repo, "hello.txt"), "utf8")).toContain("hello");
    const log = spawnSync("git", ["log", "--oneline", "-3"], {
      cwd: repo,
      encoding: "utf8",
    }).stdout;
    expect(log).toContain("Add hello file");
  }, 60000);

  it("fails when done_when criteria cannot be met (verify step without argv)", async () => {
    const repo2 = makeRepo();
    const bad = PIPELINE.replace(
      'argv = ["node", "-e", "process.exit(0)"]\n',
      "",
    );
    const p2 = join(repo2, "pipeline.toml");
    writeFileSync(p2, bad);
    const result = await runTaskEntry(
      "Add hello file",
      repo2,
      { ...DEFAULT_RUN_CONFIG, maxIterations: 1 },
      {
        configPath: p2,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("FAILED");
    expect(result.testReport?.incomplete).toBe(true);
  }, 60000);
});

function fakeSession(
  req: SessionRequest,
  fn: (text: string, call: number) => string,
): SessionLike {
  return sessionFromScript(req, fn);
}

describe("live agent event enrichment", () => {
  it("attaches tool/text details, coalesces deltas into progress, and tracks the current step", async () => {
    const repo = makeRepo();
    const pipeline = `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`;
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, pipeline);
    const storePath = `${repo}-store.db`;
    const events: RunEvent[] = [];
    let markerDuringStep: string | null = null;
    const { factory } = scriptedFactory(() => ({
      tools: [
        {
          name: "edit",
          args: { path: "hello.txt" },
          result: "ok",
          durationMs: 12,
        },
      ],
      deltas: ["abc", "abc", "abc"],
      writes: { "hello.txt": "hello\n" },
      usage: { input: 1, output: 1 },
      text: json({ summary: "wrote it", changed_files: ["hello.txt"] }),
    }));
    const probe = new RunStore(storePath);
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG, maxIterations: 1 },
      {
        configPath: cfgPath,
        sessionFactory: factory,
        storePath,
        onEvent: (e) => {
          events.push(e);
          if (e.kind === "step_started") {
            const last = probe.lastStepEvent(e.runId);
            markerDuringStep = last ? last.kind : null;
          }
        },
      },
    );
    probe.close();
    expect(result.outcome).toBe("DONE");
    // step_started is the latest lifecycle marker even with many agent rows after it
    expect(markerDuringStep).toBe("step_started");
    const toolStart = events.find(
      (e) =>
        e.kind === "agent_event" && e.data?.event === "tool_execution_start",
    );
    expect(toolStart?.data?.tool).toBe("edit");
    expect(toolStart?.data?.args).toBe("hello.txt");
    const toolEnd = events.find(
      (e) => e.kind === "agent_event" && e.data?.event === "tool_execution_end",
    );
    expect(toolEnd?.data?.is_error).toBe(false);
    expect(toolEnd?.data?.duration_ms).toBe(12);
    const assistant = events.find(
      (e) =>
        e.kind === "agent_event" &&
        e.data?.event === "message_end" &&
        e.data?.text,
    );
    expect(String(assistant?.data?.text)).toContain("wrote it");
    const progress = events.filter((e) => e.kind === "progress");
    expect(progress.length).toBeGreaterThan(0);
    expect(String(progress[0].data?.text)).toContain("abc");
  }, 60000);
});

describe("routing regressions", () => {
  it("explicit task_kind wins over planner/heuristic kind in `when` before plan", async () => {
    const repo = makeRepo();
    const pipeline = `
[[steps]]
name = "plan"
uses = "agent.planner"
phase = "plan"

[[steps]]
name = "mark"
uses = "command"
phase = "implement"
argv = ["node", "--input-type=module", "-e", "import {writeFileSync} from 'node:fs'; writeFileSync('marker.txt','x')"]
when = 'kind == "bugfix"'

[done_when]
plan = true
tests_passed = false
approved = false
committed = false
`;
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, pipeline);
    const factory: SessionFactory = async (req) =>
      fakeSession(req, () =>
        JSON.stringify({
          summary: "p",
          kind: "bugfix",
          steps: [],
          files_to_touch: [],
          verify_plan: [],
        }),
      );
    // Task text heuristically classifies as bugfix and the planner says bugfix,
    // but the operator forced "feature" (the `when` gate is evaluated pre-plan too).
    const result = await runTaskEntry(
      "Fix the crash",
      repo,
      { ...DEFAULT_RUN_CONFIG, taskKind: "feature" },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(existsSync(join(repo, "marker.txt"))).toBe(false);
  }, 60000);

  it("retry_from prefers the exact step name over an earlier step with the same phase", async () => {
    const repo = makeRepo();
    const outsideLog = `${repo}-setup.log`; // outside the repo so git status stays clean
    const pipeline = `
[[steps]]
name = "setup"
uses = "command"
phase = "implement"
argv = ["node", "--input-type=module", "-e", "import {appendFileSync} from 'node:fs'; appendFileSync('${outsideLog}','x')"]

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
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
    // Clean tree required: the fake coder's first call changes nothing, and
    // the orchestrator treats "no git changes" as coder failure.
    spawnSync("git", ["add", "-A"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
    const factory: SessionFactory = async (req) =>
      fakeSession(req, (_t, call) => {
        if (call === 1) return "not json at all"; // coder fails: no changes, unparseable
        writeFileSync(join(req.cwd, "hello.txt"), "hello\n");
        return JSON.stringify({ summary: "ok", changed_files: ["hello.txt"] });
      });
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG, maxIterations: 3 },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(result.iterations).toBe(1);
    // Retry must land back on "implement", not re-run the earlier same-phase "setup".
    expect(readFileSync(outsideLog, "utf8")).toBe("x");
  }, 60000);
});

describe("orchestrator paths", () => {
  const commitPipeline = (repo: string, pipeline: string): string => {
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, pipeline);
    spawnSync("git", ["add", "-A"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
    return cfgPath;
  };
  const ALL_FALSE = `
[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`;

  it("when=false step is skipped without consuming the step", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "mark"
uses = "command"
phase = "implement"
argv = ["node", "--input-type=module", "-e", "import {writeFileSync} from 'node:fs'; writeFileSync('marker.txt','x')"]
when = 'kind == "docs"'
${ALL_FALSE}`,
    );
    const factory: SessionFactory = async (req) => fakeSession(req, () => "{}");
    const events: string[] = [];
    const result = await runTaskEntry(
      "Fix the crash",
      repo,
      { ...DEFAULT_RUN_CONFIG, taskKind: "feature" },
      {
        configPath: cfgPath,
        sessionFactory: factory,
        onEvent: (e) => {
          if (e.kind === "step_skipped") events.push(e.step ?? "");
        },
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(events).toContain("mark");
    expect(existsSync(join(repo, "marker.txt"))).toBe(false);
  }, 60000);

  it("stall gate: identical failures escalate, approval resets the streak and retry succeeds", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
on_fail = "retry_step"
retry_from = "implement"
${ALL_FALSE}`,
    );
    const factory: SessionFactory = async (req) =>
      fakeSession(req, (_t, call) => {
        if (call <= 3) return "not json"; // identical failure: no changes, unparseable
        writeFileSync(join(req.cwd, "hello.txt"), "hello\n");
        return JSON.stringify({ summary: "ok", changed_files: ["hello.txt"] });
      });
    const gateKinds: string[] = [];
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG, maxIterations: 5, stallGateAfter: 2 },
      {
        configPath: cfgPath,
        sessionFactory: factory,
        humanGate: async (req) => {
          gateKinds.push(req.kind);
          return { decision: "approve", text: "keep trying" };
        },
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(gateKinds).toEqual(["stall"]);
    expect(result.warnings.some((w) => w.includes("stall gate"))).toBe(true);
  }, 60000);

  it("token budget: crossing max_tokens between steps fails the run", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
${ALL_FALSE}`,
    );
    const { factory } = scriptedFactory(() => ({
      writes: { "hello.txt": "hello\n" },
      usage: { input: 100, output: 50 },
      text: json({ summary: "ok", changed_files: ["hello.txt"] }),
    }));
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG, maxTokens: 10 },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("FAILED");
    expect(result.error).toContain("token budget exceeded");
  }, 60000);

  it("worktree mode: commits on the task branch in an isolated worktree, workspace restored", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "integrate"
uses = "integrate"
phase = "integrate"

[done_when]
plan = false
tests_passed = false
approved = false
committed = true
`,
    );
    const factory: SessionFactory = async (req) =>
      fakeSession(req, () => {
        writeFileSync(join(req.cwd, "hello.txt"), "hello\n");
        return JSON.stringify({ summary: "ok", changed_files: ["hello.txt"] });
      });
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG, worktree: true },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(result.integration.branch).toMatch(/^agent\//);
    expect(
      spawnSync("git", ["show", `${result.integration.branch}:hello.txt`], {
        cwd: repo,
        encoding: "utf8",
      }).stdout,
    ).toContain("hello");
    expect(
      spawnSync("git", ["branch", "--show-current"], {
        cwd: repo,
        encoding: "utf8",
      }).stdout.trim(),
    ).toBe("main");
    expect(existsSync(join(repo, "hello.txt"))).toBe(false); // worktree removed, main untouched
    const worktrees = spawnSync("git", ["worktree", "list"], {
      cwd: repo,
      encoding: "utf8",
    })
      .stdout.trim()
      .split("\n");
    expect(worktrees).toHaveLength(1);
  }, 60000);

  it("gate on a step: reject fails naming the step, approve proceeds", async () => {
    const pipeline = `
[[steps]]
name = "consent"
uses = "command"
argv = ["true"]
gate = true

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
${ALL_FALSE}`;
    const factory: SessionFactory = async (req) =>
      fakeSession(req, () => {
        writeFileSync(join(req.cwd, "hello.txt"), "hello\n");
        return JSON.stringify({ summary: "ok", changed_files: ["hello.txt"] });
      });
    const repo1 = makeRepo();
    const cfg1 = commitPipeline(repo1, pipeline);
    const rejected = await runTaskEntry(
      "Add hello file",
      repo1,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfg1,
        sessionFactory: factory,
        humanGate: async () => ({ decision: "reject" }),
      },
    );
    expect(rejected.outcome).toBe("FAILED");
    expect(rejected.error).toContain("gate rejected at step 'consent'");
    expect(existsSync(join(repo1, "hello.txt"))).toBe(false);

    const repo2 = makeRepo();
    const cfg2 = commitPipeline(repo2, pipeline);
    const approved = await runTaskEntry(
      "Add hello file",
      repo2,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfg2,
        sessionFactory: factory,
        humanGate: async () => ({ decision: "approve", text: "go" }),
      },
    );
    expect(approved.outcome).toBe("DONE");
    expect(existsSync(join(repo2, "hello.txt"))).toBe(true);
  }, 60000);

  it("capture-tool outputs: planner/coder submit via capture instead of JSON text", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "plan"
uses = "agent.planner"
phase = "plan"

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[done_when]
plan = true
tests_passed = false
approved = false
committed = false
`,
    );
    const { factory } = scriptedFactory(({ role }) =>
      role === "planner"
        ? {
            capture: {
              summary: "captured plan",
              kind: "feature",
              steps: ["s1"],
              files_to_touch: ["hello.txt"],
              verify_plan: [],
            },
            text: "here is my plan (not json)",
          }
        : {
            capture: {
              summary: "captured changes",
              changed_files: ["hello.txt"],
            },
            writes: { "hello.txt": "hello\n" },
            text: "done, see submit_changes",
          },
    );
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(result.plan?.summary).toBe("captured plan");
    expect(existsSync(join(repo, "hello.txt"))).toBe(true);
  }, 60000);

  it("command step with verify=true counts as tests_passed for done_when", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "check"
uses = "command"
phase = "test"
argv = ["node", "-e", "process.exit(0)"]
verify = true

[done_when]
plan = false
tests_passed = true
approved = false
committed = false
`,
    );
    const factory: SessionFactory = async (req) => fakeSession(req, () => "{}");
    const result = await runTaskEntry(
      "Anything",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(result.testReport?.passed).toBe(true);
    expect(result.testReport?.command).toContain("process.exit(0)");
  }, 60000);

  it("unknown agent name fails loudly instead of fabricating a coder", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[steps]]
name = "mystery"
uses = "agent.nosuch"
phase = "implement"
${ALL_FALSE}`,
    );
    const factory: SessionFactory = async (req) => fakeSession(req, () => "{}");
    const result = await runTaskEntry(
      "Add hello file",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("FAILED");
    expect(result.error).toContain("unknown agent 'nosuch'");
  }, 60000);

  it("custom-named agent with capture_as=changes writes and completes", async () => {
    const repo = makeRepo();
    const cfgPath = commitPipeline(
      repo,
      `
[[agents]]
name = "docs-writer"
capture_as = "changes"
brief = "task"
tools = ["read", "write"]

[[steps]]
name = "write-docs"
uses = "agent.docs-writer"
phase = "implement"
${ALL_FALSE}`,
    );
    const { factory, started } = scriptedFactory(() => ({
      writes: { "NOTES.md": "notes\n" },
      capture: { summary: "docs", changed_files: ["NOTES.md"] },
      text: "done",
    }));
    const result = await runTaskEntry(
      "Write notes",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(existsSync(join(repo, "NOTES.md"))).toBe(true);
    expect(started[0].req.role).toBe("docs-writer");
  }, 60000);

  it("risk_floor=false lets a reviewer approve a test-config change", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "jest.config.js"), "module.exports = {};\n");
    const cfgPath = commitPipeline(
      repo,
      `
[[agents]]
name = "auditor"
capture_as = "review"
brief = "task"
include_diff = true
risk_floor = false
tools = ["read"]

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "review"
uses = "agent.auditor"
phase = "review"

[done_when]
plan = false
tests_passed = false
approved = true
committed = false
`,
    );
    const { factory } = scriptedFactory(({ role }) =>
      role === "auditor"
        ? {
            capture: {
              approved: true,
              comments: "config change is intentional",
              requested_changes: [],
              risk: "low",
              risk_reason: "",
            },
            text: "approved",
          }
        : {
            writes: {
              "jest.config.js": "module.exports = { verbose: true };\n",
            },
            capture: {
              summary: "tweak config",
              changed_files: ["jest.config.js"],
            },
            text: "done",
          },
    );
    const result = await runTaskEntry(
      "Tweak jest config",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(result.review?.approved).toBe(true);
    expect(result.review?.riskSignals).toEqual([]);
  }, 60000);
});
