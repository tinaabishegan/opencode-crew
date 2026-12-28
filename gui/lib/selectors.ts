import type { AgentNode, AgentState, CrewSnapshot, CrewTask, FeedEntry, Need, RoleModel } from "./types.ts"
import { agentLabel } from "./plan.ts"

/**
 * Pure selectors feeding the Crew panel. No host or ambient types here so the
 * same code runs in the GUI VM and under plain Node tests.
 */

export interface TreeRow {
  agent: AgentNode
  depth: number
  hasChildren: boolean
}

function startedAt(agent: AgentNode): number {
  const t = agent.time?.startedAt
  return typeof t === "number" ? t : Number.MAX_SAFE_INTEGER
}

function byStartThenName(a: AgentNode, b: AgentNode): number {
  const d = startedAt(a) - startedAt(b)
  if (d !== 0) return d
  const n = a.name.localeCompare(b.name)
  if (n !== 0) return n
  return a.sessionID.localeCompare(b.sessionID)
}

function byRootOrder(a: AgentNode, b: AgentNode): number {
  const ca = a.role === "coordinator" ? 0 : 1
  const cb = b.role === "coordinator" ? 0 : 1
  if (ca !== cb) return ca - cb
  return byStartThenName(a, b)
}

export function buildTree(agents: AgentNode[]): TreeRow[] {
  const byId = new Map<string, AgentNode>()
  for (const a of agents) {
    if (a && typeof a.sessionID === "string" && !byId.has(a.sessionID)) byId.set(a.sessionID, a)
  }
  const children = new Map<string, AgentNode[]>()
  const roots: AgentNode[] = []
  for (const a of byId.values()) {
    const parent = a.parentID
    if (parent && parent !== a.sessionID && byId.has(parent)) {
      const list = children.get(parent)
      if (list) list.push(a)
      else children.set(parent, [a])
    } else {
      roots.push(a)
    }
  }
  roots.sort(byRootOrder)
  for (const list of children.values()) list.sort(byStartThenName)

  const rows: TreeRow[] = []
  const visited = new Set<string>()
  const visit = (node: AgentNode, depth: number) => {
    if (visited.has(node.sessionID)) return
    visited.add(node.sessionID)
    const kids = children.get(node.sessionID) ?? []
    rows.push({ agent: node, depth, hasChildren: kids.length > 0 })
    for (const kid of kids) visit(kid, depth + 1)
  }
  for (const root of roots) visit(root, 0)
  // Components made purely of cycles have no natural root; surface them anyway.
  if (visited.size < byId.size) {
    const remaining = [...byId.values()].filter((a) => !visited.has(a.sessionID)).sort(byRootOrder)
    for (const node of remaining) visit(node, 0)
  }
  return rows
}

/** Pre-order rows with descendants of collapsed agents hidden (the collapsed agent stays). */
export function visibleRows(agents: AgentNode[], collapsed: string[]): TreeRow[] {
  const rows = buildTree(agents)
  if (collapsed.length === 0) return rows
  const hidden = new Set(collapsed)
  const out: TreeRow[] = []
  const collapsedDepths: number[] = []
  for (const row of rows) {
    while (collapsedDepths.length > 0 && row.depth <= collapsedDepths[collapsedDepths.length - 1]) {
      collapsedDepths.pop()
    }
    if (collapsedDepths.length > 0) continue
    out.push(row)
    if (row.hasChildren && hidden.has(row.agent.sessionID)) collapsedDepths.push(row.depth)
  }
  return out
}

export function needsCount(snap: CrewSnapshot): number {
  return snap.needs.length
}

export function summary(snap: CrewSnapshot): { working: number; done: number; needs: number } {
  return { working: snap.totals.working, done: snap.totals.done, needs: snap.needs.length }
}

/** Titlebar pill label: working and human-facing needs counts, or null when there is nothing to report. */
export function pillLabel(snap: CrewSnapshot): string | null {
  const working = Math.max(0, Math.floor(Number(snap.totals.working) || 0))
  const needs = snap.needs.length
  if (working <= 0 && needs <= 0) return null
  const parts: string[] = []
  if (working > 0) parts.push(`● ${working}`)
  if (needs > 0) parts.push(`⚠ ${needs}`)
  return parts.join(" ")
}

