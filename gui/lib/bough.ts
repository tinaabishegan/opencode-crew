import type { AgentNode, AgentState, CrewSnapshot, CrewTask, WaitingOn } from "./types.ts"
import type { TreeRow } from "./selectors.ts"

/**
 * Pure logic for the Bough Overview board: how agents split onto the two
 * spines, what each node is allowed to say, how tasks progress through the
 * five gates, and the geometry of the curved trunk/branches in the tree pane.
 * No host or ambient types here so it runs under plain Node tests.
 */

export const BOUGH_RAIL_WIDTH = 308
export const BOUGH_HEADER_HEIGHT = 58
export const HUB_RADIUS = 36

const MAX_INDENT_LEVEL = 2
const INDENT_STEP = 22
const MIN_SPACING = 128
const MAX_SPACING = 172
const BOTTOM_PAD = 48

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

/** Left rail width for a panel of `panelWidth` points (308 at the 960 board, shrinking on narrow panes). */
export function railWidth(panelWidth: number): number {
  const w = Number.isFinite(panelWidth) ? panelWidth : 960
  if (w >= 860) return BOUGH_RAIL_WIDTH
  return Math.max(220, Math.min(BOUGH_RAIL_WIDTH, Math.round(w * 0.36)))
}

/** Width left for the tree beside the rail. */
export function treeWidth(panelWidth: number): number {
  const w = Number.isFinite(panelWidth) ? panelWidth : 960
  return Math.max(0, Math.round(w - railWidth(w)))
}

export type BoughTone = "blocked" | "working" | "done" | "failed" | "idle"
export type BoughSide = "left" | "right"

export function agentTone(state: AgentState, waitingOn?: WaitingOn): BoughTone {
  switch (state) {
    case "blocked":
      return "blocked"
    case "thinking":
    case "tool":
    case "waiting":
      return "working"
    case "done":
      return "done"
    case "failed":
      return "failed"
    case "idle":
    default:
      return "idle"
  }
}

export function nodeRadius(tone: BoughTone): number {
  switch (tone) {
    case "blocked":
      return 26
    case "working":
      return 24
    case "failed":
      return 22
    case "done":
      return 21
    case "idle":
    default:
      return 19
  }
}

export interface BoughHub {
  agent: AgentNode
  collapsed: boolean
  hasChildren: boolean
  /** Every agent below the hub (hidden count when the hub is collapsed). */
  descendants: number
  /** Worker asks waiting on the coordinator's decision. */
  pendingAsks: number
}

export interface BoughItem {
  agent: AgentNode
  side: BoughSide
  /** 0 = anchored on the spine, 1+ = nested under a visible ancestor and indented inward. */
  level: number
  hasChildren: boolean
  collapsed: boolean
  /** Every descendant under this agent in the full tree (hidden count when collapsed). */
  descendants: number
}

export interface BoughColumns {
  hub: BoughHub | null
  left: BoughItem[]
  right: BoughItem[]
  total: number
}

/** Number of descendants under every agent, mirroring the parent links in the full agent list. */
export function descendantCounts(agents: AgentNode[]): Map<string, number> {
  const ids = new Set<string>()
  for (const a of agents) ids.add(a.sessionID)
  const children = new Map<string, string[]>()
  for (const a of agents) {
    if (a.parentID && a.parentID !== a.sessionID && ids.has(a.parentID)) {
      const list = children.get(a.parentID)
      if (list) list.push(a.sessionID)
      else children.set(a.parentID, [a.sessionID])
    }
  }
  const memo = new Map<string, number>()
  const visiting = new Set<string>()
  const count = (id: string): number => {
    const cached = memo.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return 0
    visiting.add(id)
    let total = 0
    for (const kid of children.get(id) ?? []) {
      if (visiting.has(kid)) continue
      total += 1 + count(kid)
    }
    visiting.delete(id)
    memo.set(id, total)
    return total
  }
  for (const a of agents) count(a.sessionID)
  return memo
}

/**
 * Split the visible, filtered rows of the tree onto the Bough hub and spines.
 * The hub is the coordinator (or the root agent) and stays at the crown even
 * when a filter hides it. Top-level agents alternate left/right; descendants
 * stay on their visible ancestor's spine with their visible nesting level.
 */
