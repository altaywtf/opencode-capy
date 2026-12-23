import type { Thread } from "./capy.ts"
import type { Context } from "./orgs.ts"

type FormID = Awaited<ReturnType<Context["session"]["form"]["create"]>>["id"]

type SessionID = Awaited<ReturnType<Context["session"]["get"]>>["id"]

export type OpenAsks = Map<string, { key: string; sessionID: SessionID; formID?: FormID }>

const ANSWER = "answer"
const TITLE = "Capy asks"

const keyOf = (threadId: string) => `ask:${threadId}`

export function blockedNote({ needsYou, ask }: Pick<Thread, "needsYou" | "ask">) {
  return needsYou && ask && ask.kind !== "conversation"
    ? `**Capy needs you:** ${ask.text ?? "Something needs your attention"}. Open this thread in Capy to continue.`
    : undefined
}

const toldOf = (threadId: string) => `told:${threadId}`

export function createAsks(ctx: Context, open: OpenAsks) {
  const withdraw = async (threadId: string) => {
    const shown = open.get(threadId)
    open.delete(threadId)

    if (shown?.formID) {
      await ctx.session.form.cancel({ sessionID: shown.sessionID, formID: shown.formID }).catch(() => undefined)
    }
  }

  return {
    async isNews(thread: Thread) {
      return Boolean(blockedNote(thread)) && (await ctx.storage.get(toldOf(thread.id))) !== thread.ask?.key
    },

    async tell(thread: Thread) {
      const note = blockedNote(thread)
      await ctx.storage.set(toldOf(thread.id), note ? (thread.ask?.key ?? "") : "")

      return note
    },

    async show({ id, needsYou, ask }: Thread, { id: sessionID }: { id: SessionID }) {
      const text = needsYou && ask?.kind === "conversation" ? ask.text : undefined
      const key = text ? ask?.key : undefined

      if (open.has(id) && open.get(id)?.key !== key) {
        await withdraw(id)
      }
      const settled = await ctx.storage.get(keyOf(id))

      if (!text || !key) {
        if (settled) {
          await ctx.storage.set(keyOf(id), "")
        }
        return
      }
      if (settled === key || open.has(id)) {
        return
      }
      open.set(id, { key, sessionID })

      try {
        const form = await ctx.session.form.create({
          sessionID,
          title: TITLE,
          metadata: { kind: "question" },
          fields: [{ key: ANSWER, type: "string", title: TITLE, description: text, required: true }],
        })
        open.set(id, { key, sessionID, formID: form.id })
      } catch (cause) {
        open.delete(id)
        throw cause
      }
    },

    async watch() {
      for await (const event of ctx.event.subscribe({ types: ["form.replied", "form.cancelled"] })) {
        const [threadId, shown] = [...open].find(([, { formID }]) => formID === event.data.id) ?? []

        if (!threadId || !shown || !open.delete(threadId)) {
          continue
        }
        await ctx.storage.set(keyOf(threadId), shown.key)
        const answer = event.type === "form.replied" ? event.data.answer[ANSWER] : undefined

        if (typeof answer === "string" && answer.trim()) {
          await ctx.session.prompt({ sessionID: shown.sessionID, text: answer }).catch(async (cause: unknown) => {
            console.error("Couldn't send an answer to Capy", cause)
            await ctx.storage.set(keyOf(threadId), "")
          })
        }
      }
    },
  }
}
