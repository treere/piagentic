import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { SessionFactory, SessionLike } from "./agent-session.js";
import {
  captureToolForRole,
  toMcpConfig,
  toolsForRole,
} from "./agent-session.js";
import {
  type AgentDef,
  effectiveBaseBranch,
  effectiveWorktree,
  evalWhen,
  type PipelineConfig,
  resolvePipeline,
  type StepDef,
} from "./config.js";
import * as git from "./git.js";
import type {
  CheckpointInfo,
  GateState,
  Plan,
  ResumeState,
  ReviewVerdict,
  RunConfig,
  RunResult,
} from "./models.js";
import { emptyResult, RISK_ORDER } from "./models.js";
import { cap, classifyTask, redactSecrets, tail } from "./util.js";
import {
  acquireWorkspaceLock,
  type WorkspaceLock,
  WorkspaceLockBusyError,
} from "./workspace-lock.js";

class WorkspaceBusyError extends Error {}
const busyWorkspaces = new Set<string>();

export interface RunEvent {
  runId: string;
  ts: string;
  kind: string;
  step?: string;
  phase?: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface GateRequest {
  runId: string;
  step: string;
  stepIndex: number;
  kind: "approval" | "stall";
  prompt: string;
  timeoutSec: number;
  timeoutPolicy: "abort" | "approve";
  reviseFrom: string | null;
}

export interface GateAnswer {
  decision: "approve" | "revise" | "reject";
  text?: string;
}

/** Returned by a HumanGateFn to suspend the run instead of answering now. */
export const SUSPEND_GATE = { suspended: true } as const;
type SuspendSignal = typeof SUSPEND_GATE;
type HumanGateFn = (req: GateRequest) => Promise<GateAnswer | SuspendSignal>;

export interface RunOptions {
  pipeline?: PipelineConfig;
  configPath?: string | null;
  sessionFactory: SessionFactory;
  signal?: AbortSignal;
  onEvent?: (e: RunEvent) => void;
  /** Non-blocking gate transport (service/executor). May return SUSPEND_GATE. */
  humanGate?: HumanGateFn;
  /** @deprecated legacy boolean approver; mapped onto humanGate. */
  approve?: (runId: string, stepName: string) => Promise<boolean>;
  env?: Record<string, string>;
  /** Resume a previously suspended run from its persisted state. */
  resume?: ResumeState;
}

interface Attempt {
  step: string;
  ok: boolean;
  error: string;
  outputTail: string;
}

const PHASE_BY_ROLE: Record<string, string> = {
  planner: "plan",
  coder: "implement",
  tester: "test",
  reviewer: "review",
  integrator: "integrate",
};

function emit(
  opts: RunOptions,
  result: RunResult,
  kind: string,
  message = "",
  step = "",
  phase = "",
  data?: Record<string, unknown>,
) {
  // Dashboard contract (agentic): every event carries a `data` object with
  // step/phase/message flattened into it, plus kind-specific extras.
  const flat: Record<string, unknown> = { ...(data ?? {}) };
  if (step) flat.step = flat.step ?? step;
  if (phase) flat.phase = flat.phase ?? phase;
  if (message) flat.message = flat.message ?? message;
  opts.onEvent?.({
    runId: result.runId,
    ts: new Date().toISOString(),
    kind,
    step,
    phase,
    message,
    data: flat,
  });
}

function oneLine(text: string, maxChars: number): string {
  return cap(String(text).replace(/\s+/g, " ").trim(), maxChars);
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((b) =>
      b && typeof b === "object" && (b as { type?: string }).type === "text"
        ? String((b as { text?: unknown }).text ?? "")
        : "",
    )
    .filter(Boolean)
    .join("\n");
}

function summarizeToolArgs(toolName: string, args: unknown): string {
  const a = (args && typeof args === "object" ? args : {}) as Record<
    string,
    unknown
  >;
  const pick = (k: string) =>
    typeof a[k] === "string" ? (a[k] as string) : "";
  if (toolName === "bash" || toolName === "shell" || toolName === "command")
    return oneLine(pick("command"), 160);
  if (toolName === "run_check")
    return oneLine(pick("name") || pick("argv") || JSON.stringify(a), 160);
  if (
    toolName === "edit" ||
    toolName === "write" ||
    toolName === "read" ||
    toolName === "multi-edit"
  ) {
    const paths = ["path", "file_path", "filePath"].map(pick).filter(Boolean);
    if (!paths.length && Array.isArray(a.edits))
      paths.push(`${(a.edits as unknown[]).length} edits`);
    return oneLine(paths.join(", ") || JSON.stringify(a), 160);
  }
  if (pathsOrKeys(a)) return oneLine(pathsOrKeys(a), 160);
  return oneLine(redactSecrets(JSON.stringify(a ?? {})), 160);
}

function pathsOrKeys(a: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const k of ["pattern", "query", "glob", "url"]) {
    const v = a[k];
    if (typeof v === "string" && v)
      parts.push(k === "pattern" || k === "query" ? `${v}` : `${k}:${v}`);
  }
  for (const k of ["path", "file_path", "dir", "cwd"]) {
    const v = a[k];
    if (typeof v === "string" && v) parts.push(v);
  }
  return parts.join(" ");
}

