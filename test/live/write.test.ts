import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { gateCapy } from "../support/gated-capy.ts"
import { eventually, openDesktop, startOpenCode, type OpenCode } from "../support/opencode.ts"

const { CAPY_API_KEY: key, CAPY_PROJECT: projectName } = process.env

if (!key || !projectName) {
  throw new Error("CAPY_API_KEY or CAPY_PROJECT is missing. See Contributing in the README.")
}

type Model = { id: string }

const SLOW = 200
const TURN = "This tests a chat client. Never run commands or change files."

describe("real Capy, in private threads that get archived", () => {
  let capy: Awaited<ReturnType<typeof gateCapy>>
  let opencode: OpenCode
  let desktop: ReturnType<typeof openDesktop>
  let project = ""
  let directory = ""
  let session = ""

  beforeAll(async () => {
    capy = await gateCapy("https://api.capy.ai", { mayCreate: true })
    opencode = await startOpenCode(`${capy.url}/api/v1`)
    await opencode.connect(key)
    desktop = openDesktop(opencode)
    desktop.set({ limit: 10 })
    await desktop.sync()
    project =
      desktop
        .orgs()
        .flatMap(({ projects }) => projects)
        .find(({ name }) => name === projectName)?.id ?? ""
    assert.ok(project, `No project named ${projectName}`)
    directory = `${opencode.home}/data/opencode-capy/${projectName}`
  })
  afterAll(async () => {
    await opencode?.stop()
    await capy?.stop()
  })

  const replies = async () =>
    (await opencode.messages(session)).flatMap(({ type, content }) =>
      type === "assistant" ? (content ?? []).flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])) : [],
    )

  const ask = async (text: string, extra: Record<string, unknown> = {}) => {
    const before = (await replies()).length
    await opencode.api("POST", `/api/session/${session}/prompt`, { text, ...extra })
    await eventually("a reply", async () => (await replies()).length > before, SLOW)
    await opencode.idle(session)

    return (await replies()).slice(before).join("\n")
  }

  it("lists what the project can use", async () => {
    let done = false

    while (!done) {
      const { output } = await opencode.api("POST", "/api/rpc/capy/check", { input: { project } })
      assert.equal(output.error, undefined)
      done = output.done
    }
    await desktop.sync()
    const found = desktop
      .orgs()
      .flatMap(({ projects }) => projects)
      .find(({ id }) => id === project)
    assert.ok(found?.skills && found.servers?.length)
    console.log(`${found.skills} skills; MCP servers: ${found.servers.join(", ")}`)
  })

  it("starts a thread, shows Capy's question and answers it", async () => {
    const haiku = await eventually(
      "the models",
      async () =>
        (
          (await opencode.api("GET", `/api/model?location[directory]=${encodeURIComponent(directory)}`))
            .data as Array<Model>
        )
          .filter(({ id }) => id.includes("haiku"))
          .at(-1),
      SLOW,
    )
    const made = await opencode.api("POST", "/api/session", {
      location: { directory },
      model: { providerID: "capy", id: haiku.id, variant: "low" },
    })
    session = made.data.id
    await ask(`${TURN} Use request_decision once to ask me which colour, Red or Blue. Then end your turn.`)

    const form = await eventually(
      "the question",
      async () => (await opencode.api("GET", `/api/session/${session}/form`)).data[0],
      SLOW,
    )
    const before = (await replies()).length
    await opencode.api("POST", `/api/session/${session}/form/${form.id}/reply`, { answer: { answer: "Blue" } })
    await eventually("a reply", async () => (await replies()).length > before, SLOW)
    await opencode.idle(session)
    assert.match((await replies()).at(-1) ?? "", /blue/i)
    assert.deepEqual((await opencode.api("GET", `/api/session/${session}/form`)).data, [])
  })

  it("delivers an attachment", async () => {
    const note = `${opencode.home}/work/note.txt`
    writeFileSync(note, "the word is PLUM")
    const reply = await ask(
      "What does the attached note say? You may run commands to find it. Answer with its exact text.",
      {
        files: [{ uri: `file://${note}`, name: "note.txt" }],
      },
    )
    assert.match(reply, /PLUM/)
  })

  it("delivers a picked skill by name", async () => {
    const at = encodeURIComponent(directory)
    const [skill] = (await opencode.api("GET", `/api/skill?location[directory]=${at}`)).data as Array<{ id: string }>
    const reply = await ask(`@${skill.id} Don't use it. Answer with only the name of the skill this message names.`, {
      skills: [{ id: skill.id, mention: { start: 0, end: skill.id.length + 1, text: `@${skill.id}` } }],
    })
    assert.ok(reply.includes(skill.id), reply)
  })

  it("stops a running turn and answers a correction sent right after it", async () => {
    const id = capy.own().at(-1)
    await opencode.api("POST", `/api/session/${session}/prompt`, {
      text: "Count from 1 to 2000 in words, one per line, as plain text.",
    })
    await eventually(
      "the run",
      async () => {
        const response = await fetch(`https://api.capy.ai/api/v1/threads/${id}`, {
          headers: { authorization: `Bearer ${key}` },
        })

        return ((await response.json()) as { status: string }).status === "working"
      },
      SLOW,
    )
    await opencode.api("POST", `/api/session/${session}/interrupt`)
    await eventually("the stop", async () => capy.writes.includes(`200 POST /api/v1/threads/${id}/interrupt`), 30)

    const stopped = Date.now()
    assert.match(await ask("Never mind. Answer with only the word: pear"), /pear/i)
    console.log(`answered ${Math.round((Date.now() - stopped) / 1000)}s after the stop`)
    await desktop.sync()
    await opencode.idle(session)

    const messages = await opencode.messages(session)
    const typed = messages.filter(({ type }) => type === "user").map(({ text }) => text)
    assert.equal(new Set(typed).size, typed.length)
    assert.ok(!(await replies()).join("\n").includes("two thousand"))
  })

  it("wrote only to its own threads", () => {
    assert.deepEqual(capy.blocked, [])
    console.log(`${capy.own().length} threads, ${capy.writes.length} writes`)
  })
})
