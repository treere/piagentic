import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionFactory } from "../../src/agent-session.js";
import { Executor } from "../../src/executor.js";
import type { RunConfig, RunResult } from "../../src/models.js";
import { prepareRun, type RunEvent, runTask } from "../../src/orchestrator.js";
import { type RunRecord, RunStore } from "../../src/store.js";
import { waitFor } from "./repo.js";

export interface RunOpts {
  configPath?: string | null;
  sessionFactory: SessionFactory;
  storePath?: string;
  onEvent?: (e: RunEvent) => void;
}

export interface ExecutorRun {
  store: RunStore;
  executor: Executor;
  id: string;
}

/** Submit through a real Executor (the daemon's engine) with a throwaway store. */
export function submitViaExecutor(
  task: string,
  workspaceDir: string,
  config: RunConfig,
  opts: RunOpts,
): ExecutorRun {
  const store = new RunStore(
    opts.storePath ??
      join(mkdtempSync(join(tmpdir(), "piagentic-exec-test-")), "runs.db"),
  );
  const executor = new Executor(
    store,
    opts.sessionFactory,
    2,
    opts.configPath ?? null,
  );
  if (opts.onEvent) executor.onEvent(opts.onEvent);
  const rec = executor.submit({
    task,
    workspaceDir,
    config,
    configPath: opts.configPath ?? null,
  });
  return { store, executor, id: rec.result.runId };
}

const TERMINAL = ["DONE", "FAILED", "CANCELLED", "INTERRUPTED"];

/** Wait for a terminal status and return the stored result. */
export async function outcomeOf(run: ExecutorRun): Promise<RunResult> {
  const rec = await waitFor(() => {
    const r = run.store.getRun(run.id);
    return r && TERMINAL.includes(r.status) ? r : undefined;
  });
  return rec.result;
}

/** Wait until the run is suspended at a human gate; returns its record. */
export async function suspendedOf(run: ExecutorRun): Promise<RunRecord> {
  return waitFor(() => {
    const r = run.store.getRun(run.id);
    return r?.status === "AWAITING_HUMAN" ? r : undefined;
  });
}

/** Blocking convenience: submit via executor and wait for the terminal result. */
export async function runViaExecutor(
  task: string,
  workspaceDir: string,
  config: RunConfig,
  opts: RunOpts,
): Promise<RunResult> {
  return outcomeOf(submitViaExecutor(task, workspaceDir, config, opts));
}

/**
 * Direct orchestrator call with no executor — used only by the
 * workspace-lock contention test, which needs two unqueued runs.
 */
export async function runDirect(
  task: string,
  workspaceDir: string,
  config: RunConfig,
  opts: { configPath?: string | null; sessionFactory: SessionFactory },
): Promise<RunResult> {
  const { pipeline, env } = prepareRun(
    workspaceDir,
    opts.configPath ?? null,
    config.pipelineName,
  );
  return runTask(task, workspaceDir, config, {
    pipeline,
    env,
    sessionFactory: opts.sessionFactory,
  });
}
