// The loopback listener: it takes exactly one redirect carrying our state, sends the browser home, and
// closes; anything else is refused without ending the sign-in.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { listenForCallback } from "../client/loopback";
import { SignInCancelled } from "../client/types";

const DONE = "https://paodo.example.com/";
const open = (timeoutMs = 5000) =>
  listenForCallback({ state: "s1", uiUrl: "https://paodo.example.com", doneUrl: DONE, timeoutMs });
const hit = (port: number, query: string, path = "/callback") =>
  fetch(`http://127.0.0.1:${port}${path}?${query}`, { redirect: "manual" });

test("listens on loopback only, and hands over the code once", async () => {
  const listener = await open();
  assert.ok(listener.port >= 1024);
  const res = await hit(listener.port, "code=abc&state=s1&api=https://api.example.com");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), DONE);
  assert.deepEqual(await listener.result, { code: "abc", apiUrl: "https://api.example.com" });
  await assert.rejects(hit(listener.port, "code=abc&state=s1&api=https://api.example.com"));
});

test("ignores a redirect with another state, and a wrong path, then still accepts ours", async () => {
  const listener = await open();
  assert.equal((await hit(listener.port, "code=x&state=other&api=https://api.example.com")).status, 400);
  assert.equal((await hit(listener.port, "code=x&state=s1", "/other")).status, 404);
  await hit(listener.port, "code=ok&state=s1&api=https://api.example.com");
  assert.deepEqual(await listener.result, { code: "ok", apiUrl: "https://api.example.com" });
});

test("Cancel in the browser and cancel() both end the sign-in as cancelled", async () => {
  const a = await open();
  assert.equal((await hit(a.port, "error=access_denied&state=s1")).status, 302);
  await assert.rejects(a.result, SignInCancelled);

  const b = await open();
  b.cancel();
  await assert.rejects(b.result, SignInCancelled);
});

test("refuses an API address outside the instance the user typed", async () => {
  const listener = await open();
  await hit(listener.port, "code=abc&state=s1&api=https://evil.com");
  await assert.rejects(listener.result, /not part of/);
});

test("refuses an API address that is not https or this machine", async () => {
  const listener = await open();
  await hit(listener.port, "code=abc&state=s1&api=http://evil.example.com");
  await assert.rejects(listener.result, /https/);
});

test("gives up after the timeout", async () => {
  const listener = await open(50);
  await assert.rejects(listener.result, /timed out/);
});
