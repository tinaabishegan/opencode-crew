import type { CrewTask, DispatchRole, TaskStage } from "./types.ts"

/**
 * Pure Crew task helpers (spec §8.4, §10). No host calls, no timers: the engine
 * composes these with worktrees, sessions and wakes.
 */

/** Stages during which a developer task is still in flight (counts against maxParallel). */
export const ACTIVE_STAGES: readonly TaskStage[] = ["building", "reviewing", "review_passed", "merging", "qa_running"]

/** Terminal stages never change again. */
export const TERMINAL_STAGES: readonly TaskStage[] = ["done", "abandoned"]

export interface NewTaskInput {
  id: string
  rootID: string
  title: string
  brief: string
  files?: string[]
  role?: DispatchRole
  now: number
}

export function newTask(input: NewTaskInput): CrewTask {
  return {
    id: input.id,
    rootID: input.rootID,
    title: input.title,
    brief: input.brief,
    files: [...(input.files ?? [])],
    stage: "building",
    health: "ok",
    attempt: 1,
    ...(input.role ? { role: input.role } : {}),
    attempts: [],
    time: { createdAt: input.now, updatedAt: input.now },
  }
}

/** A planned task shown in the panel's checklist before it is dispatched. */
export function newPlannedTask(input: NewTaskInput): CrewTask {
  const task = newTask(input)
  task.stage = "queued"
  return task
}

/** Next task id for a root: `T-<max numeric + 1>`, starting at T-1. */
export function nextTaskID(tasks: CrewTask[]): string {
  let max = 0
  for (const t of tasks) {
    const m = /^T-(\d+)$/.exec(t.id)
    if (!m) continue
    const n = Number(m[1])
    if (Number.isInteger(n) && n > max) max = n
  }
  return `T-${max + 1}`
}

/** In-flight developer tasks: active stages, role developer (a missing role predates devops and counts as developer). */
export function activeDeveloperTasks(tasks: CrewTask[]): CrewTask[] {
  return tasks.filter((t) => (t.role ?? "developer") === "developer" && ACTIVE_STAGES.includes(t.stage))
}

/** In-flight devops tasks: active stages and role devops. */
export function activeDevopsTasks(tasks: CrewTask[]): CrewTask[] {
  return tasks.filter((t) => t.role === "devops" && ACTIVE_STAGES.includes(t.stage))
}

/** In-flight worktree tasks (developer and devops): the set whose file claims can collide. */
export function activeWorktreeTasks(tasks: CrewTask[]): CrewTask[] {
  return tasks.filter((t) => t.role !== "researcher" && ACTIVE_STAGES.includes(t.stage))
}

