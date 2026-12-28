import { segmentsFor, applyEvent, applyTask, buildSnapshot, createRoot, tailReportText, type RootState } from "./state.ts"
import { stepsFromMessages } from "./steps.ts"
import type { CrewDeps, MessageRecord, PermissionRecord, SessionRecord } from "./deps.ts"
import type { AgentSegment, AgentStep, CrewSnapshot, CrewTask, RoleKey, RoleModel } from "./types.ts"

/**
 * Root runtime: one RootState per coordinator session, hydrated from persisted
 * storage + live sessions, persisted back under `crew/root/<rootID>`, and
 * published as `changed` / `needs` RPC events.
 */

export const STORAGE_PREFIX = "crew/root/"
const SCHEMA_VERSION = 1
const ROLE_KEYS: RoleKey[] = ["researcher", "developer", "devops", "reviewer", "qa"]

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)

export interface Roots {
  /** Load (or return the in-memory) RootState for a coordinator session. */
  hydrate(sessionID: string): Promise<RootState>
  snapshot(sessionID: string): Promise<CrewSnapshot>
  /** All segments for every agent under the root, oldest first, open bars closed at now. */
  timeline(sessionID: string): Promise<AgentSegment[]>
  /** Summarized bead steps for one agent session (live or hydrated from its messages). */
  steps(agentSessionID: string): Promise<AgentStep[]>
  /** Persist the root; resolves true on success and false after recording `persistError`. */
  persist(root: RootState): Promise<boolean>
  publish(root: RootState, needsChanged: boolean): Promise<void>
  all(): RootState[]
  get(sessionID: string): RootState | undefined
  /** Register an already-built root (used by the observer and tests). */
  register(root: RootState): void
  /**
   * Install the reconcile hook (the engine's stalled-task detection), called at
   * the end of a fresh hydration before the root is returned.
   */
  setReconciler(fn: ((root: RootState) => Promise<void>) | null): void
  /**
   * Model resolution hook installed by the engine: recomputes the per-role
   * effective models (using the project's crew.json and coordinator model)
   * before each snapshot.
   */
  resolveModels: ((root: RootState) => Promise<Record<RoleKey, RoleModel>>) | null
}

export interface PersistedRootRecord {
  schemaVersion: number
  rootID: string
  title: string
  planHeading?: string
  directory: string
  tasks: CrewTask[]
  modelOverrides: Partial<Record<RoleKey, string | null>>
  updatedAt: number
}

function logWarn(deps: CrewDeps, message: string): void {
  try {
    deps.log.warn(message)
  } catch {
    // ignore logger failures
  }
}

function crewRootOf(session: SessionRecord): string | undefined {
  const md = session.metadata
  if (!isObj(md)) return undefined
  const crew = isObj(md.crew) ? md.crew : null
  return crew ? str(crew.rootID) : undefined
}

/**
 * Walk metadata.crew.rootID / parentID from any session to the coordinator
 * root. The panel always shows the root's tree even when a worker tab or a
 * native subagent session is routed.
 */
async function resolveRootID(deps: CrewDeps, sessionID: string): Promise<string> {
  let cur = sessionID
  const seen = new Set<string>()
  for (let i = 0; i < 12; i++) {
    if (seen.has(cur)) break
    seen.add(cur)
    let info: SessionRecord | null = null
    try {
      info = await deps.sessions.get(cur)
    } catch {
      info = null
    }
    if (!info) break
    const crewRoot = crewRootOf(info)
    if (crewRoot && crewRoot !== cur && !seen.has(crewRoot)) {
      cur = crewRoot
      continue
    }
    const parent = info.parentID
    if (!parent || parent === cur) break
    cur = parent
  }
  return cur
}

function sessionEventData(s: SessionRecord): Obj {
  const data: Obj = { sessionID: s.id }
  if (s.parentID) data.parentID = s.parentID
  if (s.title) data.title = s.title
  if (s.agent) data.agent = s.agent
  if (s.model) data.model = s.model
  if (s.metadata) data.metadata = s.metadata
  if (typeof s.time?.created === "number" && Number.isFinite(s.time.created)) data.createdAt = s.time.created
  if (typeof s.time?.updated === "number" && Number.isFinite(s.time.updated)) data.updatedAt = s.time.updated
  return data
}

function parseModelOverrides(raw: unknown): Partial<Record<RoleKey, string | null>> {
  const out: Partial<Record<RoleKey, string | null>> = {}
  if (!isObj(raw)) return out
  for (const role of ROLE_KEYS) {
    const v = raw[role]
    if (v === null || (typeof v === "string" && v.trim().length > 0)) out[role] = v
  }
  return out
}

function validTasks(raw: unknown): CrewTask[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((t): t is CrewTask => isObj(t) && typeof t.id === "string" && typeof t.title === "string" && typeof t.stage === "string")
}