export function boughColumns(snap: CrewSnapshot, rows: TreeRow[], collapsed: string[]): BoughColumns {
  const hubAgent =
    snap.agents.find((a) => a.sessionID === snap.rootID) ?? snap.agents.find((a) => a.role === "coordinator") ?? null
  const hubId = hubAgent?.sessionID
  const counts = descendantCounts(snap.agents)
  const byId = new Map<string, AgentNode>()
  for (const a of snap.agents) if (!byId.has(a.sessionID)) byId.set(a.sessionID, a)

  const visible = rows.filter((r) => r.agent.sessionID !== hubId)
  const left: BoughItem[] = []
  const right: BoughItem[] = []
  const assigned = new Map<string, BoughItem>()
  let topIndex = 0

  for (const row of visible) {
    const a = row.agent
    // Nearest visible, already-placed ancestor other than the hub.
    let parent: BoughItem | undefined
    let cur = a.parentID
    const seen = new Set<string>([a.sessionID])
    while (cur && cur !== hubId && !seen.has(cur)) {
      seen.add(cur)
      const placed = assigned.get(cur)
      if (placed) {
        parent = placed
        break
      }
      cur = byId.get(cur)?.parentID ?? ""
    }
    let side: BoughSide
    let level: number
    if (parent) {
      side = parent.side
      level = parent.level + 1
    } else {
      side = topIndex % 2 === 0 ? "left" : "right"
      topIndex += 1
      level = 0
    }
    const descendants = counts.get(a.sessionID) ?? 0
    const item: BoughItem = {
      agent: a,
      side,
      level,
      hasChildren: row.hasChildren || descendants > 0,
      collapsed: collapsed.includes(a.sessionID),
      descendants,
    }
    assigned.set(a.sessionID, item)
    ;(side === "left" ? left : right).push(item)
  }

  const hub: BoughHub | null = hubAgent
    ? {
        agent: hubAgent,
        collapsed: collapsed.includes(hubAgent.sessionID),
        hasChildren: (counts.get(hubAgent.sessionID) ?? 0) > 0,
        descendants: counts.get(hubAgent.sessionID) ?? 0,
        pendingAsks: Math.max(0, Math.floor(Number(hubAgent.pendingAsks) || 0)),
      }
    : null

  return { hub, left, right, total: visible.length }
}

// ---------------------------------------------------------------------------
// Node wording
// ---------------------------------------------------------------------------

export interface NodeLines {
  /** Brass qualifier for a blocked node: "Waiting on coordinator" / "Needs you". */
  wait?: string
  /** Quiet second line under the qualifier: the question or approval text. */
  detail?: string
  /** Activity line for a working node. */
  sub?: string
}

function cleanActivity(text: string | undefined): string {
  const t = (text ?? "").trim().replace(/\s+/g, " ")
  if (t.length <= 1) return t
  return t.endsWith(".") ? t.slice(0, -1) : t
}

function stripAskPrefix(text: string, agentName: string): string {
  const name = agentName.trim()
  if (!name) return text
  for (const candidate of [name, name.startsWith("@") ? name.slice(1) : `@${name}`]) {
    const prefix = `${candidate} asks:`
    if (text.toLowerCase().startsWith(prefix.toLowerCase())) {
      return text.slice(prefix.length).trim()
    }
  }
  return text
}

const BLOCKED_PREFIXES: RegExp[] = [
  /^Waiting on (?:the )?coordinator:\s*/i,
  /^Waiting on (?:the )?coordinator'?s\s+/i,
  /^Waiting on (?:the )?coordinator\s+/i,
  /^Waiting for the coordinator's\s+/i,
  /^Waiting for the coordinator:\s*/i,
  /^Waiting for the coordinator\s+/i,
  /^Asking the coordinator:\s*/i,
  /^Waiting for your\s+/i,
  /^Asking you:\s*/i,
]

function blockedDetail(activity: string | undefined, agentName: string): string {
  let out = (activity ?? "").trim().replace(/\s+/g, " ")
  if (!out) return ""
  for (const re of BLOCKED_PREFIXES) {
    if (re.test(out)) {
      out = out.replace(re, "").trim()
      break
    }
  }
  out = stripAskPrefix(out, agentName)
  return out.length > 1 && out.endsWith(".") ? out.slice(0, -1) : out
}

/** The only extra wording a Bough node may show: blocked qualifier + question, or working activity. */
export function nodeLines(agent: AgentNode): NodeLines {
  if (agent.state === "blocked") {
    const wait = agent.waitingOn === "user" ? "Needs you" : "Waiting on coordinator"
    const detail = blockedDetail(agent.activity, agent.name)
    return detail ? { wait, detail } : { wait }
  }
  if (agent.state === "thinking" || agent.state === "tool" || agent.state === "waiting") {
    const sub = cleanActivity(agent.activity)
    if (!sub || sub.toLowerCase() === "idle") {
      return agent.state === "waiting" ? { sub: "Waiting" } : {}
    }
    return { sub }
  }
  return {}
}

// ---------------------------------------------------------------------------
// Task ticks
// ---------------------------------------------------------------------------

export type BoughTick = "done" | "active" | "ready" | "pending" | "failed"
export type BoughTaskState = "queued" | "done" | "active" | "ready" | "failed" | "stalled"

