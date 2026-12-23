import assert from "node:assert/strict"
import { after, before, beforeEach, describe, it } from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { DEFAULTS } from "../gui/sync.ts"
import { CAPTAIN, CREW, PLAIN, startWorld, type World } from "./support/world.ts"

const INTERNAL = "project_Demo_Internal"
const NOTES = "ses_jam_01NOTES"
const MINE = "ses_jam_01MINE"

describe("settings", () => {
  let world: World

  before(async () => {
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
  after(() => world?.stop())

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
    world.desktop.set({ hidden: [INTERNAL] })
    await Promise.all([running, world.desktop.syncAgain()])
    assert.deepEqual(await archived(NOTES), [true])
  })
})