export function createRoots(deps: CrewDeps): Roots {
  const map = new Map<string, RootState>()
  const inflight = new Map<string, Promise<RootState>>()
  let reconciler: ((root: RootState) => Promise<void>) | null = null

  const roots: Roots = {
    resolveModels: null,

    setReconciler(fn) {
      reconciler = fn
    },

    get(sessionID) {
      return map.get(sessionID)
    },

    all() {
      return [...map.values()]
    },

    register(root) {
      map.set(root.rootID, root)
    },

    async hydrate(sessionID: string): Promise<RootState> {
      const cached = map.get(sessionID)
      if (cached) return cached
      const rootID = await resolveRootID(deps, sessionID)
      const existing = map.get(rootID)
      if (existing) return existing
      const pending = inflight.get(rootID)
      if (pending) return pending
      const p = doHydrate(rootID).finally(() => inflight.delete(rootID))
      inflight.set(rootID, p)
      return p
    },

    async snapshot(sessionID: string): Promise<CrewSnapshot> {
      const root = await roots.hydrate(sessionID)
      if (roots.resolveModels) {
        try {
          root.models = await roots.resolveModels(root)
        } catch (err) {
          logWarn(deps, `snapshot: model resolution failed for ${root.rootID}: ${String(err)}`)
        }
      }
      const snap = buildSnapshot(root, deps.now())
      try {
        const catalog = await deps.models()
        snap.availableModels = catalog.map((m) => `${m.providerID}/${m.id}`).slice(0, 200)
      } catch {
        snap.availableModels = []
      }
      return snap
    },

    async timeline(sessionID: string): Promise<AgentSegment[]> {
      const root = await roots.hydrate(sessionID)
      const now = deps.now()
      const segs: AgentSegment[] = []
      for (const sid of root.agents.keys()) segs.push(...segmentsFor(root, sid, now))
      segs.sort((a, b) => a.start - b.start || a.sessionID.localeCompare(b.sessionID))
      return segs
    },

    async steps(agentSessionID: string): Promise<AgentStep[]> {
      let msgs: MessageRecord[] = []
      try {
        msgs = await deps.sessions.messages(agentSessionID)
      } catch (err) {
        logWarn(deps, `steps: messages ${agentSessionID} failed: ${String(err)}`)
        return []
      }
      return stepsFromMessages(msgs)
    },

    async persist(root: RootState): Promise<boolean> {
      // Snapshot the tasks so the stored record reflects this persist, never
      // later in-memory mutations (a failed write leaves the previous record).
      const tasks = JSON.parse(JSON.stringify(root.tasks)) as CrewTask[]
      const record: PersistedRootRecord = {
        schemaVersion: SCHEMA_VERSION,
        rootID: root.rootID,
        title: root.title,
        ...(root.planHeading ? { planHeading: root.planHeading } : {}),
        directory: root.directory,
        tasks,
        modelOverrides: { ...(root.modelOverrides ?? {}) },
        updatedAt: deps.now(),
      }
      try {
        await deps.storage.set(STORAGE_PREFIX + root.rootID, record)
        // The next successful persist clears the "state not saved" banner.
        root.persistError = undefined
        return true
      } catch (err) {
        // Keep going with the in-memory state; the panel shows a "state not saved" banner.
        const message = err instanceof Error ? err.message : String(err)
        root.persistError = message.length > 0 ? message : "storage write failed"
        logWarn(deps, `persist failed for ${root.rootID}: ${message}`)
        return false
      }
    },

    async publish(root: RootState, needsChanged: boolean): Promise<void> {
      const base = { rootID: root.rootID, sessionID: root.rootID, version: root.version }
      try {
        await deps.publish("changed", { ...base, needs: root.needs.length })
      } catch (err) {
        logWarn(deps, `publish changed failed: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (needsChanged) {
        try {
          await deps.publish("needs", { ...base, needs: root.needs.length })
        } catch (err) {
          logWarn(deps, `publish needs failed: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    },
  }

  async function doHydrate(sessionID: string): Promise<RootState> {
    const now = deps.now()
    let info: SessionRecord | null = null
    try {
      info = await deps.sessions.get(sessionID)
    } catch (err) {
      logWarn(deps, `hydrate: session get ${sessionID} failed: ${String(err)}`)
    }
    let stored: Obj | null = null
    try {
      const raw = await deps.storage.get(STORAGE_PREFIX + sessionID)
      if (isObj(raw)) stored = raw
    } catch (err) {
      logWarn(deps, `hydrate: storage get ${sessionID} failed: ${String(err)}`)
    }
    const storedSchema = typeof stored?.schemaVersion === "number" ? stored.schemaVersion : null
    const storedOk = storedSchema === SCHEMA_VERSION
    if (stored && !storedOk) logWarn(deps, `hydrate: ignoring stored record for ${sessionID} with schemaVersion ${String(storedSchema)}`)

    const root = createRoot({
      rootID: sessionID,
      title: (info?.title ?? (storedOk ? str(stored?.title) : undefined)) || "Crew",
      directory: info?.directory ?? (storedOk ? str(stored?.directory) : undefined) ?? deps.directory,
      now,
    })
    root.modelOverrides = storedOk ? parseModelOverrides(stored?.modelOverrides) : {}
    const storedHeading = storedOk ? str(stored?.planHeading) : undefined
    if (storedHeading) root.planHeading = storedHeading

    // 1. The root session itself.
    if (info) {
      applyEvent(root, { id: `hydrate:${sessionID}`, type: "session.created", at: now, data: sessionEventData(info) }, now)
    } else {
      applyEvent(root, { id: `hydrate:${sessionID}`, type: "session.created", at: now, data: { sessionID, title: root.title } }, now)
    }

    // 2. Sessions that belong under this root: native children (parentID),
    //    crew workers in the root directory (metadata.crew.rootID) and the
    //    sessions recorded on persisted tasks (worktrees live elsewhere).
    const seen = new Set<string>([sessionID])
    const queue: SessionRecord[] = []
    const add = (s: SessionRecord | null | undefined) => {
      if (s && s.id && !seen.has(s.id)) queue.push(s)
    }
    try {
      for (const s of await deps.sessions.list({ parentID: sessionID })) add(s)
    } catch (err) {
      logWarn(deps, `hydrate: list children failed: ${String(err)}`)
    }
    try {
      for (const s of await deps.sessions.list({ directory: root.directory })) {
        if (crewRootOf(s) === sessionID) add(s)
      }
    } catch (err) {
      logWarn(deps, `hydrate: list directory failed: ${String(err)}`)
    }
    const storedTasks = storedOk ? validTasks(stored?.tasks) : []
    for (const t of storedTasks) {
      for (const sid of [t.workerSessionID, t.reviewerSessionID, t.qaSessionID]) {
        if (!sid || seen.has(sid)) continue
        try {
          add(await deps.sessions.get(sid))
        } catch {
          // missing sessions are handled by reconcile (Task 20)
        }
      }
    }
    while (queue.length > 0 && seen.size < 80) {
      const s = queue.shift()!
      if (seen.has(s.id)) continue
      seen.add(s.id)
      applyEvent(root, { id: `hydrate:${s.id}`, type: "session.created", at: now, data: sessionEventData(s) }, now)
      // Native subagents may have children of their own.
      if (!crewRootOf(s)) {
        try {
          for (const child of await deps.sessions.list({ parentID: s.id })) add(child)
        } catch {
          // ignore
        }
      }
    }

    // 3. Persisted tasks and model overrides.
    for (const t of storedTasks) {
      applyTask(root, t)
      if (t.worktree) {
        for (const sid of [t.workerSessionID, t.reviewerSessionID, t.qaSessionID]) {
          const agent = sid ? root.agents.get(sid) : undefined
          if (agent) agent.worktree = { name: t.worktree.name, branch: t.worktree.branch, directory: t.worktree.directory }
        }
      }
    }

    // 4. Rebuild pending asks and Needs you from live permissions and forms.
    for (const sid of seen) {
      let perms: PermissionRecord[] = []
      try {
        perms = await deps.permissions.list(sid)
      } catch (err) {
        logWarn(deps, `hydrate: permission list ${sid} failed: ${String(err)}`)
      }
      for (const p of perms) {
        applyEvent(
          root,
          {
            id: `hydrate:perm:${sid}:${p.id}`,
            type: "permission.asked",
            at: now,
            data: { id: p.id, sessionID: sid, action: p.action, resources: p.resources, ...(p.save ? { save: p.save } : {}) },
          },
          now,
        )
      }
      let forms: Array<{ id: string; sessionID: string; title: string; fields?: unknown }> = []
      try {
        forms = await deps.sessions.forms.list(sid)
      } catch (err) {
        logWarn(deps, `hydrate: form list ${sid} failed: ${String(err)}`)
      }
      for (const f of forms) {
        applyEvent(root, { id: `hydrate:form:${sid}:${f.id}`, type: "form.created", at: now, data: { sessionID: sid, id: f.id, title: f.title, fields: f.fields } }, now)
      }
    }

    // 5. Rebuild the last report excerpt from recent assistant messages.
    for (const sid of seen) {
      let msgs: MessageRecord[] = []
      try {
        msgs = await deps.sessions.messages(sid)
      } catch {
        msgs = []
      }
      const agent = root.agents.get(sid)
      if (!agent) continue
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i]
        if (m.role === "assistant" && typeof m.text === "string" && m.text.trim().length > 0) {
          agent.report = tailReportText(m.text)
          break
        }
      }
    }

    map.set(sessionID, root)

    if (reconciler) {
      try {
        await reconciler(root)
      } catch (err) {
        logWarn(deps, `hydrate: reconcile failed: ${String(err)}`)
      }
    }
    return root
  }

  return roots
}
