// The loopback redirect of RFC 8252: a listener on 127.0.0.1, on a port the OS picks, for the one browser
// redirect that carries the sign-in code. It answers that redirect by sending the browser to `doneUrl`.
import { createServer } from "node:http";
import { parseCallback } from "./auth";
import { SignInCancelled } from "./types";

type Callback = { code: string; apiUrl: string };

export type Listener = {
  port: number;
  /** Resolves with the code, or rejects on Cancel in the browser, cancel(), a timeout or a bad callback. */
  result: Promise<Callback>;
  cancel(): void;
};

export function listenForCallback(options: {
  state: string;
  /** The instance address the user typed: the callback's API address must belong to it. */
  uiUrl: string;
  doneUrl: string;
  timeoutMs: number;
}): Promise<Listener> {
  const server = createServer();
  let settle: { resolve: (c: Callback) => void; reject: (e: Error) => void } | undefined;
  const result = new Promise<Callback>((resolve, reject) => (settle = { resolve, reject }));
  result.catch(() => undefined); // a rejection nobody awaits yet must not crash the extension host
  const finish = (outcome: Callback | Error) => {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    if (outcome instanceof Error) settle?.reject(outcome);
    else settle?.resolve(outcome);
  };
  const timer = setTimeout(() => finish(new Error("Sign-in timed out. Click Sign in to try again.")), options.timeoutMs);

  server.on("request", (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    // Any page on this machine can reach this port; only the redirect carrying our state is acted on.
    if (url.searchParams.get("state") !== options.state) {
      res.writeHead(400, { "Content-Type": "text/plain" }).end("This sign-in does not match the one VS Code started.");
      return;
    }
    res.writeHead(302, { Location: options.doneUrl, "Cache-Control": "no-store", Connection: "close" }).end();
    if (url.searchParams.get("error")) return finish(new SignInCancelled("Sign-in cancelled in the browser."));
    try {
      finish(parseCallback(url.search, options.state, options.uiUrl));
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not start the sign-in listener: ${err.message}`));
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ port, result, cancel: () => finish(new SignInCancelled("Sign-in cancelled.")) });
    });
  });
}
