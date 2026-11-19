// The chat's editor tab: a single one, opened beside the current file and restored after VS Code restarts.
import { randomBytes } from "crypto";
import * as vscode from "vscode";
import type { ChatController } from "./controller";

export class ChatPanel implements vscode.WebviewPanelSerializer, vscode.Disposable {
  static readonly viewType = "paodo.chatPanel";
  private panel: vscode.WebviewPanel | undefined;
  private subscription: vscode.Disposable;

  constructor(
    private extensionUri: vscode.Uri,
    private chat: ChatController,
  ) {
    // The tab's logo carries a pulsing LED while a conversation runs, so a busy tab shows from anywhere.
    this.subscription = chat.onDidChangeRunning((running) => {
      if (this.panel) this.panel.iconPath = this.logo(running);
    });
  }

  /** The editor column the chat tab is in, while it is open. */
  get column(): vscode.ViewColumn | undefined {
    return this.panel?.viewColumn;
  }

  /** Opens the tab, or brings it forward if it is already open. */
  open() {
    if (this.panel) return this.panel.reveal();
    // No retainContextWhenHidden: a hidden tab is unloaded, and on return the page sends "ready" and gets the
    // whole state again, while its draft and expanded tool calls come back from its own saved state.
    this.adopt(vscode.window.createWebviewPanel(ChatPanel.viewType, "PAODO", vscode.ViewColumn.Beside, {}));
  }

  async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
    this.adopt(panel);
  }

  dispose() {
    this.subscription.dispose();
    this.panel?.dispose();
  }

  private adopt(panel: vscode.WebviewPanel) {
    this.panel = panel;
    panel.title = "PAODO";
    panel.iconPath = this.logo(this.chat.isRunning);
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    const script = vscode.Uri.joinPath(this.extensionUri, "out", "webview");
    panel.webview.options = { enableScripts: true, localResourceRoots: [media, script] };
    panel.webview.html = html(panel.webview, media, script);
    const attached = this.chat.attach(panel.webview);
    panel.onDidDispose(() => {
      attached.dispose();
      if (this.panel === panel) this.panel = undefined;
    });
  }

  private logo(running: boolean) {
    return vscode.Uri.joinPath(this.extensionUri, "media", running ? "paodo-logo-running.svg" : "paodo-logo.svg");
  }
}

function html(webview: vscode.Webview, media: vscode.Uri, script: vscode.Uri): string {
  const nonce = randomBytes(16).toString("hex");
  const uri = (base: vscode.Uri, file: string) => webview.asWebviewUri(vscode.Uri.joinPath(base, file));
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `img-src ${webview.cspSource} data:`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${uri(script, "codicon.css")}">
  <link rel="stylesheet" href="${uri(media, "chat.css")}">
  <title>PAODO</title>
</head>
<body data-logo="${uri(media, "paodo-logo.svg")}">
  <div id="app"></div>
  <div id="announce" class="sr-only" role="status" aria-live="polite"></div>
  <script nonce="${nonce}" src="${uri(script, "chat.js")}"></script>
</body>
</html>`;
}
