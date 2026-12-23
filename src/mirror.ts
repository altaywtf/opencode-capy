import { mkdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { Model, type Plugin, Provider } from "@opencode/plugin"
import type { Catalog, Client, Source, Subagent, Thread } from "./capy.ts"
import type { Host } from "./provider.ts"
import { type Follow, type Position, positionOf, segmentsOf, type Synced, unseen } from "./state.ts"
import { type Link, sessionIDOf, toMessages, userText } from "./transcript.ts"

export type Context = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

export const PROVIDER = Provider.ID.make("capy")
export const LIBRARY = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "opencode-capy")

const HISTORY = 300
const LISTED = 20
const RECENT_SUBAGENTS = 8
const CLAIM_MS = 60_000
const CONTINUED = "Continued in Capy"

type CapyMetadata = { threadId?: string; subagentId?: string; clientKey?: string; follow?: Follow }

export type Shared = {
  following: Set<string>
  claims: Map<string, number>
  titles: Map<string, string>
  projects: Map<string, string>
  waiting: Map<string, Array<Link>>
  spawned: Set<string>
  catalog?: Catalog
}

const SHARED = Symbol.for("opencode-capy.shared.v3")

export const shared = (): Shared => {
  const host = globalThis as { [SHARED]?: Shared }

  return (host[SHARED] ??= {
    following: new Set(),
    claims: new Map(),
    titles: new Map(),
    projects: new Map(),
    waiting: new Map(),
    spawned: new Set(),
  })
}

export const capyOf = (metadata: Record<string, unknown> | undefined) => (metadata?.capy ?? {}) as CapyMetadata

export function sourceOf(session: { id: string; metadata?: Record<string, unknown> } | undefined): Source | undefined {
  const { threadId, subagentId } = capyOf(session?.metadata)

  const source = subagentId
    ? { kind: "subagent" as const, id: subagentId }
    : threadId
      ? { kind: "thread" as const, id: threadId }
      : undefined

  return source && session?.id === sessionIDOf(source.id) ? source : undefined
}

type Subject = {
  source: Source
  title: string
  activity: string
  createdAt: string
  working: boolean
  model: string | null
}

const fromThread = (thread: Thread): Subject => ({
  source: { kind: "thread", id: thread.id },
  title: thread.title ?? "Untitled thread",
  activity: thread.lastActivityAt ?? thread.updatedAt,
  createdAt: thread.createdAt,
  working: thread.status === "working",
  model: thread.lastModelId,
})

const fromSubagent = (subagent: Subagent): Subject => ({
  source: { kind: "subagent", id: subagent.id },
  title: subagent.title ?? `Subagent ${subagent.subagentPath}`,
  activity: `${subagent.lastActivityAt ?? subagent.updatedAt} ${subagent.status}`,
  createdAt: subagent.createdAt,
  working: subagent.status === "working",
  model: null,
})

export type View = { open: Set<string>; active?: string; groupBy: "project" | "captain" }

type Plan = { subject: Subject; group: string; parentID?: string; links: Array<Link>; started: Array<string> }

export type Step = {
  id: string
  sessionID: string
  activity: string
  working: boolean
  wants: boolean
  action: "import" | "replace" | "none"
}

const modelRef = (id: string) => ({ id: Model.ID.make(id), providerID: PROVIDER })
const folderOf = (group: string) => group.replaceAll(/[^\p{L}\p{N} _-]/gu, "-")

const followMetadata = ({ after, known, until }: Follow) => ({
  capy: { follow: { known, ...(after ? { after } : {}), ...(until ? { until } : {}) } },
})

const quietChild = (id: string) => ({
  codemodeAgent: { childID: sessionIDOf(id), kind: "agent", structured: false },
})

function pick(subagents: Array<Subagent>) {
  const started = subagents.filter((subagent) => subagent.status !== "draft" && !subagent.archived)

  const recent = new Set(
    [...started]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, RECENT_SUBAGENTS)
      .map(({ id }) => id),
  )

  return started.filter(({ id, status }) => status === "working" || status === "waiting" || recent.has(id))
}

