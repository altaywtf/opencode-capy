import type { CapyModel, Client, Source, Thread } from "./capy.ts"

export type CapySkill = { name: string; description: string }

export type Abilities = { checkedAt: number; skills: Array<CapySkill>; servers: Array<string> }

const TITLE = "OpenCode: list skills and MCP servers"
const NAME = /^[\w.:-]{1,100}$/
const LIMIT_MS = 5 * 60_000

const QUESTION = [
  "List what you can use in this thread, for a menu in another app.",
  "Don't run commands, change files, ask questions or start threads.",
  "Include every skill and every MCP server you can see, by its exact name.",
  "Reply with only this JSON, without a code fence:",
  '{"skills":{"<skill name>":"<what it does, at most 10 words>"},"servers":["<MCP server name>"]}',
].join("\n")

export const isCheck = (thread: Pick<Thread, "title">) => thread.title === TITLE

export function parseAbilities(reply: string, now = Date.now()): Abilities {
  const json = reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)
  let found: { skills?: unknown; servers?: unknown }

  try {
    found = JSON.parse(json)
  } catch (cause) {
    throw new Error("Capy's answer wasn't a list of skills. Check again.", { cause })
  }
  if (typeof found.skills !== "object" || !found.skills || !Array.isArray(found.servers)) {
    throw new Error("Capy's answer wasn't a list of skills. Check again.")
  }
  const skills = Object.entries(found.skills).flatMap(([name, description]) =>
    NAME.test(name) ? [{ name, description: typeof description === "string" ? description.slice(0, 200) : "" }] : [],
  )
  const servers = found.servers.filter((name): name is string => typeof name === "string" && NAME.test(name))

  return {
    checkedAt: now,
    skills: skills.sort((a, b) => a.name.localeCompare(b.name)),
    servers: [...new Set(servers)].sort(),
  }
}

export function smallModel(models: Array<CapyModel>, fallback: string) {
  const small = models.filter(({ id }) => id.includes("haiku")).sort((a, b) => b.id.localeCompare(a.id))[0]

  return {
    modelId: small?.id ?? fallback,
    ...(small?.reasoningModes?.includes("low") ? { reasoningMode: "low" } : {}),
  }
}

export async function askAbilities(
  client: Client,
  { projectId, requestId, model }: { projectId: string; requestId: string; model: { modelId: string } },
): Promise<Abilities> {
  const signal = AbortSignal.timeout(LIMIT_MS)
  const { id } = await client.create({
    requestId,
    projectId,
    title: TITLE,
    message: QUESTION,
    model,
    machineSize: "small",
    visibility: "private",
  })
  const source: Source = { kind: "thread", id }

  try {
    for await (const frame of client.followRun(source, undefined, signal)) {
      signal.throwIfAborted()
      void frame
    }
    const reply = (await client.since(source)).findLast((entry) => entry.source === "assistant")

    if (!reply) {
      const { ask } = await client.thread(id)
      throw new Error(ask?.text ?? "Capy didn't answer. Check again.")
    }
    return parseAbilities(reply.text)
  } catch (cause) {
    await client.interrupt(id).catch(() => undefined)
    throw signal.aborted ? new Error("Capy took too long to answer. Check again.", { cause }) : cause
  } finally {
    await client.archive(id).catch((cause: unknown) => console.error("Couldn't archive the Capy check", cause))
  }
}
