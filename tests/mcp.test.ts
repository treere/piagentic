import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toMcpConfig } from "../src/agent-session.js";
import { runTaskEntry } from "../src/api.js";
import { parsePipeline } from "../src/config.js";
import { DEFAULT_RUN_CONFIG } from "../src/models.js";
import { json, scriptedFactory } from "./helpers/scripted-pi.js";

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "piagentic-mcp-"));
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
