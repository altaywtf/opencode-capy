<p align="center">
  <img src="assets/banner.png" width="100%" alt="" />
</p>

<h1 align="center">opencode-capy</h1>

<p align="center">
  Capy threads as native sessions in the OpenCode desktop app.
  <br />
  <a href="#install"><b>Install</b></a> · <a href="#settings">Settings</a> · <a href="#limits">Limits</a>
</p>

Work with [Capy](https://capy.ai) threads inside the [OpenCode](https://opencode.ai) desktop app. Each thread is a
normal OpenCode session, and Capy does the work.

- Threads you're in, your captains' crew and their subagents appear under their Capy project.
- Start a new session in a Capy project and your first message starts a Capy thread there.
- Messages you send go to the Capy thread. What others write there shows up in the session.
- You can pick any Capy model and effort for the next message, and attach files.
- When Capy asks you something, OpenCode shows the question. Your answer goes to the thread.
- Stop ends the run in Capy, also when somebody else started it. A message Capy hasn't picked up yet is cancelled.
- Type `@` to pick one of the project's Capy skills, after you check the project once in Settings.
- A thread opens as a background tab when it's unread, needs you or is working.

## Install

You need the OpenCode desktop app at the version pinned in [package.json](package.json) and a Capy API key from
**Settings → API** in Capy.

```sh
pnpm install --frozen-lockfile
pnpm install:app
```

OpenCode asks to enable the plugin, and asks again after an update that changes its desktop code. Choose **Enable**.

Then run `/connect`, choose **Capy** and paste the key. Threads appear within 30 seconds. To sync now, run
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
- which projects to show. Turning one off archives its threads in OpenCode, and turning it on brings them back.

The page also shows the credits each organization has left. **Check** finds the skills and MCP servers a project's threads
can use. Capy's API doesn't list them, so it asks an agent in a private thread and archives that thread. This takes a
minute or two and can cost a few credits, so it runs only when you press it.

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

Both live checks need a `CAPY_API_KEY` environment variable. `test:live` never writes to Capy. `test:live:write` also needs
`CAPY_PROJECT`, a project's name, and can cost credits. It writes only to the threads it starts.

See [AGENTS.md](AGENTS.md) for how the pieces fit and what must not break.

[MIT](LICENSE)
