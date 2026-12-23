import type { Context } from "./orgs.ts"

const SHARED = Symbol.for("opencode-capy.sessions.v1")
const KEY = "sessions"

function started(): Map<string, string> {
  const host = globalThis as { [SHARED]?: Map<string, string> }

  return (host[SHARED] ??= new Map())
}

export const sessionIDOf = (id: string) => started().get(id) ?? `ses_${id}`

export async function loadSessions(ctx: Context) {
  const saved = ((await ctx.storage.get(KEY)) as Record<string, string> | undefined) ?? {}

  for (const [id, sessionID] of Object.entries(saved)) {
    started().set(id, sessionID)
  }
}

export async function adopt(ctx: Context, id: string, sessionID: string) {
  started().set(id, sessionID)
  await ctx.storage.set(KEY, Object.fromEntries(started()))
}
