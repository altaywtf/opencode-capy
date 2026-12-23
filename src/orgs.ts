import { Integration, type Plugin, Provider } from "@opencode/plugin"
import { CapyError, type Client, createClient } from "./capy.ts"

export type Context = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

type Connection = NonNullable<Awaited<ReturnType<Context["integration"]["connection"]["active"]>>>

export type Org = { id: string; name: string; client: Client; connection: Connection }

export const PROVIDER = Provider.ID.make("capy")
export const INTEGRATION = Integration.ID.make(PROVIDER)

const UNAUTHORIZED = 401
const FORBIDDEN = 403

const nameOf = (connection: Connection) => (connection.type === "env" ? connection.name : connection.label)
export const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

export function createOrgs(ctx: Context, identities: Map<string, { id: string; name: string }>) {
  const identify = async (key: string, client: Client, connection: Connection) => {
    const known = identities.get(key)

    if (known) {
      return known
    }
    const identity = await client.organization().catch((cause: unknown) => {
      if (cause instanceof CapyError && cause.status === FORBIDDEN) {
        return { id: connection.type === "env" ? connection.name : connection.id, name: nameOf(connection) }
      }
      throw cause
    })
    identities.set(key, identity)

    return identity
  }

  const setStatus = (connection: Connection, message?: string) =>
    ctx.integration.connection.status({
      integrationID: INTEGRATION,
      connection,
      status: message ? { status: "needs_auth", message } : undefined,
    })

  const report = async (connection: Connection, cause: unknown) => {
    if (cause instanceof CapyError && cause.status === UNAUTHORIZED) {
      await setStatus(connection, cause.message)
    }
  }

  const open = async (connection: Connection): Promise<Org | undefined> => {
    const credential = await ctx.integration.connection.resolve(connection)

    if (credential?.type !== "key") {
      return undefined
    }
    const client = createClient({
      key: credential.key,
      name: nameOf(connection),
      baseURL: process.env.CAPY_BASE_URL ?? "https://api.capy.ai/api/v1",
    })

    try {
      return { ...(await identify(credential.key, client, connection)), client, connection }
    } catch (cause) {
      await report(connection, cause)
      throw cause
    }
  }

  return {
    async synced({ connection }: Org) {
      if (connection.status) {
        await setStatus(connection)
      }
    },

    failed: ({ connection }: Org, cause: unknown) => report(connection, cause),

    async list(): Promise<{ orgs: Array<Org>; problems: Array<string> }> {
      const { data } = await ctx.integration.get({ integrationID: INTEGRATION })
      const opened = await Promise.allSettled(data.connections.map(open))
      const orgs = new Map<string, Org>()

      for (const result of opened) {
        if (result.status === "fulfilled" && result.value && !orgs.has(result.value.id)) {
          orgs.set(result.value.id, result.value)
        }
      }
      return {
        orgs: [...orgs.values()],
        problems: opened.flatMap((result) => (result.status === "rejected" ? [messageOf(result.reason)] : [])),
      }
    },
  }
}
