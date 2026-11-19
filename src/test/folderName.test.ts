// A workspace's local folder is its name as is: the same rule PAODO Workspaces applies to new names.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { folderNameProblem } from "../folderName";

test("accents, spaces, dots and dashes are valid folder names everywhere", () => {
  for (const name of ["Équipe ventes", "Èquipe ventes", "café", "Caf_", "v1.2 release", "a_b-c", "console"]) {
    assert.equal(folderNameProblem(name), null, name);
  }
});

test("names that cannot be a folder on every system are refused, not renamed into a collision", () => {
  for (const name of ["a/b", "a\\\\b", "a:b", "why?", "a*", "a|b", '"x"', "<x>", ".hidden", "trailing.", "CON", "nul.txt", "com1", "", "  ", "a\nb"]) {
    assert.notEqual(folderNameProblem(name), null, JSON.stringify(name));
  }
});
