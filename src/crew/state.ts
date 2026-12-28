import { describeTool, firstSentence, oneLine } from "./describe.ts"
import { parseModel } from "./models.ts"
import type {
  AgentNode,
  AgentSegment,
  AgentState,
  CrewEvent,
  CrewSnapshot,
  CrewTask,
  FeedEntry,
  Need,
  PendingAsk,
  Role,
  RoleKey,
  RoleModel,
} from "./types.ts"

/**
 * RootState is the complete in-memory picture of one coordinator session
 * (a "root") and everything beneath it. `applyEvent` and the helpers below are
 * pure observation reducers: they only react to events, never to timers.
 */
export type RootState = {
  rootID: string
  title: string
  /** One-sentence plan heading from `crew_plan`. */
  planHeading?: string
  directory: string
  version: number
  agents: Map<string, AgentNode>
  tasks: CrewTask[]
  asks: PendingAsk[]
  needs: Need[]
  /** Newest first, capped at 200. */
  feed: FeedEntry[]
  models: Record<RoleKey, RoleModel>
  /** Session-scoped model overrides set via crew_model / the Models popover ("providerID/modelID" or null). */
  modelOverrides?: Partial<Record<RoleKey, string | null>>
  /** Last storage failure message; cleared by the next successful persist. */
  persistError?: string
  segments: Map<string, AgentSegment[]>
  createdAt: number
}

const ROLE_KEYS: RoleKey[] = ["researcher", "developer", "devops", "reviewer", "qa"]
const OPEN_END = -1
const MAX_FEED = 200
const MAX_FILES = 20
const REPORT_CAP = 300

/** Keep only the last `cap` characters, advancing to a word boundary when the cut lands mid-word. */
export function tailReportText(value: string, cap = REPORT_CAP): string {
  if (value.length <= cap) return value
  let start = value.length - cap
  if (start > 0 && !/\s/.test(value[start - 1]) && !/\s/.test(value[start])) {
    const next = value.slice(start).search(/\s/)
    if (next >= 0 && next < 40) start += next + 1
  }
  return value.slice(start).replace(/^\s+/, "")
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null)

type Aux = {
  calls: Map<string, { sessionID: string; name: string; input?: unknown; startedAt: number }>
  feedSeq: number
}
const auxMap = new WeakMap<RootState, Aux>()
function auxOf(root: RootState): Aux {
  let a = auxMap.get(root)
  if (!a) {
    a = { calls: new Map(), feedSeq: 0 }
    auxMap.set(root, a)
  }
  return a
}

