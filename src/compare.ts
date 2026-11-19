// Compares the agent's files with the local copy, entirely in the extension: no diff is asked of the app.
import { diffLines } from "diff";
import type { FileEntry } from "./client";
import type { PushSummary } from "./protocol";

export type FileChange = {
  path: string;
  kind: "added" | "changed" | "deleted";
  added: number;
  removed: number;
  binary: boolean;
  /** The agent's version (absent when added) and the local one (absent when deleted). */
  remote?: Uint8Array;
  local?: Uint8Array;
};

/** What a push of `local` would change on the agent's side, sorted by path. */
export function compare(remote: FileEntry[], local: FileEntry[]): FileChange[] {
  const theirs = new Map(remote.map((f) => [f.path, f.content]));
  const ours = new Map(local.map((f) => [f.path, f.content]));
  const changes: FileChange[] = [];
  for (const [path, content] of ours) {
    const old = theirs.get(path);
    if (!old) changes.push(change(path, "added", undefined, content));
    else if (Buffer.compare(old, content) !== 0) changes.push(change(path, "changed", old, content));
  }
  for (const [path, content] of theirs) if (!ours.has(path)) changes.push(change(path, "deleted", content, undefined));
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

export function summarize(changes: FileChange[]): PushSummary {
  const count = (kind: FileChange["kind"]) => changes.filter((c) => c.kind === kind).length;
  return {
    created: count("added"),
    overwritten: count("changed"),
    deleted: count("deleted"),
    linesAdded: changes.reduce((n, c) => n + c.added, 0),
    linesRemoved: changes.reduce((n, c) => n + c.removed, 0),
  };
}

function isBinary(content: Uint8Array | undefined): boolean {
  return !!content && content.subarray(0, 8000).includes(0);
}

export const text = (content: Uint8Array | undefined) => (content ? new TextDecoder().decode(content) : "");

function change(path: string, kind: FileChange["kind"], remote?: Uint8Array, local?: Uint8Array): FileChange {
  const binary = isBinary(remote) || isBinary(local);
  let added = 0;
  let removed = 0;
  if (!binary) {
    for (const part of diffLines(text(remote), text(local))) {
      if (part.added) added += part.count ?? 0;
      else if (part.removed) removed += part.count ?? 0;
    }
  }
  return { path, kind, added, removed, binary, remote, local };
}

// What a push deletes, as few paths as possible: a folder whose every file on the agent's side was deleted
// goes as one recursive delete, so no empty folder is left. `remote` lists all of the agent's files.
export function deletionRoots(remote: string[], deleted: string[]): string[] {
  const gone = new Set(deleted);
  const allGone = (dir: string) => remote.every((p) => !p.startsWith(`${dir}/`) || gone.has(p));
  const roots = new Set<string>();
  for (const path of deleted) {
    const parts = path.split("/");
    let root = path;
    for (let i = parts.length - 1; i >= 1; i--) {
      const dir = parts.slice(0, i).join("/");
      if (!allGone(dir)) break;
      root = dir;
    }
    roots.add(root);
  }
  return [...roots].sort();
}
