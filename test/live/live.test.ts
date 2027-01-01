import assert from "node:assert/strict"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { openDesktop, startOpenCode, type OpenCode } from "../support/opencode.ts"
import { gateCapy } from "../support/gated-capy.ts"

const key = process.env.CAPY_API_KEY

if (!key) {
  throw new Error("CAPY_API_KEY is missing. See Contributing in the README.")
}

describe("real Capy, read-only", () => {
  let capy: Awaited<ReturnType<typeof gateCapy>>
  let opencode: OpenCode
  let desktop: ReturnType<typeof openDesktop>
  let ids: Array<string> = []

  beforeAll(async () => {
    capy = await gateCapy("https://api.capy.ai")
    opencode = await startOpenCode(`${capy.url}/api/v1`)
    await opencode.connect(key)
    desktop = openDesktop(opencode)
  })
  afterAll(async () => {
    await opencode?.stop()
    await capy?.stop()
  })

  it("imports every thread it lists", async () => {
    const actions = await desktop.sync()
    assert.ok(actions.length > 0)
    assert.ok(actions.every((action) => action.endsWith(" import")))
    ids = actions.map((action) => `ses_jam_01${action.split(" ")[0]}`)
    console.log(`${ids.length} sessions`)
  })

  it("fills every session with messages and a Capy model", async () => {
    for (const id of ids) {
      assert.ok((await opencode.messages(id)).length > 0, `${id} is empty`)
      assert.ok((await opencode.session(id)).model?.id, `${id} has no model`)
    }
  })

  it("links only to sessions that exist", async () => {
    let links = 0

    for (const id of ids) {
      for (const { to } of await opencode.links(id)) {
        assert.ok(to && (await opencode.session(to)), `${id} links to a missing session`)
        links++
      }
    }
    console.log(`${links} links`)
  })

  it("makes every subagent reachable from its parent", async () => {
    for (const id of ids) {
      const { parentID } = await opencode.session(id)

      if (parentID) {
        assert.ok(
          (await opencode.links(parentID)).some(({ to }) => to === id),
          `${id} has no row in its parent`,
        )
      }
    }
  })

  it("does not import anything twice", async () => {
    const again = await desktop.sync()
    assert.deepEqual(
      again.filter((action) => ids.includes(`ses_jam_01${action.split(" ")[0]}`)),
      [],
    )
  })

  it("never tried to write to Capy", () => {
    assert.deepEqual(capy.blocked, [])
  })
})
