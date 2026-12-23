import { Rpc } from "@opencode/plugin/rpc"

const idInput = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  additionalProperties: false,
} as const

const anyObject = { type: "object" } as const

const view = {
  type: "object",
  properties: {
    open: { type: "array", items: { type: "string" } },
    active: { type: "string" },
    groupBy: { type: "string", enum: ["project", "captain"] },
    limit: { type: "integer", minimum: 1, maximum: 100 },
    openTabs: { type: "string", enum: ["activity", "needs-me", "never"] },
    crew: { type: "boolean" },
    hidden: { type: "array", items: { type: "string" } },
  },
  required: ["open", "groupBy", "limit", "openTabs", "crew", "hidden"],
  additionalProperties: false,
} as const

export const CapyRpc = Rpc.define({
  id: "capy",
  methods: {
    sync: { input: view, output: anyObject },
    arrange: { input: view, output: anyObject },
    check: {
      input: {
        type: "object",
        properties: { project: { type: "string" } },
        required: ["project"],
        additionalProperties: false,
      },
      output: anyObject,
    },
    icon: { input: { type: "object", additionalProperties: false }, output: anyObject },
    transcript: { input: idInput, output: anyObject },
    imported: { input: idInput, output: anyObject },
  },
  events: {},
})
