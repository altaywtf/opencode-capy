import http from "node:http"

const port = Number(process.argv[2])
const KEY = "capy_fake"
const ulid = (n) => "01M" + String(n).padStart(23, "0")
let clock = Date.parse("2026-12-23T10:00:00Z")
let counter = 1
const now = () => new Date((clock += 1000)).toISOString()
const threads = new Map()
const posts = []

const add = (threadId, title, extra = {}) =>
  threads.set(threadId, {
    listeners: new Set(),
    keys: new Map(),
    entries: [],
    subagents: [],
    partial: [],
    running: false,
    info: {
      id: threadId, projectId: "project_1", title, status: "idle", archived: false, member: true, hasUnreads: false,
      needsYou: false, lastModelId: "anthropic/claude-opus-5-6", lastActivityAt: now(), createdAt: now(), updatedAt: now(), captain: null, crewCount: null, ...extra,
    },
  })
const entry = (thread, value) => {
  const cursor = ulid(counter++)
  const item = { id: cursor, createdAt: now(), ...value }
  thread.entries.push({ cursor, item })
  return { cursor, item }
}
const emit = (thread, frame) => {
  if (frame.event === "tool_call" || (frame.event === "assistant" && !thread.lossy)) thread.partial.push(frame)
  if (frame.event === "transcript") thread.partial = []
  broadcast(thread, frame)
}
const broadcast = (thread, frame) => thread.listeners.forEach((listener) => listener(frame))
const commit = (thread, value) => {
  const { cursor, item } = entry(thread, value)
  emit(thread, { id: cursor, event: "transcript", data: item })
}
const spawn = (thread, id, title, status, parentId = thread.info.id) => {
  add(id, title, {
    threadId: thread.info.id, parentId, status, subagentPath: String(thread.subagents.length + 1), subagent: true,
  })
  const child = threads.get(id)
  thread.subagents.push(child)
  entry(child, { source: "user", text: `Please do: ${title}`, authorName: null })
  emit(thread, { event: "subagent", data: { subagentId: id, subagentPath: child.info.subagentPath, status, archived: false } })
  return child
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run(thread, text, pace = 150, extra = {}) {
  thread.running = true
  thread.info.status = "working"
  emit(thread, { event: "run", data: { phase: "start" } })
  await sleep(pace)
  const tool = `toolu_${counter}`
  emit(thread, { event: "tool_call", data: { callId: tool, name: "bash", text: "gh run list --limit 5" } })
  await sleep(pace)
  commit(thread, { id: tool, source: "tool", tool: "bash", text: "gh run list --limit 5" })
  if (extra.spawn) {
    const child = spawn(thread, extra.spawn, "Watch the rollout", "working")
    run(child, "watching", Math.max(400, pace)).then(() => {
      child.info.status = "done"
      emit(thread, { event: "subagent", data: { subagentId: extra.spawn, subagentPath: child.info.subagentPath, status: "done", archived: false } })
    })
  }
  if (extra.dispatch) {
    add(extra.dispatch, "Stop the noisy PRs", { captain: { jamId: thread.info.id, name: thread.info.title }, member: true, status: "working" })
    const crew = threads.get(extra.dispatch)
    entry(crew, { source: "user", text: "Stop them", sender: { id: thread.info.id, relation: "captain" } })
    run(crew, "stopping", Math.max(500, pace))
    commit(thread, { id: `toolu_make_${counter}`, source: "tool", tool: "execute", text: "", calls: [{ tool: "thread_create", durationMs: 9 }] })
  }
  const callId = `toolu_reply_${counter}`
  for (const piece of ["You said: ", text, ". ", "CI is green."]) {
    emit(thread, { event: "assistant", data: { callId, text: piece } })
    await sleep(pace)
  }
  commit(thread, { source: "assistant", callId, text: `You said: ${text}. CI is green.`, model: thread.info.lastModelId })
  thread.running = false
  thread.info.status = "idle"
  thread.info.lastActivityAt = now()
  emit(thread, { event: "run", data: { phase: "end" } })
  emit(thread, { event: "done", data: {} })
}

add("jam_01DEMO1", "PUTDEMO", { hasUnreads: true, crewCount: 1 })
add("jam_01DEMO2", "Fix subtitle offset on TV", { captain: { jamId: "jam_01DEMO1", name: "PUTDEMO" }, member: false })
add("jam_01DEMO3", "Weekly docs review", { needsYou: true, status: "waiting" })
add("jam_01OTHER", "Not my thread", { member: false })
const demo = threads.get("jam_01DEMO1")
entry(demo, { source: "user", text: "Is the nightly build healthy?", authorName: "Altay" })
entry(demo, { id: "toolu_a", source: "tool", tool: "bash", text: "gh run view 507 --log-failed" })
const worker = spawn(demo, "jam_01SUB1", "Read the nightly logs", "done")
entry(worker, { source: "assistant", text: "The cache step timed out." })
spawn(demo, "jam_01SUB2", "Check the cache key", "done", "jam_01SUB1")
threads.get("jam_01DEMO2").info.createdAt = now()
worker.info.createdAt = "2026-12-01T00:00:00.000Z"
entry(demo, { id: "toolu_x", source: "tool", tool: "execute", text: "", calls: ["thread_create","message_agent","message_agent","write","write","bash","read","notion__notion-fetch"].map((tool) => ({ tool, durationMs: 5 })) })
entry(demo, { id: "toolu_end", source: "tool", tool: "end_turn", text: "" })
entry(demo, { id: "toolu_b", source: "tool", tool: "read", text: ".github/workflows/nightly.yml" })
entry(demo, { source: "assistant", text: "One job failed on a **cache miss**. I restarted it.\n\n- `build`: passed\n- `test`: passed" })

http
  .createServer(async (req, res) => {
    let raw = ""
    for await (const chunk of req) raw += chunk
    const url = new URL(req.url, "http://localhost")
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === "/_posts") return send(200, posts)
    if (url.pathname === "/_external") {
      const thread = threads.get(url.searchParams.get("thread") ?? "jam_01DEMO1")
      thread.lossy = url.searchParams.has("lossy")
      const text = url.searchParams.get("text") ?? "Sent from the Capy app"
      if (url.searchParams.get("model")) thread.info.lastModelId = url.searchParams.get("model")
      thread.info.lastActivityAt = now()
      if (thread.running) {
        commit(thread, { source: "user", text, authorName: "Teammate" })
        return send(200, {})
      }
      entry(thread, { source: "user", text, authorName: "Teammate" })
      run(thread, text, Number(url.searchParams.get("pace") ?? 150), Object.fromEntries(url.searchParams))
      return send(200, {})
    }
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { _tag: "capy/Unauthorized" })
    const path = url.pathname.replace("/api/v1", "")
    if (path === "/projects") return send(200, { items: [{ id: "project_1", name: "Frontend" }] })
    if (path === "/models")
      return send(200, {
        items: [
          { id: "anthropic/claude-opus-5-6", name: "Claude Opus 5.6", reasoningModes: ["low", "medium", "high"] },
          { id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra", reasoningModes: ["none", "low", "high"] },
          { id: "tencent/hy4", name: "Hy4", reasoningModes: ["none"] },
        ],
        default: { modelId: "anthropic/claude-opus-5-6", source: "org", skipped: [] },
      })
    if (path === "/threads") return send(200, { items: [...threads.values()].filter((t) => !t.info.subagent).map((t) => t.info), cursor: null })
    const [, kind, threadId, action] = path.match(/^\/(threads|subagents|captains)\/([^/]+)(?:\/(\w+))?$/) ?? []
    const thread = threads.get(threadId)
    if (thread && (kind === "subagents") !== Boolean(thread.info.subagent)) return send(404, { _tag: "capy/NotFound", threadId })
    if (action === "crew")
      return send(200, { items: [...threads.values()].filter((t) => t.info.captain?.jamId === threadId).map((t) => t.info) })
    if (action === "subagents") return send(200, { items: thread.subagents.map((t) => t.info), cursor: null })
    if (action === "message" && kind !== "threads") return send(405, { _tag: "capy/ReadOnly" })
    if (!thread) return send(404, { _tag: "capy/ThreadNotFound", threadId })
    if (!action) return send(200, thread.info)
    if (action === "messages") {
      const after = url.searchParams.get("after") ?? ""
      return send(200, { items: thread.entries.filter((e) => e.cursor > after).map((e) => e.item), cursor: null, beforeCursor: null })
    }
    if (action === "message") {
      const body = JSON.parse(raw)
      const earlier = thread.keys.get(body.clientKey)
      posts.push({ threadId, ...body, deduped: Boolean(earlier) })
      if (earlier) return send(200, { id: earlier, deduped: true })
      const { cursor } = entry(thread, { source: "user", text: body.text, authorName: "Altay", clientKey: body.clientKey })
      thread.keys.set(body.clientKey, cursor)
      if (body.model) thread.info.lastModelId = body.model.modelId
      run(thread, body.text, 60, { spawn: body.text.match(/spawn (jam_\w+)/)?.[1] })
      return send(200, { id: cursor, deduped: false })
    }
    if (action === "stream") {
      res.writeHead(200, { "content-type": "text/event-stream" })
      const write = (frame) => {
        res.write(`${frame.id ? `id: ${frame.id}\n` : ""}event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`)
        if (frame.event === "done") res.end()
      }
      write({ event: "status", data: { threadId, status: thread.info.status } })
      res.write("retry: 2000\n\n")
      const after = req.headers["last-event-id"] ?? ""
      for (const e of thread.entries) if (e.cursor > after) write({ id: e.cursor, event: "transcript", data: e.item })
      if (!thread.running) return write({ event: "done", data: {} })
      thread.partial.forEach(write)
      thread.listeners.add(write)
      req.socket.on("close", () => thread.listeners.delete(write))
      return
    }
    send(404, {})
  })
  .listen(port, "127.0.0.1")
