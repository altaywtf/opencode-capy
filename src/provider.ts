import { setTimeout as sleep } from "node:timers/promises"
import type { Choice, Client, Entry, Source, Subagent, Upload } from "./capy.ts"
import type { RuntimeEvent } from "./runtime.ts"
import type { Follow, Position } from "./state.ts"
import { sessionIDOf } from "./sessions.ts"
import { attachedNote, type Link, linkRow, toolRows, userText } from "./transcript.ts"

export type Outgoing = { text: string; clientKey: string; files: Array<Upload> }

export type Turn =
  | { kind: "start"; sessionID: string; messages: Array<Outgoing>; choice: Choice }
  | { kind: "send"; source: Source; messages: Array<Outgoing>; choice: Choice }
  | { kind: "follow"; source: Source; follow: Follow }
  | { kind: "nothing"; source: Source }

export type Host = {
  client(source: Source): Promise<Client>
  start(sessionID: string, message: Outgoing, choice: Choice): Promise<Source>
  moved(source: Source, position: Position): Promise<string | undefined>
  titles: Map<string, string>
  runs: Map<string, Run>
  keep(source: Source, position: Position): Promise<void>
  links: Links
}

export type Run = {
  source: Promise<Source>
  sent: Array<Promise<string>>
  position: Position
  stop: AbortController
  halted?: Promise<unknown>
}

export type Links = {
  waiting(sourceId: string): Array<Link>
  claim(sourceId: string, linkId: string): Promise<boolean>
}

const JUST_NOW_MS = 5 * 60_000
const PICKUP_MS = 5 * 60_000
const PICKUP_POLL_MS = 1000

export async function* runTurn(host: Host, turn: Turn): AsyncGenerator<RuntimeEvent> {
  if (turn.kind === "nothing") {
    return
  }
  const sessionID = turn.kind === "start" ? turn.sessionID : sessionIDOf(turn.source.id)
  const earlier = host.runs.get(sessionID)?.halted
  const stop = new AbortController()

  const open = async () => {
    await earlier
    stop.signal.throwIfAborted()

    return turn.kind === "start" ? host.start(sessionID, turn.messages[0], turn.choice) : turn.source
  }
  const { after, known = [] }: Partial<Position> = turn.kind === "follow" ? turn.follow : {}
  const run: Run = { source: open(), sent: [], position: { after, known }, stop }

  if (turn.kind !== "follow" || !turn.follow.until) {
    host.runs.set(sessionID, run)
  }
  try {
    yield* eventsOf(host, turn, await run.source, run)
  } catch (cause) {
    if (stop.signal.aborted) {
      return
    }
    forget(host, sessionID, run)
    throw cause
  }
  if (!stop.signal.aborted) {
    forget(host, sessionID, run)
  }
}

function forget(host: Host, sessionID: string, run: Run) {
  if (host.runs.get(sessionID) === run) {
    host.runs.delete(sessionID)
  }
}

export async function stopRun(host: Host, sessionID: string) {
  const run = host.runs.get(sessionID)

  if (!run || run.stop.signal.aborted) {
    return
  }
  const isCurrent = () => host.runs.get(sessionID) === run
  run.stop.abort()

  const halting = run.source.then(
    (source) => halt(host, source, run, isCurrent),
    () => undefined,
  )
  run.halted = halting.catch(() => {})

  try {
    const windDown = await halting
    await windDown?.()
  } finally {
    forget(host, sessionID, run)
  }
}

async function halt(host: Host, source: Source, run: Run, isCurrent: () => boolean) {
  const client = await host.client(source)

  const windDown = async () => {
    for await (const _ of client.followRun(source, run.position.after)) {
      if (!isCurrent()) {
        return
      }
    }
  }

  if (source.kind === "subagent") {
    await host.keep(source, run.position)

    return windDown
  }
  const sends = await Promise.allSettled(run.sent)
  const sent = sends.flatMap((send) => (send.status === "fulfilled" ? [send.value] : []))
  const cancelled = await Promise.all(sent.map((id) => client.cancel(source.id, id)))
  const nothingRan = sent.length > 0 && cancelled.every(Boolean)
  const giveUpAt = Date.now() + PICKUP_MS
  let thread = await client.thread(source.id)

  while (!nothingRan && thread.queuedAt && thread.status !== "working" && Date.now() < giveUpAt) {
    if (!isCurrent()) {
      return
    }
    await sleep(PICKUP_POLL_MS, undefined, { ref: false })
    thread = await client.thread(source.id)
  }
  if (!nothingRan || thread.status === "working") {
    await client.interrupt(source.id)
  }
  if (!run.position.after) {
    const [opening] = await client.since(source)
    run.position = { after: opening?.id, known: [] }
  }
  await host.keep(source, run.position)

  return windDown
}

