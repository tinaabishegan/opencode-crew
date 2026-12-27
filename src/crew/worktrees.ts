import type { CrewDeps, PermissionRule } from "./deps.ts"
import type { CrewTask } from "./types.ts"

/**
 * Session-scoped edit rules for a developer session. The host resolves `edit`
 * resources relative to the session's Location (the worktree) even when the
 * tool input is absolute (verified live), and wildcard patterns only match
 * whole values with `*`/`?` (no negated classes), so: allow every internal
 * relative path, then deny escapes (`../`), rooted paths and drive-letter
 * absolute paths. A worktree-root absolute pattern like `C:/.../wt/**` never
 * matches and must not be used.
 */
export function developerSessionPermissions(): PermissionRule[] {
  return [
    { action: "edit", resource: "**", effect: "allow" },
    { action: "edit", resource: "../*", effect: "deny" },
    { action: "edit", resource: "/*", effect: "deny" },
    { action: "edit", resource: "*:*", effect: "deny" },
  ]
}

/**
 * Worktree helpers (spec §8.4, spike U8). The host's `worktree.create` returns
 * the authoritative directory; the plugin never constructs it. Branch
 * checkouts run through `deps.git` with argument arrays (never a shell), and
 * worktree removal is best-effort because Windows can refuse while handles
 * linger (reconcile retries later).
 */

export type TaskWorktree = NonNullable<CrewTask["worktree"]>

/** Lowercase ASCII slug: non-alphanumerics collapse to "-", max 32 chars, never empty. */
export function slugify(title: string): string {
  const raw = String(title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  const cut = raw.slice(0, 32).replace(/-+$/g, "")
  return cut.length > 0 ? cut : "task"
}

export function worktreeName(taskID: string, slug: string): string {
  return `${taskID.toLowerCase()}-${slug}`
}

export function branchName(branchPrefix: string, taskID: string, slug: string): string {
  return `${branchPrefix}${taskID}-${slug}`
}

export interface CreateTaskWorktreeInput {
  /** Coordinator checkout directory (the worktree API derives its own path). */
  sourceDirectory: string
  projectID: string
  branchPrefix: string
  taskID: string
  slug: string
  target: string
}

/** Create the task's worktree and branch, checked out at `target`. */
export async function createTaskWorktree(deps: CrewDeps, input: CreateTaskWorktreeInput): Promise<TaskWorktree> {
  if (!input.projectID) throw new Error("no project id is available to create a worktree")
  const name = worktreeName(input.taskID, input.slug)
  const branch = branchName(input.branchPrefix, input.taskID, input.slug)
  const created = await deps.worktrees.create({ projectID: input.projectID, name })
  const directory = typeof created?.directory === "string" ? created.directory : ""
  if (!directory) throw new Error("the worktree API returned no directory")
  const wt: TaskWorktree = { name, branch, directory, target: input.target }
  let res
  try {
    res = await deps.git(["checkout", "-b", branch, ...(input.target ? [input.target] : [])], directory)
  } catch (err) {
    await removeTaskWorktree(deps, wt, input.projectID)
    throw new Error(`could not create branch ${branch}: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (res.code !== 0) {
    const detail = (res.stderr || res.stdout || `git exited ${res.code ?? "unknown"}`).trim()
    await removeTaskWorktree(deps, wt, input.projectID)
    throw new Error(`could not create branch ${branch}: ${detail}`)
  }
  return wt
}

/** Best-effort worktree removal; failures are logged, never thrown. */
export async function removeTaskWorktree(deps: CrewDeps, wt: TaskWorktree, projectID?: string): Promise<void> {
  if (!wt?.directory) return
  const project = projectID ?? deps.projectID ?? ""
  try {
    await deps.worktrees.remove({ projectID: project, directory: wt.directory, force: true })
  } catch (err) {
    deps.log.warn(`worktree remove failed for ${wt.directory}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** Current branch of a checkout, or null when git cannot tell (detached HEAD, error). */
export async function currentBranch(deps: CrewDeps, directory: string): Promise<string | null> {
  try {
    const res = await deps.git(["rev-parse", "--abbrev-ref", "HEAD"], directory)
    if (res.code !== 0) return null
    const branch = res.stdout.trim()
    return branch.length > 0 && branch !== "HEAD" ? branch : null
  } catch {
    return null
  }
}

/** True only when `git status --porcelain` succeeds with no output. */
export async function isClean(deps: CrewDeps, directory: string): Promise<boolean> {
  try {
    const res = await deps.git(["status", "--porcelain"], directory)
    return res.code === 0 && res.stdout.trim() === ""
  } catch {
    return false
  }
}
