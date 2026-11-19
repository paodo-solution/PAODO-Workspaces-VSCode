// Pull and push between a workspace and its local copy. Push compares against the agent's current files here,
// in the extension (the app is never asked for a diff), and ends the local copy once the agent holds the same files.
import * as vscode from "vscode";
import type { PaodoClient } from "./client";
import { compare, deletionRoots, summarize, type FileChange } from "./compare";
import { plural, pushBreakdown, pushHeadline, type FilesLog, type MovedFile } from "./format";
import { folderNameProblem } from "./folderName";
import * as local from "./localCopy";
import { fold, splitPortable } from "./portablePath";
import type { FileEntry } from "./client";
import type { Workspace } from "./protocol";
import { AgentVersions, reviewChanges } from "./review";

const OPEN_FOLDER = "Open Folder…";
const PULL = "Pull";
const PUSH = "Push";
const REMOVE = "Remove";
const SHOW_CHANGES = "Show Changes";

/** The local copy's folder, the open folder it is in, and how to name it, e.g. "my-project/paodo/reviewer". */
type Location = { root: vscode.Uri; dir: vscode.Uri; where: string };

/** Pull and push refuse a workspace whose name cannot be a folder, instead of writing to a guessed one. */
function refuseUnsafeName(ws: Workspace): boolean {
  const problem = folderNameProblem(ws.name);
  if (!problem) return false;
  void vscode.window.showErrorMessage(
    `"${ws.name}" can't be used as a folder name: ${problem}. Rename the workspace in PAODO to pull or push its files.`,
  );
  return true;
}

/** Where a workspace's local copy lives in the first open folder; undefined when no folder is open. */
export function locate(ws: Workspace): Location | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return undefined;
  const dir = local.workspaceDir(folder.uri, ws.name);
  return { root: folder.uri, dir, where: `${folder.name}/${local.PAODO_DIR}/${ws.name}` };
}

/** Pull and push refuse a local copy reached through a link, which would read or replace another folder. */
async function refuseLink(ws: Workspace, at: Location): Promise<boolean> {
  const link = await local.linkIn(at.root, ws.name);
  if (!link) return false;
  void vscode.window.showErrorMessage(
    `${link} is a link to another folder, so PAODO won't read or replace it. Remove the link, then pull ${ws.name} again.`,
  );
  return true;
}

/** The agent's files a local copy can hold, without its local-only entries (.git…). */
const portable = (files: FileEntry[]) => splitPortable(files.filter((f) => !local.isLocalOnly(f.path)));

/** What a Pull or Push moved, and the sentence its notification starts with; the log adds the snapshot. */
export type Transfer = Omit<FilesLog, "sha"> & { summary: string; warning?: boolean };

/** A push's change as its log lists it; line counts only for a text file. */
function changed(c: FileChange): MovedFile {
  const change = c.kind === "added" ? "created" : c.kind;
  return c.binary ? { path: c.path, change } : { path: c.path, change, added: c.added, removed: c.removed };
}

/** Whether the instance refused `path` on a push: listed itself, or under a refused folder. */
const refused = (ignored: string[], path: string) => ignored.some((p) => path === p || path.startsWith(`${p}/`));

export class FileSync {
  constructor(
    private client: PaodoClient,
    private versions: AgentVersions,
  ) {}

  /** Replaces the local copy with the agent's current files, asking first if the local copy has content. */
  async pull(ws: Workspace): Promise<Transfer | undefined> {
    if (refuseUnsafeName(ws)) return undefined;
    const at = locate(ws);
    if (!at) {
      // Not awaited: a notification left open must not keep the transfer running.
      void vscode.window
        .showInformationMessage(`Open a folder to pull ${ws.name}'s files into.`, OPEN_FOLDER)
        .then((pick) => pick && vscode.commands.executeCommand("workbench.action.files.openFolder"));
      return undefined;
    }
    if (await refuseLink(ws, at)) return undefined;
    if (await local.hasContent(at.dir)) {
      const ok = await vscode.window.showWarningMessage(
        `Replace ${at.where} with ${ws.name}'s current files?`,
        { modal: true, detail: `The current contents of ${local.label(at.dir)} go to the Trash.` },
        PULL,
      );
      if (ok !== PULL) return undefined;
    }
    const { kept: files, skipped } = portable(await this.client.pullFiles(ws.id));
    await local.replaceContents(at.dir, files);
    await vscode.commands.executeCommand("revealInExplorer", at.dir);
    const left = skipped.length
      ? ` ${plural(skipped.length, "file")} stayed on the agent: their names can't be used as they are on every system.`
      : "";
    return {
      action: "pull",
      at: new Date().toISOString(),
      files: files.map((f) => ({ path: f.path, change: "pulled" })),
      ignored: [],
      ...(skipped.length ? { skipped, warning: true } : {}),
      summary: `Pulled ${plural(files.length, "file")} from ${ws.name} into ${at.where}.${left}`,
    };
  }

