# opencode-capy

Work with [Capy](https://capy.ai) threads inside the [OpenCode](https://opencode.ai) desktop app. Each thread is a
normal OpenCode session, and Capy does the work.

- Threads you're in, your captains' crew and their subagents appear under their Capy project.
- Start a new session in a Capy project and your first message starts a Capy thread there.
- Messages you send go to the Capy thread. What others write there shows up in the session.
- You can pick any Capy model and effort for the next message.
- A thread opens as a background tab when it's unread, needs you or is working.

## Install

You need the OpenCode desktop app 2.6.7 and a Capy API key from **Settings → API** in Capy.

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

## Limits

- Threads sync only while the desktop app is open.
- Subagents are read-only.
- You can't send attachments.
- Capy's API doesn't list a thread's skills or MCP servers, so OpenCode can't show them. Yours are hidden in Capy folders,
  because Capy can't use them. To use a Capy skill, write its name with a `$`, like `$deploy`.
- A new thread uses your Capy defaults for its machine and who can see it.
- When threads are grouped by captain, a session you start in a captain's group joins that captain's crew.
- Forked sessions can't write to Capy.
- Stop ends the view of a running turn. The thread keeps working in Capy.
- Closing a tab, renaming or deleting a session changes nothing in Capy.

## Contributing

```sh
pnpm verify                      # types, lint and tests against a fake Capy
pnpm look picture.png            # screenshot the real app offscreen with fake threads (macOS)
pnpm test:live                   # read-only checks against real Capy
```

`pnpm test:live` needs a `CAPY_API_KEY` environment variable. It never writes to Capy.

See [AGENTS.md](AGENTS.md) for how the pieces fit and what must not break.
