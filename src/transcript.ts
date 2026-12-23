import type { Entry } from "./capy.ts"

export type Link = {
  id: string
  sessionID: string
  agent: "crew" | "subagent"
  title: string
  at: string
  done: boolean
}

const HIDDEN_OUTPUT = "Capy shares only this summary. Open the thread in Capy for the output."
const LINK_OUTPUT = "Runs in Capy. Open it to read along."

type ToolRow = {
  id: string
  name: string
  input: Record<string, string>
  output: string
  metadata?: Record<string, unknown>
}

export function toolRows(entry: {
  id: string
  tool?: string
  text: string
  calls?: Array<{ tool: string }>
}): Array<ToolRow> {
  if (!entry.text) {
    return (entry.calls ?? []).map(({ tool }, index) => ({
      id: `${entry.id}_${index}`,
      name: tool,
      input: {},
      output: HIDDEN_OUTPUT,
    }))
  }
  const name = entry.tool ?? "tool"
  const key = { bash: "command", execute: "code", read: "path" }[name] ?? "description"

  return [{ id: entry.id, name, input: { [key]: entry.text }, output: HIDDEN_OUTPUT }]
}

export const linkRow = (link: Link, live: boolean): ToolRow => ({
  id: `link_${link.id}`,
  name: "subagent",
  input: {
    agent: link.agent,
    description: link.title,
    prompt: link.title,
    ...(live ? { sessionID: link.sessionID } : {}),
  },
  output: LINK_OUTPUT,
  metadata: { sessionID: link.sessionID, status: link.done ? "completed" : "running" },
})

const RELATIONS: Record<string, string> = { captain: "Captain", parent: "Parent thread", ancestor: "Parent thread" }

export function attachedNote({ attachments }: Entry) {
  const names = (attachments ?? []).map(({ file }) => file.name)

  return names.length ? `\n\n_Attached in Capy: ${names.join(", ")}_` : ""
}

export function userText(entry: Entry, named: boolean, titles: Map<string, string>) {
  const from = entry.sender
    ? (titles.get(entry.sender.id) ?? RELATIONS[entry.sender.relation] ?? "Another thread")
    : named
      ? entry.authorName
      : undefined

  return `${from ? `**${from}:** ` : ""}${entry.text}${attachedNote(entry)}`
}

type Content =
  | { type: "text"; text: string }
  | {
      type: "tool"
      id: string
      name: string
      executed: true
      state: {
        status: "completed"
        input: Record<string, string>
        content: [{ type: "text"; text: string }]
        metadata?: Record<string, unknown>
      }
      time: { created: number; completed: number }
    }

export type ImportedMessage =
  | { id: string; type: "user"; time: { created: number }; text: string; metadata: { capy: { entryId: string } } }
  | {
      id: string
      type: "assistant"
      agent: string
      model: { id: string; providerID: string }
      time: { created: number; completed: number }
      finish: "stop"
      content: Array<Content>
    }

export function toMessages(input: {
  owner: string
  entries: Array<Entry>
  links: Array<Link>
  model: { id: string; providerID: string }
  titles: Map<string, string>
  note?: string
}): Array<ImportedMessage> {
  const { owner, entries, model, titles, note } = input
  const authors = new Set(
    entries.flatMap((entry) => (entry.source === "user" && entry.authorName ? [entry.authorName] : [])),
  )
  const messages: Array<ImportedMessage> = []

  const reply = (id: string, at: number) => {
    const previous = messages.at(-1)

    if (previous?.type === "assistant") {
      previous.time.completed = at

      return previous
    }

    const made = {
      id: `msg_${owner}_reply_${id}`,
      type: "assistant" as const,
      agent: "build",
      model: { ...model },
      time: { created: at, completed: at },
      finish: "stop" as const,
      content: [] as Array<Content>,
    }

    messages.push(made)

    return made
  }

  const addRow = (row: ToolRow, at: number) =>
    reply(row.id, at).content.push({
      type: "tool",
      id: row.id,
      name: row.name,
      executed: true,
      state: {
        status: "completed",
        input: row.input,
        content: [{ type: "text", text: row.output }],
        ...(row.metadata ? { metadata: row.metadata } : {}),
      },
      time: { created: at, completed: at },
    })

  const links = [...input.links].sort((a, b) => a.at.localeCompare(b.at))

  const addLinks = (before?: string) => {
    while (links[0] && (!before || links[0].at < before)) {
      const link = links.shift()!
      addRow(linkRow(link, false), Date.parse(link.at))
    }
  }

  for (const entry of entries) {
    addLinks(entry.createdAt)
    const at = Date.parse(entry.createdAt)

    if (entry.source === "user") {
      messages.push({
        id: `msg_${owner}_${entry.id}`,
        type: "user",
        time: { created: at },
        text: userText(entry, authors.size > 1, titles),
        metadata: { capy: { entryId: entry.id } },
      })
    }
    if (entry.source === "tool") {
      for (const row of toolRows(entry)) addRow(row, at)
    }
    if (entry.source === "assistant") {
      const message = reply(entry.id, at)
      message.content.push({ type: "text", text: `${entry.text}${attachedNote(entry)}` })

      if (entry.model) {
        message.model.id = entry.model
      }
    }
  }

  addLinks()

  if (note) {
    reply("note", Date.parse(entries.at(-1)?.createdAt ?? "") || Date.now()).content.push({ type: "text", text: note })
  }
  return messages
}
