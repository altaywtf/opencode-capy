import type { Choice, Client, Entry, Source, Subagent } from "./capy.ts"
import type { RuntimeEvent } from "./runtime.ts"
import type { Follow, Position } from "./state.ts"
import { sessionIDOf } from "./sessions.ts"
import { type Link, linkRow, toolRows, userText } from "./transcript.ts"

export type Outgoing = { text: string; clientKey: string }

export type Turn =
  | { kind: "start"; sessionID: string; messages: Array<Outgoing>; choice: Choice }
  | { kind: "send"; source: Source; messages: Array<Outgoing>; choice: Choice }
  | { kind: "follow"; source: Source; follow: Follow }
  | { kind: "nothing"; source: Source }

export type Host = {
  client(source: Source): Promise<Client>
  start(sessionID: string, message: Outgoing, choice: Choice): Promise<Source>
  moved(source: Source, position: Position): Promise<void>
  titles: Map<string, string>
  following: Set<string>
  links: Links
}

export type Links = {
  waiting(sourceId: string): Array<Link>
  claim(sourceId: string, linkId: string): Promise<boolean>
}

const JUST_NOW_MS = 5 * 60_000

export async function* runTurn(host: Host, turn: Turn, signal?: AbortSignal): AsyncGenerator<RuntimeEvent> {
  if (turn.kind === "nothing") {
    return
  }
  const source = turn.kind === "start" ? await host.start(turn.sessionID, turn.messages[0], turn.choice) : turn.source
  let opening = turn.kind === "start" ? turn.messages[0].text.trim() : undefined
  const client = await host.client(source)
  const known = new Set(turn.kind === "follow" ? turn.follow.known : [])
  const own = new Set("messages" in turn ? turn.messages.map((message) => message.clientKey) : [])
  const drafts = new Map<string, string>()
  const calls = new Set<string>()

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
      const rest = complete ? entry.text.slice(draft.length) : entry.text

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

  host.following.add(source.id)

  try {
    let after = turn.kind === "follow" ? turn.follow.after : undefined

    if (turn.kind === "start") {
      for (const message of turn.messages.slice(1)) {
        await client.send(source.id, message, signal)
      }
    }

    if (turn.kind === "send") {
      const { lastModelId } = await client.thread(source.id)
      const changed = turn.choice.modelId !== lastModelId || turn.choice.reasoningMode

      for (const message of turn.messages) {
        after = (await client.send(source.id, { ...message, ...(changed ? { model: turn.choice } : {}) }, signal)).id
      }
    }

    let position: Position = { after, known: [...known] }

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
        position = { after: frame.id, known: [] }
      }
      yield* commit(frame.data as Entry)
    }

    yield* missed()

    if (source.kind === "thread") {
      for (const subagent of await client.subagents(source.id))
        if (subagent.status !== "draft" && !subagent.archived) yield* linkChild(subagent)
    }
    await host.moved(source, position)
  } finally {
    host.following.delete(source.id)
  }
}
