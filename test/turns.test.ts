import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import { OPUS, TERRA } from "./support/fake-capy.ts"
import { eventually, openDesktop } from "./support/opencode.ts"
import { CAPTAIN, CREW, LOGS, PLAIN, startWorld, type World } from "./support/world.ts"

const said = (text: string) => `reply: You said: ${text}. CI is green.`

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

describe("turns", () => {
  let world: World
  before(async () => {
    world = await startWorld()
    await world.desktop.sync()
    world.desktop.view(CAPTAIN)
  })
  after(() => world?.stop())

  const settle = async (id: string, line: string) => {
    await eventually(line, async () => (await world.lines(id)).includes(line))
    await world.opencode.idle(id)
  }

  it("sends my message and keeps the thread's model", async () => {
    await world.opencode.prompt(CAPTAIN, "first")
    await settle(CAPTAIN, said("first"))
    assert.deepEqual(world.capy.posts, [{ threadId: "jam_01CAPTAIN", text: "first" }])
    assert.deepEqual(await world.desktop.sync(), [])
    assert.equal((await world.lines(CAPTAIN)).filter((line) => line === said("first")).length, 1)
  })

  it("sends the model and effort I pick", async () => {
    await world.opencode.api("POST", `/api/session/${CAPTAIN}/model`, {
      model: { providerID: "capy", id: TERRA, variant: "high" },
    })
    await world.opencode.prompt(CAPTAIN, "second")
    await settle(CAPTAIN, said("second"))
    assert.deepEqual(world.capy.posts.at(-1)?.model, { modelId: TERRA, reasoningMode: "high" })
    await world.desktop.sync()
    assert.deepEqual((await world.opencode.session(CAPTAIN)).model?.id, TERRA)
  })

  it("appends what others wrote, turn by turn, with the new model", async () => {
    for (const text of ["one", "two", "three"]) {
      world.capy.say("jam_01CAPTAIN", text, { model: OPUS }).finish()
    }
    assert.deepEqual(await world.desktop.sync(), [])
    await settle(CAPTAIN, said("three"))
    const lines = (await world.lines(CAPTAIN)).filter((line) => /one|two|three/.test(line))
    assert.deepEqual(
      lines,
      ["one", "two", "three"].flatMap((text) => [`user: **Teammate:** ${text}`, said(text)]),
    )
    assert.equal((await world.opencode.session(CAPTAIN)).model?.id, OPUS)
    assert.deepEqual(await world.desktop.sync(), [])
  })

  it("follows a running turn once, even with two windows, and quotes what is said meanwhile", async () => {
    const run = world.capy.say("jam_01CAPTAIN", "mid-run")
    const second = openDesktop(world.opencode)
    second.view(CAPTAIN)
    await Promise.all([world.desktop.sync(), second.sync()])
    run.step(4)
    world.capy.say("jam_01CAPTAIN", "steer")
    run.finish()
    await eventually("the reply", async () =>
      (await world.lines(CAPTAIN)).some((line) => line.includes("> **Teammate:** steer")),
    )
    await world.opencode.idle(CAPTAIN)
    const lines = await world.lines(CAPTAIN)
    assert.equal(lines.filter((line) => line === "user: **Teammate:** mid-run").length, 1)
    assert.equal(lines.filter((line) => line.includes("steer")).length, 1)
  })

  it("completes a reply it joined halfway", async () => {
    const run = world.capy.say("jam_01PLAIN", "lossy", { hideDrafts: true })
    run.step(4)
    world.desktop.view(PLAIN)
    await world.desktop.sync()
    await eventually("the stream", async () => world.capy.get("jam_01PLAIN").listeners.size > 0)
    run.finish()
    await settle(PLAIN, said("lossy"))
    world.desktop.view(CAPTAIN)
  })

  it("replaces a closed thread, but appends when it has subagents", async () => {
    world.desktop.closeAll()
    world.capy.say("jam_01PLAIN", "plain").finish()
    world.capy.say("jam_01CAPTAIN", "closed").finish()
    assert.deepEqual(await world.desktop.sync(), ["PLAIN replace"])
    await settle(CAPTAIN, said("closed"))
    assert.equal((await world.opencode.session(LOGS)).parentID, CAPTAIN)
  })

  it("shows crew and subagents as the captain starts them", async () => {
    world.desktop.view(CAPTAIN)
    const run = world.capy.say("jam_01CAPTAIN", "go", { spawn: "jam_01WATCH", dispatch: "jam_01PRS" })
    await world.desktop.sync()
    await eventually("the stream", async () => world.capy.get("jam_01CAPTAIN").listeners.size > 0)
    run.finish()
    await settle(CAPTAIN, said("go"))
    assert.deepEqual((await world.opencode.links(CAPTAIN)).slice(-2), [
      { to: "ses_jam_01WATCH", kind: "subagent", title: "Watch the rollout" },
      { to: "ses_jam_01PRS", kind: "crew", title: "Stop the noisy PRs" },
    ])
    assert.deepEqual((await world.desktop.sync()).sort(), ["PRS import", "WATCH import"])
    assert.equal((await world.lines("ses_jam_01PRS"))[0], "user: **PUTDEMO:** Stop the noisy PRs")

    const watch = world.capy.run("jam_01WATCH", "watching")
    await world.desktop.sync()
    watch.finish()
    await settle("ses_jam_01WATCH", said("watching"))
  })

  it("imports a subagent my own message started", async () => {
    await world.opencode.prompt(CAPTAIN, "spawn jam_01MINE")
    await settle(CAPTAIN, said("spawn jam_01MINE"))
    assert.deepEqual(await world.desktop.sync(), ["MINE import"])
  })

  it("never repeats a link and never disturbs the captain", async () => {
    world.capy.run("jam_01MINE", "done").finish()
    await world.desktop.sync()
    await world.opencode.idle("ses_jam_01MINE")
    await world.desktop.sync()
    await world.opencode.idle(CAPTAIN)
    const links = (await world.opencode.links(CAPTAIN)).map(({ to }) => to)
    assert.deepEqual(links.sort(), [CREW, LOGS, "ses_jam_01MINE", "ses_jam_01PRS", "ses_jam_01WATCH"].sort())
    const noise = (await world.opencode.messages(CAPTAIN)).filter(({ type, error }) => type === "synthetic" || error)
    assert.deepEqual(noise, [])
  })

  it("regroups by captain and back without losing subagents", async () => {
    const { group, session } = world.opencode
    world.desktop.closeAll()
    world.desktop.view(CAPTAIN)
    world.desktop.set({ groupBy: "captain" })
    assert.deepEqual((await world.desktop.sync()).sort(), ["CREW move", "PRS move"])
    assert.equal(await group(CAPTAIN), "Frontend")
    world.desktop.closeAll()
    assert.deepEqual((await world.desktop.sync())[0], "CAPTAIN move")
    assert.deepEqual(await Promise.all([CAPTAIN, CREW, LOGS, PLAIN].map(group)), [
      "PUTDEMO",
      "PUTDEMO",
      "PUTDEMO",
      "Frontend",
    ])
    assert.deepEqual(await world.desktop.sync(), [])
    world.desktop.set({ groupBy: "project" })
    await world.desktop.sync()
    assert.deepEqual(await Promise.all([CAPTAIN, CREW, LOGS].map(group)), ["Frontend", "Frontend", "Frontend"])
    assert.equal((await session(LOGS)).parentID, CAPTAIN)
    assert.deepEqual(await world.desktop.sync(), [])
  })

  it("regroups while a subagent works, without losing its reply", async () => {
    const deploy = "ses_jam_01DEPLOY"
    const groups = () => Promise.all([CAPTAIN, deploy].map(world.opencode.group))
    world.capy.say("jam_01CAPTAIN", "deploy", { spawn: "jam_01DEPLOY" }).finish()
    await world.desktop.sync()
    await settle(CAPTAIN, said("deploy"))
    const run = world.capy.run("jam_01DEPLOY", "deploying")
    await world.desktop.sync()
    await eventually("the stream", async () => world.capy.get("jam_01DEPLOY").listeners.size > 0)
    run.step(4)
    await world.desktop.change({ groupBy: "captain" })
    assert.deepEqual(await groups(), ["PUTDEMO", "PUTDEMO"])
    run.finish()
    await settle(deploy, said("deploying"))
    await world.desktop.change({ groupBy: "project" })
    assert.deepEqual(await groups(), ["Frontend", "Frontend"])
    assert.equal((await world.lines(deploy)).filter((line) => line === said("deploying")).length, 1)
  })

  it("reports a refused message at once, without retrying", async () => {
    const before = world.capy.posts.length
    world.capy.refused.add("jam_01PLAIN")
    await world.opencode.prompt(PLAIN, "refused")
    assert.match((await world.lastError(PLAIN)) ?? "", /Your message was not sent.*404 capy\/ThreadNotFound/)
    await world.opencode.idle(PLAIN)
    world.capy.refused.clear()
    await world.opencode.prompt(PLAIN, "accepted")
    await settle(PLAIN, said("accepted"))
    assert.deepEqual(
      world.capy.posts.slice(before).map(({ text }) => text),
      ["accepted"],
    )
  })

  it("refuses an attachment without blocking the next message", async () => {
    const before = world.capy.posts.length
    await world.opencode.api("POST", `/api/session/${PLAIN}/prompt`, {
      text: "with a file",
      files: [{ uri: `data:image/png;base64,${PIXEL}`, name: "pixel.png" }],
    })
    await world.opencode.idle(PLAIN)
    assert.match((await world.lastError(PLAIN)) ?? "", /Attachments don't reach Capy/)
    await world.opencode.prompt(PLAIN, "text only")
    await settle(PLAIN, said("text only"))
    assert.deepEqual(
      world.capy.posts.slice(before).map(({ text }) => text),
      ["text only"],
    )
  })

  it("never posts from subagents, forks or other sessions", async () => {
    const before = world.capy.posts.length
    await world.opencode.prompt(LOGS, "hello subagent")
    assert.match(await world.lastError(LOGS), /read-only/)
    const fork = (await world.opencode.api("POST", `/api/session/${CAPTAIN}/fork`, {})).data.id
    await world.opencode.prompt(fork, "hello fork")
    assert.match(await world.lastError(fork), /only work in sessions that mirror/)
    assert.equal(world.capy.posts.length, before)
    assert.deepEqual(
      world.capy.posts.map(({ text }) => text),
      ["first", "second", "spawn jam_01MINE", "accepted", "text only"],
    )
  })
})
