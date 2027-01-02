<p align="center">
  <img src="assets/banner.webp" width="100%" alt="" />
</p>

<h1 align="center">opencode-capy</h1>

<p align="center">
  Follow and reply to <a href="https://capy.ai">Capy</a> threads in <a href="https://opencode.ai">OpenCode</a> desktop.
  <br />
  <a href="#install"><b>Install</b></a> · <a href="#settings">Settings</a> · <a href="#limits">Limits</a>
</p>

Each Capy thread appears as an OpenCode session. Open an existing thread or start a session
in a Capy project. Your first message in a new session creates the thread.

**Stop** ends the run in Capy even if someone else started it. It cancels any message Capy
hasn’t picked up yet.

## Install

Run the OpenCode desktop version pinned in [package.json](package.json). Get a Capy key from **Settings → API**.
From a clean Git checkout, wait for active Capy sessions to finish, then run:

```sh
pnpm install --frozen-lockfile
pnpm install:app
```

`install:app` replaces the local plugin with the committed files at `HEAD`. If it fails to load, restart OpenCode and
check **Settings → Plugins**. Choose **Enable** when prompted, including after updates that change desktop code.

Run `/connect`, choose **Capy** and paste the key. OpenCode waits 30 seconds between syncs. To sync now, run
**Capy: Sync threads** from the command palette.

## Work in a thread

By default, each project shows threads you’ve joined, your captains’ crew and recent or active
subagents. Unread threads, active runs and threads that need you open in background tabs.

- Replies and answers to Capy’s questions go to the thread. Other people’s replies appear in the session.
- Choose a model and effort your organization offers. You can attach files after the first message.
- To pick a project skill with `@`, first run **Check** in [Settings](#settings). This can cost credits.

## Organizations

A Capy API key belongs to one organization. To add another, run `/connect` again and paste its key. Every organization
syncs, and each message goes to the organization its thread belongs to. When two projects share a name, the one added
later gets its organization's name in brackets.

## Settings

Open **Settings → Capy** to choose:

- whether the sidebar groups threads by project or by captain
- how many recent threads to sync from each organization
- which threads open a tab by themselves
- whether to show crew threads you haven't joined
- which projects to show. Hiding a project archives its threads in OpenCode. Showing it restores those threads
  but leaves manually archived sessions alone.

Settings shows each organization's remaining balance when available. Capy's API doesn't list project skills or MCP servers, so **Check** asks
an agent in a private thread and tries to archive it even on failure. It runs only when pressed, usually takes a minute
or two and can cost a few credits.

## Limits

- Threads sync only while the desktop app is open.
- Subagents are read-only.
- A thread's first message can't carry attachments, and folders can't be attached.
- After Stop, Capy often needs up to a minute before it answers your next message.
- Your own skills and MCP servers are hidden in Capy folders, because Capy can't use them.
- Check asks a new thread. A thread that works in another repository can have more skills.
- Capy shares a question's text but not its options, so you type the answer. Approvals, keys and credits need Capy's app.
- A new thread uses your Capy defaults for its machine and who can see it.
- When threads are grouped by captain, a session you start in a captain's group joins that captain's crew.
- Forked sessions can't write to Capy.
- Closing a tab, renaming or deleting a session changes nothing in Capy.

## Contributing

```sh
pnpm verify                      # types, lint and tests against a fake Capy
pnpm look picture.png            # screenshot the real app offscreen with fake threads (Linux: under xvfb-run)
pnpm test:live                   # read-only checks against real Capy
pnpm test:live:write             # a real conversation in private threads, archived afterwards
```

Set `CAPY_API_KEY` in the environment. Both live checks act as its owner. Ask before the first run on each key.
`test:live` only reads.
`test:live:write` also needs `CAPY_PROJECT` (project name). It can cost credits, uploads a test file and writes
only to private threads it creates. Cleanup requests interruption and archival.

See [AGENTS.md](AGENTS.md) for how the pieces fit and what must not break.

[MIT](LICENSE)
