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
        execute: async (input: unknown, context: { sessionID?: unknown; signal?: AbortSignal }) => {
          const res = await tool.execute(input, {
            sessionID: String(context?.sessionID ?? ""),
            ...(context?.signal ? { signal: context.signal } : {}),
          })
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
      enum: ["researcher", "developer", "devops", "reviewer", "qa", "all"],
      description: 'Which role to change; "all" sets every role. Omit to just show the table.',
    },
    model: {
      type: "string",
      description: '"providerID/modelID" from the model catalog, or "inherit" to clear the session override.',
    },
  },
  additionalProperties: false,
} as const

const DECIDE_SCHEMA = {
  type: "object",
  properties: {
    requestID: {
      type: "string",
      description: "The permission request's id from the wake-up message (for a permission ask).",
    },
    formID: {
      type: "string",
      description: "The question form's id from the wake-up message (for a question ask).",
    },
    decision: {
      type: "string",
      enum: ["allow", "deny", "answer"],
      description: 'Permission asks: "allow" (reply once) or "deny". Question asks: "answer" with answer.',
    },
    answer: {
      type: "object",
      additionalProperties: true,
      description: 'For decision "answer": an object keyed by the form field keys, e.g. { "env": "staging" }.',
    },
    message: {
      type: "string",
      description: "Optional note shown to the worker when denying a permission ask.",
    },
  },
  required: ["decision"],
  additionalProperties: false,
} as const

export function crewUpdateTool(engine: CrewEngine): ToolDef {
  return {
    name: "update",
    description:
      "Post a short presence milestone for the Crew panel: one plain sentence (at most 140 characters) about what you are doing or just learned. Use it ONLY when the picture meaningfully changes: a plan or approach change, a real milestone, a blocker, or the final result. Never for routine steps, tool calls, starting/finishing chit-chat, or on a timer. Optional for the work itself; automatic activity already shows the current tool.",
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

export function crewDecideTool(engine: CrewEngine): ToolDef {
  return {
    name: "decide",
    description:
      'Coordinator: answer a worker\'s pending ask that was routed to you. Permission asks: decision "allow" replies once so the worker continues, "deny" rejects it (optional message). Question asks: decision "answer" with an answer object keyed by the form field keys. Refuses when the ask is no longer pending or was already escalated to the human. Bring a decision you cannot make to the human with crew_escalate instead.',
    input: DECIDE_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.decideFor(context.sessionID, input),
  }
}

const ESCALATE_SCHEMA = {
  type: "object",
  properties: {
    title: {
      type: "string",
      minLength: 1,
      description: "One plain sentence for Needs you: what you need the human to decide or provide.",
    },
    detail: {
      type: "string",
      description: "Optional supporting detail (context, trade-offs, impact) shown under the title.",
    },
    requestID: {
      type: "string",
      description: "A worker's pending permission request id to hand to the human (allow/deny comes back as the answer).",
    },
    formID: {
      type: "string",
      description: "A worker's pending question form id to hand to the human (their reply comes back as the answer).",
    },
    options: {
      type: "array",
      items: { type: "string" },
      description: 'Short answer choices for the human (at most 6, e.g. ["Yes", "No"]). Omit to let them answer free text via a form on your session.',
    },
  },
  required: ["title"],
  additionalProperties: false,
} as const

export function crewEscalateTool(engine: CrewEngine): ToolDef {
  return {
    name: "escalate",
    description:
      "Coordinator: bring a decision, risk or worker ask to the human. Creates a Needs-you item and blocks this call until the human answers in the panel or replies in the form on your session. Pass options for inline choice buttons; otherwise a question form is created on your session and mirrored in the panel. Pass requestID or formID to escalate a worker's pending permission or question: the human's allow/deny or answer is returned here and settles their request too. First answer wins. Use only when you cannot decide yourself.",
    input: ESCALATE_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.escalateFor(context.sessionID, input, context.signal),
  }
}

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    heading: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description: 'One plain sentence saying what this plan will do, e.g. "I\'ll build the redesign and verify it end to end."',
    },
    tasks: {
      type: "array",
      minItems: 1,
      maxItems: 40,
      description: "Every task in the order you intend to dispatch them, so the Crew panel can show the queued checklist.",
      items: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, description: "Short task title (human-readable, not a slug)." },
          brief: { type: "string", minLength: 1, description: "What to build or investigate, constraints, and how done is checked." },
          role: {
            type: "string",
            enum: ["developer", "devops", "researcher"],
            description: 'Default "developer".',
          },
          files: {
            type: "array",
            items: { type: "string" },
            description: "Advisory file ownership claim for this task.",
          },
        },
        required: ["title", "brief"],
        additionalProperties: false,
      },
    },
  },
  required: ["heading", "tasks"],
  additionalProperties: false,
} as const

