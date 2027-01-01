import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { it } from "vite-plus/test"

it("gui plugin version matches package.json", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
  const manifest = readFileSync(new URL("../gui/plugin.toml", import.meta.url), "utf8")
  assert.equal(manifest.match(/^version = "([^"]+)"$/m)?.[1], pkg.version)
})