export interface BoughTaskProgress {
  /** Five ticks: plan, build, review, merge, QA. */
  ticks: BoughTick[]
  state: BoughTaskState
  label: string
}

const TICKS: readonly BoughTick[] = ["pending", "pending", "pending", "pending", "pending"]

function tickRow(over: Partial<Record<number, BoughTick>>): BoughTick[] {
  const out = TICKS.slice()
  for (const key of Object.keys(over)) {
    const i = Number(key)
    if (i >= 0 && i < out.length) out[i] = over[i]!
  }
  return out
}

function failedTickIndex(task: CrewTask): number {
  const qa = task.qa
  if (qa && (qa.status !== "pending" || qa.commands.length > 0 || qa.agentVerdict !== undefined || qa.notes.length > 0)) {
    return 4
  }
  if (task.merge?.commit) return 4
  if (task.merge?.notes !== undefined || task.merge?.commit !== undefined) return 3
  if (task.review) {
    if (task.review.verdict === "fail") return 2
    if (task.review.verdict === "pass") return 3
    return 2
  }
  return 1
}

const STAGE_TICKS: Record<string, BoughTick[]> = {
  queued: tickRow({}),
  building: tickRow({ 0: "done", 1: "active" }),
  reviewing: tickRow({ 0: "done", 1: "done", 2: "active" }),
  review_passed: tickRow({ 0: "done", 1: "done", 2: "done", 3: "ready" }),
  merging: tickRow({ 0: "done", 1: "done", 2: "done", 3: "active" }),
  qa_running: tickRow({ 0: "done", 1: "done", 2: "done", 3: "done", 4: "active" }),
  done: tickRow({ 0: "done", 1: "done", 2: "done", 3: "done", 4: "done" }),
}

const STAGE_LABELS: Record<string, string> = {
  queued: "queued",
  building: "building",
  reviewing: "reviewing",
  review_passed: "ready to merge",
  merging: "merging",
  qa_running: "QA",
  done: "done",
  failed: "failed",
  abandoned: "abandoned",
}

/** Progress of one CrewTask through the five gate ticks of the rail's Tasks list. */
export function taskProgress(task: CrewTask): BoughTaskProgress {
  const label = STAGE_LABELS[task.stage] ?? task.stage
  if (task.stage === "failed") {
    const at = failedTickIndex(task)
    const ticks: BoughTick[] = TICKS.map((_, i) => (i < at ? "done" : i === at ? "failed" : "pending"))
    return { ticks, state: "failed", label }
  }
  const ticks = (STAGE_TICKS[task.stage] ?? TICKS).slice()
  if (task.stage === "queued") return { ticks, state: "queued", label }
  if (task.stage === "done") return { ticks, state: "done", label }
  if (task.stage === "abandoned") return { ticks, state: "stalled", label }
  if (task.health === "stalled") return { ticks, state: "stalled", label }
  if (task.stage === "review_passed") return { ticks, state: "ready", label }
  return { ticks, state: "active", label }
}

export function pendingDecisionsLabel(count: number): string {
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (n <= 0) return ""
  return `${n} decision${n === 1 ? "" : "s"} waiting`
}

// ---------------------------------------------------------------------------
// Tree geometry
// ---------------------------------------------------------------------------

export interface BoughLayoutNodeInput {
  sessionID: string
  /** Original tree parent, used to curve a nested node off its visible parent. */
  parentID?: string
  tone: BoughTone
  level: number
}

export interface BoughLayoutInput {
  /** Tree viewport width (panel width minus the rail). */
  width: number
  /** Tree viewport height (panel height minus the header). */
  height: number
  hasHub: boolean
  /** Session id of the hub so selecting the coordinator draws its halo. */
  hubID?: string
  left: BoughLayoutNodeInput[]
  right: BoughLayoutNodeInput[]
  selectedId: string | null
}

export interface BoughPlacement {
  sessionID: string
  side: BoughSide
  x: number
  y: number
  r: number
  level: number
}

export interface BoughBranchPath {
  side: BoughSide
  tone: "blocked" | "working" | "neutral"
  d: string
}

export interface BoughHalo {
  x: number
  y: number
  r: number
}

export interface BoughLayoutResult {
  width: number
  /** Content height: >= the viewport height, grows so long spines can scroll. */
  height: number
  hub: { x: number; y: number; r: number }
  forkY: number
  leftX: number
  rightX: number
  placements: BoughPlacement[]
  trunk: string | null
  branches: BoughBranchPath[]
  spines: Array<{ side: BoughSide; d: string }>
  subBranches: string[]
  halos: BoughHalo[]
}

