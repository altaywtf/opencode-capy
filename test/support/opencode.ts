import { spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { createSync, DEFAULTS, type OpenTab, type Org, type Settings, type Shown } from "../../gui/sync.ts"

const ROOT = join(import.meta.dirname, "../..")
const PASSWORD = "test"

export type Message = {
  type: string
  text?: string
  error?: { message: string }
  content?: Array<{
    type: string
    name?: string
    text?: string
    state?: { status: string; input: Record<string, string>; metadata?: { sessionID?: string; status?: string } }
  }>
}

export type Session = {
  id: string
  time: { updated: number; archived?: number }
  title: string
  parentID?: string
  location: { directory: string }
  model?: { id: string; variant?: string }
}

export async function eventually<T>(
  what: string,
  read: () => Promise<T | undefined | false>,
  seconds = 20,
): Promise<T> {
  const deadline = Date.now() + seconds * 1000

  while (Date.now() < deadline) {
    const value = await read()

    if (value) {
      return value
    }
    await sleep(50)
  }

  throw new Error(`Timed out waiting for ${what}`)
}

const freePort = async () => {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))

  return port
}

function install(target: string, editable: boolean) {
  if (!editable) {
    symlinkSync(ROOT, target)
    return
  }
  for (const part of ["package.json", "src", "gui", "assets"]) {
    cpSync(join(ROOT, part), join(target, part), { recursive: true })
  }
  symlinkSync(join(ROOT, "node_modules"), join(target, "node_modules"))
}

export async function startOpenCode(capyURL: string, { editable = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), "opencode-capy-"))

  for (const folder of ["home", "config/opencode/plugins", "data", "state", "cache", "work"]) {
    mkdirSync(join(home, folder), { recursive: true })
  }
  const plugin = join(home, "config/opencode/plugins/opencode-capy")
  install(plugin, editable)

  const env = {
    PATH: process.env.PATH,
    HOME: join(home, "home"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"),
    TMPDIR: join(home, "state"),
    OPENCODE_SERVER_PASSWORD: PASSWORD,
    CAPY_BASE_URL: capyURL,
  }

  const port = await freePort()
  const log = createWriteStream(join(home, "server.log"))

  const launch = () => {
    const child = spawn(
      join(ROOT, "node_modules/.bin/opencode"),
      ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      { cwd: join(home, "work"), env, stdio: ["ignore", "pipe", "pipe"] },
    )

    child.stdout.pipe(log, { end: false })
    child.stderr.pipe(log, { end: false })

    return child
  }

  let server = launch()
  const base = `http://127.0.0.1:${port}`

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

    const text = await response.text()

    if (!response.ok) {
      throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`)
    }
    return text ? JSON.parse(text) : undefined
  }

  const quit = async () => {
    if (server.exitCode === null) {
      server.kill()
      await once(server, "exit")
    }
  }

  const stop = async () => {
    await quit()

    if (process.env.KEEP_LOGS && !process.env.CAPY_API_KEY) {
      console.log(`logs: ${home}`)
    } else {
      rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    }
  }

  const loaded = () =>
    eventually("the plugin to load", () => api("GET", "/api/integration/capy").catch(() => undefined), 60)

  try {
    await loaded()
  } catch (cause) {
    await stop()
    throw cause
  }

  const session = async (id: string): Promise<Session> => (await api("GET", `/api/session/${id}`)).data

  const messages = async (id: string): Promise<Array<Message>> =>
    (await api("GET", `/api/session/${id}/message?limit=200`)).data.reverse()

  return {
    api,
    base,
    env,
    home,
    plugin,
    session,
    messages,
    stop,
    addPlugin(id: string, setup: string) {
      const directory = join(home, "config/opencode/plugins", id)
      mkdirSync(directory)
      symlinkSync(join(ROOT, "node_modules"), join(directory, "node_modules"))
      writeFileSync(
        join(directory, "package.json"),
        JSON.stringify({ name: id, type: "module", exports: "./index.ts" }),
      )
      writeFileSync(
        join(directory, "index.ts"),
        `import { Plugin } from "@opencode/plugin"\nexport default Plugin.define({ id: "${id}", async setup(ctx) { ${setup} } })\n`,
      )
    },
    async restart() {
      await quit()
      server = launch()
      await loaded()
    },
    connect: (key: string, label?: string) =>
      api("POST", "/api/integration/capy/connect/key", { key, ...(label ? { label } : {}) }),
    group: async (id: string) => (await session(id)).location.directory.split("/").at(-1),
    idle: (id: string) => api("POST", `/api/experimental/session/${id}/wait`),
    prompt: (id: string, text: string) => api("POST", `/api/session/${id}/prompt`, { text }),
    links: async (id: string) =>
      (await messages(id)).flatMap((message) =>
        (message.content ?? []).flatMap(({ name, state }) =>
          name === "subagent" && state
            ? [
                {
                  to: state.metadata?.sessionID ?? state.input.sessionID,
                  kind: state.input.agent,
                  title: state.input.description,
                },
              ]
            : [],
        ),
      ),
  }
}

export type OpenCode = Awaited<ReturnType<typeof startOpenCode>>

export function openDesktop(opencode: OpenCode) {
  let shown: Shown = {}
  let tabs: Array<OpenTab> = []
  let settings = DEFAULTS
  let orgs: Array<Org> = []
  const requests: Array<string> = []
  let arranged = 0

  const { sync, settingsChanged } = createSync({
    async call(method, input) {
      const { output } = await opencode.api("POST", `/api/rpc/capy/${method}`, { input })

      if (output.error) {
        throw new Error(output.error)
      }
      if (method === "arrange") {
        arranged++
      }
      return output
    },
    get: (path) => opencode.api("GET", path),
    async request(method, path, body) {
      requests.push(`${method} ${path}`)
      await opencode.api(method, path, body)
    },
    tabs: () => tabs,
    openTab(sessionID, focus) {
      const known = tabs.some((tab) => tab.sessionID === sessionID)

      if (!known) {
        tabs = [...tabs, { sessionID, active: false }]
      }
      if (focus) {
        tabs = tabs.map((tab) => ({ ...tab, active: tab.sessionID === sessionID }))
      }
    },
    shown: {
      get: () => shown,
      set(value) {
        shown = value
      },
    },
    settings: () => settings,
    listed(value) {
      orgs = value
    },
  })

  return {
    requests,
    arranged: () => arranged,
    tabs: () => tabs.map((tab) => tab.sessionID),
    view(sessionID: string) {
      tabs = [
        ...tabs.filter((tab) => tab.sessionID !== sessionID).map((tab) => ({ ...tab, active: false })),
        { sessionID, active: true },
      ]
    },
    set(changes: Partial<Settings>) {
      settings = { ...settings, ...changes }
    },
    orgs: () => orgs,
    change(changes: Partial<Settings>) {
      settings = { ...settings, ...changes }

      return settingsChanged()
    },
    closeAll() {
      tabs = []
    },
    async sync() {
      const steps = await sync()

      return steps.flatMap((step) =>
        step.action === "none" ? [] : [`${step.id.replace("jam_01", "")} ${step.action}`],
      )
    },
  }
}
