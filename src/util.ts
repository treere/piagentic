import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Load workspace .env (first existing file wins: workspace, then cwd). */
export function loadDotEnv(dir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const cand of [join(dir, ".env"), join(process.cwd(), ".env")]) {
    if (!existsSync(cand)) continue;
    for (const line of readFileSync(cand, "utf8").split("\n")) {
      const m = line.match(
        /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/,
      );
      if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    break;
  }
  return env;
}

const SECRET_RE =
  /(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*\S+/gi;
export function redactSecrets(text: string): string {
  return text.replace(SECRET_RE, "$1=[REDACTED]");
}
export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "task"
  );
}
export function tail(text: string, maxChars: number): string {
  return text.length > maxChars ? text.slice(-maxChars) : text;
}
export function cap(text: string, maxChars: number): string {
  return text.length > maxChars
    ? `${text.slice(0, maxChars)}\n[truncated]`
    : text;
}
export function classifyTask(task: string): string {
  const t = task.toLowerCase();
  if (/\b(fix|bug|error|broken|crash|fail)\b/.test(t)) return "bugfix";
  if (/\b(refactor|cleanup|rename|extract|restructure)\b/.test(t))
    return "refactor";
  if (/\b(doc|readme|document)\b/.test(t)) return "docs";
  if (/\b(chore|bump|upgrade|ci|deps)\b/.test(t)) return "chore";
  return "feature";
}
