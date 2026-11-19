// The client for a real PAODO instance: sign-in, live changes, workspaces, conversations and the files (the
// CLI's tar transfer).
import * as vscode from "vscode";
import type { Auth, Conversation, StreamEvent, Workspace } from "../protocol";
import {
  PENDING_SIGN_IN_MS,
  challengeOf,
  connectUrl,
  createState,
  createVerifier,
  daysLeftToWarn,
  instanceOrigin,
  PROBE_PATH,
  probeVerdict,
  needsRefresh,
  parseSession,
  sessionFrom,
  type Session,
} from "./auth";
import { conversationDetailFrom, conversationsFrom, createdConversationFrom, workspacesFrom, type ConversationDetail } from "./data";
import { SseParser, instanceEventFrom } from "./events";
import { listenForCallback, type Listener } from "./loopback";
import { ReplyBuilder } from "./reply";
import { TRANSFER_MEDIA_TYPE, pack, unpack } from "./transfer";
import type { FileEntry, Outgoing, PaodoClient, PushReceipt, WatchEvent } from "./types";

const SESSION_KEY = "paodo.session";
/** How long the "is this a PAODO instance?" check waits before reporting the address unreachable. */
const PROBE_TIMEOUT_MS = 10_000;
/** Waits between reconnections of the live changes; back to the first after a connection that worked. */
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** The instance pings every 15 s: this long without a byte means the connection died without closing. */
const SILENT_MS = 45_000;

/** The instance no longer accepts this device: the stored session is gone and the user must sign in again. */
class SignedOut extends Error {}

type Reply = { ok: boolean; status: number; body: unknown };

async function reply(response: Response): Promise<Reply> {
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // not JSON: keep the text, it becomes the error message
  }
  return { ok: response.ok, status: response.status, body };
}

function messageOf(r: Reply): string {
  const body = r.body as { error?: unknown } | string | null;
  if (body && typeof body === "object" && typeof body.error === "string") return body.error;
  if (typeof body === "string" && body.trim()) return body.trim().slice(0, 200);
  return `The PAODO instance answered ${r.status}.`;
}

