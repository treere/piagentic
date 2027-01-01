import {
  existsSync,
  readdirSync,
  readFileSync,
  readFileSync as rf,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";

interface McpServerDef {
  command?: string;
  args?: string[];
  url?: string;
  tools?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  cwd?: string;
  description?: string;
}
type CaptureAs = "plan" | "changes" | "review" | "none";

export interface AgentDef {
  name: string;
  purpose: string;
  systemPrompt: string;
  tools: string[];
  model: string | null;
  skills: string[];
  mcp: string[];
  writeTools: boolean | null;
  reasoningEffort: string;
  captureAs: CaptureAs;
  brief: "full" | "task";
  includeDiff: boolean;
  riskFloor: boolean;
  buildContext: boolean;
}
export interface StepDef {
  name: string;
  uses: string; // "command" | "agent.<name>"
  argv: string[];
  onFail: "abort" | "retry_step";
  retryFrom: string;
  retry: number | null;
  verify: boolean;
  model: string | null;
  when: string;
  gate: boolean;
  gatePrompt: string;
  gateTimeout: number; // seconds, 0 = wait indefinitely
  gateOnTimeout: "abort" | "approve";
  gateReviseFrom: string;
}
interface DoneWhen {
  plan: boolean;
  testsPassed: boolean;
  approved: boolean;
  committed: boolean;
}
type SkillsMode = "inline" | "native" | "off";

interface ProjectConfig {
  worktreeSupported: boolean;
  worktreeDefault: boolean;
  commitToBase: boolean;
  cleanupOnFailure: boolean;
  pauseQueueOnFailure: boolean;
  onFailure: string[];
  baseBranch: string;
  autoMergeBelow: string; // off|low|medium|high
  coderCheck: string[];
  coderWriteTools: boolean;
  reasoningEffort: string;
  skillsMode: SkillsMode;
  ambientSkills: boolean;
}
export interface PipelineConfig {
  baseDir: string | null;
  agents: AgentDef[];
  steps: StepDef[];
  doneWhen: DoneWhen;
  project: ProjectConfig;
  mcpServers: Record<string, McpServerDef>;
  source: string;
  warnings: string[];
}

const DEFAULT_AGENT_SYSTEM_PROMPTS: Record<string, string> = {
  planner: "You are a senior planner. Respond with a concise engineering plan.",
  coder: "You are a senior engineer. Make the smallest complete code change.",
  reviewer:
    "You are a strict reviewer. Approve only verified, minimal changes.",
  integrator:
    "You are a careful release engineer. Commit cleanly or fail loudly.",
};

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** Tolerant coercions: wrong-typed TOML values fall back to defaults. */
const zStr = (d = "") => z.string().catch(d);
const zBool = (d: boolean) => z.boolean().catch(d);
const zStrArr = z
  .array(z.unknown())
  .catch([])
  .transform((a) => a.filter((x): x is string => typeof x === "string"));

const agentSchema = z.object({
  name: zStr(),
  purpose: zStr(),
  system_prompt: zStr(),
  system_prompt_file: zStr(),
  tools: zStrArr,
  model: zStr(),
  skills: zStrArr,
  mcp: zStrArr,
  write_tools: z.union([z.boolean(), z.undefined()]).catch(undefined),
  reasoning_effort: zStr(),
  capture_as: zStr(),
  brief: z.union([z.string(), z.undefined()]).catch(undefined),
  include_diff: z.union([z.boolean(), z.undefined()]).catch(undefined),
  risk_floor: z.union([z.boolean(), z.undefined()]).catch(undefined),
  build_context: z.union([z.boolean(), z.undefined()]).catch(undefined),
});

const stepSchema = z.object({
  name: zStr(),
  uses: zStr("command"),
  argv: zStrArr,
  on_fail: zStr("abort"),
  retry_from: zStr(),
  retry: z.union([z.number(), z.null()]).catch(null),
  verify: zBool(false),
  model: zStr(),
  when: zStr(),
  gate: zBool(false),
  gate_prompt: zStr(),
  gate_timeout: z.number().catch(0),
  gate_on_timeout: zStr("abort"),
  gate_revise_from: zStr(),
});

const doneWhenSchema = z.object({
  plan: zBool(true),
  tests_passed: zBool(true),
  approved: zBool(true),
  committed: zBool(true),
});

const projectSchema = z.object({
  worktree_supported: zBool(true),
  worktree_default: zBool(false),
  commit_to_base: zBool(false),
  cleanup_on_failure: zBool(false),
  pause_queue_on_failure: zBool(false),
  on_failure: zStrArr,
  base_branch: zStr(),
  auto_merge_below: zStr("off"),
  coder_check: zStrArr,
  coder_write_tools: zBool(true),
  reasoning_effort: zStr(),
  skills_mode: zStr("inline"),
  ambient_skills: zBool(false),
});

const zStrRecord = z
  .record(z.string(), z.unknown())
  .transform((rec) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec))
      if (typeof v === "string") out[k] = v;
    return Object.keys(out).length ? out : undefined;
  })
  .catch(undefined);