/** Compare ownership paths in normalized slash form (trimmed). */
export function normalizeClaim(path: string): string {
  return String(path ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
}

/**
 * First in-flight worktree task (developer or devops) whose file claim
 * intersects `files`. Empty `files` never conflicts; terminal tasks and
 * researcher tasks never conflict.
 */
export function overlappingTask(tasks: CrewTask[], files: string[], exceptID?: string): CrewTask | undefined {
  const claims = files.map(normalizeClaim).filter((f) => f.length > 0)
  if (claims.length === 0) return undefined
  const wanted = new Set(claims)
  for (const t of activeWorktreeTasks(tasks)) {
    if (exceptID && t.id === exceptID) continue
    for (const f of t.files) {
      if (wanted.has(normalizeClaim(f))) return t
    }
  }
  return undefined
}

export function findTask(tasks: CrewTask[], id: string): CrewTask | undefined {
  return tasks.find((t) => t.id === id)
}

export function isTerminal(task: CrewTask): boolean {
  return TERMINAL_STAGES.includes(task.stage)
}

/** Mark a task failed with a reason; history is pushed later by retryTask. */
export function failTask(task: CrewTask, reason: string, now: number): void {
  task.stage = "failed"
  task.failure = reason
  task.time.updatedAt = now
}

/**
 * Move a developer task from `building` into a review round: stage becomes
 * `reviewing` and the review record is reset to pending with the next round
 * number (prior rounds are counted, not erased). No-op (false) outside building.
 */
export function beginReview(task: CrewTask, now: number): boolean {
  if (task.stage !== "building") return false
  task.stage = "reviewing"
  task.review = { verdict: "pending", notes: "", round: (task.review?.round ?? 0) + 1 }
  task.time.updatedAt = now
  return true
}

export type VerdictOutcome = "review_passed" | "fix_requested" | "failed"

/**
 * Record a reviewer verdict while the task is `reviewing` (first verdict wins:
 * any other stage is a no-op returning null). `pass` moves to `review_passed`.
 * `fail` sends the task back to `building` for a fix round while
 * `round < maxRounds`, and fails it at `round >= maxRounds` with
 * "Review still failing after N rounds".
 */
export function recordVerdict(
  task: CrewTask,
  verdict: "pass" | "fail",
  notes: string,
  now: number,
  maxRounds = 2,
): VerdictOutcome | null {
  if (task.stage !== "reviewing") return null
  const round = task.review?.round ?? 1
  task.review = { verdict, notes: String(notes ?? "").trim(), round }
  task.time.updatedAt = now
  if (verdict === "pass") {
    task.stage = "review_passed"
    return "review_passed"
  }
  const limit = Number.isFinite(maxRounds) && maxRounds >= 1 ? Math.floor(maxRounds) : 2
  if (round < limit) {
    task.stage = "building"
    return "fix_requested"
  }
  task.stage = "failed"
  task.failure = `Review still failing after ${round} round${round === 1 ? "" : "s"}`
  return "failed"
}

export type MergeGate = { ok: true } | { ok: false; reason: string }

/** Hard gate for `crew_merge`: only a task whose review passed may be merged. */
export function canMerge(task: CrewTask): MergeGate {
  switch (task.stage) {
    case "review_passed":
      return { ok: true }
    case "queued":
      return { ok: false, reason: "it is still queued — dispatch it with crew_dispatch({ taskID }) first" }
    case "building":
      return { ok: false, reason: "its review has not passed yet (stage building)" }
    case "reviewing":
      return { ok: false, reason: "its review is still in progress — wait for the reviewer's crew_verdict" }
    case "qa_running":
      return { ok: false, reason: "it was already merged and QA is running" }
    case "merging":
      return { ok: false, reason: "it is already being merged" }
    case "failed":
      return { ok: false, reason: `it failed (${task.failure ?? "no detail"}) — use crew_retry or crew_abandon` }
    case "done":
      return { ok: false, reason: "already merged/done — QA passed" }
    case "abandoned":
      return { ok: false, reason: "it was abandoned" }
    default:
      return { ok: false, reason: `its stage is ${String(task.stage)}` }
  }
}

/** Mark a task stalled with a reason (its stage is kept). Returns true when the marker changed. */
export function setStalled(task: CrewTask, reason: string): boolean {
  const next = String(reason ?? "").trim() || "stalled"
  if (task.health === "stalled" && task.stalledReason === next) return false
  task.health = "stalled"
  task.stalledReason = next
  return true
}

/** Clear a stall marker (retry, abandon, merge progress). Returns true when something was cleared. */
export function clearStalled(task: CrewTask): boolean {
  if (task.health !== "stalled" && task.stalledReason === undefined) return false
  task.health = "ok"
  task.stalledReason = undefined
  return true
}

/** Record a successful merge: the task is now in QA, with a fresh QA record. */
export function markMerged(task: CrewTask, commit: string, now: number): void {
  task.stage = "qa_running"
  clearStalled(task)
  task.merge = { commit }
  task.qa = { status: "running", commands: [], notes: "" }
  task.failure = undefined
  task.time.updatedAt = now
}

/**
 * Terminal abandon: any non-terminal task becomes `abandoned`, its stall
 * marker is cleared and `updatedAt` bumped. No-op (returns false) for done and
 * already-abandoned tasks.
 */
export function abandonTask(task: CrewTask, now: number): boolean {
  if (isTerminal(task)) return false
  task.stage = "abandoned"
  clearStalled(task)
  task.time.updatedAt = now
  return true
}

/**
 * Start a new attempt after a failure or stall: stage back to building, health
 * ok, attempt + 1, review/merge/QA records, stale role session ids and
 * failure/stall markers cleared, the prior failure pushed onto `attempts`.
 * No-op (returns false) for done, abandoned and healthy active tasks.
 */
export function retryTask(task: CrewTask, now: number): boolean {
  if (isTerminal(task)) return false
  if (task.stage !== "failed" && task.health !== "stalled") return false
  const prior = task.failure ?? task.stalledReason ?? "task retried"
  task.attempts.push({ attempt: task.attempt, failure: prior, at: now })
  task.attempt += 1
  task.stage = "building"
  clearStalled(task)
  task.failure = undefined
  task.review = undefined
  task.merge = undefined
  task.qa = undefined
  task.workerSessionID = undefined
  task.reviewerSessionID = undefined
  task.qaSessionID = undefined
  task.time.updatedAt = now
  return true
}