function branchTone(nodes: BoughLayoutNodeInput[]): BoughBranchPath["tone"] {
  let working = false
  for (const n of nodes) {
    if (n.tone === "blocked") return "blocked"
    if (n.tone === "working") working = true
  }
  return working ? "working" : "neutral"
}

function indentOf(level: number): number {
  return Math.min(Math.max(0, Math.floor(level)), MAX_INDENT_LEVEL) * INDENT_STEP
}

/** Lay out the hub, curved branches, two spines and nested sub-branches for a tree viewport. */
export function boughLayout(input: BoughLayoutInput): BoughLayoutResult {
  const width = Math.max(320, Math.round(input.width))
  const viewportH = Math.max(240, Math.round(input.height))
  const hubX = Math.round(width / 2)
  const hubY = input.hasHub ? Math.round(clamp(viewportH * 0.125, 72, 88)) : 88
  const forkY = hubY + HUB_RADIUS + 36
  const topY = input.hasHub
    ? Math.round(clamp(viewportH * 0.377, forkY + 70, forkY + 106))
    : 88
  const edge = clamp(Math.round(width * 0.13), 46, 96)
  const leftX = edge
  const rightX = width - edge

  const count = Math.max(input.left.length, input.right.length)
  let spacing = MAX_SPACING
  if (count > 1) {
    const fit = (viewportH - topY - BOTTOM_PAD) / (count - 1)
    spacing = Math.round(clamp(fit, MIN_SPACING, MAX_SPACING))
  }
  const needed = count > 1 ? topY + (count - 1) * spacing + BOTTOM_PAD : viewportH
  const contentHeight = Math.max(viewportH, needed)

  const placements: BoughPlacement[] = []
  const placeSide = (side: BoughSide, nodes: BoughLayoutNodeInput[]) => {
    const baseX = side === "left" ? leftX : rightX
    nodes.forEach((n, i) => {
      const shift = indentOf(n.level)
      placements.push({
        sessionID: n.sessionID,
        side,
        x: side === "left" ? baseX + shift : baseX - shift,
        y: topY + i * spacing,
        r: nodeRadius(n.tone),
        level: n.level,
      })
    })
  }
  placeSide("left", input.left)
  placeSide("right", input.right)

  // Only draw the trunk when the fork has something visible to feed: no
  // dangling stem under a collapsed hub or an empty filter result.
  const hasVisibleBranches = input.hasHub && (input.left.length > 0 || input.right.length > 0)
  const trunk = hasVisibleBranches ? `M${hubX} ${hubY + HUB_RADIUS} V${forkY}` : null
  const branches: BoughBranchPath[] = []
  const spines: Array<{ side: BoughSide; d: string }> = []
  const subBranches: string[] = []

  if (hasVisibleBranches) {
    for (const side of ["left", "right"] as const) {
      const nodes = side === "left" ? input.left : input.right
      const placed = placements.filter((p) => p.side === side)
      if (placed.length === 0) continue
      const base = placed.filter((p) => p.level === 0)
      const anchors = base.length > 0 ? base : [placed[0]]
      const first = anchors[0]
      branches.push({
        side,
        tone: branchTone(nodes),
        d: `M${hubX} ${forkY} C${hubX} ${forkY + 34} ${first.x} ${forkY + 8} ${first.x} ${first.y - 40} V${first.y}`,
      })
      if (anchors.length >= 2) {
        const last = anchors[anchors.length - 1]
        spines.push({ side, d: `M${first.x} ${first.y} V${last.y}` })
      }
    }
  }

  const placedById = new Map(placements.map((p) => [p.sessionID, p]))
  for (const side of ["left", "right"] as const) {
    const nodes = side === "left" ? input.left : input.right
    for (const n of nodes) {
      if (n.level <= 0 || !n.parentID) continue
      const child = placedById.get(n.sessionID)
      const parent = placedById.get(n.parentID)
      if (!child || !parent) continue
      const startY = parent.y + parent.r
      const endY = child.y - child.r
      const midY = Math.round((startY + endY) / 2)
      subBranches.push(`M${parent.x} ${startY} C${parent.x} ${midY} ${child.x} ${midY} ${child.x} ${endY}`)
    }
  }

  const halos: BoughHalo[] = []
  if (input.hasHub && input.selectedId && input.hubID && input.selectedId === input.hubID) {
    halos.push({ x: hubX, y: hubY, r: HUB_RADIUS + 6 })
  }
  if (input.selectedId) {
    for (const p of placements) {
      if (p.sessionID === input.selectedId) halos.push({ x: p.x, y: p.y, r: p.r + 6 })
    }
  }

  return {
    width,
    height: contentHeight,
    hub: { x: hubX, y: hubY, r: HUB_RADIUS },
    forkY,
    leftX,
    rightX,
    placements,
    trunk,
    branches,
    spines,
    subBranches,
    halos,
  }
}
