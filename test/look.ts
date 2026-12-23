import { spawn } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { startWorld } from "./support/world.ts"

const APP = "/Applications/OpenCode.app/Contents/MacOS/OpenCode"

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
    text: { type: "boolean" },
  },
})

const [output] = positionals

if (!output) {
  throw new Error('Usage: pnpm look <picture.png> [--at seconds] [--taps \'[{"t":11,"key":"…"}]\'] [--text]')
}

const world = await startWorld()

try {
  const { base, env, home } = world.opencode
  const script = join(home, "taps.json")
  const tree = join(home, "tree.json")
  writeFileSync(script, JSON.stringify([...GROUP_BY_PROJECT, ...JSON.parse(values.taps)]))
  const args = ["--live", "--server", base, "--plugin-dir", join(import.meta.dirname, "../gui"), "--realtime"]
  args.push("--tab-layout", "vertical", "--theme", "dark", "--size", "1300x820")
  args.push("--script", script, "--snap", resolve(output), "--tree", tree, "--at", values.at)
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
      if (text || role === "button") console.log([role, key, text].join("\t"))
    }
  }
} finally {
  await world.stop()
}
