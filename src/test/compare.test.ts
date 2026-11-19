// The push comparison: what a push of the local copy would change on the agent's side.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { compare, deletionRoots, summarize } from "../compare";
import { pushBreakdown, pushHeadline } from "../format";

const file = (path: string, content: string | Uint8Array) => ({
  path,
  content: typeof content === "string" ? new TextEncoder().encode(content) : content,
});

test("identical files mean nothing to push", () => {
  assert.deepEqual(compare([file("a.md", "x\n")], [file("a.md", "x\n")]), []);
});

test("added, changed and deleted files, sorted by path, with line counts", () => {
  const changes = compare(
    [file("b.md", "one\ntwo\n"), file("gone.md", "bye\n")],
    [file("b.md", "one\nTWO\nthree\n"), file("a.md", "new\n")],
  );
  assert.deepEqual(
    changes.map(({ path, kind, added, removed }) => ({ path, kind, added, removed })),
    [
      { path: "a.md", kind: "added", added: 1, removed: 0 },
      { path: "b.md", kind: "changed", added: 2, removed: 1 },
      { path: "gone.md", kind: "deleted", added: 0, removed: 1 },
    ],
  );
  const summary = summarize(changes);
  assert.deepEqual(summary, { created: 1, overwritten: 1, deleted: 1, linesAdded: 3, linesRemoved: 2 });
  assert.equal(pushHeadline(summary), "3 files · +3 −2 lines");
  assert.equal(pushBreakdown(summary), "1 changed, 1 added, 1 deleted");
});

test("an empty remote file that gains content counts as changed, not added", () => {
  assert.equal(compare([file("e.md", "")], [file("e.md", "x\n")])[0]?.kind, "changed");
});

test("binary files are flagged and get no line counts", () => {
  const [c] = compare([file("img.png", new Uint8Array([1, 0, 2]))], [file("img.png", new Uint8Array([1, 0, 3]))]);
  assert.equal(c.binary, true);
  assert.equal(c.added + c.removed, 0);
});

test("deletes a folder whole once every one of its files on the agent's side is gone", () => {
  const remote = ["a.md", "notes/x.md", "notes/y.md", "skills/r/SKILL.md", "skills/keep.md"];
  assert.deepEqual(deletionRoots(remote, ["notes/x.md", "notes/y.md", "skills/r/SKILL.md"]), ["notes", "skills/r"]);
  assert.deepEqual(deletionRoots(remote, ["notes/x.md"]), ["notes/x.md"]);
  assert.deepEqual(deletionRoots(remote, ["a.md"]), ["a.md"]);
  assert.deepEqual(deletionRoots(remote, []), []);
});

test("never deletes a folder whole over a file the push does not delete, like an agent's .git", () => {
  const remote = ["repo/a.md", "repo/.git/HEAD"];
  assert.deepEqual(deletionRoots(remote, ["repo/a.md"]), ["repo/a.md"]);
});
