// Chat webview. Renders the state the extension host sends; every action goes back as a message.
// Bundled by esbuild into out/webview/chat.js, which runs in the webview's browser context.
import { filesHeadline, shortSha } from "../format";
import type { FromWebview, Message, Part, StreamEvent, ToWebview, ViewState, Workspace } from "../protocol";
import { applyStreamEvent } from "../transcript";
import { md } from "./markdown";
import { ago, esc, host, preview } from "./text";

/** What the page keeps across being hidden or reloaded: only view details, never chat state. */
type Saved = { draft?: string; openTools?: string[] };

declare function acquireVsCodeApi(): {
  postMessage(message: FromWebview): void;
  getState(): Saved | undefined;
  setState(state: Saved): void;
};

type SignedIn = ViewState & { auth: NonNullable<ViewState["auth"]> };

const vscode = acquireVsCodeApi();
const app = document.getElementById("app")!;
const LOGO = document.body.dataset.logo ?? "";

let state: ViewState | null = null;
let draft = vscode.getState()?.draft ?? "";
const openTools = new Set<string>(vscode.getState()?.openTools); // "<messageId>:<index>" of tool calls and reasoning the user expanded
const save = () => vscode.setState({ draft, openTools: [...openTools] });

window.addEventListener("message", (e: MessageEvent<ToWebview>) => {
  const m = e.data;
  if (m.type === "state") {
    state = m.state;
    render();
    announce(m.state);
  } else if (m.type === "event") {
    applyEvent(m.conversationId, m.event);
  }
});
vscode.postMessage({ type: "ready" });

const send = (msg: FromWebview) => vscode.postMessage(msg);
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.querySelector<T>(sel)!;
const icon = (name: string) => `<i class="codicon codicon-${name}" aria-hidden="true"></i>`;
const LED = `<span class="led" role="img" aria-label="Running" title="Running"></span>`;
const LED_SLOT = `<span class="led off" aria-hidden="true"></span>`;
/** A conversation id as the app shows it: its first 8 characters. The full id stays the key. */
const shortId = (id: string) => id.slice(0, 8);
/** The title, unless it only repeats the short id (the app's default title): then the id says it all. */
const subtitle = (c: { id: string; title: string }) => (c.title === shortId(c.id) ? "" : c.title);

function render() {
  if (!state) return;
  if (state.auth) renderChat(state as SignedIn);
  else renderLogin();
}

// ------------------------------------------------------------------ login

function renderLogin() {
  const signingIn = !!state?.signingIn;
  const typed = app.querySelector<HTMLInputElement>("#url")?.value;
  app.innerHTML = `
    <div class="login">
      <img class="hero-logo" src="${esc(LOGO)}" alt="">
      <div class="wordmark">PAODO Workspace agents</div>
      <p class="muted">Sign in to a PAODO Workspaces instance to chat with its agents.</p>
      <form id="loginForm">
        <input id="url" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" required aria-label="PAODO address" placeholder="paodo.example.com" ${signingIn ? "disabled" : ""}>
        <button type="submit" class="primary" ${signingIn ? "disabled" : ""}>
          ${signingIn ? "Waiting for your browser…" : "Sign in"}
        </button>
      </form>
      ${
        signingIn
          ? `<p class="muted small">Finish signing in to PAODO in the browser tab that just opened. <button type="button" class="text-btn" id="cancelSignIn">Cancel</button></p>`
          : `<p class="muted small">Your browser opens so you can sign in to your PAODO instance.</p>`
      }
    </div>`;
  if (typed) $<HTMLInputElement>("#url").value = typed;
  $("#loginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    send({ type: "signIn", url: $<HTMLInputElement>("#url").value });
  });
  app.querySelector("#cancelSignIn")?.addEventListener("click", () => send({ type: "cancelSignIn" }));
}

// ------------------------------------------------------------------ chat

