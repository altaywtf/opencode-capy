export type Source = { kind: "thread" | "subagent"; id: string }

export type Thread = {
  id: string
  projectId: string | null
  title: string | null
  status: "working" | "waiting" | "idle" | "failed" | "archived"
  lastModelId: string | null
  archived: boolean
  member: boolean
  hasUnreads: boolean
  needsYou?: boolean
  ask?: { key: string; kind: string; text: string | null } | null
  lastActivityAt: string | null
  queuedAt?: string | null
  createdAt: string
  updatedAt: string
  captain: { jamId: string; name: string } | null
  crewCount: number | null
}

export type Subagent = {
  id: string
  threadId: string
  parentId: string
  subagentPath: string
  title: string | null
  status: "draft" | "working" | "waiting" | "idle" | "done" | "failed"
  archived: boolean
  lastActivityAt: string | null
  createdAt: string
  updatedAt: string
}

export type CapyModel = { id: string; name: string; reasoningModes?: Array<string> }

export type Catalog = { items: Array<CapyModel>; default: { modelId: string } }

export type Choice = { modelId: string; reasoningMode?: string }

export type NewThread = {
  requestId: string
  message: string
  model: Choice
  projectId?: string
  captainId?: string
  title?: string
  machineSize?: "small"
  visibility?: "private"
}

export type Upload = { name: string; mediaType: string; base64: string }

export type Balance = { remainingDollars: number | null; resetsAt: string | null }

export type Entry = {
  id: string
  source: "user" | "assistant" | "tool"
  tool?: string
  calls?: Array<{ tool: string }>
  text: string
  authorName?: string
  sender?: { id: string; relation: string }
  clientKey?: string
  callId?: string
  model?: string
  attachments?: Array<{ file: { name: string } }> | null
  createdAt: string
}

export type Frame = { event: string; id?: string; data: Record<string, unknown> }

type Page<T> = { items: Array<T>; cursor: string | null }

const NEWEST = "7ZZZZZZZZZZZZZZZZZZZZZZZZZ"
const MAX_RECONNECTS = 5
const MAX_PAGES = 4

export class CapyError extends Error {
  readonly status: number

  constructor(status: number, tag: string, name: string) {
    super(
      status === 401
        ? `Capy rejected the API key “${name}”. Connect it again with /connect.`
        : `Capy answered ${status} ${tag}`,
    )
    this.status = status
  }
}

export type Client = ReturnType<typeof createClient>

function notSent(cause: unknown): never {
  if (cause instanceof CapyError && cause.status < 500) {
    cause.message = `Your message was not sent. ${cause.message}`
  }
  throw cause
}

const pathOf = (source: Source) => `/${source.kind}s/${source.id}`

