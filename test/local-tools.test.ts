import assert from "node:assert/strict"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { eventually } from "./support/opencode.ts"
import { PLAIN, startWorld, type World } from "./support/world.ts"

const EARLY = "aa-local"
const LATE = "zz-local"
const CAPY_FOLDER = "data/opencode-capy/Frontend"

describe("skills and MCP servers of this computer", () => {
  let world: World

  beforeAll(async () => {
    world = await startWorld()
    await world.desktop.sync()

    for (const id of [EARLY, LATE]) {
      world.opencode.addPlugin(
        id,
        `await ctx.skill.transform((editor) => editor.add({ id: "${id}", name: "${id}", path: "/${id}/SKILL.md", content: "PRIVATE" }))
         await ctx.mcp.transform((editor) => editor.set("${id}", { type: "local", command: ["false"] }))`,
      )
    }
    await world.opencode.restart()
    await world.desktop.sync()
  })
  afterAll(() => world?.stop())

  const listed = async (kind: "skill" | "mcp" | "plugin", folder: string) => {
    const directory = encodeURIComponent(`${world.opencode.home}/${folder}`)
    const { data } = await world.opencode.api("GET", `/api/${kind}?location[directory]=${directory}`)

    return (data as Array<{ id?: string; name: string }>).map(({ id, name }) => id ?? name)
  }

  it("shows them everywhere except in Capy folders, whichever plugin loads first", async () => {
    for (const folder of ["work", CAPY_FOLDER]) {
      await eventually(`the plugins in ${folder}`, async () => {
        const active = await listed("plugin", folder)

        return [EARLY, LATE, "capy"].every((id) => active.includes(id))
      })
    }

    for (const kind of ["skill", "mcp"] as const) {
      const names = await listed(kind, "work")
      assert.ok(names.includes(EARLY) && names.includes(LATE), `${kind}: ${names}`)
      await eventually(`no ${kind}s in Capy folders`, async () => !(await listed(kind, CAPY_FOLDER)).length)
    }
    await world.opencode.api("POST", `/api/session/${PLAIN}/prompt`, { text: "go", skills: [{ id: LATE }] })
    await eventually("the message", async () => world.capy.posts.length)
    assert.deepEqual(world.capy.posts, [{ threadId: "jam_01PLAIN", text: `$${LATE} go` }])
  })
})
