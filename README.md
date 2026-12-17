<div align="center">

# PAODO Workspaces for VS Code

**Chat with your PAODO agents and edit their files, without leaving VS Code.**

![Pull an agent's files, edit them, push them back, then call the agent](doc/demo.gif)

[Website](https://paodo-solution.com/workspaces) ·
[PAODO Workspaces](https://github.com/paodo-solution/PAODO-Workspaces)

</div>

---

## What it does

PAODO Workspaces runs AI agents in the cloud, one per workspace. Each agent is a folder of files: its
instructions, skills and context.

This extension lets you work on those files in VS Code and trigger the agent, without opening the PAODO app:

1. **Pull**: download an agent's files into your project, under `paodo/<agent>/`.
2. Edit them like any other file.
3. **Push**: send them back to the agent. You see the changes before anything is sent.
4. **Chat**: message the agent to trigger it.

Pull and Push copy the whole folder: Pull replaces your local copy, and Push replaces the agent's files,
deleted files included. After a successful Push, the local copy is removed.

Everything else (creating agents, settings, secrets, schedules) is done in the PAODO app.

## Run it

You need VS Code 1.95 or later, Node.js, and a PAODO Workspaces instance with
**Settings → Allow VS Code connections** turned on.

```sh
cd product/workspaces-vscode
npm install
code .
```

Press **F5**. A second VS Code window opens with the extension loaded.

## Use it

1. Click the PAODO logo at the top right of an editor. The chat tab opens.
2. Enter your instance's address (for example `paodo.example.com`), then click **Authorize** in the
   browser.
3. Pick an agent at the top of the tab, then chat, pull or push.

## License

MIT — see [LICENSE](LICENSE).
