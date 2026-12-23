import { execFileSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const root = join(import.meta.dirname, "..")
const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config")
const target = join(config, "opencode/plugins/capy")
const SHIPPED = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "src", "gui", "assets"]

const run = (command: string, args: Array<string>, cwd = root) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })

if (run("git", ["status", "--porcelain"]).trim()) {
  throw new Error("Commit your changes first. Only committed files are installed.")
}

const get = (path: string) => JSON.parse(run("opencode", ["api", "get", path])).data

const runsInCapy = (id: string) => {
  const { location } = get(`/api/session/${id}`) as { location: { directory: string } }

  return basename(dirname(location.directory)) === "opencode-capy"
}

if (Object.keys(get("/api/session/active")).some(runsInCapy)) {
  throw new Error("A Capy session is running. Install again when it finishes.")
}

const started = () => {
  try {
    const { data } = JSON.parse(run("opencode", ["api", "get", "/api/plugin"]))
    return data.some(
      (plugin: { source?: { path?: string }; state: { status: string } }) =>
        plugin.source?.path === target && plugin.state.status === "active",
    )
  } catch {
    return false
  }
}

const staging = mkdtempSync(join(config, ".opencode-capy-"))
const previous = `${staging}-previous`

try {
  run("git", ["archive", "--output", join(staging, "plugin.tar"), "HEAD", ...SHIPPED])
  run("tar", ["-xf", "plugin.tar"], staging)
  rmSync(join(staging, "plugin.tar"))
  run("pnpm", ["install", "--prod", "--frozen-lockfile", "--ignore-scripts"], staging)
  mkdirSync(dirname(target), { recursive: true })

  if (existsSync(target) || lstatSync(target, { throwIfNoEntry: false })) {
    renameSync(target, previous)
  }
  renameSync(staging, target)
} finally {
  rmSync(staging, { recursive: true, force: true })
  rmSync(previous, { recursive: true, force: true })
}

await sleep(2000)

for (let attempt = 0; !started(); attempt++) {
  if (attempt === 10) {
    throw new Error(`OpenCode did not load ${target}. Restart OpenCode, then check Settings › Plugins.`)
  }
  await sleep(1000)
}

console.log(`Installed ${run("git", ["rev-parse", "--short", "HEAD"]).trim()} in ${target}`)
console.log("If OpenCode asks to enable the Capy plugin, choose Enable. Threads don't sync until you do.")
