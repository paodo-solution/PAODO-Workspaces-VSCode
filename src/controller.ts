// All chat state lives here; webviews only render it and send actions back. The instance is reached
// through PaodoClient only, and the local copy through FileSync only.
import * as vscode from "vscode";
import { SignInCancelled, type PaodoClient, type WatchEvent } from "./client";
import { FileSync, locate, type Transfer } from "./files";
import type { Auth, FilesLog, FromWebview, Message, Conversation, StreamEvent, ToWebview, ViewState, Workspace } from "./protocol";
import { shortSha } from "./format";
import { toolLogKey, type ToolLogs } from "./toolLog";
import { applyStreamEvent } from "./transcript";
import { errorDetail, errorMessage } from "./networkError";

const WORKSPACE_KEY = "paodo.workspaceId";
const SHOW_LOG = "Show Log";
/** Changes often come in bursts (a run saves its conversation more than once): one reload per burst. */
const COALESCE_MS = 300;

// A reply this window follows: one it sent (`local`), or one started elsewhere that the shown conversation attached
// to. `messages` is that conversation with the reply so far; aborting only stops following, the run goes on.
type Live = { workspaceId: string; abort: AbortController; local: boolean; messages: Message[] };
type Follow = (onEvent: (event: StreamEvent) => void, signal: AbortSignal) => Promise<boolean>;

export class ChatController implements vscode.Disposable {
  private webviews = new Set<vscode.Webview>();
  private auth: Auth | null = null;
  private workspaces: Workspace[] = [];
  private workspaceId: string | undefined;
  private conversations: Conversation[] = [];
  private conversationId: string | undefined;
  /** The shown conversation's messages as last loaded, and which conversation they belong to. */
  private messages: Message[] = [];
  private messagesOf: string | undefined;
  // The Pull/Push lines drawn in each conversation, kept here only (never on the instance): each goes back at its
  // place in the list when the conversation reloads, until VS Code closes.
  private lines = new Map<string, { index: number; message: Message }[]>();
  /** The snapshot the shown workspace's files were at when its conversation last loaded. */
  private snapshot: { workspaceId: string; sha: string } | undefined;
  /** Replies followed, by conversation: several agents, or conversations of one agent, can work at once. */
  private live = new Map<string, Live>();
  /** Replies running on the instance, started anywhere (web app, API, a schedule): conversation id → workspace id. */
  private remoteRunning = new Map<string, string>();
  // Replies that ended here but that the instance has not saved yet (it says so with `run_ended`): until then it
  // still reports them running, without the reply, so a reload would make the reply vanish and replay.
  private settling = new Set<string>();
  /** The last state sent to the webviews: an identical one is not sent again, so the page is not redrawn for nothing. */
  private lastState: string | undefined;
  private watching: { dispose(): void } | undefined;
  private pending = new Map<string, ReturnType<typeof setTimeout>>();
  private transfer: "pull" | "push" | undefined;
  private signingIn = false;
  private ready: Promise<void>;
  private runningChanged = new vscode.EventEmitter<boolean>();
  /** Fires with whether any conversation is running, e.g. to show the LED on the tab. */
  readonly onDidChangeRunning = this.runningChanged.event;

  constructor(
    private memento: vscode.Memento,
    private client: PaodoClient,
    private files: FileSync,
    private toolLogs: ToolLogs,
    private log: vscode.LogOutputChannel,
  ) {
    this.workspaceId = memento.get<string>(WORKSPACE_KEY);
    this.ready = client.restore().then(
      (auth) => this.setAuth(auth),
      (err) => this.log.error("Could not restore the previous sign-in", err),
    );
  }

  get isRunning() {
    return this.localRuns().length > 0 || this.remoteRunning.size > 0;
  }

  /** Connects a webview: it receives every state update and its actions are handled here. */
  attach(webview: vscode.Webview): vscode.Disposable {
    this.webviews.add(webview);
    const sub = webview.onDidReceiveMessage((m: FromWebview) => void this.handle(m));
    void this.ready.then(() => this.syncWatch());
    return new vscode.Disposable(() => {
      this.webviews.delete(webview);
      sub.dispose();
      this.syncWatch();
    });
  }