function renderChat(s: SignedIn) {
  const ws = s.workspaces.find((w) => w.id === s.workspaceId);
  const conversation = s.conversations.find((x) => x.id === s.conversationId);
  const fresh = !conversation || s.messages.length === 0;
  const isRunning = (id?: string) => !!id && s.runningConversationIds.includes(id);
  const running = isRunning(s.conversationId);
  const agentBusy = s.conversations.some((x) => isRunning(x.id)); // any conversation of this agent, the shown one included
  const hadFocus = document.activeElement?.id === "input";
  const menu = openMenu();

  app.innerHTML = `
    <div class="chat">
      <header class="bar">
        <div class="title">
          <div class="ellipsis">${running ? LED : ""}${ws ? `<span class="agent-name">${esc(ws.name)}</span><span class="sep" aria-hidden="true">·</span>` : ""}${conversation ? `<span class="conversation-id" title="Conversation id">${esc(shortId(conversation.id))}</span>` : `<span class="muted">New conversation</span>`}${s.snapshot ? `<span class="sep" aria-hidden="true">·</span><span class="conversation-id muted" title="Snapshot the workspace files are at">${esc(shortSha(s.snapshot))}</span>` : ""}</div>
          ${conversation && subtitle(conversation) ? `<div class="summary muted ellipsis" title="${esc(conversation.title)}">${esc(preview(conversation.title))}</div>` : ""}
        </div>
        <button id="openAppBtn" class="icon-btn" title="Open ${esc(ws?.name ?? "this workspace")} in PAODO" aria-label="Open ${esc(ws?.name ?? "this workspace")} in PAODO">${icon("link-external")}</button>
        <button id="historyBtn" class="icon-btn" title="${agentBusy ? "Conversations (one is running)" : "Conversations"}" aria-label="${agentBusy ? "Conversations (one is running)" : "Conversations"}" aria-haspopup="menu" aria-expanded="false" aria-controls="historyMenu">${icon("history")}${agentBusy ? `<span class="led badge" aria-hidden="true"></span>` : ""}</button>
        <button id="newBtn" class="icon-btn" title="New conversation" aria-label="New conversation">${icon("add")}</button>
      </header>

      <div id="historyMenu" class="menu history" role="menu" aria-label="Conversations" hidden>
        <div class="menu-list" role="none">
          ${s.conversations
            .map(
              (x) => `
            <button class="menu-item conversation ${x.id === s.conversationId ? "current" : ""}" role="menuitemradio" aria-checked="${x.id === s.conversationId}" tabindex="-1" data-conversation="${esc(x.id)}">
              <span class="row">
                <span class="ellipsis name">${isRunning(x.id) ? LED : LED_SLOT}<span class="conversation-id">${esc(shortId(x.id))}</span></span>
                <span class="muted small nowrap">${ago(x.updatedAt)}</span>
              </span>
              ${subtitle(x) ? `<span class="muted small ellipsis" title="${esc(x.title)}">${esc(preview(x.title))}</span>` : ""}
            </button>`,
            )
            .join("")}
          ${s.conversations.length ? "" : `<div class="muted small pad">No conversations yet with ${esc(ws?.name ?? "this workspace")}.</div>`}
        </div>
      </div>

      <main id="log" class="log" aria-label="Messages">
        <div id="msgs">${s.messages.length ? "" : welcome(ws)}</div>
        <div id="working" class="working" ${running ? "" : "hidden"}><span class="spinner"></span>${esc(ws?.name ?? "Agent")} is working…</div>
      </main>

      <footer class="composer">
        <div id="workspaceMenu" class="menu workspaces" role="menu" aria-label="Workspaces" hidden>
          <div class="menu-header muted small ellipsis" role="none" title="${esc(s.auth.url)}">${esc(host(s.auth.url))}</div>
          <div class="menu-list" role="none">
            ${s.workspaces
              .map(
                (w) => `
              <button class="menu-item ws ${w.id === s.workspaceId ? "current" : ""}" role="menuitemradio" aria-checked="${w.id === s.workspaceId}" tabindex="-1" data-workspace="${esc(w.id)}">
                ${wsDot(s, w)}
                <span class="ellipsis">${esc(w.name)}</span>
              </button>`,
              )
              .join("")}
          </div>
          <div class="menu-sep" role="separator"></div>
          <button class="menu-item" id="signOutBtn" role="menuitem" tabindex="-1">${icon("sign-out")} Sign out</button>
        </div>
        ${ws ? `<div class="context-bar">${transferButtons(s, ws)}</div>` : ""}
        <div class="composer-box">
          <textarea id="input" rows="1" placeholder="Ask ${esc(ws?.name ?? "the agent")}…" aria-label="Message to ${esc(ws?.name ?? "the agent")}" title="Enter to send, Shift+Enter for a new line"></textarea>
          <div class="composer-row">
            <button id="wsBtn" class="pill" title="Workspace" aria-haspopup="menu" aria-expanded="false" aria-controls="workspaceMenu">
              ${ws ? anyAgentDot(s) : ""}${esc(ws?.name ?? "No workspace")}${icon("chevron-down")}
            </button>
            <span class="spacer"></span>
            <button id="sendBtn" class="send ${running ? "stop" : ""}" title="${running ? "Stop" : "Send (Enter)"}" aria-label="${running ? "Stop" : "Send"}">
              ${icon(running ? "debug-stop" : "arrow-up")}
            </button>
          </div>
        </div>
      </footer>
    </div>`;

  const msgs = $("#msgs");
  for (const m of s.messages) msgs.appendChild(messageEl(m));

  $("#newBtn").addEventListener("click", () => send({ type: "newConversation" }));
  $("#historyBtn").addEventListener("click", () => toggleMenu("historyMenu"));
  $("#wsBtn").addEventListener("click", () => toggleMenu("workspaceMenu"));
  $("#signOutBtn").addEventListener("click", () => send({ type: "signOut" }));
  $("#openAppBtn").addEventListener("click", () => send({ type: "openApp" }));
  app.querySelector("#pullBtn")?.addEventListener("click", () => send({ type: "pull" }));
  app.querySelector("#pushBtn")?.addEventListener("click", () => send({ type: "push" }));

  msgs.addEventListener("click", (e) => {
    const log = (e.target as HTMLElement).closest<HTMLElement>(".tool-log");
    if (log?.dataset.message) {
      const type = log.dataset.files ? "openFilesLog" : "openToolLog";
      return send({ type, messageId: log.dataset.message, index: Number(log.dataset.index) });
    }
    const link = (e.target as HTMLElement).closest<HTMLElement>(".callee");
    const workspaceId = link?.dataset.workspace;
    const conversationId = link?.dataset.conversation;
    if (workspaceId && conversationId) send({ type: "openConversation", workspaceId, conversationId });
  });

  $("#historyMenu").addEventListener("click", (e) => {
    const id = (e.target as HTMLElement).closest(".menu-item")?.getAttribute("data-conversation");
    if (!id) return;
    closeMenus();
    send({ type: "selectConversation", id });
  });

  $("#workspaceMenu").addEventListener("click", (e) => {
    const id = (e.target as HTMLElement).closest(".menu-item")?.getAttribute("data-workspace");
    if (!id) return;
    closeMenus();
    if (id !== s.workspaceId) send({ type: "selectWorkspace", id });
  });

  const input = $<HTMLTextAreaElement>("#input");
  const sendBtn = $<HTMLButtonElement>("#sendBtn");
  const syncSend = () => (sendBtn.disabled = !running && !draft.trim());
  input.value = draft;
  autosize(input);
  syncSend();
  input.addEventListener("input", () => {
    draft = input.value;
    save();
    autosize(input);
    syncSend();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  sendBtn.addEventListener("click", () => (running ? send({ type: "stop" }) : submit()));

  if (menu) reopenMenu(menu);
  if (!menu?.focused && (hadFocus || fresh)) input.focus();
  scrollToBottom();
}

function welcome(ws: Workspace | undefined) {
  if (!ws) return `<div class="welcome"><div class="welcome-center muted">No workspaces on this instance.</div></div>`;
  return `<div class="welcome">
    <div class="brand"><img src="${esc(LOGO)}" alt=""><span class="wordmark">PAODO Workspace agents</span></div>
    <div class="welcome-center">
      <img class="hero-logo" src="${esc(LOGO)}" alt="">
      <div class="welcome-title">${esc(ws.name)}</div>
      <div class="muted">${esc(ws.description)}</div>
    </div>
  </div>`;
}

// A Pull or Push, as a line in the conversation; its code button opens the files it moved, with the snapshot.
function divider(messageId: string, p: Extract<Part, { kind: "files" }>, i: number) {
  const headline = filesHeadline(p.log);
  const log = `<button type="button" class="tool-log" data-message="${esc(messageId)}" data-index="${i}" data-files="1" title="Show the files" aria-label="Show the files of: ${esc(headline)}">${icon("code")}</button>`;
  return `<div class="divider" title="${esc(new Date(p.log.at).toLocaleString())}">${icon(p.log.action === "pull" ? "cloud-download" : "cloud-upload")}<span>${esc(headline)}</span>${log}</div>`;
}

// The two explicit transfers, right-aligned just above the message box.
function transferButtons(s: SignedIn, ws: Workspace) {
  const where = esc(`${s.localFolder ?? "paodo/<agent>"}/`);
  const name = esc(ws.name);
  const spin = `<i class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></i>`;
  // Both are greyed out while a transfer runs; Push also while this agent replies, so its files never move under it.
  const working = s.runningWorkspaceIds.includes(ws.id);
  const busy = s.transfer ? "disabled" : "";
  const pushBusy = s.transfer || working ? "disabled" : "";
  const wait = working ? ` (available once ${name} has finished replying)` : "";
  return `
    <button id="pullBtn" class="ctx-btn" ${busy} title="Pull: replace ${where} with ${name}'s current files">
      ${s.transfer === "pull" ? spin : icon("cloud-download")}<span>Pull</span>
    </button>
    <button id="pushBtn" class="ctx-btn" ${pushBusy} title="Push: make ${name}'s files an exact copy of ${where}${wait}">
      ${s.transfer === "push" ? spin : icon("cloud-upload")}<span>Push</span>
    </button>`;
}

function submit() {
  if (!draft.trim() || (state?.conversationId && state.runningConversationIds.includes(state.conversationId))) return;
  send({ type: "send", text: draft });
  draft = "";
  save();
  const input = $<HTMLTextAreaElement>("#input");
  input.value = "";
  autosize(input);
}

// ------------------------------------------------------------------ menus

const TRIGGER = { historyMenu: "#historyBtn", workspaceMenu: "#wsBtn" } as const;

/** Opens a menu with focus on its current item (or its first), or closes it if it is open. */
function toggleMenu(id: keyof typeof TRIGGER) {
  const menu = $(`#${id}`);
  const opening = !!menu.hidden;
  closeMenus();
  menu.hidden = !opening;
  const trigger = $(TRIGGER[id]);
  trigger.classList.toggle("active", opening);
  trigger.setAttribute("aria-expanded", String(opening));
  if (opening) (menu.querySelector<HTMLElement>(".menu-item.current") ?? menuItems(menu)[0])?.focus();
}

/** Closes any open menu; `restoreFocus` puts focus back on the button that opened it. */
function closeMenus(restoreFocus = false) {
  for (const [id, sel] of Object.entries(TRIGGER)) {
    const menu = app.querySelector<HTMLElement>(`#${id}`);
    if (!menu || menu.hidden) continue;
    menu.hidden = true;
    const trigger = app.querySelector<HTMLElement>(sel);
    trigger?.classList.remove("active");
    trigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger?.focus();
  }
}

const menuItems = (menu: Element) => [...menu.querySelectorAll<HTMLElement>(".menu-item")];
const itemKey = (el: Element) => el.getAttribute("data-conversation") ?? el.getAttribute("data-workspace") ?? el.id;

type OpenMenu = { id: keyof typeof TRIGGER; focused: string | null; scroll: number };

/** The menu open right now, if any: a change made elsewhere re-renders the tab, and must not close it. */
function openMenu(): OpenMenu | null {
  for (const id of Object.keys(TRIGGER) as Array<keyof typeof TRIGGER>) {
    const menu = app.querySelector<HTMLElement>(`#${id}`);
    if (!menu || menu.hidden) continue;
    const item = (document.activeElement as HTMLElement | null)?.closest(".menu-item");
    const focused = item && menu.contains(item) ? itemKey(item) : null;
    return { id, focused, scroll: menu.querySelector(".menu-list")?.scrollTop ?? 0 };
  }
  return null;
}

// Focus goes back to the same item, or to the current one if that item is gone (a workspace deleted elsewhere).
function reopenMenu(open: OpenMenu) {
  const menu = $(`#${open.id}`);
  menu.hidden = false;
  const trigger = $(TRIGGER[open.id]);
  trigger.classList.add("active");
  trigger.setAttribute("aria-expanded", "true");
  const list = menu.querySelector(".menu-list");
  if (list) list.scrollTop = open.scroll;
  if (open.focused === null) return;
  const items = menuItems(menu);
  const target = items.find((el) => itemKey(el) === open.focused) ?? menu.querySelector<HTMLElement>(".menu-item.current") ?? items[0];
  target?.focus({ preventScroll: true });
}

document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest(".menu, #historyBtn, #wsBtn")) closeMenus();
});

