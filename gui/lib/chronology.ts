import type { AgentNode, CrewSnapshot, CrewTask } from "./types.ts"
import { agentDoing, roleDisplayName, taskDetailText, taskPercent, taskStatusText } from "./plan.ts"

/**
 * Pure model for the chronological Overview: tasks are chapters ordered by
 * when they actually ran (createdAt, then T-number), and each chapter lays its
 * agents out along the lifecycle — worker → reviewer → QA. The left spine is
 * overall progress, so timeline position and plan progress mean the same thing.
 */

export type ChronoPhaseKey = "worker" | "reviewer" | "qa"
export type ChronoRowState = "done" | "active" | "queued" | "failed" | "stalled"
export type ChronoPhaseState = "done" | "active" | "queued" | "failed"

export interface ChronoPhase {
  key: ChronoPhaseKey
  /** Normal role name shown on the card ("developer", "reviewer", "qa", "devops", "researcher"). */
  role: string
  state: ChronoPhaseState
  agent?: AgentNode
  /** What this agent is doing, or the phase's short fallback line. */
  doing: string
  /** Native subagents (explore/general) spawned by the worker. */
  helpers: AgentNode[]
}

export interface ChronoRow {
  task: CrewTask
  index: number
  percent: number
  status: string
  detail: string
  state: ChronoRowState
  created: number
  updated: number
  durationMs: number
  /** Local start clock, e.g. "14:05". */
  clock: string
  phases: ChronoPhase[]
}

export const PHASE_KEYS: readonly ChronoPhaseKey[] = ["worker", "reviewer", "qa"]

export function taskNumber(task: CrewTask): number {
  const m = /^T-(\d+)$/i.exec(task.id)
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
}

/** Tasks in the order they were planned/ran: createdAt ascending, T-number as tie-break. */
export function chronologicalTasks(snap: CrewSnapshot): CrewTask[] {
  return snap.tasks
    .filter((t) => t.stage !== "abandoned")
    .slice()
    .sort((a, b) => {
      const ca = Number.isFinite(a.time?.createdAt) ? a.time.createdAt : Number.MAX_SAFE_INTEGER
      const cb = Number.isFinite(b.time?.createdAt) ? b.time.createdAt : Number.MAX_SAFE_INTEGER
      if (ca !== cb) return ca - cb
      return taskNumber(a) - taskNumber(b)
    })
}

function agentStamp(agent: AgentNode): number {
  return agent.time?.createdAt ?? agent.time?.startedAt ?? agent.time?.updatedAt ?? Number.MAX_SAFE_INTEGER
}

function pickAgent(snap: CrewSnapshot, task: CrewTask, preferredID: string | undefined, role: string): AgentNode | undefined {
  if (preferredID) {
    const byId = snap.agents.find((a) => a.sessionID === preferredID)
    if (byId) return byId
  }
  const candidates = snap.agents
    .filter((a) => a.taskID === task.id && a.role === role)
    .slice()
    .sort((a, b) => agentStamp(b) - agentStamp(a))
  return candidates[0]
}

export function phaseAgent(snap: CrewSnapshot, task: CrewTask, key: ChronoPhaseKey): AgentNode | undefined {
  if (key === "worker") {
    const worker = pickAgent(snap, task, task.workerSessionID, "developer")
    if (worker) return worker
    if (task.workerSessionID) {
      const byId = snap.agents.find((a) => a.sessionID === task.workerSessionID)
      if (byId) return byId
    }
    return (
      pickAgent(snap, task, undefined, "devops") ??
      pickAgent(snap, task, undefined, "researcher") ??
      snap.agents.find(
        (a) =>
          a.taskID === task.id &&
          (a.role === "developer" || a.role === "devops" || a.role === "researcher") &&
          a.sessionID !== task.reviewerSessionID &&
          a.sessionID !== task.qaSessionID,
      )
    )
  }
  if (key === "reviewer") return pickAgent(snap, task, task.reviewerSessionID, "reviewer")
  return pickAgent(snap, task, task.qaSessionID, "qa")
}

