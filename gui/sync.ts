export type Step = {
  id: string
  sessionID: string
  activity: string
  working: boolean
  wants: boolean
  action: "import" | "replace" | "none"
}

export type Shown = Record<string, { activity: string; working: boolean }>

export type OpenTab = { sessionID: string; active: boolean }

export type Settings = {
  groupBy: "project" | "captain"
  limit: number
  openTabs: "activity" | "needs-me" | "never"
  crew: boolean
  hidden: Array<string>
}

export type Org = { id: string; name: string; projects: Array<{ id: string; name: string }> }

export const DEFAULTS: Settings = { groupBy: "project", limit: 20, openTabs: "activity", crew: true, hidden: [] }

export type Desktop = {
  call(method: string, input: Record<string, unknown>): Promise<Record<string, unknown>>
  request(method: "POST" | "DELETE" | "PATCH", path: string, body?: unknown): Promise<void>
  tabs(): Array<OpenTab>
  openTab(sessionID: string, focus: boolean): void
  shown: { get(): Shown; set(value: Shown): void }
  settings(): Settings
  listed(orgs: Array<Org>): void
}

export function createSync(desktop: Desktop) {
  const branded = new Set<string>()
  const tabOf = (sessionID: string) => desktop.tabs().find((tab) => tab.sessionID === sessionID)
  let running: Promise<Array<Step>> | undefined

  const load = async (step: Step) => {
    const tab = tabOf(step.sessionID)
    const transcript = await desktop.call("transcript", { id: step.id })

    if (step.action === "replace") {
      await desktop.request("DELETE", `/api/session/${step.sessionID}`)
    }
    await desktop.request("POST", "/api/experimental/session/import", transcript)
    const { projectID, icon } = (await desktop.call("imported", { id: step.id })) as { projectID: string; icon: string }

    if (!branded.has(projectID)) {
      await desktop.request("PATCH", `/api/project/${projectID}`, { icon: { override: icon } })
      branded.add(projectID)
    }

    if (tab) {
      desktop.openTab(step.sessionID, tab.active)
    }
  }

  const surface = (step: Step) => {
    const before = desktop.shown.get()[step.id]
    const fresh = !before || (before.activity !== step.activity && !(before.working && step.working))

    if (step.wants && fresh && !tabOf(step.sessionID)) {
      desktop.openTab(step.sessionID, false)
    }
    return { [step.id]: { activity: step.activity, working: step.working } }
  }

  const sync = async () => {
    const tabs = desktop.tabs()
    const active = tabs.find((tab) => tab.active)?.sessionID
    const open = tabs.map((tab) => tab.sessionID)
    const input = { open, ...(active ? { active } : {}), ...desktop.settings() }
    const { steps, problems, orgs } = (await desktop.call("sync", input)) as {
      steps: Array<Step>
      problems: Array<string>
      orgs: Array<Org>
    }
    desktop.listed(orgs)
    const failures = problems.map((problem) => new Error(problem))
    let shown: Shown = {}

    for (const step of steps) {
      try {
        if (step.action !== "none") {
          await load(step)
        }
        shown = { ...shown, ...surface(step) }
      } catch (cause) {
        failures.push(cause as Error)
      }
    }

    desktop.shown.set({ ...desktop.shown.get(), ...shown })

    if (failures[0]) {
      throw failures[0]
    }
    return steps
  }

  const start = () => {
    const next = (running ?? Promise.resolve())
      .catch(() => undefined)
      .then(sync)
      .finally(() => {
        if (running === next) {
          running = undefined
        }
      })
    running = next

    return next
  }

  return { sync: () => running ?? start(), syncAgain: start }
}
