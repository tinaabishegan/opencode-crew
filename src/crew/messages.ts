import { oneLine } from "./describe.ts"
import type { CrewDeps } from "./deps.ts"
import type { CrewTask } from "./types.ts"

/**
 * Coordinator wake-ups (spec §8.7, §8.8). Worker asks and worker completions
 * reach the coordinator as synthetic messages (`ctx.session.synthetic`), which
 * start a turn when the coordinator is idle and queue in its inbox when it is
 * already running. Bursts are coalesced so a root gets at most one wake
 * message per 500 ms window; wake-ups never write feed entries (the feed is
 * only for real events).
 */

export const WAKE_COALESCE_MS = 500

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Send one synthetic wake message to the coordinator; log failures and retry once. */
export async function wakeCoordinator(deps: CrewDeps, rootID: string, text: string): Promise<boolean> {
  const payload = String(text ?? "").trim()
  if (!payload) return false
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await deps.sessions.synthetic(rootID, payload, "crew")
      return true
    } catch (err) {
      deps.log.warn(`wake ${rootID} attempt ${attempt} failed: ${errorText(err)}`)
    }
  }
  return false
}

/**
 * Wake line for a worker that finished its task: names the worker and branch
 * and points at crew_review (spec §8.7).
 */
export function workerFinishedWake(task: CrewTask, agentName?: string): string {
  const who = typeof agentName === "string" && agentName.trim().length > 0 ? agentName.trim() : `the worker for ${task.id}`
  const branch = task.worktree?.branch ? ` (branch ${task.worktree.branch})` : ""
  return `Crew: ${who} finished ${task.id}${branch}. Call crew_review to start review.`
}

/** Wake line for a researcher that finished its read-only task. */
export function researcherFinishedWake(task: CrewTask, agentName?: string): string {
  const who = typeof agentName === "string" && agentName.trim().length > 0 ? agentName.trim() : `the researcher for ${task.id}`
  return `Crew: ${who} finished ${task.id} (researcher). Its findings are in its report; no review is needed.`
}

/** Wake line for a reviewer pass (spec §8.7): stage is review_passed. */
export function reviewPassed(task: CrewTask): string {
  const round = task.review?.round ?? 1
  const notes = typeof task.review?.notes === "string" ? oneLine(task.review.notes, 300) : ""
  const branch = task.worktree?.branch ? `, branch ${task.worktree.branch}` : ""
  return `Crew: review passed for ${task.id} (round ${round}${branch})${notes ? `: ${notes}` : ""}. Call crew_merge to merge ${task.id}.`
}

/** Wake line for a review that failed (max rounds): includes notes and the retry/abandon options. */
export function reviewFailed(task: CrewTask, notes?: string): string {
  const reason = task.failure ?? "review did not pass"
  const raw = typeof notes === "string" && notes.trim().length > 0 ? notes : task.review?.notes ?? ""
  const clean = raw.trim().length > 0 ? oneLine(raw, 300) : ""
  return `Crew: review failed for ${task.id} — ${reason}.${clean ? ` Reviewer notes: ${clean}.` : ""} Call crew_retry with guidance to start a new attempt, or crew_abandon ${task.id} to stop.`
}

/** Wake line for a reviewer that ended without calling crew_verdict (treated as failure). */
export function reviewNoVerdict(task: CrewTask): string {
  return `Crew: the reviewer for ${task.id} finished without a verdict, so the task failed. Call crew_retry with guidance to try again, or crew_abandon ${task.id} to stop.`
}

/** Prompt sent to the developer when a review round requested changes. */
export function reviewFixPrompt(task: CrewTask, notes: string): string {
  const round = task.review?.round ?? 1
  const body = notes.trim().length > 0 ? notes.trim() : "(the reviewer left no notes)"
  return `Crew: review round ${round} for ${task.id} requested changes. Address these notes, commit your work on your branch, then finish:\n${body}`
}

export interface WakeQueue {
  /** Append a line for the root; the first line in a window schedules the flush. */
  queue(rootID: string, text: string): void
  /** Send everything queued for one root, or for every root when omitted. */
  flush(rootID?: string): Promise<void>
  /** Number of queued lines (all roots, or one). */
  pending(rootID?: string): number
  /** Drop queued lines and timers without sending. */
  dispose(): void
}

export function createWakeQueue(deps: CrewDeps, opts: { delayMs?: number } = {}): WakeQueue {
  const delayMs = typeof opts.delayMs === "number" && opts.delayMs >= 0 ? opts.delayMs : WAKE_COALESCE_MS
  const buffers = new Map<string, string[]>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  async function flush(rootID?: string): Promise<void> {
    const ids = rootID === undefined ? [...buffers.keys()] : buffers.has(rootID) ? [rootID] : []
    const sends: Array<Promise<boolean>> = []
    for (const id of ids) {
      const timer = timers.get(id)
      if (timer) {
        clearTimeout(timer)
        timers.delete(id)
      }
      const lines = buffers.get(id)
      buffers.delete(id)
      if (!lines || lines.length === 0) continue
      sends.push(wakeCoordinator(deps, id, lines.join("\n")))
    }
    await Promise.all(sends)
  }

  return {
    queue(rootID, text) {
      const line = String(text ?? "").trim()
      if (!rootID || !line) return
      const list = buffers.get(rootID)
      if (list) list.push(line)
      else buffers.set(rootID, [line])
      if (timers.has(rootID)) return
      const timer = setTimeout(() => {
        timers.delete(rootID)
        void flush(rootID)
      }, delayMs)
      // Do not keep the process alive just for a wake window.
      if (typeof timer === "object" && timer !== null && "unref" in timer && typeof (timer as { unref?: () => void }).unref === "function") {
        ;(timer as { unref: () => void }).unref()
      }
      timers.set(rootID, timer)
    },
    flush,
    pending(rootID) {
      if (rootID !== undefined) return buffers.get(rootID)?.length ?? 0
      let n = 0
      for (const lines of buffers.values()) n += lines.length
      return n
    },
    dispose() {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
      buffers.clear()
    },
  }
}
