// Wording shared by the extension host and the webview. Pure functions only: both sides bundle this file.
import type { FilesLog, MovedFile, Part, PushSummary } from "./protocol";

export type { FilesLog, MovedFile };

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A snapshot's id as the header shows it, everywhere it is shown. */
export const shortSha = (sha: string) => sha.slice(0, 7);

/** "3 files · +42 −7 lines" */
export function pushHeadline(s: PushSummary): string {
  return `${plural(s.created + s.overwritten + s.deleted, "file")} · +${s.linesAdded} −${s.linesRemoved} lines`;
}

/** "2 changed, 1 added, 1 deleted" */
export function pushBreakdown(s: PushSummary): string {
  return [s.overwritten && `${s.overwritten} changed`, s.created && `${s.created} added`, s.deleted && `${s.deleted} deleted`]
    .filter(Boolean)
    .join(", ");
}

const rule = (title: string) => `── ${title} ${"─".repeat(Math.max(4, 64 - title.length))}`;

// One `name: value` line per argument. A string is printed as written, without JSON escapes; a value on
// several lines goes under its name, indented.
export function argsText(args: Record<string, unknown>): string {
  const lines = Object.entries(args).map(([name, value]) => {
    const text = typeof value === "string" ? (value === "" ? '""' : value) : String(JSON.stringify(value, null, 2));
    return text.includes("\n") ? `${name}:\n${text.replace(/^/gm, "  ")}` : `${name}: ${text}`;
  });
  return lines.length ? lines.join("\n") : "(none)";
}

// A tool call's log, as a CLI prints one: the tool, then its input and its output. No status: a failed call's
// error is its output, and one still running says so there.
export function toolLogText(part: Extract<Part, { kind: "tool" }>): string {
  const output = part.detail?.output ?? (part.status === "running" ? "(still running)" : "(no output)");
  return [
    `$ ${part.detail?.tool ?? part.name}`,
    "",
    rule("input"),
    "",
    argsText(part.detail?.input ?? {}),
    "",
    rule("output"),
    "",
    output || "(empty)",
    "",
  ].join("\n");
}

/** A Pull or Push in a few words: "Files pulled · 12 files", "Files pushed · 2 created, 1 changed, 1 deleted". */
export function filesHeadline(log: FilesLog): string {
  if (log.action === "pull") return `Files pulled · ${plural(log.files.length, "file")}`;
  const count = (change: MovedFile["change"]) => log.files.filter((f) => f.change === change).length;
  const parts = [count("created") && `${count("created")} created`, count("changed") && `${count("changed")} changed`, count("deleted") && `${count("deleted")} deleted`];
  return `Files pushed · ${parts.filter(Boolean).join(", ") || plural(log.files.length, "file")}`;
}

// ASCII only: the editor boxes look-alike characters such as "−" (U+2212) as suspicious in a text tab.
const lines = (added?: number, removed?: number) => {
  const parts = [added && `+${added}`, removed && `-${removed}`].filter(Boolean);
  return parts.length ? `  (${parts.join(" ")})` : "";
};
const MARK = { pulled: " ", created: "+", changed: "~", deleted: "-" } as const;

// A Pull or Push as its log tab shows it: what happened, when and at which snapshot, then one line per file.
export function filesLogText(log: FilesLog, workspaceName: string): string {
  const what = log.action === "pull" ? `pulled from ${workspaceName} into VS Code` : `pushed from VS Code to ${workspaceName}`;
  const sum = (pick: (f: MovedFile) => number | undefined) => log.files.reduce((n, f) => n + (pick(f) ?? 0), 0);
  const totals =
    log.action === "pull"
      ? plural(log.files.length, "file")
      : `${filesHeadline(log).slice("Files pushed · ".length)} · +${sum((f) => f.added)} -${sum((f) => f.removed)} lines`;
  const when = log.at ? `${new Date(log.at).toLocaleString()} · ` : "";
  const out = [`$ ${log.action}`, "", `Files ${what}`, `${when}${totals}`, `Snapshot ${log.sha ? shortSha(log.sha) : "unknown"}`, "", rule("files"), ""];
  for (const f of log.files) out.push(`${MARK[f.change]} ${f.path}${lines(f.added, f.removed)}`);
  if (log.ignored.length) out.push("", rule("skipped by the instance"), "", ...log.ignored);
  if (log.skipped?.length) out.push("", rule("left on the agent: not a usable name here"), "", ...log.skipped.map((p) => JSON.stringify(p)));
  out.push("");
  return out.join("\n");
}
