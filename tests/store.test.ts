import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RunStore } from "../src/store.js";

describe("RunStore", () => {
  it("creates parent directories and opens in WAL mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-store-"));
    const path = join(dir, "nested", "runs.db");
    const store = new RunStore(path);
    store.close();
    const db = new DatabaseSync(path);
    const row = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
    db.close();
    expect(row.journal_mode).toBe("wal");
  });
});