export function createMirror(ctx: Context, client: () => Promise<Client>) {
  const { following, claims, titles, projects, waiting, spawned } = shared()
  const plans = new Map<string, Plan>()

  const syncedOf = async (id: string) => (await ctx.storage.get(`mirror:${id}`)) as Synced | undefined
  const remember = (id: string, synced: Synced) => ctx.storage.set(`mirror:${id}`, synced)
  const linkedOf = async (id: string) => ((await ctx.storage.get(`linked:${id}`)) as Array<string> | undefined) ?? []
  const busy = (id: string) => following.has(id) || (claims.get(id) ?? 0) > Date.now()

  const catalog = async (): Promise<Catalog> => {
    const state = shared()

    if (state.catalog) {
      return state.catalog
    }
    const fresh = await (await client()).models()
    state.catalog = {
      items: fresh.items.map(({ id, name, reasoningModes }) => ({ id, name, reasoningModes })),
      default: { modelId: fresh.default.modelId },
    }
    await ctx.storage.set("catalog", state.catalog)

    return state.catalog
  }

  const host: Host = {
    client,
    titles,
    following,
    links: {
      waiting: (sourceId) => waiting.get(sourceId) ?? [],
      async claim(sourceId, linkId) {
        const linked = await linkedOf(sourceId)

        if (linked.includes(linkId)) {
          return false
        }
        await ctx.storage.set(`linked:${sourceId}`, [...linked, linkId])
        spawned.add(sourceId)

        return true
      },
    },
    async moved(source, position) {
      const capy = await client()

      const [synced, subject] = await Promise.all([
        syncedOf(source.id),
        source.kind === "thread"
          ? capy.thread(source.id).then(fromThread)
          : capy.subagent(source.id).then(fromSubagent),
      ])

      const { activity, title } = subject
      const model = subject.model ?? synced?.model ?? null
      await remember(source.id, { ...position, activity, title, model, group: synced?.group ?? "" })
      claims.delete(source.id)
    },
  }

  const append = async (capy: Client, subject: Subject, synced: Synced) => {
    const { source, activity, title, working } = subject
    const sessionID = sessionIDOf(source.id)
    const model = subject.model ?? synced.model

    if (synced.title !== title) {
      await ctx.session.update({ sessionID, title })
    }
    if (model && model !== synced.model) {
      const session = await ctx.session.get({ sessionID })

      if (session.model?.id === synced.model) {
        await ctx.session.switchModel({ sessionID, model: modelRef(model) })
      }
    }

    const position: Position = { after: synced.after, known: synced.known }
    const fresh = unseen(await capy.since(source, synced.after), position)
    await remember(source.id, { ...position, activity, title, model, group: synced.group })

    if (!fresh.length && !working) {
      return false
    }
    for (const { users, follow } of segmentsOf(fresh, position)) {
      const metadata = followMetadata(follow)
      const text = users.map((entry) => userText(entry, true, titles)).join("\n\n")

      if (users.length) {
        await ctx.session.prompt({ sessionID, text, metadata, delivery: "queue" })
      } else {
        await ctx.session.synthetic({ sessionID, text: CONTINUED, description: CONTINUED, metadata, delivery: "queue" })
      }
    }

    return true
  }

  const appendOnce = async (capy: Client, subject: Subject, synced: Synced) => {
    const { id } = subject.source
    claims.set(id, Date.now() + CLAIM_MS)

    const started = await append(capy, subject, synced).catch((cause: unknown) => {
      claims.delete(id)
      throw cause
    })

    if (!started) {
      claims.delete(id)
    }
  }

  const projectOf = async (capy: Client, thread: Thread) => {
    if (!thread.projectId) {
      return "No project"
    }
    if (!projects.has(thread.projectId)) {
      for (const { id, name } of await capy.projects()) projects.set(id, name)
    }
    return projects.get(thread.projectId) ?? "No project"
  }

  const family = async (
    capy: Client,
    thread: Thread,
    chosen: Array<Thread>,
    { open, active, groupBy }: View,
  ): Promise<Array<Step>> => {
    const subject = fromThread(thread)
    const sessionID = sessionIDOf(thread.id)

    const [synced, session, wasLive, project] = await Promise.all([
      syncedOf(thread.id),
      ctx.session.get({ sessionID }).catch(() => undefined),
      ctx.storage.get(`live:${thread.id}`),
      projectOf(capy, thread),
    ])

    const crew = chosen.filter((other) => other.captain?.jamId === thread.id)
    const leads = thread.crewCount !== null && (thread.crewCount > 0 || synced?.group === subject.title)
    const captain = thread.captain?.name ?? (leads ? subject.title : undefined)
    const group = (groupBy === "captain" && captain) || project

    const step = {
      id: thread.id,
      sessionID,
      activity: subject.activity,
      working: subject.working,
      wants: thread.hasUnreads || Boolean(thread.needsYou) || subject.working,
    }

    if (session && !sourceOf(session)) {
      return [{ ...step, action: "none" }]
    }

    const changed = !session || !synced || synced.activity !== subject.activity || subject.working
    const elsewhere = Boolean(session) && basename(session!.location.directory) !== folderOf(group)
    const all = spawned.delete(thread.id) || changed || elsewhere || wasLive ? await capy.subagents(thread.id) : []
    const picked = pick(all)
    const isLive = picked.some(({ status }) => status === "working" || status === "waiting")

    if (isLive !== Boolean(wasLive)) {
      await ctx.storage.set(`live:${thread.id}`, isLive)
    }
    for (const subagent of all) {
      titles.set(subagent.id, fromSubagent(subagent).title)
    }

    const within = new Set(picked.map(({ id }) => id))
    const parentOf = (subagent: Subagent) => (within.has(subagent.parentId) ? subagent.parentId : thread.id)

    const linksOf = (id: string): Array<Link> => [
      ...picked
        .filter((subagent) => parentOf(subagent) === id)
        .map((subagent) => ({
          id: subagent.id,
          sessionID: sessionIDOf(subagent.id),
          agent: "subagent" as const,
          title: fromSubagent(subagent).title,
          at: subagent.createdAt,
          done: subagent.status !== "working" && subagent.status !== "waiting",
        })),
      ...(id === thread.id ? crew : []).map((member) => ({
        id: member.id,
        sessionID: sessionIDOf(member.id),
        agent: "crew" as const,
        title: fromThread(member).title,
        at: member.createdAt,
        done: false,
      })),
    ]

    const planned = (of: Subject, parentID?: string): Plan => ({
      subject: of,
      group,
      parentID,
      links: linksOf(of.source.id),
      started: all.map(({ id }) => id),
    })

    const decide = async (): Promise<Step["action"]> => {
      if (!session) {
        return "import"
      }
      if (busy(thread.id)) {
        return "none"
      }
      if (!synced || (elsewhere && active !== sessionID)) {
        return "replace"
      }
      if (!changed) {
        return "none"
      }
      const children = await ctx.session.list({ parentID: sessionID, limit: 1 })

      if (!open.has(sessionID) && !children.data.length) {
        return "replace"
      }
      waiting.set(thread.id, linksOf(thread.id))
      await appendOnce(capy, subject, synced)

      return "none"
    }

    const action = await decide()

    if (action !== "none") {
      plans.set(thread.id, planned(subject))
    }

    const children = picked.map(async (subagent): Promise<Step> => {
      const child = fromSubagent(subagent)
      const childID = sessionIDOf(subagent.id)
      const childStep = {
        id: subagent.id,
        sessionID: childID,
        activity: child.activity,
        working: child.working,
        wants: false,
      }

      const [childSynced, childSession] = await Promise.all([
        syncedOf(subagent.id),
        ctx.session.get({ sessionID: childID }).catch(() => undefined),
      ])

      if (!childSession || action !== "none") {
        plans.set(subagent.id, planned(child, sessionIDOf(parentOf(subagent))))

        return { ...childStep, action: "import" }
      }

      if (busy(subagent.id) || !childSynced) {
        return { ...childStep, action: "none" }
      }
      if (childSynced.activity !== child.activity || child.working) {
        waiting.set(subagent.id, linksOf(subagent.id))
        await appendOnce(capy, child, childSynced)
      }

      return { ...childStep, action: "none" }
    })

    return [{ ...step, action }, ...(await Promise.all(children))]
  }

  return {
    host,
    catalog,

    async sync(view: View) {
      const capy = await client()
      await catalog()

      const { listed, chosen } = await capy.threads(LISTED, (threads) => {
        const captains = new Set(
          threads.filter((thread) => thread.member && thread.crewCount !== null).map(({ id }) => id),
        )

        return threads.filter(
          (thread) => !thread.archived && (thread.member || captains.has(thread.captain?.jamId ?? "")),
        )
      })

      for (const thread of listed) {
        titles.set(thread.id, fromThread(thread).title)
      }
      return (await Promise.all(chosen.map((thread) => family(capy, thread, chosen, view)))).flat()
    },

    async transcript(id: string) {
      const plan = plans.get(id)

      if (!plan) {
        throw new Error("Sync Capy before loading a transcript.")
      }
      const { subject, group, parentID, links, started } = plan
      const { source } = subject
      const [entries, models] = await Promise.all([(await client()).latest(source, HISTORY), catalog()])
      const directory = join(LIBRARY, folderOf(group))
      await mkdir(directory, { recursive: true })
      const used = subject.model ?? entries.findLast((entry) => entry.model)?.model
      const model = modelRef(models.items.some((item) => item.id === used) ? used! : models.default.modelId)
      await ctx.storage.set(`linked:${id}`, [...new Set([...links.map((link) => link.id), ...started])])
      const { activity, title } = subject
      const synced: Synced = { ...positionOf(entries), activity, title, model: model.id, group }

      return {
        synced,
        transcript: {
          info: {
            id: sessionIDOf(id),
            ...(parentID ? { parentID } : {}),
            projectID: "global",
            title,
            model,
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.parse(subject.createdAt), updated: Date.parse(activity.split(" ")[0]) },
            metadata:
              source.kind === "thread" ? { capy: { threadId: id } } : { capy: { subagentId: id }, ...quietChild(id) },
            location: { directory },
          },
          messages: toMessages({ owner: id, entries, links, model, titles }),
          location: { directory },
        },
      }
    },

    async imported(id: string, synced: Synced) {
      const session = await ctx.session.get({ sessionID: sessionIDOf(id) })
      await remember(id, synced)

      if (plans.get(id)?.subject.working) {
        await ctx.session.synthetic({
          sessionID: session.id,
          text: CONTINUED,
          description: CONTINUED,
          metadata: followMetadata(synced),
        })
      }
      plans.delete(id)
      const icon = await readFile(new URL("../assets/capy.png", import.meta.url), "base64")

      return { projectID: session.projectID, icon: `data:image/png;base64,${icon}` }
    },
  }
}
