import type { Plugin } from "@opencode/plugin"
import type { CrewEngine } from "./crew/engine.ts"

/**
 * Crew tool registration (spec §8.3). Tools are registered under the `crew`
 * namespace so their effective names are `crew_update`, `crew_model`, … Every
 * tool sets `options: { namespace: "crew", codemode: false }` (spike ruling R2)
 * so Code Mode never wraps them and the namespace is explicit.
 */

export interface ToolContext {
  sessionID: string
  signal?: AbortSignal
}

export interface ToolResult {
  content: string
}

export interface ToolDef {
  /** Un-prefixed tool name: the `crew` namespace makes it `crew_<name>`. */
  name: string
  description: string
  /** JSON Schema for the tool input. */
  input: Record<string, unknown>
  execute(input: unknown, context: ToolContext): Promise<ToolResult>
}

export const CREW_TOOL_NAMESPACE = { name: "crew", description: "Crew orchestration and mission control" } as const

/** Register the given tools inside the `crew` namespace on one plugin instance. */
export async function registerTools(ctx: Plugin.Context, tools: ToolDef[]): Promise<void> {
  if (tools.length === 0) return
  await ctx.tool.transform((editor) => {
    editor.namespace({ name: CREW_TOOL_NAMESPACE.name, description: CREW_TOOL_NAMESPACE.description })
    for (const tool of tools) {
      editor.add({
        name: tool.name,
        description: tool.description,
        input: tool.input,
        options: { namespace: CREW_TOOL_NAMESPACE.name, codemode: false },
        execute: async (input: unknown, context: { sessionID?: unknown }) => {
          const res = await tool.execute(input, { sessionID: String(context?.sessionID ?? "") })
          return { content: res.content }
        },
      } as never)
    }
  })
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const UPDATE_SCHEMA = {
  type: "object",
  properties: {
    note: {
      type: "string",
      minLength: 1,
      maxLength: 140,
      description: "One plain sentence (at most 140 characters): what you are doing or just learned.",
    },
  },
  required: ["note"],
  additionalProperties: false,
} as const

const MODEL_SCHEMA = {
  type: "object",
  properties: {
    role: {
      type: "string",
      enum: ["researcher", "developer", "reviewer", "qa", "all"],
      description: 'Which role to change; "all" sets every role. Omit to just show the table.',
    },
    model: {
      type: "string",
      description: '"providerID/modelID" from the model catalog, or "inherit" to clear the session override.',
    },
  },
  additionalProperties: false,
} as const

export function crewUpdateTool(engine: CrewEngine): ToolDef {
  return {
    name: "update",
    description:
      "Post a short presence milestone for the Crew panel: one plain sentence (at most 140 characters) about what you are doing or just learned. Use it when you start, when you find the cause or change plan, at a milestone, when blocked, and when you finish — never on a timer. Optional for the work itself; automatic activity already shows what tool you are running.",
    input: UPDATE_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.update(context.sessionID, input),
  }
}

export function crewModelTool(engine: CrewEngine): ToolDef {
  return {
    name: "model",
    description:
      'Show or change the model used by Crew roles in this session. Without arguments it lists the effective model per role and where it came from (session override, project config, or inherited from the coordinator). With role and model it sets a session-scoped override that applies from the next dispatch; role "all" covers every role and model "inherit" clears an override. Unknown models return close matches from the catalog.',
    input: MODEL_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.model(context.sessionID, input),
  }
}

/** Every Crew tool for the current build; later tasks extend this list. */
export function crewToolDefs(engine: CrewEngine): ToolDef[] {
  return [crewUpdateTool(engine), crewModelTool(engine)]
}
