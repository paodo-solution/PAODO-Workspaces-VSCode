<div align="center">

<img src="media/paodo-logo.svg" alt="PAODO" width="80" height="80">

# PAODO Workspaces for VS Code

**Chat with your PAODO workspace agents and move their files, without leaving VS Code.**

[Website](https://paodo-solution.com/workspaces) ·
[PAODO Workspaces](https://github.com/paodo-solution/PAODO-Workspaces) ·
[Run it](#run-it) ·
[Usage](#usage) ·
[Vision](doc/vision.md)

</div>

---

PAODO Workspaces turns coding agents into controlled, callable AI services. Each workspace is an
isolated container running its own coding agent, reachable through chat, an API or MCP.

The extension adds one editor tab: a chat with a workspace picker, a conversation picker, and Pull/Push
for the agent's files. It has no file tree and no workspace list: creating agents, their settings,
secrets, connections and schedules stay in the PAODO app. See [the vision](doc/vision.md) for what belongs
here.

## Features

- **Browser sign-in** — authorize VS Code on your PAODO instance in the browser; its per-device tokens are kept in SecretStorage and refreshed automatically

- **Workspace and conversation pickers** — the instance's real workspaces and conversations, and New Chat creates a conversation on the instance

- **Chat** — sending a message runs the agent on the instance and streams its reply with the app's steps: prose, reasoning, tool calls with their label and summary, a delegated task's link to the other agent's conversation, error and iteration-limit notices, and the token line (↑ uncached input, ↻ cached input, ↓ output); Stop ends the run

- **Tool log** — the code button beside each tool call opens its full input and output in a read-only tab

- **Live** — workspaces and conversations created, renamed or described elsewhere show up within a second, the running LEDs light for replies started anywhere, and a reply started elsewhere in the conversation on screen streams here as it does in the app

- **Pull** — copies an agent's files into `<open folder>/paodo/<workspace>/`

- **Push with preview** — shows the files and lines changed, with VS Code's diff for each, before making the workspace an exact mirror of the local folder

- **Snapshot in the header** — the workspace, the conversation and the snapshot its files are at, which moves after a Push and after a reply that changed the agent's files

## Requirements

- VS Code 1.95 or later
- Node.js and npm, to build the extension
- A PAODO Workspaces instance with **Settings → Allow VS Code connections** turned on

## Run it

```sh
cd product/workspaces-vscode
npm install
code .          # open this folder as the VS Code workspace
```

Press **F5**, or run `npm run compile && code --extensionDevelopmentPath="$PWD"`. A second VS Code window
opens with the extension loaded.

## Usage

Click the PAODO logo at the top right of an editor (or run **PAODO: Open Chat**): the chat opens as an
editor tab beside the current file. Enter the instance's address, with or without `https://` (e.g.
`paodo.example.com`, or `localhost:3000` for a local one, which uses http). Your browser opens, you sign
in as usual (nothing more if you already are) and click **Authorize**, and VS Code is signed in while the
tab goes to the app's home page.

| Command | What it does |
|---|---|
| `PAODO: Open Chat` | Opens the chat tab (also the PAODO logo in the editor title bar) |
| `PAODO: New Conversation` | Starts a conversation with the selected workspace |
| `PAODO: Sign Out` | Signs this VS Code out of the instance |

### Pull and Push

Every agent's files sit side by side under `<open folder>/paodo/<workspace name>/`. Your project stays at
the root, untouched, and you move files between the two before pushing. The extension never edits
`.gitignore`: commit `paodo/` or ignore it, as you prefer.

- **Pull** replaces that folder's contents; the old ones go to the Trash.
- **Push** makes the workspace's files an exact mirror of the folder, deletions included, then deletes the folder from this computer, so no stale copy is left to mistake for the agent's files. The folder goes only after the instance confirmed every call and a fresh pull matches it; otherwise it is kept, with a warning.
- **Before pushing**, the extension downloads the agent's current files and compares them locally (the app is never asked for a diff). The confirmation shows files and lines changed, **Show Changes** lists the files and opens VS Code's diff for each, and an identical folder means nothing is sent.
- **Afterwards**, each Pull and Push appears as a line in the conversation on screen, with its snapshot and a code button that opens the files it moved, and in a notification with **Show Log**.
- `.git`, `.vscode` and `.DS_Store` stay local: Pull never trashes them and Push never sends them.

### Live updates

- **Which conversations** — all of an agent's conversations, wherever they started (web app, VS Code, API, schedule, another agent).
- **Interaction** — a conversation started elsewhere can be watched live and replied to from VS Code, like one started here.
- **Alerts** — LEDs only (tab, agent, conversation); no notifications.
- **Delegation** — work an agent delegates appears as a step inside the parent conversation, which opens the other agent's conversation.

## How it works

The extension host owns all state (`ChatController`); the webview keeps none. It sends actions (`send`,
`pull`, …), and the host answers with a full `state` message or with streaming `event`s, which both
sides apply with `src/transcript.ts`. Several conversations can reply at once; the host keeps each
followed reply with its conversation, so switching back to one shows it where it is.

Everything is TypeScript. The host and the webview run in different environments (Node and a browser),
so each has its own `tsconfig.json`. `tsc` only type-checks, and esbuild produces the JS.

| File | Role |
|---|---|
| `package.json` | Manifest: the editor title button that opens the chat tab, commands |
| `src/extension.ts` | Entry point: wires the pieces below together and registers the commands |
| `src/panel.ts` | The chat's editor tab (one at a time, restored after a restart) and its HTML |
| `src/controller.ts` | `ChatController`: all chat state and actions; webviews only render it |
| `src/client/` | The extension's client for the PAODO app: `types.ts` is the contract (`PaodoClient`), `http.ts` the real client (sign-in, token refresh, sign-out, workspaces, conversations, chat, live changes, files), `data.ts` the parsers for the instance's answers (a transcript among them), `reply.ts` the run events folded into a reply, `tools.ts` the app's tool labels and summaries, `events.ts` the live change stream's parser, `auth.ts` its pure helpers (PKCE, URL checks, refresh timing), `transfer.ts` the tar archive the instance and the CLI exchange, `index.ts` the `createClient()` factory |
| `src/files.ts` | Pull and push between a workspace and its local copy, with the push confirmation, and the local copy's removal once the agent holds the same files |
| `src/folderName.ts` | Whether a workspace name can be its local folder as is (the same rule the app applies to new names) |
| `src/localCopy.ts` | The local folder itself (`<open folder>/paodo/<workspace>/`): read it, replace it, remove it |
| `src/compare.ts`, `src/review.ts` | Push preview: local comparison with the agent's current files, the changes list and diffs |
| `src/protocol.ts` | Types shared by both sides: data model and the host ⇄ webview messages |
| `src/format.ts` | Wording shared by the host and the webview, the tool log's text among it |
| `src/toolLog.ts` | A tool call's log tab (its input and output), or a Pull or Push's (its files), read-only, opened beside the chat |
| `src/transcript.ts` | Applies a reply's stream events to a message list, the same way on both sides |
| `src/webview/` | The chat page: `chat.ts` renders state and sends actions, `markdown.ts`, `text.ts` |
| `media/chat.css` | Webview styles: VS Code theme variables, plus the PAODO purple for buttons and focus |
| `esbuild.mjs` | Bundles `extension.ts` → `out/extension.js` and `webview/chat.ts` → `out/webview/chat.js` |

### Talking to the instance

`HttpClient` (`src/client/http.ts`) implements `PaodoClient` (`src/client/types.ts`) and is what
`createClient()` returns. Signing in is the OAuth code flow with PKCE and per-device tokens, described in
[doc/adr-sign-in.md](doc/adr-sign-in.md).

| Action | Request |
|---|---|
| Check the address | `GET /api/connect/vscode`, which must answer `{ "paodo": true }` before the browser opens |
| Live changes | `GET /api/connect/events`: on each (re)connection the extension reloads both lists, then refetches only what an event names |
| Open a conversation | `GET /api/workspaces/{id}/conversations/{convId}?detail=tools`: also each tool call's input and output, which the web chat does not show, and the `snapshot` the workspace files are at |
| Send, or re-attach | `POST /api/workspaces/{id}/chat`, with or without a message: the app's own chat stream |
| Stop | `POST /api/workspaces/{id}/conversations/{convId}/stop` |
| Pull | `GET /api/workspaces/{id}/files/transfer?path=.` |
| Push | One `DELETE …/files/content?path=` per deleted file or whole folder, then `PUT …/files/transfer?dest=.` |

- **Credentials** — the client owns them: `restore()` reads them back at startup, `signIn()` stores them in `context.secrets`, `signOut()` forgets them.
- **Streaming** — the instance does not echo the user's message, so `send()` shows it first. It streams the reply as `StreamEvent`s and stops following it when its `AbortSignal` fires; closing the stream only detaches, and `stop()` is what ends a run. It resolves `false` when the stream was cut before the reply ended, and the extension then reloads the conversation and attaches again.
- **Files** — transfers use the CLI's tar format (`src/client/transfer.ts`), and every answer must be the instance's OK. `pushFiles()` receives only the changed files plus the paths to delete, so the workspace ends up an exact mirror.

## Known limitations

- **No live file sync** — local files are never updated automatically; only Pull does that.

- **No undo in the extension** — every Push is a snapshot in the workspace history, but going back is done from the app's History panel, and it resets the whole workspace.

- **Push doesn't tell the agent** — the agent reads its files from disk. Avoiding a push that conflicts with work in progress is up to you (Push is greyed out while the agent replies).

- **Pull and Push lines are local** — they stay in the conversation until VS Code closes; nothing is saved on the instance.
