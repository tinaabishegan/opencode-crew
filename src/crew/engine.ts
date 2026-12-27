import { askWakeText } from "./asks.ts"
import { DEFAULT_CONFIG, loadCrewConfig } from "./config.ts"
import { oneLine } from "./describe.ts"
import { CANCELLED_ANSWER, DISMISSED_ANSWER, createEscalations, type Escalations } from "./escalate.ts"
import { createWakeQueue, wakeCoordinator } from "./messages.ts"
import { formatModel, resolveModel, validateModel } from "./models.ts"
import { buildBrief } from "./prompts.ts"
import { addAsk, appendFeed, applyEvent, applyTask, refreshPendingAsks, settleAsk, setPresence, type RootState } from "./state.ts"
import { activeDeveloperTasks, newTask, nextTaskID, normalizeClaim, overlappingTask } from "./tasks.ts"
import { createTaskWorktree, currentBranch, developerSessionPermissions, removeTaskWorktree, slugify, type TaskWorktree } from "./worktrees.ts"
import type { CrewDeps } from "./deps.ts"
import type { Roots } from "./roots.ts"
import type { ActResult } from "../rpc.ts"
import type { CrewConfig, CrewEvent, CrewTask, ModelRef, PendingAsk, RoleKey, RoleModel } from "./types.ts"

/**
 * Crew workflow engine: the only place that mutates a root on behalf of a tool
 * or RPC action and then persists + publishes it. Pure helpers (model
 * resolution, table formatting) are exported separately so tests and prompts
 * can use them without a live host.
 */

export const ROLE_KEYS: RoleKey[] = ["researcher", "developer", "reviewer", "qa"]

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)

const MAX_NOTE_CHARS = 140

/** Full session-override map for a root: every role present, null when not overridden. */
export function modelOverrides(root: RootState): Record<RoleKey, string | null> {
  const src = root.modelOverrides ?? {}
  const out = {} as Record<RoleKey, string | null>
  for (const role of ROLE_KEYS) {
    const v = src[role]
    out[role] = typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  }
  return out
}

/** Effective model per role: session override > role model > top-level model > coordinator. */
export function effectiveModels(
  root: RootState,
  config: CrewConfig,
  coordinator: ModelRef | null,
): Record<RoleKey, RoleModel> {
  const overrides = root.modelOverrides ?? {}
  const out = {} as Record<RoleKey, RoleModel>
  for (const role of ROLE_KEYS) {
    out[role] = resolveModel({ role, sessionOverride: overrides[role] ?? null, project: config, coordinator })
  }
  return out
}

/** Where a role's effective model comes from, in words for chat and the panel. */
export function modelSourceText(source: RoleModel["source"]): string {
  if (source === "session") return "from session"
  if (source === "coordinator") return "inherited"
  return "from project"
}

export function formatModelsTable(models: Record<RoleKey, RoleModel>): string {
  return ROLE_KEYS.map((role) => {
    const m = models[role]
    return `- ${role}: ${m.model ?? "coordinator's model"} (${modelSourceText(m.source)})`
  }).join("\n")
}

export interface ToolOutcome {
  ok: boolean
  content: string
}

export interface SetModelInput {
  role: RoleKey | "all"
  model: string
}

export interface DecideInput {
  requestID?: string
  formID?: string
  decision: "allow" | "deny" | "answer"
  answer?: Record<string, unknown>
  message?: string
}

export interface DecideResult {
  ok: boolean
  error?: string
}

export type DispatchRole = "developer" | "researcher"

export interface DispatchInput {
  title: string
  brief: string
  role?: DispatchRole
  files?: string[]
}

export interface DispatchData {
  taskID: string
  sessionID: string
  role: DispatchRole
  label: string
  branch?: string
  directory?: string
  model?: string
}

export interface DispatchResult {
  ok: boolean
  content: string
  data?: DispatchData
}

