import { spawn } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { FakeCapy } from "./support/fake-capy.ts"
import { startWorld } from "./support/world.ts"

const APP = process.platform === "darwin" ? "/Applications/OpenCode.app/Contents/MacOS/OpenCode" : "/usr/bin/opencode"

const GROUP_BY_PROJECT = [
  { t: 8, key: "navigation-view" },
  { t: 8.7, key: "popup-item-navv:manualGroupBy" },
  { t: 9.4, key: "popup-item-navv:manualGroupBy:project" },
]

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    taps: { type: "string", default: "[]" },
    at: { type: "string", default: "20" },
    scale: { type: "string", default: "1" },
    text: { type: "boolean" },
  },
})

const [output] = positionals

if (!output) {
  throw new Error('Usage: pnpm look <picture.png> [--at seconds] [--taps \'[{"t":11,"key":"…"}]\'] [--text]')
}

const acme = new FakeCapy("capy_acme", "Acme", ["Frontend", "Website"])
acme.add("jam_01ACME", "Acme launch page")
acme.entry("jam_01ACME", { source: "user", text: "Draft the launch page" })

const world = await startWorld(acme)
world.capy.balance = 42.5
world.capy.abilities = JSON.stringify({
  skills: { deploy: "Deploys the app to staging or production.", "verify-players": "Checks the video players." },
  servers: ["notion", "sentry"],
})
world.capy.ask("jam_01PLAIN", "conversation", "Two pages are stale. Delete them, or update them first?")

try {
  await world.opencode.connect(acme.key, "Acme")
  const { base, env, home } = world.opencode
  const script = join(home, "taps.json")
  const tree = join(home, "tree.json")
  writeFileSync(script, JSON.stringify([...GROUP_BY_PROJECT, ...JSON.parse(values.taps)]))
  const args = ["--live", "--server", base, "--plugin-dir", join(import.meta.dirname, "../gui"), "--realtime"]
  args.push("--tab-layout", "vertical", "--theme", "dark", "--size", "1300x820")
  args.push("--script", script, "--snap", resolve(output), "--tree", tree, "--at", values.at)

  if (process.platform === "linux") {
    args.push("--fps", "6", "--scale", values.scale)
  }
  const app = spawn(APP, args, { env, stdio: "ignore", timeout: (Number(values.at) + 60) * 1000 })
  const code = await new Promise((done) => app.on("exit", done))

  if (code !== 0) {
    throw new Error(`OpenCode exited with ${code}`)
  }
  if (values.text) {
    const { elements } = JSON.parse(readFileSync(tree, "utf8")) as {
      elements: Array<{ key?: string; role: string; text?: string }>
    }

    for (const { key, role, text } of elements) {
      if (text || key) console.log([role, key, text].join("\t"))
    }
  }
} finally {
  await world.stop()
}
