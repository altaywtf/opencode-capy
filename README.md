# opencode-capy

Work with [Capy](https://capy.ai) threads inside the [OpenCode](https://opencode.ai) desktop app. Each thread is a
normal OpenCode session, and Capy does the work.

- Threads you're in, your captains' crew and their subagents appear under their Capy project.
- Messages you send go to the Capy thread. What others write there shows up in the session.
- You can pick any Capy model and effort for the next message.
- A thread opens as a background tab when it's unread, needs you or is working.

## Install

You need the OpenCode desktop app 2.6.7 and a Capy API key from **Settings → API** in Capy.

```sh
pnpm install --frozen-lockfile
pnpm install:app
```

In OpenCode, run `/connect`, choose **Capy** and paste the key. Threads appear within 30 seconds. To sync now, run
**Capy: Sync threads** from the command palette.

## Limits

- Threads sync only while the desktop app is open.
- Subagents are read-only.
- You can't send attachments or start new Capy threads from OpenCode.
- Stop ends the view of a running turn. The thread keeps working in Capy.
- Closing a tab, renaming or deleting a session changes nothing in Capy.

## Contributing

```sh
pnpm verify                      # types, lint and tests against a fake Capy
pnpm look picture.png            # screenshot the real app offscreen with fake threads (macOS)
pnpm test:live                   # read-only checks against real Capy
```

`pnpm test:live` needs `CAPY_API_KEY`. Supply it only to that command, for example
`fnox -c ~/.config/fnox/opencode-capy.toml exec -- pnpm test:live`.

See [AGENTS.md](AGENTS.md) for how the pieces fit and what must not break.
