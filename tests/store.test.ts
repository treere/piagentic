import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { emptyResult } from "../src/models.js";
import { computeStats, RunStore } from "../src/store.js";

describe("RunStore", () => {
  it("creates parent directories and opens in WAL mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-store-"));
    const path = join(dir, "nested", "runs.db");
    const store = new RunStore(path);
    store.close();
    const db = new DatabaseSync(path);
    const row = db.prepare("PRAGMA journal_mode").get() as {
      journal_mode: string;
    };
    db.close();
    expect(row.journal_mode).toBe("wal");
  });

  it("aggregates token usage overall, per model and per workspace", () => {
    const dir = mkdtempSync(join(tmpdir(), "piagentic-stats-"));
    const store = new RunStore(join(dir, "runs.db"));
    const wsA = join(dir, "repo-a");
    const wsB = join(dir, "repo-b");
    const seed = (id: string, ws: string) => {
      const result = {
        ...emptyResult("task", ws),
        runId: id,
        outcome: "DONE" as const,
        phase: "done" as const,
      };
      store.upsertRun({
        result,
        request: null,
        status: "DONE",
        promoted: false,
      });
      return id;
    };
    const stepEv = (
      runId: string,
      data: Record<string, unknown>,
      kind = "step",
    ) =>
      store.addEvent({
        runId,
        ts: new Date().toISOString(),
        kind,
        step: "implement",
        data,
      });

    const a = seed("run-a", wsA);
    stepEv(a, { model: "prov/m1", tokens_in: 100, tokens_out: 20 });
    stepEv(a, { model: "prov/m2", tokens_in: 50, tokens_out: 10 });
    stepEv(a, { model: "prov/m1" }); // provider omitted usage -> ignored
    stepEv(
      a,
      { model: "prov/m1", tokens_in: 999, tokens_out: 999 },
      "agent_event",
    ); // non-step -> ignored

    const b = seed("run-b", wsB);
    stepEv(b, { model: "prov/m1", tokens_in: 30, tokens_out: 5 });
    stepEv(b, { tokens_in: 7, tokens_out: 3 }); // no model -> "unknown"

    const stats = computeStats(store);
    expect(stats.total).toBe(2);
    expect(stats.tokens.input).toBe(100 + 50 + 30 + 7);
    expect(stats.tokens.output).toBe(20 + 10 + 5 + 3);
    expect(stats.tokens.byModel).toEqual([
      { model: "prov/m1", tokens: 120 + 35 },
      { model: "prov/m2", tokens: 60 },
      { model: "unknown", tokens: 10 },
    ]);
    expect(stats.tokens.byWorkspace).toEqual([
      { workspace: wsA, tokens: 180 },
      { workspace: wsB, tokens: 45 },
    ]);

    const onlyA = computeStats(store, wsA);
    expect(onlyA.tokens.input).toBe(150);
    expect(onlyA.tokens.byWorkspace).toEqual([{ workspace: wsA, tokens: 180 }]);
    store.close();
  });
});