/** Panel tab title: "Crew", or "Crew (N)" when N human-facing needs are waiting. */
export function tabTitle(snap: CrewSnapshot): string {
  const needs = snap.needs.length
  return needs > 0 ? `Crew (${needs})` : "Crew"
}

/** True when a need id in `nextNeeds` was not present in `prevNeeds` (a new item needs you). */
export function shouldNotify(
  prevNeeds: ReadonlyArray<{ id: string }>,
  nextNeeds: ReadonlyArray<{ id: string }>,
): boolean {
  if (nextNeeds.length === 0) return false
  const before = new Set<string>()
  for (const n of prevNeeds) before.add(n.id)
  for (const n of nextNeeds) {
    if (!before.has(n.id)) return true
  }
  return false
}

export type AgentFilter = "all" | "working" | "needs" | "done"

function matchesFilter(agent: AgentNode, filter: AgentFilter): boolean {
  switch (filter) {
    case "all":
      return true
    case "working":
      return agent.state === "thinking" || agent.state === "tool"
    case "needs":
      return agent.state === "blocked" && agent.waitingOn === "user"
    case "done":
      return agent.state === "done"
  }
}

export function filterAgents(rows: TreeRow[], filter: AgentFilter, query: string, tasks: CrewTask[] = []): TreeRow[] {
  const q = query.trim().toLowerCase()
  const titleByTask = new Map<string, string>()
  for (const t of tasks) titleByTask.set(t.id, t.title)
  return rows.filter((row) => {
    const a = row.agent
    if (!matchesFilter(a, filter)) return false
    if (!q) return true
    const taskTitle = a.taskID ? (titleByTask.get(a.taskID) ?? "") : ""
    const haystack = [
      a.name,
      a.label ?? "",
      a.role,
      a.agent,
      a.taskID ?? "",
      a.worktree?.branch ?? "",
      a.worktree?.name ?? "",
      taskTitle,
    ]
      .join(" ")
      .toLowerCase()
    return haystack.includes(q)
  })
}

/** The rows the Overview tree actually shows: expanded, filtered and searched, in display order. */
export function navRows(snap: CrewSnapshot, collapsed: string[], filter: AgentFilter, query: string): TreeRow[] {
  return filterAgents(visibleRows(snap.agents, collapsed), filter, query, snap.tasks)
}

/** Next/previous selection over the visible rows; clamps at the ends and jumps to an end when the selection is hidden. */
export function moveSelection(rows: TreeRow[], selectedId: string | null, delta: 1 | -1): string | null {
  if (rows.length === 0) return null
  const ids = rows.map((r) => r.agent.sessionID)
  const idx = selectedId ? ids.indexOf(selectedId) : -1
  if (idx < 0) return delta > 0 ? ids[0] : ids[ids.length - 1]
  const next = Math.min(ids.length - 1, Math.max(0, idx + delta))
  return ids[next]
}

