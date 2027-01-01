import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toMcpConfig } from "../src/agent-session.js";
import { runTaskEntry } from "../src/api.js";
import { parsePipeline } from "../src/config.js";
import { createMcpControlServer } from "../src/mcp-server.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import { startService } from "../src/service.js";
import { makeRepo, waitFor } from "./helpers/repo.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

describe("toMcpConfig mapping", () => {
  it("maps stdio and http definitions", () => {
    expect(
      toMcpConfig({
        command: "npx",
        args: ["-y", "srv"],
        env: { A: "1" },
        cwd: "/tmp",
        description: "d",
      }),
    ).toEqual({
      command: "npx",
      args: ["-y", "srv"],
      env: { A: "1" },
      cwd: "/tmp",
      description: "d",
    });
    expect(
      toMcpConfig({
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer x" },
      }),
    ).toEqual({
      url: "https://example.com/mcp",
      headers: { Authorization: "Bearer x" },
    });
    expect(() => toMcpConfig({})).toThrow(/command.*url/);
  });

  it("config parses env/headers tables under [mcp.servers.*]", () => {
    const cfg = parsePipeline(
      `
[mcp.servers.docs]
url = "https://example.com/mcp"
[mcp.servers.docs.headers]
Authorization = "Bearer token123"

[mcp.servers.local]
command = "node"
args = ["server.mjs"]
cwd = "/tmp/work"
[mcp.servers.local.env]
TOKEN = "abc"
`,
      "test",
    );
    expect(cfg.mcpServers.docs.url).toBe("https://example.com/mcp");
    expect(cfg.mcpServers.docs.headers).toEqual({
      Authorization: "Bearer token123",
    });
    expect(cfg.mcpServers.local.env).toEqual({ TOKEN: "abc" });
    expect(cfg.mcpServers.local.cwd).toBe("/tmp/work");
  });
});

describe("agent-side MCP wiring (orchestrator)", () => {
  const PIPELINE = (mcpList: string) => `
[mcp.servers.echo]
command = "node"
args = ["echo-server.mjs"]

[[agents]]
name = "coder"
capture_as = "changes"
mcp = [${mcpList}]

[[steps]]
name = "implement"
uses = "agent.coder"
phase = "implement"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`;
  const helloScripted = () =>
    scriptedFactory(() => ({
      writes: { "hello.txt": "hello\n" },
      text: json({ summary: "ok", changed_files: ["hello.txt"] }),
    }));

  it("passes resolved MCP servers to the session factory for agents that declare them", async () => {
    const repo = makeRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, PIPELINE('"echo"'));
    const scripted = helloScripted();
    const result = await runTaskEntry(
      "Add hello",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: scripted.factory,
      },
    );
    expect(result.outcome).toBe("DONE");
    expect(scripted.started).toHaveLength(1);
    expect(scripted.started[0].req.mcpServers).toEqual([
      { name: "echo", config: { command: "node", args: ["echo-server.mjs"] } },
    ]);
  }, 60000);

  it("unknown MCP server name fails the step loudly", async () => {
    const repo = makeRepo();
    const cfgPath = join(repo, "pipeline.toml");
    writeFileSync(cfgPath, PIPELINE('"nope"'));
    const scripted = helloScripted();
    const result = await runTaskEntry(
      "Add hello",
      repo,
      { ...DEFAULT_RUN_CONFIG },
      {
        configPath: cfgPath,
        sessionFactory: scripted.factory,
      },
    );
    expect(result.outcome).toBe("FAILED");
    expect(result.error).toContain("unknown MCP server 'nope'");
    expect(scripted.started).toHaveLength(0); // session never created
  }, 60000);
});

describe("MCP control shim (stateless client of the daemon)", () => {
  const SIMPLE_PIPELINE = `
[[steps]]
name = "implement"
uses = "agent.coder"

[done_when]
plan = false
tests_passed = false
approved = false
committed = false
`;
  let svc: Awaited<ReturnType<typeof startService>>;
  let repo: string;
  let client: Client;
  let deadClient: Client;

  const toolJson = async (
    c: Client,
    name: string,
    args: Record<string, unknown> = {},
  ) => {
    const r = await c.callTool({ name, arguments: args });
    const first = (r.content as { text?: string }[])[0];
    return JSON.parse(first?.text ?? "null");
  };

  beforeAll(async () => {
    repo = makeRepo({ prefix: "piagentic-mcp-shim-" });
    const cfgDir = join(repo, ".piagentic");
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, "pipeline.toml"), SIMPLE_PIPELINE);
    spawnSync("git", ["add", "-A"], { cwd: repo });
    spawnSync("git", ["commit", "-m", "pipeline"], { cwd: repo });
    const { factory } = scriptedFactory(() => ({
      writes: { "hello.txt": "hello\n" },
      text: json({ summary: "ok", changed_files: ["hello.txt"] }),
    }));
    svc = await startService({
      storePath: join(tmpdir(), `piagentic-mcp-shim-${process.pid}.db`),
      port: 0,
      host: "127.0.0.1",
      workers: 2,
      token: null,
      allowedRoots: [repo],
      configPath: null,
      sessionFactory: factory,
    });
    const base = `http://127.0.0.1:${svc.port}`;
    const link = async (serverUrl: string) => {
      const { server } = createMcpControlServer({ serverUrl });
      const [clientT, serverT] = InMemoryTransport.createLinkedPair();
      const c = new Client({ name: "test", version: "0.0.0" });
      await Promise.all([c.connect(clientT), server.connect(serverT)]);
      return c;
    };
    client = await link(base);
    deadClient = await link("http://127.0.0.1:9");
  });

  afterAll(async () => {
    await client.close();
    await deadClient.close();
    await svc.close();
  });

  it("submits and follows a run through the daemon", async () => {
    const projects = await toolJson(client, "projects_list");
    expect(projects.some((p: any) => p.path === repo)).toBe(true);

    const submitted = await toolJson(client, "run_submit", {
      task: "Add hello",
      dir: repo,
    });
    expect(typeof submitted.run_id).toBe("string");

    const status = await waitFor(async () => {
      const st = await toolJson(client, "run_status", {
        run_id: submitted.run_id,
      });
      return st.status === "DONE" ? st : undefined;
    });
    expect(status.outcome).toBe("DONE");

    const events = await toolJson(client, "run_events", {
      run_id: submitted.run_id,
    });
    expect(Array.isArray(events)).toBe(true);
    expect(events.length).toBeGreaterThan(0);

    expect(await toolJson(client, "queue_list")).toEqual([]);
    const stats = await toolJson(client, "stats_summary", {});
    expect(stats.total).toBeGreaterThanOrEqual(1);
  }, 60000);

  it("errors clearly when the daemon is unreachable", async () => {
    let msg = "";
    try {
      const r = await deadClient.callTool({
        name: "run_submit",
        arguments: { task: "x", dir: repo },
      });
      msg = (r.content as { text?: string }[])[0]?.text ?? "";
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain("daemon not reachable");
  }, 60000);
});
