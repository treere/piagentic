import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runTaskEntry } from "../src/api.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import type { SessionFactory, SessionLike } from "../src/agent-session.js";

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-repo-"));
  const g = (...a: string[]) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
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
uses = "agent.tester"
phase = "test"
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
uses = "agent.integrator"
phase = "integrate"

[done_when]
plan = true
tests_passed = true
approved = true
committed = true
`;

class FakeSession implements SessionLike {
  private text = "";
  constructor(private role: string, private cwd: string, private state: { coderCalls: number; reviewerCalls: number }) {}
  async prompt(_t: string): Promise<void> {
    if (this.role === "planner") {
      this.text = JSON.stringify({ summary: "add hello", kind: "feature", steps: ["write file"], files_to_touch: ["hello.txt"], verify_plan: ["node -e ok"] });
    } else if (this.role === "coder") {
      this.state.coderCalls++;
      writeFileSync(join(this.cwd, "hello.txt"), this.state.coderCalls === 1 ? "bad\n" : "hello\n");
      this.text = JSON.stringify({ summary: "wrote hello", changed_files: ["hello.txt"] });
    } else if (this.role === "reviewer") {
      this.state.reviewerCalls++;
      const content = readFileSync(join(this.cwd, "hello.txt"), "utf8");
      this.text = content.includes("hello")
        ? JSON.stringify({ approved: true, comments: "looks good", requested_changes: [], risk: "low", risk_reason: "" })
        : JSON.stringify({ approved: false, comments: "content is wrong", requested_changes: ["write hello"], risk: "low", risk_reason: "" });
    }
  }
  lastText(): string { return this.text; }
  usage() { return { input: 10, output: 5 }; }
  dispose(): void {}
  abort(): void {}
}

describe("automatic software factory (fake Pi sessions)", () => {
  let repo: string;
  let cfgPath: string;
  const state = { coderCalls: 0, reviewerCalls: 0 };
  const factory: SessionFactory = async (req) => new FakeSession(req.role, req.cwd, state);

  beforeAll(() => {
    repo = makeRepo();
    cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, PIPELINE);
  });

  it("runs plan→implement→test→review→integrate with retry and commits on a task branch", async () => {
    const result = await runTaskEntry("Add hello file", repo, { ...DEFAULT_RUN_CONFIG, maxIterations: 3 }, {
      configPath: cfgPath, sessionFactory: factory,
    });
    expect(result.outcome).toBe("DONE");
    expect(result.plan?.summary).toBe("add hello");
    expect(result.iterations).toBeGreaterThanOrEqual(1); // reviewer rejected first attempt
    expect(state.coderCalls).toBeGreaterThanOrEqual(2);
    expect(result.integration.committed).toBe(true);
    expect(result.integration.branch).toMatch(/^agent\//);
    expect(result.integration.commit).toBeTruthy();
    expect(existsSync(join(repo, "hello.txt"))).toBe(true);
    expect(readFileSync(join(repo, "hello.txt"), "utf8")).toContain("hello");
    const log = spawnSync("git", ["log", "--oneline", "-3"], { cwd: repo, encoding: "utf8" }).stdout;
    expect(log).toContain("Add hello file");
  }, 60000);

  it("fails when done_when criteria cannot be met (tester without argv)", async () => {
    const repo2 = makeRepo();
    const bad = PIPELINE.replace('argv = ["node", "-e", "process.exit(0)"]\n', "");
    const p2 = join(repo2, "pipeline.toml");
    writeFileSync(p2, bad);
    const result = await runTaskEntry("Add hello file", repo2, { ...DEFAULT_RUN_CONFIG, maxIterations: 1 }, {
      configPath: p2, sessionFactory: factory,
    });
    expect(result.outcome).toBe("FAILED");
    expect(result.testReport?.incomplete).toBe(true);
  }, 60000);
});
