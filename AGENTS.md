# AGENTS.md

An OpenCode plugin that mirrors Capy threads as native sessions. [README](README.md) covers setup and commands.

## How it fits

- [`gui/`](gui) runs in the desktop app. [`sync.ts`](gui/sync.ts) asks the server half what changed, imports sessions and
  opens tabs. Server plugins can't import sessions, so this loop has to live here.
- [`src/mirror.ts`](src/mirror.ts) decides what each thread needs: import, replace, move, append or nothing.
  `arrange` applies a settings change from what the last sync learned, without asking Capy.
- [`src/orgs.ts`](src/orgs.ts) turns each connected key into an organization with its own client.
- [`src/provider.ts`](src/provider.ts) runs one turn: it sends to Capy, or follows what happened there. It also stops a
  turn.
- [`src/asks.ts`](src/asks.ts) shows a question from Capy as an OpenCode question and sends the answer as a prompt.
- [`src/abilities.ts`](src/abilities.ts) asks Capy which skills and MCP servers a project has.
  [`src/tools.ts`](src/tools.ts) offers those skills in Capy folders and hides this computer's own.
- [`src/runtime.ts`](src/runtime.ts) adapts any agent runtime to an OpenCode model. It knows nothing about Capy.

## Must not break

- Only a person may cause a write to Capy: a prompt or an answer they typed, their Stop, or their press on Check. Prompts
  come from a thread's own session or a new session in a Capy folder. Forks, subagents, synced messages, retries, reloads
  and shutdowns never write.
- Send only the text a person typed and the files they attached. A picked skill goes as `$name`, never as its contents.
- A check runs in a private thread that never appears in OpenCode and gets archived, also when it fails.
- A question a person answered or dismissed stays closed until Capy asks again.
- A first message starts one thread, however often it's retried. `requestId` is the message's id.
- A message goes only to the organization its thread came from. If that key is gone, fail; never try another one.
- Restore only the sessions the settings archived. Leave the ones a person archived alone.
- Deleting a session deletes its children. Replace a session only when it has none or they get imported again.
- Never move, replace or reload the session on screen.
- A settings change never waits for Capy, and an older sync never undoes it.
- A message that failed or was stopped stays that way. The next message must not send it again.
- Stop must cancel a message Capy hasn't picked up. Capy ignores an interrupt for it and answers it later.
- After Stop, a session stays untouched until Capy's run ends or the person writes again.
- A session belongs to a Capy thread only if `sessionIDOf` its Capy id returns that session. Forks copy the metadata.
  [`src/sessions.ts`](src/sessions.ts) remembers the sessions that started a thread; every other one is `ses_<capy id>`.

## Relies on OpenCode internals

Check these first when an OpenCode update breaks something. Pin `@opencode/cli` and `@opencode/plugin` to the app's version.

- `POST /api/experimental/session/import`, its `export` counterpart and the experimental GUI plugin API.
- An `APICallError` with a status code. Without one, OpenCode retries every failed send about ten times.
- OpenCode keeps a model object for as long as its server runs, even when the plugin reloads. `settings.loaded` makes every
  load a new model; without it, an update keeps sending through the old code.
- Provider options are copied as JSON on their way to the model, so a turn carries attachments as base64.
- OpenCode gives a turn no abort signal. Stop arrives as a `session.execution.interrupted` event with the reason `user`.
- An empty reply makes OpenCode ask again twice, so a blocked thread must say why it's blocked.
- The `codemodeAgent` metadata, which stops finished subagents from waking their parent.
- Provider `sourceConnection` hides models unless that connection is the active one, so it stays unset. Setting it would
  break every organization but one.
- The names and input of `subagent`, `bash` and `read` rows, which decide how a tool call looks.

## Proof

| Change                         | Check                                                                     |
| ------------------------------ | ------------------------------------------------------------------------- |
| Anything                       | `pnpm verify`. For a new guarantee, break the code and see the test fail. |
| Rows, groups, tabs or settings | `pnpm look`, then open the picture                                        |
| Capy requests or responses     | `pnpm test:live`, and `pnpm test:live:write` for a changed write          |

Both live checks run behind [`gated-capy.ts`](test/support/gated-capy.ts), which blocks every write except to threads the
check itself started. Those are private and get archived. They act as the key's owner and can cost credits, so ask before
the first run on a key.

## Delivery

Push to `main`. `pnpm install:app` installs the committed version into the running app.
