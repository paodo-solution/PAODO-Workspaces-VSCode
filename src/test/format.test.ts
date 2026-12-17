// A tool call's log tab: the call, then its input and output under their own rules.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { argsText, filesHeadline, filesLogText, toolLogText } from "../format";
import type { FilesLog } from "../format";

test("prints a finished call with its input and output", () => {
  const text = toolLogText({
    kind: "tool",
    name: "Running command",
    input: "cat a.ts",
    status: "done",
    detail: { tool: "execute_command", input: { command: "cat a.ts" }, output: "line 1" },
  });
  assert.match(text, /^\$ execute_command\n\n── input/);
  assert.match(text, /── input ─+\n\ncommand: cat a\.ts\n\n── output ─+\n\nline 1\n$/);
});

test("prints arguments as written, a multi-line one indented under its name", () => {
  assert.equal(argsText({ command: 'cmp -s "$d/a" "$d/b"' }), 'command: cmp -s "$d/a" "$d/b"');
  assert.equal(argsText({ file_path: "a.txt", content: "one\ntwo" }), "file_path: a.txt\ncontent:\n  one\n  two");
  assert.equal(argsText({ limit: 5, empty: "", flags: ["-r"] }), 'limit: 5\nempty: ""\nflags:\n  [\n    "-r"\n  ]');
  assert.equal(argsText({}), "(none)");
});

test("says when a call is still running, or gave nothing back", () => {
  const running = toolLogText({ kind: "tool", name: "Running command", input: "", status: "running", detail: { tool: "execute_command", input: {} } });
  assert.match(running, /\(still running\)/);
  const empty = toolLogText({ kind: "tool", name: "Running command", input: "", status: "done", detail: { tool: "execute_command", input: {}, output: "" } });
  assert.match(empty, /\(empty\)/);
});

const log = (over: Partial<FilesLog> = {}): FilesLog => ({
  action: "push",
  at: "",
  files: [
    { path: "a.md", change: "created", added: 9 },
    { path: "b.md", change: "changed", added: 3, removed: 1 },
    { path: "old", change: "deleted" },
  ],
  ignored: [],
  ...over,
});

test("names a Pull or Push by what it moved", () => {
  assert.equal(filesHeadline(log()), "Files pushed · 1 created, 1 changed, 1 deleted");
  assert.equal(filesHeadline(log({ action: "pull", files: [{ path: "a", change: "pulled" }] })), "Files pulled · 1 file");
});

test("lists a push's files with their line counts and snapshot, then what the instance skipped", () => {
  const text = filesLogText(log({ sha: "a1b2c3d4e5", ignored: ["node_modules"] }), "reviewer");
  assert.match(text, /^\$ push\n\nFiles pushed from VS Code to reviewer\n1 created, 1 changed, 1 deleted · \+12 -1 lines\nSnapshot a1b2c3d\n/);
  assert.ok(text.includes("+ a.md  (+9)\n~ b.md  (+3 -1)\n- old\n"));
  assert.ok(text.includes("skipped by the instance"));
  assert.ok(text.endsWith("node_modules\n"));
  assert.ok(filesLogText(log(), "reviewer").includes("\nSnapshot unknown\n"));
});

test("lists what a pull left on the agent, quoted so an odd name shows as it is", () => {
  const text = filesLogText(log({ action: "pull", files: [{ path: "a", change: "pulled" }], skipped: ["a:b.md"] }), "reviewer");
  assert.ok(text.includes("left on the agent"));
  assert.ok(text.endsWith('"a:b.md"\n'));
});
