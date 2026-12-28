import type { AgentNode, CrewSnapshot, CrewTask, FeedEntry, Need, Role } from "./types.ts"
import { ROLE_LABELS } from "./roles.ts"

/**
 * Pure wording for the plan-first Crew panel: role names instead of session
 * slugs, per-task progress percent and status lines, the live plan headline,
 * and each agent's goal / now / progress. No host types so Node tests run it.
 */

export function roleDisplayName(role: Role | string | undefined): string {
  if (!role) return "subagent"
  return (ROLE_LABELS as Record<string, string>)[role] ?? role
}

export function taskForAgent(snap: CrewSnapshot, agent: AgentNode): CrewTask | undefined {
  const bySession = snap.tasks.find(
    (t) =>
      t.workerSessionID === agent.sessionID ||
      t.reviewerSessionID === agent.sessionID ||
      t.qaSessionID === agent.sessionID,
  )
  if (bySession) return bySession
  if (agent.taskID) return snap.tasks.find((t) => t.id === agent.taskID)
  return undefined
}

/** The task an agent session works on (by matching worker/reviewer/QA session id). */
export function taskForSession(snap: CrewSnapshot, sessionID: string | undefined): CrewTask | undefined {
  if (!sessionID) return undefined
  return snap.tasks.find(
    (t) => t.workerSessionID === sessionID || t.reviewerSessionID === sessionID || t.qaSessionID === sessionID,
  )
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim()
  return t.length > max ? `${t.slice(0, Math.max(1, max - 1)).trimEnd()}…` : t
}

function firstSentence(text: string | undefined): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim()
  if (!t) return ""
  const m = /^(.{1,160}?[.!?])(?:\s|$)/.exec(t)
  return (m ? m[1] : t).replace(/[.!?]+$/, "")
}

/** Display label for an agent: role name (+ task id), never the `@slug` session name. */
export function agentLabel(agent: AgentNode, snap?: CrewSnapshot): string {
  const role = roleDisplayName(agent.role)
  if (agent.role === "coordinator") return role
  const taskID = agent.taskID ?? (snap ? taskForAgent(snap, agent)?.id : undefined)
  return taskID ? `${role} · ${taskID}` : role
}

/** Display label for a feed entry's author (role + task id instead of a slug). */
export function feedEntryLabel(entry: FeedEntry, snap?: CrewSnapshot): string {
  const agent = snap?.agents.find((a) => a.sessionID === entry.sessionID)
  const role = entry.role
  if (agent) return agentLabel(agent, snap)
  const name = roleDisplayName(role)
  return name
}

/** Display label for a need's source agent (role + task id instead of a slug). */
export function needAgentLabel(need: Need, snap?: CrewSnapshot): string {
  const agent = snap?.agents.find((a) => a.sessionID === need.sessionID)
  if (agent) return agentLabel(agent, snap)
  if (need.agentName === snap?.rootID) return "coordinator"
  return roleDisplayName(undefined)
}

/** Need title with any raw `@slug` agent name replaced by the role label. */
export function needTitle(need: Need, snap?: CrewSnapshot): string {
  const who = needAgentLabel(need, snap)
  if (!need.agentName || need.agentName === "coordinator") return need.title
  return need.title.split(need.agentName).join(who)
}

/** Stage-based task progress percent (0..100). Failed keeps the percent of the stage it failed at. */
export function taskPercent(task: CrewTask): number {
  if (task.stage === "failed") {
    const qa = task.qa
    if (qa && (qa.status !== "pending" || qa.commands.length > 0 || qa.agentVerdict !== undefined || qa.notes.length > 0)) {
      return 90
    }
    if (task.merge?.commit) return 90
    if (task.merge?.notes !== undefined || task.merge?.commit !== undefined) return 80
    if (task.review) {
      if (task.review.verdict === "pass") return 80
      return 55
    }
    return task.attempt > 1 ? 30 : 20
  }
  switch (task.stage) {
    case "queued":
      return 0
    case "building":
      return task.attempt > 1 ? 30 : 20
    case "reviewing":
      return 55
    case "review_passed":
      return 70
    case "merging":
      return 80
    case "qa_running":
      return 90
    case "done":
      return 100
    case "abandoned":
    default:
      return 0
  }
}

/**
 * Readable task title without the plan's repetitive "Stage 0 Task 2:" prefix.
 * The chapter already carries T-2 and the stage stays in the tooltip.
 */
export function taskDisplayTitle(task: CrewTask): string {
  const raw = task.title.replace(/\s+/g, " ").trim()
  if (!raw) return raw
  const stripped = raw
    .replace(/^Stage\s+\d+\s+Task\s+\d+\s*(?:[:\-\u2013\u2014]\s*)?/i, "")
    .trim()
  const out = stripped.length > 0 ? stripped : raw
  return out.charAt(0).toUpperCase() + out.slice(1)
}