const zOptStr = zStr().transform((v) => v || undefined);
const mcpServerSchema = z.object({
  command: zOptStr,
  args: zStrArr,
  url: zOptStr,
  tools: zStrArr,
  env: zStrRecord,
  headers: zStrRecord,
  cwd: zOptStr,
  description: zOptStr,
});

function inlineFile(baseDir: string | null, ref: string): string {
  if (!baseDir || !ref) return "";
  const p = resolve(baseDir, ref);
  return existsSync(p) ? rf(p, "utf8") : "";
}

export function parsePipeline(
  text: string,
  source: string,
  baseDir: string | null = null,
): PipelineConfig {
  let raw: Record<string, unknown>;
  try {
    raw = parseToml(text) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`invalid TOML in ${source}: ${(e as Error).message}`);
  }

  const pr = projectSchema.parse(record(raw.project));
  if (
    pr.skills_mode !== "inline" &&
    pr.skills_mode !== "native" &&
    pr.skills_mode !== "off"
  )
    throw new Error(
      `invalid skills_mode '${pr.skills_mode}' (allowed: inline, native, off)`,
    );
  const skillsMode = pr.skills_mode as SkillsMode;
  const project: ProjectConfig = {
    worktreeSupported: pr.worktree_supported,
    worktreeDefault: pr.worktree_default,
    commitToBase: pr.commit_to_base,
    cleanupOnFailure: pr.cleanup_on_failure,
    pauseQueueOnFailure: pr.pause_queue_on_failure,
    onFailure: pr.on_failure,
    baseBranch: pr.base_branch,
    autoMergeBelow: pr.auto_merge_below,
    coderCheck: pr.coder_check,
    coderWriteTools: pr.coder_write_tools,
    reasoningEffort: pr.reasoning_effort,
    skillsMode,
    ambientSkills: pr.ambient_skills,
  };
  if (project.commitToBase) project.worktreeDefault = false;

  const agents: AgentDef[] = (Array.isArray(raw.agents) ? raw.agents : []).map(
    (a) => {
      const r = agentSchema.parse(record(a));
      const captureAsRaw = r.capture_as;
      if (
        captureAsRaw !== "plan" &&
        captureAsRaw !== "changes" &&
        captureAsRaw !== "review" &&
        captureAsRaw !== "none"
      )
        throw new Error(
          `agent '${r.name}' must declare capture_as (plan|changes|review|none), got '${captureAsRaw}'`,
        );
      const captureAs = captureAsRaw as CaptureAs;
      const briefRaw = r.brief ?? (captureAs === "changes" ? "full" : "task");
      if (briefRaw !== "full" && briefRaw !== "task")
        throw new Error(
          `agent '${r.name}' has invalid brief '${briefRaw}' (allowed: full, task)`,
        );
      let prompt = r.system_prompt;
      if (r.system_prompt_file)
        prompt = inlineFile(baseDir, r.system_prompt_file) || prompt;
      const skillDocs: string[] = [];
      if (skillsMode !== "off") {
        for (const s of r.skills) {
          if (baseDir) {
            const p = resolve(baseDir, "skills", s, "SKILL.md");
            if (!existsSync(p))
              throw new Error(`skill '${s}' not found at ${p}`);
            if (skillsMode === "inline")
              skillDocs.push(`## Skill: ${s}\n${rf(p, "utf8")}`);
          }
        }
      }
      if (skillDocs.length) prompt = `${prompt}\n\n${skillDocs.join("\n\n")}`;
      return {
        name: r.name,
        purpose: r.purpose,
        systemPrompt: prompt || (DEFAULT_AGENT_SYSTEM_PROMPTS[r.name] ?? ""),
        tools: r.tools,
        model: r.model || null,
        skills: r.skills,
        mcp: r.mcp,
        writeTools: r.write_tools ?? null,
        reasoningEffort: r.reasoning_effort,
        captureAs,
        brief: briefRaw as "full" | "task",
        includeDiff: r.include_diff ?? captureAs === "review",
        riskFloor: r.risk_floor ?? captureAs === "review",
        buildContext: r.build_context ?? captureAs === "plan",
      };
    },
  );
  for (const a of agents)
    if (!a.name) throw new Error(`agent without name in ${source}`);

  const steps: StepDef[] = (Array.isArray(raw.steps) ? raw.steps : []).map(
    (s) => {
      const r = stepSchema.parse(record(s));
      if (
        r.gate_on_timeout &&
        r.gate_on_timeout !== "abort" &&
        r.gate_on_timeout !== "approve"
      )
        throw new Error(
          `invalid gate_on_timeout '${r.gate_on_timeout}' in step '${r.name}': expected abort|approve`,
        );
      return {
        name: r.name,
        uses: r.uses,
        argv: r.argv,
        onFail: r.on_fail === "retry_step" ? "retry_step" : "abort",
        retryFrom: r.retry_from,
        retry: r.retry,
        verify: r.verify,
        model: r.model || null,
        when: r.when,
        gate: r.gate,
        gatePrompt: r.gate_prompt,
        gateTimeout: r.gate_timeout,
        gateOnTimeout: r.gate_on_timeout === "approve" ? "approve" : "abort",
        gateReviseFrom: r.gate_revise_from,
      } as StepDef;
    },
  );
  for (const s of steps)
    if (!s.name) throw new Error(`step without name in ${source}`);
  for (const s of steps) {
    if (s.gateTimeout < 0)
      throw new Error(`invalid gate_timeout in step '${s.name}': must be >= 0`);
    if (s.gateReviseFrom && !steps.some((x) => x.name === s.gateReviseFrom)) {
      throw new Error(
        `invalid gate_revise_from in step '${s.name}': no step named '${s.gateReviseFrom}'`,
      );
    }
  }
  for (const s of steps) {
    if (!s.when) continue;
    try {
      validateWhen(s.when);
    } catch (e) {
      throw new Error(
        `invalid when in step '${s.name}': ${(e as Error).message} (expression: '${s.when}')`,
      );
    }
  }

  const dw = doneWhenSchema.parse(record(raw.done_when));
  const doneWhen: DoneWhen = {
    plan: dw.plan,
    testsPassed: dw.tests_passed,
    approved: dw.approved,
    committed: dw.committed,
  };

  const mcpServers: Record<string, McpServerDef> = {};
  for (const [k, v] of Object.entries(record(record(raw.mcp).servers)))
    mcpServers[k] = mcpServerSchema.parse(record(v));

  return {
    baseDir,
    agents,
    steps,
    doneWhen,
    project,
    mcpServers,
    source,
    warnings: [],
  };
}

