import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  SessionFactory,
  SessionLike,
  SessionRequest,
} from "../../src/agent-session.js";

/**
 * Scripted fake Pi sessions for tests: no network, deterministic.
 *
 * The script function decides each prompt's outcome (text, file writes,
 * tool events, streaming deltas, usage, hang). Sessions record started /
 * completed calls so tests can assert ordering and inspect prompts
 * (briefs) exactly like they would with a real model.
 */

interface ScriptToolCall {
  name: string;
  args?: unknown;
  result?: unknown;
  isError?: boolean;
  durationMs?: number;
}

interface ScriptStep {
  /** Final assistant text for this call (usually a JSON object). */
  text?: string;
  /** Files to write into the session cwd before returning. */
  writes?: Record<string, string>;
  /** Tool executions to emit as Pi-style events around the step. */
  tools?: ScriptToolCall[];
  /** Streaming text deltas emitted as message_update events before the reply. */
  deltas?: string[];
  /** Cumulative usage after this call (defaults to previous cumulative). */
  usage?: { input: number; output: number };
  /** Arguments the model "submits" via the capture tool (submit_plan/submit_changes/submit_review). */
  capture?: unknown;
  /** Await this promise before completing (simulates a blocked/slow call). */
  awaitUntil?: Promise<void>;
  /** Never resolve this prompt (simulates a hung model call). */
  hang?: boolean;
}

interface ScriptContext {
  role: string;
  name: string;
  cwd: string;
  prompt: string;
  /** The session request (lets scripts simulate model tool calls via backends). */
  req: SessionRequest;
  /** 1-based call index within this agent session. */
  sessionCall: number;
}

export interface RecordedCall {
  role: string;
  name: string;
  prompt: string;
  req: SessionRequest;
}

type ScriptFn = (ctx: ScriptContext) => ScriptStep | Promise<ScriptStep>;

class ScriptedSession implements SessionLike {
  private text = "";
  private capturedValue: unknown = undefined;
  private usageNow = { input: 0, output: 0 };
  private calls = 0;
  aborted = false;
  disposed = false;
  modelLabel?: string;

  constructor(
    private req: SessionRequest,
    private script: ScriptFn,
    private rec: { started: RecordedCall[]; completed: RecordedCall[] },
  ) {}

  async prompt(text: string): Promise<void> {
    this.calls++;
    const rec: RecordedCall = {
      role: this.req.role,
      name: this.req.name,
      prompt: text,
      req: this.req,
    };
    this.rec.started.push(rec);
    const step = await this.script({
      role: this.req.role,
      name: this.req.name,
      cwd: this.req.cwd,
      prompt: text,
      sessionCall: this.calls,
      req: this.req,
    });
    if (step.hang)
      return new Promise<void>(() => {
        /* never settles */
      });
    if (step.awaitUntil) await step.awaitUntil;
    for (const d of step.deltas ?? []) {
      this.req.onEvent?.({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: d },
      });
    }
    for (const t of step.tools ?? []) {
      this.req.onEvent?.({
        type: "tool_execution_start",
        toolName: t.name,
        args: t.args ?? {},
      });
      this.req.onEvent?.({
        type: "tool_execution_end",
        toolName: t.name,
        result: t.result ?? "ok",
        isError: !!t.isError,
        durationMs: t.durationMs ?? 1,
      });
    }
    if (step.writes) {
      for (const [rel, content] of Object.entries(step.writes)) {
        const dest = join(this.req.cwd, rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, content);
      }
    }
    this.req.onEvent?.({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: step.text ?? "" }],
      },
    });
    this.text = step.text ?? "";
    this.capturedValue = step.capture;
    if (step.usage) this.usageNow = step.usage;
    this.rec.completed.push(rec);
  }
  lastText(): string {
    return this.text;
  }
  capturedResult(): unknown {
    return this.capturedValue;
  }
  usage(): { input: number; output: number } {
    return this.usageNow;
  }
  dispose(): void {
    this.disposed = true;
  }
  abort(): void {
    this.aborted = true;
  }
}

export function scriptedFactory(script: ScriptFn): {
  factory: SessionFactory;
  started: RecordedCall[];
  completed: RecordedCall[];
  callsFor: (name: string) => RecordedCall[];
} {
  const rec = {
    started: [] as RecordedCall[],
    completed: [] as RecordedCall[],
  };
  const factory: SessionFactory = async (req) =>
    new ScriptedSession(req, script, rec);
  return {
    factory,
    started: rec.started,
    completed: rec.completed,
    callsFor: (name) => rec.started.filter((c) => c.name === name),
  };
}

export const json = (o: unknown): string => JSON.stringify(o);

/** Adapter for simple text-only scripts: fn(prompt, sessionCall) -> reply text. */
export function sessionFromScript(
  req: SessionRequest,
  script: (text: string, call: number) => string,
): SessionLike {
  return new ScriptedSession(
    req,
    (ctx) => ({ text: script(ctx.prompt, ctx.sessionCall) }),
    { started: [], completed: [] },
  );
}
