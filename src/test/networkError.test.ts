// A failed request: the full cause for the log, a plain sentence for the notification.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { errorDetail, errorMessage } from "../networkError";

const fetchFailed = (cause: object) => new TypeError("fetch failed", { cause });

test("an untrusted certificate is named without Node's advice to trust unknown CAs", () => {
  const err = fetchFailed({ message: "unable to verify the first certificate; try running Node.js with --use-system-ca", code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
  assert.match(errorMessage(err), /certificate is not trusted \(UNABLE_TO_VERIFY_LEAF_SIGNATURE\)/);
  assert.ok(!errorMessage(err).includes("--use-system-ca"));
  assert.ok(errorDetail(err).includes("--use-system-ca"));
});

test("an unreachable instance says so, even when the code sits in an aggregated cause", () => {
  const err = fetchFailed({ errors: [{ message: "connect ECONNREFUSED 10.0.0.1:443", code: "ECONNREFUSED" }] });
  assert.equal(errorMessage(err), "Could not reach the PAODO instance (ECONNREFUSED). Check the address and your connection.");
});

test("the instance's own messages, and unknown failures, stay readable", () => {
  assert.equal(errorMessage(new Error("This VS Code sign-in has expired.")), "This VS Code sign-in has expired.");
  assert.equal(errorMessage(fetchFailed({})), "Network error. Details in the PAODO output.");
  assert.equal(errorDetail(fetchFailed({ message: "connect ECONNREFUSED 10.0.0.1:443", code: "ECONNREFUSED" })), "fetch failed (connect ECONNREFUSED 10.0.0.1:443)");
});