// Menu keys as in VS Code's own menus: arrows and Home/End move, Escape and Tab close.
document.addEventListener("keydown", (e) => {
  const menu = (e.target as HTMLElement).closest?.(".menu");
  if (e.key === "Escape") return closeMenus(!!menu);
  if (!menu) return;
  if (e.key === "Tab") return closeMenus();
  const items = menuItems(menu);
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
  if (next === undefined || !items.length) return;
  e.preventDefault();
  items[(next + items.length) % items.length].focus();
});

// ------------------------------------------------------------------ announcements

// The page is redrawn on every update, so the live region sits outside #app and survives it.
const announcer = document.getElementById("announce");
let wasRunning: string | undefined; // the conversation that was replying at the last update, if shown

/** Tells screen readers when the shown conversation starts and stops replying, not every streamed word. */
function announce(s: ViewState) {
  const id = s.conversationId;
  const running = id && s.runningConversationIds.includes(id) ? id : undefined;
  const name = s.workspaces.find((w) => w.id === s.workspaceId)?.name ?? "The agent";
  if (announcer && running !== wasRunning) {
    if (running) announcer.textContent = `${name} is working…`;
    else if (wasRunning === id) announcer.textContent = `${name} has replied.`;
  }
  wasRunning = running;
}

// ------------------------------------------------------------------ messages

