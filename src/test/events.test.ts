// Reading the instance's live change signals: SSE frames split anywhere, and each event checked.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { SseParser, instanceEventFrom } from "../client/events";

test("cuts frames however the bytes arrive, and drops keepalive comments", () => {
  const parser = new SseParser();
  assert.deepEqual(parser.feed('data: {"type":"rea'), []);
  assert.deepEqual(parser.feed('dy"}\n\n: ping\n\ndata: {"type":"workspaces_changed"}\n'), ['{"type":"ready"}']);
  assert.deepEqual(parser.feed("\ndata:a\r\ndata: b\r\n\r\n"), ['{"type":"workspaces_changed"}', "a\nb"]);
});

test("reads each event the instance sends", () => {
  const run = { workspaceId: "w1", conversationId: "c1" };
  assert.deepEqual(instanceEventFrom(JSON.stringify({ type: "ready", running: [run] })), { type: "ready", running: [run] });
  assert.deepEqual(instanceEventFrom('{"type":"workspaces_changed"}'), { type: "workspaces_changed" });
  assert.deepEqual(instanceEventFrom('{"type":"conversations_changed","workspaceId":"w1"}'), {
    type: "conversations_changed",
    workspaceId: "w1",
  });
  assert.deepEqual(instanceEventFrom(JSON.stringify({ type: "run_started", ...run, extra: 1 })), { type: "run_started", ...run });
  assert.deepEqual(instanceEventFrom(JSON.stringify({ type: "run_ended", ...run })), { type: "run_ended", ...run });
});

test("skips an event it does not know or that is malformed", () => {
  assert.equal(instanceEventFrom("not json"), null);
  assert.equal(instanceEventFrom("null"), null);
  assert.equal(instanceEventFrom('{"type":"files_changed"}'), null);
  assert.equal(instanceEventFrom('{"type":"ready"}'), null);
  assert.equal(instanceEventFrom('{"type":"ready","running":[{"workspaceId":"w1"}]}'), null);
  assert.equal(instanceEventFrom('{"type":"conversations_changed"}'), null);
  assert.equal(instanceEventFrom('{"type":"run_started","workspaceId":"w1","conversationId":""}'), null);
});
