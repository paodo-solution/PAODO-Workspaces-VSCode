// Reviewing a push before it happens: a list of changed files, each opening VS Code's diff view.
// The agent's versions are served from memory under the `paodo-agent:` scheme, never written to disk.
import * as vscode from "vscode";
import { FileChange, text } from "./compare";

export const AGENT_SCHEME = "paodo-agent";

/** Read-only documents holding the agent's version of a file, for the left side of a diff. */
export class AgentVersions implements vscode.TextDocumentContentProvider {
  private docs = new Map<string, string>();
  private seq = 0;

  uri(workspaceName: string, path: string, content: string): vscode.Uri {
    const key = String(this.seq++);
    this.docs.set(key, content);
    return vscode.Uri.from({ scheme: AGENT_SCHEME, path: `/${workspaceName}/${path}`, query: key });
  }

  clear() {
    this.docs.clear();
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.query) ?? "";
  }
}

type Item = vscode.QuickPickItem & { change?: FileChange; push?: boolean };

/** Lists the changes; picking a file opens its diff. Resolves true only if the user picks "Push". */
export function reviewChanges(workspaceName: string, dir: vscode.Uri, changes: FileChange[], versions: AgentVersions) {
  return new Promise<boolean>((resolve) => {
    const icon = { added: "diff-added", changed: "diff-modified", deleted: "diff-removed" } as const;
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = `Changes to push to ${workspaceName}`;
    qp.placeholder = "Pick a file to see its diff, or push";
    qp.ignoreFocusOut = true;
    qp.items = [
      { label: "$(cloud-upload) Push these changes", push: true, alwaysShow: true },
      { label: "", kind: vscode.QuickPickItemKind.Separator },
      ...changes.map((c) => ({
        label: `$(${icon[c.kind]}) ${c.path}`,
        description: c.binary ? `${c.kind}, binary` : `${c.kind}  +${c.added} −${c.removed}`,
        change: c,
      })),
    ];
    let pushed = false;
    qp.onDidAccept(() => {
      const item = qp.selectedItems[0];
      if (item?.push) {
        pushed = true;
        qp.hide();
      } else if (item?.change) {
        void openDiff(workspaceName, dir, item.change, versions);
      }
    });
    qp.onDidHide(() => {
      qp.dispose();
      resolve(pushed);
    });
    qp.show();
  });
}

async function openDiff(workspaceName: string, dir: vscode.Uri, c: FileChange, versions: AgentVersions) {
  if (c.binary) {
    void vscode.window.showInformationMessage(`${c.path} is a binary file, so there is no diff to show.`);
    return;
  }
  const left = versions.uri(workspaceName, c.path, text(c.remote));
  const right = c.local ? vscode.Uri.joinPath(dir, ...c.path.split("/")) : versions.uri(workspaceName, c.path, "");
  await vscode.commands.executeCommand("vscode.diff", left, right, `${c.path} (${workspaceName} ↔ yours)`, {
    preview: true,
    preserveFocus: true,
  });
}
