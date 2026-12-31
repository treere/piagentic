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
  /** Agent-side MCP servers resolved from the pipeline config (opt-in per agent). */
  mcpServers?: { name: string; config: Record<string, unknown> }[];
  onEvent?: (event: unknown) => void;
}

/** Map a pipeline `[mcp.servers.*]` definition onto a Pi MCP server config entry. */
export function toMcpConfig(def: { command?: string; args?: string[]; url?: string; env?: Record<string, string>; headers?: Record<string, string>; cwd?: string; description?: string }): Record<string, unknown> {
  // Note: `tools` allowlist from the TOML schema is not enforced in v1 —
  // Pi tool exposure is resolved at connect time; all server tools are exposed.
  if (def.command) {
    return {
      command: def.command,
      ...(def.args?.length ? { args: def.args } : {}),
      ...(def.env ? { env: def.env } : {}),
      ...(def.cwd ? { cwd: def.cwd } : {}),
      ...(def.description ? { description: def.description } : {}),
    };
  }
  if (def.url) {
    return {
      url: def.url,
      ...(def.headers ? { headers: def.headers } : {}),
      ...(def.description ? { description: def.description } : {}),
    };
  }
  throw new Error("MCP server needs either command (stdio) or url (http)");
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
    SettingsManager: { inMemory(o?: Record<string, unknown>): { applyOverrides?(o: Record<string, unknown>): void } };
    ModelRuntime: { create(): Promise<{ getModel(p: string, id: string): unknown }> };
    createMcpExtension?: (opts?: Record<string, unknown>) => unknown;
    createCodemodeExtension?: (opts?: Record<string, unknown>) => unknown;
    createToolSearchExtension?: () => unknown;
    getAgentDir(): string;
  };
  type SessionLikeInternals = {
    prompt(text: string): Promise<void>;
    messages: unknown[];
    state?: { messages: unknown[] };
    subscribe(cb: (e: unknown) => void): () => void;
    dispose(): void;
    abort(): Promise<void>;
    bindExtensions?: (bindings: Record<string, unknown>) => Promise<void>;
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

  const extensionFactories: unknown[] = [guardExtensionFactory(req.workspaceRoot)];
  const mcpServers = req.mcpServers ?? [];
  const mcpRegisterErrors: string[] = [];
  if (mcpServers.length && pi.createMcpExtension) {
    // Verified against Pi 1.12 SDK: servers registered via registerMcpServer
    // plus codemode/tool_search extensions (activated through defaultTools)
    // are what actually expose mcp__<server>__<tool> tools to the model.
    // loadConfig returns no file-based servers, so only pipeline-declared
    // servers connect — never the user's global mcp.json entries.
    extensionFactories.push((extPi: { registerMcpServer(name: string, config: Record<string, unknown>): void }) => {
      for (const s of mcpServers) {
        try { extPi.registerMcpServer(s.name, s.config); }
        catch (e) { mcpRegisterErrors.push(`${s.name}: ${(e as Error).message}`); }
      }
    });
    if (pi.createCodemodeExtension) extensionFactories.push(pi.createCodemodeExtension({ mode: "on" }));
    if (pi.createToolSearchExtension) extensionFactories.push(pi.createToolSearchExtension());
    extensionFactories.push(pi.createMcpExtension({ loadConfig: () => ({ servers: [], errors: [] }) }));
  }
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd: req.cwd,
    agentDir: pi.getAgentDir(),
    systemPrompt: req.systemPrompt,
    extensionFactories,
  });
  await resourceLoader.reload();

  const customTools = req.coderCheck.length ? [runCheckToolDefinition(req.coderCheck, req.cwd, 120)] : [];
  const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: true }, retry: { enabled: true, maxRetries: 2 } });
  if (mcpServers.length) {
    try { settingsManager.applyOverrides?.({ defaultTools: ["+codemode", "+tool_search"] }); }
    catch { /* codemode/tool_search activation is best-effort via the tool allowlist below */ }
  }
  const result = await pi.createAgentSession({
    cwd: req.cwd,
    modelRuntime: runtime,
    model,
    thinkingLevel: req.thinking || undefined,
    resourceLoader,
    sessionManager: pi.SessionManager.inMemory(req.cwd),
    settingsManager,
    // MCP tools are named mcp__<server>__<tool> and are reached through the
    // codemode/tool_search tools; the allowlist must admit all three
    // alongside the role tools (verified live against Pi 1.12).
    tools: [
      ...req.tools,
      ...(customTools.length ? ["run_check"] : []),
      ...(mcpServers.length ? ["codemode", "tool_search", "mcp__*"] : []),
    ],
    customTools,
  });
  const session = result.session;
  if (mcpRegisterErrors.length) {
    req.onEvent?.({ type: "mcp_unavailable", error: `MCP server registration failed (${mcpRegisterErrors.join("; ")}); continuing without those servers` });
  }
  if (mcpServers.length) {
    try {
      // Emits session_start, which connects the MCP servers in the background.
      await session.bindExtensions?.({});
    } catch (e) {
      // Degrade gracefully: the run continues without MCP tools.
      req.onEvent?.({ type: "mcp_unavailable", error: (e as Error).message });
    }
  }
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
