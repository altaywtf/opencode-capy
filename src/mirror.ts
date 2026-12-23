import { randomUUID } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { Model } from "@opencode/plugin"
import { type Abilities, askAbilities, isCheck, smallModel } from "./abilities.ts"
import { createAsks, type OpenAsks } from "./asks.ts"
import type { Balance, Catalog, CapyModel, Client, Source, Subagent, Thread } from "./capy.ts"
import { type Context, createOrgs, messageOf, type Org, PROVIDER } from "./orgs.ts"
import type { Host, Run } from "./provider.ts"
import { adopt, sessionIDOf } from "./sessions.ts"
import { type Follow, type Position, positionOf, segmentsOf, type Synced, unseen } from "./state.ts"
import { type Link, toMessages, userText } from "./transcript.ts"

export const LIBRARY = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "opencode-capy")

const HISTORY = 300
const RECENT_SUBAGENTS = 8
const CLAIM_MS = 60_000
const BALANCE_MS = 10 * 60_000
const CHECK_WAIT_MS = 40_000
const CONTINUED = "Continued in Capy"
const EVERYTHING = ruleOf({ hidden: new Set(), crew: true })

type CapyMetadata = { threadId?: string; openedBy?: string; subagentId?: string; clientKey?: string; follow?: Follow }

export type Shared = {
  runs: Map<string, Run>
  claims: Map<string, number>
  titles: Map<string, string>
  projects: Map<string, { name: string; org: string }>
  identities: Map<string, { id: string; name: string }>
  catalogs: Map<string, Catalog>
  waiting: Map<string, Array<Link>>
  spawned: Set<string>
  folders?: Folders
  known: Map<string, { org: Org; thread: Thread }>
  arranged: number
  starting: Set<string>
  asks: OpenAsks
  checks: Map<string, Promise<Abilities>>
  balances: Map<string, { at: number; balance: Balance | undefined }>
  checked: Set<() => Promise<void>>
}

type Folders = Record<string, { folder: string; owner: string; org: string }>

const SHARED = Symbol.for("opencode-capy.shared.v8")

