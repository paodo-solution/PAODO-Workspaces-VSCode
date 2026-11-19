// The extension's client for a PAODO Workspaces instance: everything it reads from or streams out of the app.
// HttpClient implements it.
import type { Auth, Conversation, StreamEvent, Workspace } from "../protocol";
import type { ConversationDetail } from "./data";
import type { InstanceEvent } from "./events";

/** One file of a workspace; `path` is relative and uses `/`. */
export type FileEntry = { path: string; content: Uint8Array };

/** The user cancelled a sign-in in progress: not an error worth reporting. */
export class SignInCancelled extends Error {}

/** What watch() reports: the instance's change signals, or that this device was signed out. */
export type WatchEvent = InstanceEvent | { type: "signed_out" };

/** A user message. */
export type Outgoing = { text: string };

/** What a push applied: the paths the instance refused (node_modules…), which never reach the agent. */
export type PushReceipt = { ignored: string[] };

export interface PaodoClient {
  /** The instance signed in during an earlier run, if its credentials are still stored. */
  restore(): Promise<Auth | null>;
  /** Signs in to the instance at `url` and stores its credentials (in SecretStorage, for a real client). */
  signIn(url: string): Promise<Auth>;
  /** Abandons a sign-in still waiting for the browser; its signIn() rejects with SignInCancelled. */
  cancelSignIn(): void;
  /** Forgets the stored credentials. */
  signOut(): Promise<void>;
  // Follows the instance's changes until disposed, reconnecting on its own; each (re)connection starts with
  // `ready`, after which the caller should reload what it shows.
  watch(onEvent: (event: WatchEvent) => void): { dispose(): void };

  listWorkspaces(): Promise<Workspace[]>;
  /** Most recently updated first. */
  listConversations(workspaceId: string): Promise<Conversation[]>;
  /** Its messages so far; while `running`, the reply in progress is not among them, only the message that started it. */
  getConversation(workspaceId: string, conversationId: string): Promise<ConversationDetail>;
  createConversation(workspaceId: string): Promise<Conversation>;
  // Sends a message and streams the reply through `onEvent`. Resolves true once the reply has ended, false if the
  // stream was cut first (`signal` aborted, or the connection lost): the run itself goes on, on the instance.
  send(
    workspaceId: string,
    conversationId: string,
    message: Outgoing,
    onEvent: (event: StreamEvent) => void,
    signal: AbortSignal,
  ): Promise<boolean>;
  /** Follows a reply already in progress, from its start, like send() without sending anything. */
  attach(workspaceId: string, conversationId: string, onEvent: (event: StreamEvent) => void, signal: AbortSignal): Promise<boolean>;
  /** Asks the instance to stop the conversation's reply; the agent finishes its current step first. */
  stop(workspaceId: string, conversationId: string): Promise<void>;

  /** Every file of the workspace, as it is now. */
  pullFiles(workspaceId: string): Promise<FileEntry[]>;
  // Deletes `deleted` (files or whole folders), then writes `files`, so the workspace mirrors the local copy.
  // Rejects on the first call the instance does not confirm.
  pushFiles(workspaceId: string, files: FileEntry[], deleted: string[]): Promise<PushReceipt>;
}