/** One-line status for a task row: "queued", "building", "review running (round 1)", "done + QA passed". */
export function taskStatusText(task: CrewTask): string {
  if (task.health === "stalled" && task.stage !== "done" && task.stage !== "failed" && task.stage !== "abandoned" && task.stage !== "queued") {
    return "stalled"
  }
  switch (task.stage) {
    case "queued":
      return "queued"
    case "building":
      return task.attempt > 1 ? `building · fix round ${task.attempt - 1}` : "building"
    case "reviewing":
      return `review running (round ${task.review?.round ?? 1})`
    case "review_passed":
      return "review passed — ready to merge"
    case "merging":
      return "merging"
    case "qa_running":
      return "QA running"
    case "done":
      return task.qa?.status === "passed" || task.qa?.agentVerdict === "pass" ? "done + QA passed" : "done"
    case "failed":
      return "failed"
    case "abandoned":
      return "abandoned"
    default:
      return task.stage
  }
}

/** The worker/reviewer/QA agent currently responsible for a task, if any. */
export function activeTaskAgent(snap: CrewSnapshot, task: CrewTask): AgentNode | undefined {
  const byId = (id: string | undefined) => (id ? snap.agents.find((a) => a.sessionID === id) : undefined)
  if (task.stage === "reviewing") return byId(task.reviewerSessionID) ?? byId(task.workerSessionID)
  if (task.stage === "qa_running") return byId(task.qaSessionID) ?? byId(task.workerSessionID)
  return byId(task.workerSessionID)
}

/** Secondary detail under a task status: live activity, stall/failure reason, or merge commit. */
export function taskDetailText(task: CrewTask, snap?: CrewSnapshot): string {
  if (task.stage === "abandoned") return ""
  if (task.stage === "failed") return clip(task.failure ?? task.stalledReason ?? "", 96)
  if (task.health === "stalled") return clip(task.stalledReason ?? "", 96)
  if (task.stage === "queued") {
    const role = roleDisplayName(task.role ?? "developer")
    const n = task.files.length
    return n > 0 ? `${role} · ${n} file${n === 1 ? "" : "s"}` : role
  }
  if (task.stage === "review_passed") return "awaiting merge"
  if (task.stage === "done") {
    return task.merge?.commit ? `merged ${task.merge.commit.slice(0, 7)}` : ""
  }
  if (snap) {
    const agent = activeTaskAgent(snap, task)
    if (agent) {
      const doing = agentDoing(agent, snap)
      if (doing) return clip(doing, 96)
    }
  }
  return ""
}

export interface PlanSummary {
  heading?: string
  headline: string
  total: number
  done: number
  active: number
  queued: number
  failed: number
  percent: number
}

function liveTasks(snap: CrewSnapshot): CrewTask[] {
  return snap.tasks.filter((t) => t.stage !== "abandoned")
}

function latestBy<T>(items: T[], at: (item: T) => number): T | undefined {
  let best: T | undefined
  let bestAt = -Infinity
  for (const item of items) {
    const t = at(item)
    if (t > bestAt) {
      best = item
      bestAt = t
    }
  }
  return best
}

/** Live milestone headline for the plan: "T-4 review round 1 started.", "T-2 failed — ...", "All 3 tasks done." */
export function planHeadline(snap: CrewSnapshot): string {
  const tasks = liveTasks(snap)
  if (tasks.length === 0) return ""
  const activeStages = new Set(["building", "reviewing", "review_passed", "merging", "qa_running"])
  const active = tasks.filter((t) => activeStages.has(t.stage))
  const stalled = active.filter((t) => t.health === "stalled")
  if (stalled.length > 0) {
    const t = latestBy(stalled, (x) => x.time.updatedAt)!
    const why = t.stalledReason ? ` — ${clip(t.stalledReason, 64)}` : ""
    return `${t.id} stalled${why}.`
  }
  if (active.length > 0) {
    const t = latestBy(active, (x) => x.time.updatedAt)!
    switch (t.stage) {
      case "reviewing":
        return `${t.id} review round ${t.review?.round ?? 1} started.`
      case "qa_running":
        return `${t.id} QA started.`
      case "merging":
        return `${t.id} merging.`
      case "review_passed":
        return `${t.id} review passed — ready to merge.`
      case "building":
      default:
        return t.attempt > 1 ? `${t.id} fix round ${t.attempt - 1} started.` : `${t.id} building.`
    }
  }
  const failed = tasks.filter((t) => t.stage === "failed")
  if (failed.length > 0) {
    const t = latestBy(failed, (x) => x.time.updatedAt)!
    const why = t.failure ? ` — ${clip(t.failure, 64)}` : ""
    return `${t.id} failed${why}.`
  }
  const done = tasks.filter((t) => t.stage === "done")
  if (done.length === tasks.length) {
    return tasks.length === 1 ? `${tasks[0].id} done.` : `All ${tasks.length} tasks done.`
  }
  const queued = tasks.filter((t) => t.stage === "queued")
  if (queued.length === tasks.length) {
    return `${queued.length} task${queued.length === 1 ? "" : "s"} queued.`
  }
  const t = latestBy(tasks, (x) => x.time.updatedAt)!
  return t.stage === "done" ? `${t.id} done.` : `${t.id} ${taskStatusText(t)}.`
}

