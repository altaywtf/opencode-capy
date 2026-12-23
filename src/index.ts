import { randomUUID } from "node:crypto"
import { basename, dirname } from "node:path"
import { Model, Plugin, Provider } from "@opencode/plugin"
import { canStart, capyOf, createMirror, LIBRARY, sourceOf, type View } from "./mirror.ts"
import type { Upload } from "./capy.ts"
import { INTEGRATION, PROVIDER } from "./orgs.ts"
import { type Outgoing, runTurn, stopRun, type Turn } from "./provider.ts"
import { CapyRpc } from "./rpc.ts"
import { runtimeModel } from "./runtime.ts"
import { loadSessions } from "./sessions.ts"
import type { Synced } from "./state.ts"
import { nameSkills, offerCapyTools } from "./tools.ts"

const reported =
  (run: (input: unknown) => Promise<Record<string, unknown>>) =>
  async (input: unknown): Promise<Record<string, unknown>> =>
    run(input).catch((cause: unknown) => ({ error: cause instanceof Error ? cause.message : String(cause) }))

const idOf = (input: unknown) => {
  const { id } = input as { id: string }

  if (!/^jam_[0-9A-Z]+$/i.test(id)) {
    throw new Error("Not a Capy id")
  }
  return id
}

type Attached = { mime: string; name?: string; data?: string }

type Typed = Map<string, { text: string; files?: ReadonlyArray<Attached> }>

const NOTHING_TYPED: { typed: Typed; failed: Set<string> } = { typed: new Map(), failed: new Set() }

const uploadOf = ({ data, mime, name }: Attached, index: number): Upload => {
  if (data === undefined || mime === "application/x-directory") {
    throw new Error(`Your message was not sent. ${name ?? "An attachment"} can't be sent to Capy.`)
  }
  return {
    name: name ?? `attachment-${index + 1}`,
    mediaType: mime,
    base64: data,
  }
}

const viewOf = (input: unknown): View => {
  const { open, hidden, ...view } = input as Omit<View, "open" | "hidden"> & {
    open: Array<string>
    hidden: Array<string>
  }

  return { ...view, open: new Set(open), hidden: new Set(hidden) }
}

