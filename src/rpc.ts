import { Rpc } from "@opencode/plugin/rpc"
import type { Plugin } from "@opencode/plugin"
import type { AgentSegment, AgentStep, CrewSnapshot } from "./crew/types.ts"

/**
 * Crew RPC: the GUI half calls these through `Server.RpcAsync("crew", method, input)`
 * and listens for `rpc.crew.changed` / `rpc.crew.needs` events.
 *
 * Schemas are JSON Schema: inputs are validated strictly, outputs use open
 * object schemas because the snapshot shape grows across tasks (Task 7
 * mirrors it in the GUI) and strict RPC output validation would reject any
 * drift. Handlers return plain JSON.
 */

const sessionIDInput = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const snapshotOutput = {
  type: "object",
  properties: {
    rootID: { type: "string" },
    title: { type: "string" },
    directory: { type: "string" },
    version: { type: "number" },
    generatedAt: { type: "number" },
  },
  required: ["rootID", "title", "directory", "version", "generatedAt"],
  additionalProperties: true,
} as const

const actInput = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    action: {
      type: "string",
      enum: ["allow_once", "deny", "interrupt", "abandon", "retry", "set_model", "answer_escalation", "dismiss"],
    },
    targetID: { type: "string" },
    payload: { type: "object", additionalProperties: true },
  },
  required: ["sessionID", "action"],
  additionalProperties: false,
} as const

const actOutput = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    error: { type: "string" },
  },
  required: ["ok"],
  additionalProperties: false,
} as const

const timelineOutput = {
  type: "array",
  items: { type: "object", additionalProperties: true },
} as const

const stepsInput = {
  type: "object",
  properties: { sessionID: { type: "string" }, agentSessionID: { type: "string" } },
  required: ["sessionID", "agentSessionID"],
  additionalProperties: false,
} as const

const eventData = {
  type: "object",
  properties: {
    rootID: { type: "string" },
    sessionID: { type: "string" },
    version: { type: "number" },
    needs: { type: "number" },
  },
  additionalProperties: true,
} as const

export const CrewRpc = Rpc.define({
  id: "crew",
  methods: {
    snapshot: { input: sessionIDInput, output: snapshotOutput },
    act: { input: actInput, output: actOutput },
    timeline: { input: sessionIDInput, output: timelineOutput },
    steps: { input: stepsInput, output: timelineOutput },
  },
  events: {
    changed: { schema: eventData },
    needs: { schema: eventData },
  },
})

export type ActAction = "allow_once" | "deny" | "interrupt" | "abandon" | "retry" | "set_model" | "answer_escalation" | "dismiss"

export interface ActInput {
  sessionID: string
  action: ActAction
  targetID?: string
  payload?: Record<string, unknown>
}

export interface ActResult {
  ok: boolean
  error?: string
}

export interface CrewRpcApi {
  snapshot(sessionID: string): Promise<CrewSnapshot>
  act(input: ActInput): Promise<ActResult>
  timeline(sessionID: string): Promise<AgentSegment[]>
  steps(agentSessionID: string): Promise<AgentStep[]>
}

/** Register the Crew RPC on one plugin instance (one per location runtime). */
export async function registerRpc(ctx: Plugin.Context, api: CrewRpcApi) {
  return ctx.rpc.register(CrewRpc, {
    snapshot: async (input: unknown) => {
      const { sessionID } = input as { sessionID: string }
      return api.snapshot(sessionID)
    },
    act: async (input: unknown) => {
      return api.act(input as ActInput)
    },
    timeline: async (input: unknown) => {
      const { sessionID } = input as { sessionID: string }
      return api.timeline(sessionID)
    },
    steps: async (input: unknown) => {
      const { agentSessionID } = input as { agentSessionID: string }
      return api.steps(agentSessionID)
    },
  })
}
