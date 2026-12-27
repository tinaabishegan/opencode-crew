import type { CrewDeps } from "./deps.ts"
import { applyTask, type RootState } from "./state.ts"
import { setStalled } from "./tasks.ts"
import type { CrewTask } from "./types.ts"

/**
 * Startup / hydrate reconciliation (spec §8.9): classify active tasks whose
 * current-stage session or worktree disappeared while the plugin was not
 * watching, and mark them stalled with a reason. It only classifies and
 * reports — it never creates worktrees or sessions, never interrupts anything
 * and never changes a task that is already stalled or terminal.
 */

export interface StalledTask {
  taskID: string
  reason: string
}

export interface ReconcileResult {
  stalled: StalledTask[]
}

/** Stages reconcile looks at; `done`, `abandoned` and `failed` are left alone. */
const RECONCILE_STAGES: ReadonlySet<CrewTask["stage"]> = new Set<CrewTask["stage"]>([
  "building",
  "reviewing",
  "review_passed",
  "qa_running",
])

/** Stages that still own a live worktree on disk (QA runs in the merged checkout after the worktree was removed). */
const WORKTREE_STAGES: ReadonlySet<CrewTask["stage"]> = new Set<CrewTask["stage"]>([
  "building",
  "reviewing",
  "review_passed",
])

async function sessionExists(deps: CrewDeps, sessionID: string | undefined): Promise<boolean> {
  if (!sessionID) return false
  try {
    const rec = await deps.sessions.get(sessionID)
    return Boolean(rec && rec.id)
  } catch {
    return false
  }
}

async function worktreeExists(deps: CrewDeps, directory: string | undefined): Promise<boolean> {
  if (!directory) return false
  try {
    const res = await deps.git(["rev-parse", "--is-inside-work-tree"], directory)
    return res.code === 0 && res.stdout.trim() === "true"
  } catch {
    return false
  }
}

/**
 * Check every healthy active task in `root`:
 * - `building` needs its worker session (developer or researcher);
 * - `reviewing` needs its reviewer session;
 * - `qa_running` needs its QA session;
 * - top-level `review_passed` has no role session to wait on;
 * - whenever the task still owns a worktree (`building`, `reviewing`,
 *   `review_passed`), the worktree directory must still be a git worktree.
 * A missing piece marks the task stalled (stage kept) and is returned in
 * `stalled`; the task's `updatedAt` and the root version are bumped. Tasks
 * that were already stalled (or are terminal/failed) are skipped untouched.
 */
export async function reconcileRoot(root: RootState, deps: CrewDeps, now: number): Promise<ReconcileResult> {
  const stalled: StalledTask[] = []
  for (const task of root.tasks) {
    if (!RECONCILE_STAGES.has(task.stage) || task.health !== "ok") continue

    let reason: string | undefined
    if (task.stage === "building") {
      if (!(await sessionExists(deps, task.workerSessionID))) reason = "worker session missing"
    } else if (task.stage === "reviewing") {
      if (!(await sessionExists(deps, task.reviewerSessionID))) reason = "reviewer session missing"
    } else if (task.stage === "qa_running") {
      if (!(await sessionExists(deps, task.qaSessionID))) reason = "QA session missing"
    }

    if (!reason && task.worktree && WORKTREE_STAGES.has(task.stage)) {
      if (!(await worktreeExists(deps, task.worktree.directory))) reason = "worktree missing"
    }

    if (!reason) continue
    if (setStalled(task, reason)) {
      task.time.updatedAt = now
      applyTask(root, task)
      stalled.push({ taskID: task.id, reason })
    }
  }
  return { stalled }
}