  async handle(msg: FromWebview): Promise<void> {
    try {
      await this.ready;
      switch (msg.type) {
        case "ready":
          // A page that just loaded has nothing drawn yet: it gets the state even if it did not change.
          this.lastState = undefined;
          await this.load();
          break;
        case "signIn":
          await this.signIn(msg.url);
          break;
        case "cancelSignIn":
          this.client.cancelSignIn();
          return;
        case "signOut":
          await this.signOut();
          break;
        case "selectWorkspace":
          this.workspaceId = msg.id;
          this.conversationId = undefined;
          await this.memento.update(WORKSPACE_KEY, msg.id);
          await this.loadConversations();
          await this.loadMessages();
          break;
        case "selectConversation":
          this.conversationId = msg.id;
          await this.loadMessages();
          break;
        case "openConversation":
          if (msg.workspaceId !== this.workspaceId) {
            this.workspaceId = msg.workspaceId;
            await this.memento.update(WORKSPACE_KEY, msg.workspaceId);
          }
          this.conversationId = msg.conversationId;
          await this.loadConversations();
          await this.loadMessages();
          break;
        case "newConversation":
          if (!this.auth || !this.workspaceId) return;
          this.conversationId = (await this.client.createConversation(this.workspaceId)).id;
          await this.loadConversations();
          await this.loadMessages();
          break;
        case "openFilesLog": {
          const part = this.shown().find((m) => m.id === msg.messageId)?.parts[msg.index];
          const ws = this.current();
          if (part?.kind === "files" && ws) await this.toolLogs.showFiles(`files/${ws.id}/${part.log.at}`, part.log, ws.name);
          return;
        }
        case "openToolLog": {
          const part = this.shown().find((m) => m.id === msg.messageId)?.parts[msg.index];
          if (part?.kind === "tool" && this.conversationId) {
            await this.toolLogs.show(toolLogKey(this.conversationId, msg.messageId, msg.index), part);
          }
          return;
        }
        case "send":
          return await this.send(msg.text);
        case "stop":
          return await this.stop();
        case "pull":
          return await this.pull();
        case "push":
          return await this.push();
        case "openApp":
          return this.openApp();
      }
      await this.pushState();
    } catch (err) {
      if (err instanceof SignInCancelled) return void (await this.pushState().catch(() => undefined));
      this.log.error(`Action "${msg.type}" failed: ${errorDetail(err)}`, err);
      void vscode.window.showErrorMessage(`PAODO: ${errorMessage(err)}`);
      // Resync the views, e.g. so a failed sign-in does not leave "Signing in…" on screen.
      await this.pushState().catch(() => undefined);
    }
  }

  /** Re-sends the state, e.g. after the folders open in the window changed. */
  refresh() {
    void this.pushState().catch(() => undefined);
  }

  dispose() {
    for (const live of this.live.values()) live.abort.abort();
    this.stopWatching();
    this.runningChanged.dispose();
  }

  // ---------------------------------------------------------------- live changes

  // Only while signed in with the tab open: nothing is followed for a tab nobody has open.
  private syncWatch() {
    const wanted = !!this.auth && this.webviews.size > 0;
    if (wanted && !this.watching) this.watching = this.client.watch((e) => void this.onInstanceEvent(e));
    else if (!wanted) this.stopWatching();
  }

  private stopWatching() {
    this.watching?.dispose();
    this.watching = undefined;
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    for (const live of this.live.values()) if (!live.local) live.abort.abort();
    if (this.remoteRunning.size) {
      this.remoteRunning.clear();
      this.runningChanged.fire(this.isRunning);
    }
  }

