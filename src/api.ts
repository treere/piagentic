import type { SessionFactory } from "./agent-session.js";
import type { RunConfig, RunResult } from "./models.js";
import {
  prepareRun,
  type RunEvent,
  type RunOptions,
  runTask,
} from "./orchestrator.js";
import { type RunRecord, RunStore, statusForOutcome } from "./store.js";

export interface RunTaskOptions {
  configPath?: string | null;
  storePath?: string | null;
  sessionFactory: SessionFactory;
  humanGate?: RunOptions["humanGate"];
  resume?: RunOptions["resume"];
  signal?: AbortSignal;
  onEvent?: (e: RunEvent) => void;
}

/** Core entry point (mirrors the original dev-swarm run_task). */
export async function runTaskEntry(
  task: string,
  workspaceDir: string,
  config: RunConfig,
  opts: RunTaskOptions,
): Promise<RunResult> {
  const { pipeline, env } = prepareRun(
    workspaceDir,
    opts.configPath,
    config.pipelineName,
  );
  let store: RunStore | null = null;
  if (opts.storePath) store = new RunStore(opts.storePath);
  let result: RunResult;
  try {
    result = await runTask(task, workspaceDir, config, {
      pipeline,
      sessionFactory: opts.sessionFactory,
      env,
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
        status: statusForOutcome(result.outcome),
        promoted: false,
        request: {
          task,
          workspaceDir,
          config,
          configPath: opts.configPath ?? null,
        },
      };
      store.upsertRun(rec);
    }
    return result;
  } finally {
    store?.close();
  }
}
