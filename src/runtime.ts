import { APICallError, type LanguageModelV3, type LanguageModelV3StreamPart } from "@ai-sdk/provider"

export type RuntimeEvent =
  | { type: "tool-start"; id: string; name: string; input: Record<string, string> }
  | { type: "tool-end"; id: string; name: string; output: string }
  | { type: "text"; id: string; text: string }
  | { type: "text-end"; id: string }

const NO_USAGE = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
}

export function runtimeModel<Turn>(input: {
  provider: string
  modelId: string
  turnKey: string
  run: (turn: Turn, signal?: AbortSignal) => AsyncIterable<RuntimeEvent>
}): LanguageModelV3 {
  return {
    specificationVersion: "v3",
    provider: input.provider,
    modelId: input.modelId,
    supportedUrls: {},
    async doGenerate() {
      throw new Error(`${input.provider} only runs session turns`)
    },
    async doStream(options) {
      const turn = findTurn<Turn>(options, input.turnKey)

      if (!turn) {
        throw new Error(`${input.provider} only runs session turns`)
      }
      return { stream: toStream(withStatus(toParts(input.run(turn, options.abortSignal)))) }
    },
  }
}

function findTurn<Turn>(options: { providerOptions?: Record<string, Record<string, unknown>> }, key: string) {
  for (const group of Object.values(options.providerOptions ?? {})) {
    if (group?.[key]) return group[key] as Turn
  }
}

async function* toParts(events: AsyncIterable<RuntimeEvent>): AsyncGenerator<LanguageModelV3StreamPart> {
  const open = new Set<string>()
  yield { type: "stream-start", warnings: [] }

  for await (const event of events) {
    if (event.type === "text") {
      if (!open.has(event.id)) {
        yield { type: "text-start", id: event.id }
      }
      open.add(event.id)
      yield { type: "text-delta", id: event.id, delta: event.text }
    }

    if (event.type === "text-end" && open.delete(event.id)) {
      yield { type: "text-end", id: event.id }
    }
    if (event.type === "tool-start") {
      yield {
        type: "tool-call",
        toolCallId: event.id,
        toolName: event.name,
        input: JSON.stringify(event.input),
        providerExecuted: true,
        dynamic: true,
      }
    }
    if (event.type === "tool-end") {
      yield { type: "tool-result", toolCallId: event.id, toolName: event.name, result: event.output, dynamic: true }
    }
  }

  for (const id of open) {
    yield { type: "text-end", id }
  }
  yield { type: "finish", usage: NO_USAGE, finishReason: { unified: "stop", raw: "stop" } }
}

async function* withStatus(
  parts: AsyncGenerator<LanguageModelV3StreamPart>,
): AsyncGenerator<LanguageModelV3StreamPart> {
  try {
    yield* parts
  } catch (cause) {
    if (!(cause instanceof Error && "status" in cause && typeof cause.status === "number" && cause.status >= 400)) {
      throw cause
    }
    const { message, status } = cause
    const responseBody = JSON.stringify({ message })
    yield {
      type: "error",
      error: new APICallError({ message, url: "", requestBodyValues: {}, statusCode: status, responseBody, cause }),
    }
  }
}

const toStream = (parts: AsyncGenerator<LanguageModelV3StreamPart>) =>
  new ReadableStream<LanguageModelV3StreamPart>({
    async pull(controller) {
      const next = await parts.next()

      if (next.done) {
        controller.close()
      } else {
        controller.enqueue(next.value)
      }
    },
    async cancel() {
      await parts.return(undefined)
    },
  })