/** Next/previous human-facing need target over unique sessions (for the `n` / `N` keys); null when there are none. */
export function cycleNeedSession(needs: Need[], selectedId: string | null, dir: 1 | -1): string | null {
  if (needs.length === 0) return null
  const sessions: string[] = []
  for (const n of needs) {
    if (n.sessionID && !sessions.includes(n.sessionID)) sessions.push(n.sessionID)
  }
  if (sessions.length === 0) return null
  const idx = selectedId ? sessions.indexOf(selectedId) : -1
  if (idx < 0) return dir > 0 ? sessions[0] : sessions[sessions.length - 1]
  return sessions[(idx + dir + sessions.length) % sessions.length]
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const ss = String(s).padStart(2, "0")
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`
  return `${m}:${ss}`
}

export type PipelineStage = "plan" | "build" | "review" | "merge" | "qa"

export type PipelineMarker = "✓" | "●" | "⚠" | "✕" | "○" | "🔒"

export interface PipelineChip {
  taskID: string
  title: string
  marker: PipelineMarker
  workerSessionID?: string
  clickable: boolean
}

export interface PipelineColumn {
  stage: PipelineStage
  chips: PipelineChip[]
}

const PIPELINE_STAGES: PipelineStage[] = ["plan", "build", "review", "merge", "qa"]

function failedStage(task: CrewTask): PipelineStage {
  const qa = task.qa
  if (qa && (qa.status !== "pending" || qa.commands.length > 0 || qa.agentVerdict !== undefined || qa.notes.length > 0)) {
    return "qa"
  }
  if (task.merge?.commit) return "qa"
  if (task.merge?.notes !== undefined || task.merge?.commit !== undefined) return "merge"
  if (task.review) {
    if (task.review.verdict === "fail") return "review"
    if (task.review.verdict === "pass") return "merge"
    return "review"
  }
  return "build"
}

export function pipelineColumns(tasks: CrewTask[]): PipelineColumn[] {
  const cols: PipelineColumn[] = PIPELINE_STAGES.map((stage) => ({ stage, chips: [] }))
  const column = (stage: PipelineStage) => cols.find((c) => c.stage === stage)!
  for (const task of tasks) {
    if (task.stage === "abandoned") continue
    const stalled = task.health === "stalled"
    const canClick = Boolean(task.workerSessionID)
    const add = (stage: PipelineStage, base: PipelineMarker, clickable: boolean) => {
      const marker: PipelineMarker = stalled && base !== "✕" ? "⚠" : base
      column(stage).chips.push({
        taskID: task.id,
        title: task.title,
        marker,
        ...(task.workerSessionID ? { workerSessionID: task.workerSessionID } : {}),
        clickable,
      })
    }
    if (task.stage === "queued") {
      add("plan", "○", false)
      continue
    }
    add("plan", "✓", canClick)
    if (task.stage === "failed") {
      add(failedStage(task), "✕", canClick)
      continue
    }
    switch (task.stage) {
      case "building":
        add("build", "●", canClick)
        add("merge", "🔒", false)
        break
      case "reviewing":
        add("review", "🔒", canClick)
        add("merge", "🔒", false)
        break
      case "review_passed":
        add("review", "✓", canClick)
        add("merge", "○", canClick)
        break
      case "merging":
        add("merge", "●", canClick)
        break
      case "qa_running":
        add("qa", "●", canClick)
        break
      case "done":
        add("qa", "✓", canClick)
        break
      default:
        break
    }
  }
  return cols
}

export type DrawerAction = "open_chat" | "stop" | "copy_id" | "copy_worktree" | "retry" | "abandon"

export interface DrawerModel {
  agent: AgentNode
  feed: FeedEntry[]
  title: string
  subtitle: string
  actions: DrawerAction[]
}

const DRAWER_FEED_LIMIT = 20

/** Model for the in-place detail drawer; null when nothing (or an unknown agent) is selected. */
export function drawerModel(snap: CrewSnapshot, selectedId: string | null): DrawerModel | null {
  if (!selectedId) return null
  const agent = snap.agents.find((a) => a.sessionID === selectedId)
  if (!agent) return null
  const feed = snap.feed
    .filter((f) => f.sessionID === agent.sessionID)
    .slice()
    .sort((a, b) => b.at - a.at)
    .slice(0, DRAWER_FEED_LIMIT)

  const task =
    snap.tasks.find((t) => t.workerSessionID === agent.sessionID) ??
    (agent.taskID ? snap.tasks.find((t) => t.id === agent.taskID) : undefined)

  const actions: DrawerAction[] = ["open_chat", "stop", "copy_id"]
  if (agent.worktree) actions.push("copy_worktree")
  if (task && (task.health === "stalled" || task.stage === "failed")) {
    actions.push("retry", "abandon")
  }
  const subtitle = `${roleWord(agent.role)} · ${stateLabel(agent.state, agent.waitingOn)}`
  return { agent, feed, title: agentLabel(agent, snap), subtitle, actions }
}

function roleWord(role: AgentNode["role"]): string {
  return role === "qa" ? "QA" : role
}

/** Tool calls per minute for one agent across the last `minutes`, oldest bucket first, newest last. */
export function toolCallsPerMinute(feed: FeedEntry[], sessionID: string, now: number, minutes = 12): number[] {
  const n = Math.max(1, Math.floor(minutes))
  const buckets = new Array<number>(n).fill(0)
  for (const f of feed) {
    if (f.sessionID !== sessionID || f.kind !== "tool") continue
    const age = now - f.at
    if (age < 0) {
      buckets[n - 1] += 1
      continue
    }
    const idx = Math.floor(age / 60_000)
    if (idx >= n) continue
    buckets[n - 1 - idx] += 1
  }
  return buckets
}

/** Human-friendly agent name for an agent state, including a waiting-on qualifier. */
export function stateLabel(state: AgentState, waitingOn?: "coordinator" | "user"): string {
  switch (state) {
    case "idle":
      return "idle"
    case "thinking":
      return "thinking"
    case "tool":
      return "working"
    case "waiting":
      return "waiting"
    case "done":
      return "done"
    case "failed":
      return "failed"
    case "blocked":
      if (waitingOn === "coordinator") return "waiting on coordinator"
      if (waitingOn === "user") return "needs you"
      return "blocked"
  }
}

// ---------------------------------------------------------------------------
// Models popover
// ---------------------------------------------------------------------------

export const MODEL_ROLES: Array<"researcher" | "developer" | "devops" | "reviewer" | "qa"> = ["researcher", "developer", "devops", "reviewer", "qa"]
/** Select value meaning "no session override". */
export const MODEL_INHERIT = "__inherit__"

/** Short model label for the Models card: the model id part, or the coordinator fallback. */
export function modelLabel(m: RoleModel | undefined | null): string {
  if (!m || typeof m.model !== "string" || m.model.trim() === "") return "coordinator's model"
  const slash = m.model.indexOf("/")
  return slash >= 0 ? m.model.slice(slash + 1) : m.model
}

/** Where the effective model came from: "from session" / "from project" / "inherited". */
export function modelSourceLabel(source: RoleModel["source"]): string {
  switch (source) {
    case "session":
      return "from session"
    case "project":
    case "default":
      return "from project"
    case "coordinator":
    default:
      return "inherited"
  }
}

/** Current ui.select value for a role: its session override id, or the inherit sentinel. */
export function modelSelectValue(m: RoleModel | undefined | null): string {
  return m && m.source === "session" && typeof m.model === "string" && m.model !== "" ? m.model : MODEL_INHERIT
}

/** Options for the role's ui.select: inherit first, then catalog ids (and a stale current override). */
export function modelSelectOptions(
  available: string[] | undefined,
  current: RoleModel | undefined | null,
): Array<{ value: string; label: string }> {
  const opts: Array<{ value: string; label: string }> = [
    { value: MODEL_INHERIT, label: "Inherit (project / coordinator model)" },
  ]
  const seen = new Set<string>()
  for (const id of Array.isArray(available) ? available : []) {
    if (typeof id !== "string" || id === "" || id === MODEL_INHERIT || seen.has(id)) continue
    seen.add(id)
    opts.push({ value: id, label: id })
  }
  if (current && current.source === "session" && typeof current.model === "string" && current.model !== "" && !seen.has(current.model)) {
    opts.splice(1, 0, { value: current.model, label: current.model })
  }
  return opts
}

/** Payload for RPC `act` `set_model` from a select value ("inherit" clears the override). */
export function setModelPayload(role: string, value: string): { role: string; model: string } {
  return { role, model: value === MODEL_INHERIT ? "inherit" : value }
}

/**
 * Snapshot as the panel should draw it while optimistic inline actions are in
 * flight: needs the user already acted on are hidden until the server
 * snapshot confirms they are gone.
 */
export function withoutHiddenNeeds(snap: CrewSnapshot, hidden: ReadonlySet<string>): CrewSnapshot {
  if (hidden.size === 0 || !snap.needs.some((n) => hidden.has(n.id))) return snap
  return { ...snap, needs: snap.needs.filter((n) => !hidden.has(n.id)) }
}