export interface CrewEngine {
  /** Set an agent's agent-written presence headline (`crew_update`). */
  presence(root: RootState, sessionID: string, note: string, now: number): Promise<boolean>
  /** Validate + apply a session-scoped model override (or `inherit` to clear one). */
  setModel(root: RootState, input: SetModelInput): Promise<ActResult>
  /** `crew_update` tool: validate the note and record presence for the calling session. */
  update(sessionID: string, input: unknown): Promise<ToolOutcome>
  /** `crew_model` tool: show effective models or set overrides for the calling session's root. */
  model(sessionID: string, input: unknown): Promise<ToolOutcome>
  /** Effective models for a root using its current project config and coordinator model. */
  modelsFor(root: RootState): Promise<Record<RoleKey, RoleModel>>
  /** A worker permission ask or question arrived: record it and wake the coordinator (coalesced). */
  onWorkerAsk(root: RootState, ask: PendingAsk): Promise<void>
  /** A worker's permission/form was settled outside `crew_decide` (e.g. answered in its tab). */
  onAskReplied(root: RootState, ev: CrewEvent): Promise<void>
  /** Answer a worker's pending ask: permission allow/deny or question answer. */
  decide(root: RootState, input: DecideInput): Promise<DecideResult>
  /** `crew_decide` tool: coordinator-only wrapper that resolves the calling root. */
  decideFor(sessionID: string, input: unknown): Promise<ToolOutcome>
  /** Waiting escalations (coordinator → human hand-offs). */
  escalations: Escalations
  /** `crew_escalate` tool: coordinator-only, blocks until the human answers. */
  escalateFor(sessionID: string, input: unknown, signal?: AbortSignal): Promise<ToolOutcome>
  /** Act `allow_once` / `deny`: reply to a pending permission (root's own or escalated worker's) and settle its Need. */
  resolvePermission(
    root: RootState,
    decision: "allow" | "deny",
    input: { targetID?: string; payload?: Record<string, unknown> },
  ): Promise<ActResult>
  /** Feed host events into waiting escalations (called for every observed event). */
  onCrewEvent(root: RootState, ev: CrewEvent): Promise<void>
  /** `crew_dispatch` tool: create a task and its worker session (developer worktree or researcher). */
  dispatch(sessionID: string, input: unknown): Promise<DispatchResult>
  /** Send one synthetic wake-up message to the coordinator (retries once, logs failures). */
  wake(root: RootState, text: string): Promise<void>
  /** Flush queued coordinator wakes now (one root, or all); tests and shutdown. */
  flushWakes(rootID?: string): Promise<void>
  /** Drop queued wakes and timers (hub teardown). */
  dispose(): void
}

