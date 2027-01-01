import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type {
  RecentTaskLister,
  TaskSubmitter,
  TriageTaskInput,
} from "./models.js";
import { cap, redactSecrets } from "./util.js";

export interface SessionLike {
  prompt(text: string): Promise<void>;
  lastText(): string;
  usage(): { input: number; output: number };
  dispose(): void;
  abort(): void;
  modelLabel?: string;
  /** Arguments captured from the session's submit_* capture tool, if called during the last prompt. */
  capturedResult?: () => unknown;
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
  /** Scoped native `submit_task` tool backend (present only when declared in agent tools). */
  submitTask?: TaskSubmitter;
  /** Scoped native `list_recent_tasks` tool backend (present only when declared). */
  listRecentTasks?: RecentTaskLister;
  /** Agent-side MCP servers resolved from the pipeline config (opt-in per agent). */
  mcpServers?: { name: string; config: Record<string, unknown> }[];
  /** How declared skills reach the model: inline (prompt) | native (loader paths) | off. Default inline. */
  skillsMode?: "inline" | "native" | "off";
  /** Allow Pi ambient skill discovery (~/.pi/agent/skills, <cwd>/.pi/skills). Default false. */
  ambientSkills?: boolean;
  /** Absolute skill-pack directories for native mode (declared skills of this agent). */
  skillPaths?: string[];
  /** Structured-output capture tool (submit_plan/submit_changes/submit_review) for this session. */
  captureTool?: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
  onEvent?: (event: unknown) => void;
}

const strArr = { type: "array", items: { type: "string" } };

/** Capture-tool spec per capture_as: the model submits its structured result by calling this tool. */
export function captureToolSpec(
  captureAs: string,
):
  | { name: string; description: string; parameters: Record<string, unknown> }
  | undefined {
  switch (captureAs) {
    case "plan":
      return {
        name: "submit_plan",
        description:
          "Submit your engineering plan for the task. Call this once you have inspected what you need, with the complete plan object.",
        parameters: {
          type: "object",
          properties: {
            summary: { type: "string" },
            kind: {
              type: "string",
              enum: ["bugfix", "feature", "refactor", "docs", "chore"],
            },
            steps: strArr,
            files_to_touch: strArr,
          },
          required: ["summary"],
        },
      };
    case "changes":
      return {
        name: "submit_changes",
        description:
          "Submit a summary of the changes you made. Call this after finishing your edits.",
        parameters: {
          type: "object",
          properties: {
            summary: { type: "string" },
            changed_files: strArr,
          },
          required: ["summary"],
        },
      };
    case "review":
      return {
        name: "submit_review",
        description:
          "Submit your review verdict. Call this once per review, after inspecting the diff.",
        parameters: {
          type: "object",
          properties: {
            approved: { type: "boolean" },
            comments: { type: "string" },
            requested_changes: strArr,
            risk: { type: "string", enum: ["low", "medium", "high"] },
            risk_reason: { type: "string" },
          },
          required: ["approved"],
        },
      };
    default:
      return undefined;
  }
}

/** Map a pipeline `[mcp.servers.*]` definition onto a Pi MCP server config entry. */
export function toMcpConfig(def: {
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  cwd?: string;
  description?: string;
}): Record<string, unknown> {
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

export function toolsForAgent(
  agentTools: string[],
  writeCapable: boolean,
): string[] {
  // Declaration-driven toolset: read-only Pi tools are the safe base for
  // every agent; write tools need a declared "write" tool plus the project
  // write gate; a declared "command" tool grants bash.
  const tools = ["read", "grep", "find", "ls"];
  if (agentTools.includes("write") && writeCapable) tools.push("edit", "write");
  if (agentTools.includes("command")) tools.push("bash");
  return tools;
}

function extractLastText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown };
    if (m?.role !== "assistant") continue;
    const c = m.content;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) {
      const parts = c
        .filter((p) => (p as { type?: string })?.type === "text")
        .map((p) => (p as { text?: string }).text ?? "");
      if (parts.length) return parts.join("");
    }
  }
  return "";
}

function extractUsage(messages: unknown[]): { input: number; output: number } {
  let input = 0,
    output = 0;
  for (const m of messages) {
    const u = (m as { usage?: { input?: number; output?: number } })?.usage;
    if (u) {
      input += u.input ?? 0;
      output += u.output ?? 0;
    }
  }
  return { input, output };
}

/** Guard extension factory: blocks writes outside workspace / inside .git, and bash escapes are already impossible for these roles (bash not enabled). */
function guardExtensionFactory(workspaceRoot: string) {
  const root = resolve(workspaceRoot);
  return (pi: {
    on(
      event: "tool_call",
      handler: (e: {
        toolName: string;
        input: Record<string, unknown>;
      }) => Promise<{ block: boolean; reason: string } | undefined>,
    ): void;
  }) => {
    pi.on("tool_call", async (event) => {
      if (event.toolName === "edit" || event.toolName === "write") {
        const p = String(event.input.path ?? "");
        if (!p) return undefined;
        const abs = resolve(root, p);
        const rel = relative(root, abs);
        if (
          rel.startsWith("..") ||
          rel === ".git" ||
          rel.startsWith(".git/") ||
          rel.startsWith(".git\\")
        ) {
          return {
            block: true,
            reason: `writes outside workspace or into .git are forbidden: ${p}`,
          };
        }
      }
      return undefined;
    });
  };
}