export function crewPlanTool(engine: CrewEngine): ToolDef {
  return {
    name: "plan",
    description:
      "Coordinator: declare the plan before dispatching. Sets a one-sentence heading and adds every task as queued (stage queued), so the Crew panel shows the full checklist, future work and overall progress before workers start. Calling it again replaces only the still-queued tasks; dispatched, done, failed and abandoned tasks stay. Start planned tasks with crew_dispatch({ taskID }). Returns the assigned task ids in order.",
    input: PLAN_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.plan(context.sessionID, input),
  }
}

const DISPATCH_SCHEMA = {
  type: "object",
  properties: {
    taskID: {
      type: "string",
      description: 'Optional planned task id (e.g. "T-3") from crew_plan to start now; its title, brief, role and files come from the plan.',
    },
    title: {
      type: "string",
      minLength: 1,
      description: "Short task title (required when taskID is omitted; becomes the branch slug).",
    },
    brief: {
      type: "string",
      minLength: 1,
      description: "What to build or investigate, constraints, and how done is checked (required when taskID is omitted).",
    },
    role: {
      type: "string",
      enum: ["developer", "devops", "researcher"],
      description:
        'Default: the planned task\'s role, else "developer". "developer": own git worktree and branch, commits the change. "devops": own git worktree for CI/CD, container, infrastructure and release-engineering changes, validated locally then reviewed and QA-gated like a developer. "researcher": read-only investigation in the main checkout, no worktree.',
    },
    files: {
      type: "array",
      items: { type: "string" },
      description: "Advisory file ownership claim (e.g. [\"src/auth.ts\"]); defaults to the planned task's files. Worktree dispatch (developer or devops) is refused if it overlaps another active task's claim.",
    },
  },
  additionalProperties: false,
} as const

export function crewDispatchTool(engine: CrewEngine): ToolDef {
  return {
    name: "dispatch",
    description:
      "Coordinator: start a task with a worker. Pass taskID to start a queued task from crew_plan, or title+brief for unplanned work. Developers get their own git worktree + branch, a crew-developer session in it, and the task brief; devops workers get their own git worktree + branch with crew-devops for CI/CD, container, infrastructure and release-engineering changes and go through the same review and QA gates; researchers run read-only in the root checkout with crew-researcher. Returns { taskID, sessionID, branch?, model } immediately (stage building). Refuses beyond roles.developer.maxParallel active developers or roles.devops.maxParallel active devops tasks, and when files overlap another active worktree task.",
    input: DISPATCH_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.dispatch(context.sessionID, input),
  }
}

const STATUS_SCHEMA = {
  type: "object",
  properties: {
    taskID: {
      type: "string",
      minLength: 1,
      description: "Optional task id (e.g. T-1) to show only that task.",
    },
  },
  additionalProperties: false,
} as const

export function crewStatusTool(engine: CrewEngine): ToolDef {
  return {
    name: "status",
    description:
      "Coordinator: compact text snapshot of the crew (at most 40 lines): plan heading, tasks (including queued) with stage, health, worker state, review, merge and QA; active agents; worker asks waiting on you; your human-facing Needs you count; effective per-role models; and the bundled-skill smoke check. Optional taskID narrows the task list to one task. Read-only — it changes nothing.",
    input: STATUS_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.status(context.sessionID, input),
  }
}

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    taskID: {
      type: "string",
      minLength: 1,
      description: "The task to review (e.g. T-1).",
    },
    focus: {
      type: "string",
      description: "Optional focus for the reviewer (e.g. error handling or a specific file).",
    },
  },
  required: ["taskID"],
  additionalProperties: false,
} as const

export function crewReviewTool(engine: CrewEngine): ToolDef {
  return {
    name: "review",
    description:
      "Coordinator: start the review round for a worktree task (developer or devops) that is in stage building and whose worker has finished. If the task's worktree has uncommitted changes or no commits beyond the merge target, the plugin asks the worker to commit and returns waiting_for_worker. Otherwise it moves the task to reviewing, creates a crew-reviewer session in the task worktree and prompts it to call crew_verdict. Returns status reviewing with the reviewer session id.",
    input: REVIEW_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.reviewHandler(context.sessionID, input),
  }
}