export function minimalPipelineText(): string {
  return `# piagentic pipeline (auto-discovered from .piagentic/pipeline.toml)
# Implicit agents planner/coder/reviewer are used unless overridden below.
# Declare your verification here: a command step with verify = true and your test argv.

[[steps]]
name = "plan"
uses = "agent.planner"
on_fail = "retry_step"
retry_from = "plan"

[[steps]]
name = "implement"
uses = "agent.coder"
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "test"
uses = "command"
verify = true
argv = ["npm", "test"]
# on_fail = "retry_step"
# retry_from = "implement"

[[steps]]
name = "review"
uses = "agent.reviewer"
on_fail = "retry_step"
retry_from = "implement"

[[steps]]
name = "integrate"
uses = "integrate"

[done_when]
plan = true
tests_passed = true
approved = true
committed = true
`;
}

/** Canonical resolved-pipeline summary shared by the HTTP config endpoint and the CLI. */
export function summarizePipeline(p: PipelineConfig) {
  return {
    agents: p.agents.map((a) => ({
      name: a.name,
      capture_as: a.captureAs,
      model: a.model,
      tools: a.tools,
    })),
    steps: p.steps.map((s) => ({
      name: s.name,
      uses: s.uses,
      argv: s.argv,
      on_fail: s.onFail,
      retry_from: s.retryFrom,
      verify: s.verify,
      model: s.model,
      gate: s.gate,
      when: s.when || undefined,
    })),
    done_when: {
      plan: p.doneWhen.plan,
      tests_passed: p.doneWhen.testsPassed,
      approved: p.doneWhen.approved,
      committed: p.doneWhen.committed,
    },
    project: {
      worktree_supported: p.project.worktreeSupported,
      worktree_default: p.project.worktreeDefault,
      commit_to_base: p.project.commitToBase,
      cleanup_on_failure: p.project.cleanupOnFailure,
      pause_queue_on_failure: p.project.pauseQueueOnFailure,
      on_failure: p.project.onFailure,
      base_branch: p.project.baseBranch,
      auto_merge_below: p.project.autoMergeBelow,
      coder_check: p.project.coderCheck,
      coder_write_tools: p.project.coderWriteTools,
      reasoning_effort: p.project.reasoningEffort,
      skills_mode: p.project.skillsMode,
      ambient_skills: p.project.ambientSkills,
    },
    mcp_servers: p.mcpServers,
  };
}

