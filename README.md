<p align="center">
  <img src="assets/banner.webp" width="100%" alt="" />
</p>

<h1 align="center">opencode-capy</h1>

<p align="center">
  Capy threads as native sessions in the OpenCode desktop app.
  <br />
  <a href="#install"><b>Install</b></a> · <a href="#settings">Settings</a> · <a href="#limits">Limits</a>
</p>

[Capy](https://capy.ai) does the work. Each thread appears as a normal [OpenCode](https://opencode.ai) session.

- By default, threads you join, your captains' crew and recent or active subagents appear under their Capy project.
- Start a new session in a Capy project and your first message starts a Capy thread there.
- Messages you send go to the Capy thread. What others write there shows up in the session.
- Pick a model and effort available to your organization for the next message, and attach files.
- When Capy asks you something, OpenCode shows the question. Your answer goes to the thread.
- Stop ends the run in Capy, also when somebody else started it. A message Capy hasn't picked up yet is cancelled.
- Type `@` to pick one of the project's Capy skills, after you check the project once in Settings.
- By default, a thread opens in a background tab when it's unread, needs you or is working.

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