// The agent's work between two pieces of prose (reasoning and tool calls) is one `.steps` column, drawn as a
// timeline; prose, notices and the token line stay outside it. A Pull or Push is a divider of its own.
function stepsGrouped(m: Message): string {
  let html = "";
  let steps = "";
  m.parts.forEach((p, i) => {
    if (p.kind === "files") return;
    const part = partHtml(m.id, p, i);
    if (p.kind === "tool" || p.kind === "reasoning") return void (steps += part);
    if (steps) html += `<div class="steps">${steps}</div>`;
    steps = "";
    html += part;
  });
  return steps ? `${html}<div class="steps">${steps}</div>` : html;
}

// A Pull or Push is drawn as a divider; the other parts go in a `.msg` block, if there are any.
function messageEl(m: Message) {
  const el = document.createElement("div");
  el.dataset.id = m.id;
  const lines = m.parts.flatMap((p, i) => (p.kind === "files" ? [divider(m.id, p, i)] : []));
  const body = m.parts.some((p) => p.kind !== "files") ? `<div class="msg ${m.role}">${stepsGrouped(m)}</div>` : "";
  el.innerHTML = `${lines.join("")}${body}`;
  el.querySelectorAll("details").forEach((d) =>
    d.addEventListener("toggle", () => {
      const key = d.getAttribute("data-key") ?? "";
      if (d.open) openTools.add(key);
      else openTools.delete(key);
      save();
    }),
  );
  return el;
}

