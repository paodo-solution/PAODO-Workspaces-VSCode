// Entry point: wires the PAODO client, the chat state, file sync and the tab together, and registers the commands.
import * as vscode from "vscode";
import { createClient } from "./client";
import { ChatController } from "./controller";
import { FileSync } from "./files";
import { ChatPanel } from "./panel";
import { AGENT_SCHEME, AgentVersions } from "./review";
import { TOOL_LOG_SCHEME, ToolLogs } from "./toolLog";

export function activate(ctx: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel("PAODO", { log: true });
  const client = createClient(ctx, log);
  const versions = new AgentVersions();
  const toolLogs = new ToolLogs((): vscode.ViewColumn | undefined => panel.column);
  const chat = new ChatController(ctx.globalState, client, new FileSync(client, versions), toolLogs, log);
  const panel = new ChatPanel(ctx.extensionUri, chat);

  ctx.subscriptions.push(
    log,
    client,
    chat,
    panel,
    vscode.window.registerWebviewPanelSerializer(ChatPanel.viewType, panel),
    toolLogs,
    vscode.workspace.registerTextDocumentContentProvider(AGENT_SCHEME, versions),
    vscode.workspace.registerTextDocumentContentProvider(TOOL_LOG_SCHEME, toolLogs),
    vscode.workspace.onDidChangeWorkspaceFolders(() => chat.refresh()),
    vscode.commands.registerCommand("paodo.open", () => panel.open()),
    // Opens the tab first, so the new conversation is visible when run from the Command Palette.
    vscode.commands.registerCommand("paodo.newConversation", () => {
      panel.open();
      return chat.handle({ type: "newConversation" });
    }),
    vscode.commands.registerCommand("paodo.signOut", () => chat.handle({ type: "signOut" })),
  );
}