let seq = 0;
/** An id for a message shown while it streams; the instance's copy replaces it on the next reload. */
const liveId = () => `live_${Date.now().toString(36)}_${(seq++).toString(36)}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });
}

// Reads an SSE response to its end, passing each frame's payload on; `onBytes` hears every chunk, pings included.
async function readSse(response: Response, onBytes: () => void, onData: (data: string) => void): Promise<void> {
  if (!response.ok || !response.body) throw new Error(messageOf(await reply(response)));
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    onBytes();
    for (const data of parser.feed(decoder.decode(value, { stream: true }))) onData(data);
  }
}

export class HttpClient implements PaodoClient, vscode.Disposable {
  /** The loopback listener of the sign-in in progress, if any. */
  private listener: Listener | undefined;
  /** The stored session as last read; undefined means "read SecretStorage again". */
  private cached: Session | null | undefined;
  private refreshing: Promise<Session> | undefined;
  private warned = false;
  private subscription: vscode.Disposable;

  constructor(
    private secrets: vscode.SecretStorage,
    private log: vscode.LogOutputChannel,
  ) {
    // Another VS Code window may refresh or sign out: read the shared session again on its next use.
    this.subscription = secrets.onDidChange((e) => {
      if (e.key === SESSION_KEY) this.cached = undefined;
    });
  }

  dispose() {
    this.cancelSignIn();
    this.subscription.dispose();
  }

  // ---------------------------------------------------------------- sign-in

  async restore(): Promise<Auth | null> {
    const session = await this.session();
    if (!session) return null;
    try {
      await this.request("GET", "/api/connect/session");
    } catch (err) {
      if (err instanceof SignedOut) return null;
      // Offline or the instance is down: stay signed in, the next request will tell.
      this.log.warn(`Could not reach ${session.apiUrl} to confirm the sign-in`, err);
    }
    const current = (await this.session()) ?? session;
    this.warnIfEnding(current);
    return this.authOf(current);
  }

  // The browser does the instance's login and the Authorize click, then redirects to a listener on this
  // machine's loopback address; only this window's code_verifier can turn that code into tokens.
  async signIn(url: string): Promise<Auth> {
    const uiUrl = instanceOrigin(url);
    this.cancelSignIn();
    await this.checkInstance(uiUrl);
    const verifier = createVerifier();
    const state = createState();
    const listener = await listenForCallback({ state, uiUrl, doneUrl: `${uiUrl}/`, timeoutMs: PENDING_SIGN_IN_MS });
    this.listener = listener;
    try {
      const page = connectUrl(uiUrl, { challenge: challengeOf(verifier), state, port: listener.port });
      if (!(await vscode.env.openExternal(vscode.Uri.parse(page)))) {
        listener.cancel();
        throw new Error("Could not open the browser to sign in.");
      }
      const { code, apiUrl } = await listener.result;
      const r = await this.token(apiUrl, { grant_type: "authorization_code", code, code_verifier: verifier });
      if (!r.ok) throw new Error(messageOf(r));
      const session = sessionFrom(r.body, { uiUrl, apiUrl }, Date.now());
      // Checked before saving: a sign-in that reports a failure must not be found signed in after a reload.
      const check = await reply(await this.call(session, "GET", "/api/connect/session"));
      if (!check.ok) throw new Error(messageOf(check));
      await this.save(session);
      this.warned = false;
      return this.authOf(session);
    } finally {
      if (this.listener === listener) this.listener = undefined;
    }
  }

  // Throws when the address is certainly not a PAODO instance, so the browser never opens on a "Not found" page.
  private async checkInstance(uiUrl: string): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${uiUrl}${PROBE_PATH}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
    } catch (err) {
      this.log.warn(`Could not reach ${uiUrl}`, err);
      throw new Error(`Could not reach ${uiUrl}. Check the address and your connection.`);
    }
    const r = await reply(response);
    const verdict = probeVerdict(uiUrl, { status: r.status, finalUrl: response.url, body: r.body });
    if (verdict === "login") {
      this.log.info(`${uiUrl} is behind a login (${r.status} from ${response.url}); opening the browser to sign in`);
    } else if (verdict !== "paodo") {
      throw new Error(verdict);
    }
  }

  cancelSignIn() {
    this.listener?.cancel();
    this.listener = undefined;
  }

  async signOut(): Promise<void> {
    this.cancelSignIn();
    if (await this.session()) {
      // Best effort: offline, the tokens stay valid on the instance until they expire or access is turned off.
      await this.request("DELETE", "/api/connect/session").catch((err) =>
        this.log.warn("Could not revoke this device on the instance", err),
      );
    }
    await this.clear();
  }

  private authOf(session: Session): Auth {
    return { url: session.uiUrl };
  }

  private warnIfEnding(session: Session) {
    const days = daysLeftToWarn(session, Date.now());
    if (days === null || this.warned) return;
    this.warned = true;
    const when = days <= 1 ? "within a day" : `in ${days} days`;
    void vscode.window.showWarningMessage(
      `Your PAODO sign-in ends ${when}. Sign out and sign in again to renew it.`,
    );
  }

  // ---------------------------------------------------------------- requests and tokens

  // Every call to the instance goes through here: the token only ever goes to the API origin it was issued
  // for, is refreshed shortly before it expires, and a 401 gets one refresh and one retry.
  private async request(method: string, path: string): Promise<unknown> {
    const r = await reply(await this.authorized((session) => this.call(session, method, path)));
    if (!r.ok) throw new Error(messageOf(r));
    return r.body;
  }

  private async authorized(open: (session: Session) => Promise<Response>): Promise<Response> {
    let session = await this.fresh();
    let response = await open(session);
    if (response.status === 401) {
      await response.body?.cancel();
      session = await this.refresh(session);
      response = await open(session);
      if (response.status === 401) {
        await response.body?.cancel();
        await this.clear();
        throw new SignedOut("This device was signed out of PAODO. Sign in again.");
      }
    }
    return response;
  }

  // A JSON `body`, or `bytes` sent as `contentType` (a tar archive).
  private call(
    session: Session,
    method: string,
    path: string,
    init: { body?: unknown; bytes?: Uint8Array; contentType?: string; signal?: AbortSignal; accept?: string } = {},
  ) {
    const headers: Record<string, string> = { Authorization: `Bearer ${session.accessToken}`, Accept: init.accept ?? "application/json" };
    if (init.bytes) headers["Content-Type"] = init.contentType ?? "application/octet-stream";
    else if (init.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(`${session.apiUrl}${path}`, {
      method,
      headers,
      body: init.bytes ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
      signal: init.signal,
    });
  }

  private token(apiUrl: string, body: Record<string, string>): Promise<Reply> {
    return fetch(`${apiUrl}/api/connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    }).then(reply);
  }

  private async fresh(): Promise<Session> {
    const session = await this.session();
    if (!session || Date.now() >= session.expiresAt) {
      if (session) await this.clear();
      throw new SignedOut("Your PAODO sign-in has ended. Sign in again.");
    }
    return needsRefresh(session, Date.now()) ? this.refresh(session) : session;
  }

  /** One refresh at a time in this window; concurrent callers share it. */
  private refresh(used: Session): Promise<Session> {
    this.refreshing ??= this.rotate(used).finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  // Each refresh token works once. Another window may have used it first: the instance then answers
  // "superseded", and the new tokens are already in the SecretStorage both windows share.
  private async rotate(used: Session): Promise<Session> {
    const r = await this.token(used.apiUrl, { grant_type: "refresh_token", refresh_token: used.refreshToken });
    if (r.ok) {
      const next = sessionFrom(r.body, used, Date.now());
      const stored = await this.reload();
      if (!stored) throw new SignedOut("Signed out of PAODO in another window.");
      if (stored.refreshToken !== used.refreshToken) return stored;
      await this.save(next);
      return next;
    }
    if (r.status === 409) {
      for (let attempt = 1; attempt <= 5; attempt++) {
        await sleep(200 * attempt);
        const stored = await this.reload();
        if (stored && stored.refreshToken !== used.refreshToken) return stored;
      }
      throw new Error("Could not refresh the PAODO sign-in. Try again.");
    }
    if (r.status === 401) {
      await this.clear();
      throw new SignedOut("Your PAODO sign-in has ended or was revoked. Sign in again.");
    }
    throw new Error(messageOf(r));
  }

  // ---------------------------------------------------------------- live changes

  watch(onEvent: (event: WatchEvent) => void): { dispose(): void } {
    const stop = new AbortController();
    void this.follow(onEvent, stop.signal);
    return { dispose: () => stop.abort() };
  }

  private async follow(onEvent: (event: WatchEvent) => void, stop: AbortSignal) {
    let failures = 0;
    while (!stop.aborted) {
      try {
        if (await this.stream(onEvent, stop)) failures = 0;
        else failures++;
      } catch (err) {
        if (stop.aborted) return;
        if (err instanceof SignedOut) return onEvent({ type: "signed_out" });
        failures++;
        this.log.warn("Live updates from PAODO stopped; reconnecting", err);
      }
      await pause(RECONNECT_MS[Math.min(failures, RECONNECT_MS.length - 1)], stop);
    }
  }

  // One connection, read until it ends; true if it got as far as `ready`. Its token is checked like any
  // request's, and the instance ends the stream itself once that token stops being valid.
  private async stream(onEvent: (event: WatchEvent) => void, stop: AbortSignal): Promise<boolean> {
    const connection = new AbortController();
    const cut = () => connection.abort();
    stop.addEventListener("abort", cut, { once: true });
    let silence = setTimeout(cut, SILENT_MS);
    try {
      const response = await this.authorized((session) =>
        this.call(session, "GET", "/api/connect/events", { signal: connection.signal, accept: "text/event-stream" }),
      );
      let ready = false;
      await readSse(response, () => {
        clearTimeout(silence);
        silence = setTimeout(cut, SILENT_MS);
      }, (data) => {
        const event = instanceEventFrom(data);
        if (event?.type === "ready") ready = true;
        if (event) onEvent(event);
      });
      return ready;
    } catch (err) {
      if (connection.signal.aborted && !stop.aborted) throw new Error("The live connection went silent.");
      throw err;
    } finally {
      clearTimeout(silence);
      stop.removeEventListener("abort", cut);
    }
  }

  // ---------------------------------------------------------------- storage

  private async session(): Promise<Session | null> {
    if (this.cached === undefined) this.cached = parseSession(await this.secrets.get(SESSION_KEY));
    return this.cached;
  }

  private reload(): Promise<Session | null> {
    this.cached = undefined;
    return this.session();
  }

  private async save(session: Session) {
    this.cached = session;
    await this.secrets.store(SESSION_KEY, JSON.stringify(session));
  }

  private async clear() {
    this.cached = null;
    await this.secrets.delete(SESSION_KEY);
  }

  // ---------------------------------------------------------------- data

  async listWorkspaces(): Promise<Workspace[]> {
    return workspacesFrom(await this.request("GET", "/api/workspaces"));
  }

  async listConversations(workspaceId: string): Promise<Conversation[]> {
    return conversationsFrom(await this.request("GET", `${base(workspaceId)}/conversations`));
  }

  async createConversation(workspaceId: string): Promise<Conversation> {
    return createdConversationFrom(await this.request("POST", `${base(workspaceId)}/conversations`));
  }

  async getConversation(workspaceId: string, conversationId: string): Promise<ConversationDetail> {
    const body = await this.request("GET", `${base(workspaceId)}/conversations/${encodeURIComponent(conversationId)}?detail=tools`);
    return conversationDetailFrom(body, conversationId);
  }

  // The instance does not echo the user's message: it is shown from here, and its own copy replaces it once
  // the conversation is reloaded.
  send(
    workspaceId: string,
    conversationId: string,
    message: Outgoing,
    onEvent: (event: StreamEvent) => void,
    signal: AbortSignal,
  ): Promise<boolean> {
    onEvent({ type: "message", message: { id: liveId(), role: "user", parts: [{ kind: "text", text: message.text }] } });
    return this.chat(workspaceId, { message: message.text, conversationId }, onEvent, signal);
  }

  attach(workspaceId: string, conversationId: string, onEvent: (event: StreamEvent) => void, signal: AbortSignal): Promise<boolean> {
    return this.chat(workspaceId, { conversationId }, onEvent, signal);
  }

  async stop(workspaceId: string, conversationId: string): Promise<void> {
    await this.request("POST", `${base(workspaceId)}/conversations/${encodeURIComponent(conversationId)}/stop`);
  }

  // One chat stream, as the app's chat opens it: a message starts a run, none re-attaches to the run in progress
  // (replayed from its start). Closing the stream only detaches; stop() is what ends a run.
  private async chat(
    workspaceId: string,
    body: { message?: string; conversationId: string },
    onEvent: (event: StreamEvent) => void,
    signal: AbortSignal,
  ): Promise<boolean> {
    let builder: ReplyBuilder | undefined;
    try {
      const response = await this.authorized((session) =>
        this.call(session, "POST", `${base(workspaceId)}/chat`, { body, signal, accept: "text/event-stream" }),
      );
      await readSse(response, () => undefined, (data) => (builder ??= new ReplyBuilder(liveId(), onEvent)).feed(data));
    } catch (err) {
      if (signal.aborted) return false;
      if (builder) {
        this.log.warn("Lost the connection to a reply in progress", err);
        return false;
      }
      throw err;
    }
    return builder?.ended ?? false;
  }

  // ---------------------------------------------------------------- files

  async pullFiles(workspaceId: string): Promise<FileEntry[]> {
    const response = await this.authorized((session) =>
      this.call(session, "GET", `${base(workspaceId)}/files/transfer?path=.`, { accept: TRANSFER_MEDIA_TYPE }),
    );
    if (!response.ok) throw new Error(messageOf(await reply(response)));
    return unpack(new Uint8Array(await response.arrayBuffer()));
  }

  // Deletions first, so a file that became a folder (or the reverse) is not refused as a conflict. Each answer must
  // be the instance's OK: the PUT's means every file landed and the undo snapshot was saved.
  async pushFiles(workspaceId: string, files: FileEntry[], deleted: string[]): Promise<PushReceipt> {
    for (const path of deleted) {
      await this.request("DELETE", `${base(workspaceId)}/files/content?path=${encodeURIComponent(path)}`);
    }
    if (!files.length) return { ignored: [] };
    const bytes = await pack(files);
    const r = await reply(
      await this.authorized((session) =>
        this.call(session, "PUT", `${base(workspaceId)}/files/transfer?dest=.`, { bytes, contentType: TRANSFER_MEDIA_TYPE }),
      ),
    );
    const body = r.body as { ok?: unknown; ignored?: unknown } | null;
    if (!r.ok || body?.ok !== true) throw new Error(messageOf(r));
    return { ignored: Array.isArray(body.ignored) ? body.ignored.filter((p): p is string => typeof p === "string") : [] };
  }
}

const base = (workspaceId: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}`;