export function createClient(input: { key: string; name: string; baseURL: string }) {
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${input.baseURL}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${input.key}`, "content-type": "application/json", ...init.headers },
    })

    if (response.ok) {
      return response
    }
    const body = await response.json().catch(() => ({}))
    throw new CapyError(response.status, typeof body?._tag === "string" ? body._tag : "unknown error", input.name)
  }

  const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await request(path, init)).json()

  const since = async (source: Source, after?: string) => {
    const entries: Array<Entry> = []
    let cursor: string | null | undefined = after

    do {
      const from: string = cursor ? `&after=${cursor}` : ""
      const page: Page<Entry> = await json(`${pathOf(source)}/messages?limit=200${from}`)
      entries.push(...page.items)
      cursor = page.items.length ? page.cursor : null
    } while (cursor)

    return entries
  }

  return {
    since,
    organization: () =>
      json<{ organization: { id: string; name: string } }>("/usage/balance").then(({ organization }) => organization),
    balance: () => json<Balance>("/usage/balance"),
    models: () => json<Catalog>("/models"),
    projects: () => json<{ items: Array<{ id: string; name: string }> }>("/projects").then((page) => page.items),
    thread: (threadId: string) => json<Thread>(`/threads/${threadId}`),
    subagent: (subagentId: string) => json<Subagent>(`/subagents/${subagentId}`),
    crew: (captainId: string) =>
      json<{ items: Array<Thread> }>(`/captains/${captainId}/crew`).then((page) => page.items),

    async threads(limit: number, choose: (listed: Array<Thread>) => Array<Thread>) {
      const listed: Array<Thread> = []
      let cursor: string | null = null

      for (let page = 0; page < MAX_PAGES; page++) {
        const from: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
        const result: Page<Thread> = await json(`/threads?limit=50${from}`)
        listed.push(...result.items)
        cursor = result.cursor

        if (!cursor || choose(listed).length >= limit) {
          break
        }
      }

      return { listed, chosen: choose(listed).slice(0, limit) }
    },

    async subagents(threadId: string) {
      const found: Array<Subagent> = []
      let cursor: string | null = null

      do {
        const from: string = cursor ? `&after=${cursor}` : ""
        const page: Page<Subagent> = await json(`/threads/${threadId}/subagents?limit=200${from}`)
        found.push(...page.items)
        cursor = page.items.length ? page.cursor : null
      } while (cursor)

      return found
    },

    async latest(source: Source, target: number) {
      if (source.kind === "subagent") {
        return (await since(source)).slice(-target)
      }
      let entries: Array<Entry> = []
      let before: string | null = NEWEST

      while (before && entries.length < target) {
        const page: { items: Array<Entry>; beforeCursor: string | null } = await json(
          `${pathOf(source)}/messages?limit=200&before=${before}`,
        )

        entries = [...page.items, ...entries]
        before = page.beforeCursor
      }

      return entries
    },

    async upload(uploads: Array<Upload>, signal?: AbortSignal) {
      const files = uploads.map(({ base64, ...file }) => ({
        ...file,
        bytes: Uint8Array.from(Buffer.from(base64, "base64")),
      }))

      const { targets } = await json<{ targets: Array<{ fileId: string; url: string }> }>("/files", {
        method: "POST",
        body: JSON.stringify({
          files: files.map(({ name, mediaType, bytes }) => ({ name, mediaType, sizeBytes: bytes.length })),
        }),
        signal,
      }).catch(notSent)

      return Promise.all(
        files.map(async ({ name, mediaType, bytes }, index) => {
          const { fileId, url } = targets[index]
          const headers = { "content-type": mediaType }
          const { ok, status } = await fetch(url, { method: "PUT", headers, body: bytes, signal })

          if (!ok) {
            notSent(new CapyError(status, `when uploading ${name}`, input.name))
          }
          return { fileId, name }
        }),
      )
    },

    send: (
      threadId: string,
      message: { text: string; clientKey: string; model?: Choice; files?: Array<{ fileId: string; name: string }> },
      signal?: AbortSignal,
    ) =>
      json<{ id: string; deduped: boolean }>(`/threads/${threadId}/message`, {
        method: "POST",
        body: JSON.stringify({ ...message, delivery: "steer" }),
        signal,
      }).catch(notSent),

    cancel: (threadId: string, messageId: string) =>
      json<{ outcome: "cancelled" | "tooLate" }>(`/threads/${threadId}/messages/${messageId}/cancel`, {
        method: "POST",
      }).then(({ outcome }) => outcome === "cancelled"),

    interrupt: (threadId: string) => json<{ id: string }>(`/threads/${threadId}/interrupt`, { method: "POST" }),
    archive: (threadId: string) => json<unknown>(`/threads/${threadId}/archive`, { method: "POST" }),

    create: (thread: NewThread) =>
      json<Thread>("/threads", { method: "POST", body: JSON.stringify(thread) }).catch(notSent),

    async *followRun(source: Source, after: string | undefined, signal?: AbortSignal): AsyncGenerator<Frame> {
      let cursor = after
      const frames = source.kind === "thread" ? "&frames=subagent" : ""

      for (let attempt = 0; attempt <= MAX_RECONNECTS; attempt++) {
        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, 2000))
        }
        signal?.throwIfAborted()

        const response = await request(`${pathOf(source)}/stream?until=run${frames}`, {
          headers: { accept: "text/event-stream", ...(cursor ? { "last-event-id": cursor } : {}) },
          signal,
        })

        if (!response.body) {
          throw new Error("Capy opened a stream without a body")
        }
        try {
          for await (const frame of parseFrames(response.body)) {
            if (frame.id) {
              cursor = frame.id
              attempt = 0
            }

            if (frame.event === "error") {
              throw new CapyError(0, String(frame.data.message ?? frame.data.code), input.name)
            }
            yield frame

            if (frame.event === "done") {
              return
            }
          }
        } catch (cause) {
          if (signal?.aborted || cause instanceof CapyError) {
            throw cause
          }
        }
      }

      throw new Error("Lost the Capy stream. The thread keeps running in Capy.")
    },
  }
}

export async function* parseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<Frame> {
  const decoder = new TextDecoder()
  let buffer = ""

  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true })
    const blocks = buffer.split(/\r?\n\r?\n/)
    buffer = blocks.pop() ?? ""

    for (const block of blocks) {
      const fields = new Map<string, string>()

      for (const line of block.split(/\r?\n/)) {
        const at = line.indexOf(":")

        if (at > 0) {
          fields.set(line.slice(0, at), line.slice(at + 1).trimStart())
        }
      }

      const event = fields.get("event")
      const data = fields.get("data")

      if (event && data) {
        yield { event, id: fields.get("id"), data: JSON.parse(data) }
      }
    }
  }
}
