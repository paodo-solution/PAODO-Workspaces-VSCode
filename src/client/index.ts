import type * as vscode from "vscode";
import { HttpClient } from "./http";

export type { FileEntry, Outgoing, PaodoClient, PushReceipt, WatchEvent } from "./types";
export { SignInCancelled } from "./types";

// The one place that chooses the client.
export function createClient(ctx: vscode.ExtensionContext, log: vscode.LogOutputChannel): HttpClient {
  return new HttpClient(ctx.secrets, log);
}
