import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { setImmediate as tick } from "node:timers/promises"
import type { Entry, Frame, Subagent, Thread } from "../../src/capy.ts"

type Info = Thread & Partial<Omit<Subagent, keyof Thread>>

type Post = {
  threadId: string
  text: string
  model?: { modelId: string; reasoningMode?: string }
  files?: Array<{ fileId: string; name: string }>
}

type Listener = (frame: Frame) => void

type FakeThread = {
  info: Info
  entries: Array<{ cursor: string; item: Entry }>
  subagents: Array<FakeThread>
  partial: Array<Frame>
  listeners: Set<Listener>
  keys: Map<string, string>
  running: boolean
  stopped: boolean
  windingDown: boolean
  queue: Array<Queued>
  looks: number
}

type Queued = { cursor: string; pickUp: () => void }

type Extra = { spawn?: string; dispatch?: string; author?: string; model?: string; hideDrafts?: boolean }

export type Run = { step(count?: number): void; finish(): void }

export const OPUS = "anthropic/claude-opus-5-6"
export const TERRA = "openai/gpt-6.1-terra"

const MODELS = {
  items: [
    { id: OPUS, name: "Claude Opus 5.6", reasoningModes: ["low", "medium", "high"] },
    { id: TERRA, name: "GPT-6.1 Terra", reasoningModes: ["none", "low", "high"] },
    { id: "tencent/hy4", name: "Hy4", reasoningModes: ["none"] },
  ],
  default: { modelId: OPUS },
}

type Created = {
  requestId: string
  message: string
  model: { modelId: string; reasoningMode?: string }
  projectId?: string
  captainId?: string
  title?: string
  visibility?: string
}

export class FakeCapy {
  readonly key: string
  readonly org: string
  readonly projects: Map<string, string>
  models: typeof MODELS = MODELS
  scoped = false
  readonly interrupted: Array<string> = []
  readonly uploads = new Map<string, { name: string; mediaType: string; bytes?: Buffer }>()
  balance: number | null = null
  abilities: string | undefined
  held = false
  #queueing = false
  #slowStop: Promise<void> | undefined
  stalled = 0
  loseNext: "create" | "stream" | undefined
  #holding: Promise<void> | undefined
  readonly created: Array<Created> = []
  readonly refused = new Set<string>()
  #gate: Promise<void> | undefined
  readonly threads = new Map<string, FakeThread>()
  readonly posts: Array<Post> = []
  #clock = Date.parse("2026-12-23T10:00:00Z")
  #counter = 1

  constructor(key: string, org: string, projects: Array<string>) {
    this.key = key
    this.org = org
    this.projects = new Map(projects.map((name) => [`project_${org}_${name}`, name]))
  }