export function defaultPipelineText(): string {
  const here = dirname(new URL(import.meta.url).pathname);
  const candidates = [
    join(here, "default_pipeline.toml"),
    join(here, "..", "src", "default_pipeline.toml"),
  ];
  for (const c of candidates) if (existsSync(c)) return readFileSync(c, "utf8");
  throw new Error("default_pipeline.toml not found next to config module");
}

export function defaultPipeline(): PipelineConfig {
  return parsePipeline(defaultPipelineText(), "default");
}

/** Configuration directory holding `pipeline.toml` and named pipelines. */
export const CONFIG_DIR = ".piagentic";
/** Single-file project config at the workspace root. */
export const CONFIG_FILE = ".piagentic.toml";

export function listNamedPipelines(workspaceDir: string): string[] {
  const dirs = [join(workspaceDir, CONFIG_DIR, "pipelines")];
  const names = new Set<string>();
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d))
      if (f.endsWith(".toml")) names.add(f.replace(/\.toml$/, ""));
  }
  return [...names].sort();
}

/** Resolve pipeline for a workspace. Precedence: explicit path > named pipeline > .piagentic/pipeline.toml > .piagentic.toml > built-in default. */
export function resolvePipeline(
  workspaceDir: string,
  explicitPath?: string | null,
  pipelineName?: string,
): PipelineConfig {
  const ws = resolve(workspaceDir);
  if (explicitPath) {
    const p = resolve(explicitPath);
    if (!existsSync(p)) throw new Error(`pipeline config not found: ${p}`);
    const cfg = parsePipeline(
      readFileSync(p, "utf8"),
      `explicit:${p}`,
      dirname(p),
    );
    cfg.source = `explicit:${p}`;
    return cfg;
  }
  if (pipelineName) {
    const candidates = [
      join(ws, CONFIG_DIR, "pipelines", `${pipelineName}.toml`),
    ];
    const named = candidates.find((c) => existsSync(c));
    if (!named)
      throw new Error(
        `named pipeline '${pipelineName}' not found (looked in ${candidates.join(", ")})`,
      );
    const cfg = parsePipeline(
      readFileSync(named, "utf8"),
      `named:${named}`,
      dirname(named),
    );
    cfg.source = `named:${named}`;
    return cfg;
  }
  // the config directory wins over the single-file config
  for (const dir of [CONFIG_DIR]) {
    const dirPipeline = join(ws, dir, "pipeline.toml");
    if (existsSync(dirPipeline)) {
      const cfg = parsePipeline(
        readFileSync(dirPipeline, "utf8"),
        `project:${dirPipeline}`,
        join(ws, dir),
      );
      cfg.source = `project:${dirPipeline}`;
      return cfg;
    }
  }
  for (const name of [CONFIG_FILE]) {
    const flat = join(ws, name);
    if (existsSync(flat)) {
      const cfg = parsePipeline(
        readFileSync(flat, "utf8"),
        `project:${flat}`,
        ws,
      );
      cfg.source = `project:${flat}`;
      return cfg;
    }
  }
  const cfg = defaultPipeline();
  cfg.source = "default";
  return cfg;
}

