import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunConfig, RunResult } from "./models.js";
import { runTask, type RunEvent, type RunOptions } from "./orchestrator.js";
import { resolvePipeline } from "./config.js";
import { RunStore, memoryDigest, type RunRecord } from "./store.js";
import type { SessionFactory } from "./agent-session.js";

export function loadDotEnv(dir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const cand of [join(dir, ".env"), join(process.cwd(), ".env")]) {
    if (!existsSync(cand)) continue;
    for (const line of readFileSync(cand, "utf8").split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    break;
  }
  return env;
}

export interface RunTaskOptions {
  configPath?: string | null;
  storePath?: string | null;
  sessionFactory: SessionFactory;
  approve?: RunOptions["approve"];
  humanGate?: RunOptions["humanGate"];
  resume?: RunOptions["resume"];
  signal?: AbortSignal;
  onEvent?: (e: RunEvent) => void;
  useMemory?: boolean;
}

/** Core entry point (mirrors the original dev-swarm run_task). */
export async function runTaskEntry(task: string, workspaceDir: string, config: RunConfig, opts: RunTaskOptions): Promise<RunResult> {
  const pipeline = resolvePipeline(workspaceDir, opts.configPath, config.pipelineName);
  const env = loadDotEnv(workspaceDir);
  let store: RunStore | null = null;
  if (opts.storePath) store = new RunStore(opts.storePath);
  const digest = store && opts.useMemory !== false ? memoryDigest(store, workspaceDir) : "";
  let result: RunResult;
  try {
    result = await runTask(task, workspaceDir, config, {
      pipeline,
      sessionFactory: opts.sessionFactory,
      env,
      memoryDigest: digest,
      approve: opts.approve,
      humanGate: opts.humanGate,
      resume: opts.resume,
      signal: opts.signal,
      onEvent: (e) => {
        store?.addEvent(e);
        opts.onEvent?.(e);
      },
    });
    if (store) {
      const rec: RunRecord = {
        result,
        status: result.outcome === "DONE" ? "DONE" : result.outcome === "CANCELLED" ? "CANCELLED" : result.outcome === "SUSPENDED" ? "AWAITING_HUMAN" : "FAILED",
        promoted: false,
        gate: result.suspension?.gate ?? null,
        resume: result.suspension?.resume ?? null,
        request: { task, workspaceDir, config, configPath: opts.configPath ?? null },
      };
      store.upsertRun(rec);
    }
    return result;
  } finally {
    store?.close();
  }
}
