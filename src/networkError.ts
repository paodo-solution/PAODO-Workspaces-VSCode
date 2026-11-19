// What to say when a request fails. Node reports every network failure as "fetch failed" and keeps the reason in
// `cause`: the log gets it whole, the notification a plain sentence without Node's advice (trusting unknown CAs).
type Cause = { message?: unknown; code?: unknown; cause?: unknown; errors?: unknown };

/** The first network error code in `err`'s causes, e.g. ECONNREFUSED or UNABLE_TO_VERIFY_LEAF_SIGNATURE. */
function codeOf(err: unknown): string | undefined {
  let current = (err as Cause | undefined)?.cause as Cause | undefined;
  for (let depth = 0; current && depth < 4; depth++) {
    if (typeof current.code === "string") return current.code;
    const first = Array.isArray(current.errors) ? (current.errors[0] as Cause | undefined) : undefined;
    current = (first ?? current.cause) as Cause | undefined;
  }
  return undefined;
}

const isCertificate = (code: string) => /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|^ERR_TLS/.test(code);
const UNREACHABLE = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET", "UND_ERR_CONNECT_TIMEOUT"]);

/** For the log: the error's message and its cause, in full. */
export function errorDetail(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause as Cause | undefined;
  const message = typeof cause?.message === "string" ? cause.message : "";
  const code = codeOf(err);
  const detail = [message, code && !message.includes(code) ? code : ""].filter(Boolean).join(", ");
  return detail ? `${err.message} (${detail})` : err.message;
}

/** For the notification: the instance's own message as it is, or a plain sentence for a network failure. */
export function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.message !== "fetch failed") return err.message;
  const code = codeOf(err);
  if (code && isCertificate(code)) {
    return `Could not connect securely: the server's certificate is not trusted (${code}). A proxy or antivirus that inspects HTTPS may be in the way. Details in the PAODO output.`;
  }
  if (code && UNREACHABLE.has(code)) return `Could not reach the PAODO instance (${code}). Check the address and your connection.`;
  return `Network error${code ? ` (${code})` : ""}. Details in the PAODO output.`;
}