export const shared = (): Shared => {
  const host = globalThis as { [SHARED]?: Shared }

  return (host[SHARED] ??= {
    runs: new Map(),
    claims: new Map(),
    titles: new Map(),
    projects: new Map(),
    identities: new Map(),
    catalogs: new Map(),
    waiting: new Map(),
    spawned: new Set(),
    known: new Map(),
    arranged: 0,
    starting: new Set(),
    asks: new Map(),
    checks: new Map(),
    balances: new Map(),
    checked: new Set(),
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

export const canStart = (session: Session | undefined) =>
  Boolean(session) &&
  basename(dirname(session!.location.directory)) === basename(LIBRARY) &&
  !session!.parentID &&
  !session!.fork &&
  !session!.metadata?.capy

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

export type View = {
  open: Set<string>
  active?: string
  groupBy: "project" | "captain"
  limit: number
  openTabs: "activity" | "needs-me" | "never"
  crew: boolean
  hidden: Set<string>
}

type Group = { owner: string; name: string }

type Session = Awaited<ReturnType<Context["session"]["get"]>>

type Plan = {
  org: Org
  folder: string
  subject: Subject
  group: string
  parentID?: string
  links: Array<Link>
  started: Array<string>
}

export type Step = {
  id: string
  root: string
  sessionID: string
  activity: string
  working: boolean
  wants: boolean
  action: "import" | "replace" | "move" | "none"
  directory?: string
}

const modelRef = (id: string) => ({ id: Model.ID.make(id), providerID: PROVIDER })
const folderNamed = (group: string) => group.replaceAll(/[^\p{L}\p{N} _-]/gu, "-")

const followMetadata = ({ after, known, until }: Follow) => ({
  capy: { follow: { known, ...(after ? { after } : {}), ...(until ? { until } : {}) } },
})

const quietChild = (id: string) => ({
  codemodeAgent: { childID: sessionIDOf(id), kind: "agent", structured: false },
})

function ruleOf({ hidden, crew }: Pick<View, "hidden" | "crew">) {
  return JSON.stringify({ hidden: [...hidden].sort(), crew })
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)

const shows = (thread: Thread, { hidden, crew }: View) => !hidden.has(thread.projectId ?? "") && (thread.member || crew)

function wants(thread: Thread, { openTabs }: View) {
  const needsMe = Boolean(thread.needsYou)

  return (
    openTabs !== "never" && (needsMe || (openTabs === "activity" && (thread.hasUnreads || thread.status === "working")))
  )
}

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

const isElsewhere = (session: Session | undefined, folder: string) =>
  Boolean(session) && basename(session!.location.directory) !== folder

const stepOf = (thread: Thread, view: View) => {
  const { activity, working } = fromThread(thread)

  return {
    id: thread.id,
    root: thread.id,
    sessionID: sessionIDOf(thread.id),
    activity,
    working,
    wants: wants(thread, view),
  }
}

export function createMirror(ctx: Context) {
  const { runs, claims, titles, projects, identities, catalogs, waiting, spawned, known, starting } = shared()
  const { asks: openAsks, checks, checked, balances } = shared()
  const asks = createAsks(ctx, openAsks)
  const organizations = createOrgs(ctx, identities)
  const plans = new Map<string, Plan>()

  const syncedOf = async (id: string) => (await ctx.storage.get(`mirror:${id}`)) as Synced | undefined
  const remember = (id: string, synced: Synced) => ctx.storage.set(`mirror:${id}`, synced)
  const linkedOf = async (id: string) => ((await ctx.storage.get(`linked:${id}`)) as Array<string> | undefined) ?? []
  const busy = (id: string) => runs.has(sessionIDOf(id)) || (claims.get(id) ?? 0) > Date.now()

  const syncedIn = async (org: Org, id: string) => {
    const synced = await syncedOf(id)

    if (!synced || synced.org === org.id) {
      return synced
    }
    const moved = { ...synced, org: org.id }
    await remember(id, moved)

    return moved
  }

  const orgOf = async (source: Source): Promise<Org> => {
    const [synced, { orgs, problems }] = await Promise.all([syncedOf(source.id), organizations.list()])
    const org = orgs.find(({ id }) => id === synced?.org) ?? (synced?.org || orgs.length > 1 ? undefined : orgs[0])

    if (!org) {
      throw new Error(problems[0] ?? "This thread's Capy organization is not connected. Run /connect and choose Capy.")
    }
    return org
  }

  const client = async (source: Source) => (await orgOf(source)).client

  const catalogOf = async (org: Org): Promise<Catalog> => {
    const known = catalogs.get(org.id)

    if (known) {
      return known
    }
    const fresh = await org.client.models()

    const catalog: Catalog = {
      items: fresh.items.map(({ id, name, reasoningModes }) => ({ id, name, reasoningModes })),
      default: { modelId: fresh.default.modelId },
    }
    catalogs.set(org.id, catalog)
    await ctx.storage.set(`catalog:${org.id}`, catalog)

    return catalog
  }

  const abilitiesOf = async (projectId: string) =>
    (await ctx.storage.get(`abilities:${projectId}`)) as Abilities | undefined

  const balanceOf = async (org: Org) => {
    const known = balances.get(org.id)

    if (known && known.at > Date.now() - BALANCE_MS) {
      return known.balance
    }
    const balance = await org.client.balance().catch(() => undefined)
    balances.set(org.id, { at: Date.now(), balance })

    return balance
  }

  const check = async (projectId: string): Promise<Abilities> => {
    const { orgs, problems } = await organizations.list()
    const org = orgs.find(({ id }) => id === projects.get(projectId)?.org)

    if (!org) {
      throw new Error(problems[0] ?? "This project's Capy organization is not connected. Run /connect and choose Capy.")
    }
    const models = await catalogOf(org)
    const model = smallModel(models.items, models.default.modelId)
    const abilities = await askAbilities(org.client, { projectId, requestId: randomUUID(), model })
    await ctx.storage.set(`abilities:${projectId}`, abilities)
    await Promise.all([...checked].map((reload) => reload().catch((cause: unknown) => console.error(cause))))

    return abilities
  }

  const foldersOf = async (): Promise<Folders> => {
    const state = shared()
    const saved = state.folders ?? ((await ctx.storage.get("folders")) as Folders | undefined) ?? {}

    return (state.folders ??= saved)
  }

  const folderFor = async (org: Org, { owner, name }: Group) => {
    const folders = await foldersOf()
    const plain = folderNamed(name)
    const candidates = [plain, `${plain} (${folderNamed(org.name)})`, `${plain} (${folderNamed(owner)})`]

    const folder =
      candidates.find((candidate) => (folders[candidate.toLowerCase()]?.owner ?? owner) === owner) ?? candidates[2]

    if (folders[folder.toLowerCase()]?.org !== org.id) {
      folders[folder.toLowerCase()] = { folder, owner, org: org.id }
      await ctx.storage.set("folders", folders)
    }
    return folder
  }

  const placeOf = async (org: Org, owner: string) => {
    if (owner.startsWith("none-")) {
      return {}
    }
    if (!owner.startsWith("jam_")) {
      return { projectId: owner }
    }
    const { projectId } = known.get(owner)?.thread ?? (await org.client.thread(owner))

    return { captainId: owner, ...(projectId ? { projectId } : {}) }
  }

  const start: Host["start"] = async (sessionID, { clientKey, text }, choice) => {
    const session = await ctx.session.get({ sessionID })
    const existing = sourceOf(session)

    if (existing) {
      return existing
    }
    const claim = (await foldersOf())[basename(session.location.directory).toLowerCase()]
    const { orgs, problems } = await organizations.list()
    const org = orgs.find(({ id }) => id === claim?.org)

    if (!claim || !org) {
      throw new Error(problems[0] ?? "This folder's Capy organization is not connected. Run /connect and choose Capy.")
    }
    starting.add(sessionID)

    try {
      const place = await placeOf(org, claim.owner)
      const thread = await org.client.create({ requestId: clientKey, message: text, model: choice, ...place })
      const { title, activity } = fromThread(thread)
      known.set(thread.id, { org, thread })
      claims.set(thread.id, Date.now() + CLAIM_MS)
      await adopt(ctx, thread.id, sessionID)
      await remember(thread.id, {
        known: [],
        activity,
        title,
        model: choice.modelId,
        group: claim.folder,
        org: org.id,
      })
      const metadata = { ...session.metadata, capy: { threadId: thread.id, openedBy: clientKey } }
      await ctx.session.update({ sessionID, metadata, ...(thread.title ? { title } : {}) })

      return { kind: "thread", id: thread.id }
    } finally {
      starting.delete(sessionID)
    }
  }

  const host: Host = {
    client,
    start,
    titles,
    runs,
    async keep(source, position) {
      const synced = await syncedOf(source.id)

      if (synced) {
        await remember(source.id, { ...synced, ...position })
      }
      claims.delete(source.id)
    },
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
      const org = await orgOf(source)
      const capy = org.client

      const [synced, thread] = await Promise.all([
        syncedOf(source.id),
        source.kind === "thread" ? capy.thread(source.id) : undefined,
      ])
      const subject = thread ? fromThread(thread) : fromSubagent(await capy.subagent(source.id))

      const { activity, title } = subject
      const model = subject.model ?? synced?.model ?? null

      if (synced && synced.title !== title) {
        await ctx.session.update({ sessionID: sessionIDOf(source.id), title })
      }
      await remember(source.id, { ...position, activity, title, model, group: synced?.group ?? "", org: org.id })
      claims.delete(source.id)

      if (!thread) {
        return undefined
      }
      await asks.show(thread, await ctx.session.get({ sessionID: sessionIDOf(source.id) }))

      return asks.tell(thread)
    },
  }

  const append = async (capy: Client, subject: Subject, synced: Synced, blocked = false) => {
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
    await remember(source.id, { ...position, activity, title, model, group: synced.group, org: synced.org })

    if (!fresh.length && !working && !blocked) {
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

  const appendOnce = async (capy: Client, subject: Subject, synced: Synced, blocked = false) => {
    const { id } = subject.source
    claims.set(id, Date.now() + CLAIM_MS)

    const started = await append(capy, subject, synced, blocked).catch((cause: unknown) => {
      claims.delete(id)
      throw cause
    })

    if (!started) {
      claims.delete(id)
    }
  }

  const loadProjects = async (org: Org, threads: Array<Thread>) => {
    const listed = [...projects.values()].some((project) => project.org === org.id)

    if (listed && threads.every(({ projectId }) => !projectId || projects.has(projectId))) {
      return
    }
    for (const { id, name } of await org.client.projects()) {
      projects.set(id, { name, org: org.id })
    }
  }

  const showOrHide = async (thread: Thread, session: Session, view: View) => {
    const key = `hid:${thread.id}`
    const visible = shows(thread, view)

    if (!visible && !session.time.archived) {
      await ctx.storage.set(key, true)
      await ctx.session.update({ sessionID: session.id, archived: true })
    }
    if (visible && (await ctx.storage.get(key))) {
      await ctx.storage.set(key, false)
      await ctx.session.update({ sessionID: session.id, archived: false })
    }

    return visible
  }

  const showAndHideOlder = async (org: Org, view: View, isCurrent: () => boolean) => {
    const key = `rule:${org.id}`
    const rule = ruleOf(view)

    if (((await ctx.storage.get(key)) ?? EVERYTHING) === rule) {
      return
    }

    for (const { folder, org: owner } of Object.values(await foldersOf())) {
      if (owner !== org.id) {
        continue
      }
      const { data } = await ctx.session.list({ directory: join(LIBRARY, folder), parentID: null, limit: 200 })

      for (const session of data) {
        const source = sourceOf(session)

        if (source?.kind !== "thread") {
          continue
        }
        const thread = known.get(source.id)?.thread ?? (await org.client.thread(source.id).catch(() => undefined))

        if (!isCurrent()) {
          return
        }
        if (thread) {
          await showOrHide(thread, session, view)
        }
      }
    }

    await ctx.storage.set(key, rule)
  }

  const folderOf = async (org: Org, thread: Thread, { groupBy }: View, synced: Synced | undefined) => {
    const { title } = fromThread(thread)
    const project = projects.get(thread.projectId ?? "")
    const leads = thread.crewCount !== null && (thread.crewCount > 0 || synced?.group === title)

    const captain = thread.captain
      ? { owner: thread.captain.jamId, name: thread.captain.name }
      : leads
        ? { owner: thread.id, name: title }
        : undefined

    const group: Group =
      groupBy === "captain" && captain
        ? captain
        : thread.projectId && project
          ? { owner: thread.projectId, name: project.name }
          : { owner: `none-${org.id}`, name: "No project" }

    return { group, folder: await folderFor(org, group) }
  }

  const moveTo = async (id: string, synced: Synced, { group, folder }: { group: Group; folder: string }) => {
    const directory = join(LIBRARY, folder)
    await mkdir(directory, { recursive: true })
    await remember(id, { ...synced, group: group.name })

    return directory
  }

  const family = async (org: Org, thread: Thread, chosen: Array<Thread>, view: View): Promise<Array<Step>> => {
    const { open, active } = view
    const capy = org.client
    const subject = fromThread(thread)
    const sessionID = sessionIDOf(thread.id)
    const mayBeStarting = starting.size > 0

    const [synced, session, wasLive] = await Promise.all([
      syncedIn(org, thread.id),
      ctx.session.get({ sessionID }).catch(() => undefined),
      ctx.storage.get(`live:${thread.id}`),
    ])

    const crew = chosen.filter((other) => other.captain?.jamId === thread.id)
    const place = await folderOf(org, thread, view, synced)
    const { folder, group } = place
    const step = stepOf(thread, view)

    if (session ? !sourceOf(session) : mayBeStarting) {
      return [{ ...step, action: "none", wants: false }]
    }

    const changed = !session || !synced || synced.activity !== subject.activity || subject.working
    const elsewhere = isElsewhere(session, folder)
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
      org,
      folder,
      subject: of,
      group: group.name,
      parentID,
      links: linksOf(of.source.id),
      started: all.map(({ id }) => id),
    })

    if (session && !busy(thread.id)) {
      await asks.show(thread, session)
    }

    const decide = async (): Promise<Step["action"]> => {
      if (!session) {
        return "import"
      }
      if (busy(thread.id)) {
        return "none"
      }
      if (!synced) {
        return "replace"
      }
      if (changed && !open.has(sessionID)) {
        const children = await ctx.session.list({ parentID: sessionID, limit: 1 })

        if (!children.data.length) {
          return "replace"
        }
      }
      if (elsewhere && active !== sessionID) {
        return picked.some(({ id }) => busy(id)) ? "replace" : "move"
      }
      if (!changed) {
        return "none"
      }
      waiting.set(thread.id, linksOf(thread.id))
      await appendOnce(capy, subject, synced, await asks.isNews(thread))

      return "none"
    }

    const action = await decide()

    const reloads = action === "import" || action === "replace"
    const directory = action === "move" && synced ? await moveTo(thread.id, synced, place) : undefined

    if (reloads) {
      plans.set(thread.id, planned(subject))
    }

    const children = picked.map(async (subagent): Promise<Step> => {
      const child = fromSubagent(subagent)
      const childID = sessionIDOf(subagent.id)
      const childStep = {
        id: subagent.id,
        root: thread.id,
        sessionID: childID,
        activity: child.activity,
        working: child.working,
        wants: false,
      }

      const [childSynced, childSession] = await Promise.all([
        syncedIn(org, subagent.id),
        ctx.session.get({ sessionID: childID }).catch(() => undefined),
      ])

      if (!childSession || reloads) {
        plans.set(subagent.id, planned(child, sessionIDOf(parentOf(subagent))))

        return { ...childStep, action: "import" }
      }

      if (directory || busy(subagent.id) || !childSynced) {
        return { ...childStep, action: "none" }
      }
      if (childSynced.activity !== child.activity || child.working) {
        waiting.set(subagent.id, linksOf(subagent.id))
        await appendOnce(capy, child, childSynced)
      }

      return { ...childStep, action: "none" }
    })

    return [{ ...step, action, ...(directory ? { directory } : {}) }, ...(await Promise.all(children))]
  }

  const syncOrg = async (org: Org, view: View, isCurrent: () => boolean) => {
    const { listed, chosen } = await org.client.threads(view.limit, (threads) => {
      const captains = new Set(
        threads.filter((thread) => thread.member && thread.crewCount !== null).map(({ id }) => id),
      )

      return threads.filter(
        (thread) =>
          !thread.archived &&
          !isCheck(thread) &&
          shows(thread, view) &&
          (thread.member || captains.has(thread.captain?.jamId ?? "")),
      )
    })

    for (const thread of listed) {
      titles.set(thread.id, fromThread(thread).title)
      known.set(thread.id, { org, thread })
    }
    await Promise.all([catalogOf(org), loadProjects(org, listed), showAndHideOlder(org, view, isCurrent)])
    const families = await Promise.all(chosen.map((thread) => family(org, thread, chosen, view)))
    await organizations.synced(org)

    return families.flat()
  }

  return {
    host,

    watchAnswers: () => asks.watch(),

    onChecked(reload: () => Promise<void>) {
      checked.add(reload)

      return () => {
        checked.delete(reload)
      }
    },

    async skillsFor(folder: string) {
      const claim = (await foldersOf())[folder.toLowerCase()]
      const owner = known.get(claim?.owner ?? "")?.thread.projectId ?? claim?.owner

      return (owner && (await abilitiesOf(owner))?.skills) || []
    },

    async check(projectId: string) {
      const running = checks.get(projectId) ?? check(projectId)
      checks.set(projectId, running)
      const delivered = () => checks.get(projectId) === running && checks.delete(projectId)

      try {
        const abilities = await Promise.race([running, sleep(CHECK_WAIT_MS, undefined, { ref: false })])

        if (abilities) {
          delivered()
        }
        return { done: Boolean(abilities) }
      } catch (cause) {
        delivered()
        throw cause
      }
    },

    async modelsFor(folder: string): Promise<Array<CapyModel>> {
      const claim = (await foldersOf())[folder.toLowerCase()]
      const { orgs } = await organizations.list()
      const org = orgs.find(({ id }) => id === claim?.org) ?? orgs[0]
      const saved = async () => (await ctx.storage.get(`catalog:${claim?.org ?? org?.id}`)) as Catalog | undefined
      const catalog = org ? await catalogOf(org).catch(saved) : await saved()

      return catalog?.items ?? []
    },

    async arrange(view: View) {
      shared().arranged++

      const arranged = [...known.values()].map(async ({ org, thread }): Promise<Array<Step>> => {
        const sessionID = sessionIDOf(thread.id)

        const [synced, session] = await Promise.all([
          syncedOf(thread.id),
          ctx.session.get({ sessionID }).catch(() => undefined),
        ])

        if (!session || !synced || !sourceOf(session) || !(await showOrHide(thread, session, view))) {
          return []
        }
        const place = await folderOf(org, thread, view, synced)

        if (!isElsewhere(session, place.folder) || view.active === sessionID || busy(thread.id)) {
          return []
        }
        const { data: children } = await ctx.session.list({ parentID: sessionID, limit: 200 })

        if (children.some((child) => busy(sourceOf(child)?.id ?? ""))) {
          return []
        }
        const directory = await moveTo(thread.id, synced, place)

        return [{ ...stepOf(thread, view), action: "move", directory }]
      })

      return { steps: (await Promise.all(arranged)).flat() }
    },

    async icon() {
      const icon = await readFile(new URL("../assets/capy.png", import.meta.url), "base64")

      return { icon: `data:image/png;base64,${icon}` }
    },

    async sync(view: View) {
      const { arranged } = shared()
      const isCurrent = () => shared().arranged === arranged
      const { orgs, problems } = await organizations.list()
      const results = await Promise.allSettled(orgs.map((org) => syncOrg(org, view, isCurrent)))
      const steps: Array<Step> = []

      for (const [index, result] of results.entries()) {
        if (result.status === "fulfilled") {
          steps.push(...result.value)
          continue
        }
        await organizations.failed(orgs[index], result.reason)
        problems.push(messageOf(result.reason))
      }

      const listed = orgs.map(async (org) => {
        const own = [...projects].filter(([, project]) => project.org === org.id)

        const described = own.map(async ([id, { name }]) => {
          const abilities = await abilitiesOf(id)
          const { skills = [], servers = [], checkedAt } = abilities ?? {}

          return { id, name, ...(checkedAt ? { checkedAt, skills: skills.length, servers } : {}) }
        })
        const balance = await balanceOf(org)

        return {
          id: org.id,
          name: org.name,
          ...(typeof balance?.remainingDollars === "number" ? { dollarsLeft: balance.remainingDollars } : {}),
          projects: (await Promise.all(described)).sort(byName),
        }
      })

      return { steps, problems, orgs: (await Promise.all(listed)).sort(byName) }
    },

    async transcript(id: string) {
      const plan = plans.get(id)

      if (!plan) {
        throw new Error("Sync Capy before loading a transcript.")
      }
      const { org, folder, subject, group, parentID, links, started } = plan
      const { source } = subject
      const [entries, models] = await Promise.all([org.client.latest(source, HISTORY), catalogOf(org)])
      const thread = source.kind === "thread" ? known.get(id)?.thread : undefined
      const note = thread && (await asks.tell(thread))
      const directory = join(LIBRARY, folder)
      await mkdir(directory, { recursive: true })
      const used = subject.model ?? entries.findLast((entry) => entry.model)?.model
      const model = modelRef(models.items.some((item) => item.id === used) ? used! : models.default.modelId)
      await ctx.storage.set(`linked:${id}`, [...new Set([...links.map((link) => link.id), ...started])])
      const { activity, title } = subject
      const synced: Synced = { ...positionOf(entries), activity, title, model: model.id, group, org: org.id }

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
          messages: toMessages({ owner: id, entries, links, model, titles, note }),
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
      const thread = known.get(id)?.thread

      if (thread) {
        await asks.show(thread, session)
      }
      return {}
    },
  }
}