const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    taskID: {
      type: "string",
      minLength: 1,
      description: "The task being reviewed (e.g. T-1).",
    },
    verdict: {
      type: "string",
      enum: ["pass", "fail"],
      description: 'Reviewers: "pass" accepts the change; "fail" means changes requested (the developer is prompted with your notes).',
    },
    notes: {
      type: "string",
      description: "Actionable notes: blocking issues and what to change on fail; what you checked and any non-blocking remarks on pass.",
    },
    checks: {
      type: "array",
      items: { type: "string" },
      description: "QA only: evidence paths and checks performed.",
    },
  },
  required: ["taskID", "verdict", "notes"],
  additionalProperties: false,
} as const

export function crewVerdictTool(engine: CrewEngine): ToolDef {
  return {
    name: "verdict",
    description:
      "Reviewer (and QA): record your pass or fail verdict for a task. Accepted only from the session currently assigned as that task's reviewer (or QA) while the task is in its review/QA stage; the first verdict wins. A reviewer fail sends your notes to the developer as a fix request while rounds remain, and fails the task at maxRounds. Ending without calling crew_verdict counts as a failure.",
    input: VERDICT_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.verdictHandler(context.sessionID, input),
  }
}

const MERGE_SCHEMA = {
  type: "object",
  properties: {
    taskID: {
      type: "string",
      minLength: 1,
      description: "The task whose review passed (e.g. T-1).",
    },
  },
  required: ["taskID"],
  additionalProperties: false,
} as const

export function crewMergeTool(engine: CrewEngine): ToolDef {
  return {
    name: "merge",
    description:
      "Coordinator: merge a task whose review passed (stage review_passed only) into the configured merge target. Refuses unless the task worktree is clean and the main checkout is on the target branch and clean. On conflict it aborts the merge, fails the task and wakes the coordinator with the conflicted files. On success it removes the task worktree (branch kept), moves the task to qa_running, runs roles.qa.commands in the merged checkout and, when they all exit 0, starts the crew-qa agent with the diff summary and command results (agent-only when no commands are configured).",
    input: MERGE_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.mergeHandler(context.sessionID, input),
  }
}

const RETRY_SCHEMA = {
  type: "object",
  properties: {
    taskID: {
      type: "string",
      minLength: 1,
      description: "The failed or stalled task to retry (e.g. T-1).",
    },
    notes: {
      type: "string",
      description: "Optional guidance for the next attempt, appended to the brief after the failure detail.",
    },
  },
  required: ["taskID"],
  additionalProperties: false,
} as const

export function crewRetryTool(engine: CrewEngine): ToolDef {
  return {
    name: "retry",
    description:
      "Coordinator: the way out of a failed or stalled task. Starts attempt n+1 for a stage-failed or health-stalled task only (done and abandoned are terminal; healthy active tasks are refused with their current state). Interrupts the old worker/reviewer/QA sessions, removes the old worktree and recreates the branch from the current merge target, then starts a new worker session whose brief is the original brief plus the failure detail (QA output tail, conflict files, review notes, stall reason) and your notes. Review, merge and QA records reset; the prior failure is kept in attempts. Refused tasks are not changed.",
    input: RETRY_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.retryHandler(context.sessionID, input),
  }
}

const ABANDON_SCHEMA = {
  type: "object",
  properties: {
    taskID: {
      type: "string",
      minLength: 1,
      description: "The task to abandon (e.g. T-1).",
    },
    reason: {
      type: "string",
      description: "Optional short reason recorded in the feed.",
    },
  },
  required: ["taskID"],
  additionalProperties: false,
} as const

export function crewAbandonTool(engine: CrewEngine): ToolDef {
  return {
    name: "abandon",
    description:
      "Coordinator: terminal stop for any non-terminal task. Interrupts its worker/reviewer/QA sessions, removes its worktree (branch kept) and marks it abandoned. Refuses done tasks and tasks that are already abandoned.",
    input: ABANDON_SCHEMA as unknown as Record<string, unknown>,
    execute: (input, context) => engine.abandonHandler(context.sessionID, input),
  }
}

/** Every Crew tool for the current build; later tasks extend this list. */
export function crewToolDefs(engine: CrewEngine): ToolDef[] {
  return [
    crewUpdateTool(engine),
    crewModelTool(engine),
    crewDecideTool(engine),
    crewEscalateTool(engine),
    crewPlanTool(engine),
    crewDispatchTool(engine),
    crewStatusTool(engine),
    crewReviewTool(engine),
    crewVerdictTool(engine),
    crewMergeTool(engine),
    crewRetryTool(engine),
    crewAbandonTool(engine),
  ]
}