export function createRoot(init: { rootID: string; title: string; directory: string; now: number }): RootState {
  const models = {} as Record<RoleKey, RoleModel>
  for (const role of ROLE_KEYS) models[role] = { model: null, source: "coordinator" }
  return {
    rootID: init.rootID,
    title: init.title,
    directory: init.directory,
    version: 0,
    agents: new Map(),
    tasks: [],
    asks: [],
    needs: [],
    feed: [],
    models,
    modelOverrides: {},
    segments: new Map(),
    createdAt: init.now,
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function pushFeed(root: RootState, entry: Omit<FeedEntry, "id">): void {
  const aux = auxOf(root)
  root.feed.unshift({ id: `f-${++aux.feedSeq}`, ...entry })
  if (root.feed.length > MAX_FEED) root.feed.length = MAX_FEED
}

function toModelRef(v: unknown): { providerID: string; id: string } | null {
  if (typeof v === "string") return parseModel(v)
  if (!isObj(v)) return null
  const providerID = str(v.providerID) ?? str(v.providerId) ?? str(v.provider)
  const id = str(v.id) ?? str(v.modelID) ?? str(v.modelId)
  if (!providerID || !id) return null
  return { providerID, id }
}

function sameModel(a: { providerID: string; id: string } | undefined, b: { providerID: string; id: string } | null): boolean {
  if (!a || !b) return a === b
  return a.providerID === b.providerID && a.id === b.id
}

function extractError(v: unknown): string | null {
  if (typeof v === "string") return oneLine(v, 120) || null
  if (isObj(v)) {
    const msg = str(v.message) ?? str(v.error) ?? str(v.type) ?? str(v.name)
    if (msg) return oneLine(msg, 120)
    try {
      return oneLine(JSON.stringify(v), 120)
    } catch {
      return null
    }
  }
  return null
}

function sessionIdOf(d: Obj): string | null {
  const direct = str(d.sessionID) ?? str(d.sessionId) ?? str(d.session_id)
  if (direct) return direct
  if (isObj(d.session)) return str(d.session.id) ?? str(d.session.sessionID)
  if (isObj(d.info)) return str(d.info.id) ?? str(d.info.sessionID)
  return null
}

type CrewMeta = { rootID?: string; role: RoleKey; taskID?: string; label?: string; parentID?: string }

function crewOf(d: Obj): CrewMeta | null {
  const md = isObj(d.metadata) ? d.metadata : isObj(d.meta) ? d.meta : null
  const raw: Obj | null = md && isObj(md.crew) ? (md.crew as Obj) : isObj(d.crew) ? d.crew : null
  if (!raw) return null
  const role = str(raw.role)
  if (!role || !ROLE_KEYS.includes(role as RoleKey)) return null
  const meta: CrewMeta = { role: role as RoleKey }
  const rootID = str(raw.rootID) ?? str(raw.rootId)
  if (rootID) meta.rootID = rootID
  const taskID = str(raw.taskID) ?? str(raw.taskId)
  if (taskID) meta.taskID = taskID
  const label = str(raw.label)
  if (label) meta.label = label
  const parentID = str(raw.parentID) ?? str(raw.parentId)
  if (parentID) meta.parentID = parentID
  return meta
}

function defaultAgentId(role: Role): string {
  if (role === "coordinator") return "build"
  if (role === "subagent") return "subagent"
  return `crew-${role}`
}

function countPendingAsks(root: RootState): number {
  let n = 0
  for (const a of root.asks) if (!a.escalated) n++
  return n
}

function recomputePendingAsks(root: RootState): boolean {
  const coord = root.agents.get(root.rootID)
  if (!coord) return false
  const count = countPendingAsks(root)
  if (coord.pendingAsks === count) return false
  coord.pendingAsks = count
  return true
}

/** Recompute the coordinator's "N to decide" count after external ask edits. */
export function refreshPendingAsks(root: RootState): boolean {
  const changed = recomputePendingAsks(root)
  if (changed) root.version += 1
  return changed
}

function ensureRoot(root: RootState, now: number): AgentNode {
  let a = root.agents.get(root.rootID)
  if (!a) {
    a = {
      sessionID: root.rootID,
      parentID: root.rootID,
      rootID: root.rootID,
      crew: false,
      role: "coordinator",
      name: "coordinator",
      agent: "build",
      state: "idle",
      activity: "Idle",
      pendingAsks: 0,
      time: { updatedAt: now },
      files: [],
    }
    root.agents.set(root.rootID, a)
  }
  return a
}

/** Existing agent for `sid`; the coordinator is created on demand. */
function agentOf(root: RootState, sid: string, now: number): AgentNode | undefined {
  const found = root.agents.get(sid)
  if (found) return found
  if (sid === root.rootID) return ensureRoot(root, now)
  return undefined
}

// ---------------------------------------------------------------------------
// Segments (timeline bars)
// ---------------------------------------------------------------------------

function segsOf(root: RootState, sid: string): AgentSegment[] {
  let segs = root.segments.get(sid)
  if (!segs) {
    segs = []
    root.segments.set(sid, segs)
  }
  return segs
}

/** Open a segment, closing any other open one; same-kind open segments update their label. */
function openSegment(root: RootState, sid: string, kind: AgentSegment["kind"], now: number, label: string): boolean {
  const segs = segsOf(root, sid)
  const last = segs[segs.length - 1]
  if (last && last.end === OPEN_END) {
    if (last.kind === kind) {
      if (label && last.label !== label) {
        last.label = label
        return true
      }
      return false
    }
    last.end = Math.max(last.start, now)
  }
  segs.push({ sessionID: sid, kind, start: now, end: OPEN_END, label })
  return true
}

function closeSegments(root: RootState, sid: string, now: number, kind?: AgentSegment["kind"]): boolean {
  const segs = root.segments.get(sid)
  if (!segs) return false
  let changed = false
  for (const seg of segs) {
    if (seg.end === OPEN_END && (kind === undefined || seg.kind === kind)) {
      seg.end = Math.max(seg.start, now)
      changed = true
    }
  }
  return changed
}

/** Timeline segments for one agent with any still-open bar closed at `now`. */
export function segmentsFor(root: RootState, sessionID: string, now: number): AgentSegment[] {
  const segs = root.segments.get(sessionID) ?? []
  return segs.map((s) => ({ ...s, end: s.end === OPEN_END ? Math.max(s.start, now) : s.end }))
}

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------

function onSessionCreated(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d) ?? str(d.id)
  if (!sid) return false
  const isRoot = sid === root.rootID
  const crew = crewOf(d)
  if (!isRoot && crew?.rootID && crew.rootID !== root.rootID) return false
  const parentRaw = str(d.parentID) ?? str(d.parentId)
  if (!isRoot && !crew && !parentRaw) return false
  const parentID = isRoot ? root.rootID : (crew?.parentID ?? parentRaw ?? root.rootID)
  const title = str(d.title) ?? str(d.name)
  const agentId = str(d.agent) ?? str(d.agentID) ?? str(d.agentId)
  const model = toModelRef(d.model)
  const time = isObj(d.time) ? d.time : null
  const rawCreated = typeof d.createdAt === "number" ? d.createdAt : time?.created
  const rawUpdated = typeof d.updatedAt === "number" ? d.updatedAt : time?.updated
  const createdAt = typeof rawCreated === "number" && Number.isFinite(rawCreated) ? rawCreated : undefined
  const sessionUpdatedAt = typeof rawUpdated === "number" && Number.isFinite(rawUpdated) ? rawUpdated : now

  const existing = root.agents.get(sid)
  if (existing) {
    let changed = false
    if (createdAt !== undefined && existing.time.createdAt === undefined) {
      existing.time.createdAt = createdAt
      changed = true
    }
    if (agentId && agentId !== existing.agent) {
      existing.agent = agentId
      changed = true
    }
    if (model && !sameModel(existing.model, model)) {
      existing.model = model
      changed = true
    }
    if ((crew || parentRaw) && existing.parentID !== parentID) {
      existing.parentID = parentID
      changed = true
    }
    if (isRoot && title && title !== root.title) {
      root.title = title
      changed = true
    }
    if (changed) existing.time.updatedAt = now
    return changed
  }

  const role: Role = isRoot ? "coordinator" : crew ? crew.role : "subagent"
  const taskID = isRoot ? undefined : crew?.taskID
  const label = isRoot ? undefined : crew?.label
  const name = isRoot ? "coordinator" : role === "subagent" ? `@${agentId ?? "subagent"}` : `@${label ?? (taskID ? `${role}-${taskID.toLowerCase()}` : role)}`
  const agent: AgentNode = {
    sessionID: sid,
    parentID,
    rootID: root.rootID,
    crew: isRoot ? false : crew !== null,
    role,
    name,
    ...(label ? { label } : {}),
    agent: agentId ?? defaultAgentId(role),
    ...(model ? { model } : {}),
    state: "idle",
    activity: "Idle",
    ...(taskID ? { taskID } : {}),
    time: { ...(createdAt !== undefined ? { createdAt } : {}), updatedAt: sessionUpdatedAt },
    files: [],
  }
  if (role === "coordinator") agent.pendingAsks = 0
  root.agents.set(sid, agent)
  if (isRoot && title) root.title = title
  if (role === "coordinator") recomputePendingAsks(root)
  return true
}

function onSessionRenamed(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  const title = str(d.title) ?? str(d.name)
  if (!sid || !title) return false
  if (sid === root.rootID) {
    if (root.title === title) return false
    root.title = title
    return true
  }
  const agent = root.agents.get(sid)
  if (!agent) return false
  const label = oneLine(title, 80)
  if (agent.label === label) return false
  agent.label = label
  agent.time.updatedAt = now
  return true
}

function sessionGoneInternal(root: RootState, sid: string, now: number): boolean {
  const agent = root.agents.get(sid)
  if (!agent) return false
  let changed = false
  const removedAskIDs = new Set<string>()
  for (let i = root.asks.length - 1; i >= 0; i--) {
    if (root.asks[i].sessionID === sid) {
      removedAskIDs.add(root.asks[i].id)
      root.asks.splice(i, 1)
      changed = true
    }
  }
  for (let i = root.needs.length - 1; i >= 0; i--) {
    const n = root.needs[i]
    if (n.sessionID === sid || (n.askID !== undefined && removedAskIDs.has(n.askID))) {
      root.needs.splice(i, 1)
      changed = true
    }
  }
  if (recomputePendingAsks(root)) changed = true
  const was = agent.state
  if (was === "done") {
    agent.state = "idle"
    changed = true
  } else if (was !== "failed" && was !== "idle") {
    agent.state = "failed"
    changed = true
  }
  if (agent.activity !== "Session gone") {
    agent.activity = "Session gone"
    changed = true
  }
  if (agent.tool !== undefined) {
    agent.tool = undefined
    changed = true
  }
  if (agent.waitingOn !== undefined) {
    agent.waitingOn = undefined
    changed = true
  }
  if (closeSegments(root, sid, now)) changed = true
  if (changed) agent.time.updatedAt = now
  return changed
}

/** The session disappeared (deleted/archived): mark the agent failed/idle and drop its asks. */
export function sessionGone(root: RootState, sessionID: string, now: number): void {
  if (sessionGoneInternal(root, sessionID, now)) root.version += 1
}

// ---------------------------------------------------------------------------
// Execution lifecycle
// ---------------------------------------------------------------------------

function onExecutionStarted(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  agent.state = "thinking"
  agent.activity = "Thinking…"
  agent.tool = undefined
  agent.time.startedAt = now
  agent.time.endedAt = undefined
  agent.time.updatedAt = now
  openSegment(root, sid, "work", now, "Thinking")
  // Deliberately no feed entry: execution start/finish is routine state, not an update.
  return true
}

function onStepStarted(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  let changed = false
  const agentId = str(d.agent)
  if (agentId && agentId !== agent.agent) {
    agent.agent = agentId
    changed = true
  }
  const model = toModelRef(d.model)
  if (model && !sameModel(agent.model, model)) {
    agent.model = model
    changed = true
  }
  if (agent.state !== "blocked") {
    if (agent.state === "tool" && agent.tool !== undefined) {
      agent.tool = undefined
      changed = true
    }
    if (agent.state !== "thinking") {
      agent.state = "thinking"
      changed = true
    }
    if (agent.activity !== "Thinking…") {
      agent.activity = "Thinking…"
      changed = true
    }
  }
  if (changed) {
    agent.time.updatedAt = now
    openSegment(root, sid, "work", now, "Thinking")
  } else if (agent.state === "thinking") {
    // a new step after step.ended reopens the thinking bar
    if (openSegment(root, sid, "work", now, "Thinking")) changed = true
  }
  return changed
}

function onStepEnded(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  return closeSegments(root, sid, now, "work")
}

function onReasoningStarted(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  let changed = false
  if (agent.activity !== "Thinking…") {
    agent.activity = "Thinking…"
    changed = true
  }
  if (agent.state === "idle" || agent.state === "done" || agent.state === "failed") {
    agent.state = "thinking"
    changed = true
  }
  if (changed) agent.time.updatedAt = now
  return changed
}

function onRetryScheduled(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  const rawAttempt = d.attempt ?? (isObj(d.retry) ? d.retry.attempt : undefined)
  const attempt = typeof rawAttempt === "number" && Number.isFinite(rawAttempt) && rawAttempt >= 1 ? Math.floor(rawAttempt) : 1
  const activity = `Retrying (attempt ${attempt})…`
  if (agent.activity === activity) return false
  agent.activity = activity
  agent.time.updatedAt = now
  return true
}

function onExecutionSucceeded(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  agent.tool = undefined
  agent.waitingOn = undefined
  closeSegments(root, sid, now)
  if (sid === root.rootID) {
    agent.state = "done"
    agent.activity = "Idle"
  } else {
    agent.state = "idle"
    const excerpt = agent.report ? firstSentence(agent.report) : ""
    agent.activity = excerpt ? `Finished: ${oneLine(excerpt, 120)}` : "Finished"
  }
  const endedAt = now
  agent.time.endedAt = endedAt
  agent.time.updatedAt = now
  // No automatic finish feed entry: a worker's report entry (pushed on text end)
  // and the engine's gate entries already tell the story.
  return true
}

function onExecutionFailed(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  const err = extractError(d.error) ?? extractError(d.message) ?? extractError(d.reason) ?? "run failed"
  const line = `Failed: ${err}`
  agent.state = "failed"
  agent.tool = undefined
  agent.waitingOn = undefined
  closeSegments(root, sid, now)
  agent.activity = line
  agent.time.endedAt = now
  agent.time.updatedAt = now
  pushFeed(root, { at: now, sessionID: sid, agentName: agent.name, role: agent.role, kind: "status", text: line })
  return true
}

function onExecutionInterrupted(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  agent.state = "idle"
  agent.tool = undefined
  agent.waitingOn = undefined
  closeSegments(root, sid, now)
  agent.activity = "Stopped"
  agent.time.endedAt = now
  agent.time.updatedAt = now
  pushFeed(root, { at: now, sessionID: sid, agentName: agent.name, role: agent.role, kind: "status", text: "stopped" })
  return true
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

function recordFiles(agent: AgentNode, tool: string, input: unknown): boolean {
  if (tool !== "edit" && tool !== "write") return false
  if (!isObj(input)) return false
  const path = str(input.path) ?? str(input.filePath) ?? str(input.file)
  if (!path || agent.files.includes(path)) return false
  agent.files.push(path)
  if (agent.files.length > MAX_FILES) agent.files.splice(0, agent.files.length - MAX_FILES)
  return true
}

function activateTool(root: RootState, sid: string, callID: string | null, name: string, input: unknown, now: number, withFeed: boolean): boolean {
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  const aux = auxOf(root)
  const prev = callID ? aux.calls.get(callID) : undefined
  const since = prev?.startedAt ?? now
  const effectiveInput = input !== undefined ? input : prev?.input
  if (callID) aux.calls.set(callID, { sessionID: sid, name, ...(effectiveInput !== undefined ? { input: effectiveInput } : {}), startedAt: since })

  const activity = describeTool(name, effectiveInput)
  let changed = false
  if (agent.state !== "tool") {
    agent.state = "tool"
    changed = true
  }
  if (!agent.tool || agent.tool.name !== name || agent.tool.since !== since || agent.tool.status !== "running") {
    agent.tool = { name, since, status: "running" }
    changed = true
  }
  if (agent.activity !== activity) {
    agent.activity = activity
    changed = true
  }
  if (effectiveInput !== undefined && recordFiles(agent, name, effectiveInput)) changed = true
  if (openSegment(root, sid, "tool", since, activity)) changed = true
  if (changed) {
    agent.time.updatedAt = now
    if (withFeed) {
      pushFeed(root, { at: now, sessionID: sid, agentName: agent.name, role: agent.role, kind: "tool", text: activity })
    }
  }
  return changed
}

function onToolBefore(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const callID = str(d.callID) ?? str(d.callId) ?? str(d.id)
  const name = str(d.tool) ?? str(d.name) ?? "tool"
  return activateTool(root, sid, callID, name, d.input, now, true)
}

function onToolCalled(root: RootState, d: Obj, now: number): boolean {
  const callID = str(d.id) ?? str(d.callID) ?? str(d.callId)
  const prev = callID ? auxOf(root).calls.get(callID) : undefined
  const sid = sessionIdOf(d) ?? prev?.sessionID
  if (!sid) return false
  const name = str(d.name) ?? str(d.tool) ?? prev?.name
  if (!name) return false
  return activateTool(root, sid, callID, name, d.input, now, false)
}

function onToolProgress(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  const callID = str(d.id) ?? str(d.callID) ?? str(d.callId)
  const md = isObj(d.metadata) ? d.metadata : null
  const message = str(d.message) ?? str(md?.message) ?? str(md?.progress)
  if (!message) return false
  const name = agent.tool?.name ?? (callID ? auxOf(root).calls.get(callID)?.name : undefined) ?? str(d.name) ?? "tool"
  const activity = describeTool(name, undefined, message)
  let changed = false
  if (agent.activity !== activity) {
    agent.activity = activity
    changed = true
  }
  if (agent.tool && agent.tool.status !== "running") {
    agent.tool = { ...agent.tool, status: "running" }
    changed = true
  }
  if (changed) {
    agent.time.updatedAt = now
    if (agent.tool) openSegment(root, sid, "tool", agent.tool.since, activity)
  }
  return changed
}

function finishTool(root: RootState, sid: string, callID: string | null, now: number): { changed: boolean; agent: AgentNode } | null {
  const agent = agentOf(root, sid, now)
  if (!agent) return null
  let changed = false
  if (closeSegments(root, sid, now, "tool")) changed = true
  if (agent.tool !== undefined) {
    agent.tool = undefined
    changed = true
  }
  if (agent.state === "tool") {
    agent.state = "thinking"
    changed = true
  }
  if (callID) auxOf(root).calls.delete(callID)
  if (changed) agent.time.updatedAt = now
  return { changed, agent }
}

function onToolSuccess(root: RootState, d: Obj, now: number): boolean {
  const callID = str(d.id) ?? str(d.callID) ?? str(d.callId)
  const prev = callID ? auxOf(root).calls.get(callID) : undefined
  const sid = sessionIdOf(d) ?? prev?.sessionID
  if (!sid) return false
  const res = finishTool(root, sid, callID, now)
  return res ? res.changed : false
}

function onToolFailed(root: RootState, d: Obj, now: number): boolean {
  const callID = str(d.id) ?? str(d.callID) ?? str(d.callId)
  const prev = callID ? auxOf(root).calls.get(callID) : undefined
  const sid = sessionIdOf(d) ?? prev?.sessionID
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  finishTool(root, sid, callID, now)
  const err = extractError(d.error) ?? extractError(d.message) ?? "tool failed"
  pushFeed(root, { at: now, sessionID: sid, agentName: agent.name, role: agent.role, kind: "tool", text: `Failed: ${err}` })
  agent.time.updatedAt = now
  return true
}

function onToolAfter(root: RootState, d: Obj, now: number): boolean {
  const status = str(d.status)
  if (status === "error" || status === "failed") {
    const callID = str(d.callID) ?? str(d.callId) ?? str(d.id)
    const prev = callID ? auxOf(root).calls.get(callID) : undefined
    const sid = sessionIdOf(d) ?? prev?.sessionID
    if (!sid) return false
    const agent = agentOf(root, sid, now)
    if (!agent) return false
    finishTool(root, sid, callID, now)
    const err = extractError(d.error) ?? extractError(d.result) ?? "tool failed"
    pushFeed(root, { at: now, sessionID: sid, agentName: agent.name, role: agent.role, kind: "tool", text: `Failed: ${err}` })
    agent.time.updatedAt = now
    return true
  }
  const callID = str(d.callID) ?? str(d.callId) ?? str(d.id)
  const prev = callID ? auxOf(root).calls.get(callID) : undefined
  const sid = sessionIdOf(d) ?? prev?.sessionID
  if (!sid) return false
  const res = finishTool(root, sid, callID, now)
  return res ? res.changed : false
}

// ---------------------------------------------------------------------------
// Text streaming
// ---------------------------------------------------------------------------

function onTextStarted(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  if (agent.activity === "Writing reply…") return false
  agent.activity = "Writing reply…"
  agent.time.updatedAt = now
  return true
}

function onTextDelta(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  let changed = false
  const piece =
    typeof d.delta === "string" ? d.delta : typeof d.text === "string" ? d.text : typeof d.content === "string" ? d.content : null
  if (piece !== null) {
    const next = tailReportText((agent.report ?? "") + piece)
    if (next !== agent.report) {
      agent.report = next
      changed = true
    }
  }
  if (agent.activity !== "Writing reply…") {
    agent.activity = "Writing reply…"
    changed = true
  }
  if (changed) agent.time.updatedAt = now
  return changed
}

function onTextEnded(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  if (!sid) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  let changed = false
  if (typeof d.text === "string" && d.text.trim().length > 0) {
    const next = tailReportText(d.text)
    if (next !== agent.report) {
      agent.report = next
      changed = true
    }
  }
  if (agent.activity !== "Writing reply…") {
    agent.activity = "Writing reply…"
    changed = true
  }
  // Worker reports are useful milestones; coordinator narration is noise (its
  // meaningful updates go through crew_update and the engine's gate entries).
  if (sid !== root.rootID && agent.report && agent.report.trim().length > 0) {
    const text = oneLine(firstSentence(agent.report), 140)
    const top = root.feed[0]
    if (!top || top.sessionID !== sid || top.kind !== "report" || top.text !== text) {
      pushFeed(root, { at: now, sessionID: sid, agentName: agent.name, role: agent.role, kind: "report", text })
      changed = true
    }
  }
  if (changed) agent.time.updatedAt = now
  return changed
}

// ---------------------------------------------------------------------------
// Permissions, forms, asks and needs
// ---------------------------------------------------------------------------

/** Plain-language phrase for a permission request, shared with asks.ts. */
export function permissionTarget(action: string, resources: string[]): string {
  const res = resources.join(", ")
  if (action === "shell" || action === "bash") return res ? `run ${res}` : "run a command"
  return res ? `${action} ${res}` : action
}

function permTarget(action: string, resources: string[]): string {
  return permissionTarget(action, resources)
}

function hasOpenBlock(root: RootState, sid: string): boolean {
  if (root.asks.some((a) => a.sessionID === sid)) return true
  if (root.needs.some((n) => n.sessionID === sid && (n.kind === "permission" || n.kind === "question"))) return true
  return false
}

/** Unblock `agent` when nothing else holds it blocked. Returns whether anything changed. */
function unblockAgent(root: RootState, agent: AgentNode, now: number): boolean {
  if (agent.waitingOn === undefined && agent.state !== "blocked") return false
  if (hasOpenBlock(root, agent.sessionID)) return false
  let changed = false
  if (agent.waitingOn !== undefined) {
    agent.waitingOn = undefined
    changed = true
  }
  if (agent.state === "blocked") {
    agent.state = agent.tool ? "tool" : "thinking"
    if (!agent.tool) agent.activity = "Thinking…"
    changed = true
    if (closeSegments(root, agent.sessionID, now, "blocked")) changed = true
    const label = agent.tool ? agent.activity : "Thinking…"
    if (openSegment(root, agent.sessionID, agent.tool ? "tool" : "work", now, label)) changed = true
  }
  if (changed) agent.time.updatedAt = now
  return changed
}

function onPermissionAsked(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  const requestID = str(d.id) ?? str(d.requestID) ?? str(d.requestId)
  if (!sid || !requestID) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  const action = str(d.action) ?? "tool"
  const resources = Array.isArray(d.resources) ? d.resources.filter((r): r is string => typeof r === "string") : []
  const target = permTarget(action, resources)
  const detail = resources.length > 0 ? resources.join("\n") : undefined

  if (sid === root.rootID) {
    const needID = `need:perm:${requestID}`
    if (root.needs.some((n) => n.id === needID || (n.kind === "permission" && n.requestID === requestID))) return false
    root.needs.push({
      id: needID,
      kind: "permission",
      rootID: root.rootID,
      sessionID: sid,
      agentName: agent.name,
      title: `Approve ${target}`,
      detail,
      requestID,
      createdAt: now,
    })
    agent.state = "blocked"
    agent.waitingOn = "user"
    agent.activity = `Waiting for your approval to ${target}`
    agent.time.updatedAt = now
    openSegment(root, sid, "blocked", now, agent.activity)
    return true
  }

  const askID = `perm:${requestID}`
  if (root.asks.some((a) => a.id === askID)) return false
  root.asks.push({
    id: askID,
    kind: "permission",
    rootID: root.rootID,
    sessionID: sid,
    agentName: agent.name,
    ...(agent.taskID ? { taskID: agent.taskID } : {}),
    title: `${agent.name} asks permission to ${target}`,
    detail,
    requestID,
    escalated: false,
    createdAt: now,
  })
  recomputePendingAsks(root)
  agent.state = "blocked"
  agent.waitingOn = "coordinator"
  agent.activity = `Waiting for the coordinator's approval to ${target}`
  agent.time.updatedAt = now
  openSegment(root, sid, "blocked", now, agent.activity)
  return true
}

function settleAskInternal(root: RootState, askID: string, now: number): { changed: boolean; ask?: PendingAsk } {
  const idx = root.asks.findIndex((a) => a.id === askID)
  if (idx < 0) return { changed: false }
  const [ask] = root.asks.splice(idx, 1)
  for (let i = root.needs.length - 1; i >= 0; i--) {
    const n = root.needs[i]
    const linked =
      n.askID === ask.id ||
      (ask.requestID !== undefined && n.kind === "permission" && n.requestID === ask.requestID) ||
      (ask.formID !== undefined && n.kind === "question" && n.id === `need:form:${ask.formID}`)
    if (linked) root.needs.splice(i, 1)
  }
  recomputePendingAsks(root)
  const agent = root.agents.get(ask.sessionID)
  if (agent) unblockAgent(root, agent, now)
  return { changed: true, ask }
}

function onPermissionReplied(root: RootState, d: Obj, now: number): boolean {
  const requestID = str(d.requestID) ?? str(d.requestId) ?? str(d.id)
  if (!requestID) return false
  const toUnblock = new Set<string>()
  let changed = false
  const askID = `perm:${requestID}`
  if (root.asks.some((a) => a.id === askID || a.requestID === requestID)) {
    const target = root.asks.find((a) => a.id === askID || a.requestID === requestID)!
    toUnblock.add(target.sessionID)
    const res = settleAskInternal(root, target.id, now)
    if (res.changed) changed = true
  }
  for (let i = root.needs.length - 1; i >= 0; i--) {
    const n = root.needs[i]
    if ((n.kind === "permission" && n.requestID === requestID) || n.id === `need:perm:${requestID}`) {
      toUnblock.add(n.sessionID)
      root.needs.splice(i, 1)
      changed = true
    }
  }
  for (const sid of toUnblock) {
    const agent = root.agents.get(sid)
    if (agent && unblockAgent(root, agent, now)) changed = true
  }
  const sid = sessionIdOf(d)
  if (sid) {
    const agent = root.agents.get(sid)
    if (agent && unblockAgent(root, agent, now)) changed = true
  }
  return changed
}

function formTitleOf(d: Obj): string {
  return oneLine(str(d.title) ?? str(d.name) ?? "Question", 80)
}

function formDetailOf(d: Obj): string | undefined {
  if (!Array.isArray(d.fields)) return undefined
  const parts: string[] = []
  for (const f of d.fields) {
    if (!isObj(f)) continue
    const label = str(f.title) ?? str(f.key) ?? str(f.name)
    if (label) parts.push(label)
  }
  return parts.length > 0 ? parts.join("\n") : undefined
}

function onFormCreated(root: RootState, d: Obj, now: number): boolean {
  const sid = sessionIdOf(d)
  const formID = str(d.id) ?? str(d.formID) ?? str(d.formId)
  if (!sid || !formID) return false
  const md = isObj(d.metadata) ? d.metadata : null
  const crewMd = md && isObj(md.crew) ? md.crew : null
  // Mirrored question forms created by crew_escalate are already tracked by the escalation Need.
  if (crewMd && str(crewMd.escalationID)) return false
  const agent = agentOf(root, sid, now)
  if (!agent) return false
  const formTitle = formTitleOf(d)
  const detail = formDetailOf(d)

  if (sid === root.rootID) {
    const needID = `need:form:${formID}`
    if (root.needs.some((n) => n.id === needID)) return false
    root.needs.push({
      id: needID,
      kind: "question",
      rootID: root.rootID,
      sessionID: sid,
      agentName: agent.name,
      title: `Question: ${formTitle}`,
      detail,
      createdAt: now,
    })
    agent.state = "blocked"
    agent.waitingOn = "user"
    agent.activity = `Asking you: ${formTitle}`
    agent.time.updatedAt = now
    openSegment(root, sid, "blocked", now, agent.activity)
    return true
  }

  const askID = `form:${formID}`
  if (root.asks.some((a) => a.id === askID)) return false
  root.asks.push({
    id: askID,
    kind: "question",
    rootID: root.rootID,
    sessionID: sid,
    agentName: agent.name,
    ...(agent.taskID ? { taskID: agent.taskID } : {}),
    title: `${agent.name} asks: ${formTitle}`,
    detail,
    formID,
    escalated: false,
    createdAt: now,
  })
  recomputePendingAsks(root)
  agent.state = "blocked"
  agent.waitingOn = "coordinator"
  agent.activity = `Asking the coordinator: ${formTitle}`
  agent.time.updatedAt = now
  openSegment(root, sid, "blocked", now, agent.activity)
  return true
}

function onFormSettled(root: RootState, d: Obj, now: number): boolean {
  const formID = str(d.formID) ?? str(d.formId) ?? str(d.id)
  if (!formID) return false
  let changed = false
  const toUnblock = new Set<string>()
  const askID = `form:${formID}`
  const ask = root.asks.find((a) => a.id === askID || a.formID === formID)
  if (ask) {
    toUnblock.add(ask.sessionID)
    const res = settleAskInternal(root, ask.id, now)
    if (res.changed) changed = true
  }
  const needID = `need:form:${formID}`
  for (let i = root.needs.length - 1; i >= 0; i--) {
    const n = root.needs[i]
    if (n.id === needID || (n.kind === "question" && n.sessionID === root.rootID && n.id === needID)) {
      toUnblock.add(n.sessionID)
      root.needs.splice(i, 1)
      changed = true
    }
  }
  for (const sid of toUnblock) {
    const agent = root.agents.get(sid)
    if (agent && unblockAgent(root, agent, now)) changed = true
  }
  return changed
}

// ---------------------------------------------------------------------------
// applyEvent
// ---------------------------------------------------------------------------

/**
 * Apply one normalized observation to the root. Returns true when visible
 * state changed (and bumps `version` exactly once). Usage events and unknown
 * event types are ignored.
 */
export function applyEvent(root: RootState, ev: CrewEvent, now: number): boolean {
  if (!ev || typeof ev.type !== "string") return false
  const raw = isObj(ev.data) ? ev.data : {}
  const d: Obj = isObj(raw.info) ? { ...raw.info, ...raw } : raw
  let changed = false
  switch (ev.type) {
    case "session.created":
      changed = onSessionCreated(root, d, now)
      break
    case "session.renamed":
      changed = onSessionRenamed(root, d, now)
      break
    case "session.archived":
    case "session.deleted": {
      const sid = sessionIdOf(d)
      changed = sid ? sessionGoneInternal(root, sid, now) : false
      break
    }
    case "session.execution.started":
      changed = onExecutionStarted(root, d, now)
      break
    case "session.execution.succeeded":
      changed = onExecutionSucceeded(root, d, now)
      break
    case "session.execution.failed":
      changed = onExecutionFailed(root, d, now)
      break
    case "session.execution.interrupted":
      changed = onExecutionInterrupted(root, d, now)
      break
    case "session.step.started":
      changed = onStepStarted(root, d, now)
      break
    case "session.step.ended":
      changed = onStepEnded(root, d, now)
      break
    case "session.reasoning.started":
      changed = onReasoningStarted(root, d, now)
      break
    case "session.retry.scheduled":
      changed = onRetryScheduled(root, d, now)
      break
    case "session.tool.called":
      changed = onToolCalled(root, d, now)
      break
    case "session.tool.progress":
      changed = onToolProgress(root, d, now)
      break
    case "session.tool.success":
      changed = onToolSuccess(root, d, now)
      break
    case "session.tool.failed":
      changed = onToolFailed(root, d, now)
      break
    case "tool.before":
      changed = onToolBefore(root, d, now)
      break
    case "tool.after":
      changed = onToolAfter(root, d, now)
      break
    case "session.text.started":
      changed = onTextStarted(root, d, now)
      break
    case "session.text.delta":
      changed = onTextDelta(root, d, now)
      break
    case "session.text.ended":
      changed = onTextEnded(root, d, now)
      break
    case "permission.asked":
      changed = onPermissionAsked(root, d, now)
      break
    case "permission.replied":
      changed = onPermissionReplied(root, d, now)
      break
    case "form.created":
      changed = onFormCreated(root, d, now)
      break
    case "form.replied":
    case "form.cancelled":
      changed = onFormSettled(root, d, now)
      break
    default:
      // session.usage.* and anything unknown: ignored (no cost/token tracking)
      return false
  }
  if (changed) root.version += 1
  return changed
}

// ---------------------------------------------------------------------------
// Exported mutators
// ---------------------------------------------------------------------------

/** Set an agent's agent-written headline (`crew_update`). Identical notes are ignored. */
export function setPresence(root: RootState, sessionID: string, note: string, now: number): boolean {
  const agent = root.agents.get(sessionID)
  if (!agent) return false
  const text = oneLine(String(note ?? ""), 140)
  if (!text) return false
  if (agent.presence?.text === text) return false
  agent.presence = { text, at: now }
  agent.time.updatedAt = now
  pushFeed(root, { at: now, sessionID, agentName: agent.name, role: agent.role, kind: "update", text })
  root.version += 1
  return true
}

/** Append a feed entry (e.g. an escalation raised or answered) and bump the root version. */
export function appendFeed(root: RootState, entry: Omit<FeedEntry, "id">): void {
  pushFeed(root, entry)
  root.version += 1
}

export function addAsk(root: RootState, ask: PendingAsk): void {
  if (root.asks.some((a) => a.id === ask.id)) return
  root.asks.push(ask)
  recomputePendingAsks(root)
  root.version += 1
}

/** Remove an ask by id (plus any linked human Need) and unblock its worker. */
export function settleAsk(root: RootState, askID: string, now: number): PendingAsk | undefined {
  const res = settleAskInternal(root, askID, now)
  if (!res.changed) return undefined
  root.version += 1
  return res.ask
}

export function addNeed(root: RootState, need: Need): void {
  if (root.needs.some((n) => n.id === need.id)) return
  root.needs.push(need)
  root.version += 1
}

export function removeNeed(root: RootState, needID: string): void {
  const idx = root.needs.findIndex((n) => n.id === needID)
  if (idx < 0) return
  root.needs.splice(idx, 1)
  root.version += 1
}

export function applyTask(root: RootState, task: CrewTask): void {
  const idx = root.tasks.findIndex((t) => t.id === task.id)
  if (idx >= 0) root.tasks[idx] = task
  else root.tasks.push(task)
  root.version += 1
}

// ---------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------

function cloneAgent(a: AgentNode): AgentNode {
  return {
    ...a,
    ...(a.model ? { model: { ...a.model } } : {}),
    ...(a.presence ? { presence: { ...a.presence } } : {}),
    ...(a.tool ? { tool: { ...a.tool } } : {}),
    ...(a.worktree ? { worktree: { ...a.worktree } } : {}),
    time: { ...a.time },
    files: [...a.files],
  }
}

function cloneTask(t: CrewTask): CrewTask {
  return {
    ...t,
    files: [...t.files],
    ...(t.model ? { model: { ...t.model } } : {}),
    ...(t.worktree ? { worktree: { ...t.worktree } } : {}),
    ...(t.review ? { review: { ...t.review } } : {}),
    ...(t.merge ? { merge: { ...t.merge } } : {}),
    ...(t.qa
      ? {
          qa: {
            ...t.qa,
            commands: t.qa.commands.map((c) => ({ ...c })),
            ...(t.qa.checks ? { checks: [...t.qa.checks] } : {}),
          },
        }
      : {}),
    attempts: t.attempts.map((a) => ({ ...a })),
    time: { ...t.time },
  }
}

/** Build the serializable snapshot the panel renders. */
export function buildSnapshot(root: RootState, now: number): CrewSnapshot {
  const agents = [...root.agents.values()].map(cloneAgent)
  const totals = { working: 0, waiting: 0, blocked: 0, done: 0, failed: 0 }
  for (const a of agents) {
    const s: AgentState = a.state
    if (s === "thinking" || s === "tool") totals.working++
    else if (s === "waiting") totals.waiting++
    else if (s === "blocked") totals.blocked++
    else if (s === "done") totals.done++
    else if (s === "failed") totals.failed++
  }
  const models = {} as Record<RoleKey, RoleModel>
  for (const role of ROLE_KEYS) models[role] = { ...root.models[role] }
  const snapshot: CrewSnapshot = {
    rootID: root.rootID,
    title: root.title,
    ...(root.planHeading ? { planHeading: root.planHeading } : {}),
    directory: root.directory,
    version: root.version,
    generatedAt: now,
    agents,
    tasks: root.tasks.map(cloneTask),
    asks: root.asks.filter((a) => !a.escalated).map((a) => ({ ...a })),
    needs: root.needs.map((n) => ({ ...n, ...(n.options ? { options: [...n.options] } : {}) })),
    feed: root.feed.slice(0, MAX_FEED).map((f) => ({ ...f })),
    models,
    ...(root.persistError ? { persistError: root.persistError } : {}),
    totals,
  }
  // RPC output validation requires plain JSON: strip own `undefined` properties
  // (e.g. `waitingOn: undefined` cleared by unblock) that JSON serialization
  // would otherwise reject as "Expected JSON value".
  return JSON.parse(JSON.stringify(snapshot)) as CrewSnapshot
}
