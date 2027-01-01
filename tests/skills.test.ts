import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePipeline } from "../src/config.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import { makeRepo } from "./helpers/repo.js";
import { runViaExecutor } from "./helpers/run.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

const MARKER = "DEMO-SKILL-MARKER-42";

function configDirWithSkill(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-skills-"));
  mkdirSync(join(dir, "skills", "demo"), { recursive: true });
  writeFileSync(
    join(dir, "skills", "demo", "SKILL.md"),
    `# Demo\n\n${MARKER}\n`,
  );
  return dir;
}

const agentToml = (mode?: string) => `
[project]
${mode ? `skills_mode = "${mode}"\n` : ""}
[[agents]]
name = "coder"
capture_as = "changes"
skills = ["demo"]
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"
`;

describe("skills config", () => {
  it("defaults to inline mode with ambient off", () => {
    const cfg = parsePipeline(agentToml(), "test", configDirWithSkill());
    expect(cfg.project.skillsMode).toBe("inline");
    expect(cfg.project.ambientSkills).toBe(false);
    expect(cfg.agents[0].systemPrompt).toContain(MARKER);
  });

  it("native mode validates but does not inline", () => {
    const cfg = parsePipeline(
      agentToml("native"),
      "test",
      configDirWithSkill(),
    );
    expect(cfg.project.skillsMode).toBe("native");
    expect(cfg.agents[0].skills).toEqual(["demo"]);
    expect(cfg.agents[0].systemPrompt).not.toContain(MARKER);
  });

  it("off mode ignores declarations (missing skill tolerated, no inline)", () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "piagentic-skills-empty-"));
    const cfg = parsePipeline(agentToml("off"), "test", emptyDir);
    expect(cfg.project.skillsMode).toBe("off");
    expect(cfg.agents[0].systemPrompt).not.toContain(MARKER);
  });

  it("missing skill fails in inline and native modes", () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "piagentic-skills-empty-"));
    expect(() => parsePipeline(agentToml(), "test", emptyDir)).toThrow(
      /skill 'demo' not found/,
    );
    expect(() => parsePipeline(agentToml("native"), "test", emptyDir)).toThrow(
      /skill 'demo' not found/,
    );
  });

  it("invalid skills_mode is a load error", () => {
    expect(() =>
      parsePipeline(agentToml("teleport"), "test", configDirWithSkill()),
    ).toThrow(/skills_mode/);
  });

  it("ambient_skills parses true", () => {
    const cfg = parsePipeline(
      `[project]\nambient_skills = true\n[[steps]]\nname = "x"\nuses = "command"\nargv = ["true"]\n`,
      "test",
      configDirWithSkill(),
    );
    expect(cfg.project.ambientSkills).toBe(true);
  });
});

describe("skills wiring to sessions", () => {
  function makeSkillRepo(mode: string | null): {
    repo: string;
    cfgPath: string;
    skillDir: string;
  } {
    const repo = makeRepo();
    const cfgDir = join(repo, ".piagentic");
    mkdirSync(join(cfgDir, "skills", "demo"), { recursive: true });
    writeFileSync(
      join(cfgDir, "skills", "demo", "SKILL.md"),
      `# Demo\n\n${MARKER}\n`,
    );
    const cfgPath = join(cfgDir, "pipeline.toml");
    writeFileSync(
      cfgPath,
      `
[project]
${mode ? `skills_mode = "${mode}"\nambient_skills = true\n` : ""}
[[agents]]
name = "coder"
capture_as = "changes"
skills = ["demo"]

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`,
    );
    spawnSync("git", ["add", "-A"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "pipeline+skills"], { cwd: repo });
    return { repo, cfgPath, skillDir: join(cfgDir, "skills", "demo") };
  }

  const coderScript = () => ({
    writes: { "hello.txt": "hello\n" },
    text: json({ summary: "ok", changed_files: ["hello.txt"] }),
  });

  it("native mode: session request carries mode, ambient and skill paths, prompt stays clean", async () => {
    const { repo, cfgPath, skillDir } = makeSkillRepo("native");
    const scripted = scriptedFactory(coderScript);
    const result = await runViaExecutor(
      "Add hello",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: scripted.factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    const req = scripted.started[0].req;
    expect(req.skillsMode).toBe("native");
    expect(req.ambientSkills).toBe(true);
    expect(req.skillPaths).toEqual([resolve(skillDir)]);
    expect(req.systemPrompt).not.toContain(MARKER);
  }, 60000);

  it("inline mode (default): marker in system prompt, no skill paths", async () => {
    const { repo, cfgPath } = makeSkillRepo(null);
    const scripted = scriptedFactory(coderScript);
    const result = await runViaExecutor(
      "Add hello",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: scripted.factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    const req = scripted.started[0].req;
    expect(req.skillsMode).toBe("inline");
    expect(req.ambientSkills).toBe(false);
    expect(req.skillPaths).toEqual([]);
    expect(req.systemPrompt).toContain(MARKER);
  }, 60000);
});
