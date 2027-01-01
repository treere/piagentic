import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { runTaskEntry } from "../src/api.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import {
  acquireWorkspaceLock,
  WorkspaceLockBusyError,
  workspaceLockPath,
} from "../src/workspace-lock.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

function tmpWs(): string {
  return mkdtempSync(join(tmpdir(), "piagentic-lock-"));
}

function makeGitRepo(): string {
  const dir = tmpWs();
  const g = (...a: string[]) =>
    spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  g("init", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "Tester");
  writeFileSync(join(dir, "README.md"), "# demo\n");
  g("add", "-A");
  g("commit", "-m", "init");
  return dir;
}

describe("workspace file lock", () => {
  it("exclusivity: second acquire fails while held, succeeds after release", () => {
    const ws = tmpWs();
    const lock = acquireWorkspaceLock(ws);
    expect(existsSync(lock.path)).toBe(true);
    expect(() => acquireWorkspaceLock(ws)).toThrow(WorkspaceLockBusyError);
    lock.release();
    expect(existsSync(lock.path)).toBe(false);
    const again = acquireWorkspaceLock(ws);
    again.release();
  });

  it("different workspaces get different lock files", () => {
    expect(workspaceLockPath("/tmp/a")).not.toBe(workspaceLockPath("/tmp/b"));
    expect(workspaceLockPath("/tmp/a")).toBe(workspaceLockPath("/tmp/a"));
  });

  it("release does not delete someone else's lock", () => {
    const ws = tmpWs();
    const lock = acquireWorkspaceLock(ws, "mine");
    writeFileSync(
      lock.path,
      JSON.stringify({
        pid: process.pid,
        token: "theirs",
        startedAt: new Date().toISOString(),
      }),
    );
    lock.release();
    expect(existsSync(lock.path)).toBe(true);
    const holder = JSON.parse(readFileSync(lock.path, "utf8")) as {
      token: string;
    };
    expect(holder.token).toBe("theirs");
  });

  it("steals a lock whose holder pid is dead", () => {
    const ws = tmpWs();
    const path = workspaceLockPath(ws);
    writeFileSync(
      path,
      JSON.stringify({
        pid: 999999999,
        token: "dead",
        startedAt: new Date().toISOString(),
      }),
    );
    const lock = acquireWorkspaceLock(ws);
    expect(lock.token).not.toBe("dead");
    lock.release();
  });

  it("steals an unreadable lock file older than 5s", () => {
    const ws = tmpWs();
    const path = workspaceLockPath(ws);
    writeFileSync(path, "not json");
    const old = new Date(Date.now() - 60000);
    utimesSync(path, old, old);
    const lock = acquireWorkspaceLock(ws);
    lock.release();
  });

  it("cross-process: another process holding the lock blocks us until it dies", async () => {
    const ws = tmpWs();
    const childScript = join(ws, "holder.mts");
    const lockModule = pathToFileURL(
      join(process.cwd(), "src", "workspace-lock.ts"),
    ).href;
    writeFileSync(
      childScript,
      `
      import { acquireWorkspaceLock } from ${JSON.stringify(lockModule)};
      acquireWorkspaceLock(process.argv[2]);
      console.log("ACQUIRED");
      setTimeout(() => {}, 60000);
    `,
    );
    // Spawn node directly (not the tsx launcher) so the pid in the lock
    // file is the child we kill — no orphaned grandchild holding it.
    const child = spawn(
      process.execPath,
      ["--import", "tsx", childScript, ws],
      { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] },
    );
    try {
      const acquired = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 20000);
        child.stdout.on("data", (d) => {
          if (String(d).includes("ACQUIRED")) {
            clearTimeout(timer);
            resolve(true);
          }
        });
        child.on("exit", () => {
          clearTimeout(timer);
          resolve(false);
        });
      });
      expect(acquired).toBe(true);
      expect(() => acquireWorkspaceLock(ws)).toThrow(WorkspaceLockBusyError);
      child.kill("SIGKILL");
      await new Promise((r) => child.on("exit", r));
      // Holder is dead: the stale lock is stolen.
      const lock = acquireWorkspaceLock(ws);
      lock.release();
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }, 60000);
});

describe("same-process exclusivity via file lock", () => {
  it("a second run on the same workspace is rejected while the first is executing", async () => {
    const repo = makeGitRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(
      cfgPath,
      `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`,
    );
    spawnSync("git", ["add", "-A"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });

    let releaseBlock!: () => void;
    const block = new Promise<void>((r) => {
      releaseBlock = r;
    });
    const { factory, started } = scriptedFactory(() => ({
      awaitUntil: block,
      writes: { "hello.txt": "hello\n" },
      text: json({ summary: "ok", changed_files: ["hello.txt"] }),
    }));

    const first = runTaskEntry(
      "Add hello",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: factory,
      },
    );
    // Wait until the first run is inside its (blocked) coder call.
    for (let i = 0; i < 200 && started.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(started.length).toBeGreaterThan(0);

    await expect(
      runTaskEntry(
        "Add hello again",
        repo,
        { ...DEFAULT_RUN_CONFIG },
        {
          configPath: cfgPath,
          sessionFactory: factory,
        },
      ),
    ).rejects.toThrow(/locked by pid/);

    releaseBlock();
    const firstResult = await first;
    expect(firstResult.outcome).toBe("DONE");
  }, 60000);
});
