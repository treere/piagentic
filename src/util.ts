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