  private async onInstanceEvent(e: WatchEvent) {
    try {
      switch (e.type) {
        case "signed_out":
          await this.signOut();
          break;
        case "ready":
          // A new connection: whatever happened while disconnected is caught up by reloading everything.
          this.setRemoteRunning(new Map(e.running.map((r) => [r.conversationId, r.workspaceId])));
          for (const id of this.settling) if (!this.remoteRunning.has(id)) this.settling.delete(id);
          await this.load();
          break;
        case "workspaces_changed":
          return this.coalesce("workspaces", () => this.load());
        case "conversations_changed":
          if (e.workspaceId !== this.workspaceId) return;
          return this.coalesce(`conversations:${e.workspaceId}`, async () => {
            if (this.workspaceId !== e.workspaceId) return;
            await this.loadConversations();
            await this.loadMessages();
          });
        case "run_started":
        case "run_ended": {
          const next = new Map(this.remoteRunning);
          if (e.type === "run_started") next.set(e.conversationId, e.workspaceId);
          else next.delete(e.conversationId);
          this.setRemoteRunning(next);
          // Started: show its message and follow the reply live. Ended: the instance has saved it, so it is reloaded.
          // A new run also means the previous one was saved, should its `run_ended` have been missed.
          const settled = this.settling.delete(e.conversationId) && e.type === "run_ended";
          if (e.conversationId === this.conversationId && (e.type === "run_started" || settled)) await this.loadMessages();
          break;
        }
      }
      await this.pushState();
    } catch (err) {
      this.log.warn(`Could not apply the instance's "${e.type}" change`, err);
    }
  }

  private coalesce(key: string, reload: () => Promise<void>) {
    if (this.pending.has(key)) return;
    const timer = setTimeout(() => {
      this.pending.delete(key);
      reload()
        .then(() => this.pushState())
        .catch((err) => this.log.warn("Could not reload after a change on the instance", err));
    }, COALESCE_MS);
    this.pending.set(key, timer);
  }

  private setRemoteRunning(next: Map<string, string>) {
    this.remoteRunning = next;
    this.runningChanged.fire(this.isRunning);
  }

  // ---------------------------------------------------------------- loading

  /** Also sets the `paodo.signedIn` context key, which shows or hides the signed-in commands. */
  private async setAuth(auth: Auth | null) {
    this.auth = auth;
    this.syncWatch();
    await vscode.commands.executeCommand("setContext", "paodo.signedIn", !!auth);
  }

  private async load() {
    if (!this.auth) return;
    this.workspaces = await this.client.listWorkspaces();
    if (!this.workspaces.some((w) => w.id === this.workspaceId)) this.workspaceId = this.workspaces[0]?.id;
    await this.loadConversations();
    await this.loadMessages();
  }

  private async loadConversations() {
    this.conversations = this.workspaceId ? await this.client.listConversations(this.workspaceId) : [];
    if (!this.conversations.some((s) => s.id === this.conversationId)) this.conversationId = this.conversations[0]?.id;
  }

  // The shown conversation, from the instance, unless a reply being followed already shows it. A reply in progress
  // is attached to, so it streams here as it does in the app; a conversation no longer shown stops being followed.
  private async loadMessages() {
    const { workspaceId, conversationId } = this;
    for (const [id, live] of this.live) if (!live.local && id !== conversationId) live.abort.abort();
    if (!this.auth || !workspaceId || !conversationId) {
      this.messages = [];
      this.messagesOf = undefined;
      return;
    }
    if (this.live.has(conversationId)) return;
    const detail = await this.client.getConversation(workspaceId, conversationId);
    if (this.workspaceId !== workspaceId || this.conversationId !== conversationId || this.live.has(conversationId)) return;
    if (detail.running && this.settling.has(conversationId)) return;
    this.settling.delete(conversationId);
    this.messages = this.withLines(conversationId, detail.messages);
    this.messagesOf = conversationId;
    this.snapshot = detail.snapshot ? { workspaceId, sha: detail.snapshot } : undefined;
    if (detail.running) {
      const live: Live = { workspaceId, abort: new AbortController(), local: false, messages: [...detail.messages] };
      void this.follow(conversationId, live, (onEvent, signal) => this.client.attach(workspaceId, conversationId, onEvent, signal))
        .then(() => this.pushState())
        .catch((err) => this.log.warn("Could not follow a reply in progress", err));
    }
  }

  // Shows "Waiting for your browser" until the browser hands the sign-in back, it is cancelled, or it fails.
  private async signIn(url: string) {
    this.signingIn = true;
    await this.pushState();
    try {
      await this.setAuth(await this.client.signIn(url.trim().replace(/\/+$/, "")));
    } finally {
      this.signingIn = false;
    }
    await this.load();
  }

