import plugin from "@opencode/plugin"
import { createSync, type Shown } from "./sync"

const REFRESH_SECONDS = 30
const LOCAL = Object.freeze({ server: "local" })

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Tabs = ctx.GetService("Tabs")
  const Toast = ctx.GetService("Toast")
  const store = ctx.GetService("Store").Value<Shown>("shown", {})
  let reported = ""

  const sync = createSync({
    async call(method, input) {
      const res = await Server.RpcAsync("capy", method, input, { ...LOCAL, timeout: 60 })

      if (!res.ok) {
        throw new Error(res.json?.message ?? res.error ?? `Request failed (${res.status})`)
      }
      const output = res.json?.output ?? {}

      if (output.error) {
        throw new Error(output.error)
      }
      return output
    },
    async request(method, path, body) {
      const res = await Server.RequestAsync(method, path, body, { ...LOCAL, timeout: 60 })

      if (!res.ok) {
        throw new Error(res.json?.message ?? res.error ?? `Request failed (${res.status})`)
      }
    },
    tabs: () =>
      Tabs.List().flatMap((tab) =>
        tab.server === "local" && tab.sessionId ? [{ sessionID: tab.sessionId, active: tab.active }] : [],
      ),
    openTab: (sessionId, focus) => Tabs.Open({ ...LOCAL, sessionId, focus }),
    shown: { get: () => store.Get(), set: (value) => store.Set(value) },
    settings: () => ({ groupBy: "project" }),
  })

  const refresh = async () => {
    try {
      await sync()
      reported = ""
    } catch (cause) {
      const message = (cause as Error).message

      if (message !== reported) {
        Toast.Error("Couldn't sync Capy threads", message)
      }
      reported = message
    }
  }

  ctx.AddCommand({ id: "refresh", title: "Capy: Sync threads", run: () => refresh() })

  task.spawn(async () => {
    while (true) {
      await refresh()
      await task.wait(REFRESH_SECONDS)
    }
  })
})
