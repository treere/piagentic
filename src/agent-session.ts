import { spawnSync } from "node:child_process";
import { resolve, relative } from "node:path";
import { redactSecrets, cap } from "./util.js";

export interface SessionLike {
  prompt(text: string): Promise<void>;
  lastText(): string;
  usage(): { input: number; output: number };
  dispose(): void;
  abort(): void;
  modelLabel?: string;
}

export interface SessionRequest {
  cwd: string;
  role: string;
  name: string;
  systemPrompt: string;
  /** Pi tool names already resolved by caller. */
  tools: string[];
  /** Pi model string "provider/id", or null for Pi default. */
  model: string | null;
  thinking: string;
  /** Fixed argv for the coder run_check tool; empty = no such tool. */
  coderCheck: string[];
  /** Workspace root for the guard extension (writes must stay inside). */
  workspaceRoot: string;
  onEvent?: (event: unknown) => void;
}

export type SessionFactory = (req: SessionRequest) => Promise<SessionLike>;

export function toolsForRole(role: string, agentTools: string[], coderWriteTools: boolean): string[] {
  // Map agentic tool vocabulary onto Pi native tools.
  const has = (t: string) => agentTools.includes(t);
  const readOnly = ["read", "grep", "find", "ls"];
  if (role === "planner" || role === "reviewer") return readOnly;
  if (role === "coder") {
    const tools = [...readOnly];
    if (coderWriteTools || has("write")) tools.push("edit", "write");
    return tools;
  }
  if (role === "tester") return has("command") ? [...readOnly, "bash"] : readOnly;
  return readOnly;
}

function extractLastText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m?.role !== "assistant") continue;
    const c = m.content;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) {
      const parts = c.filter((p) => (p as { type?: string })?.type === "text").map((p) => (p as { text?: string }).text ?? "");
      if (parts.length) return parts.join("");
    }
  }
  return "";
}

function extractUsage(messages: unknown[]): { input: number; output: number } {
  let input = 0, output = 0;
  for (const m of messages) {
    const u = (m as { usage?: { input?: number; output?: number } })?.usage;
    if (u) { input += u.input ?? 0; output += u.output ?? 0; }
  }
  return { input, output };
}

/** Guard extension factory: blocks writes outside workspace / inside .git, and bash escapes for non-tester roles are already impossible (bash not enabled). */
export function guardExtensionFactory(workspaceRoot: string) {
  const root = resolve(workspaceRoot);
  return (pi: {
    on(event: "tool_call", handler: (e: { toolName: string; input: Record<string, unknown> }) => Promise<{ block: boolean; reason: string } | undefined>): void;
  }) => {
    pi.on("tool_call", async (event) => {
      if (event.toolName === "edit" || event.toolName === "write") {
        const p = String(event.input.path ?? "");
        if (!p) return undefined;
        const abs = resolve(root, p);
        const rel = relative(root, abs);
        if (rel.startsWith("..") || rel === ".git" || rel.startsWith(".git/") || rel.startsWith(".git\\")) {
          return { block: true, reason: `writes outside workspace or into .git are forbidden: ${p}` };
        }
      }
      return undefined;
    });
  };
}

export function runCheckToolDefinition(argv: string[], cwd: string, timeoutSec: number) {
  return {
    name: "run_check",
    label: "Run check",
    description: `Run the project check command (${argv.join(" ")}) and report its output. Use it to verify your work before finishing.`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: "utf8", timeout: timeoutSec * 1000, maxBuffer: 1024 * 1024 });
      const out = cap(redactSecrets(`${r.stdout ?? ""}\n${r.stderr ?? ""}`), 8000);
      return {
        content: [{ type: "text", text: `exit=${r.status}\n${out}` }],
        details: { exitCode: r.status },
      };
    },
  };
}

let cachedRuntime: unknown = null;

export const piSessionFactory: SessionFactory = async (req) => {
  // Dynamic import so unit tests with a fake factory never load the Pi bundle.
  const pi = (await import("@earendil-works/pi-coding-agent")) as unknown as {
    createAgentSession: (o: Record<string, unknown>) => Promise<{ session: Record<string, unknown> & SessionLikeInternals; modelFallbackMessage?: string }>;
    DefaultResourceLoader: new (o: Record<string, unknown>) => { reload(): Promise<void> };
    SessionManager: { inMemory(cwd?: string): unknown };
    SettingsManager: { inMemory(o?: Record<string, unknown>): unknown };
    ModelRuntime: { create(): Promise<{ getModel(p: string, id: string): unknown }> };
    getAgentDir(): string;
  };
  type SessionLikeInternals = {
    prompt(text: string): Promise<void>;
    messages: unknown[];
    state?: { messages: unknown[] };
    subscribe(cb: (e: unknown) => void): () => void;
    dispose(): void;
    abort(): Promise<void>;
  };

  if (!cachedRuntime) cachedRuntime = await pi.ModelRuntime.create();
  const runtime = cachedRuntime as { getModel(p: string, id: string): unknown };

  let model: unknown = undefined;
  if (req.model) {
    const slash = req.model.indexOf("/");
    if (slash <= 0) throw new Error(`invalid model '${req.model}': expected Pi format "provider/model-id"`);
    model = runtime.getModel(req.model.slice(0, slash), req.model.slice(slash + 1));
    if (!model) throw new Error(`model not found in Pi registry: ${req.model} (check ~/.pi/agent/models.json / pi auth)`);
  }

  const extensionFactories = [guardExtensionFactory(req.workspaceRoot)];
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd: req.cwd,
    agentDir: pi.getAgentDir(),
    systemPrompt: req.systemPrompt,
    extensionFactories,
  });
  await resourceLoader.reload();

  const customTools = req.coderCheck.length ? [runCheckToolDefinition(req.coderCheck, req.cwd, 120)] : [];
  const result = await pi.createAgentSession({
    cwd: req.cwd,
    modelRuntime: runtime,
    model,
    thinkingLevel: req.thinking || undefined,
    resourceLoader,
    sessionManager: pi.SessionManager.inMemory(req.cwd),
    settingsManager: pi.SettingsManager.inMemory({ compaction: { enabled: true }, retry: { enabled: true, maxRetries: 2 } }),
    tools: customTools.length ? [...req.tools, "run_check"] : req.tools,
    customTools,
  });
  const session = result.session;
  if (req.onEvent) session.subscribe((e: unknown) => req.onEvent?.(e));
  const allMessages = () => (session.messages ?? session.state?.messages ?? []) as unknown[];
  const sessionModel = (session as unknown as { model?: { provider?: string; id?: string } }).model;
  const modelLabel = sessionModel ? `${sessionModel.provider ?? ""}/${sessionModel.id ?? ""}`.replace(/^\//, "") : undefined;
  return {
    prompt: (t: string) => session.prompt(t),
    lastText: () => extractLastText(allMessages()),
    usage: () => extractUsage(allMessages()),
    dispose: () => session.dispose(),
    abort: () => { void session.abort(); },
    modelLabel: modelLabel || undefined,
  };
};
