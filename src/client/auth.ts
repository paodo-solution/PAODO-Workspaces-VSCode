// The pure half of signing in to a PAODO instance: PKCE, the URLs involved, the callback check and when to
// refresh. No VS Code API here, so it is unit-tested directly; http.ts does the I/O.
import { createHash, randomBytes } from "node:crypto";

/** How long a sign-in waits for the browser before giving up. */
export const PENDING_SIGN_IN_MS = 5 * 60_000;
/** Refresh this long before the access token expires, so a request never goes out with a dying one. */
export const REFRESH_MARGIN_MS = 5 * 60_000;
/** Warn once when the sign-in itself (not the access token) ends within this many days. */
const EXPIRY_WARNING_DAYS = 3;

/** What the extension keeps in SecretStorage for one signed-in instance. Times are epoch milliseconds. */
export type Session = {
  uiUrl: string;
  apiUrl: string;
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  expiresAt: number;
};

/** The token endpoint's answer, for both grants. */
type TokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  refresh_token_expires_in: number;
};

export function createVerifier(): string {
  return randomBytes(32).toString("base64url");
}

export function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function createState(): string {
  return randomBytes(24).toString("base64url");
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

// A bare address gets a scheme: https, or http for this machine (local development). Checked with a URL
// parse rather than `new URL(input)`, which would read "localhost:3000" as a "localhost:" scheme.
function withScheme(input: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return input;
  let host = "";
  try {
    host = new URL(`http://${input}`).hostname;
  } catch {
    // left empty: the caller reports the address as invalid
  }
  return `${LOOPBACK.has(host) ? "http" : "https"}://${input}`;
}

// HTTPS only, except plain http to this machine for development. Returns the bare origin, so a token can
// only ever be compared with, and sent to, exactly that scheme, host and port.
export function instanceOrigin(input: string): string {
  let url: URL;
  try {
    url = new URL(withScheme(input.trim()));
  } catch {
    throw new Error("Enter the address of a PAODO instance, e.g. paodo.example.com");
  }
  if (!url.hostname) throw new Error("Enter the address of a PAODO instance, e.g. paodo.example.com");
  if (url.username || url.password) throw new Error("The address must not contain a user name or password.");
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!secure) throw new Error("The address must start with https:// (http:// is allowed only for localhost).");
  return url.origin;
}

/** What VS Code asks the address before opening the sign-in page; a PAODO instance answers `{ paodo: true }`. */
export const PROBE_PATH = "/api/connect/vscode";

/** The probe's answer, after any redirects: `finalUrl` is where they ended. */
export type ProbeReply = { status: number; finalUrl: string; body: unknown };

// Decides from the probe whether to open the browser. "paodo": confirmed. "login": something in front of the
// instance (an identity-aware proxy's login, or an older instance's own login) answered instead, so it cannot
// be told and the browser opens as before. A string: the address is certainly not a PAODO instance to sign in
// to, and this is the message to show instead of sending the browser to a "Not found" page.
export function probeVerdict(uiUrl: string, reply: ProbeReply): "paodo" | "login" | string {
  const body = reply.body as { paodo?: unknown } | null;
  if (reply.status >= 200 && reply.status < 300 && body && typeof body === "object" && body.paodo === true) {
    return "paodo";
  }
  if (reply.status === 401 || reply.status === 403) return "login";
  let elsewhere = false;
  try {
    elsewhere = new URL(reply.finalUrl).origin !== uiUrl;
  } catch {
    // no usable final address: judged on the status alone
  }
  if (reply.status >= 200 && reply.status < 300 && elsewhere) return "login";
  if (reply.status >= 500) return `${uiUrl} answered ${reply.status}: the instance may be down or restarting.`;
  return `No PAODO instance answers at ${uiUrl}. Check the address.`;
}

export function connectUrl(
  uiUrl: string,
  params: { challenge: string; state: string; port: number },
): string {
  const query = new URLSearchParams({
    code_challenge: params.challenge,
    code_challenge_method: "S256",
    state: params.state,
    port: String(params.port),
  });
  return `${uiUrl}/connect/vscode?${query}`;
}

// Whether `apiUrl` may receive this instance's sign-in secrets: the same host as the address the user typed,
// or a host under its parent domain (ui.example.com → api.example.com). Hosts too short to have a parent
// worth trusting (IPs, localhost, example.com) must match exactly.
export function sameSite(uiUrl: string, apiUrl: string): boolean {
  const ui = new URL(uiUrl).hostname;
  const api = new URL(apiUrl).hostname;
  if (api === ui) return true;
  const labels = ui.split(".");
  const isIp = /^\d+(\.\d+){3}$/.test(ui) || ui.startsWith("[");
  if (isIp || labels.length < 3) return false;
  return api.endsWith(`.${labels.slice(1).join(".")}`);
}

// The redirect the browser made to the loopback listener. Any page can make one, so nothing in it is
// trusted until `state` matches, and the API address must belong to the instance the user typed.
export function parseCallback(query: string, expectedState: string, uiUrl: string): { code: string; apiUrl: string } {
  const params = new URLSearchParams(query);
  const state = params.get("state");
  const code = params.get("code");
  const api = params.get("api");
  if (!state || state !== expectedState) throw new Error("This sign-in link does not match the one VS Code started.");
  if (!code || !api) throw new Error("The sign-in link is incomplete. Sign in again.");
  const apiUrl = instanceOrigin(api);
  if (!sameSite(uiUrl, apiUrl)) {
    throw new Error(`Refused to sign in: the instance pointed VS Code to ${apiUrl}, which is not part of ${uiUrl}.`);
  }
  return { code, apiUrl };
}

export function sessionFrom(body: unknown, base: { uiUrl: string; apiUrl: string }, now: number): Session {
  const t = body as Partial<TokenResponse> | null;
  const valid =
    typeof t?.access_token === "string" &&
    typeof t.refresh_token === "string" &&
    typeof t.expires_in === "number" &&
    typeof t.refresh_token_expires_in === "number";
  if (!valid) throw new Error("The instance sent an unexpected sign-in response.");
  return {
    ...base,
    accessToken: t.access_token!,
    accessExpiresAt: now + t.expires_in! * 1000,
    refreshToken: t.refresh_token!,
    expiresAt: now + t.refresh_token_expires_in! * 1000,
  };
}

export function needsRefresh(session: Session, now: number): boolean {
  return session.accessExpiresAt - now <= REFRESH_MARGIN_MS;
}

/** Whole days left before the sign-in ends, when that is soon enough to warn about; otherwise null. */
export function daysLeftToWarn(session: Session, now: number): number | null {
  const days = Math.ceil((session.expiresAt - now) / 86_400_000);
  return days <= EXPIRY_WARNING_DAYS ? Math.max(days, 0) : null;
}

/** Reads back a stored session, or null if it is missing, corrupted or from an older format. */
export function parseSession(raw: string | undefined): Session | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<Session>;
    const strings = [s.uiUrl, s.apiUrl, s.accessToken, s.refreshToken];
    const numbers = [s.accessExpiresAt, s.expiresAt];
    if (strings.every((v) => typeof v === "string") && numbers.every((v) => typeof v === "number")) return s as Session;
  } catch {
    // fall through: an unreadable session is the same as none
  }
  return null;
}
