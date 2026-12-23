import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"

const FORWARDED = ["authorization", "accept", "content-type", "last-event-id"]

async function bodyOf(req: IncomingMessage) {
  const chunks: Array<Buffer> = []

  for await (const chunk of req) {
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export async function gateCapy(target: string, { mayCreate = false } = {}) {
  const blocked: Array<string> = []
  const writes: Array<string> = []
  const own = new Map<string, string>()

  const allows = (method: string, path: string) => {
    if (method === "GET") {
      return true
    }
    const thread = path.match(/^\/api\/v1\/threads\/([^/?]+)/)?.[1]

    return thread
      ? own.has(thread)
      : mayCreate && method === "POST" && (path === "/api/v1/threads" || path === "/api/v1/files")
  }

  const server = createServer(async (req, res) => {
    const method = req.method ?? "GET"
    const path = req.url ?? "/"

    if (!allows(method, path)) {
      blocked.push(`${method} ${path}`)
      res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ _tag: "harness/Blocked" }))

      return
    }
    const abort = new AbortController()
    res.on("close", () => abort.abort())

    try {
      const headers = Object.fromEntries(
        FORWARDED.flatMap((name) => (req.headers[name] ? [[name, String(req.headers[name])]] : [])),
      )
      const received = await bodyOf(req)
      const creates = method === "POST" && path === "/api/v1/threads"
      const body = creates
        ? JSON.stringify({ ...JSON.parse(received.toString()), visibility: "private", machineSize: "small" })
        : received

      const upstream = await fetch(`${target}${path}`, {
        method,
        headers,
        ...(body.length ? { body } : {}),
        signal: method === "GET" ? abort.signal : null,
      })

      if (method !== "GET") {
        writes.push(`${upstream.status} ${method} ${path}`)
      }
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" })

      if (creates && upstream.ok) {
        const text = await upstream.text()
        own.set((JSON.parse(text) as { id: string }).id, headers.authorization)
        res.end(text)

        return
      }
      for await (const chunk of upstream.body ?? []) {
        res.write(chunk)
      }
      res.end()
    } catch {
      if (!res.headersSent) {
        res.writeHead(502)
      }
      res.end()
    }
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    blocked,
    writes,
    own: () => [...own.keys()],
    async stop() {
      for (const [id, authorization] of own) {
        for (const action of ["interrupt", "archive"]) {
          await fetch(`${target}/api/v1/threads/${id}/${action}`, { method: "POST", headers: { authorization } })
        }
      }
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