function partHtml(messageId: string, p: Exclude<Part, { kind: "files" }>, i: number) {
  switch (p.kind) {
    case "text":
      return `<div class="text">${md(p.text)}</div>`;
    case "reasoning": {
      // Collapsed by default, one click away; it stays open while it streams once expanded.
      if (!p.text.trim()) return "";
      const key = `${messageId}:${i}`;
      return `<details class="reasoning" data-key="${esc(key)}" ${openTools.has(key) ? "open" : ""}>
        <summary>${icon("chevron-right")}<span class="reasoning-label">Reasoning</span></summary>
        <div class="reasoning-body">${md(p.text)}</div>
      </details>`;
    }
    case "notice":
      return p.tone === "error"
        ? `<div class="notice error">✗ ${esc(p.text)}</div>`
        : `<div class="notice">⚠ ${esc(p.text)}</div>`;
    case "usage":
      return usageHtml(p);
    case "tool":
      return toolHtml(messageId, p, i);
  }
}

// As the app shows a tool call: its label and argument summary, and for a delegated task the link to the other
// agent's conversation. The code button opens the call's input and output in a tab of their own.
const TOOL_STATUS = { running: "Running", done: "Done", error: "Failed" } as const;

function toolHtml(messageId: string, p: Extract<Part, { kind: "tool" }>, i: number) {
  const head = `<span class="dot tool-dot ${p.status}" role="img" aria-label="${TOOL_STATUS[p.status]}"></span><strong>${esc(p.name)}</strong>${p.input ? ` <span class="tool-input ellipsis">${esc(p.input)}</span>` : ""}`;
  const callee = p.callee
    ? `<button type="button" class="text-btn callee" data-workspace="${esc(p.callee.workspaceId)}" data-conversation="${esc(p.callee.conversationId)}">↳ View conversation ${esc(shortId(p.callee.conversationId))}${p.callee.workspaceName ? ` with agent ${esc(p.callee.workspaceName)}` : ""}</button>`
    : "";
  const log = p.detail
    ? `<button type="button" class="tool-log" data-message="${esc(messageId)}" data-index="${i}" title="Show input and output" aria-label="Show ${esc(p.name)} input and output">${icon("code")}</button>`
    : "";
  return `<div class="tool"><div class="tool-line">${head}${log}</div>${callee}</div>`;
}