function summarizeToolResult(res: unknown): string {
  const text = oneLine(
    contentText(res) || (typeof res === "string" ? res : ""),
    200,
  );
  return redactSecrets(text);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function runArgv(
  cwd: string,
  argv: string[],
  timeoutSec: number,
  env?: Record<string, string>,
): Promise<{ exit: number | null; output: string }> {
  return new Promise((res) => {
    // Real process env wins per-key over workspace .env file values.
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: { ...env, ...process.env },
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutSec * 1000);
    child.stdout.on("data", (d) => {
      out += String(d);
      if (out.length > 200_000) out = out.slice(-200_000);
    });
    child.stderr.on("data", (d) => {
      out += String(d);
      if (out.length > 200_000) out = out.slice(-200_000);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      res({ exit: null, output: `${out}\n${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      res({ exit: code, output: out });
    });
  });
}

function listFiles(ws: string, limit = 200): string[] {
  const r = git.git(ws, ["ls-files"]);
  if (r.status === 0 && r.stdout.trim())
    return r.stdout.split("\n").filter(Boolean).slice(0, limit);
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth < 0 || out.length >= limit) return;
    for (const e of readdirSync(d)) {
      if (e === ".git" || e === "node_modules") continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p, depth - 1);
      else out.push(relative(ws, p));
    }
  };
  try {
    walk(ws, 2);
  } catch {
    /* ignore */
  }
  return out;
}

function buildContextPack(ws: string, filesToTouch: string[]): string {
  const files = listFiles(ws);
  let pack = `Repo files (${files.length}):\n${files.join("\n")}\n`;
  let budget = 9000;
  for (const f of filesToTouch.slice(0, 8)) {
    const p = resolve(ws, f);
    if (!existsSync(p) || !statSync(p).isFile()) continue;
    const content = cap(
      redactSecrets(readFileSync(p, "utf8")),
      Math.min(budget, 2500),
    );
    pack += `\n--- ${f} ---\n${content}\n`;
    budget -= content.length;
    if (budget <= 0) break;
  }
  return cap(pack, 12000);
}

const TEST_CONFIG_RE =
  /(^|\/)(jest|vitest|pytest|babel|webpack|vite|rollup|tsconfig)[^/]*\.(config\.)?(js|ts|json|ini|toml|cfg)$|(^|\/)pytest\.ini$|(^|\/)setup\.cfg$|(^|\/)tox\.ini$/;
const TEST_FILE_RE =
  /(^|\/)(test_[^/]*|[^/]*(_test|\.test|\.spec))\.[^/]+$|(^|\/)tests?\//;

function riskFloor(changed: { path: string; add: number; del: number }[]): {
  risk: "low" | "medium" | "high";
  signals: string[];
} {
  const signals: string[] = [];
  let risk: "low" | "medium" | "high" = "low";
  const bump = (r: "medium" | "high") => {
    if (RISK_ORDER[r] > RISK_ORDER[risk]) risk = r;
  };
  for (const c of changed) {
    if (TEST_CONFIG_RE.test(c.path)) {
      bump("high");
      signals.push(`test-runner config changed: ${c.path}`);
    }
    if (c.del > 0) {
      bump("medium");
      signals.push(`deletions in ${c.path} (${c.del} lines)`);
    }
    // Rewriting a test-file import line (1 del, several add) is normal additive work;
    // only net removal of test content counts as a rewrite worth forcing rejection.
    if (TEST_FILE_RE.test(c.path) && c.del > c.add && c.del >= 2) {
      bump("high");
      signals.push(`test file rewritten: ${c.path}`);
    }
  }
  if (changed.length > 12) {
    bump("medium");
    signals.push(`many files changed (${changed.length})`);
  }
  return { risk, signals };
}

interface StepOutcome {
  ok: boolean;
  error: string;
  outputTail: string;
}

export async function runTask(
  task: string,
  workspaceDir: string,
  config: RunConfig,
  opts: RunOptions,
): Promise<RunResult> {
  const ws = resolve(workspaceDir);
  if (!existsSync(ws)) throw new Error(`workspace not found: ${ws}`);
  let fileLock: WorkspaceLock | null = null;

  const result = emptyResult(task, ws);
  const pipeline: PipelineConfig =
    opts.pipeline ?? resolvePipeline(ws, opts.configPath, config.pipelineName);
  result.pipelineSource = pipeline.source;
  const resume = opts.resume ?? null;
  if (resume) {
    if (resume.startedAt) result.startedAt = resume.startedAt;
    result.iterations = resume.iterations;
    result.phaseHistory = [...resume.phaseHistory];
    result.plan = resume.plan;
    result.testReport = resume.testReport;
    result.review = resume.review;
    result.tokensUsed = resume.tokensUsed;
  }
  const tokenBase = resume?.tokensUsed ?? 0;
  const attempts: Attempt[] = resume
    ? resume.attempts.map((a) => ({ ...a }))
    : [];
  let contextPack = resume?.contextPack ?? "";
  let lastFailureLine = resume?.lastFailureLine ?? "";
  let humanFeedback = resume?.humanFeedback ?? "";
  let execWs = ws;
  let worktreePath: string | null = null;
  const allSessions: SessionLike[] = [];
  let taskBranch = "";
  let originalBranch = "";

  const fail = async (msg: string) => {
    result.outcome = opts.signal?.aborted ? "CANCELLED" : "FAILED";
    result.phase = opts.signal?.aborted ? "cancelled" : "failed";
    result.error = msg;
    result.finishedAt = new Date().toISOString();
    if (pipeline.project.cleanupOnFailure && !worktreePath) {
      const note = git.stashLeftovers(execWs, `piagentic-${result.runId}`);
      if (note) result.warnings.push(note);
    }
    if (pipeline.project.onFailure.length) {
      const r = await runArgv(
        execWs,
        pipeline.project.onFailure,
        config.commandTimeout,
        opts.env,
      );
      if (r.exit !== 0)
        result.warnings.push(`on_failure hook exited ${r.exit}`);
    }
    emit(opts, result, "run_finished", msg);
    emit(
      opts,
      result,
      result.outcome === "CANCELLED" ? "cancelled" : "failed",
      msg,
    );
  };

  // Acquire exclusivity right before executing: in-process set + cross-process file lock.
  if (busyWorkspaces.has(ws))
    throw new WorkspaceBusyError(`workspace busy: ${ws}`);
  try {
    fileLock = acquireWorkspaceLock(ws);
  } catch (e) {
    if (e instanceof WorkspaceLockBusyError)
      throw new WorkspaceBusyError(e.message);
    throw e;
  }
  busyWorkspaces.add(ws);

  try {
    if (!git.isRepo(ws))
      result.warnings.push(
        "workspace is not a git repository; git operations will be skipped where possible",
      );
    originalBranch = git.isRepo(ws) ? git.currentBranch(ws) : "";
    const baseBranch = effectiveBaseBranch(config.baseBranch, pipeline);
    const useWorktree =
      effectiveWorktree(config.worktree, pipeline) &&
      !pipeline.project.commitToBase;
    if (useWorktree && !pipeline.project.worktreeSupported) {
      throw new Error(
        "worktree mode requested but project sets worktree_supported = false",
      );
    }

    // --- prepare execution geometry ---
    if (resume?.checkpoint && git.isRepo(ws)) {
      // Resuming a suspended run: restore the checkpoint geometry.
      const cp = resume.checkpoint;
      taskBranch = cp.branch;
      originalBranch = cp.originalBranch;
      if (cp.worktree) {
        worktreePath = mkdtempSync(
          join(tmpdir(), `piagentic-${result.runId}-`),
        );
        rmSync(worktreePath, { recursive: true, force: true });
        const added = git.git(ws, ["worktree", "add", worktreePath, cp.branch]);
        if (added.status !== 0)
          throw new Error(
            `failed to restore worktree for branch '${cp.branch}': ${added.stderr.trim()}`,
          );
        execWs = worktreePath;
      } else if (!pipeline.project.commitToBase || cp.tempBranch) {
        if (git.branchExists(ws, cp.branch)) {
          if (git.currentBranch(ws) !== cp.branch)
            git.checkoutBranch(ws, cp.branch);
        } else {
          git.createBranch(ws, cp.branch, cp.commit);
          git.checkoutBranch(ws, cp.branch);
        }
      } else {
        taskBranch = git.currentBranch(ws);
      }
      result.integration.branch = taskBranch;
      result.integration.baseCommit = cp.baseCommit;
    } else if (git.isRepo(ws)) {
      if (useWorktree) {
        taskBranch = git.taskBranchName(result.runId, task);
        worktreePath = mkdtempSync(
          join(tmpdir(), `piagentic-${result.runId}-`),
        );
        rmSync(worktreePath, { recursive: true, force: true });
        git.worktreeAddNew(ws, taskBranch, worktreePath, baseBranch || "HEAD");
        execWs = worktreePath;
      } else if (!pipeline.project.commitToBase) {
        taskBranch = git.taskBranchName(result.runId, task);
        if (baseBranch && baseBranch !== git.currentBranch(ws)) {
          if (!git.isClean(ws))
            throw new Error(
              `cannot check out base branch '${baseBranch}' on a dirty tree`,
            );
          if (!git.branchExists(ws, baseBranch))
            throw new Error(`base branch not found: ${baseBranch}`);
          git.checkoutBranch(ws, baseBranch);
        }
        originalBranch = git.currentBranch(ws);
        if (!git.branchExists(ws, taskBranch)) git.createBranch(ws, taskBranch);
        git.checkoutBranch(ws, taskBranch);
      } else {
        taskBranch = git.currentBranch(ws);
        result.warnings.push(
          "commit_to_base: committing directly on current branch",
        );
      }
      result.integration.branch = taskBranch;
      result.integration.baseCommit = git.headCommit(execWs);
    }

    const agentByName = new Map(pipeline.agents.map((a) => [a.name, a]));
    const builtins: Record<string, AgentDef> = {};
    for (const role of [
      "planner",
      "coder",
      "tester",
      "reviewer",
      "integrator",
    ]) {
      builtins[role] = {
        name: role,
        role,
        purpose: "",
        systemPrompt: "",
        tools:
          role === "coder"
            ? ["read", "write"]
            : role === "tester"
              ? ["read", "command"]
              : role === "reviewer"
                ? ["read", "git_read"]
                : ["read"],
        model: null,
        fallbackModel: null,
        skills: [],
        mcp: [],
        writeTools: null,
        nativeTools: "auto",
        reasoningEffort: "",
        toolCallsLimit: null,
        historyMaxTurns: null,
      };
    }
    const getAgent = (name: string): AgentDef =>
      agentByName.get(name) ??
      builtins[name] ?? {
        ...builtins.coder,
        name,
        role: "coder",
      };

    const sessions = new Map<string, SessionLike>();
    const liveText = new Map<string, { buf: string; lastEmit: number }>();
    const LIVE_TEXT_INTERVAL_MS = 2000;
    const getSession = async (
      agent: AgentDef,
      step: StepDef,
    ): Promise<SessionLike> => {
      const key = agent.name;
      let s = sessions.get(key);
      if (s) return s;
      const system = agent.systemPrompt || undefined;
      const mcpServers = (agent.mcp ?? []).map((name) => {
        const def = pipeline.mcpServers[name];
        if (!def)
          throw new Error(
            `unknown MCP server '${name}' for agent '${agent.name}'`,
          );
        return { name, config: toMcpConfig(def) };
      });
      s = await opts.sessionFactory({
        cwd: execWs,
        role: agent.role,
        name: agent.name,
        systemPrompt: system ?? "",
        tools: toolsForRole(
          agent.role,
          agent.tools,
          pipeline.project.coderWriteTools && agent.writeTools !== false,
        ),
        model: step.model ?? agent.model ?? config.model,
        thinking:
          agent.reasoningEffort || pipeline.project.reasoningEffort || "",
        coderCheck: agent.role === "coder" ? pipeline.project.coderCheck : [],
        workspaceRoot: ws,
        mcpServers,
        captureTool: captureToolForRole(agent.role),
        onEvent: (e) => {
          const ev = (e && typeof e === "object" ? e : {}) as Record<
            string,
            unknown
          >;
          const type = typeof ev.type === "string" ? ev.type : "event";
          const base = { agent: agent.name, event: type };
          if (type === "message_update") {
            // Streaming deltas: never persisted raw (10k+ rows per answer). Coalesce
            // into a throttled `progress` event carrying the text accumulated so far.
            const ame = ev.assistantMessageEvent as
              | {
                  type?: string;
                  delta?: string;
                  contentIndex?: number;
                  partial?: { content?: unknown };
                }
              | undefined;
            if (
              ame &&
              typeof ame.delta === "string" &&
              (ame.type === "text_delta" || ame.type === "thinking_delta")
            ) {
              let st = liveText.get(agent.name);
              if (!st) {
                st = { buf: "", lastEmit: 0 };
                liveText.set(agent.name, st);
              }
              st.buf = (st.buf + ame.delta).slice(-600);
              const now = Date.now();
              if (now - st.lastEmit >= LIVE_TEXT_INTERVAL_MS) {
                st.lastEmit = now;
                // Prefer the block being streamed in `partial` (full text so far):
                // the delta buffer above only holds the last 600 chars since the burst began.
                const partialContent = ame.partial?.content;
                const blocks = Array.isArray(partialContent)
                  ? (partialContent as Array<{
                      type?: string;
                      text?: string;
                      thinking?: string;
                    }>)
                  : [];
                const block =
                  typeof ame.contentIndex === "number"
                    ? blocks[ame.contentIndex]
                    : undefined;
                const full = block
                  ? String(
                      (block.type === "thinking"
                        ? block.thinking
                        : block.text) ?? "",
                    )
                  : "";
                emit(opts, result, "progress", "", step.name, "", {
                  agent: agent.name,
                  stream: ame.type === "thinking_delta" ? "thinking" : "text",
                  text: redactSecrets(oneLine(full || st.buf, 400)),
                });
              }
            }
            return;
          }
          if (type === "message_end") {
            liveText.delete(agent.name);
            const msg = ev.message as
              | { role?: string; content?: unknown; errorMessage?: string }
              | undefined;
            const text =
              msg?.role === "assistant"
                ? oneLine(contentText(msg.content), 400)
                : "";
            const extra: Record<string, unknown> = {};
            if (text) extra.text = redactSecrets(text);
            if (msg?.errorMessage)
              extra.error = oneLine(String(msg.errorMessage), 300);
            emit(opts, result, "agent_event", "", step.name, "", {
              ...base,
              ...extra,
            });
            return;
          }
          if (type === "tool_execution_start") {
            const tool = String(ev.toolName ?? "");
            emit(opts, result, "agent_event", "", step.name, "", {
              ...base,
              tool,
              args: summarizeToolArgs(tool, ev.args),
            });
            return;
          }
          if (type === "tool_execution_end") {
            const tool = String(ev.toolName ?? "");
            const isError = ev.isError === true;
            const extra: Record<string, unknown> = { tool, is_error: isError };
            if (typeof ev.durationMs === "number")
              extra.duration_ms = Math.round(ev.durationMs);
            if (isError) {
              const resultText = summarizeToolResult(ev.result);
              if (resultText) extra.result = resultText;
            }
            emit(opts, result, "agent_event", "", step.name, "", {
              ...base,
              ...extra,
            });
            return;
          }
          emit(opts, result, "agent_event", "", step.name, "", base);
        },
      });
      sessions.set(key, s);
      allSessions.push(s);
      return s;
    };

    const buildCoderBrief = (): string => {
      const parts = [`Task: ${task}`];
      if (result.plan)
        parts.push(
          `Plan: ${result.plan.summary}\nSteps: ${result.plan.steps.join("; ")}`,
        );
      if (contextPack) parts.push(`Context pack:\n${contextPack}`);
      if (humanFeedback)
        parts.push(
          `Human feedback (resumed from a suspended gate): ${humanFeedback}`,
        );
      if (lastFailureLine) parts.push(`Latest failure: ${lastFailureLine}`);
      if (result.review && !result.review.approved) {
        parts.push(
          `Reviewer verdict: ${result.review.comments}\nRequested changes: ${result.review.requestedChanges.join("; ")}`,
        );
      }
      if (result.testReport)
        parts.push(
          `Last test report: passed=${result.testReport.passed} exit=${result.testReport.exitCode}\n${tail(result.testReport.outputTail, 2000)}`,
        );
      const recent = attempts.filter((a) => a.outputTail).slice(-2);
      if (recent.length)
        parts.push(
          `Recent step outputs:\n${recent.map((a) => `[${a.step}] ${a.outputTail}`).join("\n")}`,
        );
      if (attempts.length > 1)
        parts.push(
          `Earlier failures (newest first):\n${attempts
            .slice(0, -1)
            .reverse()
            .map((a) => `[${a.step}] ${a.error}`)
            .join("\n")}`,
        );
      return parts.join("\n\n");
    };

    // --- human gates: ask, suspend, resume ---
    const legacyApprove = opts.approve;
    const gateFn: HumanGateFn | undefined =
      opts.humanGate ??
      (legacyApprove
        ? async (req: GateRequest) => ({
            decision: (await legacyApprove(req.runId, req.step))
              ? ("approve" as const)
              : ("reject" as const),
          })
        : undefined);

    type GateOutcome =
      | { type: "answer"; answer: GateAnswer }
      | { type: "suspend" }
      | { type: "error"; error: string };

    const askGate = async (
      step: StepDef,
      stepIndex: number,
      kind: "approval" | "stall",
      phase: string,
    ): Promise<GateOutcome> => {
      if (config.skipApprovals) {
        emit(opts, result, "approval_auto", "auto-approved", step.name, phase, {
          decision: "approve",
        });
        return { type: "answer", answer: { decision: "approve" } };
      }
      if (!gateFn)
        return {
          type: "error",
          error: `approval required at step '${step.name}' but no approver configured`,
        };
      const req: GateRequest = {
        runId: result.runId,
        step: step.name,
        stepIndex,
        kind,
        prompt: step.gatePrompt,
        timeoutSec: step.gateTimeout,
        timeoutPolicy: step.gateOnTimeout,
        reviseFrom: step.gateReviseFrom || null,
      };
      const res = await gateFn(req);
      if (res === SUSPEND_GATE || (res as SuspendSignal)?.suspended)
        return { type: "suspend" };
      const answer = res as GateAnswer;
      if (answer.text) humanFeedback = answer.text;
      if (answer.decision === "approve" || answer.decision === "reject") {
        emit(
          opts,
          result,
          answer.decision === "reject"
            ? "approval_rejected"
            : "approval_granted",
          answer.text ?? "",
          step.name,
          phase,
          {
            decision: answer.decision,
            text: answer.text ? redactSecrets(answer.text) : undefined,
          },
        );
      }
      return { type: "answer", answer };
    };

    const suspendRun = async (
      step: StepDef,
      stepIndex: number,
      kind: "approval" | "stall",
      phase: string,
      stallStreakVal: number,
    ): Promise<RunResult> => {
      let checkpoint: CheckpointInfo | null = null;
      if (git.isRepo(execWs)) {
        if (!git.isClean(execWs)) {
          git.commitAll(
            execWs,
            `wip(${result.runId}): checkpoint before gate ${step.name}`,
          );
        }
        const head = git.headCommit(execWs);
        if (pipeline.project.commitToBase && !worktreePath) {
          // Release the real branch cleanly: park the checkpoint on a temp
          // wip branch and move the current branch back to baseCommit, so
          // other runs can proceed on it while this one is suspended.
          const tempBranch = `agent/${result.runId}-wip`;
          if (git.branchExists(ws, tempBranch))
            git.git(ws, ["branch", "-f", tempBranch, head]);
          else git.createBranch(ws, tempBranch, head);
          const orig = originalBranch || git.currentBranch(ws);
          if (git.currentBranch(ws) === tempBranch) {
            git.checkoutBranch(ws, orig);
          } else if (
            result.integration.baseCommit &&
            result.integration.baseCommit !== head
          ) {
            git.git(ws, ["reset", "--hard", result.integration.baseCommit]);
          }
          checkpoint = {
            branch: tempBranch,
            commit: head,
            baseCommit: result.integration.baseCommit,
            originalBranch: orig,
            worktree: false,
            tempBranch: true,
          };
        } else {
          checkpoint = {
            branch: taskBranch || git.currentBranch(execWs),
            commit: head,
            baseCommit: result.integration.baseCommit,
            originalBranch,
            worktree: !!worktreePath,
          };
          if (
            !checkpoint.worktree &&
            !pipeline.project.commitToBase &&
            originalBranch &&
            git.currentBranch(ws) !== originalBranch
          ) {
            git.checkoutBranch(ws, originalBranch);
          }
        }
        result.integration.branch = checkpoint.branch;
      }
      const gate: GateState = {
        step: step.name,
        stepIndex,
        kind,
        prompt: step.gatePrompt,
        askedAt: new Date().toISOString(),
        deadlineAt:
          step.gateTimeout > 0
            ? new Date(Date.now() + step.gateTimeout * 1000).toISOString()
            : null,
        timeoutPolicy: step.gateOnTimeout,
        reviseFrom: step.gateReviseFrom || null,
      };
      const resumeState: ResumeState = {
        startedAt: result.startedAt,
        stepIndex,
        iterations: result.iterations,
        phaseHistory: [...result.phaseHistory],
        plan: result.plan,
        testReport: result.testReport,
        review: result.review,
        tokensUsed: result.tokensUsed,
        contextPack: cap(contextPack, 12000),
        attempts: attempts.slice(-10).map((a) => ({ ...a })),
        lastFailureLine,
        stallStreak: stallStreakVal,
        humanFeedback,
        checkpoint,
      };
      result.suspension = { gate, resume: resumeState };
      result.outcome = "SUSPENDED";
      result.phase = "suspended";
      result.error = "";
      result.finishedAt = "";
      emit(opts, result, "gate_requested", step.gatePrompt, step.name, phase, {
        gate_kind: kind,
        revise_from: step.gateReviseFrom || undefined,
        checkpoint: checkpoint
          ? { branch: checkpoint.branch, commit: checkpoint.commit }
          : undefined,
      });
      emit(
        opts,
        result,
        "run_suspended",
        `suspended at gate '${step.name}'`,
        step.name,
        phase,
      );
      return result;
    };

    const ask = async (
      session: SessionLike,
      text: string,
      evacuate?: () => void,
    ): Promise<void> => {
      const timeoutMs = Math.max(config.commandTimeout, 30) * 1000;
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          session.prompt(text),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              try {
                session.abort();
              } catch {
                /* ignore */
              }
              // The aborted prompt may still be settling; a retry must not reuse
              // this session ("Agent is already processing") — evict + dispose it.
              evacuate?.();
              reject(
                new Error(
                  `agent step timed out after ${Math.round(timeoutMs / 1000)}s`,
                ),
              );
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const runAgentStep = async (
      agent: AgentDef,
      step: StepDef,
    ): Promise<StepOutcome> => {
      const session = await getSession(agent, step);
      const captureName = captureToolForRole(agent.role)?.name;
      const jsonInstruction = captureName
        ? `\n\nCall ${captureName} with your result object matching the schema above. If tool calling is unavailable, reply with ONLY that JSON object (no prose, no markdown fences). Be efficient: at most a handful of tool calls, never repeat the same call, and finish promptly.`
        : `\n\nRespond with ONLY a JSON object (no prose, no markdown fences) matching the requested schema. Be efficient: at most a handful of tool calls, never repeat the same call, and finish with the JSON object promptly.`;
      const capturedObj = (): Record<string, unknown> | null => {
        const v = session.capturedResult?.();
        return v && typeof v === "object" && !Array.isArray(v)
          ? (v as Record<string, unknown>)
          : null;
      };
      const askEvacuating = (text: string) =>
        ask(session, text, () => {
          sessions.delete(agent.name);
          try {
            session.dispose();
          } catch {
            /* ignore */
          }
        });
      let text = "";
      if (agent.role === "planner") {
        const kind =
          config.taskKind === "auto" ? classifyTask(task) : config.taskKind;
        const prompt = `Plan this task in the workspace. Task: ${task}\nSuggested kind: ${kind}\n${humanFeedback ? `Human feedback (from a suspended gate): ${humanFeedback}\n` : ""}Inspect the repo with your read tools if needed. JSON schema: {"summary": string, "kind": "${kind}", "steps": string[], "files_to_touch": string[], "verify_plan": string[]}${jsonInstruction}`;
        await askEvacuating(prompt);
        text = session.lastText();
        const obj = capturedObj() ?? parseJsonObject(text);
        if (!obj || typeof obj.summary !== "string")
          return {
            ok: false,
            error: "planner returned unparseable output",
            outputTail: cap(redactSecrets(text), 1000),
          };
        result.plan = {
          summary: obj.summary as string,
          kind:
            typeof obj.kind === "string" &&
            ["bugfix", "feature", "refactor", "docs", "chore"].includes(
              obj.kind,
            )
              ? (obj.kind as Plan["kind"])
              : (kind as Plan["kind"]),
          steps: Array.isArray(obj.steps)
            ? (obj.steps as unknown[]).filter(
                (x): x is string => typeof x === "string",
              )
            : [],
          filesToTouch: Array.isArray(obj.files_to_touch)
            ? (obj.files_to_touch as unknown[]).filter(
                (x): x is string => typeof x === "string",
              )
            : [],
        };
        contextPack = buildContextPack(execWs, result.plan.filesToTouch);
        return { ok: true, error: "", outputTail: "" };
      }
      if (agent.role === "coder") {
        const prompt = `${buildCoderBrief()}\n\nMake the smallest complete change using your edit/write tools. Then finish with JSON: {"summary": string, "changed_files": string[]}${jsonInstruction}`;
        await askEvacuating(prompt);
        text = session.lastText();
        const obj = capturedObj() ?? parseJsonObject(text);
        const changed = git.isRepo(execWs)
          ? git
              .status(execWs)
              .split("\n")
              .filter(Boolean)
              .map((l) => l.slice(3).trim())
          : [];
        const summary =
          obj && typeof obj.summary === "string"
            ? obj.summary
            : text.slice(0, 200);
        emit(opts, result, "coder_changed", summary, step.name, "implement", {
          changedFiles: changed,
        });
        if (!obj && changed.length === 0)
          return {
            ok: false,
            error: "coder made no changes and returned unparseable output",
            outputTail: cap(redactSecrets(text), 1000),
          };
        return { ok: true, error: "", outputTail: "" };
      }
      if (agent.role === "reviewer") {
        const changed = git.isRepo(execWs) ? git.diffNumstat(execWs) : [];
        const diff = git.isRepo(execWs)
          ? git.workingTreeDiff(execWs, 12000)
          : "";
        const testTail = result.testReport
          ? `passed=${result.testReport.passed} exit=${result.testReport.exitCode}\n${tail(result.testReport.outputTail, 1500)}`
          : "(no test report yet)";
        const prompt = `Review the current change. Task: ${task}\n${result.plan ? `Plan: ${result.plan.summary}` : ""}\nTest report: ${testTail}\nChanged files: ${changed.map((c) => c.path).join(", ")}\nDiff:\n${diff}\n\nJSON schema: {"approved": boolean, "comments": string, "requested_changes": string[], "risk": "low"|"medium"|"high", "risk_reason": string}${jsonInstruction}\nApprove only if minimal and verified. Reject rewrites of test files and changes to test-runner configs.`;
        await askEvacuating(prompt);
        text = session.lastText();
        const obj = capturedObj() ?? parseJsonObject(text);
        if (!obj || typeof obj.approved !== "boolean")
          return {
            ok: false,
            error: "reviewer returned unparseable output",
            outputTail: cap(redactSecrets(text), 1000),
          };
        const floor = riskFloor(changed);
        const llmRisk = (
          ["low", "medium", "high"].includes(obj.risk as string)
            ? obj.risk
            : "low"
        ) as ReviewVerdict["risk"];
        const risk =
          RISK_ORDER[floor.risk] > RISK_ORDER[llmRisk] ? floor.risk : llmRisk;
        const forced = floor.signals.some(
          (s) =>
            s.startsWith("test-runner config") ||
            s.startsWith("test file rewritten"),
        );
        result.review = {
          approved: forced ? false : (obj.approved as boolean),
          comments: String(obj.comments ?? ""),
          requestedChanges: Array.isArray(obj.requested_changes)
            ? (obj.requested_changes as unknown[]).filter(
                (x): x is string => typeof x === "string",
              )
            : [],
          risk,
          riskReason: String(obj.risk_reason ?? ""),
          riskSignals: [
            ...floor.signals,
            ...(forced ? ["forced reject: protected test/config change"] : []),
          ],
        };
        return {
          ok: result.review.approved,
          error: result.review.approved
            ? ""
            : `reviewer rejected: ${result.review.comments}`,
          outputTail: "",
        };
      }
      return {
        ok: false,
        error: `unsupported agent role for LLM step: ${agent.role}`,
        outputTail: "",
      };
    };

    const integrate = async (): Promise<StepOutcome> => {
      if (!git.isRepo(execWs)) {
        result.integration.error = "not a git repository";
        return { ok: false, error: result.integration.error, outputTail: "" };
      }
      try {
        const message = `agent(${result.runId}): ${task}`.slice(0, 200);
        const commit = git.commitAll(execWs, message);
        result.integration.committed = true;
        result.integration.commit = commit;
        result.integration.branch = taskBranch || git.currentBranch(execWs);
        if (config.allowPush && !pipeline.project.commitToBase) {
          if (
            result.integration.branch === "main" ||
            result.integration.branch === "master"
          )
            throw new Error("refusing to push default branch");
          if (git.hasRemote(execWs)) {
            git.push(execWs, result.integration.branch);
            result.integration.pushed = true;
          } else result.warnings.push("push requested but no 'origin' remote");
        }
        if (config.openPr && result.integration.pushed) {
          try {
            result.integration.prUrl = git.createPr(
              execWs,
              result.integration.branch,
              task.slice(0, 120),
            );
          } catch (e) {
            result.warnings.push(
              `PR creation failed (non-fatal): ${(e as Error).message}`,
            );
          }
        }
        // auto-merge below risk threshold (never implicit main/master is caller's base choice)
        const below = pipeline.project.autoMergeBelow;
        if (
          below &&
          below !== "off" &&
          result.review &&
          !pipeline.project.commitToBase
        ) {
          const target = baseBranch || originalBranch;
          const risk = result.review.risk;
          if (
            target &&
            target !== result.integration.branch &&
            RISK_ORDER[risk] < RISK_ORDER[below]
          ) {
            try {
              const mc = git.mergeBranch(
                ws,
                result.integration.branch,
                target,
                `Merge ${result.integration.branch} (${result.runId})`,
              );
              result.integration.merged = true;
              result.integration.mergedInto = target;
              result.integration.mergeCommit = mc;
            } catch (e) {
              result.warnings.push(
                `auto-merge failed: ${(e as Error).message}`,
              );
            }
          }
        }
        // Resumed commit_to_base run: its commits live on the temp wip branch
        // created at suspend time. Fast-forward the original branch onto it;
        // if the original branch moved meanwhile, fail cleanly with the
        // temp branch preserved for a manual merge.
        if (resume?.checkpoint?.tempBranch && pipeline.project.commitToBase) {
          const tempBranch = taskBranch;
          const orig = originalBranch || resume.checkpoint.originalBranch;
          try {
            git.checkoutBranch(execWs, orig);
            const m = git.git(execWs, ["merge", "--ff-only", tempBranch]);
            if (m.status !== 0) {
              git.checkoutBranch(execWs, tempBranch);
              result.integration.error = `cannot fast-forward '${orig}' to '${tempBranch}' (branch moved during suspension); temp branch preserved for manual merge`;
              result.warnings.push(result.integration.error);
              result.integration.branch = tempBranch;
              return {
                ok: false,
                error: result.integration.error,
                outputTail: "",
              };
            }
            result.integration.merged = true;
            result.integration.mergedInto = orig;
            result.integration.commit = git.headCommit(execWs);
            result.integration.branch = orig;
            try {
              git.deleteBranch(ws, tempBranch);
            } catch {
              /* ref cleanup is best-effort */
            }
          } catch (e) {
            result.integration.error = (e as Error).message;
            return {
              ok: false,
              error: result.integration.error,
              outputTail: "",
            };
          }
        }
        return { ok: true, error: "", outputTail: "" };
      } catch (e) {
        result.integration.error = (e as Error).message;
        return { ok: false, error: result.integration.error, outputTail: "" };
      }
    };

    const runStep = async (step: StepDef): Promise<StepOutcome> => {
      if (step.uses === "fail")
        return {
          ok: false,
          error: `step '${step.name}' is a fail step`,
          outputTail: "",
        };
      if (step.uses === "command") {
        if (!step.argv.length)
          return {
            ok: false,
            error: `command step '${step.name}' has no argv`,
            outputTail: "",
          };
        const r = await runArgv(
          execWs,
          step.argv,
          config.commandTimeout,
          opts.env,
        );
        const output = redactSecrets(r.output);
        if (step.verify) {
          result.testReport = {
            passed: r.exit === 0,
            incomplete: false,
            command: step.argv.join(" "),
            exitCode: r.exit,
            outputTail: tail(output, 3000),
            error: r.exit === 0 ? "" : `exit ${r.exit}`,
          };
        }
        return {
          ok: r.exit === 0,
          error: r.exit === 0 ? "" : `command exited ${r.exit}`,
          outputTail: tail(output, 2000),
        };
      }
      if (step.uses === "approval") {
        // Gate-only step: the answer was already obtained by the loop gate check.
        return { ok: true, error: "", outputTail: "" };
      }
      if (step.uses.startsWith("agent.")) {
        const agent = getAgent(step.uses.slice("agent.".length));
        if (agent.role === "tester") {
          if (!step.argv.length) {
            result.testReport = {
              passed: false,
              incomplete: true,
              command: "",
              exitCode: null,
              outputTail: "",
              error: "tester step has no argv; verification incomplete",
            };
            return {
              ok: false,
              error: "verification incomplete: tester step declares no argv",
              outputTail: "",
            };
          }
          const r = await runArgv(
            execWs,
            step.argv,
            config.commandTimeout,
            opts.env,
          );
          const output = redactSecrets(r.output);
          result.testReport = {
            passed: r.exit === 0,
            incomplete: false,
            command: step.argv.join(" "),
            exitCode: r.exit,
            outputTail: tail(output, 3000),
            error: r.exit === 0 ? "" : `exit ${r.exit}`,
          };
          return {
            ok: r.exit === 0,
            error: r.exit === 0 ? "" : `tests exited ${r.exit}`,
            outputTail: tail(output, 2000),
          };
        }
        if (agent.role === "integrator") return integrate();
        return runAgentStep(agent, step);
      }
      return {
        ok: false,
        error: `unknown step uses: ${step.uses}`,
        outputTail: "",
      };
    };

    // --- main loop with bounded retries ---
    const steps = pipeline.steps;
    let idx = resume?.stepIndex ?? 0;
    let resumeGateIndex = resume?.stepIndex ?? -1;
    let stallStreak = resume?.stallStreak ?? 0;
    let lastErr = "";
    let aborted = false;
    emit(opts, result, "run_started", task);
    if (resume)
      emit(
        opts,
        result,
        "run_resumed",
        `resumed at step '${steps[idx]?.name ?? ""}'`,
        steps[idx]?.name ?? "",
        steps[idx]?.phase ?? "",
      );
    while (idx < steps.length) {
      if (opts.signal?.aborted) {
        aborted = true;
        break;
      }
      const step = steps[idx];
      const kind =
        config.taskKind !== "auto"
          ? config.taskKind
          : (result.plan?.kind ?? classifyTask(task));
      const risk = result.review?.risk ?? "unknown";
      if (step.when && !evalWhen(step.when, kind, risk)) {
        emit(
          opts,
          result,
          "step_skipped",
          `when '${step.when}' is false`,
          step.name,
        );
        idx++;
        continue;
      }
      const phase =
        step.phase ||
        PHASE_BY_ROLE[getAgent(step.uses.replace("agent.", "")).role] ||
        step.name;
      result.phaseHistory.push(phase);
      const stepAgentName = step.uses.startsWith("agent.")
        ? step.uses.slice("agent.".length)
        : null;
      const stepSession = stepAgentName
        ? sessions.get(stepAgentName)
        : undefined;
      const usageBefore = stepSession
        ? stepSession.usage()
        : { input: 0, output: 0 };
      const stepStartedAt = Date.now();
      emit(
        opts,
        result,
        "step_started",
        "",
        step.name,
        phase,
        step.argv.length
          ? { argv: step.argv, step_kind: step.uses }
          : { step_kind: step.uses },
      );
      // On resume from a suspended gate, the gate at the resume index was
      // already answered (its answer brought us here): skip asking once.
      const skipGateOnce = resumeGateIndex === idx;
      if (skipGateOnce) resumeGateIndex = -1;
      if ((step.gate || step.uses === "approval") && !skipGateOnce) {
        const g = await askGate(step, idx, "approval", phase);
        if (g.type === "suspend")
          return await suspendRun(step, idx, "approval", phase, stallStreak);
        if (g.type === "error") {
          await fail(g.error);
          return result;
        }
        if (g.answer.decision === "reject") {
          await fail(`gate rejected at step '${step.name}'`);
          return result;
        }
        if (g.answer.decision === "revise") {
          const targetName =
            step.gateReviseFrom ||
            steps.find((s) => s.name === "author-proposal")?.name ||
            step.name;
          const target = steps.findIndex((s) => s.name === targetName);
          const maxIter = step.retry ?? config.maxIterations;
          if (result.iterations >= maxIter) {
            await fail(`revise budget exhausted at gate '${step.name}'`);
            return result;
          }
          result.iterations++;
          emit(opts, result, "revise", g.answer.text ?? "", step.name, phase, {
            decision: "revise",
            text: g.answer.text ? redactSecrets(g.answer.text) : undefined,
            revise_from: targetName,
          });
          attempts.push({
            step: step.name,
            ok: false,
            error: "gate revise requested",
            outputTail: "",
          });
          idx = target >= 0 ? target : idx;
          continue;
        }
      }
      let outcome: StepOutcome;
      try {
        outcome = await runStep(step);
      } catch (e) {
        outcome = { ok: false, error: (e as Error).message, outputTail: "" };
      }
      attempts.push({
        step: step.name,
        ok: outcome.ok,
        error: outcome.error,
        outputTail: outcome.outputTail,
      });
      if (outcome.error) lastFailureLine = outcome.error;
      const usageAfter = stepAgentName
        ? (sessions.get(stepAgentName)?.usage() ?? null)
        : null;
      emit(opts, result, "step", outcome.error, step.name, phase, {
        ok: outcome.ok,
        step_kind: step.uses,
        duration_ms: Date.now() - stepStartedAt,
        ...(stepAgentName && usageAfter
          ? {
              model:
                sessions.get(stepAgentName)?.modelLabel ??
                getAgent(stepAgentName).model ??
                config.model ??
                "unknown",
              tokens_in: Math.max(0, usageAfter.input - usageBefore.input),
              tokens_out: Math.max(0, usageAfter.output - usageBefore.output),
            }
          : {}),
      });

      // token accounting / budget
      let totalTokens = 0;
      for (const s of sessions.values()) {
        const u = s.usage();
        totalTokens += u.input + u.output;
      }
      result.tokensUsed = Math.max(result.tokensUsed, tokenBase + totalTokens);
      if (config.maxTokens > 0 && result.tokensUsed > config.maxTokens) {
        await fail(
          `token budget exceeded (${result.tokensUsed} > ${config.maxTokens})`,
        );
        return result;
      }

      if (outcome.ok) {
        stallStreak = 0;
        idx++;
        continue;
      }

      // failure handling
      const sig = `${step.name}:${outcome.error}`;
      stallStreak = sig === lastErr ? stallStreak + 1 : 0;
      lastErr = sig;
      if (config.stallGateAfter > 0 && stallStreak >= config.stallGateAfter) {
        result.warnings.push(
          `stall gate at step '${step.name}' after ${stallStreak} identical failures`,
        );
        if (!config.skipApprovals) {
          const g = await askGate(step, idx, "stall", phase);
          if (g.type === "suspend")
            return await suspendRun(step, idx, "stall", phase, stallStreak);
          if (g.type === "error" || g.answer.decision === "reject") {
            await fail(
              `stall gate denied at step '${step.name}': ${outcome.error}`,
            );
            return result;
          }
          stallStreak = 0; // approve (or revise-with-feedback): fall through to retry routing
        } else {
          await fail(`stall gate: ${outcome.error}`);
          return result;
        }
      }
      if (step.onFail === "retry_step") {
        const maxIter = step.retry ?? config.maxIterations;
        if (result.iterations >= maxIter) {
          await fail(
            `retry budget exhausted at step '${step.name}': ${outcome.error}`,
          );
          return result;
        }
        result.iterations++;
        const fromName = step.retryFrom || step.name;
        const byName = steps.findIndex((s) => s.name === fromName);
        const target =
          byName >= 0 ? byName : steps.findIndex((s) => s.phase === fromName);
        idx = target >= 0 ? target : idx;
        emit(
          opts,
          result,
          "retry",
          `iteration ${result.iterations}`,
          step.name,
          phase,
        );
        continue;
      }
      await fail(`step '${step.name}' failed: ${outcome.error}`);
      return result;
    }
    if (aborted) {
      await fail("cancelled");
      return result;
    }

    for (const s of sessions.values()) {
      try {
        s.dispose();
      } catch {
        /* ignore */
      }
    }
    sessions.clear();

    // --- done_when ---
    const dw = pipeline.doneWhen;
    const missing: string[] = [];
    if (dw.plan && !result.plan) missing.push("plan");
    if (dw.testsPassed && !result.testReport?.passed)
      missing.push("tests_passed");
    if (dw.approved && !result.review?.approved) missing.push("approved");
    if (dw.committed && !result.integration.committed)
      missing.push("committed");
    if (missing.length) {
      await fail(`done criteria unmet: ${missing.join(", ")}`);
      return result;
    }
    result.outcome = "DONE";
    result.phase = "done";
    result.finishedAt = new Date().toISOString();
    emit(opts, result, "run_finished", "DONE");
    emit(opts, result, "done", "DONE");
    return result;
  } catch (e) {
    if (e instanceof WorkspaceBusyError) throw e;
    await fail((e as Error).message);
    return result;
  } finally {
    for (const s of allSessions) {
      try {
        s.dispose();
      } catch {
        /* ignore */
      }
    }
    busyWorkspaces.delete(ws);
    try {
      fileLock?.release();
    } catch {
      /* best-effort */
    }
    if (worktreePath) {
      try {
        git.worktreeRemove(ws, worktreePath);
      } catch {
        /* branch remains */
      }
    }
  }
}
