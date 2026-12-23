export type Step = {
  id: string
  root: string
  sessionID: string
  activity: string
  working: boolean
  wants: boolean
  action: "import" | "replace" | "move" | "none"
  directory?: string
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

export type Project = { id: string; name: string; checkedAt?: number; skills?: number; servers?: Array<string> }

export type Org = { id: string; name: string; dollarsLeft?: number; projects: Array<Project> }

export const DEFAULTS: Settings = { groupBy: "project", limit: 20, openTabs: "activity", crew: true, hidden: [] }

export type Desktop = {
  call(method: string, input: Record<string, unknown>): Promise<Record<string, unknown>>
  get(path: string): Promise<Record<string, unknown>>
  request(method: "POST" | "DELETE" | "PATCH", path: string, body?: unknown): Promise<void>
  tabs(): Array<OpenTab>
  openTab(sessionID: string, focus: boolean): void
  shown: { get(): Shown; set(value: Shown): void }
  settings(): Settings
  listed(orgs: Array<Org>): void
}

type Transcript = { info: Record<string, unknown>; messages: Array<unknown> }

const PARALLEL = 4

export function createSync(desktop: Desktop) {
  const branded = new Set<string>()
  const locks = new Map<string, Promise<void>>()
  const tabOf = (sessionID: string) => desktop.tabs().find((tab) => tab.sessionID === sessionID)
  let icon: string | undefined
  let revision = 0
  let running: Promise<Array<Step>> | undefined
  let queued: Promise<Array<Step>> | undefined

  const view = () => {
    const tabs = desktop.tabs()
    const active = tabs.find((tab) => tab.active)?.sessionID

    return { open: tabs.map((tab) => tab.sessionID), ...(active ? { active } : {}), ...desktop.settings() }
  }

  const get = async <T>(path: string) => ((await desktop.get(path)) as { data: T }).data

  const brand = async (sessionID: string) => {
    const { projectID } = await get<{ projectID: string }>(`/api/session/${sessionID}`)

    if (branded.has(projectID)) {
      return
    }
    icon ??= ((await desktop.call("icon", {})) as { icon: string }).icon
    await desktop.request("PATCH", `/api/project/${projectID}`, { icon: { override: icon } })
    branded.add(projectID)
  }

  const treeOf = async (sessionID: string): Promise<Array<string>> => {
    const children = await get<Array<{ id: string }>>(`/api/session?parentID=${sessionID}&limit=200`)
    const nested = await Promise.all(children.map(({ id }) => treeOf(id)))

    return [sessionID, ...nested.flat()]
  }

  const move = async (sessionID: string, directory: string) => {
    const location = { directory }
    const tree = await treeOf(sessionID)

    const transcripts = await Promise.all(tree.map((id) => get<Transcript>(`/api/experimental/session/${id}/export`)))
    await desktop.request("DELETE", `/api/session/${sessionID}`)

    for (const { info, messages } of transcripts) {
      await desktop.request("POST", "/api/experimental/session/import", {
        info: { ...info, location },
        messages,
        location,
      })
    }
  }

  const load = async (step: Step) => {
    const tab = tabOf(step.sessionID)

    if (step.action === "move" && step.directory) {
      await move(step.sessionID, step.directory)
    } else {
      const transcript = await desktop.call("transcript", { id: step.id })

      if (step.action === "replace") {
        await desktop.request("DELETE", `/api/session/${step.sessionID}`)
      }
      await desktop.request("POST", "/api/experimental/session/import", transcript)
      await desktop.call("imported", { id: step.id })
    }
    await brand(step.sessionID)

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
    desktop.shown.set({ ...desktop.shown.get(), [step.id]: { activity: step.activity, working: step.working } })
  }

  const locked = (root: string, run: () => Promise<void>) => {
    const turn = (locks.get(root) ?? Promise.resolve()).then(run)
    locks.set(root, turn)

    return turn
  }

  const carryOut = async (steps: Array<Step>, started: number, failures: Array<Error> = []) => {
    const families = new Map<string, Array<Step>>()

    for (const step of steps) {
      families.set(step.root, [...(families.get(step.root) ?? []), step])
    }
    const waiting = [...families.entries()]

    const work = async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [root, family] = next

        await locked(root, async () => {
          for (const step of family) {
            if (revision !== started) {
              return
            }
            try {
              if (step.action !== "none") {
                await load(step)
              }
              surface(step)
            } catch (cause) {
              failures.push(cause as Error)
            }
          }
        })
      }
    }

    await Promise.all(Array.from({ length: PARALLEL }, work))

    if (failures[0]) {
      throw failures[0]
    }
    return steps
  }

  const sync = async () => {
    const started = revision
    const { steps, problems, orgs } = (await desktop.call("sync", view())) as {
      steps: Array<Step>
      problems: Array<string>
      orgs: Array<Org>
    }
    desktop.listed(orgs)

    return carryOut(
      steps,
      started,
      problems.map((problem) => new Error(problem)),
    )
  }

  const start = () =>
    (running ??= sync().finally(() => {
      running = undefined
    }))

  const startAfterCurrent = () =>
    (queued ??= (running ?? Promise.resolve([]))
      .catch(() => [])
      .then(() => {
        queued = undefined

        return start()
      }))

  return {
    sync: start,

    settingsChanged: async () => {
      revision++
      const started = revision

      try {
        const { steps } = (await desktop.call("arrange", view())) as { steps: Array<Step> }
        await carryOut(steps, started)
      } finally {
        await startAfterCurrent()
      }
    },
  }
}
