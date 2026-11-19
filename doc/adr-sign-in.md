# ADR — VS Code sign-in: browser authorization, loopback redirect and PKCE

Status: Accepted (app side: `product/workspaces/doc/adr/accepted/access/adr-vscode-device-sign-in.md`)

## Context

The VS Code extension must reach a PAODO Workspaces instance without the CLI and whatever the instance's UI login is (`basic` or any identity-aware proxy). None of the existing credentials fits: the browser login cannot be scripted, the CLI key may not start runs and can administer the instance, and a workspace key covers one agent. The extension is a public client, so it cannot keep a secret of its own.

## Decision

The extension signs in with the OAuth authorization code flow and PKCE, as RFC 9700 requires for public clients, and receives device tokens of a new kind.

- **Flow**: the extension generates a random `code_verifier` (kept in memory) and `state`, starts a listener on `127.0.0.1` on a port the OS picks, then opens `https://<ui host>/connect/vscode?code_challenge=<S256(verifier)>&code_challenge_method=S256&state=<state>&port=<port>` in the system browser. After the instance's usual login, whatever it is (basic or any identity-aware proxy), the user clicks **Authorize**. The app redirects the browser to `http://127.0.0.1:<port>/callback?code=<code>&state=<state>&api=<API host>`. The listener checks `state`, that `api` is https (or http on loopback), and that `api` belongs to the instance the user typed (the same host, or a host under its parent domain: `ui.example.com` → `api.example.com`), sends the browser to the app's home page and closes; the extension then calls `POST <api>/api/connect/token` with `{ grant_type: "authorization_code", code, code_verifier }` and receives the device tokens. Apart from one unauthenticated check, VS Code never calls the UI host, so a proxy in front of it is never in the way. This is the same shape as the standard desktop sign-ins (authorization code, PKCE, loopback redirect).
- **PKCE**: `S256` only; `plain` is refused. The challenge is bound to the code, and the exchange fails unless `S256(code_verifier)` matches it.
- **Redirect**: the loopback redirect of RFC 8252. Host (`127.0.0.1`) and path (`/callback`) are fixed by the app; only the port (1024–65535) comes from the request. No `vscode://` link, so neither the browser nor VS Code asks to open anything. No open redirect.
- **Code**: random, single use, valid 60 seconds, stored hashed. Reusing a code is refused, and the token it already produced is revoked.
- **Connect page**: on the UI host behind the normal login, `frame-ancestors 'none'`, one **Authorize** button (same-origin `POST`, existing CSRF check) and **Cancel**, which sends `error=access_denied` to the listener so VS Code stops waiting. No machine name is sent or stored.
- **Address check**: before opening the browser, the extension calls `GET <ui host>/api/connect/vscode` with no credential, and a PAODO instance answers `{ "paodo": true }`. An address that is unreachable, answers 404 or 5xx, or answers without that field is reported in VS Code, so the browser never opens on a "Not found" page. A 401/403, or a redirect to another site's page (an identity-aware proxy's login), cannot be told apart from an instance behind a login, so the browser opens as before (`probeVerdict` in `src/client/auth.ts`).
- **Pending sign-in**: the listener and the extension's `code_verifier` and `state` are dropped after 5 minutes, on Cancel, or after the one valid redirect.
- **Tokens**: new `device` kind in the unified credential store, stored as hashes, one record per signed-in VS Code. An access token (`dat_`, 8 hours) and a refresh token (`drt_`) replaced on every use, both refreshed automatically shortly before the access token expires. A device ends 30 days after its approval, whatever its use; the extension warns 3 days before. Two windows refreshing at once are told "superseded" and read the new tokens from the shared SecretStorage; after that 60-second grace, a replayed refresh token gets a fresh pair once if the pair it was swapped for was never used (its answer was lost), and revokes the device if it was (a copy). After that one reissue the old token is refused, and the pair it replaced becomes the one whose reuse revokes the device.
- **Switch**: "Allow VS Code connections" in Settings, off by default, and the only Settings control. Turning it off signs out every VS Code; while it is off, the Connect page, `POST /api/connect/token` and every device token are refused.
- **Scope**: the device token has its own deny-by-default allowlist in the request gate, mirrored in the Caddyfile in the same commit. The first steps allow `GET`/`DELETE /api/connect/session` (who am I, sign out) and `GET /api/workspaces` (the picker). Later steps add: read conversations, send, continue and stop a conversation, attach to a run, the runs feed, and `files/transfer` plus file deletion. No admin routes: no workspace deletion, key issuance or settings.
- **Extension side**: the tokens live in `context.secrets`, never in the webview, logs or settings. HTTPS only (`http://localhost` allowed for development), and the tokens are sent only to the API host they were issued for. A `401` that a refresh cannot fix returns to the sign-in screen. Registering as a VS Code authentication provider (Accounts menu) comes later.

## Consequences

- Works with any UI login and without the CLI, and in every VS Code build. One click on **Authorize** when the browser is already logged in.
- Only a 60-second, single-use code crosses the browser, and it is useless without the verifier, which never leaves VS Code.
- A lost machine is handled by turning the switch off, which signs out every VS Code; it ends on its own 30 days after sign-in anyway.
- Costs app work: the token kind and its allowlist, the Connect page, the token endpoint with refresh, and the switch.
- Does NOT stop: someone with access to the unlocked machine and its keychain using the tokens until the switch is turned off or they expire.
- VS Code running remotely or in a browser (SSH, code-server, vscode.dev) cannot receive the loopback redirect; supporting it needs a page that shows a code to paste, or the device-code flow.

## Alternatives considered

- **Paste the CLI key, or CLI key plus workspace keys**: the CLI key cannot run agents by design and is admin-level; workspace keys are one per agent and issuing one can disturb existing callers.
- **Device token pasted from Settings**: same server work, clumsier, and the token passes through the clipboard. Acceptable as a first step before the Connect page.
- **Device code flow** (`gh auth login` style): no local listener needed, so it also works in remote or browser-based VS Code, but users type a code, which is easier to social-engineer. Kept as a fallback.
- **Reusing the browser's proxy cookie** (e.g. `cloudflared`): tied to one login provider.
- **Username and password in VS Code**: basic mode only, and it stores the instance's admin password on the machine.

## Notes

- Standards: [RFC 9700, OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700), RFC 8252 (OAuth for native apps), OAuth 2.1 draft (PKCE for all clients, exact redirect matching).
- App ADRs this builds on: `adr-platform-cli-access-policy.md`, `adr-per-workspace-api-key-http-endpoint.md`, `adr-ui-authentication-edge-gate.md`, `adr-trigger-adapters-shared-operations.md` (in `product/workspaces/doc/adr/accepted/`).