export default Plugin.define({
  id: "capy",
  async setup(ctx) {
    await ctx.integration.transform((editor) => {
      editor.update(PROVIDER, (integration) => {
        integration.name = "Capy"
      })
      editor.method.update({ integrationID: PROVIDER, method: { type: "key", label: "Capy API key" } })
      editor.method.update({ integrationID: PROVIDER, method: { type: "env", names: ["CAPY_API_KEY"] } })
    })

    await loadSessions(ctx)
    const mirror = createMirror(ctx)
    let stopReloading: (() => void) | undefined

    if (basename(dirname(ctx.location.directory)) === basename(LIBRARY)) {
      const folder = basename(ctx.location.directory)
      stopReloading = mirror.onChecked(await offerCapyTools(ctx, () => mirror.skillsFor(folder)))
      const items = await mirror.modelsFor(folder)

      await ctx.provider.transform((editor) => {
        for (const { provider } of editor.list()) {
          if (provider.id !== PROVIDER) editor.remove(provider.id)
        }
        editor.add({
          info: {
            ...Provider.Info.empty(PROVIDER),
            integrationID: INTEGRATION,
            name: "Capy",
            activation: "auto",
            package: "aisdk:capy",
            settings: { loaded: randomUUID() },
          },
          models: items.map(({ id, name, reasoningModes = [] }) => {
            const base = Model.Info.default(PROVIDER, Model.ID.make(id))

            return {
              ...base,
              name,
              variants:
                reasoningModes.length > 1 ? reasoningModes.map((mode) => ({ id: Model.VariantID.make(mode) })) : [],
              capabilities: { ...base.capabilities, tools: false, input: ["text", "image", "pdf", "audio", "video"] },
              limit: { ...base.limit, context: 100_000_000, output: 1_000_000 },
            }
          }),
        })
      })
    }

    const typedIn = async (sessionID: string) => {
      const typed: Typed = new Map()
      const failed = new Set<string>()
      let asked: Array<string> = []

      for (const message of await ctx.session.context({ sessionID })) {
        if (message.type === "user") {
          typed.set(message.id, message)
          asked.push(message.id)
        }
        if (message.type === "assistant" || message.type === "idle") {
          if (message.error) {
            asked.forEach((id) => failed.add(id))
          }
          asked = []
        }
      }

      return { typed, failed }
    }

    const language = (modelId: string) =>
      runtimeModel<Turn>({
        provider: PROVIDER,
        modelId,
        turnKey: "capyTurn",
        run: (turn) => runTurn(mirror.host, turn),
      })

    await ctx.aisdk.hook("sdk", (event) => {
      if (event.model.providerID === PROVIDER) {
        event.sdk = { languageModel: language }
      }
    })
    await ctx.aisdk.hook("language", (event) => {
      if (event.model.providerID === PROVIDER) {
        event.language = language(event.model.modelID)
      }
    })

    await ctx.session.hook("prompt", async (event) => {
      const session = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)

      if (!(sourceOf(session)?.kind === "thread" || canStart(session)) || capyOf(event.metadata).follow) {
        return
      }
      const { skills } = event.prompt

      if (skills?.length) {
        event.prompt.text = nameSkills(event.prompt.text, skills)
        event.prompt.skills = undefined
      }
      event.metadata = { ...event.metadata, capy: { ...capyOf(event.metadata), clientKey: event.messageID } }
    })

    await ctx.session.hook(
      "context",
      async (event) => {
        const session = await ctx.session.get({ sessionID: event.sessionID })
        const source = sourceOf(session)

        if (!source && !canStart(session)) {
          throw new Error("This session can't write to Capy. Start a new one in a Capy project.")
        }
        const lastReply = event.messages.findLastIndex((message) => message.role === "assistant")
        const unsent = event.messages.slice(lastReply + 1).filter((message) => message.role === "user")
        const follow = unsent.map((message) => capyOf(message.metadata).follow).find(Boolean)

        const keys = unsent.flatMap((message) => capyOf(message.metadata).clientKey ?? [])
        const { typed, failed } = keys.length ? await typedIn(event.sessionID) : NOTHING_TYPED
        const fresh = keys.filter((key) => !failed.has(key))
        const sending = fresh.length || follow ? fresh : keys.slice(-1)

        const messages = sending.map((clientKey): Outgoing => {
          const message = typed.get(clientKey)

          if (!message) {
            throw new Error("Your message was not sent. OpenCode lost its text, so type it again.")
          }
          return { clientKey, text: message.text, files: (message.files ?? []).map(uploadOf) }
        })

        if (!messages.length && !follow && source?.kind === "subagent") {
          throw new Error("Capy subagents are read-only. Write to the main thread instead.")
        }
        const { id, variant } = event.model
        const choice = { modelId: id, ...(variant && variant !== "default" ? { reasoningMode: variant } : {}) }
        const { openedBy } = capyOf(session.metadata)
        const opens = !source || messages.some(({ clientKey }) => clientKey === openedBy)

        const turnOf = (): Turn => {
          if (messages.length && opens) {
            if (messages[0].files.length) {
              throw new Error("Your message was not sent. Capy takes attachments only after a thread's first message.")
            }
            return { kind: "start", sessionID: event.sessionID, messages, choice }
          }
          if (!source) {
            throw new Error("Type a message to start a Capy thread.")
          }
          if (messages.length) {
            return { kind: "send", source, messages, choice }
          }
          return follow ? { kind: "follow", source, follow } : { kind: "nothing", source }
        }

        const turn = turnOf()

        if (source) {
          await mirror.host.client(source)
        }

        event.system.splice(0)
        event.messages.splice(0, event.messages.length - 1)

        for (const name of Object.keys(event.tools)) {
          delete event.tools[name]
        }
        event.options.capyTurn = turn
      },
      { providerID: PROVIDER },
    )

    const watchStops = async () => {
      for await (const { data } of ctx.event.subscribe({ types: ["session.execution.interrupted"] })) {
        if (data.reason === "user") {
          void stopRun(mirror.host, data.sessionID).catch((cause: unknown) =>
            console.error("Couldn't stop the Capy run", cause),
          )
        } else {
          mirror.host.runs.delete(data.sessionID)
        }
      }
    }
    void watchStops().catch((cause: unknown) => console.error("Stop no longer reaches Capy", cause))
    void mirror.watchAnswers().catch((cause: unknown) => console.error("Couldn't send an answer to Capy", cause))

    const loaded = new Map<string, Synced>()
    await ctx.rpc.register(CapyRpc, {
      sync: reported(async (input) => {
        return mirror.sync(viewOf(input))
      }),
      arrange: reported(async (input) => mirror.arrange(viewOf(input))),
      check: reported(async (input) => mirror.check((input as { project: string }).project)),
      icon: reported(async () => mirror.icon()),
      transcript: reported(async (input) => {
        const id = idOf(input)
        const { transcript, synced } = await mirror.transcript(id)
        loaded.set(id, synced)

        return transcript
      }),
      imported: reported(async (input) => {
        const id = idOf(input)
        const synced = loaded.get(id)

        if (!synced) {
          throw new Error("Load the transcript before confirming its import.")
        }
        loaded.delete(id)

        return mirror.imported(id, synced)
      }),
    })

    return () => stopReloading?.()
  },
})