/** Overall plan progress: heading, headline, counts and average percent over live tasks. */
export function planSummary(snap: CrewSnapshot): PlanSummary | null {
  const tasks = liveTasks(snap)
  if (tasks.length === 0 && !snap.planHeading) return null
  const total = tasks.length
  const done = tasks.filter((t) => t.stage === "done").length
  const failed = tasks.filter((t) => t.stage === "failed").length
  const queued = tasks.filter((t) => t.stage === "queued").length
  const active = tasks.filter((t) =>
    ["building", "reviewing", "review_passed", "merging", "qa_running"].includes(t.stage),
  ).length
  const percent = total === 0 ? 0 : Math.round(tasks.reduce((sum, t) => sum + taskPercent(t), 0) / total)
  return {
    ...(snap.planHeading ? { heading: snap.planHeading } : {}),
    headline: planHeadline(snap),
    total,
    done,
    active,
    queued,
    failed,
    percent,
  }
}

/** Short goal line for an agent node: its task title, or the coordinator's plan heading. */
export function agentGoal(agent: AgentNode, snap: CrewSnapshot): string {
  const task = taskForAgent(snap, agent)
  if (task) return task.title
  if (agent.role === "coordinator") return snap.planHeading ?? snap.title ?? ""
  const label = (agent.label ?? "").replace(/^@/, "").trim()
  return label || roleDisplayName(agent.role)
}

function stripBlockedPrefix(activity: string): string {
  const out = activity
    .replace(/^Waiting on (?:the )?coordinator(?:'s)?[:\s]+/i, "")
    .replace(/^Waiting for the coordinator(?:'s)?[:\s]+/i, "")
    .replace(/^Waiting for your\s+/i, "")
    .replace(/^Asking (?:the coordinator|you):\s*/i, "")
    .replace(/^@?[\w-]+\s+asks:\s*/i, "")
  return out.trim()
}

/**
 * What an agent is doing or just did, one line: fresh presence for working
 * agents, live tool activity as fallback, final report sentence once finished,
 * and a fresh presence only when it was posted after the agent finished.
 */
export function agentDoing(agent: AgentNode, snap?: CrewSnapshot): string {
  const activity = (agent.activity ?? "").trim()
  const presence = (agent.presence?.text ?? "").trim()
  const generic = (t: string) => /^(thinking|writing reply|idle|working)\.*…?$/i.test(t)
  if (agent.state === "blocked") {
    if (activity) {
      if (/waiting|asking/i.test(activity)) return clip(stripBlockedPrefix(activity) || activity, 100)
      return clip(activity, 100)
    }
    return agent.waitingOn === "user" ? "Needs you" : "Waiting on coordinator"
  }
  if (agent.state === "thinking" || agent.state === "tool" || agent.state === "waiting") {
    if (presence) return clip(presence, 100)
    if (activity && !generic(activity)) return clip(activity, 100)
    return agent.state === "waiting" ? "Waiting for subagent" : agent.state === "tool" ? "Working" : "Thinking"
  }
  if (agent.state === "failed") return activity ? clip(activity, 100) : "Failed"
  if (agent.state === "done") {
    if (activity && !generic(activity) && activity.toLowerCase() !== "idle") return clip(activity, 100)
    if (presence) return clip(presence, 100)
    return "Done"
  }
  // idle / finished worker: a fresh presence wins, then a readable final report
  // sentence; a mid-sentence tail (e.g. an old truncated report) falls back to
  // the task's own stage so the node never shows a broken fragment.
  if (presence && (agent.time?.endedAt === undefined || (agent.presence?.at ?? 0) >= agent.time.endedAt)) {
    return clip(presence, 100)
  }
  const report = firstSentence(agent.report)
  if (readableExcerpt(report)) return clip(report, 100)
  const finished = activity.replace(/^Finished:\s*/i, "").trim()
  const quiet = finished.toLowerCase()
  if (!generic(finished) && quiet !== "idle" && quiet !== "finished" && readableExcerpt(finished)) {
    return clip(finished, 100)
  }
  if (snap) {
    const task = taskForAgent(snap, agent)
    if (task) return taskStatusText(task)
  }
  return ""
}

/** True when a fragment reads like a sentence summary (not a mid-word tail). */
function readableExcerpt(text: string): boolean {
  const t = text.trim()
  if (t.length < 4) return false
  if (!/^[A-Z0-9`"'([]/.test(t)) return false
  return t.includes(" ") || t.length <= 40
}

/** Mini progress percent for an agent node: its task's percent, or overall plan progress for the coordinator. */
export function agentPercent(agent: AgentNode, snap: CrewSnapshot): number {
  if (agent.role === "coordinator") {
    const summary = planSummary(snap)
    if (summary) return summary.percent
    return agent.state === "done" ? 100 : 0
  }
  const task = taskForAgent(snap, agent)
  if (task) return taskPercent(task)
  if (agent.state === "done") return 100
  return 0
}

/** Short "now" line for an agent node / inspector, trimmed for the tree width. */
export function agentNow(agent: AgentNode, snap: CrewSnapshot): string {
  return clip(agentDoing(agent, snap), 72)
}
