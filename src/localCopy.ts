// The local copy of a workspace's files, `<open folder>/paodo/<workspace name>/`: read it whole, replace it,
// or remove it once a push has handed it back.
import * as os from "os";
import * as vscode from "vscode";
import type { FileEntry } from "./client";
import { fold, isLocalOnly, isLocalOnlyName, pathProblem } from "./portablePath";

export { isLocalOnly };

const fs = vscode.workspace.fs;

/** Every pulled workspace lives under this folder, so pull and push never touch the project around it. */
export const PAODO_DIR = "paodo";

/** `<root>/paodo/<workspace name>`, with the name used as is: check folderNameProblem first. */
export function workspaceDir(root: vscode.Uri, workspaceName: string): vscode.Uri {
  return vscode.Uri.joinPath(root, PAODO_DIR, workspaceName);
}

// `paodo/` or `paodo/<name>` as a link would make a pull trash, and a push upload, the folder it points to.
// Returns the first one that is a link, relative to `root`.
export async function linkIn(root: vscode.Uri, workspaceName: string): Promise<string | undefined> {
  for (const path of [PAODO_DIR, `${PAODO_DIR}/${workspaceName}`]) {
    let type: vscode.FileType;
    try {
      type = (await fs.stat(vscode.Uri.joinPath(root, ...path.split("/")))).type;
    } catch {
      return undefined;
    }
    if (type & vscode.FileType.SymbolicLink) return path;
  }
  return undefined;
}

/** The path with the home folder shown as `~`. */
export function label(dir: vscode.Uri): string {
  const home = os.homedir();
  return dir.fsPath.startsWith(home) ? `~${dir.fsPath.slice(home.length)}` : dir.fsPath;
}

export async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** Whether `dir` holds anything a pull would replace. */
export async function hasContent(dir: vscode.Uri): Promise<boolean> {
  return (await exists(dir)) && (await replaceable(dir)).length > 0;
}

/** Replaces the contents of `dir` with exactly `files`. Old entries go to the Trash, so edits stay recoverable. */
export async function replaceContents(dir: vscode.Uri, files: FileEntry[]): Promise<void> {
  for (const f of files) assertInside(f.path);
  await fs.createDirectory(dir);
  for (const name of await replaceable(dir)) {
    await fs.delete(vscode.Uri.joinPath(dir, name), { recursive: true, useTrash: true });
  }
  for (const f of files) {
    if (!isLocalOnly(f.path)) await fs.writeFile(vscode.Uri.joinPath(dir, ...f.path.split("/")), f.content);
  }
}

/** Every file under `dir`, with paths relative to it. Local-only entries and symbolic links are skipped. */
export async function readAll(dir: vscode.Uri, prefix = ""): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  for (const [name, type] of await fs.readDirectory(dir)) {
    // A link could point outside the folder, and pushing its target would leak that file to the agent.
    if (isLocalOnlyName(name) || type & vscode.FileType.SymbolicLink) continue;
    const uri = vscode.Uri.joinPath(dir, name);
    const path = prefix ? `${prefix}/${name}` : name;
    if (type & vscode.FileType.Directory) out.push(...(await readAll(uri, path)));
    else if (type & vscode.FileType.File) out.push({ path, content: await fs.readFile(uri) });
  }
  return out;
}

/** The local-only entries (.git, .vscode…) at the top of `dir`, which removing the folder would take. */
export async function localOnlyIn(dir: vscode.Uri): Promise<string[]> {
  return (await fs.readDirectory(dir)).map(([name]) => name).filter((name) => isLocalOnlyName(name) && fold(name) !== ".ds_store");
}

const inside = (dir: vscode.Uri, uri: vscode.Uri) =>
  uri.scheme === dir.scheme && (uri.path === dir.path || uri.path.startsWith(`${dir.path}/`));

/** Saves the unsaved editors of files under `dir`, so what is read from disk is what the user sees. */
export async function saveOpen(dir: vscode.Uri): Promise<void> {
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.isDirty && inside(dir, doc.uri) && !(await doc.save())) throw new Error(`Could not save ${doc.uri.fsPath}.`);
  }
}

// Deletes `dir` for good, after closing its tabs so none is left showing a deleted file, then `paodo/` if that
// leaves it empty. Only call it once the instance holds the same files.
export async function remove(dir: vscode.Uri): Promise<void> {
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((tab) => {
    const input = tab.input;
    if (input instanceof vscode.TabInputText) return inside(dir, input.uri);
    if (input instanceof vscode.TabInputTextDiff) return inside(dir, input.original) || inside(dir, input.modified);
    return false;
  });
  if (tabs.length) await vscode.window.tabGroups.close(tabs);
  await fs.delete(dir, { recursive: true, useTrash: false });
  const parent = vscode.Uri.joinPath(dir, "..");
  if ((await fs.readDirectory(parent)).length === 0) await fs.delete(parent, { recursive: false, useTrash: false });
}

async function replaceable(dir: vscode.Uri): Promise<string[]> {
  return (await fs.readDirectory(dir)).map(([name]) => name).filter((name) => !isLocalOnlyName(name));
}

/** The last guard before writing: callers filter with splitPortable, so this only trips on a missed path. */
function assertInside(path: string) {
  const problem = pathProblem(path);
  if (problem) throw new Error(`Refusing to write a path from the workspace (${problem}): ${JSON.stringify(path)}`);
}