  private async signOut() {
    for (const live of this.live.values()) live.abort.abort();
    await this.client.signOut();
    await this.setAuth(null);
    this.workspaces = [];
    this.conversations = [];
    this.conversationId = undefined;
    this.messages = [];
    this.messagesOf = undefined;
  }

  // ---------------------------------------------------------------- chat

  private async send(text: string) {
    if (!this.auth || !this.workspaceId || !text.trim()) return;
    if (this.conversationId && this.isReplying(this.conversationId)) return;
    const workspaceId = this.workspaceId;
    if (!this.conversationId) {
      this.conversationId = (await this.client.createConversation(workspaceId)).id;
      this.messages = [];
      this.messagesOf = this.conversationId;
    }
    const conversationId = this.conversationId;
    // An attach to a reply that has just ended may still be open: this send replaces it.
    this.live.get(conversationId)?.abort.abort();

    const live: Live = { workspaceId, abort: new AbortController(), local: true, messages: [...this.shown()] };
    await this.follow(conversationId, live, (onEvent, signal) => this.client.send(workspaceId, conversationId, { text }, onEvent, signal));
    if (this.workspaceId === workspaceId) await this.loadConversations();
    await this.pushState();
  }

  // Streams one reply into `live.messages` and to the webviews. Once it ends, what it streamed stays on screen
  // until the conversation is reloaded; a stream cut before the end is caught up by reloading (and re-attaching).
  private async follow(conversationId: string, live: Live, stream: Follow) {
    this.live.set(conversationId, live);
    if (live.local) this.runningChanged.fire(this.isRunning);
    await this.pushState();
    let ended = false;
    try {
      ended = await stream((event) => {
        applyStreamEvent(live.messages, event);
        if (event.type === "part" && event.part.kind === "tool") {
          this.toolLogs.update(toolLogKey(conversationId, event.messageId, event.index), event.part);
        }
        if (this.live.get(conversationId) === live) this.post({ type: "event", conversationId, event });
      }, live.abort.signal);
    } finally {
      if (this.live.get(conversationId) === live) {
        this.live.delete(conversationId);
        if (ended && this.conversationId === conversationId) {
          this.messages = live.messages;
          this.messagesOf = conversationId;
        }
      }
      if (live.local) this.runningChanged.fire(this.isRunning);
    }
    // Reloaded on `run_ended`, once saved: that moves the header's snapshot if the reply changed the agent's files.
    if (ended) this.settling.add(conversationId);
    if (!ended && !live.abort.signal.aborted && this.conversationId === conversationId) await this.loadMessages();
  }

  private async stop() {
    const id = this.conversationId;
    const workspaceId = id && (this.live.get(id)?.workspaceId ?? this.remoteRunning.get(id));
    if (id && workspaceId) await this.client.stop(workspaceId, id);
  }

  private localRuns(): Array<[string, Live]> {
    return [...this.live].filter(([, live]) => live.local);
  }

  /** Whether the conversation has a reply in progress, sent from here or anywhere else. */
  private isReplying(conversationId: string) {
    return !!this.live.get(conversationId)?.local || this.remoteRunning.has(conversationId);
  }

  private shown(): Message[] {
    const id = this.conversationId;
    if (!id) return [];
    return this.live.get(id)?.messages ?? (this.messagesOf === id ? this.messages : []);
  }

  /** Whether one of this workspace's conversations is replying: its files must not be pushed under it. */
  private isWorking(workspaceId: string) {
    return (
      this.localRuns().some(([, live]) => live.workspaceId === workspaceId) ||
      [...this.remoteRunning.values()].includes(workspaceId)
    );
  }

  // ---------------------------------------------------------------- files and app

  private current(): Workspace | undefined {
    return this.auth ? this.workspaces.find((w) => w.id === this.workspaceId) : undefined;
  }

  private async pull() {
    const ws = this.current();
    // Pull only reads the agent's files, so it is allowed while the agent replies.
    if (!ws || this.transfer) return;
    await this.transferring(ws, "pull", () => this.files.pull(ws));
  }

  private async push() {
    const ws = this.current();
    // Push is greyed out while the agent replies; this only guards against a stale click.
    if (!ws || this.transfer || this.isWorking(ws.id)) return;
    await this.transferring(ws, "push", () => this.files.push(ws));
  }

