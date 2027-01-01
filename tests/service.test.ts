import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ServiceOptions, startService } from "../src/service.js";
import { makeRepo, waitFor } from "./helpers/repo.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

const PIPELINE = `
[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[[steps]]
name = "test"
uses = "command"
verify = true
phase = "test"
argv = ["node", "--input-type=module", "-e", "import {readFileSync} from 'node:fs'; process.exit(readFileSync('result.txt','utf8').includes('bad') ? 1 : 0)"]

[[steps]]
name = "integrate"
uses = "integrate"
phase = "integrate"

[done_when]
plan = false
tests_passed = true
approved = false
committed = true
`;

const state: { block: Promise<void> | null } = { block: null };
let writeCounter = 0;
const { factory } = scriptedFactory(async ({ prompt }) => {
  if (state.block) await state.block;
  const bad = /^Task: .*bad/m.test(prompt);
  return {
    writes: { "result.txt": bad ? "bad" : `good-${++writeCounter}` },
    usage: { input: 1, output: 1 },
    text: json({ summary: "ok", changed_files: ["result.txt"] }),
  };
});

let repo: string;
let repoB: string;
let cfgPath: string;
let svc: Awaited<ReturnType<typeof startService>>;
let base: string;

async function getJson(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: any }> {
  const r = await fetch(`${base}${path}`, init);
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function submit(
  task: string,
  dir: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const r = await fetch(`${base}/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ task, dir, ...extra }),
  });
  expect(r.status).toBe(202);
  return ((await r.json()) as { run_id: string }).run_id;
}
async function runOutcome(id: string): Promise<string | undefined> {
  const { body } = await getJson(`/runs/${id}`);
  return body?.status === "DONE" ||
    body?.status === "FAILED" ||
    body?.status === "CANCELLED"
    ? body.status
    : undefined;
}

beforeAll(async () => {
  repo = makeRepo({ prefix: "piagentic-svc-a-" });
  repoB = makeRepo({ prefix: "piagentic-svc-b-" });
  cfgPath = join(repo, ".piagentic", "pipeline.toml");
  mkdirSync(join(repo, ".piagentic"), { recursive: true });
  writeFileSync(cfgPath, PIPELINE);
  spawnSync("git", ["add", "-A"], { cwd: repo });
  spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
  svc = await startService({
    storePath: `${repo}-runs.db`,
    port: 0,
    host: "127.0.0.1",
    workers: 4,
    token: null,
    allowedRoots: [repo, repoB],
    configPath: cfgPath,
    sessionFactory: factory,
  });
  base = `http://127.0.0.1:${svc.port}`;
});
afterAll(async () => {
  await svc.close();
});

describe("service HTTP contracts", () => {
  it("health and projects payloads have the dashboard shapes", async () => {
    const health = await getJson("/health");
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);

    const id = await submit("good task", repo);
    await waitFor(() =>
      runOutcome(id).then((s) => (s === "DONE" ? true : undefined)),
    );

    const projects = await getJson("/projects");
    expect(projects.status).toBe(200);
    const proj = (projects.body as any[]).find((p) => p.path === repo);
    expect(proj).toBeTruthy();
    expect(typeof proj.runs).toBe("number");
    expect(proj.runs).toBeGreaterThanOrEqual(1);
    expect(proj.tokens).toBeGreaterThan(0);
    expect(proj.has_config).toBe(true);
    expect(proj.config_source).toContain("pipeline.toml");
    expect(proj.last_outcome).toBe("DONE");

    const cfg = await getJson(`/projects/${proj.id}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body.config.steps.map((s: any) => s.name)).toContain(
      "implement",
    );
    expect(cfg.body.config.done_when.tests_passed).toBe(true);
    expect(
      cfg.body.files.some(
        (f: any) =>
          f.path.includes("pipeline.toml") && f.content.includes("implement"),
      ),
    ).toBe(true);
  }, 60000);

  it("memory entry endpoints are gone (404)", async () => {
    const projects = await getJson("/projects");
    const proj = (projects.body as any[]).find((p) => p.path === repo);
    expect((await getJson(`/projects/${proj.id}/memory`)).status).toBe(404);
    const del = await fetch(`${base}/projects/${proj.id}/memory/someid`, {
      method: "DELETE",
    });
    expect(del.status).toBe(404);
  }, 60000);

  it("queue envelope, cancel of a queued run, and diff shape", async () => {
    let release!: () => void;
    state.block = new Promise<void>((r) => {
      release = r;
    });
    try {
      const first = await submit("good task blocks", repo);
      await waitFor(async () => {
        const h = await getJson("/health");
        return h.body.active >= 1 ? true : undefined;
      });
      const secondResp = await fetch(`${base}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: "good task queued", dir: repo }),
      });
      expect(secondResp.status).toBe(202);
      const secondBody = (await secondResp.json()) as {
        run_id: string;
        queue_position: number | null;
      };
      expect(secondBody.queue_position).toBe(1);
      const second = secondBody.run_id;
      const q = await getJson("/queue");
      expect(q.status).toBe(200);
      expect(Array.isArray(q.body.queue)).toBe(true);
      const entry = (q.body.queue as any[]).find((e) => e.run_id === second);
      expect(entry).toBeTruthy();
      expect(entry.position_in_workspace).toBe(1);

      const cancel = await fetch(`${base}/runs/${second}`, {
        method: "DELETE",
      });
      expect(cancel.status).toBe(202);
      state.block = null;
      release();
      await waitFor(() =>
        runOutcome(first).then((s) => (s === "DONE" ? true : undefined)),
      );
      const cancelled = await getJson(`/runs/${second}`);
      expect(cancelled.body.status).toBe("CANCELLED");

      const diff = await getJson(`/runs/${first}/diff`);
      expect(diff.status).toBe(200);
      expect(diff.body.files.some((f: any) => f.path === "result.txt")).toBe(
        true,
      );
      expect(typeof diff.body.base).toBe("string");
      expect(diff.body.diff).toContain("result.txt");
    } finally {
      state.block = null;
    }
  }, 60000);

  it("retry endpoint resubmits with stored parameters under a new id", async () => {
    const first = await submit("good task retry me", repo);
    await waitFor(() =>
      runOutcome(first).then((s) => (s === "DONE" ? true : undefined)),
    );
    const r = await fetch(`${base}/runs/${first}/retry`, { method: "POST" });
    expect(r.status).toBe(202);
    const { run_id: newId } = (await r.json()) as { run_id: string };
    expect(newId).not.toBe(first);
    await waitFor(() =>
      runOutcome(newId).then((s) => (s === "DONE" ? true : undefined)),
    );
    const orig = await getJson(`/runs/${first}`);
    expect(orig.body.task).toBe("good task retry me");
  }, 60000);

  it("submit validation: missing task and outside allowed roots are 422", async () => {
    const noTask = await fetch(`${base}/runs`, {
      method: "POST",
      body: JSON.stringify({ dir: repo }),
    });
    expect(noTask.status).toBe(422);
    const outside = await fetch(`${base}/runs`, {
      method: "POST",
      body: JSON.stringify({ task: "x", dir: "/tmp" }),
    });
    expect(outside.status).toBe(422);
    const unknown = await getJson("/runs/zzzzzzzzzz");
    expect(unknown.status).toBe(404);
  }, 60000);

  it("events SSE replays stored events for a finished run and closes", async () => {
    const id = await submit("good task events", repo);
    await waitFor(() =>
      runOutcome(id).then((s) => (s === "DONE" ? true : undefined)),
    );
    const text = await (await fetch(`${base}/runs/${id}/events`)).text();
    expect(text).toContain("data:");
    expect(text).toContain("step_started");
    expect(text).toContain("run_finished");
  }, 60000);

  it("token auth: 401 without header, 200 with x-piagentic-token", async () => {
    const opts: ServiceOptions = {
      storePath: `${repo}-token.db`,
      port: 0,
      host: "127.0.0.1",
      workers: 1,
      token: "s3cret",
      allowedRoots: [repo],
      configPath: cfgPath,
      sessionFactory: factory,
    };
    const svc2 = await startService(opts);
    try {
      const b2 = `http://127.0.0.1:${svc2.port}`;
      expect((await fetch(`${b2}/runs`)).status).toBe(401);
      expect(
        (
          await fetch(`${b2}/runs`, {
            headers: { "x-piagentic-token": "wrong" },
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await fetch(`${b2}/runs`, {
            headers: { "x-piagentic-token": "s3cret" },
          })
        ).status,
      ).toBe(200);
    } finally {
      await svc2.close();
    }
  }, 60000);

  it("submit honors per-request config_path over the daemon default", async () => {
    const altPath = join(repo, "..", `alt-pipeline-${process.pid}.toml`);
    writeFileSync(
      altPath,
      `
[[steps]]
name = "mark"
uses = "command"
argv = ["node", "-e", "require('node:fs').writeFileSync('alt.txt', 'x\\\\n')"]

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`,
    );
    const r = await fetch(`${base}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "alt pipeline run",
        dir: repo,
        config_path: altPath,
      }),
    });
    expect(r.status).toBe(202);
    const { run_id } = (await r.json()) as { run_id: string };
    await waitFor(() =>
      runOutcome(run_id).then((s) => (s === "DONE" ? true : undefined)),
    );
    expect(existsSync(join(repo, "alt.txt"))).toBe(true);
  }, 60000);

  it("project registry: explicit register/unregister with validation", async () => {
    const sub = join(repo, "subproj");
    mkdirSync(join(sub, ".piagentic"), { recursive: true });
    writeFileSync(
      join(sub, ".piagentic", "pipeline.toml"),
      `[[steps]]\nname = "only"\nuses = "command"\nargv = ["true"]\n`,
    );
    const reg = await fetch(`${base}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: sub }),
    });
    expect(reg.status).toBe(200);
    const regBody = (await reg.json()) as { id: string; path: string };
    expect(regBody.path).toBe(sub);

    const listed = await getJson("/projects");
    expect((listed.body as any[]).some((pr) => pr.path === sub)).toBe(true);

    const del = await fetch(`${base}/projects/${regBody.id}`, {
      method: "DELETE",
    });
    expect(del.status).toBe(200);
    const after = await getJson("/projects");
    expect((after.body as any[]).some((pr) => pr.path === sub)).toBe(false);
    const delAgain = await fetch(`${base}/projects/${regBody.id}`, {
      method: "DELETE",
    });
    expect(delAgain.status).toBe(404);

    const missing = await fetch(`${base}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/nonexistent-piagentic-xyz" }),
    });
    expect(missing.status).toBe(422);

    const plain = join(repo, "plaindir");
    mkdirSync(plain, { recursive: true });
    const notProject = await fetch(`${base}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: plain }),
    });
    expect(notProject.status).toBe(422);
  }, 60000);

  it("project registry: submit auto-registers a workspace created after startup", async () => {
    const subws = join(repo, "subws");
    mkdirSync(subws, { recursive: true });
    const g = (...a: string[]) =>
      spawnSync("git", a, { cwd: subws, encoding: "utf8" });
    g("init", "-b", "main");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "Tester");
    writeFileSync(join(subws, "README.md"), "# sub\n");
    g("add", "-A");
    g("commit", "-m", "init");

    const before = await getJson("/projects");
    expect((before.body as any[]).some((pr) => pr.path === subws)).toBe(false);

    const id = await submit("good task", subws);
    await waitFor(() =>
      runOutcome(id).then((st) => (st === "DONE" ? true : undefined)),
    );

    const after = await getJson("/projects");
    expect((after.body as any[]).some((pr) => pr.path === subws)).toBe(true);
  }, 60000);

  it("project registry: startup seeding finds nested git and config-only projects", async () => {
    const root = mkdtempSync(join(tmpdir(), "piagentic-seed-"));
    const gitProj = join(root, "a", "b", "gitproj");
    mkdirSync(join(gitProj, ".git"), { recursive: true });
    const cfgProj = join(root, "x", "y", "cfgproj");
    mkdirSync(join(cfgProj, ".piagentic"), { recursive: true });
    writeFileSync(
      join(cfgProj, ".piagentic", "pipeline.toml"),
      `[[steps]]\nname = "only"\nuses = "command"\nargv = ["true"]\n`,
    );
    const svc2 = await startService({
      storePath: join(root, "seed.db"),
      port: 0,
      host: "127.0.0.1",
      workers: 1,
      token: null,
      allowedRoots: [root],
      configPath: null,
      sessionFactory: factory,
    });
    try {
      const r = await fetch(`http://127.0.0.1:${svc2.port}/projects`);
      const body = (await r.json()) as { path: string }[];
      const paths = body.map((pr) => pr.path);
      expect(paths).toContain(gitProj);
      expect(paths).toContain(cfgProj);
    } finally {
      await svc2.close();
    }
  }, 60000);

  it("stats endpoint aggregates runs and scopes by workspace", async () => {
    const all = await getJson("/stats");
    expect(all.status).toBe(200);
    expect(all.body.total).toBeGreaterThanOrEqual(1);
    expect(all.body.done).toBeGreaterThanOrEqual(1);
    const scoped = await getJson(
      `/stats?workspace=${encodeURIComponent(repo)}`,
    );
    expect(scoped.status).toBe(200);
    expect(scoped.body.total).toBeGreaterThanOrEqual(1);
    expect(scoped.body.tokens.input).toBeGreaterThanOrEqual(1);
  }, 60000);

  it("validate-config, init and cleanup-branches run daemon-side", async () => {
    const post = async (path: string, body: object) => {
      const r = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: (await r.json()) as any };
    };

    const ok = await post("/validate-config", { path: repo });
    expect(ok.status).toBe(200);
    expect(ok.body.valid).toBe(true);

    const badPath = join(repo, "bad.toml");
    writeFileSync(badPath, "this is = = not toml [[[");
    const bad = await post("/validate-config", { path: badPath });
    expect(bad.status).toBe(422);
    const missing = await post("/validate-config", {
      path: "/nonexistent-piagentic-xyz.toml",
    });
    expect(missing.status).toBe(422);

    const newDir = join(repo, "initproj");
    const init1 = await post("/init", { dir: newDir });
    expect(init1.status).toBe(200);
    expect(init1.body.created).toBe(true);
    expect(existsSync(join(newDir, ".piagentic", "pipeline.toml"))).toBe(true);
    const init2 = await post("/init", { dir: newDir });
    expect(init2.body.created).toBe(false);

    spawnSync("git", ["branch", "agent/test-merged"], { cwd: repo });
    const dry = await post("/cleanup-branches", { dir: repo, dry_run: true });
    expect(dry.status).toBe(200);
    expect(dry.body.branches).toContain("agent/test-merged");
    expect(dry.body.deleted).toBe(0);
    const gone = await post("/cleanup-branches", {
      dir: repo,
      dry_run: false,
    });
    expect(gone.body.deleted).toBeGreaterThanOrEqual(1);
    const listed = spawnSync("git", ["branch", "--list", "agent/test-merged"], {
      cwd: repo,
      encoding: "utf8",
    }).stdout.trim();
    expect(listed).toBe("");
  }, 60000);

  it("prune previews by dry-run and deletes only terminal runs", async () => {
    const dry = await fetch(`${base}/prune`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ older_than_days: 0, dry_run: true }),
    });
    const dryBody = (await dry.json()) as { count: number; deleted: boolean };
    expect(dry.status).toBe(200);
    expect(dryBody.count).toBeGreaterThanOrEqual(1);
    expect(dryBody.deleted).toBe(false);
    const gone = await fetch(`${base}/prune`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ older_than_days: 0, dry_run: false }),
    });
    const goneBody = (await gone.json()) as { count: number; deleted: boolean };
    expect(gone.status).toBe(200);
    expect(goneBody.count).toBeGreaterThanOrEqual(1);
    expect(goneBody.deleted).toBe(true);
    const stats = await getJson("/stats");
    expect(stats.body.total).toBe(0);
  }, 60000);
});
