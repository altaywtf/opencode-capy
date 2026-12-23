import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

export async function readOnlyCapy(target: string) {
  const blocked: Array<string> = []

  const server = createServer(async (req, res) => {
    if (req.method !== "GET") {
      blocked.push(`${req.method} ${req.url}`)
      res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ _tag: "harness/ReadOnly" }))

      return
    }

    const abort = new AbortController()
    res.on("close", () => abort.abort())

    try {
      const headers = Object.fromEntries(
        ["authorization", "accept", "last-event-id"].flatMap((name) =>
          req.headers[name] ? [[name, String(req.headers[name])]] : [],
        ),
      )

      const upstream = await fetch(`${target}${req.url}`, { headers, signal: abort.signal })
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" })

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
    async stop() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
