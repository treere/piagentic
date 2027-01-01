import { spawnSync } from "node:child_process";
import { slugify } from "./util.js";

class GitPolicyError extends Error {}

export function git(
  cwd: string,
  args: string[],
  timeoutMs = 60000,
): { status: number; stdout: string; stderr: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}
function must(cwd: string, args: string[], timeoutMs?: number): string {
  const r = git(cwd, args, timeoutMs);
  if (r.status !== 0)
    throw new GitPolicyError(
      `git ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`,
    );
  return r.stdout;
}
export function isRepo(cwd: string): boolean {
  return git(cwd, ["rev-parse", "--git-dir"]).status === 0;
}
export function status(cwd: string): string {
  return git(cwd, ["status", "--porcelain"]).stdout;
}
export function isClean(cwd: string): boolean {
  return status(cwd).trim() === "";
}
export function currentBranch(cwd: string): string {
  return git(cwd, ["branch", "--show-current"]).stdout.trim();
}
export function headCommit(cwd: string): string {
  return git(cwd, ["rev-parse", "HEAD"]).stdout.trim();
}
export function createBranch(
  cwd: string,
  name: string,
  startPoint = "HEAD",
): void {
  must(cwd, ["branch", name, startPoint]);
}
export function branchExists(cwd: string, name: string): boolean {
  return git(cwd, ["show-ref", "--verify", `refs/heads/${name}`]).status === 0;
}
export function checkoutBranch(cwd: string, name: string): void {
  must(cwd, ["checkout", name]);
}
export function taskBranchName(runId: string, task: string): string {
  return `agent/${runId}-${slugify(task).slice(0, 40)}`.replace(/-$/, "");
}
export function commitAll(cwd: string, message: string): string {
  must(cwd, ["add", "-A"]);
  if (isClean(cwd)) return headCommit(cwd);
  must(cwd, ["commit", "-m", message]);
  return headCommit(cwd);
}
export function hasRemote(cwd: string, name = "origin"): boolean {
  return git(cwd, ["remote"]).stdout.split("\n").includes(name);
}
export function push(cwd: string, branch: string): void {
  if (branch === "main" || branch === "master")
    throw new GitPolicyError("refusing to push default branch");
  must(cwd, ["push", "-u", "origin", branch], 180000);
}
export function diffNumstat(
  cwd: string,
  baseRef = "HEAD",
): { path: string; add: number; del: number }[] {
  return git(cwd, ["diff", "--numstat", baseRef])
    .stdout.trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [a, d, p] = l.split("\t");
      return {
        add: a === "-" ? 0 : parseInt(a, 10) || 0,
        del: d === "-" ? 0 : parseInt(d, 10) || 0,
        path: p,
      };
    });
}
export function workingTreeDiff(cwd: string, cap = 20000): string {
  const d = git(cwd, ["diff", "HEAD"]).stdout;
  return d.length > cap ? `${d.slice(0, cap)}\n[diff truncated]` : d;
}
function branchDiff(
  cwd: string,
  branch: string,
  baseRef = "",
  cap = 100000,
): { stat: string; patch: string; truncated: boolean } {
  const full = git(cwd, ["diff", `${baseRef || "HEAD"}...${branch}`]).stdout;
  const stat = git(cwd, [
    "diff",
    "--stat",
    `${baseRef || "HEAD"}...${branch}`,
  ]).stdout;
  return { stat, patch: full.slice(0, cap), truncated: full.length > cap };
}
export interface RunDiffPayload {
  files: { path: string; additions: number; deletions: number }[];
  base: string;
  diff: string;
  stat?: string;
  truncated: boolean;
}

/** Diff payload for a run: integration-branch diff when the branch exists, else the working-tree diff. */
export function runDiff(
  cwd: string,
  branch: string,
  baseCommit: string,
): RunDiffPayload {
  const files = (range: string) =>
    diffNumstat(cwd, range).map((f) => ({
      path: f.path,
      additions: f.add,
      deletions: f.del,
    }));
  if (branch && branchExists(cwd, branch)) {
    const base = baseCommit || "HEAD";
    const d = branchDiff(cwd, branch, base);
    return {
      files: files(`${base}...${branch}`),
      base,
      diff: d.patch,
      stat: d.stat,
      truncated: d.truncated,
    };
  }
  return {
    files: files("HEAD"),
    base: "HEAD",
    diff: workingTreeDiff(cwd, 100000),
    truncated: false,
  };
}
export function stashLeftovers(cwd: string, label: string): string {
  if (isClean(cwd)) return "";
  const r = git(cwd, ["stash", "push", "-u", "-m", label]);
  return r.status === 0
    ? "stashed leftovers"
    : `stash failed: ${r.stderr.trim().slice(0, 200)}`;
}
export function mergeBranch(
  cwd: string,
  branch: string,
  into: string,
  message: string,
): string {
  must(cwd, ["checkout", into]);
  must(cwd, ["merge", "--no-ff", branch, "-m", message]);
  return headCommit(cwd);
}
export function worktreeAddNew(
  cwd: string,
  branch: string,
  path: string,
  startPoint = "HEAD",
): void {
  must(cwd, ["worktree", "add", "-b", branch, path, startPoint]);
}
export function worktreeRemove(cwd: string, path: string): void {
  git(cwd, ["worktree", "remove", "--force", path]);
  git(cwd, ["worktree", "prune"]);
}
export function listAgentBranches(cwd: string, mergedOnly = true): string[] {
  const args = mergedOnly ? ["branch", "--merged"] : ["branch"];
  return git(cwd, args)
    .stdout.split("\n")
    .map((l) => l.replace(/^[\s*]+/, "").trim())
    .filter((l) => l.startsWith("agent/"));
}
export function deleteBranch(cwd: string, name: string): void {
  git(cwd, ["branch", "-D", name]);
}
function findPrCli(): { name: string; bin: string } | null {
  for (const [name, bin] of [
    ["gh", "gh"],
    ["glab", "glab"],
  ] as const) {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return { name, bin };
  }
  return null;
}
export function createPr(
  cwd: string,
  branch: string,
  title: string,
  body = "",
): string {
  const cli = findPrCli();
  if (!cli) throw new Error("no gh/glab available");
  const args =
    cli.name === "gh"
      ? ["pr", "create", "--head", branch, "--title", title, "--body", body]
      : [
          "mr",
          "create",
          "--source-branch",
          branch,
          "--title",
          title,
          "--description",
          body,
        ];
  const r = spawnSync(cli.bin, args, {
    cwd,
    encoding: "utf8",
    timeout: 120000,
  });
  if (r.status !== 0)
    throw new Error(
      `${cli.name} failed: ${(r.stderr || "").trim().slice(0, 500)}`,
    );
  return (r.stdout || "").trim().split("\n").pop() ?? "";
}
