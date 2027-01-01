import assert from "node:assert/strict"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { eventually } from "./support/opencode.ts"
import { CAPTAIN, startWorld, type World } from "./support/world.ts"

const FRONTEND = "project_Demo_Frontend"

describe("new threads", () => {
  let world: World

  beforeAll(async () => {
    world = await startWorld()
    await world.desktop.sync()
  })
  afterAll(() => world?.stop())

  const open = async (near = CAPTAIN) => {
    const { api, session } = world.opencode
    const { location, model } = await session(near)
    const { data } = await api("POST", "/api/session", { location, model })

    return data.id as string
  }
  const reply = async (id: string, text: string) => {
    await eventually(`a reply to ${text}`, async () =>
      (await world.lines(id)).includes(`reply: You said: ${text}. CI is green.`),
    )
    await world.opencode.idle(id)
  }
  const threads = () => [...world.capy.threads.keys()]

  it("starts a Capy thread from my first message", async () => {
    const id = await open()
    await world.opencode.prompt(id, "start here")
    await reply(id, "start here")
    const [{ requestId, ...created }] = world.capy.created
    assert.ok(requestId)
    assert.deepEqual(created, {
      message: "start here",
      model: { modelId: "anthropic/claude-opus-5-6" },
      projectId: FRONTEND,
    })
    assert.equal(world.capy.created.length, 1)
    assert.equal((await world.lines(id)).filter((line) => line.includes("start here")).length, 2)

    assert.deepEqual(await world.desktop.sync(), [])
    await world.opencode.prompt(id, "go on")
    await reply(id, "go on")
    assert.deepEqual(world.capy.posts.at(-1)?.threadId, threads().at(-1))
    assert.equal((await world.opencode.session(id)).title, "About start here")
  })

  it("keeps one session for the thread through syncs, reloads and regrouping", async () => {
    const id = await open()
    await world.opencode.prompt(id, "one session")
    await reply(id, "one session")
    const thread = threads().at(-1)!
    world.capy.say(thread, "from the web").finish()
    await world.desktop.sync()
    await reply(id, "from the web")
    await world.desktop.change({ groupBy: "captain" })
    await world.desktop.change({ groupBy: "project" })
    await assert.rejects(world.opencode.session(`ses_${thread}`))
    assert.equal(await world.opencode.group(id), "Frontend")
    assert.deepEqual(await world.desktop.sync(), [])
  })

  it("still knows its thread after OpenCode restarts", async () => {
    const id = await open()
    await world.opencode.prompt(id, "before the restart")
    await reply(id, "before the restart")
    const thread = threads().at(-1)!
    await world.opencode.restart()
    assert.deepEqual(await world.desktop.sync(), [])
    await assert.rejects(world.opencode.session(`ses_${thread}`))
    const created = world.capy.created.length
    await world.opencode.prompt(id, "after the restart")
    await reply(id, "after the restart")
    assert.equal(world.capy.created.length, created)
    assert.equal(world.capy.posts.at(-1)?.threadId, thread)
  })

  it("does not import the thread twice when a sync runs while it starts", async () => {
    const id = await open()
    const release = world.capy.holdCreates()
    const before = threads().length
    await world.opencode.prompt(id, "slow start")
    await eventually("the thread in Capy", async () => threads().length > before)
    const thread = threads().at(-1)!
    assert.deepEqual(await world.desktop.sync(), [])
    release()
    await reply(id, "slow start")
    assert.deepEqual(await world.desktop.sync(), [])
    await assert.rejects(world.opencode.session(`ses_${thread}`))
  })

  it("never starts or posts twice when an answer gets lost", async () => {
    for (const lost of ["create", "stream"] as const) {
      const id = await open()
      const [created, posted] = [world.capy.created.length, world.capy.posts.length]
      world.capy.loseNext = lost
      await world.opencode.prompt(id, `lost ${lost}`)
      await reply(id, `lost ${lost}`)
      assert.equal(world.capy.created.length, created + 1)
      assert.equal(world.capy.posts.length, posted)
      assert.equal((await world.lines(id)).filter((line) => line.includes(`lost ${lost}`)).length, 2)
    }
  })

  it("reports a refused start at once and starts over with the next message", async () => {
    const id = await open()
    const created = world.capy.created.length
    world.capy.refused.add("create")
    await world.opencode.prompt(id, "refused")
    assert.match((await world.lastError(id)) ?? "", /Your message was not sent.*ModelSelection.Rejected/)
    await world.opencode.idle(id)
    world.capy.refused.clear()
    await world.opencode.prompt(id, "second try")
    await reply(id, "second try")
    assert.deepEqual(
      world.capy.created.slice(created).map(({ message }) => message),
      ["second try"],
    )
  })

  it("adds a thread started in a captain's group to its crew", async () => {
    world.desktop.closeAll()
    await world.desktop.change({ groupBy: "captain" })
    assert.equal(await world.opencode.group(CAPTAIN), "PUTDEMO")
    const id = await open()
    await world.opencode.prompt(id, "join the crew")
    await reply(id, "join the crew")
    const { captainId, projectId } = world.capy.created.at(-1)!
    assert.deepEqual({ captainId, projectId }, { captainId: "jam_01CAPTAIN", projectId: FRONTEND })
    await world.desktop.change({ groupBy: "project" })
    assert.equal(await world.opencode.group(id), "Frontend")
  })

  it("never starts a thread from a fork", async () => {
    const id = await open()
    await world.opencode.prompt(id, "original")
    await reply(id, "original")
    const [created, posted] = [world.capy.created.length, world.capy.posts.length]

    for (const source of [id, CAPTAIN]) {
      const { data } = await world.opencode.api("POST", `/api/session/${source}/fork`, {})
      await world.opencode.prompt(data.id, "from a fork")
      assert.match((await world.lastError(data.id)) ?? "", /can't write to Capy/)
    }
    assert.deepEqual([world.capy.created.length, world.capy.posts.length], [created, posted])
  })
})
