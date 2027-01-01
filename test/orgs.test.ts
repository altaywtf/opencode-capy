import assert from "node:assert/strict"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { FakeCapy } from "./support/fake-capy.ts"
import { eventually } from "./support/opencode.ts"
import { CAPTAIN, PLAIN, startWorld, type World } from "./support/world.ts"

const ACME = "ses_jam_01ACME"

describe("several organizations", () => {
  const acme = new FakeCapy("capy_acme", "Acme", ["Frontend"])
  const scoped = new FakeCapy("capy_scoped", "Secret", ["Backend"])
  let world: World

  beforeAll(async () => {
    acme.models = {
      items: [{ id: "acme/only", name: "Acme only", reasoningModes: [] }],
      default: { modelId: "acme/only" },
    }
    acme.add("jam_01ACME", "Acme thread", { lastModelId: "acme/only" })
    acme.entry("jam_01ACME", { source: "user", text: "Hello Acme" })
    acme.entry("jam_01ACME", { source: "assistant", text: "Hello back" })
    scoped.scoped = true
    scoped.add("jam_01SCOPED", "Scoped thread")
    scoped.entry("jam_01SCOPED", { source: "user", text: "Hello" })
    world = await startWorld(acme, scoped)
    await world.desktop.sync()
  })
  afterAll(() => world?.stop())

  const disconnect = async (label: string) => {
    const { data } = (await world.opencode.api("GET", "/api/credential")) as {
      data: Array<{ id: string; label: string }>
    }
    const credential = data.find((item) => item.label === label)
    assert.ok(credential, `${label} is not connected`)
    await world.opencode.api("DELETE", `/api/credential/${credential.id}`)
  }

  it("adds an organization without moving anything, and keeps same-named projects apart", async () => {
    const { connect, group } = world.opencode
    await connect(acme.key, "Work")
    assert.deepEqual(await world.desktop.sync(), ["ACME import"])
    assert.deepEqual(await Promise.all([CAPTAIN, PLAIN, ACME].map(group)), ["Frontend", "Frontend", "Frontend (Acme)"])
    assert.deepEqual(await world.desktop.sync(), [])
  })

  it("lists the projects of each organization", () => {
    assert.deepEqual(
      world.desktop.orgs().map((org) => [org.name, org.projects.map(({ name }) => name)]),
      [
        ["Acme", ["Frontend"]],
        ["Demo", ["Frontend", "Internal"]],
      ],
    )
  })

  it("sends a message to the thread's own organization", async () => {
    await world.opencode.prompt(ACME, "for acme")
    await world.opencode.prompt(PLAIN, "for demo")
    await Promise.all([ACME, PLAIN].map((id) => world.opencode.idle(id)))
    assert.deepEqual(acme.posts, [{ threadId: "jam_01ACME", text: "for acme" }])
    assert.deepEqual(world.capy.posts, [{ threadId: "jam_01PLAIN", text: "for demo" }])
    assert.equal(await world.lastReply(ACME), "You said: for acme. CI is green.")
  })

  it("offers each organization's own models", async () => {
    const { api, home } = world.opencode

    const names = async (folder: string) => {
      const directory = encodeURIComponent(`${home}/data/opencode-capy/${folder}`)
      const { data } = (await api("GET", `/api/model?location[directory]=${directory}`)) as {
        data: Array<{ providerID: string; name: string }>
      }

      return data.filter((model) => model.providerID === "capy").map(({ name }) => name)
    }

    await eventually("Acme's models", async () => (await names("Frontend (Acme)")).length > 0)
    assert.deepEqual(await names("Frontend (Acme)"), ["Acme only"])
    assert.ok((await names("Frontend")).includes("Hy4"))
  })

  it("names an organization after its key when the key can't read the organization", async () => {
    await world.opencode.connect(scoped.key, "Side project")
    assert.deepEqual(await world.desktop.sync(), ["SCOPED import"])
    assert.deepEqual(
      world.desktop.orgs().map(({ name }) => name),
      ["Acme", "Demo", "Side project"],
    )
  })

  it("keeps syncing the others when one key is rejected", async () => {
    await world.opencode.connect("revoked", "Old key")
    world.capy.add("jam_01FRESH", "Fresh thread")
    world.capy.entry("jam_01FRESH", { source: "user", text: "Still here?" })
    await assert.rejects(world.desktop.sync(), /rejected the API key “Old key”/)
    assert.equal((await world.opencode.session("ses_jam_01FRESH")).title, "Fresh thread")

    const { data } = (await world.opencode.api("GET", "/api/integration/capy")) as {
      data: { connections: Array<{ label: string; status?: { status: string } }> }
    }

    assert.deepEqual(
      data.connections.filter(({ status }) => status?.status === "needs_auth").map(({ label }) => label),
      ["Old key"],
    )
    await disconnect("Old key")
    await world.desktop.sync()
  })

  it("never sends to another organization when the thread's own is disconnected", async () => {
    await disconnect("Work")
    const before = [acme, scoped, world.capy].map(({ posts }) => posts.length)
    await world.opencode.prompt(ACME, "anyone?")
    assert.match((await world.lastError(ACME)) ?? "", /organization is not connected/)
    assert.deepEqual(
      [acme, scoped, world.capy].map(({ posts }) => posts.length),
      before,
    )
    assert.deepEqual(await world.desktop.sync(), [])
  })
})
