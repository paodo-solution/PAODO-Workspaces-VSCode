// Turns the instance's JSON answers into the extension's types, refusing any shape it does not expect.
import type { Conversation, Message, Part, Workspace } from "../protocol";
import { toolLabel } from "./tools";

const UNEXPECTED_WORKSPACES = "The PAODO instance sent an unexpected workspace list.";
const UNEXPECTED_CONVERSATIONS = "The PAODO instance sent an unexpected conversation list.";
const UNEXPECTED_CONVERSATION = "The PAODO instance sent an unexpected new conversation.";
const UNEXPECTED_TRANSCRIPT = "The PAODO instance sent an unexpected conversation.";

/** The iteration-limit notice, worded as the app words it. */
export const LIMIT_NOTICE = "Iteration limit reached — response may be incomplete.";

/** A conversation as the extension shows it: its messages, whether a reply is in progress, and the files' snapshot. */
export type ConversationDetail = { messages: Message[]; running: boolean; snapshot?: string };

/** `GET /api/workspaces`, in the instance's order. */
export function workspacesFrom(body: unknown): Workspace[] {
  if (!Array.isArray(body)) throw new Error(UNEXPECTED_WORKSPACES);
  return body.map((item) => {
    const w = item as { id?: unknown; name?: unknown; description?: unknown } | null;
    if (!w || typeof w !== "object" || typeof w.id !== "string" || typeof w.name !== "string") {
      throw new Error(UNEXPECTED_WORKSPACES);
    }
    return { id: w.id, name: w.name, description: typeof w.description === "string" ? w.description : "" };
  });
}

/** One conversation as the instance sends it, or null if its shape is unexpected; `updatedAt` is ISO there. */
function conversationOf(item: unknown): Conversation | null {
  const c = item as { id?: unknown; title?: unknown; updatedAt?: unknown } | null;
  const updatedAt = typeof c?.updatedAt === "string" ? Date.parse(c.updatedAt) : NaN;
  if (!c || typeof c.id !== "string" || typeof c.title !== "string" || Number.isNaN(updatedAt)) return null;
  return { id: c.id, title: c.title, updatedAt };
}

/** `GET /api/workspaces/{id}/conversations`, newest first as the instance sends it. */
export function conversationsFrom(body: unknown): Conversation[] {
  const list = (body as { conversations?: unknown } | null)?.conversations;
  if (!Array.isArray(list)) throw new Error(UNEXPECTED_CONVERSATIONS);
  return list.map((item) => conversationOf(item) ?? fail(UNEXPECTED_CONVERSATIONS));
}

/** `POST /api/workspaces/{id}/conversations`: the conversation it created. */
export function createdConversationFrom(body: unknown): Conversation {
  return conversationOf((body as { conversation?: unknown } | null)?.conversation) ?? fail(UNEXPECTED_CONVERSATION);
}

type TranscriptItem = {
  role?: unknown;
  content?: unknown;
  toolName?: unknown;
  toolLabel?: unknown;
  toolSummary?: unknown;
  toolDone?: unknown;
  toolFailed?: unknown;
  thinking?: unknown;
  inputTokensTotal?: unknown;
  inputTokensCacheRead?: unknown;
  outputTokensTotal?: unknown;
  calleeWorkspaceId?: unknown;
  calleeWorkspaceName?: unknown;
  calleeConversationId?: unknown;
  toolInput?: unknown;
  toolOutput?: unknown;
};

const str = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** One transcript step as a part of the agent's reply; null for a kind this version does not show. */
function partOf(item: TranscriptItem): Part | null {
  switch (item.role) {
    case "assistant":
      return { kind: item.thinking === true ? "reasoning" : "text", text: str(item.content) };
    case "reasoning":
      return { kind: "reasoning", text: str(item.content) };
    case "tool_start": {
      const name = str(item.toolName);
      // An older instance sends no label, as in the live reply.
      const label = str(item.toolLabel) || toolLabel(name);
      const part: Part = { kind: "tool", name: label, input: str(item.toolSummary), status: item.toolFailed === true ? "error" : item.toolDone === false ? "running" : "done" };
      if (typeof item.calleeWorkspaceId === "string" && typeof item.calleeConversationId === "string") {
        part.callee = { workspaceId: item.calleeWorkspaceId, conversationId: item.calleeConversationId };
        if (typeof item.calleeWorkspaceName === "string") part.callee.workspaceName = item.calleeWorkspaceName;
      }
      if (item.toolInput && typeof item.toolInput === "object") {
        part.detail = { tool: name, input: item.toolInput as Record<string, unknown> };
        if (typeof item.toolOutput === "string") part.detail.output = item.toolOutput;
      }
      return part;
    }
    case "error":
      return { kind: "notice", tone: "error", text: str(item.content) };
    case "limit_notice":
      return { kind: "notice", tone: "limit", text: LIMIT_NOTICE };
    case "usage":
      return { kind: "usage", input: count(item.inputTokensTotal), cacheRead: count(item.inputTokensCacheRead), output: count(item.outputTokensTotal) };
    default:
      return null;
  }
}

// `GET /api/workspaces/{id}/conversations/{convId}`: a flat list of steps, where each user message starts a message
// and the steps after it make the reply. A run in progress is not in it yet, only its `userInput`, shown last.
export function conversationDetailFrom(body: unknown, conversationId: string): ConversationDetail {
  const b = body as { transcript?: unknown; running?: unknown; userInput?: unknown; snapshot?: unknown } | null;
  if (!b || !Array.isArray(b.transcript) || typeof b.running !== "boolean") throw new Error(UNEXPECTED_TRANSCRIPT);
  const messages: Message[] = [];
  const add = (role: Message["role"]) => {
    const message: Message = { id: `${conversationId}:${messages.length}`, role, parts: [] };
    messages.push(message);
    return message;
  };
  let reply: Message | undefined;
  for (const raw of b.transcript) {
    if (!raw || typeof raw !== "object") throw new Error(UNEXPECTED_TRANSCRIPT);
    const item = raw as TranscriptItem;
    if (item.role === "user") {
      add("user").parts.push({ kind: "text", text: str(item.content) });
      reply = undefined;
      continue;
    }
    const part = partOf(item);
    if (part) (reply ??= add("assistant")).parts.push(part);
  }
  if (b.running && typeof b.userInput === "string") add("user").parts.push({ kind: "text", text: b.userInput });
  return { messages, running: b.running, ...(typeof b.snapshot === "string" && b.snapshot ? { snapshot: b.snapshot } : {}) };
}

function fail(message: string): never {
  throw new Error(message);
}