function phaseStates(task: CrewTask): Record<ChronoPhaseKey, ChronoPhaseState> {
  switch (task.stage) {
    case "queued":
      return { worker: "queued", reviewer: "queued", qa: "queued" }
    case "building":
      return { worker: "active", reviewer: "queued", qa: "queued" }
    case "reviewing":
      return { worker: "done", reviewer: "active", qa: "queued" }
    case "review_passed":
      return { worker: "done", reviewer: "done", qa: "queued" }
    case "merging":
      return { worker: "done", reviewer: "done", qa: "queued" }
    case "qa_running":
      return { worker: "done", reviewer: "done", qa: "active" }
    case "done":
      return { worker: "done", reviewer: "done", qa: "done" }
    case "failed": {
      const qa = task.qa
      if (qa && (qa.status !== "pending" || qa.commands.length > 0 || qa.agentVerdict !== undefined || qa.notes.length > 0)) {
        return { worker: "done", reviewer: "done", qa: "failed" }
      }
      if (task.merge?.commit) return { worker: "done", reviewer: "done", qa: "failed" }
      if (task.merge?.notes !== undefined || task.merge?.commit !== undefined) {
        return { worker: "done", reviewer: "done", qa: "failed" }
      }
      if (task.review?.verdict === "fail") return { worker: "done", reviewer: "failed", qa: "queued" }
      if (task.review?.verdict === "pass") return { worker: "done", reviewer: "done", qa: "failed" }
      return { worker: "failed", reviewer: "queued", qa: "queued" }
    }
    case "abandoned":
    default:
      return { worker: "queued", reviewer: "queued", qa: "queued" }
  }
}

function rowState(task: CrewTask): ChronoRowState {
  if (task.stage === "done") return "done"
  if (task.stage === "queued") return "queued"
  if (task.stage === "failed") return "failed"
  if (task.health === "stalled") return "stalled"
  return "active"
}

function fallbackPhaseLine(key: ChronoPhaseKey, state: ChronoPhaseState, task: CrewTask): string {
  if (state === "queued") return "queued"
  if (key === "worker") return state === "active" ? taskStatusText(task) : state === "failed" ? "worker failed" : "work complete"
  if (key === "reviewer") return state === "active" ? "reviewing the diff" : state === "failed" ? "changes requested" : "review passed"
  return state === "active" ? "verifying the change" : state === "failed" ? "QA failed" : "QA passed"
}

function phaseDoing(
  key: ChronoPhaseKey,
  state: ChronoPhaseState,
  task: CrewTask,
  agent: AgentNode | undefined,
  snap: CrewSnapshot,
): string {
  const fallback = fallbackPhaseLine(key, state, task)
  if (!agent) return fallback
  if (state === "queued") return "queued"
  if (state === "active" || state === "failed" || agent.state === "blocked" || agent.state === "failed") {
    return agentDoing(agent, snap) || fallback
  }
  // Finished phase: prefer a meaningful report/presence; otherwise the phase's own outcome.
  const doing = agentDoing(agent, snap)
  const status = taskStatusText(task)
  if (!doing || doing === status || doing === "Done" || /^\d+%$/.test(doing)) return fallback
  return doing
}

export function phaseRole(task: CrewTask, key: ChronoPhaseKey, agent?: AgentNode): string {
  if (key === "worker") {
    if (agent) return roleDisplayName(agent.role)
    return roleDisplayName(task.role ?? "developer")
  }
  return key === "reviewer" ? "reviewer" : "qa"
}

export function taskChronology(snap: CrewSnapshot, task: CrewTask, index: number): ChronoRow {
  const states = phaseStates(task)
  const worker = phaseAgent(snap, task, "worker")
  const reviewer = phaseAgent(snap, task, "reviewer")
  const qa = phaseAgent(snap, task, "qa")
  const byKey: Record<ChronoPhaseKey, AgentNode | undefined> = { worker, reviewer, qa }
  const helperIds = new Set([worker?.sessionID, reviewer?.sessionID, qa?.sessionID].filter(Boolean))
  const helpers = snap.agents.filter((a) => !a.crew && a.role === "subagent" && helperIds.has(a.parentID))
  const phases: ChronoPhase[] = PHASE_KEYS.map((key) => {
    const agent = byKey[key]
    return {
      key,
      role: phaseRole(task, key, agent),
      state: states[key],
      ...(agent ? { agent } : {}),
      doing: phaseDoing(key, states[key], task, agent, snap),
      helpers: key === "worker" ? helpers : [],
    }
  })
  const created = Number.isFinite(task.time?.createdAt) ? task.time.createdAt : 0
  const updated = Number.isFinite(task.time?.updatedAt) ? task.time.updatedAt : created
  return {
    task,
    index,
    percent: taskPercent(task),
    status: taskStatusText(task),
    detail: taskDetailText(task, snap),
    state: rowState(task),
    created,
    updated,
    durationMs: Math.max(0, updated - created),
    clock: formatClock(created),
    phases,
  }
}

