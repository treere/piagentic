import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunStore } from "../../src/store.js";

/** Shared scratch git repo factory for tests (deterministic, offline). */
export function makeRepo(
  opts: { prefix?: string; envContent?: string | null } = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), opts.prefix ?? "piagentic-repo-"));
  const g = (...a: string[]) =>
    spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "Tester");
  writeFileSync(join(dir, "README.md"), "# demo\n");
  if (opts.envContent != null)
    writeFileSync(join(dir, ".env"), opts.envContent);
  g("add", "-A");
  g("commit", "-m", "init");
  return dir;
}

/** Write pipeline.toml at the repo root and commit it (clean tree for runs). */
export function commitPipeline(repo: string, pipeline: string): string {
  const cfgPath = join(repo, "pipeline.toml");
  writeFileSync(cfgPath, pipeline);
  spawnSync("git", ["add", "-A"], { cwd: repo });
  spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
  return cfgPath;
}

/** Poll fn (sync or async) until it returns a truthy value or timeout. */
export async function waitFor<T>(
  fn: () =>
    | T
    | undefined
    | null
    | false
    | Promise<T | undefined | null | false>,
  timeoutMs = 20000,
  intervalMs = 50,
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

export async function waitForStatus(
  store: RunStore,
  id: string,
  status: string,
): Promise<void> {
  await waitFor(() => store.getRun(id)?.status === status || undefined);
}

/** Extract the "Task: …" line from a coder brief prompt. */
export const taskOf = (prompt: string): string =>
  prompt.match(/^Task: (.+)$/m)?.[1]?.trim() ?? "?";
