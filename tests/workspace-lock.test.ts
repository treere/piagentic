import { spawn } from "node:child_process";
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
import {
  acquireWorkspaceLock,
  WorkspaceLockBusyError,
  workspaceLockPath,
} from "../src/workspace-lock.js";

function tmpWs(): string {
  return mkdtempSync(join(tmpdir(), "piagentic-lock-"));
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
