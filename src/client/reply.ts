// Turns the app's run events (the `data:` frames of `POST /api/workspaces/{id}/chat`) into the agent's reply as
// stream events, the way the app's chat folds them: prose, reasoning, tool calls and notices, in order.
import type { Callee, Message, Part, StreamEvent } from "../protocol";
import { LIMIT_NOTICE } from "./data";
import { toolLabel, toolSummary } from "./tools";

type Tool = Extract<Part, { kind: "tool" }>;
/** An open tool call, as the app pairs its result: by the provider's call id, else by tool name. */
type OpenCall = { index: number; name: string; id?: string };

const calleeOf = (meta: unknown): Callee | undefined => {
  const m = meta as { workspaceId?: unknown; workspaceName?: unknown; conversationId?: unknown } | null;
  if (!m || typeof m.workspaceId !== "string" || typeof m.conversationId !== "string") return undefined;
  return { workspaceId: m.workspaceId, conversationId: m.conversationId, ...(typeof m.workspaceName === "string" ? { workspaceName: m.workspaceName } : {}) };
};

export class ReplyBuilder {
  private reply: Message;
  private open: OpenCall[] = [];
  /** The run's token totals so far, and where its current model turn started in the reply. */
  private usage = { input: 0, cacheRead: 0, output: 0 };
  private turnStart = 0;
  /** The current model turn's prose, held back until the turn shows what it is: thinking aloud, or the answer. */
  private prose = "";
  /** Whether the run's `done` arrived: the reply is complete. */
  ended = false;

  constructor(
    id: string,
    private emit: (event: StreamEvent) => void,
  ) {
    this.reply = { id, role: "assistant", parts: [] };
    emit({ type: "message", message: structuredClone(this.reply) });
  }

  /** One frame's payload; a malformed frame or an event this version does not show is skipped. */
  feed(data: string): void {
    let e: {
      type?: unknown;
      content?: unknown;
      name?: unknown;
      id?: unknown;
      args?: unknown;
      label?: unknown;
      summary?: unknown;
      meta?: unknown;
      message?: unknown;
      result?: unknown;
      failed?: unknown;
      inputTokensTotal?: unknown;
      inputTokensCacheRead?: unknown;
      outputTokensTotal?: unknown;
      outputText?: unknown;
      toolCalls?: unknown;
    };
    try {
      e = JSON.parse(data);
    } catch {
      return;
    }
    if (!e || typeof e !== "object") return;
    const name = typeof e.name === "string" ? e.name : "";
    const id = typeof e.id === "string" && e.id ? e.id : undefined;
    switch (e.type) {
      case "token":
        // Never drawn as it streams: a tool call after it would turn it into reasoning, and it would change style.
        if (typeof e.content === "string") this.prose += e.content;
        return;
      case "reasoning":
        return this.appendReasoning(e.content);
      case "tool_start": {
        // Prose written before a tool call is the agent thinking aloud: the app shows it like reasoning.
        this.flush("reasoning");
        const args = e.args && typeof e.args === "object" ? (e.args as Record<string, unknown>) : {};
        const index = this.reply.parts.length;
        this.open.push({ index, name, id });
        const detail = { tool: name, input: args };
        // The instance describes the call (only it can name a drive); an older one sends nothing, so it is described here.
        const label = typeof e.label === "string" && e.label ? e.label : toolLabel(name);
        const input = typeof e.summary === "string" ? e.summary : toolSummary(name, args);
        return this.set(index, { kind: "tool", name: label, input, status: "running", detail });
      }
      case "tool_link":
        return this.update(name, id, { callee: calleeOf(e.meta) }, false);
      case "tool_result": {
        const output = typeof e.result === "string" ? e.result : undefined;
        // The instance flags a failed result; an older one never does, so its calls stay done.
        const status = e.failed === true ? "error" : "done";
        return this.update(name, id, { status, ...(name === "call_agent" ? { callee: calleeOf(e.meta) } : {}) }, true, output);
      }
      case "error":
        this.flush("text");
        return this.set(this.reply.parts.length, { kind: "notice", tone: "error", text: typeof e.message === "string" ? e.message : "" });
      case "limit_reached":
        this.flush("text");
        return this.set(this.reply.parts.length, { kind: "notice", tone: "limit", text: LIMIT_NOTICE });
      case "turn_usage": {
        // As in the app: totals add up over the whole loop and are shown once, before the final answer, which
        // is the turn with prose and no tool call.
        const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        this.usage.input += count(e.inputTokensTotal);
        this.usage.cacheRead += count(e.inputTokensCacheRead);
        this.usage.output += count(e.outputTokensTotal);
        const calls = Array.isArray(e.toolCalls) ? e.toolCalls.length : 0;
        const final = calls === 0 && typeof e.outputText === "string" && e.outputText.trim() !== "";
        if (final && (this.usage.input || this.usage.output)) this.insert(this.turnStart, { kind: "usage", ...this.usage });
        this.flush(calls ? "reasoning" : "text");
        this.turnStart = this.reply.parts.length;
        return;
      }
      case "done":
        this.flush("text");
        // A turn that ends without its tool results (a stop) leaves no spinner running, as in the app.
        for (const call of this.open) this.patch(call.index, { status: "done" });
        this.open = [];
        this.ended = true;
        return;
    }
  }

  private last(): Part | undefined {
    return this.reply.parts[this.reply.parts.length - 1];
  }

  /** Shows the held prose as a part of its own, as a reloaded transcript has it, once the turn has said what it is. */
  private flush(kind: "text" | "reasoning") {
    const text = this.prose;
    this.prose = "";
    if (text.trim()) this.set(this.reply.parts.length, { kind, text });
  }

  private appendReasoning(content: unknown) {
    if (typeof content !== "string" || !content) return;
    const last = this.last();
    if (last?.kind === "reasoning") this.set(this.reply.parts.length - 1, { kind: "reasoning", text: last.text + content });
    else this.set(this.reply.parts.length, { kind: "reasoning", text: content });
  }

  private update(name: string, id: string | undefined, changes: Partial<Tool>, close: boolean, output?: string) {
    const at = this.open.findIndex((call) => (id && call.id ? call.id === id : call.name === name));
    if (at === -1) return;
    const call = this.open[at];
    if (close) this.open.splice(at, 1);
    const defined = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) as Partial<Tool>;
    const part = this.reply.parts[call.index];
    if (output !== undefined && part?.kind === "tool" && part.detail) defined.detail = { ...part.detail, output };
    this.patch(call.index, defined);
  }

  private patch(index: number, changes: Partial<Tool>) {
    const part = this.reply.parts[index];
    if (part?.kind === "tool") this.set(index, { ...part, ...changes });
  }

  /** Inserts `part` at `index`, sending every part it moves down again. */
  private insert(index: number, part: Part) {
    const at = Math.max(0, Math.min(index, this.reply.parts.length));
    this.reply.parts.splice(at, 0, part);
    for (const call of this.open) if (call.index >= at) call.index++;
    for (let i = at; i < this.reply.parts.length; i++) this.set(i, this.reply.parts[i]);
  }

  private set(index: number, part: Part) {
    this.reply.parts[index] = part;
    this.emit({ type: "part", messageId: this.reply.id, index, part: structuredClone(part) });
  }
}