  // Mirrors the local copy onto the agent once the user confirms what changes, then deletes the local copy, but only
  // if the agent's files now match it. Returns what was pushed, for the notification and its log.
  async push(ws: Workspace): Promise<Transfer | undefined> {
    if (refuseUnsafeName(ws)) return undefined;
    const at = locate(ws);
    if (!at || !(await local.exists(at.dir))) {
      void vscode.window.showErrorMessage(`There is no ${ws.name} folder to push. Pull ${ws.name} first.`);
      return undefined;
    }
    if (await refuseLink(ws, at)) return undefined;
    await local.saveOpen(at.dir);
    const [all, read] = await Promise.all([this.client.pullFiles(ws.id), local.readAll(at.dir)]);
    // What a pull leaves on the agent is ignored on both sides, so a push never deletes or overwrites it there.
    const { kept: theirs, skipped: onAgent } = portable(all);
    const left = new Set(onAgent.map(fold));
    const mine = read.filter((f) => !left.has(fold(f.path)));
    const changes = compare(theirs, mine);
    const kept = await local.localOnlyIn(at.dir);
    const takes = kept.length ? `, including its ${kept.join(" and ")}` : "";
    if (!changes.length) return void (await this.endUnchanged(ws, at, takes));

    const summary = summarize(changes);
    this.versions.clear();
    let choice = await vscode.window.showWarningMessage(
      `Push ${at.where} to ${ws.name}?`,
      {
        modal: true,
        detail:
          `${pushHeadline(summary)} (${pushBreakdown(summary)}).\n\n` +
          `This overwrites ${ws.name}'s files with yours: changes the agent made since your last pull are lost. ` +
          `Then ${at.where} is deleted from this computer${takes}; Pull brings it back.`,
      },
      PUSH,
      SHOW_CHANGES,
    );
    if (choice === SHOW_CHANGES) choice = (await reviewChanges(ws.name, at.dir, changes, this.versions)) ? PUSH : undefined;
    if (choice !== PUSH) return undefined;

    // Only what changed is uploaded; what disappeared locally is deleted on the agent's side, whole folders at once.
    const written = new Set(changes.filter((c) => c.kind !== "deleted").map((c) => c.path));
    const deleted = changes.filter((c) => c.kind === "deleted").map((c) => c.path);
    const { ignored } = await this.client.pushFiles(
      ws.id,
      mine.filter((f) => written.has(f.path)),
      deletionRoots(all.map((f) => f.path), deleted),
    );
    const landed = changes.filter((c) => !refused(ignored, c.path));
    const pushed = { action: "push" as const, at: new Date().toISOString(), files: landed.map(changed), ignored };

    // The instance confirmed every call; the local copy goes only once a fresh pull shows the same files.
    const after = portable(await this.client.pullFiles(ws.id)).kept;
    const skipped = ignored.length ? ` The instance skipped ${plural(ignored.length, "path")} it never stores.` : "";
    if (compare(after, mine.filter((f) => !refused(ignored, f.path))).length) {
      const text = `Pushed to ${ws.name}, but its files don't match ${at.where} yet, so the folder was kept. Pull or Push again.${skipped}`;
      return { ...pushed, summary: text, warning: true };
    }
    await local.remove(at.dir);
    const text = `Pushed ${plural(landed.length, "file")} to ${ws.name}. ${at.where} was removed from this computer; Pull to edit it again.${skipped}`;
    return { ...pushed, summary: text };
  }

  // Nothing to push: the agent already holds these files, so the local copy goes too. Only a local-only entry
  // (.git…) would be lost, so that case asks first.
  private async endUnchanged(ws: Workspace, at: Location, takes: string): Promise<void> {
    if (takes) {
      const ok = await vscode.window.showWarningMessage(
        `Nothing to push: ${ws.name} already has these files. Remove ${at.where} from this computer${takes}?`,
        { modal: true, detail: "Pull brings the agent's files back, but not what only lives on this computer." },
        REMOVE,
      );
      if (ok !== REMOVE) return;
    }
    await local.remove(at.dir);
    void vscode.window.showInformationMessage(
      `Nothing to push: ${ws.name} already has these files. ${at.where} was removed from this computer; Pull to edit it again.`,
    );
  }
}
