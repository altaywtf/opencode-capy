import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { afterAll, beforeAll, describe, it } from "vite-plus/test"
import { eventually } from "./support/opencode.ts"
import { PLAIN, startWorld, type World } from "./support/world.ts"

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

describe("attachments", () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
    await world.desktop.sync()
    world.desktop.view(PLAIN)
  })
  afterAll(() => world?.stop())

  const attach = (id: string, text: string, files: Array<{ uri: string; name: string }>) =>
    world.opencode.api("POST", `/api/session/${id}/prompt`, { text, files })

  it("sends the files I attach, byte for byte, with only the text I typed", async () => {
    const note = `${world.opencode.home}/work/notes.txt`
    writeFileSync(note, "line one\nline two\n")
    await attach(PLAIN, "look at these", [
      { uri: `data:image/png;base64,${PIXEL}`, name: "pixel.png" },
      { uri: `file://${note}`, name: "notes.txt" },
    ])
    await eventually("a reply", async () => (await world.lastReply(PLAIN))?.includes("look at these"))
    const [post] = world.capy.posts
    assert.equal(post.text, "look at these")
    const sent = post.files?.map(({ fileId, name }) => ({ name, ...world.capy.uploads.get(fileId) }))
    assert.deepEqual(
      sent?.map(({ name, mediaType }) => [name, mediaType]),
      [
        ["pixel.png", "image/png"],
        ["notes.txt", "text/plain"],
      ],
    )
    assert.equal(sent?.[0].bytes?.toString("base64"), PIXEL)
    assert.equal(sent?.[1].bytes?.toString(), "line one\nline two\n")
  })

  it("refuses a folder and an attachment on a first message, without posting", async () => {
    const before = world.capy.posts.length
    const folder = `${world.opencode.home}/work/private`
    mkdirSync(folder)
    writeFileSync(`${folder}/secret.txt`, "PRIVATE")
    await world.opencode.idle(PLAIN)
    await attach(PLAIN, "a folder", [{ uri: `file://${folder}`, name: "private" }])
    await world.opencode.idle(PLAIN)
    assert.match((await world.lastError(PLAIN)) ?? "", /private can't be sent to Capy/)
    const directory = (await world.opencode.session(PLAIN)).location.directory
    const { data } = await world.opencode.api("POST", "/api/session", { location: { directory } })
    await attach(data.id, "a new thread", [{ uri: `data:image/png;base64,${PIXEL}`, name: "pixel.png" }])
    assert.match((await world.lastError(data.id)) ?? "", /only after a thread's first message/)
    assert.equal(world.capy.posts.length, before)
    assert.deepEqual(world.capy.created, [])
  })

  it("names the files Capy attached", async () => {
    world.capy.entry("jam_01PLAIN", {
      source: "assistant",
      text: "Here is the report.",
      attachments: [{ file: { name: "report.html" } }],
    })
    world.capy.get("jam_01PLAIN").info.lastActivityAt = "2026-12-24T10:00:00.000Z"
    await world.desktop.sync()
    await eventually("the report", async () =>
      (await world.lastReply(PLAIN))?.includes("Attached in Capy: report.html"),
    )
  })
})