export function taskChronologyRows(snap: CrewSnapshot): ChronoRow[] {
  return chronologicalTasks(snap).map((task, index) => taskChronology(snap, task, index))
}

// ---------------------------------------------------------------------------
// Time formatting
// ---------------------------------------------------------------------------

export function formatClock(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return ""
  const d = new Date(at)
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  return `${hh}:${mm}`
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`
  return `${s}s`
}

export interface TimelineSpan {
  start: number
  end: number
  durationMs: number
  startClock: string
  endClock: string
  duration: string
}

/** Overall time span across chapters (first start → last update) for the header timeline. */
export function timelineSpan(rows: ChronoRow[], now?: number): TimelineSpan | null {
  const times = rows.flatMap((r) => [r.created, r.updated]).filter((n) => Number.isFinite(n) && n > 0)
  if (times.length === 0) return null
  const start = Math.min(...times)
  const end = Math.max(Math.max(...times), now && now > 0 ? Math.min(now, Math.max(...times)) : 0)
  const durationMs = Math.max(0, end - start)
  return {
    start,
    end,
    durationMs,
    startClock: formatClock(start),
    endClock: formatClock(end),
    duration: formatDuration(durationMs),
  }
}

// ---------------------------------------------------------------------------
// Chart geometry
// ---------------------------------------------------------------------------

export const CHRONO_GEOMETRY = {
  TOP: 14,
  BOTTOM: 22,
  ROW_H: 85,
  ROW_GAP: 12,
  ROW_PITCH: 97,
  GUTTER_W: 58,
  CONTENT_X: 70,
  CONTENT_RIGHT: 18,
  PANEL_PAD_X: 10,
  PANEL_PAD_Y: 9,
  HEADER_H: 18,
  HEADER_GAP: 7,
  CARD_H: 42,
  CARD_GAP: 8,
  SPINE_X: 29,
  BEAD_SIZE: 28,
} as const

export interface ChronoRowLayout {
  index: number
  top: number
  /** Outer height of the row: the base chapter plus any expanded bead summary. */
  height: number
  /** Y of the row's tick on the progress spine. */
  spineY: number
  /** Y of the phase-card connectors. */
  cardY: number
  contentX: number
  contentW: number
  cardW: number
  cardXs: [number, number, number]
}

export interface ChronoLayout {
  width: number
  height: number
  rows: ChronoRowLayout[]
}

export function chronoLayout(width: number, rowCount: number, extras?: number[]): ChronoLayout {
  const w = Math.max(320, Math.round(width))
  const g = CHRONO_GEOMETRY
  const contentX = g.CONTENT_X
  const contentW = Math.max(180, w - contentX - g.CONTENT_RIGHT)
  const cardW = Math.max(56, Math.floor((contentW - g.PANEL_PAD_X * 2 - g.CARD_GAP * 2) / 3))
  const cardStartX = contentX + g.PANEL_PAD_X
  const rows: ChronoRowLayout[] = []
  let top = g.TOP
  for (let i = 0; i < rowCount; i++) {
    const extra = Math.max(0, Number.isFinite(extras?.[i]) ? extras![i] : 0)
    const height = g.ROW_H + extra
    const [c0, c1, c2] = [
      cardStartX,
      cardStartX + cardW + g.CARD_GAP,
      cardStartX + 2 * (cardW + g.CARD_GAP),
    ]
    rows.push({
      index: i,
      top,
      height,
      spineY: top + g.PANEL_PAD_Y + 9,
      cardY: top + g.PANEL_PAD_Y + g.HEADER_H + g.HEADER_GAP + g.CARD_H / 2,
      contentX,
      contentW,
      cardW,
      cardXs: [c0, c1, c2],
    })
    top += height + g.ROW_GAP
  }
  const height = rowCount > 0 ? rows[rowCount - 1].top + rows[rowCount - 1].height + g.BOTTOM : g.TOP + g.ROW_H + g.BOTTOM
  return { width: w, height, rows }
}