  stall() {
    let open: (() => void) | undefined
    this.#gate = new Promise((resolve) => {
      open = resolve
    })

    return () => {
      this.#gate = undefined
      this.stalled = 0
      open?.()
    }
  }

  holdCreates() {
    let open: (() => void) | undefined
    this.#holding = new Promise((resolve) => {
      open = resolve
    })

    return () => {
      this.#holding = undefined
      open?.()
    }
  }

  holdQueue() {
    this.#queueing = true

    return () => {
      this.#queueing = false
      this.threads.forEach((thread) => this.#pickUp(thread))
    }
  }

  holdStops() {
    let open: (() => void) | undefined
    this.#slowStop = new Promise((resolve) => {
      open = resolve
    })

    return () => {
      this.#slowStop = undefined
      open?.()
    }
  }

  #enqueue(thread: FakeThread, queued: Queued) {
    thread.queue.push(queued)
    thread.info.queuedAt = this.#now()
    this.#pickUp(thread)
  }

  #pickUp(thread: FakeThread) {
    if (this.#queueing || thread.windingDown) {
      return
    }
    thread.info.queuedAt = null
    thread.queue.splice(0).forEach(({ pickUp }) => pickUp())
  }

  #now = () => new Date((this.#clock += 1000)).toISOString()

  get(id: string) {
    const thread = this.threads.get(id)

    if (!thread) {
      throw new Error(`The fake Capy has no ${id}`)
    }
    return thread
  }

  add(id: string, title: string, extra: Partial<Info> = {}) {
    const thread: FakeThread = {
      info: {
        id,
        projectId: [...this.projects.keys()][0],
        title,
        status: "idle",
        archived: false,
        member: true,
        hasUnreads: false,
        needsYou: false,
        lastModelId: OPUS,
        lastActivityAt: this.#now(),
        createdAt: this.#now(),
        updatedAt: this.#now(),
        captain: null,
        crewCount: null,
        ...extra,
      },
      entries: [],
      subagents: [],
      partial: [],
      listeners: new Set(),
      keys: new Map(),
      running: false,
      stopped: false,
      windingDown: false,
      queue: [],
      looks: 0,
    }

    this.threads.set(id, thread)

    return thread
  }

  #cursor = () => `01M${String(this.#counter++).padStart(23, "0")}`

  entry(id: string, value: Partial<Entry> & Pick<Entry, "source" | "text">, cursor = this.#cursor()) {
    const item: Entry = { id: cursor, createdAt: this.#now(), ...value }
    this.get(id).entries.push({ cursor, item })

    return { cursor, item }
  }

  spawn(threadId: string, id: string, title: string, status: Subagent["status"], parentId = threadId) {
    const thread = this.get(threadId)
    const subagentPath = String(thread.subagents.length + 1)
    const child = this.add(id, title, { threadId, parentId, subagentPath, status: status as Thread["status"] })
    thread.subagents.push(child)
    this.entry(id, { source: "user", text: `Please do: ${title}` })
    this.#emit(thread, { event: "subagent", data: { subagentId: id, subagentPath, status, archived: false } })

    return child
  }

  dispatch(captainId: string, id: string, title: string) {
    const captain = this.get(captainId).info
    this.add(id, title, { captain: { jamId: captainId, name: captain.title ?? "" } })
    captain.crewCount = (captain.crewCount ?? 0) + 1
    this.entry(id, { source: "user", text: title, sender: { id: captainId, relation: "captain" } })
  }

  say(threadId: string, text: string, extra: Extra = {}): Run {
    const thread = this.get(threadId)

    if (extra.model) {
      thread.info.lastModelId = extra.model
    }
    thread.info.lastActivityAt = this.#now()
    const message = { source: "user" as const, text, authorName: extra.author ?? "Teammate" }

    if (thread.running) {
      this.#commit(threadId, message)

      return { step() {}, finish() {} }
    }

    this.entry(threadId, message)

    return this.run(threadId, text, extra)
  }

  run(threadId: string, text: string, extra: Extra = {}): Run {
    const steps = this.#script(threadId, text, extra)
    steps.next()

    return {
      step(count = 1) {
        for (let index = 0; index < count; index++) {
          steps.next()
        }
      },
      finish() {
        while (!steps.next().done) {}
      },
    }
  }

  #emit(thread: FakeThread, frame: Frame, hidden = false) {
    if ((frame.event === "tool_call" || frame.event === "assistant") && !hidden) {
      thread.partial.push(frame)
    }
    if (frame.event === "transcript") {
      thread.partial = []
    }
    for (const listener of thread.listeners) {
      listener(frame)
    }
  }

  #commit(id: string, value: Partial<Entry> & Pick<Entry, "source" | "text">) {
    const { cursor, item } = this.entry(id, value)
    this.#emit(this.get(id), { id: cursor, event: "transcript", data: item })
  }

  *#script(id: string, text: string, extra: Extra) {
    const thread = this.get(id)
    thread.running = true
    thread.stopped = false
    thread.info.status = "working"
    yield
    const tool = `toolu_${this.#counter}`
    this.#emit(thread, { event: "tool_call", data: { callId: tool, name: "bash", text: "gh run list --limit 5" } })
    yield
    this.#commit(id, { id: tool, source: "tool", tool: "bash", text: "gh run list --limit 5" })

    if (extra.spawn) {
      this.spawn(id, extra.spawn, "Watch the rollout", "working")
    }
    if (extra.dispatch) {
      this.dispatch(id, extra.dispatch, "Stop the noisy PRs")
      this.#commit(id, {
        id: `toolu_make_${this.#counter}`,
        source: "tool",
        tool: "execute",
        text: "",
        calls: [{ tool: "thread_create" }],
      })
    }

    yield
    const callId = `toolu_reply_${this.#counter}`

    for (const piece of ["You said: ", text, ". ", "CI is green."]) {
      this.#emit(thread, { event: "assistant", data: { callId, text: piece } }, extra.hideDrafts)
      yield
    }

    this.#commit(id, {
      source: "assistant",
      callId,
      text: `You said: ${text}. CI is green.`,
      ...(thread.info.lastModelId ? { model: thread.info.lastModelId } : {}),
    })
    thread.running = false
    thread.info.status = "idle"
    thread.info.lastActivityAt = this.#now()

    if (thread.info.threadId) {
      this.#emit(this.get(thread.info.threadId), {
        event: "subagent",
        data: { subagentId: id, subagentPath: thread.info.subagentPath, status: "done", archived: false },
      })
    }
    this.#emit(thread, { event: "done", data: {} })
  }

  ask(id: string, kind: string, text: string) {
    const { info } = this.get(id)
    info.needsYou = true
    info.ask = { key: `ask:${text}`, kind, text }
    info.lastActivityAt = this.#now()
  }

  #interrupt(id: string) {
    const thread = this.get(id)
    this.interrupted.push(id)

    if (thread.running) {
      thread.stopped = true
      thread.windingDown = true
      void (this.#slowStop ?? Promise.resolve()).then(() => {
        thread.windingDown = false
        thread.info.lastActivityAt = this.#now()

        if (thread.queue.length) {
          return this.#pickUp(thread)
        }
        thread.running = false
        thread.info.status = "idle"
        this.#emit(thread, { event: "done", data: {} })
      })
    }
  }

  store(id: string, bytes: Buffer) {
    const upload = this.uploads.get(id)

    if (upload) {
      upload.bytes = bytes
    }
    return Boolean(upload)
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    let raw = ""

    for await (const chunk of req) {
      raw += chunk
    }
    if (this.#gate) {
      this.stalled++
      await this.#gate
    }
    const url = new URL(req.url ?? "/", "http://localhost")
    const path = url.pathname.replace("/api/v1", "")

    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    }

    const threads = [...this.threads.values()]

    if (path === "/projects") {
      return send(200, { items: [...this.projects].map(([projectId, name]) => ({ id: projectId, name })) })
    }
    if (path === "/usage/balance") {
      return this.scoped
        ? send(403, { _tag: "capy/WholeOrgKeyRequired" })
        : send(200, { organization: { id: `org_${this.org}`, name: this.org }, remainingDollars: this.balance })
    }
    if (path === "/files") {
      const { files } = JSON.parse(raw) as { files: Array<{ name: string; mediaType: string; sizeBytes: number }> }

      const targets = files.map(({ name, mediaType }) => {
        const fileId = `file_${this.uploads.size + 1}`
        this.uploads.set(fileId, { name, mediaType })

        return { fileId, url: `http://${req.headers.host}/upload/${fileId}` }
      })

      return send(200, { targets })
    }
    if (path === "/models") {
      return send(200, this.models)
    }
    if (path === "/threads" && req.method === "POST") {
      return this.#create(JSON.parse(raw), send)
    }
    if (path === "/threads") {
      return send(200, {
        items: threads.filter((thread) => !thread.info.threadId).map((thread) => thread.info),
        cursor: null,
      })
    }

    const [, holder = "", messageId] = path.match(/^\/threads\/([^/]+)\/messages\/([^/]+)\/cancel$/) ?? []

    if (messageId) {
      const { queue, info } = this.get(holder)
      const at = queue.findIndex(({ cursor }) => cursor === messageId)

      if (at >= 0) {
        queue.splice(at, 1)
        info.queuedAt = null
      }
      return send(200, { outcome: at >= 0 ? "cancelled" : "tooLate" })
    }

    const [, kind, id = "", action] = path.match(/^\/(threads|subagents|captains)\/([^/]+)(?:\/(\w+))?$/) ?? []
    const thread = this.threads.get(id)

    if (!thread || (kind === "subagents") !== Boolean(thread.info.threadId)) {
      return send(404, { _tag: "capy/ThreadNotFound", threadId: id })
    }
    if (!action) {
      thread.looks++
      return send(200, thread.info)
    }
    if (action === "crew") {
      return send(200, {
        items: threads.filter((other) => other.info.captain?.jamId === id).map((other) => other.info),
      })
    }
    if (action === "subagents") {
      return send(200, { items: thread.subagents.map((child) => child.info), cursor: null })
    }
    if (action === "messages") {
      const after = url.searchParams.get("after") ?? ""
      const items = thread.entries.filter((entry) => entry.cursor > after).map((entry) => entry.item)

      return send(200, { items, cursor: null, beforeCursor: null })
    }

    if (action === "message" && this.refused.has(id)) {
      return send(404, { _tag: "capy/ThreadNotFound", threadId: id })
    }
    if (action === "interrupt" && kind === "threads") {
      this.#interrupt(id)
      return send(200, { id: "receipt", deduped: false })
    }
    if (action === "archive" && kind === "threads") {
      thread.info.archived = true
      return send(200, thread.info)
    }
    if (action === "message" && kind === "threads") {
      return this.#receive(id, thread, JSON.parse(raw), send)
    }
    if (action === "stream" && this.loseNext === "stream") {
      this.loseNext = undefined
      return send(500, { _tag: "capy/Internal" })
    }
    if (action === "stream") {
      return this.#stream(thread, req, res)
    }
    send(405, { _tag: "capy/ReadOnly" })
  }

  async #create(body: Created, send: (status: number, body: unknown) => void) {
    if (this.refused.has("create")) {
      return send(400, { _tag: "ModelSelection.Rejected" })
    }
    if (body.projectId && !this.projects.has(body.projectId)) {
      return send(404, { _tag: "capy/ProjectNotFound" })
    }
    const id = `jam_01${body.requestId.replaceAll(/[^0-9A-Za-z]/g, "").toUpperCase()}`

    if (!this.threads.has(id)) {
      this.created.push(body)
      const captain = body.captainId ? { jamId: body.captainId, name: this.get(body.captainId).info.title ?? "" } : null
      this.add(id, "", {
        title: body.title ?? null,
        projectId: body.projectId ?? null,
        lastModelId: body.model.modelId,
        captain,
      })
      this.#enqueue(this.get(id), {
        cursor: "",
        pickUp: () => {
          this.entry(id, { source: "user", text: body.message, authorName: "Altay" })
          this.#play(id, body.message, body.visibility === "private")
        },
      })
    }
    await this.#holding

    if (this.loseNext === "create") {
      this.loseNext = undefined
      return send(500, { _tag: "capy/Internal" })
    }
    send(200, this.get(id).info)
  }

  #play(id: string, text: string, isCheck = false) {
    const spawn = text.match(/spawn (jam_\w+)/)?.[1]
    const thread = this.get(id)
    const steps = this.#script(id, text, spawn ? { spawn } : {})

    if (this.abilities !== undefined && isCheck) {
      this.entry(id, { source: "assistant", text: this.abilities })

      return
    }
    thread.stopped = false
    void (async () => {
      while (!thread.stopped && !steps.next().done) {
        await tick()

        while (this.held && !thread.stopped) {
          await tick()
        }
      }
      this.get(id).info.title ??= `About ${text}`
    })()
  }

  #receive(
    id: string,
    thread: FakeThread,
    body: Post & { clientKey: string },
    send: (status: number, body: unknown) => void,
  ) {
    const earlier = thread.keys.get(body.clientKey)

    if (earlier) {
      return send(200, { id: earlier, deduped: true })
    }
    const { text, model, files } = body
    this.posts.push({ threadId: id, text, ...(model ? { model } : {}), ...(files ? { files } : {}) })
    thread.info.needsYou = false
    thread.info.ask = null
    const cursor = this.#cursor()
    thread.keys.set(body.clientKey, cursor)

    if (model) {
      thread.info.lastModelId = model.modelId
    }
    this.#enqueue(thread, {
      cursor,
      pickUp: () => {
        this.entry(id, { source: "user", text, authorName: "Altay", clientKey: body.clientKey }, cursor)
        this.#play(id, text)
      },
    })

    send(200, { id: cursor, deduped: false })
  }

  #stream(thread: FakeThread, req: IncomingMessage, res: ServerResponse) {
    res.writeHead(200, { "content-type": "text/event-stream" })

    const write: Listener = (frame) => {
      res.write(`${frame.id ? `id: ${frame.id}\n` : ""}event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`)

      if (frame.event !== "done") {
        return
      }
      thread.listeners.delete(write)
      res.end()
    }

    write({ event: "status", data: { status: thread.info.status } })
    const after = String(req.headers["last-event-id"] ?? "")

    for (const { cursor, item } of thread.entries) {
      if (cursor > after) write({ id: cursor, event: "transcript", data: item })
    }
    if (!thread.running && !thread.queue.length) {
      return write({ event: "done", data: {} })
    }
    thread.partial.forEach(write)
    thread.listeners.add(write)
    req.socket.on("close", () => thread.listeners.delete(write))
  }
}

export async function serveCapy(...orgs: Array<FakeCapy>) {
  const server = createServer((req, res) => {
    const uploadId = req.url?.match(/^\/upload\/(\w+)$/)?.[1]

    if (uploadId) {
      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const stored = orgs.some((org) => org.store(uploadId, Buffer.concat(chunks)))
        res.writeHead(stored ? 200 : 403).end()
      })

      return
    }
    const org = orgs.find(({ key }) => req.headers.authorization === `Bearer ${key}`)

    if (org) {
      return void org.handle(req, res)
    }
    res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ _tag: "capy/Unauthorized" }))
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`,
    async stop() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
