import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export class WorkspaceLockBusyError extends Error {}

export interface WorkspaceLock {
  token: string;
  path: string;
  release(): void;
}

export function workspaceLockPath(ws: string): string {
  const hash = createHash("sha256")
    .update(resolve(ws))
    .digest("hex")
    .slice(0, 16);
  return join(tmpdir(), `piagentic-ws-${hash}.lock`);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
}

interface LockHolder {
  pid?: number;
  token?: string;
  startedAt?: string;
}

function readHolder(path: string): LockHolder | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as LockHolder;
  } catch {
    return null;
  }
}

/**
 * Acquire the cross-process workspace lock. Throws WorkspaceLockBusyError
 * when a live process holds it. A lock whose holder pid is dead is stolen.
 */
export function acquireWorkspaceLock(
  ws: string,
  token?: string,
): WorkspaceLock {
  const path = workspaceLockPath(ws);
  const myToken =
    token ?? `${process.pid}:${Date.now()}:${randomBytes(4).toString("hex")}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, "wx");
      try {
        writeSync(
          fd,
          JSON.stringify({
            pid: process.pid,
            token: myToken,
            startedAt: new Date().toISOString(),
            workspace: resolve(ws),
          }),
        );
      } finally {
        closeSync(fd);
      }
      return {
        token: myToken,
        path,
        release() {
          const holder = readHolder(path);
          if (holder?.token === myToken) {
            try {
              unlinkSync(path);
            } catch {
              /* already gone */
            }
          }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const holder = readHolder(path);
      const staleUnreadable =
        !holder &&
        existsSync(path) &&
        Date.now() - statSync(path).mtimeMs > 5000;
      if (
        holder &&
        typeof holder.pid === "number" &&
        holder.pid !== process.pid &&
        !isPidAlive(holder.pid)
      ) {
        try {
          unlinkSync(path);
        } catch {
          /* race: another stealer may win */
        }
        continue;
      }
      if (staleUnreadable) {
        try {
          unlinkSync(path);
        } catch {
          /* race */
        }
        continue;
      }
      throw new WorkspaceLockBusyError(
        `workspace is locked by pid ${holder?.pid ?? "?"} (lock file ${path}); another piagentic process is working there`,
      );
    }
  }
  throw new WorkspaceLockBusyError(`workspace is locked (lock file ${path})`);
}
