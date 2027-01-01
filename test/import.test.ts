import assert from "node:assert/strict"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { OPUS } from "./support/fake-capy.ts"
import { eventually } from "./support/opencode.ts"
import { CAPTAIN, CREW, LOGS, PLAIN, startWorld, type World } from "./support/world.ts"

describe("importing threads", () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(() => world?.stop())

  it("imports my threads, my captains' crew and their subagents once", async () => {
    assert.deepEqual(await world.desktop.sync(), [
      "CAPTAIN import",
      "LOGS import",
      "KEY import",
      "PLAIN import",
      "CREW import",
    ])
    assert.deepEqual(await world.desktop.sync(), [])
  })

  it("groups threads by Capy project and nests subagents", async () => {
    const { group, session } = world.opencode
    assert.deepEqual(await Promise.all([CAPTAIN, CREW, PLAIN].map(group)), ["Frontend", "Frontend", "Frontend"])
    assert.equal((await session(LOGS)).parentID, CAPTAIN)
    assert.equal((await session("ses_jam_01KEY")).parentID, LOGS)
  })

  it("opens tabs only for threads that want attention", () => {
    assert.deepEqual(world.desktop.tabs().sort(), [CAPTAIN, PLAIN])
  })

  it("links crew and subagents from the captain, even ones older than the transcript", async () => {
    assert.deepEqual(await world.opencode.links(CAPTAIN), [
      { to: LOGS, kind: "subagent", title: "Read the nightly logs" },
      { to: CREW, kind: "crew", title: "Fix subtitle offset" },
    ])
  })

  it("shows the calls behind a script and drops empty rows", async () => {
    const tools = (await world.lines(CAPTAIN)).filter((line) => line.startsWith("tool:"))
    assert.deepEqual(
      tools.map((line) => line.slice(6)),
      ["subagent", "bash", "subagent", "thread_create", "message_agent", "message_agent", "write", "bash"],
    )
  })

  it("brands the project with the Capy icon", async () => {
    const projects = (await world.opencode.api("GET", "/api/project")) as Array<{ icon?: { override?: string } }>
    assert.ok(projects.some((project) => project.icon?.override?.startsWith("data:image/png;base64,")))
  })

  it("offers Capy models in Capy folders only", async () => {
    const { api, home } = world.opencode

    type Model = { providerID: string; name: string; variants: Array<{ id: string }> }

    const folder = encodeURIComponent(`${home}/data/opencode-capy/Frontend`)

    const models = await eventually("Capy models", async () => {
      const { data } = (await api("GET", `/api/model?location[directory]=${folder}`)) as { data: Array<Model> }

      return data.some((model) => model.providerID === "capy") && data
    })

    assert.deepEqual(
      models
        .map((model) => `${model.providerID}: ${model.name} ${model.variants.map(({ id }) => id).join("/")}`)
        .sort(),
      ["capy: Claude Opus 5.6 low/medium/high", "capy: GPT-6.1 Terra none/low/high", "capy: Hy4 "],
    )
    const elsewhere = (await api("GET", "/api/model")).data as Array<Model>
    assert.equal(elsewhere.filter((model) => model.providerID === "capy").length, 0)
    assert.equal((await world.opencode.session(CAPTAIN)).model?.id, OPUS)
  })

  it("explains a rejected key", async () => {
    const { api, connect } = world.opencode
    const { data } = (await api("GET", "/api/credential")) as { data: Array<{ id: string }> }

    for (const { id } of data) {
      await api("DELETE", `/api/credential/${id}`)
    }
    await connect("wrong")
    await assert.rejects(world.desktop.sync(), /Capy rejected the API key/)
  })
})