export function createEngine(deps: CrewDeps, roots: Roots): CrewEngine {
  async function loadConfig(root: RootState): Promise<CrewConfig> {
    try {
      const { config } = await loadCrewConfig(deps.readFile, root.directory)
      return config
    } catch {
      return DEFAULT_CONFIG
    }
  }

  async function coordinatorModelOf(root: RootState): Promise<ModelRef | null> {
    const agent = root.agents.get(root.rootID)
    if (agent?.model) return agent.model
    try {
      const rec = await deps.sessions.get(root.rootID)
      return rec?.model ?? null
    } catch {
      return null
    }
  }

  const modelsFor = async (root: RootState): Promise<Record<RoleKey, RoleModel>> => {
    const config = await loadConfig(root)
    return effectiveModels(root, config, await coordinatorModelOf(root))
  }

  // Snapshots refresh the per-root model table through this hook.
  roots.resolveModels = modelsFor

  const wakes = createWakeQueue(deps)
  const escalations = createEscalations(deps, {
    onChange: async (root, needsChanged) => {
      await roots.persist(root)
      await roots.publish(root, needsChanged)
    },
  })
  // Ask ids already announced to the coordinator, so a redelivered ask event
  // does not wake it twice.
  const wokenAsks = new Set<string>()
  // Ask ids currently being answered by decide(): a permission.replied /
  // form.replied event for one of these must not wake the coordinator.
  const inFlightDecisions = new Set<string>()
  const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined)
  const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

  const presence: CrewEngine["presence"] = async (root, sessionID, note, now) => {
    const changed = setPresence(root, sessionID, note, now)
    if (!changed) return false
    await roots.persist(root)
    await roots.publish(root, false)
    return true
  }

  const setModel: CrewEngine["setModel"] = async (root, input) => {
    const role = input.role
    if (role !== "all" && !ROLE_KEYS.includes(role)) return { ok: false, error: `unknown role "${String(role)}": use researcher, developer, reviewer, qa or all` }
    const roles: RoleKey[] = role === "all" ? ROLE_KEYS : [role]
    const model = typeof input.model === "string" ? input.model.trim() : ""
    if (!model) return { ok: false, error: 'model is required: "providerID/modelID" or "inherit"' }
    if (model !== "inherit") {
      const catalog = await deps.models()
      const check = validateModel(model, catalog)
      if (!check.ok) return { ok: false, error: check.error }
    }
    const next = { ...(root.modelOverrides ?? {}) }
    for (const r of roles) {
      if (model === "inherit") delete next[r]
      else next[r] = model
    }
    root.modelOverrides = next
    root.models = await modelsFor(root)
    root.version += 1
    await roots.persist(root)
    await roots.publish(root, false)
    return { ok: true }
  }

  const update: CrewEngine["update"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const rawNote = typeof input.note === "string" ? input.note.trim() : ""
    if (!rawNote) {
      return { ok: false, content: "crew_update needs a non-empty note: one plain sentence of at most 140 characters." }
    }
    const length = [...rawNote].length
    if (length > MAX_NOTE_CHARS) {
      return {
        ok: false,
        content: `note is too long (${length} characters): keep it to one plain sentence of at most ${MAX_NOTE_CHARS} characters.`,
      }
    }
    const root = await roots.hydrate(sessionID)
    const clean = oneLine(rawNote, MAX_NOTE_CHARS)
    const agent = root.agents.get(sessionID)
    if (agent?.presence?.text === clean) {
      return { ok: true, content: "Presence unchanged (same as your last crew_update)." }
    }
    const changed = await presence(root, sessionID, rawNote, deps.now())
    if (!changed) return { ok: false, content: "This session is not in a Crew tree yet; nothing was updated." }
    const text = root.agents.get(sessionID)?.presence?.text ?? clean
    return { ok: true, content: `Presence updated: ${text}` }
  }

  const model: CrewEngine["model"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const roleIn = typeof input.role === "string" && input.role.trim().length > 0 ? input.role.trim() : undefined
    const modelIn = typeof input.model === "string" && input.model.trim().length > 0 ? input.model.trim() : undefined
    const root = await roots.hydrate(sessionID)
    const config = await loadConfig(root)
    const coordinator = await coordinatorModelOf(root)

    if (roleIn !== undefined && roleIn !== "all" && !ROLE_KEYS.includes(roleIn as RoleKey)) {
      return { ok: false, content: `unknown role "${roleIn}": use researcher, developer, reviewer, qa or all.` }
    }
    if (modelIn === undefined) {
      const table = effectiveModels(root, config, coordinator)
      if (roleIn !== undefined && roleIn !== "all") {
        const role = roleIn as RoleKey
        const m = table[role]
        return { ok: true, content: `${role}: ${m.model ?? "coordinator's model"} (${modelSourceText(m.source)})` }
      }
      return {
        ok: true,
        content: `Effective models (a session override applies from the next dispatch):\n${formatModelsTable(table)}`,
      }
    }
    if (!roleIn) {
      return {
        ok: false,
        content: 'crew_model needs a role when setting a model: researcher, developer, reviewer, qa or all (model "inherit" clears an override).',
      }
    }
    const res = await setModel(root, { role: roleIn as RoleKey | "all", model: modelIn })
    if (!res.ok) return { ok: false, content: res.error ?? "Could not set the model." }
    const table = effectiveModels(root, config, coordinator)
    const what = modelIn === "inherit" ? "cleared (inherit)" : modelIn
    return {
      ok: true,
      content: `Model override set for ${roleIn === "all" ? "all roles" : roleIn}: ${what}\n${formatModelsTable(table)}`,
    }
  }

  const onWorkerAsk: CrewEngine["onWorkerAsk"] = async (root, ask) => {
    const existing = root.asks.some((a) => a.id === ask.id)
    if (existing) {
      // The observer's reducer added it already; just keep the count in sync.
      refreshPendingAsks(root)
    } else {
      addAsk(root, ask)
      await roots.persist(root)
      await roots.publish(root, false)
    }
    const wakeKey = `${root.rootID}\u0000${ask.id}`
    if (wokenAsks.has(wakeKey)) return
    wokenAsks.add(wakeKey)
    wakes.queue(root.rootID, askWakeText(ask))
  }

  const onAskReplied: CrewEngine["onAskReplied"] = async (root, ev) => {
    const d = isObj(ev.data) ? ev.data : {}
    if (ev.type === "permission.replied") {
      const requestID = str(d.requestID) ?? str(d.requestId) ?? str(d.id)
      if (!requestID || inFlightDecisions.has(`perm:${requestID}`)) return
      // The host's permission.replied carries `reply` ("once" | "always" | "reject").
      const decision = str(d.reply) ?? str(d.decision)
      wakes.queue(
        root.rootID,
        `Crew: the permission request "${requestID}" for a worker was answered${decision ? ` (${decision})` : ""}; the worker continues. No action needed unless you were about to decide it.`,
      )
      return
    }
    if (ev.type === "form.replied" || ev.type === "form.cancelled") {
      const formID = str(d.formID) ?? str(d.formId) ?? str(d.id)
      if (!formID || inFlightDecisions.has(`form:${formID}`)) return
      let answerText = ""
      if (ev.type === "form.replied" && d.answer !== undefined) {
        try {
          answerText = oneLine(JSON.stringify(d.answer), 300)
        } catch {
          answerText = oneLine(String(d.answer), 300)
        }
      }
      const what = ev.type === "form.cancelled" ? "was cancelled" : `was answered${answerText ? `: ${answerText}` : ""}`
      wakes.queue(root.rootID, `Crew: the question "${formID}" for a worker ${what}; the worker continues. No action needed unless you were about to answer it.`)
    }
  }

  const decide: CrewEngine["decide"] = async (root, input) => {
    const requestID = str(input?.requestID)
    const formID = str(input?.formID)
    const decision = input?.decision
    if (!requestID && !formID) return { ok: false, error: "crew_decide needs a requestID (permission) or a formID (question)" }
    if (decision !== "allow" && decision !== "deny" && decision !== "answer") {
      return { ok: false, error: 'decision must be "allow", "deny" or "answer"' }
    }
    const ask = requestID
      ? root.asks.find((a) => a.requestID === requestID || a.id === `perm:${requestID}`)
      : root.asks.find((a) => a.formID === formID || a.id === `form:${formID}`)
    if (!ask) {
      const what = requestID ? `requestID "${requestID}"` : `formID "${formID}"`
      return { ok: false, error: `${what} is not a pending ask — it may already have been answered` }
    }
    if (ask.escalated) return { ok: false, error: "already escalated — answer in the panel or wait" }
    if (ask.kind === "permission" && decision === "answer") return { ok: false, error: 'a permission ask needs decision "allow" or "deny"' }
    if (ask.kind === "question" && decision !== "answer") return { ok: false, error: 'a question ask needs decision "answer" with an answer object' }
    if (inFlightDecisions.has(ask.id)) return { ok: false, error: "that ask is already being answered" }
    inFlightDecisions.add(ask.id)
    try {
      if (ask.kind === "permission") {
        const request = ask.requestID ?? requestID!
        const message = typeof input.message === "string" && input.message.trim().length > 0 ? input.message : undefined
        await deps.permissions.reply(ask.sessionID, request, decision === "allow" ? "once" : "reject", message)
      } else {
        const form = ask.formID ?? formID!
        const answer = isObj(input.answer) ? input.answer : {}
        await deps.sessions.forms.reply({ sessionID: ask.sessionID, formID: form, answer })
      }
      const settled = settleAsk(root, ask.id, deps.now())
      if (settled) {
        await roots.persist(root)
        await roots.publish(root, false)
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: `could not answer the ask: ${errText(err)}` }
    } finally {
      inFlightDecisions.delete(ask.id)
    }
  }

  const decideFor: CrewEngine["decideFor"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return {
        ok: false,
        content: "crew_decide is the coordinator's decision tool: only the coordinator session can answer a worker's ask.",
      }
    }
    const requestID = str(input.requestID)
    const formID = str(input.formID)
    const decision = typeof input.decision === "string" ? input.decision.trim() : ""
    const res = await decide(root, {
      ...(requestID ? { requestID } : {}),
      ...(formID ? { formID } : {}),
      decision: decision as DecideInput["decision"],
      ...(isObj(input.answer) ? { answer: input.answer } : {}),
      ...(typeof input.message === "string" && input.message.trim().length > 0 ? { message: input.message } : {}),
    })
    if (!res.ok) return { ok: false, content: res.error ?? "Could not answer the ask." }
    const what = requestID ? `requestID "${requestID}"` : `formID "${formID}"`
    const how = decision === "allow" ? "allowed once" : decision === "deny" ? "denied" : "answered"
    return { ok: true, content: `Worker ask ${what} ${how}; the worker continues.` }
  }

  const escalateFor: CrewEngine["escalateFor"] = async (sessionID, rawInput, signal) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return {
        ok: false,
        content: "crew_escalate is the coordinator's tool: only the coordinator session can bring a decision to the human.",
      }
    }
    const title = typeof input.title === "string" ? input.title.trim() : ""
    if (!title) {
      return { ok: false, content: "crew_escalate needs a non-empty title: one plain sentence describing what you need from the human." }
    }
    const requestID = str(input.requestID)
    const formID = str(input.formID)
    if (requestID && !root.asks.some((a) => a.requestID === requestID)) {
      return { ok: false, content: `no pending permission request with requestID "${requestID}" — it may already have been answered.` }
    }
    if (formID && !root.asks.some((a) => a.formID === formID)) {
      return { ok: false, content: `no pending worker question with formID "${formID}" — it may already have been answered.` }
    }
    if (signal?.aborted) return { ok: false, content: "Escalation cancelled before the human saw it." }
    const detail = typeof input.detail === "string" && input.detail.trim().length > 0 ? input.detail.trim() : undefined
    const options = Array.isArray(input.options)
      ? input.options
          .filter((o): o is string => typeof o === "string")
          .map((o) => o.trim())
          .filter((o) => o.length > 0)
          .slice(0, 6)
      : []
    try {
      const res = await escalations.create(
        root,
        {
          title,
          ...(detail ? { detail } : {}),
          ...(requestID ? { requestID } : {}),
          ...(formID ? { formID } : {}),
          ...(options.length > 0 ? { options } : {}),
        },
        sessionID,
        signal,
      )
      if (res.answer === CANCELLED_ANSWER) return { ok: false, content: "Escalation cancelled before the human answered." }
      if (res.answer === DISMISSED_ANSWER) return { ok: false, content: "The human dismissed the escalation without answering." }
      return { ok: true, content: `The human answered: ${res.answer}` }
    } catch (err) {
      return { ok: false, content: `Could not raise the escalation: ${errText(err)}` }
    }
  }

  const resolvePermission: CrewEngine["resolvePermission"] = async (root, decision, input) => {
    const payload = isObj(input.payload) ? input.payload : {}
    const target = str(input.targetID) ?? str(payload.escalationID) ?? str(payload.needID) ?? ""
    if (!target) return { ok: false, error: "a permission action needs targetID (requestID or escalationID)" }
    let need = root.needs.find((n) => n.requestID === target || n.escalationID === target || n.id === target)
    if (!need) {
      const needID = str(payload.needID)
      if (needID) need = root.needs.find((n) => n.id === needID)
    }
    let escalationID = need?.escalationID
    let requestID = need?.requestID
    let ask = need?.askID ? root.asks.find((a) => a.id === need!.askID) : undefined
    if (!requestID) {
      const pending = escalations.get(target) ?? (escalationID ? escalations.get(escalationID) : undefined)
      if (pending) {
        escalationID = escalationID ?? pending.escalationID
        requestID = pending.requestID
        if (!ask && pending.askID) ask = root.asks.find((a) => a.id === pending.askID)
      }
    }
    if (!requestID) return { ok: false, error: `no pending permission request matches "${target}"` }
    const sessionID = ask?.sessionID ?? need?.sessionID ?? root.rootID
    const message = str(payload.message)
    try {
      await deps.permissions.reply(sessionID, requestID, decision === "allow" ? "once" : "reject", message)
    } catch (err) {
      return { ok: false, error: `could not reply to the permission request: ${errText(err)}` }
    }
    const needsBefore = root.needs.length
    let changed = false
    if (escalationID && escalations.has(escalationID)) {
      if (await escalations.answer(root, escalationID, decision, { host: true })) changed = true
    }
    const now = deps.now()
    const settledEvent: CrewEvent = {
      id: `act:perm:${requestID}:${now}`,
      type: "permission.replied",
      at: now,
      data: { sessionID, requestID, reply: decision === "allow" ? "once" : "reject" },
    }
    if (applyEvent(root, settledEvent, now)) changed = true
    if (changed) {
      await roots.persist(root)
      await roots.publish(root, root.needs.length < needsBefore)
    }
    return { ok: true }
  }

  const onCrewEvent: CrewEngine["onCrewEvent"] = async (root, ev) => {
    await escalations.onEvent(root, ev)
  }

  const dispatch: CrewEngine["dispatch"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return {
        ok: false,
        content: "crew_dispatch is the coordinator's tool: only the coordinator session can dispatch work to the crew.",
      }
    }
    const title = typeof input.title === "string" ? input.title.trim() : ""
    if (!title) {
      return { ok: false, content: "crew_dispatch needs a non-empty title: one short line naming the task." }
    }
    const brief = typeof input.brief === "string" ? input.brief.trim() : ""
    if (!brief) {
      return { ok: false, content: "crew_dispatch needs a non-empty brief: what to build or investigate, constraints and how done is checked." }
    }
    const roleIn = typeof input.role === "string" && input.role.trim().length > 0 ? input.role.trim() : "developer"
    if (roleIn !== "developer" && roleIn !== "researcher") {
      return {
        ok: false,
        content: `unknown role "${roleIn}": use "developer" (default, own worktree) or "researcher" (read-only, main checkout).`,
      }
    }
    const role: DispatchRole = roleIn
    const files: string[] = []
    if (input.files !== undefined) {
      if (!Array.isArray(input.files)) {
        return { ok: false, content: "files must be an array of path strings (the task's advisory ownership list)." }
      }
      const seen = new Set<string>()
      for (const f of input.files) {
        if (typeof f !== "string") return { ok: false, content: "files must contain only path strings." }
        const n = normalizeClaim(f)
        if (!n || seen.has(n)) continue
        seen.add(n)
        files.push(n)
      }
    }

    const config = await loadConfig(root)
    const coordinator = await coordinatorModelOf(root)
    const resolved = effectiveModels(root, config, coordinator)[role]
    let model: ModelRef | null = null
    if (resolved.model) {
      const catalog = await deps.models()
      const check = validateModel(resolved.model, catalog)
      if (!check.ok) {
        return {
          ok: false,
          content: `cannot dispatch a ${role}: the ${role} model "${resolved.model}" is unavailable. ${check.error}`,
        }
      }
      model = check.model
    } else {
      model = coordinator
    }
    const modelLabel = model ? formatModel(model) : "coordinator's model"

    if (role === "developer") {
      const active = activeDeveloperTasks(root.tasks)
      if (active.length >= config.roles.developer.maxParallel) {
        return {
          ok: false,
          content: `developer limit reached (maxParallel ${config.roles.developer.maxParallel}): ${active.length} active developer tasks (${active.map((t) => t.id).join(", ")}). Wait for one to land or raise roles.developer.maxParallel in .opencode/crew.json.`,
        }
      }
      const clash = overlappingTask(root.tasks, files)
      if (clash) {
        const shared = files.filter((f) => clash.files.some((cf) => normalizeClaim(cf) === f))
        return {
          ok: false,
          content: `files overlap with ${clash.id} (${clash.title}): ${shared.join(", ")}. Split the work or wait until ${clash.id} lands.`,
        }
      }
    }

    const taskID = nextTaskID(root.tasks)
    const slug = slugify(title)
    const name = `@${slug}`
    const rootRec = await deps.sessions.get(root.rootID)
    const projectID = rootRec?.projectID ?? deps.projectID ?? ""

    let worktree: TaskWorktree | undefined
    if (role === "developer") {
      const target = (typeof config.merge.target === "string" ? config.merge.target.trim() : "") || (await currentBranch(deps, root.directory)) || ""
      if (!target) {
        return {
          ok: false,
          content: `cannot determine the merge target for a worktree: the checkout at ${root.directory} has no current branch. Set merge.target in .opencode/crew.json.`,
        }
      }
      if (!projectID) {
        return { ok: false, content: "cannot create a worktree: the coordinator session has no project id." }
      }
      try {
        worktree = await createTaskWorktree(deps, {
          sourceDirectory: root.directory,
          projectID,
          branchPrefix: config.worktrees.branchPrefix,
          taskID,
          slug,
          target,
        })
      } catch (err) {
        return { ok: false, content: `could not create the worktree for ${taskID}: ${errText(err)}` }
      }
    }

    const permissions = role === "developer" && worktree ? developerSessionPermissions() : undefined
    let session
    try {
      session = await deps.sessions.create({
        title: name,
        agent: role === "developer" ? config.roles.developer.agent : config.roles.researcher.agent,
        ...(model ? { model: { ...model } } : {}),
        location: { directory: worktree ? worktree.directory : root.directory },
        metadata: { crew: { rootID: root.rootID, taskID, role, parentID: root.rootID, label: slug } },
        ...(permissions ? { permissions } : {}),
      })
    } catch (err) {
      if (worktree) await removeTaskWorktree(deps, worktree, projectID)
      return { ok: false, content: `could not create the ${role} session for ${taskID}: ${errText(err)}` }
    }

    const now = deps.now()
    const task: CrewTask = newTask({ id: taskID, rootID: root.rootID, title, brief, files, role, now })
    task.workerSessionID = session.id
    if (model) task.model = { ...model }
    if (worktree) task.worktree = { ...worktree }

    const extra =
      role === "developer"
        ? `You are @crew-develop: load and follow \`@crew-develop\` before starting. Work only in this worktree on branch \`${worktree!.branch}\`. Commit your work on the branch, leave the worktree clean, never \`git push\`, and report what changed, what you ran and what is left when done.`
        : `You are @crew-research: load and follow \`@crew-research\` before starting. This is read-only investigation in the project checkout at \`${root.directory}\`: do not edit files, create branches or commit. Return findings with file:line citations, confidence and open questions.`
    const briefText = buildBrief(task, worktree ? { branch: worktree.branch, directory: worktree.directory } : null, extra)
    try {
      await deps.sessions.prompt(session.id, briefText)
    } catch (err) {
      if (worktree) await removeTaskWorktree(deps, worktree, projectID)
      return { ok: false, content: `could not start the ${role} for ${taskID}: ${errText(err)}` }
    }

    applyEvent(
      root,
      {
        id: `dispatch:${session.id}`,
        type: "session.created",
        at: now,
        data: {
          sessionID: session.id,
          ...(session.parentID ? { parentID: session.parentID } : {}),
          title: session.title,
          agent: session.agent,
          ...(session.model ? { model: session.model } : {}),
          metadata: session.metadata,
        },
      },
      now,
    )
    const worker = root.agents.get(session.id)
    if (worker) {
      if (worktree) worker.worktree = { name: worktree.name, branch: worktree.branch, directory: worktree.directory }
    }
    applyTask(root, task)
    appendFeed(root, { at: now, sessionID: session.id, agentName: name, role, kind: "status", text: `Dispatched ${name} (${taskID})` })
    await roots.persist(root)
    await roots.publish(root, false)

    const content = worktree
      ? `Dispatched ${name} (${taskID}) — session ${session.id}, branch ${worktree.branch}, worktree ${worktree.directory}, model ${modelLabel}. Call crew_review when the worker reports done.`
      : `Dispatched ${name} (${taskID}) — session ${session.id}, researcher (@crew-research) in ${root.directory}, model ${modelLabel}. The researcher reports findings and has no worktree.`
    return {
      ok: true,
      content,
      data: {
        taskID,
        sessionID: session.id,
        role,
        label: slug,
        ...(worktree ? { branch: worktree.branch, directory: worktree.directory } : {}),
        model: model ? formatModel(model) : modelLabel,
      },
    }
  }

  const wake: CrewEngine["wake"] = async (root, text) => {
    await wakeCoordinator(deps, root.rootID, text)
  }

  return {
    presence,
    setModel,
    update,
    model,
    modelsFor,
    onWorkerAsk,
    onAskReplied,
    decide,
    decideFor,
    escalations,
    escalateFor,
    resolvePermission,
    onCrewEvent,
    dispatch,
    wake,
    flushWakes: (rootID) => wakes.flush(rootID),
    dispose: () => wakes.dispose(),
  }
}
