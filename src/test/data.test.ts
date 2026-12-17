// Reading the instance's answers: the workspace and conversation lists, a new conversation and a transcript.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { conversationDetailFrom, conversationsFrom, createdConversationFrom, workspacesFrom } from "../client/data";

test("reads the workspace list in the instance's order", () => {
  const body = [
    { id: "b", name: "writer", description: "Writes copy.", createdAt: 1 },
    { id: "a", name: "reviewer" },
  ];
  assert.deepEqual(workspacesFrom(body), [
    { id: "b", name: "writer", description: "Writes copy." },
    { id: "a", name: "reviewer", description: "" },
  ]);
  assert.deepEqual(workspacesFrom([]), []);
});

test("refuses a workspace list it does not expect", () => {
  const unexpected = /unexpected workspace list/;
  assert.throws(() => workspacesFrom({ workspaces: [] }), unexpected);
  assert.throws(() => workspacesFrom(null), unexpected);
  assert.throws(() => workspacesFrom([{ name: "reviewer" }]), unexpected);
  assert.throws(() => workspacesFrom([null]), unexpected);
});

test("reads the conversation list, newest first as sent, with ISO times as milliseconds", () => {
  const body = {
    conversations: [
      { id: "c2", title: "Fix the build", createdAt: "x", updatedAt: "2026-11-17T10:00:00.000Z", running: true },
      { id: "c1", title: "", updatedAt: "2026-11-16T09:30:00.000Z", running: false },
    ],
  };
  assert.deepEqual(conversationsFrom(body), [
    { id: "c2", title: "Fix the build", updatedAt: Date.UTC(2026, 10, 17, 10) },
    { id: "c1", title: "", updatedAt: Date.UTC(2026, 10, 16, 9, 30) },
  ]);
  assert.deepEqual(conversationsFrom({ conversations: [] }), []);
});

test("refuses a conversation list it does not expect", () => {
  const unexpected = /unexpected conversation list/;
  const ok = { id: "c1", title: "", updatedAt: "2026-11-16T09:30:00.000Z" };
  assert.throws(() => conversationsFrom([ok]), unexpected);
  assert.throws(() => conversationsFrom(null), unexpected);
  assert.throws(() => conversationsFrom({ conversations: [null] }), unexpected);
  assert.throws(() => conversationsFrom({ conversations: [{ ...ok, id: 1 }] }), unexpected);
  assert.throws(() => conversationsFrom({ conversations: [{ ...ok, title: undefined }] }), unexpected);
  assert.throws(() => conversationsFrom({ conversations: [{ ...ok, updatedAt: "yesterday" }] }), unexpected);
  assert.throws(() => conversationsFrom({ conversations: [{ ...ok, updatedAt: 1 }] }), unexpected);
});

test("reads the conversation New Chat created", () => {
  const body = { conversation: { id: "c3", title: "c3", createdAt: "x", updatedAt: "2026-11-17T10:00:00.000Z", running: false } };
  assert.deepEqual(createdConversationFrom(body), { id: "c3", title: "c3", updatedAt: Date.UTC(2026, 10, 17, 10) });
});

test("refuses a new conversation it does not expect", () => {
  const unexpected = /unexpected new conversation/;
  const ok = { id: "c3", title: "c3", updatedAt: "2026-11-17T10:00:00.000Z" };
  assert.throws(() => createdConversationFrom(ok), unexpected);
  assert.throws(() => createdConversationFrom(null), unexpected);
  assert.throws(() => createdConversationFrom({ conversation: null }), unexpected);
  assert.throws(() => createdConversationFrom({ conversation: { ...ok, id: 1 } }), unexpected);
  assert.throws(() => createdConversationFrom({ conversation: { ...ok, updatedAt: "now" } }), unexpected);
});