const WHEN_KIND_VALUES = ["bugfix", "feature", "refactor", "docs", "chore"];
const WHEN_RISK_VALUES = ["low", "medium", "high", "unknown"];
const WHEN_PART_RE = /^(kind|risk)\s*(==|!=|<=|>=|<|>)\s*["']?([a-z_]+)["']?$/;

/** Validate a `when` expression at config load: malformed expressions, unknown
 * kind/risk literals, and ordering operators on `kind` are load errors. */
export function validateWhen(expr: string): void {
  if (!expr.trim()) return;
  for (const part of expr.split("&&")) {
    const t = part.trim();
    const m = t.match(WHEN_PART_RE);
    if (!m) throw new Error(`malformed when condition '${t}'`);
    const [, field, op, val] = m;
    if (field === "kind") {
      if (op !== "==" && op !== "!=")
        throw new Error(
          `operator '${op}' is not supported for kind (use == or !=)`,
        );
      if (!WHEN_KIND_VALUES.includes(val))
        throw new Error(`unknown kind '${val}'`);
    } else if (!WHEN_RISK_VALUES.includes(val)) {
      throw new Error(`unknown risk '${val}'`);
    }
  }
}

/** Tiny `when` evaluator: supports `kind == x`, `risk < y`, combined with &&. Unknown exprs evaluate true. */
export function evalWhen(expr: string, kind: string, risk: string): boolean {
  if (!expr.trim()) return true;
  const order: Record<string, number> = {
    low: 0,
    medium: 1,
    high: 2,
    unknown: -1,
  };
  return expr.split("&&").every((part) => {
    const m = part.trim().match(WHEN_PART_RE);
    if (!m) return true;
    const [, field, op, val] = m;
    const left = field === "kind" ? kind : risk;
    const cmp = (order[left] ?? -1) - (order[val] ?? -1);
    const eq = left === val;
    switch (op) {
      case "==":
        return eq;
      case "!=":
        return !eq;
      case "<":
        return cmp < 0;
      case "<=":
        return cmp <= 0;
      case ">":
        return cmp > 0;
      case ">=":
        return cmp >= 0;
      default:
        return true;
    }
  });
}

export function effectiveBaseBranch(
  requested: string,
  pipeline: PipelineConfig,
): string {
  return requested || pipeline.project.baseBranch || "";
}
export function effectiveWorktree(
  requested: boolean,
  pipeline: PipelineConfig,
): boolean {
  if (pipeline.project.commitToBase) return false;
  return requested || pipeline.project.worktreeDefault;
}
