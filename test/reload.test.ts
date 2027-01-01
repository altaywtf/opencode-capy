import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { FakeCapy, serveCapy } from "./support/fake-capy.ts"
import { eventually, openDesktop, startOpenCode, type OpenCode } from "./support/opencode.ts"
import { PLAIN, seed } from "./support/world.ts"

describe("updating the plugin while OpenCode runs", () => {
  const capy = new FakeCapy("capy_fake", "Demo", ["Frontend", "Internal"])
  let service: Awaited<ReturnType<typeof serveCapy>>
  let opencode: OpenCode

  beforeAll(async () => {
    seed(capy)
    service = await serveCapy(capy)
    opencode = await startOpenCode(service.url, { editable: true })
    await opencode.connect(capy.key)
    await openDesktop(opencode).sync()
  })
  afterAll(async () => {
    await opencode?.stop()
    await service?.stop()
  })

  it("sends with the new code, not the code it first loaded", async () => {
    await opencode.prompt(PLAIN, "before")
    await opencode.idle(PLAIN)
    assert.deepEqual(
      capy.posts.map(({ text }) => text),
      ["before"],
    )

    const file = join(opencode.plugin, "src/provider.ts")
    const source = readFileSync(file, "utf8")
    const updated = source.replace(
      "client.send(source.id, { ...message,",
      "client.send(source.id, { ...message, text: `updated ${message.text}`,",
    )
    assert.notEqual(updated, source)
    writeFileSync(file, updated)

    await eventually("the updated code", async () => {
      await opencode.prompt(PLAIN, "after")
      await opencode.idle(PLAIN)

      return capy.posts.some(({ text }) => text === "updated after")
    })
  })
})
