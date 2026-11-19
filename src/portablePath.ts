// Which of an agent's paths can be written as is on any system. Agents run on Linux, where `a\..\b`, `x:y` or
// `README.md` beside `readme.md` are ordinary names; here they would leave the folder or overwrite each other.
import { UNSAFE_CHAR, WINDOWS_DEVICE } from "./folderName";

/** Never pushed, never written by a pull and never trashed by one: they belong to this machine. */
const LOCAL_ONLY = new Set([".git", ".vscode", ".ds_store", "git~1"]);

/** A name as a case-insensitive file system sees it, which macOS and Windows have by default. */
export const fold = (name: string) => name.normalize("NFC").toLowerCase();

export const isLocalOnlyName = (name: string) => LOCAL_ONLY.has(fold(name));
export const isLocalOnly = (path: string) => path.split("/").some(isLocalOnlyName);

/** Why `path` cannot be written under the local copy on every system, or null when it can. */
export function pathProblem(path: string): string | null {
  if (path.startsWith("/")) return "it is absolute";
  for (const name of path.split("/")) {
    if (name === "" || name === "." || name === "..") return "it has an empty, . or .. name";
    if (UNSAFE_CHAR.test(name)) return 'it contains one of \\ < > : " | ? * or a control character';
    if (/[. ]$/.test(name)) return "a name in it ends with a dot or a space";
    if (WINDOWS_DEVICE.test(name)) return "a name in it is reserved on Windows";
  }
  return null;
}

const prefixes = (path: string) => path.split("/").map((_, i, names) => names.slice(0, i + 1).join("/"));

// The files a pull may write, and the paths it leaves on the agent: unsafe ones, and every spelling of a name
// that differs from another only by case (`Docs/a.md` and `docs/b.md` would land in one folder).
export function splitPortable<T extends { path: string }>(files: T[]): { kept: T[]; skipped: string[] } {
  const spellings = new Map<string, Set<string>>();
  for (const f of files) {
    for (const p of prefixes(f.path)) spellings.set(fold(p), (spellings.get(fold(p)) ?? new Set()).add(p));
  }
  const clashes = (path: string) => prefixes(path).some((p) => (spellings.get(fold(p))?.size ?? 0) > 1);
  const kept: T[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    if (pathProblem(f.path) || clashes(f.path)) skipped.push(f.path);
    else kept.push(f);
  }
  return { kept, skipped };
}