// The app's token line for one agent loop: ↑ uncached input, ↻ cached input, ↓ output.
function usageHtml(p: Extract<Part, { kind: "usage" }>) {
  const n = (value: number) => value.toLocaleString();
  const scope = "for this agent loop";
  return `<div class="usage">
    <span class="in" title="Uncached input tokens ${scope}">↑ ${n(Math.max(0, p.input - p.cacheRead))}</span>
    <span class="cached" title="Cached input tokens ${scope}">↻ ${n(p.cacheRead)}</span>
    <span class="out" title="Output tokens ${scope}">↓ ${n(p.output)}</span>
  </div>`;
}

function applyEvent(conversationId: string, ev: StreamEvent) {
  if (!state || conversationId !== state.conversationId) return;
  const msgs = app.querySelector("#msgs");
  if (!msgs) return;
  const stick = nearBottom();
  if (ev.type === "message" && !state.messages.length) msgs.innerHTML = "";
  applyStreamEvent(state.messages, ev);
  if (ev.type === "message") {
    msgs.appendChild(messageEl(ev.message));
  } else {
    const m = state.messages.find((x) => x.id === ev.messageId);
    if (m) msgs.querySelector(`[data-id="${CSS.escape(m.id)}"]`)?.replaceWith(messageEl(m));
  }
  if (stick) scrollToBottom();
}

function nearBottom() {
  const log = app.querySelector("#log");
  return !log || log.scrollTop + log.clientHeight >= log.scrollHeight - 40;
}

function scrollToBottom() {
  const log = app.querySelector("#log");
  if (log) log.scrollTop = log.scrollHeight;
}

// ------------------------------------------------------------------ helpers

function autosize(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
}

// The workspace button's dot blinks while any agent is working, not only the one shown: the menu says which.
function anyAgentDot(s: SignedIn) {
  return s.runningWorkspaceIds.length
    ? `<span class="dot live" role="img" aria-label="An agent is running" title="An agent is running"></span>`
    : `<span class="dot" aria-hidden="true" title="No agent running"></span>`;
}

// An agent's dot blinks green while one of its conversations runs here, and is grey otherwise.
function wsDot(s: SignedIn, w: Workspace) {
  return s.runningWorkspaceIds.includes(w.id)
    ? `<span class="dot live" role="img" aria-label="Running" title="A conversation is running"></span>`
    : `<span class="dot" aria-hidden="true" title="No conversation running"></span>`;
}
