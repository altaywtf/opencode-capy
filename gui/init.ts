import plugin from "@opencode/plugin"
import { addSettings } from "./settings"
import { createSync, DEFAULTS, type Org, type Project, type Settings, type Shown } from "./sync"

const REFRESH_SECONDS = 30
const LOCAL = Object.freeze({ server: "local" })

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Tabs = ctx.GetService("Tabs")
  const Toast = ctx.GetService("Toast")
  const Store = ctx.GetService("Store")
  const store = Store.Value<Shown>("shown", {})
  const saved = Store.Value<Partial<Settings>>("settings", {})
  const orgs = Store.Memory<Array<Org>>("orgs", [])
  const checking = Store.Memory<Array<string>>("checking", [])
  const settings = (): Settings => ({ ...DEFAULTS, ...saved.Get() })
  let reported = ""

  const ask = async (method: "GET" | "POST" | "DELETE" | "PATCH", path: string, body?: unknown) => {
    const res = await Server.RequestAsync(method, path, body, { ...LOCAL, timeout: 60 })

    if (!res.ok) {
      throw new Error(res.json?.message ?? res.error ?? `Request failed (${res.status})`)
    }
    return (res.json ?? {}) as Record<string, unknown>
  }

  const call = async (method: string, input: Record<string, unknown>) => {
    const res = await Server.RpcAsync("capy", method, input, { ...LOCAL, timeout: 60 })

    if (!res.ok) {
      throw new Error(res.json?.message ?? res.error ?? `Request failed (${res.status})`)
    }
    const output = res.json?.output ?? {}

    if (output.error) {
      throw new Error(output.error)
    }
    return output
  }

  const { sync, settingsChanged } = createSync({
    call,
    get: (path) => ask("GET", path),
    async request(method, path, body) {
      await ask(method, path, body)
    },
    tabs: () =>
      Tabs.List().flatMap((tab) =>
        tab.server === "local" && tab.sessionId ? [{ sessionID: tab.sessionId, active: tab.active }] : [],
      ),
    openTab: (sessionId, focus) => Tabs.Open({ ...LOCAL, sessionId, focus }),
    shown: { get: () => store.Get(), set: (value) => store.Set(value) },
    settings,
    listed: (value) => orgs.Set(value),
  })

  const refresh = async (run: typeof sync | typeof settingsChanged = sync) => {
    try {
      await run()
      reported = ""
    } catch (cause) {
      const message = (cause as Error).message

      if (message !== reported) {
        Toast.Error("Couldn't sync Capy threads", message)
      }
      reported = message
    }
  }

  const check = async ({ id, name }: Project) => {
    if (checking.Get().includes(id)) {
      return
    }
    checking.Set([...checking.Get(), id])

    try {
      while (!(await call("check", { project: id })).done) {}
      await refresh()
    } catch (cause) {
      Toast.Error(`Couldn't check ${name}`, (cause as Error).message)
    } finally {
      checking.Set(checking.Get().filter((other) => other !== id))
    }
  }

  addSettings(ctx, {
    checking: () => checking.Get(),
    check: (project) => task.spawn(() => check(project)),
    read: settings,
    orgs: () => orgs.Get(),
    change(value) {
      saved.Set(value)
      task.spawn(() => refresh(settingsChanged))
    },
  })

  ctx.AddCommand({ id: "refresh", title: "Capy: Sync threads", run: () => refresh() })

  task.spawn(async () => {
    while (true) {
      await refresh()
      await task.wait(REFRESH_SECONDS)
    }
  })
})
