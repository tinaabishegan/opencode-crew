import type { AgentNode, AgentStep, AgentStepKind, CrewSnapshot } from "./types.ts"
import { formatClock, formatDuration } from "./chronology.ts"
import { roleDisplayName, taskForAgent } from "./plan.ts"

/**
 * Bead-string timeline for one agent: the clicked worker/reviewer/QA session
 * becomes a cord with a start bead, one bead per human-readable moment it
 * described or performed, and an end bead. Every bead carries its clock time
 * and offset from the start, so the string doubles as a chronological summary.
 */

export type BeadKind = "start" | "end" | AgentStepKind

export interface Bead {
  id: string
  kind: BeadKind
  label: string
  detail?: string
  at?: number
  /** Clock label ("13:54") for the bead, when known. */
  clock?: string
  /** Offset from the agent start ("+1m 12s"), when known. */
  offset?: string
  count?: number
  error?: boolean
}

export interface BeadTimeline {
  beads: Bead[]
  start?: number
  end?: number
  durationMs: number
  duration: string
  /** Narrative moment beads excluding the start and end caps. */
  stepCount: number
  /** Total underlying calls represented by the moments. */
  callCount: number
  summary: string
}

function clockOf(at: number | undefined): string | undefined {
  if (at === undefined || !Number.isFinite(at) || at <= 0) return undefined
  return formatClock(at)
}

function offsetOf(at: number | undefined, start: number | undefined): string | undefined {
  if (at === undefined || start === undefined || !Number.isFinite(at) || !Number.isFinite(start)) return undefined
  return `+${formatDuration(Math.max(0, at - start))}`
}

function statusEndLabel(agent: AgentNode, snap?: CrewSnapshot): string {
  if (agent.state === "failed") return "Failed"
  if (agent.state === "blocked") return agent.waitingOn === "user" ? "Needs you" : "Waiting"
  const task = snap ? taskForAgent(snap, agent) : undefined
  if (task?.stage === "done") return "Finished"
  if (agent.state === "done") return "Done"
  if (agent.state === "thinking" || agent.state === "tool" || agent.state === "waiting") return "Working"
  return "Finished"
}

/**
 * Build the bead timeline for `agent` from RPC steps. `steps === undefined`
 * means the step request is still loading; `[]` means the session had no
 * recorded messages.
 */
export function agentBeadTimeline(
  agent: AgentNode,
  snap: CrewSnapshot | undefined,
  steps: AgentStep[] | undefined,
): BeadTimeline {
  const list = steps ?? []
  const firstStepAt = list.find((s) => typeof s.at === "number")?.at
  const rawStart = agent.time?.createdAt ?? agent.time?.startedAt ?? firstStepAt
  const start = typeof rawStart === "number" && Number.isFinite(rawStart) ? rawStart : undefined
  const active = agent.state === "thinking" || agent.state === "tool" || agent.state === "waiting"
  const rawEnd = agent.time?.endedAt ?? (active ? undefined : agent.time?.updatedAt)
  let end = typeof rawEnd === "number" && Number.isFinite(rawEnd) ? rawEnd : undefined
  const lastStepAt = [...list].reverse().find((s) => typeof s.at === "number")?.at
  if (!active && lastStepAt !== undefined && (end === undefined || lastStepAt > end)) end = lastStepAt
  if (start !== undefined && end !== undefined && end < start) end = start
  const durationMs = start !== undefined && end !== undefined ? Math.max(0, end - start) : 0

  const beads: Bead[] = []
  const role = roleDisplayName(agent.role)
  beads.push({
    id: "start",
    kind: "start",
    label: `${role} started${agent.taskID ? ` · ${agent.taskID}` : ""}`,
    ...(start !== undefined ? { at: start, clock: clockOf(start), offset: "+0s" } : {}),
  })

  list.forEach((step, i) => {
    const at = typeof step.at === "number" && Number.isFinite(step.at) ? step.at : undefined
    beads.push({
      id: `step-${i}`,
      kind: step.kind,
      label: step.label,
      ...(step.detail ? { detail: step.detail } : {}),
      ...(at !== undefined ? { at, clock: clockOf(at), offset: offsetOf(at, start) } : {}),
      ...(step.count !== undefined ? { count: step.count } : {}),
      ...(step.error ? { error: true } : {}),
    })
  })

  if (!active && (end !== undefined || agent.state === "failed" || agent.state === "blocked")) {
    const endAt = end ?? start
    beads.push({
      id: "end",
      kind: "end",
      label: statusEndLabel(agent, snap),
      ...(endAt !== undefined ? { at: endAt, clock: clockOf(endAt), offset: offsetOf(endAt, start) } : {}),
      ...(agent.state === "failed" ? { error: true } : {}),
    })
  }

  const stepCount = list.length
  const callCount = list.reduce((sum, s) => sum + (s.count && s.count > 1 ? s.count : 1), 0)
  const duration = formatDuration(durationMs)
  const summary =
    stepCount > 0
      ? `${stepCount} moment${stepCount === 1 ? "" : "s"} · ${duration}`
      : durationMs > 0
        ? duration
        : ""

  return { beads, ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}), durationMs, duration, stepCount, callCount, summary }
}