test("reads a transcript as messages: each user message starts one, the steps after it make the reply", () => {
  const body = {
    meta: { id: "c1" },
    running: false,
    userInput: null,
    transcript: [
      { role: "user", content: "Fix the build" },
      { role: "reasoning", content: "Looking at the log." },
      { role: "assistant", content: "Let me read it.", thinking: true },
      {
        role: "tool_start",
        toolName: "execute_command",
        toolLabel: "Running command",
        toolSummary: "cat build.log",
        toolDone: true,
        toolInput: { command: "cat build.log" },
        toolOutput: "ok",
      },
      {
        role: "tool_start",
        toolName: "external_agent",
        toolLabel: "Calling agent",
        toolSummary: "→ tester · review",
        toolDone: true,
        calleeWorkspaceId: "w2",
        calleeWorkspaceName: "tester",
        calleeConversationId: "c9",
      },
      { role: "usage", inputTokensTotal: 1200, inputTokensCacheRead: 1000, outputTokensTotal: 40 },
      { role: "assistant", content: "Fixed." },
      { role: "error", content: "Stopped." },
      { role: "user", content: "Thanks" },
      { role: "something_new" },
    ],
  };
  assert.deepEqual(conversationDetailFrom(body, "c1"), {
    running: false,
    messages: [
      { id: "c1:0", role: "user", parts: [{ kind: "text", text: "Fix the build" }] },
      {
        id: "c1:1",
        role: "assistant",
        parts: [
          { kind: "reasoning", text: "Looking at the log." },
          { kind: "reasoning", text: "Let me read it." },
          {
            kind: "tool",
            name: "Running command",
            input: "cat build.log",
            status: "done",
            detail: { tool: "execute_command", input: { command: "cat build.log" }, output: "ok" },
          },
          {
            kind: "tool",
            name: "Calling agent",
            input: "→ tester · review",
            status: "done",
            callee: { workspaceId: "w2", conversationId: "c9", workspaceName: "tester" },
          },
          { kind: "usage", input: 1200, cacheRead: 1000, output: 40 },
          { kind: "text", text: "Fixed." },
          { kind: "notice", tone: "error", text: "Stopped." },
        ],
      },
      { id: "c1:2", role: "user", parts: [{ kind: "text", text: "Thanks" }] },
    ],
  });
});

test("labels a saved tool call as the instance did, or as before when an older instance sends no label", () => {
  const body = {
    running: false,
    transcript: [
      { role: "user", content: "Get the report" },
      { role: "tool_start", toolName: "drive_terminal", toolLabel: "Pull from drive", toolSummary: "Docs · cp r.pdf /workspace" },
      { role: "tool_start", toolName: "drive_terminal", toolSummary: "d1 · ls" },
      // An older conversation's delegated task keeps its link to the other agent.
      { role: "tool_start", toolName: "call_agent", toolSummary: "→ tester", calleeWorkspaceId: "w2", calleeConversationId: "c9" },
    ],
  };
  assert.deepEqual(conversationDetailFrom(body, "c1").messages[1].parts, [
    { kind: "tool", name: "Pull from drive", input: "Docs · cp r.pdf /workspace", status: "done" },
    { kind: "tool", name: "drive terminal", input: "d1 · ls", status: "done" },
    { kind: "tool", name: "call agent", input: "→ tester", status: "done", callee: { workspaceId: "w2", conversationId: "c9" } },
  ]);
});

test("shows a saved call as failed when the instance flagged it, and as before when it did not", () => {
  const body = {
    running: false,
    transcript: [
      { role: "user", content: "Read it" },
      { role: "tool_start", toolName: "execute_command", toolLabel: "Running command", toolSummary: "cat missing", toolDone: true, toolFailed: true },
      { role: "tool_start", toolName: "execute_command", toolLabel: "Running command", toolSummary: "ls", toolDone: true },
    ],
  };
  assert.deepEqual(
    conversationDetailFrom(body, "c1").messages[1].parts.map((p) => (p.kind === "tool" ? p.status : p.kind)),
    ["error", "done"],
  );
});

test("shows the message that started a run in progress, after the saved transcript", () => {
  const body = { running: true, userInput: "Go on", transcript: [] };
  assert.deepEqual(conversationDetailFrom(body, "c1"), {
    running: true,
    messages: [{ id: "c1:0", role: "user", parts: [{ kind: "text", text: "Go on" }] }],
  });
});

test("refuses a conversation it does not expect", () => {
  const unexpected = /unexpected conversation/;
  assert.throws(() => conversationDetailFrom(null, "c1"), unexpected);
  assert.throws(() => conversationDetailFrom({ transcript: [] }, "c1"), unexpected);
  assert.throws(() => conversationDetailFrom({ running: false, transcript: [null] }, "c1"), unexpected);
});

test("reads the snapshot the workspace files are at, when the instance sends it", () => {
  assert.equal(conversationDetailFrom({ running: false, snapshot: "f00dbabe", transcript: [] }, "c1").snapshot, "f00dbabe");
  assert.equal(conversationDetailFrom({ running: false, transcript: [] }, "c2").snapshot, undefined);
});
