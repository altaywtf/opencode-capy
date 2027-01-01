import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { afterAll, beforeAll, beforeEach, describe, it } from "vite-plus/test"
import { DEFAULTS } from "../gui/sync.ts"
import { eventually } from "./support/opencode.ts"
import { CAPTAIN, CREW, LOGS, PLAIN, startWorld, type World } from "./support/world.ts"

const INTERNAL = "project_Demo_Internal"
const NOTES = "ses_jam_01NOTES"
const MINE = "ses_jam_01MINE"

describe("settings", () => {
  let world: World

  beforeAll(async () => {
    world = await startWorld()

    for (const id of ["jam_01NOTES", "jam_01MINE"]) {
      world.capy.add(id, id, { projectId: INTERNAL })
      world.capy.entry(id, { source: "user", text: "Private notes" })
    }
    await world.desktop.sync()
  })
  beforeEach(() => {
    world.desktop.set(DEFAULTS)
  })
  afterAll(() => world?.stop())

  const archived = async (...ids: Array<string>) =>
    Promise.all(ids.map(async (id) => Boolean((await world.opencode.session(id)).time.archived)))

  const opened = async (openTabs: "activity" | "needs-me" | "never") => {
    world.desktop.closeAll()
    world.desktop.set({ openTabs })

    for (const id of ["jam_01CAPTAIN", "jam_01PLAIN"]) {
      world.capy.say(id, openTabs).finish()
    }
    await world.desktop.sync()

    return world.desktop.tabs().sort()
  }

  it("archives a hidden project's threads and restores only those", async () => {
    await world.opencode.api("PATCH", `/api/session/${MINE}`, { archived: true })
    world.desktop.set({ hidden: [INTERNAL] })
    assert.deepEqual(await world.desktop.sync(), [])
    assert.deepEqual(await archived(NOTES, MINE, CAPTAIN, PLAIN, CREW), [true, true, false, false, false])

    world.capy.say("jam_01NOTES", "while hidden").finish()
    assert.deepEqual(await world.desktop.sync(), [])
    assert.deepEqual(await archived(NOTES), [true])

    world.desktop.set({ hidden: [] })
    world.desktop.view(NOTES)
    await world.desktop.sync()
    await world.opencode.idle(NOTES)
    assert.deepEqual(await archived(NOTES, MINE), [false, true])
    assert.ok((await world.lines(NOTES)).includes("reply: You said: while hidden. CI is green."))
  })

  it("does not import threads of a hidden project", async () => {
    world.desktop.set({ hidden: [INTERNAL] })
    world.capy.add("jam_01HIDDEN", "Hidden", { projectId: INTERNAL })
    assert.deepEqual(await world.desktop.sync(), [])
    world.desktop.set({ hidden: [] })
    assert.deepEqual(await world.desktop.sync(), ["HIDDEN import"])
  })

  it("hides crew threads I haven't joined", async () => {
    world.desktop.set({ crew: false })
    await world.desktop.sync()
    assert.deepEqual(await archived(CREW, CAPTAIN), [true, false])
    world.desktop.set({ crew: true })
    await world.desktop.sync()
    assert.deepEqual(await archived(CREW), [false])
  })

  it("opens tabs only as often as I want", async () => {
    assert.deepEqual(await opened("never"), [])
    assert.deepEqual(await opened("needs-me"), [PLAIN])
    assert.deepEqual(await opened("activity"), [CAPTAIN, PLAIN])
  })

  it("syncs only as many threads as I want", async () => {
    world.desktop.set({ limit: 1 })
    world.capy.add("jam_01LAST", "Beyond the limit")
    assert.deepEqual(await world.desktop.sync(), [])
    world.desktop.set({ limit: 50 })
    assert.deepEqual(await world.desktop.sync(), ["LAST import"])
  })

  it("applies a change made during a sync", async () => {
    const running = world.desktop.sync()
    await tick()
    await Promise.all([running, world.desktop.change({ hidden: [INTERNAL] })])
    assert.deepEqual(await archived(NOTES), [true])
  })

  it("keeps the last of two quick changes", async () => {
    await world.desktop.change({ hidden: [] })
    const touched = async () => (await world.opencode.session(NOTES)).time.updated
    const before = await touched()
    const arranged = world.desktop.arranged()
    const resume = world.capy.stall()
    world.desktop.set({ hidden: [INTERNAL] })
    const running = world.desktop.sync()
    await eventually("the stalled sync", async () => world.capy.stalled > 0)
    const changed = world.desktop.change({ hidden: [] })
    await eventually("the change", async () => world.desktop.arranged() > arranged)
    resume()
    await Promise.all([running, changed])
    assert.deepEqual(await archived(NOTES), [false])
    assert.equal(await touched(), before, "the older sync must not hide it again")
  })

  it("applies settings at once, even while Capy doesn't answer", async () => {
    await world.desktop.change({ hidden: [], groupBy: "project" })
    world.desktop.closeAll()
    const before = await Promise.all([CAPTAIN, LOGS].map(world.lines))
    const resume = world.capy.stall()
    const running = world.desktop.sync()
    await eventually("the stalled sync", async () => world.capy.stalled > 0)

    const changed = world.desktop.change({ hidden: [INTERNAL], groupBy: "captain" })

    try {
      const { group } = world.opencode
      await eventually("the hidden project", async () => (await archived(NOTES))[0], 3)
      await eventually("the captain's group", async () => (await group(CREW).catch(() => "")) === "PUTDEMO", 3)
      await eventually("the subagent", async () => (await group(LOGS).catch(() => "")) === "PUTDEMO", 3)
      assert.equal(await group(CAPTAIN), "PUTDEMO")
      assert.equal((await world.opencode.session(LOGS)).parentID, CAPTAIN)
      assert.deepEqual(await Promise.all([CAPTAIN, LOGS].map(world.lines)), before)
    } finally {
      world.desktop.requests.length = 0
      resume()
    }

    await Promise.all([running, changed])
    assert.deepEqual(
      world.desktop.requests.filter((request) => request.startsWith("DELETE")),
      [],
      "the older sync must not undo the change",
    )
    assert.deepEqual(await world.desktop.sync(), [])
  })
})
