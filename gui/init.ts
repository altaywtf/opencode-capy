import plugin from "@opencode/plugin"

type Step = {
  id: string
  sessionID: string
  activity: string
  working: boolean
  wants: boolean
  action: "import" | "replace" | "none"
}
type Shown = Record<string, { activity: string; working: boolean }>

const REFRESH_SECONDS = 30
const LOCAL = Object.freeze({ server: "local" })

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Tabs = ctx.GetService("Tabs")
  const Toast = ctx.GetService("Toast")
  const shown = ctx.GetService("Store").Value<Shown>("shown", {})
  const branded = new Set<string>()
  let reportedError = ""
  let syncing = false

  const call = async (method: string, input: Record<string, unknown>) => {
    const res = await Server.RpcAsync("capy", method, input, { ...LOCAL, timeout: 60 })
    if (!res.ok) throw new Error(res.json?.message ?? res.error ?? `Request failed (${res.status})`)
    const output = res.json?.output ?? {}
    if (output.error) throw new Error(output.error)
    return output
  }
  const request = async (method: "POST" | "DELETE" | "PATCH", path: string, body?: unknown) => {
    const res = await Server.RequestAsync(method, path, body, { ...LOCAL, timeout: 60 })
    if (!res.ok) throw new Error(res.json?.message ?? res.error ?? `Request failed (${res.status})`)
  }
  const tabOf = (sessionID: string) => Tabs.List().find((tab) => tab.server === "local" && tab.sessionId === sessionID)

  const load = async (step: Step) => {
    const tab = tabOf(step.sessionID)
    const transcript = await call("transcript", { id: step.id })
    if (step.action === "replace") await request("DELETE", `/api/session/${step.sessionID}`)
    await request("POST", "/api/experimental/session/import", transcript)
    const { projectID, icon } = await call("imported", { id: step.id })
    if (!branded.has(projectID)) {
      await request("PATCH", `/api/project/${projectID}`, { icon: { override: icon } })
      branded.add(projectID)
    }
    if (tab) Tabs.Open({ ...LOCAL, sessionId: step.sessionID, focus: tab.active })
  }

  const surface = (step: Step) => {
    const before = shown.Get()[step.id]
    const fresh = !before || (before.activity !== step.activity && !(before.working && step.working))
    if (step.wants && fresh && !tabOf(step.sessionID)) Tabs.Open({ ...LOCAL, sessionId: step.sessionID, focus: false })
    return [step.id, { activity: step.activity, working: step.working }] as const
  }

  const sync = async () => {
    if (syncing) return
    syncing = true
    try {
      const tabs = Tabs.List().filter((tab) => tab.server === "local" && tab.sessionId)
      const active = tabs.find((tab) => tab.active)?.sessionId
      const open = tabs.map((tab) => tab.sessionId)
      const { steps } = (await call("sync", { open, ...(active ? { active } : {}) })) as { steps: Step[] }
      const failures: string[] = []
      const next: Shown = {}
      for (const step of steps) {
        try {
          if (step.action !== "none") await load(step)
          const [id, state] = surface(step)
          next[id] = state
        } catch (cause) {
          failures.push(String((cause as Error).message))
        }
      }
      shown.Set({ ...shown.Get(), ...next })
      if (failures.length) throw new Error(failures[0])
      reportedError = ""
    } catch (cause) {
      const message = String((cause as Error).message)
      if (message !== reportedError) Toast.Error("Couldn't sync Capy threads", message)
      reportedError = message
    } finally {
      syncing = false
    }
  }

  ctx.AddCommand({ id: "refresh", title: "Capy: Sync threads", run: () => sync() })

  task.spawn(async () => {
    while (true) {
      await sync()
      await task.wait(REFRESH_SECONDS)
    }
  })
})
