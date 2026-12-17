// Types shared by the extension host and the chat webview. Types only: both sides import it, and it
// must stay free of runtime code and of Node or DOM dependencies.

export type Auth = { url: string };
export type Workspace = { id: string; name: string; description: string };
/** `title` is the first message sent in the conversation; empty until one is sent. */
export type Conversation = { id: string; title: string; updatedAt: number };
/** What a push would change on the workspace, computed by the extension for its confirmation. Deletions count. */
export type PushSummary = { created: number; overwritten: number; deleted: number; linesAdded: number; linesRemoved: number };

/** A tool call's full input (its arguments) and output, shown in its log tab; `tool` is its raw name. */
export type ToolDetail = { tool: string; input: Record<string, unknown>; output?: string };

/** One file a Pull brought down or a Push changed; line counts only for a pushed text file. */
export type MovedFile = { path: string; change: "pulled" | "created" | "changed" | "deleted"; added?: number; removed?: number };
// A Pull or Push: what moved, when, and the snapshot the workspace was at after. `ignored` is what the instance
// refused; `skipped`, what a pull left on the agent because its name can't be written as is on every system.
export type FilesLog = {
  action: "pull" | "push";
  at: string;
  sha?: string;
  files: MovedFile[];
  ignored: string[];
  skipped?: string[];
};

/** The conversation another agent opened for a delegated task (the app's `external_agent`, `call_agent` before). */
export type Callee = { workspaceId: string; workspaceName?: string; conversationId: string };

// The app's conversation steps: prose, reasoning (also prose written before a tool call), a tool call as its
// label and argument summary, the notices for an error or the iteration limit, an agent loop's token usage, and a
// Pull or Push done from here (kept by the extension only, drawn as a line of its own).
export type Part =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; name: string; input: string; status: "running" | "done" | "error"; callee?: Callee; detail?: ToolDetail }
  | { kind: "notice"; tone: "error" | "limit"; text: string }
  /** Token totals for one agent loop; `input` includes the `cacheRead` part. */
  | { kind: "usage"; input: number; cacheRead: number; output: number }
  | { kind: "files"; log: FilesLog };
export type Message = { id: string; role: "user" | "assistant"; parts: Part[] };

/** A new message, or a part of a message created or replaced at `index`. */
export type StreamEvent =
  | { type: "message"; message: Message }
  | { type: "part"; messageId: string; index: number; part: Part };

/** Everything the webview renders. The host sends it whole whenever it changes. */
export type ViewState = {
  auth: Auth | null;
  /** A sign-in is waiting for the browser (approval on the instance's connect page). */
  signingIn?: boolean;
  workspaces: Workspace[];
  workspaceId?: string;
  conversations: Conversation[];
  conversationId?: string;
  messages: Message[];
  /** Conversations with a reply in progress, and the workspaces they belong to (their dots blink). */
  runningConversationIds: string[];
  runningWorkspaceIds: string[];
  /** Where the workspace's local copy lives, e.g. "my-project/paodo/reviewer"; absent when no folder is open. */
  localFolder?: string;
  transfer?: "pull" | "push";
  /** The snapshot the shown workspace's files are at, as last loaded; it moves after a push or a reply. */
  snapshot?: string;
};

export type ToWebview =
  | { type: "state"; state: ViewState }
  | { type: "event"; conversationId: string; event: StreamEvent };

export type FromWebview =
  | { type: "ready" }
  | { type: "signIn"; url: string }
  /** Stops waiting for the browser to approve the sign-in. */
  | { type: "cancelSignIn" }
  | { type: "signOut" }
  | { type: "selectWorkspace"; id: string }
  | { type: "selectConversation"; id: string }
  /** Opens another agent's conversation, e.g. the one a delegated task ran in. */
  | { type: "openConversation"; workspaceId: string; conversationId: string }
  /** Opens a tool call's input and output in a tab of their own. */
  | { type: "openToolLog"; messageId: string; index: number }
  /** Opens the files a Pull or Push moved, in a tab of their own. */
  | { type: "openFilesLog"; messageId: string; index: number }
  | { type: "newConversation" }
  | { type: "send"; text: string }
  | { type: "stop" }
  | { type: "pull" }
  | { type: "push" }
  /** Opens the current workspace in the PAODO app, in the browser. */
  | { type: "openApp" };
