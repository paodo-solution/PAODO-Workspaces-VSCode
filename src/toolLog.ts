// A tool call's log, or the files of a Pull or Push, opened from the chat in a read-only tab of its own, always in
// the column right of the chat.
import * as vscode from "vscode";
import { filesHeadline, filesLogText, toolLogText, type FilesLog } from "./format";
import type { Part } from "./protocol";

export const TOOL_LOG_SCHEME = "paodo-tool";
/** Its own language, declared in package.json: log colouring, wrapped lines, without touching the user's `.log` files. */
const TOOL_LOG_LANGUAGE = "paodo-tool-log";

type Tool = Extract<Part, { kind: "tool" }>;

/** Names one call: its conversation, message and place in that message. */
export const toolLogKey = (conversationId: string, messageId: string, index: number) =>
  `${conversationId}/${messageId}/${index}`;

export class ToolLogs implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private docs = new Map<string, { uri: vscode.Uri; text: string }>();
  private changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;
  private subscription = vscode.workspace.onDidCloseTextDocument((doc) => {
    if (doc.uri.scheme === TOOL_LOG_SCHEME) this.docs.delete(doc.uri.query);
  });

  /** `chatColumn` says where the chat tab is; the active group cannot, since a click in a webview may not move it. */
  constructor(private chatColumn: () => vscode.ViewColumn | undefined) {}

  // The tab's title is the call as the chat shows it.
  show(key: string, part: Tool) {
    return this.open(key, `${part.name}${part.input ? ` · ${part.input}` : ""}`, toolLogText(part));
  }

  /** The files a Pull or Push moved, in the same kind of tab. */
  showFiles(key: string, log: FilesLog, workspaceName: string) {
    return this.open(key, filesHeadline(log), filesLogText(log, workspaceName));
  }

  private async open(key: string, name: string, text: string) {
    const title = name.replace(/[\\/]/g, "∕").slice(0, 80);
    const uri = this.docs.get(key)?.uri ?? vscode.Uri.from({ scheme: TOOL_LOG_SCHEME, path: `/${title}.log`, query: key });
    this.docs.set(key, { uri, text });
    this.changed.fire(uri);
    // The column right of the chat, which VS Code creates if it does not exist yet: never over the chat itself.
    const chat = this.chatColumn();
    let doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId !== TOOL_LOG_LANGUAGE) doc = await vscode.languages.setTextDocumentLanguage(doc, TOOL_LOG_LANGUAGE);
    await vscode.window.showTextDocument(doc, { preview: true, viewColumn: chat ? chat + 1 : vscode.ViewColumn.Beside });
  }

  /** Refreshes the call's tab if it is open, so a log opened mid-run shows the output once it arrives. */
  update(key: string, part: Tool) {
    const doc = this.docs.get(key);
    if (!doc) return;
    const text = toolLogText(part);
    if (text === doc.text) return;
    doc.text = text;
    this.changed.fire(doc.uri);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.query)?.text ?? "";
  }

  dispose() {
    this.subscription.dispose();
    this.changed.dispose();
  }
}
