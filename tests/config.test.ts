import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultPipeline,
  evalWhen,
  parsePipeline,
  resolvePipeline,
  validateWhen,
} from "../src/config.js";

describe("pipeline config", () => {
  it("parses agents/steps/done_when/project from agentic TOML schema", () => {
    const cfg = parsePipeline(
      `
[[agents]]
name = "coder"
capture_as = "changes"
model = "anthropic/claude-sonnet-4-5"
tools = ["read", "write"]

[[steps]]
name = "test"
uses = "command"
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
`,
      "test",
    );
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
    expect(cfg.steps.map((s) => s.name)).toEqual([
      "plan",
      "implement",
      "test",
      "review",
      "integrate",
    ]);
    expect(cfg.doneWhen).toEqual({
      plan: true,
      testsPassed: true,
      approved: true,
      committed: true,
    });
  });

  it("resolves workspace devswarm.toml automatically", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg-"));
    writeFileSync(
      join(dir, "devswarm.toml"),
      `[[steps]]\nname = "only"\nuses = "command"\nargv = ["true"]\n`,
    );
    const cfg = resolvePipeline(dir);
    expect(cfg.source).toContain("devswarm.toml");
    expect(cfg.steps).toHaveLength(1);
  });

  it(".devswarm/pipeline.toml wins over devswarm.toml", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg2-"));
    writeFileSync(
      join(dir, "devswarm.toml"),
      `[[steps]]\nname = "flat"\nuses = "command"\nargv = ["true"]\n`,
    );
    mkdirSync(join(dir, ".devswarm"));
    writeFileSync(
      join(dir, ".devswarm", "pipeline.toml"),
      `[[steps]]\nname = "nested"\nuses = "command"\nargv = ["true"]\n`,
    );
    const cfg = resolvePipeline(dir);
    expect(cfg.steps[0].name).toBe("nested");
  });

  it(".piagentic/pipeline.toml is auto-resolved", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg3-"));
    mkdirSync(join(dir, ".piagentic"));
    writeFileSync(
      join(dir, ".piagentic", "pipeline.toml"),
      `[[steps]]\nname = "nested"\nuses = "command"\nargv = ["true"]\n`,
    );
    const cfg = resolvePipeline(dir);
    expect(cfg.source).toContain(".piagentic/pipeline.toml");
    expect(cfg.steps[0].name).toBe("nested");
  });

  it(".piagentic/pipeline.toml wins over .devswarm/pipeline.toml and over .piagentic.toml", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg4-"));
    writeFileSync(
      join(dir, ".piagentic.toml"),
      `[[steps]]\nname = "flat"\nuses = "command"\nargv = ["true"]\n`,
    );
    mkdirSync(join(dir, ".devswarm"));
    writeFileSync(
      join(dir, ".devswarm", "pipeline.toml"),
      `[[steps]]\nname = "legacy"\nuses = "command"\nargv = ["true"]\n`,
    );
    mkdirSync(join(dir, ".piagentic"));
    writeFileSync(
      join(dir, ".piagentic", "pipeline.toml"),
      `[[steps]]\nname = "new"\nuses = "command"\nargv = ["true"]\n`,
    );
    const cfg = resolvePipeline(dir);
    expect(cfg.steps[0].name).toBe("new");
    expect(cfg.source).toContain(".piagentic/pipeline.toml");
  });

  it("resolves a workspace .piagentic.toml single-file config", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg5-"));
    writeFileSync(
      join(dir, ".piagentic.toml"),
      `[[steps]]\nname = "only"\nuses = "command"\nargv = ["true"]\n`,
    );
    const cfg = resolvePipeline(dir);
    expect(cfg.source).toContain(".piagentic.toml");
    expect(cfg.steps).toHaveLength(1);
  });

  it("named pipelines are found under .piagentic/pipelines", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg6-"));
    mkdirSync(join(dir, ".piagentic", "pipelines"), { recursive: true });
    writeFileSync(
      join(dir, ".piagentic", "pipelines", "fast.toml"),
      `[[steps]]\nname = "fast"\nuses = "command"\nargv = ["true"]\n`,
    );
    const cfg = resolvePipeline(dir, null, "fast");
    expect(cfg.steps[0].name).toBe("fast");
  });

  it("rejects invalid TOML", () => {
    expect(() => parsePipeline("this is = = not toml [[[", "bad")).toThrow();
  });

  it("validates when expressions at load: unknown literals and malformed conditions are errors", () => {
    const withWhen = (when: string) => () =>
      parsePipeline(
        `
[[steps]]
name = "routed"
uses = "command"
argv = ["true"]
when = '${when}'
`,
        "test",
      );
    expect(withWhen('kind == "bugfix"')).not.toThrow();
    expect(withWhen('kind == "bugffix"')).toThrow(/unknown kind 'bugffix'/);
    expect(withWhen('risk == "severe"')).toThrow(/unknown risk 'severe'/);
    expect(withWhen('risk == "unknown"')).not.toThrow();
    expect(withWhen('kind === "bugfix"')).toThrow(/malformed when condition/);
    expect(withWhen('kind < "feature"')).toThrow(/not supported for kind/);
    expect(withWhen('kind == "bugfix" && risk < high')).not.toThrow();
    expect(() => validateWhen('kind == "bugffix"')).toThrow(/bugffix/);
  });

  it("requires a valid capture_as at load", () => {
    const withCapture = (cap: string) => () =>
      parsePipeline(
        `
[[agents]]
name = "x"
capture_as = "${cap}"
[[steps]]
name = "s"
uses = "agent.x"
`,
        "test",
      );
    expect(withCapture("tester")).toThrow(/capture_as/);
    expect(withCapture("wizard")).toThrow(/capture_as/);
    expect(withCapture("changes")).not.toThrow();
    expect(withCapture("none")).not.toThrow();
    const missing = () =>
      parsePipeline(
        `
[[agents]]
name = "x"
[[steps]]
name = "s"
uses = "agent.x"
`,
        "test",
      );
    expect(missing).toThrow(/capture_as/);
  });

  it("evaluates quoted when expressions against kind", () => {
    expect(evalWhen('kind != "chore"', "feature", "unknown")).toBe(true);
    expect(evalWhen('kind != "chore"', "chore", "unknown")).toBe(false);
    expect(evalWhen('kind == "chore"', "chore", "unknown")).toBe(true);
  });

  it("parses and validates gate step fields", () => {
    const cfg = parsePipeline(
      `
[[steps]]
name = "author"
uses = "agent.coder"

[[steps]]
name = "implement"
uses = "agent.coder"
gate = true
gate_prompt = "Approve?"
gate_timeout = 3600
gate_on_timeout = "approve"
gate_revise_from = "author"
`,
      "test",
    );
    const impl = cfg.steps[1];
    expect(impl.gate).toBe(true);
    expect(impl.gatePrompt).toBe("Approve?");
    expect(impl.gateTimeout).toBe(3600);
    expect(impl.gateOnTimeout).toBe("approve");
    expect(impl.gateReviseFrom).toBe("author");
    expect(cfg.steps[0].gate).toBe(false);
    expect(cfg.steps[0].gateTimeout).toBe(0);

    const withGate = (extra: string) => () =>
      parsePipeline(
        `
[[steps]]
name = "implement"
uses = "agent.coder"
${extra}
`,
        "test",
      );
    expect(withGate("gate_timeout = -5")).toThrow(/gate_timeout/);
    expect(withGate('gate_on_timeout = "explode"')).toThrow(/gate_on_timeout/);
    expect(withGate('gate = true\ngate_revise_from = "nosuchstep"')).toThrow(
      /gate_revise_from.*nosuchstep/,
    );
  });

  it("inlines system_prompt_file and skills, and fails on a missing skill", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-cfg7-"));
    mkdirSync(join(dir, "agents"), { recursive: true });
    mkdirSync(join(dir, "skills", "mine"), { recursive: true });
    writeFileSync(join(dir, "agents", "coder.md"), "CUSTOM PROMPT");
    writeFileSync(join(dir, "skills", "mine", "SKILL.md"), "# Mine skill");
    const cfg = parsePipeline(
      `
[[agents]]
name = "coder"
capture_as = "changes"
system_prompt_file = "agents/coder.md"
skills = ["mine"]
[[steps]]
name = "x"
uses = "agent.coder"
`,
      "test",
      dir,
    );
    expect(cfg.agents[0].systemPrompt).toContain("CUSTOM PROMPT");
    expect(cfg.agents[0].systemPrompt).toContain("Mine skill");
    expect(() =>
      parsePipeline(
        `
[[agents]]
name = "coder"
capture_as = "changes"
skills = ["missing-skill"]
[[steps]]
name = "x"
uses = "agent.coder"
`,
        "test",
        dir,
      ),
    ).toThrow(/missing-skill/);
  });

  it("evalWhen handles risk ordering and combined conditions", () => {
    expect(evalWhen("risk < high", "feature", "low")).toBe(true);
    expect(evalWhen("risk < high", "feature", "high")).toBe(false);
    expect(
      evalWhen('kind == "bugfix" && risk == "unknown"', "bugfix", "unknown"),
    ).toBe(true);
    expect(
      evalWhen('kind == "bugfix" && risk == "unknown"', "bugfix", "low"),
    ).toBe(false);
    expect(evalWhen("", "feature", "low")).toBe(true);
  });
});
