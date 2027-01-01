import { describe, expect, it } from "vitest";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import { commitPipeline, makeRepo } from "./helpers/repo.js";
import { outcomeOf, submitViaExecutor } from "./helpers/run.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

const PIPELINE = `
[[agents]]
name = "triage"
capture_as = "none"
tools = ["read", "submit_task", "list_recent_tasks"]

[[steps]]
name = "triage"
uses = "agent.triage"

[[steps]]
name = "implement"
uses = "agent.coder"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`;

describe("scoped native submit_task / list_recent_tasks tools", () => {
  it("triage agent classifies, dedups and queues child runs linked to the parent", async () => {
    const repo = makeRepo({ prefix: "piagentic-triage-" });
    const cfgPath = commitPipeline(repo, PIPELINE);
    const seen: unknown[] = [];
    const { factory } = scriptedFactory(async (ctx) => {
      if (ctx.name === "triage" && ctx.prompt.includes("TRIAGE:")) {
        seen.push(await ctx.req.listRecentTasks?.(5));
        seen.push(
          await ctx.req.submitTask?.({
            title: "Fix login bug",
            description: "500 on submit",
            kind: "bugfix",
            priority: "high",
          }),
        );
        seen.push(
          await ctx.req.submitTask?.({
            title: "fix  login bug",
            description: "same thing again",
            kind: "bugfix",
            priority: "low",
          }),
        );
        seen.push(
          await ctx.req.submitTask?.({
            title: "Mystery",
            description: "x",
            kind: "wizard",
            priority: "high",
          }),
        );
        seen.push(
          await ctx.req.submitTask?.({
            title: "Add dark mode",
            description: "toggle in settings",
            kind: "feature",
            priority: "normal",
          }),
        );
        return { text: "triaged" };
      }
      return {
        writes: { "hello.txt": "hello\n" },
        text: json({ summary: "ok", changed_files: ["hello.txt"] }),
      };
    });

    const parent = submitViaExecutor(
      "TRIAGE: analyze feedback in feedback/",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      { configPath: cfgPath, sessionFactory: factory },
    );
    const parentResult = await outcomeOf(parent);
    expect(parentResult.outcome).toBe("DONE");

    expect(Array.isArray(seen[0])).toBe(true);
    const first = seen[1] as { run_id?: string };
    const dup = seen[2] as { error?: string };
    const badKind = seen[3] as { error?: string };
    const second = seen[4] as { run_id?: string };
    expect(typeof first.run_id).toBe("string");
    expect(dup.error).toContain("duplicate");
    expect(badKind.error).toContain("invalid kind");
    expect(typeof second.run_id).toBe("string");
    expect(second.run_id).not.toBe(first.run_id);

    const child1 = parent.store.getRun(first.run_id as string);
    expect(child1?.request?.parentRunId).toBe(parent.id);
    expect(child1?.request?.config.taskKind).toBe("bugfix");
    expect(child1?.request?.priority).toBe("high");
    expect(child1?.result.task.startsWith("Fix login bug")).toBe(true);

    const child2 = await outcomeOf({
      store: parent.store,
      executor: parent.executor,
      id: second.run_id as string,
    });
    expect(child2.outcome).toBe("DONE");
    const child2Rec = parent.store.getRun(second.run_id as string);
    expect(child2Rec?.request?.config.taskKind).toBe("feature");
    expect(child2Rec?.request?.parentRunId).toBe(parent.id);
  }, 60000);

  it("submission cap bounds a runaway triage agent", async () => {
    const repo = makeRepo({ prefix: "piagentic-triage-cap-" });
    const cfgPath = commitPipeline(repo, PIPELINE);
    const results: ({ run_id?: string; error?: string } | undefined)[] = [];
    const { factory } = scriptedFactory(async (ctx) => {
      if (ctx.name === "triage" && ctx.prompt.includes("TRIAGE:")) {
        for (let i = 1; i <= 21; i++) {
          results.push(
            await ctx.req.submitTask?.({
              title: `Task ${i}`,
              description: "generated",
              kind: "feature",
              priority: "normal",
            }),
          );
        }
        return { text: "triaged" };
      }
      return {
        writes: { "hello.txt": "hello\n" },
        text: json({ summary: "ok", changed_files: ["hello.txt"] }),
      };
    });

    const parent = submitViaExecutor(
      "TRIAGE: analyze feedback",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      { configPath: cfgPath, sessionFactory: factory },
    );
    const parentResult = await outcomeOf(parent);
    expect(parentResult.outcome).toBe("DONE");
    expect(typeof results[19]?.run_id).toBe("string");
    expect(results[20]?.error).toContain("cap");
  }, 60000);
});
