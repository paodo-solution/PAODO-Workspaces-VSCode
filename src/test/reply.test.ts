// Folding the app's run events into the agent's reply, as the app's chat does, then into a message list.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Message, StreamEvent } from "../protocol";
import { ReplyBuilder } from "../client/reply";
import { applyStreamEvent } from "../transcript";

function run(events: object[]): { messages: Message[]; ended: boolean } {
  const messages: Message[] = [];
  const builder = new ReplyBuilder("r1", (e: StreamEvent) => applyStreamEvent(messages, e));
  for (const e of events) builder.feed(JSON.stringify(e));
  return { messages, ended: builder.ended };
}

test("holds prose back until its turn ends: reasoning before a tool call, else the answer; results paired by call id", () => {
  const { messages, ended } = run([
    { type: "reasoning", content: "Hmm" },
    { type: "reasoning", content: "." },
    { type: "token", content: "Let me " },
    { type: "token", content: "look." },
    { type: "tool_start", name: "file_read", id: "a", args: { file_path: "a.ts" } },
    { type: "tool_start", name: "file_read", id: "b", args: { file_path: "b.ts" } },
    { type: "tool_result", name: "file_read", id: "b", result: "…" },
    { type: "paced", provider: "x", model: "y", waitMs: 10, queueDepth: 0 },
    { type: "token", content: "Done." },
  ]);
  assert.equal(ended, false);
  const read = (file: string, output?: string) => ({
    kind: "tool",
    name: "Reading file",
    input: file,
    status: output === undefined ? "running" : "done",
    detail: { tool: "file_read", input: { file_path: file }, ...(output === undefined ? {} : { output }) },
  });
  // "Done." has no turn end yet: it is not shown.
  assert.deepEqual(messages, [
    {
      id: "r1",
      role: "assistant",
      parts: [{ kind: "reasoning", text: "Hmm." }, { kind: "reasoning", text: "Let me look." }, read("a.ts"), read("b.ts", "…")],
    },
  ]);
});

test("never shows prose as text before it turns into reasoning, and shows the answer once its turn ends", () => {
  const shown: StreamEvent[] = [];
  const builder = new ReplyBuilder("r1", (e) => shown.push(e));
  const feed = (e: object) => builder.feed(JSON.stringify(e));
  feed({ type: "token", content: "Let me check." });
  assert.equal(shown.length, 1, "nothing but the empty reply while the turn is open");
  feed({ type: "tool_start", name: "glob", id: "a", args: { pattern: "*" } });
  feed({ type: "tool_result", name: "glob", id: "a", result: "" });
  feed({ type: "token", content: "All " });
  feed({ type: "token", content: "good." });
  feed({ type: "done" });
  const parts = shown.flatMap((e) => (e.type === "part" ? [e.part] : []));
  assert.ok(!parts.some((p) => p.kind === "text" && p.text.includes("check")), "the thinking aloud was never shown as text");
  assert.deepEqual(parts.at(-1), { kind: "text", text: "All good." });
});

test("links a delegated task's conversation, and closes open calls when the run ends", () => {
  const meta = { workspaceId: "w2", workspaceName: "tester", conversationId: "c9" };
  const { messages, ended } = run([
    { type: "tool_start", name: "call_agent", args: { workspace: "tester" } },
    { type: "tool_link", name: "call_agent", meta },
    { type: "tool_start", name: "execute_command", args: { command: "npm test" } },
    { type: "error", code: "CANCELLED", message: "Stopped by the user." },
    { type: "limit_reached" },
    { type: "done" },
  ]);
  assert.equal(ended, true);
  assert.deepEqual(messages[0].parts, [
    {
      kind: "tool",
      name: "call agent",
      input: "→ tester",
      status: "done",
      detail: { tool: "call_agent", input: { workspace: "tester" } },
      callee: meta,
    },
    { kind: "tool", name: "Running command", input: "npm test", status: "done", detail: { tool: "execute_command", input: { command: "npm test" } } },
    { kind: "notice", tone: "error", text: "Stopped by the user." },
    { kind: "notice", tone: "limit", text: "Iteration limit reached — response may be incomplete." },
  ]);
});

test("shows the loop's token totals once, just before the final answer", () => {
  const usage = (input: number, cached: number, output: number, extra: object) => ({
    type: "turn_usage",
    turnId: "t",
    inputTokensTotal: input,
    inputTokensCacheRead: cached,
    outputTokensTotal: output,
    outputTokensReasoning: 0,
    inputTokensCacheWrite: 0,
    ...extra,
  });
  const { messages } = run([
    { type: "tool_start", name: "glob", id: "a", args: { pattern: "*.ts" } },
    { type: "tool_result", name: "glob", id: "a", result: "" },
    usage(1000, 0, 20, { toolCalls: [{ name: "glob", args: {}, output: "", status: "success" }] }),
    { type: "token", content: "All good." },
    usage(1500, 900, 30, { toolCalls: [], outputText: "All good." }),
    { type: "done" },
  ]);
  assert.deepEqual(messages[0].parts, [
    { kind: "tool", name: "Searching files", input: "*.ts", status: "done", detail: { tool: "glob", input: { pattern: "*.ts" }, output: "" } },
    { kind: "usage", input: 2500, cacheRead: 900, output: 50 },
    { kind: "text", text: "All good." },
  ]);
});

test("describes a call as the instance does, even with an empty summary, and as before when it sends nothing", () => {
  const pull = { drive_name: "d1", mode: "pull", command: "cp r.pdf /workspace" };
  const { messages } = run([
    { type: "tool_start", name: "drive_terminal", id: "a", args: pull, label: "Copying from drive", summary: "Docs · cp r.pdf /workspace" },
    { type: "tool_start", name: "glob", id: "b", args: { pattern: "*.ts" }, label: "Searching files", summary: "" },
    { type: "tool_start", name: "file_read", id: "c", args: { file_path: "a.ts" } },
  ]);
  assert.deepEqual(
    messages[0].parts.map((p) => (p.kind === "tool" ? [p.name, p.input] : p.kind)),
    [
      ["Copying from drive", "Docs · cp r.pdf /workspace"],
      ["Searching files", ""],
      ["Reading file", "a.ts"],
    ],
  );
});

test("skips a malformed frame or an event this version does not know", () => {
  const messages: Message[] = [];
  const builder = new ReplyBuilder("r1", (e) => applyStreamEvent(messages, e));
  builder.feed("not json");
  builder.feed(JSON.stringify({ type: "something_new" }));
  builder.feed(JSON.stringify({ type: "tool_result", name: "glob", result: "" }));
  assert.deepEqual(messages, [{ id: "r1", role: "assistant", parts: [] }]);
});

test("shows a call as failed when the instance flags its result, and as done otherwise", () => {
  const { messages } = run([
    { type: "tool_start", name: "execute_command", id: "a", args: { command: "cat missing" }, label: "Running command", summary: "cat missing" },
    { type: "tool_start", name: "execute_command", id: "b", args: { command: "ls" }, label: "Running command", summary: "ls" },
    { type: "tool_result", name: "execute_command", id: "a", result: "Error: command exited with code 1", failed: true },
    { type: "tool_result", name: "execute_command", id: "b", result: "a.ts" },
  ]);
  assert.deepEqual(
    messages[0].parts.map((p) => (p.kind === "tool" ? p.status : p.kind)),
    ["error", "done"],
  );
});