  // Once the files moved, the conversation is reloaded so the header shows the new snapshot. The move then appears
  // as a line in the conversation on screen, and in a notification; both open what moved.
  private async transferring(ws: Workspace, kind: "pull" | "push", run: () => Promise<Transfer | undefined>) {
    const working = this.isWorking(ws.id);
    this.transfer = kind;
    await this.pushState();
    let moved: Transfer | undefined;
    try {
      moved = await run();
    } finally {
      this.transfer = undefined;
      await this.pushState();
    }
    if (!moved) return;
    // Only a sha reloaded now names the files, and none does while a reply is moving them past it.
    if (this.snapshot?.workspaceId === ws.id) this.snapshot = undefined;
    if (this.workspaceId === ws.id) await this.loadMessages().catch(() => undefined);
    await this.pushState();
    const fresh = !working && !this.isWorking(ws.id) && this.snapshot?.workspaceId === ws.id;
    const sha = fresh ? this.snapshot?.sha : undefined;
    this.addLine(ws.id, { action: moved.action, at: moved.at, files: moved.files, ignored: moved.ignored, ...(moved.skipped ? { skipped: moved.skipped } : {}), ...(sha ? { sha } : {}) });
    await this.pushState();
    const text = `${moved.summary}${sha ? ` Snapshot ${shortSha(sha)}.` : ""}`;
    const show = moved.warning ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    // Not awaited: a notification left open must not hold the transfer.
    void show(text, SHOW_LOG).then((pick) => {
      if (pick === SHOW_LOG) void this.toolLogs.showFiles(`files/${ws.id}/${moved.at}`, { ...moved, sha }, ws.name);
    });
  }

  /** Draws a Pull or Push at the end of the workspace's conversation on screen, if one is shown. */
  private addLine(workspaceId: string, log: FilesLog) {
    const conversationId = this.conversationId;
    if (this.workspaceId !== workspaceId || !conversationId) return;
    const shown = this.shown();
    const message: Message = { id: `files:${log.at}`, role: "user", parts: [{ kind: "files", log }] };
    const lines = this.lines.get(conversationId) ?? [];
    lines.push({ index: shown.length, message });
    this.lines.set(conversationId, lines);
    shown.push(message);
    if (this.messagesOf !== conversationId && !this.live.has(conversationId)) {
      this.messages = [message];
      this.messagesOf = conversationId;
    }
  }

  /** The conversation's messages with its Pull/Push lines put back where they were drawn. */
  private withLines(conversationId: string, messages: Message[]): Message[] {
    const lines = this.lines.get(conversationId);
    if (!lines) return messages;
    const out = [...messages];
    for (const { index, message } of lines) out.splice(Math.min(index, out.length), 0, message);
    return out;
  }

  // The browser already holds the PAODO login session, so the page opens without signing in again.
  private openApp() {
    const ws = this.current();
    if (!this.auth || !ws) return;
    void vscode.env.openExternal(vscode.Uri.parse(`${this.auth.url}/workspace/${encodeURIComponent(ws.id)}`));
  }

  // ---------------------------------------------------------------- state

  private async pushState() {
    const { auth, workspaceId, conversationId } = this;
    const local = this.localRuns();
    const ws = this.current();
    const state: ViewState = {
      auth,
      signingIn: this.signingIn,
      workspaces: this.workspaces,
      workspaceId,
      conversations: this.conversations,
      conversationId,
      messages: auth ? this.shown() : [],
      runningConversationIds: [...new Set([...local.map(([id]) => id), ...this.remoteRunning.keys()])],
      runningWorkspaceIds: [...new Set([...local.map(([, live]) => live.workspaceId), ...this.remoteRunning.values()])],
      localFolder: ws && locate(ws)?.where,
      transfer: this.transfer,
      snapshot: this.snapshot && this.snapshot.workspaceId === workspaceId ? this.snapshot.sha : undefined,
    };
    const json = JSON.stringify(state);
    if (json === this.lastState) return;
    this.lastState = json;
    this.post({ type: "state", state });
  }

  private post(message: ToWebview) {
    for (const w of this.webviews) void w.postMessage(message);
  }
}
