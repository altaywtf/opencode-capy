import { basename, dirname } from "node:path"
import { Integration, Model, Plugin, Provider } from "@opencode/plugin"
import { type Catalog, type Client, createClient } from "./capy.ts"
import { capyOf, createMirror, LIBRARY, PROVIDER, sourceOf, type View } from "./mirror.ts"
import { type Outgoing, runTurn, type Turn } from "./provider.ts"
import { CapyRpc } from "./rpc.ts"
import { runtimeModel } from "./runtime.ts"
import type { Synced } from "./state.ts"

const NO_MODELS: Catalog = { items: [], default: { modelId: "" } }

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

    const client = async (): Promise<Client> => {
      const connection = await ctx.integration.connection.active(PROVIDER)
      const credential = connection ? await ctx.integration.connection.resolve(connection) : undefined
      const key = credential?.type === "key" ? credential.key : undefined

      if (!key) {
        throw new Error("Capy is not connected. Run /connect and choose Capy.")
      }
      return createClient({ key, baseURL: process.env.CAPY_BASE_URL ?? "https://api.capy.ai/api/v1" })
    }

    const mirror = createMirror(ctx, client)

    if (basename(dirname(ctx.location.directory)) === basename(LIBRARY)) {
      const { items } = await mirror
        .catalog()
        .catch(async () => ((await ctx.storage.get("catalog")) as Catalog | undefined) ?? NO_MODELS)

      await ctx.provider.transform((editor) => {
        for (const { provider } of editor.list()) {
          if (provider.id !== PROVIDER) editor.remove(provider.id)
        }
        editor.add({
          info: {
            ...Provider.Info.empty(PROVIDER),
            integrationID: Integration.ID.make(PROVIDER),
            name: "Capy",
            activation: "auto",
            package: "aisdk:capy",
          },
          models: items.map(({ id, name, reasoningModes = [] }) => {
            const base = Model.Info.default(PROVIDER, Model.ID.make(id))

            return {
              ...base,
              name,
              variants:
                reasoningModes.length > 1 ? reasoningModes.map((mode) => ({ id: Model.VariantID.make(mode) })) : [],
              capabilities: { ...base.capabilities, tools: false, input: ["text"] },
              limit: { ...base.limit, context: 100_000_000, output: 1_000_000 },
            }
          }),
        })
      })
    }

    const language = (modelId: string) =>
      runtimeModel<Turn>({
        provider: PROVIDER,
        modelId,
        turnKey: "capyTurn",
        run: (turn, signal) => runTurn(mirror.host, turn, signal),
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

      if (sourceOf(session)?.kind !== "thread" || capyOf(event.metadata).follow) {
        return
      }
      event.metadata = { ...event.metadata, capy: { ...capyOf(event.metadata), clientKey: event.messageID } }
    })

    await ctx.session.hook(
      "context",
      async (event) => {
        const source = sourceOf(await ctx.session.get({ sessionID: event.sessionID }))

        if (!source) {
          throw new Error("Capy models only work in sessions that mirror a Capy thread.")
        }
        const lastReply = event.messages.findLastIndex((message) => message.role === "assistant")
        const unsent = event.messages.slice(lastReply + 1).filter((message) => message.role === "user")
        const follow = unsent.map((message) => capyOf(message.metadata).follow).find(Boolean)

        const messages = unsent.flatMap((message): Array<Outgoing> => {
          const { clientKey } = capyOf(message.metadata)

          if (!clientKey) {
            return []
          }
          if (message.content.some((part) => part.type !== "text")) {
            throw new Error("Attachments don't reach Capy yet. Send text only.")
          }
          return [
            { clientKey, text: message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n") },
          ]
        })

        if (!messages.length && !follow && source.kind === "subagent") {
          throw new Error("Capy subagents are read-only. Write to the main thread instead.")
        }
        const { id, variant } = event.model

        const turn: Turn = messages.length
          ? {
              kind: "send",
              source,
              messages,
              choice: { modelId: id, ...(variant && variant !== "default" ? { reasoningMode: variant } : {}) },
            }
          : follow
            ? { kind: "follow", source, follow }
            : { kind: "nothing", source }

        event.system.splice(0)
        event.messages.splice(0, event.messages.length - 1)

        for (const name of Object.keys(event.tools)) {
          delete event.tools[name]
        }
        event.options.capyTurn = turn
      },
      { providerID: PROVIDER },
    )

    const loaded = new Map<string, Synced>()
    await ctx.rpc.register(CapyRpc, {
      sync: reported(async (input) => {
        if (!(await ctx.integration.connection.active(PROVIDER))) {
          return { connected: false, steps: [] }
        }
        const {
          open,
          active,
          groupBy = "project",
        } = input as { open: Array<string>; active?: string; groupBy?: View["groupBy"] }

        return { connected: true, steps: await mirror.sync({ open: new Set(open), active, groupBy }) }
      }),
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
  },
})
