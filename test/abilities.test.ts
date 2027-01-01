import assert from "node:assert/strict"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { parseAbilities, smallModel } from "../src/abilities.ts"
import { nameSkills } from "../src/tools.ts"
import { eventually } from "./support/opencode.ts"
import { PLAIN, startWorld, type World } from "./support/world.ts"

const ANSWER = JSON.stringify({
  skills: { "verify-players": "Checks the players.", deploy: "Deploys the app.", "not a name": "x" },
  servers: ["sentry", "notion", "sentry"],
})

describe("what Capy threads can use", () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
    await world.desktop.sync()
    world.desktop.view(PLAIN)
  })
  afterAll(() => world?.stop())

  const project = "project_Demo_Frontend"

  const check = async () =>
    (await world.opencode.api("POST", "/api/rpc/capy/check", { input: { project } })).output as {
      done?: boolean
      error?: string
    }

  const skills = async (folder: string) => {
    const directory = encodeURIComponent(`${world.opencode.home}/data/opencode-capy/${folder}`)
    const { data } = await world.opencode.api("GET", `/api/skill?location[directory]=${directory}`)

    return (data as Array<{ name: string }>).map(({ name }) => name).sort()
  }

  const offers = (...names: Array<string>) =>
    eventually(`exactly the skills ${names}`, async () => (await skills("Frontend")).join() === names.join())

  it("asks one private thread, archives it and never shows it", async () => {
    world.capy.abilities = ANSWER
    const sessions = world.capy.threads.size
    await offers()
    const answer = world.capy.holdCreates()
    const first = check()
    await eventually("the first check", async () => world.capy.created.length === 1)
    const second = check()
    await world.opencode.api("POST", "/api/rpc/capy/icon", { input: {} })
    answer()
    assert.deepEqual(await Promise.all([first, second]), [{ done: true }, { done: true }])
    assert.equal(world.capy.created.length, 1)
    assert.equal(world.capy.created[0].visibility, "private")
    const [thread] = [...world.capy.threads.values()].slice(sessions)
    assert.equal(thread.info.archived, true)
    thread.info.archived = false
    assert.deepEqual(await world.desktop.sync(), [])
    thread.info.archived = true
  })

  it("offers the project's skills in its folder and lists its servers", async () => {
    await offers("deploy", "verify-players")
    const [{ projects }] = world.desktop.orgs()
    const { checkedAt, ...frontend } = projects.find(({ id }) => id === project) ?? {}
    assert.ok(checkedAt)
    assert.deepEqual(frontend, { id: project, name: "Frontend", skills: 2, servers: ["notion", "sentry"] })
  })

  it("sends a picked skill by name, never its contents", async () => {
    await world.opencode.api("POST", `/api/session/${PLAIN}/prompt`, {
      text: "please @deploy now",
      skills: [{ id: "deploy", mention: { start: 7, end: 14, text: "@deploy" } }],
    })
    await eventually("a reply", async () => (await world.lastReply(PLAIN))?.includes("$deploy"))
    assert.deepEqual(world.capy.posts, [{ threadId: "jam_01PLAIN", text: "please $deploy now" }])
  })

  it("keeps them after a restart", async () => {
    await world.opencode.restart()
    await world.desktop.sync()
    await offers("deploy", "verify-players")
  })

  it("explains an answer it can't read and keeps the last good one", async () => {
    world.capy.abilities = "I can use many things."
    const before = world.capy.created.length
    assert.match((await check()).error ?? "", /wasn't a list of skills/)
    await offers("deploy", "verify-players")
    world.capy.abilities = ANSWER
    assert.deepEqual(await check(), { done: true })
    assert.equal(world.capy.created.length, before + 2)
  })
})

const at = (text: string, name: string) => {
  const start = text.indexOf(`@${name}`)

  return { id: name, mention: { start, end: start + name.length + 1, text: `@${name}` } }
}

describe("reading Capy's answer", () => {
  it("accepts JSON inside other text and drops names it can't use", () => {
    assert.deepEqual(parseAbilities(`Here:\n\`\`\`json\n${ANSWER}\n\`\`\``, 5), {
      checkedAt: 5,
      skills: [
        { name: "deploy", description: "Deploys the app." },
        { name: "verify-players", description: "Checks the players." },
      ],
      servers: ["notion", "sentry"],
    })
    assert.throws(() => parseAbilities("[]"), /wasn't a list/)
    assert.throws(() => parseAbilities('{"skills":["deploy"]}'), /wasn't a list/)
  })

  it("picks the newest small model, or the default", () => {
    const models = ["a/haiku-4-5", "a/opus-9", "a/haiku-5-5"].map((id) => ({ id, name: id, reasoningModes: ["low"] }))
    assert.deepEqual(smallModel(models, "a/opus-9"), { modelId: "a/haiku-5-5", reasoningMode: "low" })
    assert.deepEqual(smallModel([], "a/opus-9"), { modelId: "a/opus-9" })
  })

  it("rewrites every picked skill, also without a place in the text", () => {
    const text = "@a then @bb"
    assert.equal(nameSkills(text, [at(text, "a"), at(text, "bb")]), "$a then $bb")
    assert.equal(nameSkills("go", [{ id: "a" }, { id: "b" }]), "$a $b go")
  })
})
