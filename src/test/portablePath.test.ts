// An agent's paths are Linux names: only those usable as is on every system are written into the local copy.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isLocalOnly, pathProblem, splitPortable } from "../portablePath";

test("paths that would leave the folder or break on Windows are refused", () => {
  for (const path of ["a\\..\\..\\x.bat", "a:b.md", "notes/why?.md", "nul.txt", "docs/CON", "x.", "dir /a.md", "../x", "/x", "a//b", "./a", "a\u0007b"]) {
    assert.notEqual(pathProblem(path), null, JSON.stringify(path));
  }
});

test("dotfiles, accents and nested folders are written as is", () => {
  for (const path of [".env", ".github/ci.yml", "Équipe/notes.md", "v1.2/release notes.md", "console.log"]) {
    assert.equal(pathProblem(path), null, path);
  }
});

test("local-only folders are recognised whatever their case", () => {
  for (const path of [".git/config", ".GIT/config", "sub/.Git/HEAD", ".Vscode/settings.json", "GIT~1/config", ".ds_store"]) {
    assert.ok(isLocalOnly(path), path);
  }
  assert.ok(!isLocalOnly(".github/ci.yml"));
});

test("names that differ only by case are all left on the agent, files and folders alike", () => {
  const files = ["README.md", "readme.md", "Docs/a.md", "docs/b.md", "src/x.ts", "a:b.md"].map((path) => ({ path }));
  const { kept, skipped } = splitPortable(files);
  assert.deepEqual(kept.map((f) => f.path), ["src/x.ts"]);
  assert.deepEqual(skipped, ["README.md", "readme.md", "Docs/a.md", "docs/b.md", "a:b.md"]);
});