function runCheckToolDefinition(
  argv: string[],
  cwd: string,
  timeoutSec: number,
) {
  return {
    name: "run_check",
    label: "Run check",
    description: `Run the project check command (${argv.join(" ")}) and report its output. Use it to verify your work before finishing.`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const r = spawnSync(argv[0], argv.slice(1), {
        cwd,
        encoding: "utf8",
        timeout: timeoutSec * 1000,
        maxBuffer: 1024 * 1024,
      });
      const out = cap(
        redactSecrets(`${r.stdout ?? ""}\n${r.stderr ?? ""}`),
        8000,
      );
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
    createAgentSession: (o: Record<string, unknown>) => Promise<{
      session: Record<string, unknown> & SessionLikeInternals;
      modelFallbackMessage?: string;
    }>;
    DefaultResourceLoader: new (
      o: Record<string, unknown>,
    ) => { reload(): Promise<void> };
    SessionManager: { inMemory(cwd?: string): unknown };
    SettingsManager: {
      inMemory(o?: Record<string, unknown>): {
        applyOverrides?(o: Record<string, unknown>): void;
      };
    };
    ModelRuntime: {
      create(): Promise<{ getModel(p: string, id: string): unknown }>;
    };
    createMcpExtension?: (opts?: Record<string, unknown>) => unknown;
    createSyntheticSourceInfo?: (
      path: string,
      opts?: Record<string, unknown>,
    ) => unknown;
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

  let model: unknown;
  if (req.model) {
    const slash = req.model.indexOf("/");
    if (slash <= 0)
      throw new Error(
        `invalid model '${req.model}': expected Pi format "provider/model-id"`,
      );
    model = runtime.getModel(
      req.model.slice(0, slash),
      req.model.slice(slash + 1),
    );
    if (!model)
      throw new Error(
        `model not found in Pi registry: ${req.model} (check ~/.pi/agent/models.json / pi auth)`,
      );
  }

  const extensionFactories: unknown[] = [
    guardExtensionFactory(req.workspaceRoot),
  ];
  const mcpServers = req.mcpServers ?? [];
  const mcpRegisterErrors: string[] = [];
  if (mcpServers.length && pi.createMcpExtension) {
    // Verified against Pi 1.12 SDK: servers registered via registerMcpServer
    // plus codemode/tool_search extensions (activated through defaultTools)
    // are what actually expose mcp__<server>__<tool> tools to the model.
    // loadConfig returns no file-based servers, so only pipeline-declared
    // servers connect — never the user's global mcp.json entries.
    extensionFactories.push(
      (extPi: {
        registerMcpServer(name: string, config: Record<string, unknown>): void;
      }) => {
        for (const s of mcpServers) {
          try {
            extPi.registerMcpServer(s.name, s.config);
          } catch (e) {
            mcpRegisterErrors.push(`${s.name}: ${(e as Error).message}`);
          }
        }
      },
    );
    if (pi.createCodemodeExtension)
      extensionFactories.push(pi.createCodemodeExtension({ mode: "on" }));
    if (pi.createToolSearchExtension)
      extensionFactories.push(pi.createToolSearchExtension());
    extensionFactories.push(
      pi.createMcpExtension({
        loadConfig: () => ({ servers: [], errors: [] }),
      }),
    );
  }
  const skillsMode = req.skillsMode ?? "inline";
  // Native mode: register declared packs as synthetic Pi skills via
  // skillsOverride (path discovery silently skips packs without YAML
  // frontmatter; synthetic objects always register, with description
  // from frontmatter or the first heading).
  const makeSynthetic = pi.createSyntheticSourceInfo;
  const declaredSkills =
    skillsMode === "native" && req.skillPaths?.length && makeSynthetic
      ? req.skillPaths.flatMap((packDir) => {
          const filePath = join(packDir, "SKILL.md");
          if (!existsSync(filePath)) return [];
          const content = readFileSync(filePath, "utf8");
          const name = basename(packDir);
          const description =
            content.match(/^description:\s*(.+)$/m)?.[1]?.trim() ??
            content.match(/^#\s+(.+)$/m)?.[1]?.trim() ??
            `Project skill ${name}`;
          return [
            {
              name,
              description,
              filePath,
              baseDir: packDir,
              sourceInfo: makeSynthetic(filePath, { source: "sdk" }),
              disableModelInvocation: false,
            },
          ];
        })
      : [];
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd: req.cwd,
    agentDir: pi.getAgentDir(),
    systemPrompt: req.systemPrompt,
    extensionFactories,
    // Factory sessions use only pipeline-declared skills (inlined into the
    // system prompt, or registered as synthetic skills in native mode);
    // ambient Pi discovery is opt-in per project (ambient_skills).
    noSkills: skillsMode === "off" ? true : !(req.ambientSkills ?? false),
    ...(declaredSkills.length
      ? {
          skillsOverride: (current: {
            skills: Array<{ name: string }>;
            diagnostics: unknown[];
          }) => ({
            skills: [
              ...current.skills.filter(
                (sk) => !declaredSkills.some((d) => d.name === sk.name),
              ),
              ...declaredSkills,
            ],
            diagnostics: current.diagnostics,
          }),
        }
      : {}),
  });
  await resourceLoader.reload();

  const captureSlot: { value: unknown } = { value: undefined };
  const captureTools = req.captureTool
    ? [
        {
          name: req.captureTool.name,
          label: req.captureTool.name,
          description: req.captureTool.description,
          parameters: req.captureTool.parameters,
          execute: async (_id: string, params: unknown) => {
            captureSlot.value = params;
            return {
              content: [
                { type: "text", text: "Recorded. You may finish now." },
              ],
              details: { captured: true },
            };
          },
        },
      ]
    : [];
  const submitTask: TaskSubmitter | undefined = req.submitTask;
  const listRecentTasks: RecentTaskLister | undefined = req.listRecentTasks;
  const makeSubmitTaskTool = (submit: TaskSubmitter) => ({
    name: "submit_task",
    label: "submit_task",
    description:
      "Queue a new task in this run's workspace. Bounded: kind/priority enums, per-run cap, duplicate titles rejected. Returns the queued run id.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        kind: {
          type: "string",
          enum: ["bugfix", "feature", "refactor", "docs", "chore"],
        },
        priority: {
          type: "string",
          enum: ["low", "normal", "high", "urgent"],
        },
      },
      required: ["title", "description", "kind", "priority"],
    },
    execute: async (_id: string, params: unknown) => {
      const r = await submit(params as TriageTaskInput);
      return {
        content: [{ type: "text", text: JSON.stringify(r) }],
        details: r,
      };
    },
  });
  const makeListRecentTasksTool = (list: RecentTaskLister) => ({
    name: "list_recent_tasks",
    label: "list_recent_tasks",
    description:
      "List recent runs in this workspace (run id, task title, status) to avoid duplicates.",
    parameters: {
      type: "object",
      properties: { limit: { type: "number" } },
    },
    execute: async (_id: string, params: unknown) => {
      const list2 = await list((params as { limit?: number }).limit ?? 20);
      return {
        content: [{ type: "text", text: JSON.stringify(list2) }],
        details: list2,
      };
    },
  });
  const nativeTools = [
    ...(submitTask ? [makeSubmitTaskTool(submitTask)] : []),
    ...(listRecentTasks ? [makeListRecentTasksTool(listRecentTasks)] : []),
  ];
  const customTools = [
    ...captureTools,
    ...nativeTools,
    ...(req.coderCheck.length
      ? [runCheckToolDefinition(req.coderCheck, req.cwd, 120)]
      : []),
  ];
  const settingsManager = pi.SettingsManager.inMemory({
    compaction: { enabled: true },
    retry: { enabled: true, maxRetries: 2 },
  });
  if (mcpServers.length) {
    try {
      settingsManager.applyOverrides?.({
        defaultTools: ["+codemode", "+tool_search"],
      });
    } catch {
      /* codemode/tool_search activation is best-effort via the tool allowlist below */
    }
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
      ...(req.coderCheck.length ? ["run_check"] : []),
      ...(req.captureTool ? [req.captureTool.name] : []),
      ...(req.submitTask ? ["submit_task"] : []),
      ...(req.listRecentTasks ? ["list_recent_tasks"] : []),
      ...(mcpServers.length ? ["codemode", "tool_search", "mcp__*"] : []),
    ],
    customTools,
  });
  const session = result.session;
  if (mcpRegisterErrors.length) {
    req.onEvent?.({
      type: "mcp_unavailable",
      error: `MCP server registration failed (${mcpRegisterErrors.join("; ")}); continuing without those servers`,
    });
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
  const allMessages = () =>
    (session.messages ?? session.state?.messages ?? []) as unknown[];
  const sessionModel = (
    session as unknown as { model?: { provider?: string; id?: string } }
  ).model;
  const modelLabel = sessionModel
    ? `${sessionModel.provider ?? ""}/${sessionModel.id ?? ""}`.replace(
        /^\//,
        "",
      )
    : undefined;
  return {
    prompt: (t: string) => {
      captureSlot.value = undefined;
      return session.prompt(t);
    },
    lastText: () => extractLastText(allMessages()),
    usage: () => extractUsage(allMessages()),
    dispose: () => session.dispose(),
    abort: () => {
      void session.abort();
    },
    modelLabel: modelLabel || undefined,
    capturedResult: () => captureSlot.value,
  };
};
