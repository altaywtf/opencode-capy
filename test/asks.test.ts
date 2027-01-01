import assert from "node:assert/strict"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { eventually } from "./support/opencode.ts"
import { CAPTAIN, PLAIN, startWorld, type World } from "./support/world.ts"

type Form = { id: string; metadata: { kind: string }; fields: Array<{ key: string; description: string }> }

describe("when Capy needs me", () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
    await world.desktop.sync()
    world.desktop.view(PLAIN)
  })
  afterAll(() => world?.stop())

  const forms = async (id: string): Promise<Array<Form>> =>
    (await world.opencode.api("GET", `/api/session/${id}/form`)).data

  const asked = async (id: string, text: string) => {
    await world.desktop.sync()

    return eventually(text, async () => (await forms(id)).find(({ fields }) => fields[0].description === text))
  }

  it("asks me in OpenCode and sends my answer as my message", async () => {
    world.capy.ask("jam_01PLAIN", "conversation", "Which colour?")
    const form = await asked(PLAIN, "Which colour?")
    assert.equal(form.metadata.kind, "question")
    await world.desktop.sync()
    assert.equal((await forms(PLAIN)).length, 1)
    await world.opencode.api("POST", `/api/session/${PLAIN}/form/${form.id}/reply`, { answer: { answer: "Blue" } })
    await eventually("a reply", async () => (await world.lastReply(PLAIN))?.includes("Blue"))
    assert.deepEqual(world.capy.posts, [{ threadId: "jam_01PLAIN", text: "Blue" }])
    await world.opencode.idle(PLAIN)
    await world.desktop.sync()
    assert.deepEqual(await forms(PLAIN), [])
  })

  it("shows a question as soon as its thread appears", async () => {
    world.capy.add("jam_01NEW", "New thread")
    world.capy.entry("jam_01NEW", { source: "user", text: "Decide" })
    world.capy.ask("jam_01NEW", "conversation", "Now or later?")
    assert.deepEqual(await world.desktop.sync(), ["NEW import"])
    assert.equal((await forms("ses_jam_01NEW"))[0]?.fields[0].description, "Now or later?")
  })

  it("asks once more when Capy asks the same question again", async () => {
    world.capy.ask("jam_01PLAIN", "conversation", "Which colour?")
    const form = await asked(PLAIN, "Which colour?")
    await world.opencode.api("DELETE", `/api/session/${PLAIN}/form/${form.id}`)
    await world.desktop.sync()
    await world.desktop.sync()
    assert.deepEqual(await forms(PLAIN), [])
    assert.equal(world.capy.posts.length, 1)
  })

  it("withdraws a question somebody answered in Capy", async () => {
    world.capy.ask("jam_01CAPTAIN", "conversation", "Ship it?")
    await asked(CAPTAIN, "Ship it?")
    const { info } = world.capy.get("jam_01CAPTAIN")
    info.needsYou = false
    info.ask = null
    await world.desktop.sync()
    await eventually("no question", async () => !(await forms(CAPTAIN)).length)
    assert.equal(world.capy.posts.length, 1)
  })

  it("says why a thread is stuck when only Capy can resolve it", async () => {
    world.desktop.view(CAPTAIN)
    world.capy.ask("jam_01CAPTAIN", "credits", "Add credits to resume this thread")
    await world.desktop.sync()
    await eventually("the reason", async () =>
      (await world.lastReply(CAPTAIN))?.includes("Capy needs you:** Add credits to resume this thread"),
    )
    assert.deepEqual(await forms(CAPTAIN), [])
  })
})
