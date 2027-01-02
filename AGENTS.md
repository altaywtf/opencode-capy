# AGENTS.md

## How it fits

- Keep imports and tabs in [desktop sync](gui/sync.ts). Server plugins can't import sessions.
- [The mirror](src/mirror.ts) chooses import, replace, move, append or no change. `arrange` uses the last sync
  to apply settings locally. Use [one client per organization ID](src/orgs.ts).
- [The provider](src/provider.ts) sends, follows and stops turns. Keep [the model adapter](src/runtime.ts) independent
  of Capy. [Question replies](src/asks.ts) go through the prompt path.
- [Check](src/abilities.ts) discovers project skills and MCP servers. [Tool registration](src/tools.ts) offers Capy
  skills and hides local skills and MCP servers in Capy folders.

## Must not break

- Only a person may cause a write to Capy: a prompt or an answer they typed, their Stop, or their press on Check. Prompts
  come from a thread's own session or a new session in a Capy folder. Forks, subagents, synced messages, retries, reloads
  and shutdowns never write.
- Send only the text a person typed and the files they attached. A picked skill goes as `$name`, never as its contents.
- Keep Check threads private and out of OpenCode. Always attempt archival, even on failure. Log archival errors.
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
| Rows, groups, tabs or settings | `pnpm look picture.png`, then open the picture                            |
| Capy requests or responses     | `pnpm test:live`, and `pnpm test:live:write` for a changed write          |

Ask before the first [live check](README.md#contributing) on each key. Tests act as its owner and writes can cost
credits. Keep [the gate](test/support/gated-capy.ts): GET only for reads; the write test may also upload files,
create private threads and modify only its own threads. Archive them on cleanup.

## Delivery

Push to `main`. [Install](README.md#install) separately with `pnpm install:app`.
