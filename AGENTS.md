# AGENTS.md

An OpenCode plugin that mirrors Capy threads as native sessions. [README](README.md) covers setup and commands.

## How it fits

- [`gui/`](gui) runs in the desktop app. [`sync.ts`](gui/sync.ts) asks the server half what changed, imports sessions and
  opens tabs. Server plugins can't import sessions, so this loop has to live here.
- [`src/mirror.ts`](src/mirror.ts) decides what each thread needs: import, replace, append or nothing.
- [`src/provider.ts`](src/provider.ts) runs one turn: it sends to Capy, or follows what happened there.
- [`src/runtime.ts`](src/runtime.ts) adapts any agent runtime to an OpenCode model. It knows nothing about Capy.

## Must not break

- Only a prompt a person typed in a thread's own session may post to Capy. Forks, subagents, synced messages and retries
  never post.
- Deleting a session deletes its children. Replace a session only when it has none or they get imported again.
- Never move, replace or reload the session on screen.
- A session belongs to a Capy thread only if its id is `ses_<capy id>`. Forks copy the metadata.

## Relies on OpenCode internals

Check these first when an OpenCode update breaks something. Pin `@opencode/cli` and `@opencode/plugin` to the app's version.

- `POST /api/experimental/session/import` and the experimental GUI plugin API.
- The `codemodeAgent` metadata, which stops finished subagents from waking their parent.
- The names and input of `subagent`, `bash` and `read` rows, which decide how a tool call looks.

## Proof

| Change                         | Check                                                                     |
| ------------------------------ | ------------------------------------------------------------------------- |
| Anything                       | `pnpm verify`. For a new guarantee, break the code and see the test fail. |
| Rows, groups, tabs or settings | `pnpm look`, then open the picture                                        |
| Capy requests or responses     | `pnpm test:live`                                                          |

The live harness blocks every write to Capy. Sending a real message posts as the key's owner and can cost credits, so ask first.

## Delivery

Push to `main`. `pnpm install:app` installs the committed version into the running app.
