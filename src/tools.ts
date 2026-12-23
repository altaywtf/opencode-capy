import type { CapySkill } from "./abilities.ts"
import type { Context } from "./orgs.ts"

type Registration = { dispose: () => Promise<void> }

const CAPY_SKILL = "skill://capy/"

async function keep(apply: () => Promise<Registration>, holds: () => Promise<boolean>) {
  let current = await apply()

  return async ({ force = false } = {}) => {
    if (!force && (await holds())) {
      return
    }
    const previous = current
    current = await apply()
    await previous.dispose()
  }
}

export async function offerCapyTools(ctx: Context, skillsHere: () => Promise<Array<CapySkill>>) {
  let skills = await skillsHere()

  const offerSkills = await keep(
    () =>
      ctx.skill.transform((editor) => {
        for (const { id } of [...editor.list()]) {
          editor.remove(id)
        }
        for (const { name, description } of skills) {
          const path = `${CAPY_SKILL}${name}`
          editor.add({ id: name, name, description, path, content: "Capy reads this skill." } as Parameters<
            typeof editor.add
          >[0])
        }
      }),
    async () => (await ctx.skill.list()).data.every(({ path }) => path.startsWith(CAPY_SKILL)),
  )

  const hideServers = await keep(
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
      await (event.type === "skill.updated" ? offerSkills() : hideServers())
    }
  }

  void watch().catch((cause: unknown) => console.error("Couldn't keep local skills and MCP servers hidden", cause))

  return async () => {
    skills = await skillsHere()
    await offerSkills({ force: true })
  }
}

type Picked = { id: string; mention?: { start: number; end: number; text: string } }

export function nameSkills(text: string, skills: ReadonlyArray<Picked>) {
  const placed = skills.filter(({ mention }) => mention && text.slice(mention.start, mention.end) === mention.text)
  const loose = skills.filter((skill) => !placed.includes(skill))
  let named = text

  for (const { id, mention } of placed.toSorted((a, b) => b.mention!.start - a.mention!.start)) {
    named = `${named.slice(0, mention!.start)}$${id}${named.slice(mention!.end)}`
  }

  return [...loose.map(({ id }) => `$${id}`), named].join(" ")
}
