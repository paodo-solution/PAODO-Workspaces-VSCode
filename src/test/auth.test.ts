// Signing in: PKCE, which addresses a token may be sent to, the callback check, and when to refresh.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  REFRESH_MARGIN_MS,
  challengeOf,
  connectUrl,
  createState,
  createVerifier,
  daysLeftToWarn,
  instanceOrigin,
  needsRefresh,
  parseCallback,
  parseSession,
  probeVerdict,
  sameSite,
  sessionFrom,
  type Session,
} from "../client/auth";

const NOW = Date.parse("2026-11-16T10:00:00Z");
const DAY = 86_400_000;

test("PKCE matches the RFC 7636 test vector", () => {
  assert.equal(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("verifiers and states are random and URL-safe", () => {
  const verifier = createVerifier();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(verifier, createVerifier());
  assert.match(createState(), /^[A-Za-z0-9_-]{32}$/);
});

test("a bare address gets https, or http when it is this machine", () => {
  assert.equal(instanceOrigin("paodo-example.com"), "https://paodo-example.com");
  assert.equal(instanceOrigin("paodo.example.com/some/path"), "https://paodo.example.com");
  assert.equal(instanceOrigin("paodo.example.com:8443"), "https://paodo.example.com:8443");
  assert.equal(instanceOrigin("localhost:3000"), "http://localhost:3000");
  assert.equal(instanceOrigin("127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.equal(instanceOrigin("[::1]:3000"), "http://[::1]:3000");
  assert.throws(() => instanceOrigin(""));
  assert.throws(() => instanceOrigin("a b"));
});

test("instance addresses must be https, or http to this machine", () => {
  assert.equal(instanceOrigin(" https://paodo.example.com/some/path?x=1 "), "https://paodo.example.com");
  assert.equal(instanceOrigin("http://localhost:3000/"), "http://localhost:3000");
  assert.equal(instanceOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  for (const bad of ["http://paodo.example.com", "ftp://x", "not a url", "https://user:pass@paodo.example.com"]) {
    assert.throws(() => instanceOrigin(bad));
  }
});

test("the connect URL carries the challenge, never the verifier", () => {
  const verifier = createVerifier();
  const url = new URL(connectUrl("https://ui.example.com", { challenge: challengeOf(verifier), state: "s", port: 54321 }));
  assert.equal(url.origin + url.pathname, "https://ui.example.com/connect/vscode");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), challengeOf(verifier));
  assert.equal(url.searchParams.get("port"), "54321");
  assert.ok(!url.toString().includes(verifier));
});

const UI = "https://paodo.example.com";

test("a callback is accepted only for the state this window started, and only with a safe API address", () => {
  const ok = parseCallback("code=abc&state=s1&api=https://api.example.com", "s1", UI);
  assert.deepEqual(ok, { code: "abc", apiUrl: "https://api.example.com" });
  assert.throws(() => parseCallback("code=abc&state=other&api=https://api.example.com", "s1", UI), /does not match/);
  assert.throws(() => parseCallback("state=s1&api=https://api.example.com", "s1", UI), /incomplete/);
  assert.throws(() => parseCallback("code=abc&state=s1&api=http://evil.example.com", "s1", UI), /https/);
  assert.throws(() => parseCallback("code=abc&state=s1&api=https://evil.com", "s1", UI), /not part of/);
});

test("the API address must belong to the instance the user typed", () => {
  // The real layouts: a box with its separate API host, a company domain, and local development.
  assert.ok(sameSite("https://box-1.paodo.example.com", "https://box-1.api.paodo.example.com"));
  assert.ok(sameSite("https://paodo.company.com", "https://api.company.com"));
  assert.ok(sameSite("http://localhost:3000", "http://localhost:3000"));
  assert.ok(sameSite("https://paodo.example.com", "https://paodo.example.com:8443"));
  // Another site, a look-alike suffix, or a short host whose parent is a whole TLD.
  assert.ok(!sameSite("https://paodo.company.com", "https://company.com.evil.io"));
  assert.ok(!sameSite("https://paodo.company.com", "https://evilcompany.com"));
  assert.ok(!sameSite("https://company.com", "https://api.evil.com"));
  assert.ok(!sameSite("https://company.com", "https://evil.com"));
  assert.ok(!sameSite("http://localhost:3000", "http://127.0.0.1:3000"));
  assert.ok(!sameSite("http://127.0.0.1:3000", "http://127.0.0.2:3000"));
});

const tokens = {
  access_token: "dat_x",
  expires_in: 8 * 3600,
  refresh_token: "drt_x",
  refresh_token_expires_in: 30 * 86400,
};

test("a token response becomes a session with absolute expiry times", () => {
  const s = sessionFrom(tokens, { uiUrl: "https://ui", apiUrl: "https://api" }, NOW);
  assert.equal(s.accessExpiresAt, NOW + 8 * 3600_000);
  assert.equal(s.expiresAt, NOW + 30 * DAY);
  assert.deepEqual(parseSession(JSON.stringify(s)), s);
  assert.throws(() => sessionFrom({ ...tokens, access_token: 1 }, { uiUrl: "a", apiUrl: "b" }, NOW));
  assert.equal(parseSession("{not json"), null);
  assert.equal(parseSession(JSON.stringify({ uiUrl: "x" })), null);
});

test("refreshes shortly before the access token expires, and warns 3 days before the sign-in ends", () => {
  const s: Session = sessionFrom(tokens, { uiUrl: "https://ui", apiUrl: "https://api" }, NOW);
  assert.equal(needsRefresh(s, NOW), false);
  assert.equal(needsRefresh(s, s.accessExpiresAt - REFRESH_MARGIN_MS - 1), false);
  assert.equal(needsRefresh(s, s.accessExpiresAt - REFRESH_MARGIN_MS), true);
  assert.equal(daysLeftToWarn(s, NOW), null);
  assert.equal(daysLeftToWarn(s, s.expiresAt - 3 * DAY), 3);
  assert.equal(daysLeftToWarn(s, s.expiresAt - 1000), 1);
  assert.equal(daysLeftToWarn(s, s.expiresAt + DAY), 0);
});

test("the probe opens the browser only for a PAODO instance, or when a login stands in front of it", () => {
  const ui = "https://paodo.example.com";
  const probe = `${ui}/api/connect/vscode`;
  assert.equal(probeVerdict(ui, { status: 200, finalUrl: probe, body: { paodo: true } }), "paodo");
  // An identity-aware proxy, or an instance older than the probe, answers with its login: cannot tell, go on.
  assert.equal(probeVerdict(ui, { status: 401, finalUrl: probe, body: null }), "login");
  assert.equal(probeVerdict(ui, { status: 403, finalUrl: probe, body: "Forbidden" }), "login");
  assert.equal(
    probeVerdict(ui, { status: 200, finalUrl: "https://team.cloudflareaccess.com/cdn-cgi/access/login", body: "<html>" }),
    "login",
  );
});

test("the probe reports an address that is not a PAODO instance instead of opening the browser", () => {
  const ui = "https://example.com";
  const probe = `${ui}/api/connect/vscode`;
  const notPaodo = "No PAODO instance answers at https://example.com. Check the address.";
  assert.equal(probeVerdict(ui, { status: 404, finalUrl: probe, body: "<html>Not found</html>" }), notPaodo);
  assert.equal(probeVerdict(ui, { status: 200, finalUrl: probe, body: "<html>Welcome</html>" }), notPaodo);
  assert.equal(probeVerdict(ui, { status: 200, finalUrl: probe, body: { paodo: "yes" } }), notPaodo);
  assert.equal(probeVerdict(ui, { status: 404, finalUrl: "https://www.example.com/api/connect/vscode", body: "" }), notPaodo);
  assert.match(probeVerdict(ui, { status: 502, finalUrl: probe, body: "Bad Gateway" }), /answered 502/);
});
