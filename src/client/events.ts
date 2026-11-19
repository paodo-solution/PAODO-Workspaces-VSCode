// The instance's live change signals (`GET /api/connect/events`): reading its SSE frames and checking each event.
// Events carry ids only; the extension refetches what changed.

export type RunningConversation = { workspaceId: string; conversationId: string };

export type InstanceEvent =
  | { type: "ready"; running: RunningConversation[] }
  | { type: "workspaces_changed" }
  | { type: "conversations_changed"; workspaceId: string }
  | ({ type: "run_started" | "run_ended" } & RunningConversation);

/** Cuts a text stream into the `data:` payloads of its SSE frames; `: ping` comments are dropped. */
export class SseParser {
  private buffer = "";

  feed(text: string): string[] {
    this.buffer += text.replace(/\r\n?/g, "\n");
    const frames = this.buffer.split("\n\n");
    this.buffer = frames.pop() ?? "";
    const payloads: string[] = [];
    for (const frame of frames) {
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(line.startsWith("data: ") ? 6 : 5));
      if (data.length) payloads.push(data.join("\n"));
    }
    return payloads;
  }
}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function runningOf(value: unknown): RunningConversation | null {
  const r = value as Partial<RunningConversation> | null;
  return r && isId(r.workspaceId) && isId(r.conversationId) ? { workspaceId: r.workspaceId, conversationId: r.conversationId } : null;
}

/** One event, or null for one this version does not know or a malformed one: the stream carries on either way. */
export function instanceEventFrom(data: string): InstanceEvent | null {
  let e: { type?: unknown; workspaceId?: unknown; running?: unknown };
  try {
    e = JSON.parse(data);
  } catch {
    return null;
  }
  if (!e || typeof e !== "object") return null;
  switch (e.type) {
    case "ready": {
      if (!Array.isArray(e.running)) return null;
      const running = e.running.map(runningOf);
      return running.every((r) => r) ? { type: "ready", running: running as RunningConversation[] } : null;
    }
    case "workspaces_changed":
      return { type: "workspaces_changed" };
    case "conversations_changed":
      return isId(e.workspaceId) ? { type: "conversations_changed", workspaceId: e.workspaceId } : null;
    case "run_started":
    case "run_ended": {
      const run = runningOf(e);
      return run && { type: e.type, ...run };
    }
    default:
      return null;
  }
}
