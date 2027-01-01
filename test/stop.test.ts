import assert from "node:assert/strict"
import { afterAll, afterEach, beforeAll, describe, it } from "vite-plus/test"
import { eventually } from "./support/opencode.ts"
import { CAPTAIN, PLAIN, startWorld, type World } from "./support/world.ts"

describe("Stop", () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
    await world.desktop.sync()
    world.desktop.view(PLAIN)
  })
  afterAll(() => world?.stop())
  afterEach(() => {
    world.capy.held = false
  })

  const working = (id: string) => eventually("the run to start", async () => world.capy.get(id).running)

  const stop = (id: string) => world.opencode.api("POST", `/api/session/${id}/interrupt`)

  const replied = (id: string, text: string) =>
    eventually("a reply", async () => (await world.lastReply(id))?.includes(text))

  it("stops the run in Capy, once, and repeats nothing afterwards", async () => {
    world.capy.held = true
    await world.opencode.prompt(PLAIN, "count to 400")
    await working("jam_01PLAIN")
    await stop(PLAIN)
    await eventually("the stop to reach Capy", async () => !world.capy.get("jam_01PLAIN").running)
    world.capy.held = false
    await world.opencode.idle(PLAIN)
    await world.desktop.sync()
    await world.opencode.prompt(PLAIN, "and now this")
    await replied(PLAIN, "and now this")
    await world.opencode.idle(PLAIN)
    await world.desktop.sync()
    await world.opencode.idle(PLAIN)
    assert.deepEqual(world.capy.interrupted, ["jam_01PLAIN"])
    assert.deepEqual(
      world.capy.posts.map(({ text }) => text),
      ["count to 400", "and now this"],
    )
    const lines = (await world.lines(PLAIN)).filter((line) => /count to 400|and now this/.test(line))
    assert.deepEqual(lines, ["user: count to 400", "user: and now this", "reply: You said: and now this. CI is green."])
  })

  it("cancels a message Capy hasn't picked up, and never sends it again", async () => {
    const release = world.capy.holdQueue()
    const interrupts = world.capy.interrupted.length
    const thread = world.capy.get("jam_01PLAIN")
    await world.opencode.prompt(PLAIN, "too early")
    await eventually("the message to wait in Capy", async () => thread.queue.length === 1)
    await stop(PLAIN)
    await eventually("the cancel to reach Capy", async () => thread.queue.length === 0)
    release()
    await world.opencode.idle(PLAIN)
    await world.desktop.sync()
    await world.opencode.prompt(PLAIN, "the right words")
    await replied(PLAIN, "the right words")
    await world.desktop.sync()
    await world.opencode.idle(PLAIN)
    assert.deepEqual(
      (await world.lines(PLAIN)).filter((line) => /too early|the right words/.test(line)),
      ["user: too early", "user: the right words", "reply: You said: the right words. CI is green."],
    )
    assert.ok(!thread.entries.some(({ item }) => item.text.includes("too early")))
    assert.equal(world.capy.interrupted.length, interrupts)
  })

  for (const [what, files] of [
    ["message", []],
    ["message with a file", [{ uri: "data:text/plain;base64,aGk=", name: "hi.txt" }]],
  ] as const) {
    it(`never sends a ${what} stopped on its way out`, async () => {
      await world.opencode.idle(PLAIN)
      const posts = world.capy.posts.length
      const release = world.capy.stall()
      await world.opencode.api("POST", `/api/session/${PLAIN}/prompt`, { text: `stopped ${what}`, files })
      await eventually("the turn to reach Capy", async () => world.capy.stalled === 1)
      await stop(PLAIN)
      await eventually("the stop to reach Capy", async () => world.capy.stalled === 2)
      release()
      await world.opencode.idle(PLAIN)
      await world.opencode.prompt(PLAIN, `after the ${what}`)
      await replied(PLAIN, `after the ${what}`)
      assert.deepEqual(
        world.capy.posts.slice(posts).map(({ text }) => text),
        [`after the ${what}`],
      )
    })
  }

  it("stays quiet while Capy winds down, then answers a correction once", async () => {
    world.capy.held = true
    const release = world.capy.holdStops()
    await world.opencode.prompt(PLAIN, "a long story")
    await working("jam_01PLAIN")
    await stop(PLAIN)
    await eventually("the stop to reach Capy", async () => world.capy.get("jam_01PLAIN").windingDown)
    await world.opencode.idle(PLAIN)
    const before = await world.lines(PLAIN)
    await world.desktop.sync()
    await world.opencode.idle(PLAIN)
    assert.deepEqual(await world.lines(PLAIN), before)
    await world.opencode.prompt(PLAIN, "a short one")
    await eventually("the correction to wait in Capy", async () => world.capy.get("jam_01PLAIN").queue.length === 1)
    world.capy.held = false
    release()
    await replied(PLAIN, "a short one")
    await world.opencode.idle(PLAIN)
    await world.desktop.sync()
    await world.opencode.idle(PLAIN)
    assert.deepEqual((await world.lines(PLAIN)).slice(before.length), [
      "user: a short one",
      "tool: bash",
      "reply: You said: a short one. CI is green.",
    ])
  })

  it("doesn't stop a correction typed right after Stop", async () => {
    const interrupts = world.capy.interrupted.length
    world.capy.held = true
    await world.opencode.prompt(PLAIN, "the wrong task")
    await eventually("the session to follow", async () => world.capy.get("jam_01PLAIN").listeners.size > 0)
    const release = world.capy.stall()
    await stop(PLAIN)
    await eventually("the stop to reach Capy", async () => world.capy.stalled > 0)
    await world.opencode.prompt(PLAIN, "the right task")
    await eventually("the correction", async () => (await world.lines(PLAIN)).at(-1) === "user: the right task")
    release()
    await eventually("the interrupt", async () => world.capy.interrupted.length === interrupts + 1)
    await eventually("the post", async () => world.capy.posts.at(-1)?.text === "the right task")
    world.capy.held = false
    await replied(PLAIN, "the right task")
    await world.opencode.idle(PLAIN)
    assert.ok(!(await world.lines(PLAIN)).some((line) => line.includes("You said: the wrong task")))
  })

  it("stops a new thread's first message once Capy picks it up", async () => {
    world.capy.held = true
    const release = world.capy.holdQueue()
    const { directory } = (await world.opencode.session(PLAIN)).location
    const { data } = await world.opencode.api("POST", "/api/session", { location: { directory } })
    const interrupts = world.capy.interrupted.length
    await world.opencode.prompt(data.id, "a new idea")
    const id = await eventually("the thread", async () => {
      const { metadata } = (await world.opencode.api("GET", `/api/session/${data.id}`)).data
      return metadata?.capy?.threadId as string | undefined
    })
    const { looks } = world.capy.get(id)
    await stop(data.id)
    await world.opencode.idle(data.id)
    await eventually("the plugin to wait for the pickup", async () => world.capy.get(id).looks > looks + 1)
    release()
    await eventually("the stop to reach Capy", async () => world.capy.interrupted.length > interrupts)
    assert.equal(world.capy.interrupted.at(-1), id)
    world.capy.held = false
    await eventually("the thread to rest", async () => !world.capy.get(id).running)
    assert.ok(!world.capy.get(id).entries.some(({ item }) => item.source === "assistant"))
    await world.desktop.sync()
    await world.opencode.idle(data.id)
    await world.opencode.prompt(data.id, "a better idea")
    await replied(data.id, "a better idea")
    await world.desktop.sync()
    await world.opencode.idle(data.id)
    assert.deepEqual(await world.lines(data.id), [
      "user: a new idea",
      "user: a better idea",
      "tool: bash",
      "reply: You said: a better idea. CI is green.",
    ])
  })

  it("leaves Capy working when OpenCode quits", async () => {
    const before = world.capy.interrupted.length
    const run = world.capy.say("jam_01CAPTAIN", "keep going")
    world.desktop.view(CAPTAIN)
    await world.desktop.sync()
    await eventually("the session to follow", async () => world.capy.get("jam_01CAPTAIN").listeners.size > 0)
    await world.opencode.restart()
    assert.equal(world.capy.interrupted.length, before)
    assert.ok(world.capy.get("jam_01CAPTAIN").running)
    run.finish()
  })
})
