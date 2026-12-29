import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePipeline, defaultPipeline, resolvePipeline, evalWhen } from "../src/config.js";

describe("pipeline config", () => {
  it("parses agents/steps/done_when/project from agentic TOML schema", () => {
    const cfg = parsePipeline(`
[[agents]]
name = "coder"
role = "coder"
model = "anthropic/claude-sonnet-4-5"
tools = ["read", "write"]

[[steps]]
name = "test"
uses = "agent.tester"
phase = "test"
argv = ["pytest", "-q"]
on_fail = "retry_step"
retry_from = "implement"
verify = true

[done_when]
plan = true
tests_passed = true
approved = false
committed = true

[project]
commit_to_base = true
base_branch = "main"
`, "test");
    expect(cfg.agents[0].model).toBe("anthropic/claude-sonnet-4-5");
    expect(cfg.steps[0].onFail).toBe("retry_step");
    expect(cfg.steps[0].retryFrom).toBe("implement");
    expect(cfg.steps[0].verify).toBe(true);
    expect(cfg.doneWhen.approved).toBe(false);
    expect(cfg.project.commitToBase).toBe(true);
    expect(cfg.project.baseBranch).toBe("main");
  });

  it("built-in default pipeline has the 5 phases", () => {
    const cfg = defaultPipeline();
    expect(cfg.steps.map((s) => s.name)).toEqual(["plan", "implement", "test", "review", "integrate"]);
    expect(cfg.doneWhen).toEqual({ plan: true, testsPassed: true, approved: true, committed: true });
  });

  it("resolves workspace devswarm.toml automatically", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg-"));
    writeFileSync(join(dir, "devswarm.toml"), `[[steps]]\nname = "only"\nuses = "command"\nargv = ["true"]\n`);
    const cfg = resolvePipeline(dir);
    expect(cfg.source).toContain("devswarm.toml");
    expect(cfg.steps).toHaveLength(1);
  });

  it(".devswarm/pipeline.toml wins over devswarm.toml", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg2-"));
    writeFileSync(join(dir, "devswarm.toml"), `[[steps]]\nname = "flat"\nuses = "command"\nargv = ["true"]\n`);
    mkdirSync(join(dir, ".devswarm"));
    writeFileSync(join(dir, ".devswarm", "pipeline.toml"), `[[steps]]\nname = "nested"\nuses = "command"\nargv = ["true"]\n`);
    const cfg = resolvePipeline(dir);
    expect(cfg.steps[0].name).toBe("nested");
  });

  it("rejects invalid TOML", () => {
    expect(() => parsePipeline("this is = = not toml [[[", "bad")).toThrow();
  });

  it("evaluates quoted when expressions against kind", () => {
    expect(evalWhen('kind != "chore"', "feature", "unknown")).toBe(true);
    expect(evalWhen('kind != "chore"', "chore", "unknown")).toBe(false);
    expect(evalWhen('kind == "chore"', "chore", "unknown")).toBe(true);
  });
});