async function* eventsOf(
  host: Host,
  turn: Exclude<Turn, { kind: "nothing" }>,
  source: Source,
  run: Run,
): AsyncGenerator<RuntimeEvent> {
  const { signal } = run.stop
  let opening = turn.kind === "start" ? turn.messages[0].text.trim() : undefined
  const client = await host.client(source)
  const known = new Set(turn.kind === "follow" ? turn.follow.known : [])
  const own = new Set("messages" in turn ? turn.messages.map((message) => message.clientKey) : [])
  const drafts = new Map<string, string>()
  const calls = new Set<string>()

  const send = async ({ files, ...message }: Outgoing, model?: Choice) => {
    const uploaded = files.length ? await client.upload(files, signal) : undefined
    const extra = { ...(uploaded ? { files: uploaded } : {}), ...(model ? { model } : {}) }
    signal.throwIfAborted()
    const sending = client.send(source.id, { ...message, ...extra }).then(({ id }) => id)
    run.sent.push(sending)
    const after = await sending
    run.position = { after, known: [] }
  }

  async function* link(target: Link): AsyncGenerator<RuntimeEvent> {
    if (!(await host.links.claim(source.id, target.id))) {
      return
    }
    const row = linkRow(target, true)
    yield { type: "tool-start", id: row.id, name: row.name, input: row.input }
    yield { type: "tool-end", id: row.id, name: row.name, output: row.output }
  }

  async function* linkChild(subagent: Subagent): AsyncGenerator<RuntimeEvent> {
    if (subagent.parentId !== source.id) {
      return
    }
    yield* link({
      id: subagent.id,
      sessionID: sessionIDOf(subagent.id),
      agent: "subagent",
      title: subagent.title ?? `Subagent ${subagent.subagentPath}`,
      at: subagent.createdAt,
      done: false,
    })
  }

  async function* missed(before?: string): AsyncGenerator<RuntimeEvent> {
    for (const target of host.links.waiting(source.id)) {
      if (!before || target.at < before) yield* link(target)
    }
  }

  async function* commit(entry: Entry): AsyncGenerator<RuntimeEvent> {
    if (known.has(entry.id)) {
      return
    }
    yield* missed(entry.createdAt)

    if (entry.source === "user" && entry.text.trim() === opening) {
      opening = undefined

      return
    }

    if (entry.source === "user" && !(entry.clientKey && own.has(entry.clientKey))) {
      const quoted = userText(entry, true, host.titles)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")
      yield { type: "text", id: entry.id, text: quoted }
      yield { type: "text-end", id: entry.id }
    }

    if (entry.source === "tool") {
      for (const row of toolRows(entry)) {
        if (!calls.has(row.id)) yield { type: "tool-start", id: row.id, name: row.name, input: row.input }
        yield { type: "tool-end", id: row.id, name: row.name, output: row.output }
      }
    }
    if (entry.source === "assistant") {
      const id = entry.callId ?? entry.id
      const draft = (drafts.get(id) ?? "").trimEnd()
      const complete = entry.text.startsWith(draft)
      const attached = attachedNote(entry)
      const rest = `${complete ? entry.text.slice(draft.length) : entry.text}${attached}`

      if (!complete) {
        yield { type: "text-end", id }
      }
      if (rest.trim()) {
        yield { type: "text", id: complete ? id : `${id}_full`, text: rest }
      }
      yield { type: "text-end", id: complete ? id : `${id}_full` }
    }

    if (source.kind === "thread" && entry.calls?.some((call) => call.tool === "thread_create")) {
      for (const thread of await client.crew(source.id).catch(() => []))
        if (Math.abs(Date.parse(thread.createdAt) - Date.parse(entry.createdAt)) < JUST_NOW_MS)
          yield* link({
            id: thread.id,
            sessionID: sessionIDOf(thread.id),
            agent: "crew",
            title: thread.title ?? "New crew thread",
            at: thread.createdAt,
            done: false,
          })
    }
  }

  if (turn.kind === "follow" && turn.follow.until) {
    for (const entry of await client.since(source, turn.follow.after)) {
      if (entry.id === turn.follow.until) {
        return
      }
      yield* commit(entry)
    }

    return
  }

  if (turn.kind === "start") {
    for (const message of turn.messages.slice(1)) {
      await send(message)
    }
  }

  if (turn.kind === "send") {
    const { lastModelId } = await client.thread(source.id)
    const changed = turn.choice.modelId !== lastModelId || turn.choice.reasoningMode

    for (const message of turn.messages) {
      await send(message, changed ? turn.choice : undefined)
    }
  }

  const after = turn.kind === "start" ? undefined : run.position.after

  for await (const frame of client.followRun(source, after, signal)) {
    if (frame.event === "tool_call") {
      const call = frame.data as { callId: string; name: string; text: string }

      if (known.has(call.callId) || calls.has(call.callId) || !call.text) {
        continue
      }
      for (const row of toolRows({ id: call.callId, tool: call.name, text: call.text })) {
        calls.add(row.id)
        yield { type: "tool-start", id: row.id, name: row.name, input: row.input }
      }
    }

    if (frame.event === "assistant") {
      const piece = frame.data as { callId: string; text: string }
      drafts.set(piece.callId, (drafts.get(piece.callId) ?? "") + piece.text)
      yield { type: "text", id: piece.callId, text: piece.text }
    }

    if (frame.event === "subagent") {
      const change = frame.data as { subagentId: string; status: Subagent["status"] }

      if (change.status === "draft") {
        continue
      }
      yield* linkChild(await client.subagent(change.subagentId))
    }

    if (frame.event !== "transcript") {
      continue
    }
    if (frame.id) {
      run.position = { after: frame.id, known: [] }
    }
    yield* commit(frame.data as Entry)
  }

  yield* missed()

  if (source.kind === "thread") {
    for (const subagent of await client.subagents(source.id))
      if (subagent.status !== "draft" && !subagent.archived) yield* linkChild(subagent)
  }
  const note = await host.moved(source, run.position)

  if (note) {
    yield { type: "text", id: `${source.id}_note`, text: note }
    yield { type: "text-end", id: `${source.id}_note` }
  }
}
