import { FakeCapy, serveCapy } from "./fake-capy.ts"
import { eventually, openDesktop, startOpenCode } from "./opencode.ts"

export const CAPTAIN = "ses_jam_01CAPTAIN"
export const CREW = "ses_jam_01CREW"
export const PLAIN = "ses_jam_01PLAIN"
export const LOGS = "ses_jam_01LOGS"

export function seed(capy: FakeCapy) {
  capy.add("jam_01CAPTAIN", "PUTDEMO", { hasUnreads: true, crewCount: 0 })
  capy.add("jam_01PLAIN", "Weekly docs review", { needsYou: true, status: "waiting" })
  capy.add("jam_01OTHER", "Not my thread", { member: false })
  capy.entry("jam_01CAPTAIN", { source: "user", text: "Is the nightly build healthy?", authorName: "Altay" })
  capy.entry("jam_01CAPTAIN", { id: "call_0", source: "tool", tool: "bash", text: "gh run view 507 --log-failed" })
  capy.spawn("jam_01CAPTAIN", "jam_01LOGS", "Read the nightly logs", "done").info.createdAt = "2026-12-01T00:00:00.000Z"
  capy.entry("jam_01LOGS", { source: "assistant", text: "The cache step timed out." })
  capy.spawn("jam_01CAPTAIN", "jam_01KEY", "Check the cache key", "done", "jam_01LOGS")
  capy.dispatch("jam_01CAPTAIN", "jam_01CREW", "Fix subtitle offset")
  capy.get("jam_01CREW").info.member = false
  capy.entry("jam_01CAPTAIN", {
    source: "tool",
    tool: "execute",
    text: "",
    calls: ["thread_create", "message_agent", "message_agent", "write", "bash"].map((tool) => ({ tool })),
  })
  capy.entry("jam_01CAPTAIN", { source: "tool", tool: "end_turn", text: "" })
  capy.entry("jam_01CAPTAIN", { source: "assistant", text: "One job failed on a **cache miss**. I restarted it." })
  capy.entry("jam_01PLAIN", { source: "user", text: "Review the docs", authorName: "Altay" })
  capy.entry("jam_01PLAIN", { id: "call_0", source: "tool", tool: "bash", text: "ls docs" })
  capy.entry("jam_01PLAIN", { source: "assistant", text: "Two pages are stale." })
}

export async function startWorld(...others: Array<FakeCapy>) {
  const capy = new FakeCapy("capy_fake", "Demo", ["Frontend", "Internal"])
  seed(capy)
  const service = await serveCapy(capy, ...others)

  const opencode = await startOpenCode(service.url).catch(async (cause: unknown) => {
    await service.stop()
    throw cause
  })

  await opencode.connect(capy.key)
  const desktop = openDesktop(opencode)

  return {
    capy,
    opencode,
    desktop,
    lines: async (id: string) =>
      (await opencode.messages(id)).flatMap((message) => {
        if (message.type === "user") {
          return [`user: ${message.text}`]
        }
        if (message.type !== "assistant") {
          return []
        }
        return (message.content ?? []).map((part) =>
          part.type === "text" ? `reply: ${part.text}` : `tool: ${part.name}`,
        )
      }),
    lastReply: async (id: string) =>
      (await opencode.messages(id))
        .flatMap((message) => (message.type === "assistant" ? (message.content ?? []) : []))
        .findLast((part) => part.type === "text")?.text,
    lastError: async (id: string) =>
      eventually(
        "an error",
        async () => (await opencode.messages(id)).findLast((message) => message.error)?.error?.message,
      ),
    async stop() {
      await opencode.stop()
      await service.stop()
    },
  }
}

export type World = Awaited<ReturnType<typeof startWorld>>
