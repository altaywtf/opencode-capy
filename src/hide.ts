import type { Context } from "./orgs.ts"

type Registration = { dispose: () => Promise<void> }

async function keepEmpty(hide: () => Promise<Registration>, isEmpty: () => Promise<boolean>) {
  let current = await hide()

  return async () => {
    if (await isEmpty()) {
      return
    }
    const previous = current
    current = await hide()
    await previous.dispose()
  }
}

export async function hideLocalTools(ctx: Context) {
  const hideSkills = await keepEmpty(
    () =>
      ctx.skill.transform((editor) => {
        for (const { id } of [...editor.list()]) {
          editor.remove(id)
        }
      }),
    async () => !(await ctx.skill.list()).data.length,
  )

  const hideServers = await keepEmpty(
    () =>
      ctx.mcp.transform((editor) => {
        for (const [name] of [...editor.list()]) {
          editor.remove(name)
        }
      }),
    async () => !(await ctx.mcp.list()).data.length,
  )

  const watch = async () => {
    for await (const event of ctx.event.subscribe({ types: ["skill.updated", "mcp.status.changed"] })) {
      await (event.type === "skill.updated" ? hideSkills() : hideServers())
    }
  }

  void watch().catch((cause: unknown) => console.error("Couldn't keep local skills and MCP servers hidden", cause))
}
