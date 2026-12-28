import { askWakeText } from "./asks.ts"
import { DEFAULT_CONFIG, loadCrewConfig } from "./config.ts"
import { oneLine } from "./describe.ts"
import { CANCELLED_ANSWER, DISMISSED_ANSWER, createEscalations, type Escalations } from "./escalate.ts"
import {
  createWakeQueue,
  qaCommandsFailed,
  qaFailed,
  qaNoVerdict,
  qaPassed,
  researcherFinishedWake,
  reviewFailed,
  reviewFixPrompt,
  reviewNoVerdict,
  reviewPassed,
  wakeCoordinator,
  workerFinishedWake,
} from "./messages.ts"
import { formatModel, resolveModel, validateModel } from "./models.ts"
import { buildBrief } from "./prompts.ts"
import { reconcileRoot } from "./reconcile.ts"
import { SKILL_IDS, skillSmokeCheck } from "./skills.ts"
import { addAsk, appendFeed, applyEvent, applyTask, refreshPendingAsks, settleAsk, setPresence, type RootState } from "./state.ts"
import {
  abandonTask,
  activeDeveloperTasks,
  activeDevopsTasks,
  beginReview,
  canMerge,
  failTask,
  findTask,
  isTerminal,
  markMerged,
  newPlannedTask,
  newTask,
  nextTaskID,
  normalizeClaim,
  overlappingTask,
  recordVerdict,
  retryTask,
  setStalled,
} from "./tasks.ts"
import {
  createTaskWorktree,
  currentBranch,
  developerSessionPermissions,
  isClean,
  mergeToTarget,
  qaSessionPermissions,
  removeTaskWorktree,
  slugify,
  type TaskWorktree,
} from "./worktrees.ts"
import type { CrewDeps } from "./deps.ts"
import type { Roots } from "./roots.ts"
import type { ActResult } from "../rpc.ts"
import type { AgentNode, AgentState, CrewConfig, CrewEvent, CrewTask, DispatchRole, ModelRef, PendingAsk, RoleKey, RoleModel } from "./types.ts"

/**
 * Crew workflow engine: the only place that mutates a root on behalf of a tool
 * or RPC action and then persists + publishes it. Pure helpers (model
 * resolution, table formatting) are exported separately so tests and prompts
 * can use them without a live host.
 */

export const ROLE_KEYS: RoleKey[] = ["researcher", "developer", "devops", "reviewer", "qa"]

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

export interface DispatchInput {
  /** Planned task to start (from crew_plan). When set, title/brief come from the plan. */
  taskID?: string
  title?: string
  brief?: string
  role?: DispatchRole
  files?: string[]
}

export interface PlanTaskInput {
  title: string
  brief: string
  role?: DispatchRole
  files?: string[]
}

export interface PlanInput {
  heading: string
  tasks: PlanTaskInput[]
}

export interface PlanData {
  heading: string
  plans: Array<{ taskID: string; title: string; role: DispatchRole; files: string[] }>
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

export type ReviewStatus = "reviewing" | "waiting_for_worker" | "refused"

export interface ReviewResult {
  ok: boolean
  status: ReviewStatus
  content: string
  taskID?: string
  /** The reviewer session ID for a started review. */
  reviewID?: string
}

export type SessionOutcome = "succeeded" | "failed" | "interrupted"

export interface MergeData {
  merged: boolean
  commit?: string
  taskID?: string
  qa?: "agent" | "failed"
}

export interface MergeResult {
  ok: boolean
  content: string
  data?: MergeData
}

export interface RetryData {
  taskID: string
  attempt: number
  sessionID: string
  role: DispatchRole
  label: string
  branch?: string
  directory?: string
  model?: string
}

export interface RetryResult {
  ok: boolean
  content: string
  data?: RetryData
}

/** Bundled skill registration state reported in the `crew_status` smoke check. */
export interface SkillStatus {
  registered: string[]
  missing: string[]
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
  /** `crew_plan` tool: declare the heading and the ordered queued task list (replaces unstarted queued tasks). */
  plan(sessionID: string, input: unknown): Promise<ToolOutcome & { data?: PlanData }>
  /** `crew_dispatch` tool: create a task and its worker session (developer worktree or researcher). */
  dispatch(sessionID: string, input: unknown): Promise<DispatchResult>
  /** `crew_status` tool: compact text snapshot of tasks, active agents, asks, needs, models and skills (≤ 40 lines). */
  status(sessionID: string, input: unknown): Promise<ToolOutcome>
  /** Install the provider that reports bundled skill registration state for `crew_status`. */
  setSkillStatus(provider: (() => SkillStatus) | null): void
  /** `crew_review` tool: start a review round for a building developer task. */
  reviewHandler(sessionID: string, input: unknown): Promise<ReviewResult>
  /** `crew_verdict` tool: reviewer (and QA) verdict, accepted only from the task's role session. */
  verdictHandler(sessionID: string, input: unknown): Promise<ToolOutcome>
  /** `crew_merge` tool: gate on review_passed, merge into the target, remove the worktree and start QA. */
  mergeHandler(sessionID: string, input: unknown): Promise<MergeResult>
  /** `crew_retry` tool: start a new attempt for a failed or stalled task (fresh worktree, branch and worker session). */
  retryHandler(sessionID: string, input: unknown): Promise<RetryResult>
  /** `crew_abandon` tool: terminal stop for any non-terminal task. */
  abandonHandler(sessionID: string, input: unknown): Promise<ToolOutcome>
  /** A session run ended: worker finish wake, auto re-review, no-verdict failure, stalls. */
  onSessionEnd(root: RootState, sessionID: string, outcome: SessionOutcome): Promise<void>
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

  // Startup / hydrate reconcile (spec §8.9): classify active tasks whose
  // current-stage session or worktree disappeared, persist the stalled state
  // and send ONE coalesced wake listing them.
  roots.setReconciler(async (root) => {
    const now = deps.now()
    const { stalled } = await reconcileRoot(root, deps, now)
    if (stalled.length === 0) return
    await roots.persist(root)
    await roots.publish(root, false)
    const list = stalled.map((s) => `${s.taskID} (${s.reason})`).join(", ")
    const n = stalled.length
    wakes.queue(
      root.rootID,
      `Crew: ${n} ${n === 1 ? "task needs" : "tasks need"} attention after restart: ${list}. Use crew_retry or crew_abandon, or crew_status.`,
    )
  })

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
    if (role !== "all" && !ROLE_KEYS.includes(role)) return { ok: false, error: `unknown role "${String(role)}": use researcher, developer, devops, reviewer, qa or all` }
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
      return { ok: false, content: `unknown role "${roleIn}": use researcher, developer, devops, reviewer, qa or all.` }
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
        content: 'crew_model needs a role when setting a model: researcher, developer, devops, reviewer, qa or all (model "inherit" clears an override).',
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

  const refusedReview = (content: string): ReviewResult => ({ ok: false, status: "refused", content })

  /**
   * Shared review start (manual crew_review and automatic re-review after a
   * fix round): verify the worktree is clean and has commits beyond the target,
   * then move the task to reviewing, create the reviewer session in the
   * worktree and prompt it. Nothing is mutated when a validation check fails.
   */
  async function startReviewFlow(root: RootState, task: CrewTask, focus?: string): Promise<ReviewResult> {
    const wt = task.worktree
    if (!wt) return refusedReview(`${task.id} has no worktree to review.`)
    if (!task.workerSessionID) return refusedReview(`${task.id} has no worker session; it cannot be reviewed.`)

    const statusRes = await deps.git(["status", "--porcelain"], wt.directory)
    if (statusRes.code !== 0) {
      const detail = oneLine((statusRes.stderr || statusRes.stdout || "git status failed").trim(), 200)
      return refusedReview(`could not inspect the worktree for ${task.id}: ${detail}`)
    }
    const dirty = statusRes.stdout.trim().length > 0
    const countRes = await deps.git(["rev-list", "--count", `${wt.target}..HEAD`], wt.directory)
    if (countRes.code !== 0) {
      const detail = oneLine((countRes.stderr || countRes.stdout || "git rev-list failed").trim(), 200)
      return refusedReview(`could not count the commits for ${task.id}: ${detail}`)
    }
    const count = Number(countRes.stdout.trim())
    if (!Number.isFinite(count)) return refusedReview(`could not read the commit count for ${task.id}.`)
    const zeroCommits = count === 0
    if (dirty || zeroCommits) {
      const problems: string[] = []
      if (dirty) problems.push("has uncommitted changes")
      if (zeroCommits) problems.push(`has no commits on branch ${wt.branch} beyond ${wt.target}`)
      const fix = `Crew: ${task.id} is not ready for review: the worktree ${problems.join(" and ")}. Commit your work on your branch, then finish.`
      try {
        await deps.sessions.prompt(task.workerSessionID, fix)
      } catch (err) {
        return refusedReview(`could not ask the worker for ${task.id} to commit: ${errText(err)}`)
      }
      return {
        ok: true,
        status: "waiting_for_worker",
        taskID: task.id,
        content: `${task.id} is not ready for review: the worktree ${problems.join(" and ")}. Asked the worker to commit its work on its branch and finish; call crew_review again when it reports done.`,
      }
    }

    const config = await loadConfig(root)
    const coordinator = await coordinatorModelOf(root)
    const resolved = effectiveModels(root, config, coordinator).reviewer
    let model: ModelRef | null = null
    if (resolved.model) {
      const catalog = await deps.models()
      const check = validateModel(resolved.model, catalog)
      if (!check.ok) {
        return refusedReview(`cannot start a reviewer for ${task.id}: the reviewer model "${resolved.model}" is unavailable. ${check.error}`)
      }
      model = check.model
    } else {
      model = coordinator
    }
    const modelLabel = model ? formatModel(model) : "coordinator's model"

    const label = `review-${task.id.toLowerCase()}`
    const name = `@${label}`
    const round = (task.review?.round ?? 0) + 1
    const maxRounds = config.roles.reviewer.maxRounds
    let reviewer: Awaited<ReturnType<CrewDeps["sessions"]["create"]>>
    try {
      reviewer = await deps.sessions.create({
        title: name,
        agent: config.roles.reviewer.agent,
        ...(model ? { model: { ...model } } : {}),
        location: { directory: wt.directory },
        metadata: { crew: { rootID: root.rootID, taskID: task.id, role: "reviewer", parentID: root.rootID, label } },
      })
    } catch (err) {
      return refusedReview(`could not create the reviewer session for ${task.id}: ${errText(err)}`)
    }

    const now = deps.now()
    if (!beginReview(task, now)) {
      return refusedReview(`${task.id} is in stage "${task.stage}": crew_review only accepts a task in building.`)
    }
    task.reviewerSessionID = reviewer.id
    task.time.updatedAt = now
    applyEvent(
      root,
      {
        id: `review:${reviewer.id}`,
        type: "session.created",
        at: now,
        data: {
          sessionID: reviewer.id,
          ...(reviewer.parentID ? { parentID: reviewer.parentID } : {}),
          title: reviewer.title,
          agent: reviewer.agent,
          ...(reviewer.model ? { model: reviewer.model } : {}),
          metadata: reviewer.metadata,
        },
      },
      now,
    )
    const agent = root.agents.get(reviewer.id)
    if (agent) agent.worktree = { name: wt.name, branch: wt.branch, directory: wt.directory }
    applyTask(root, task)
    appendFeed(root, {
      at: now,
      sessionID: reviewer.id,
      agentName: name,
      role: "reviewer",
      kind: "status",
      text: `Review round ${round} started for ${task.id}`,
    })

    const extra = [
      "You are @crew-review for this task: load and follow `@crew-review` before starting.",
      `Review the diff against the brief in this worktree (branch \`${wt.branch}\`). Start with \`git diff ${wt.target}...HEAD\`, then read the changed files and their tests. You are read-only: never edit files.`,
      `This is review round ${round} of ${maxRounds}.`,
      focus ? `Focus from the coordinator: ${focus}` : "",
      `Finish by calling \`crew_verdict\` with {"taskID":"${task.id}","verdict":"pass"|"fail","notes":"actionable notes"}. Ending without a verdict counts as a failure; on fail the developer gets your notes as a fix request.`,
    ]
      .filter((line) => line.length > 0)
      .join("\n")
    const briefText = buildBrief(task, { branch: wt.branch, directory: wt.directory }, extra)
    try {
      await deps.sessions.prompt(reviewer.id, briefText)
    } catch (err) {
      failTask(task, `could not start the reviewer: ${errText(err)}`, now)
      applyTask(root, task)
      await roots.persist(root)
      await roots.publish(root, false)
      return refusedReview(`could not start the reviewer for ${task.id}: ${errText(err)}`)
    }
    await roots.persist(root)
    await roots.publish(root, false)
    return {
      ok: true,
      status: "reviewing",
      taskID: task.id,
      reviewID: reviewer.id,
      content: `Review round ${round} started for ${task.id}: reviewer ${name} (session ${reviewer.id}, model ${modelLabel}) is reviewing in ${wt.directory}. Wait for its crew_verdict.`,
    }
  }

  const reviewHandler: CrewEngine["reviewHandler"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return refusedReview("crew_review is the coordinator's tool: only the coordinator session can start a review.")
    }
    const taskID = str(input.taskID)
    if (!taskID) return refusedReview("crew_review needs a taskID (e.g. T-1).")
    const task = findTask(root.tasks, taskID)
    if (!task) {
      const known = root.tasks.length > 0 ? ` (known: ${root.tasks.map((t) => t.id).join(", ")})` : ""
      return refusedReview(`unknown task "${taskID}"${known}.`)
    }
    if (task.role === "researcher") {
      return refusedReview(`${task.id} is a researcher task: findings come back in the conversation and are not reviewed.`)
    }
    if (!task.worktree) return refusedReview(`${task.id} has no worktree to review.`)
    if (task.stage !== "building") {
      if (task.stage === "reviewing") return refusedReview(`${task.id} is already being reviewed — wait for the reviewer's crew_verdict.`)
      if (task.stage === "review_passed") return refusedReview(`${task.id} already passed review — call crew_merge to merge it.`)
      if (task.stage === "failed") {
        return refusedReview(`${task.id} failed (${task.failure ?? "no detail"}); call crew_retry to start a new attempt, or crew_abandon it.`)
      }
      return refusedReview(`${task.id} is in stage "${task.stage}": crew_review only accepts a task in building.`)
    }
    const workerAgent = task.workerSessionID ? root.agents.get(task.workerSessionID) : undefined
    if (workerAgent && ["thinking", "tool", "blocked", "waiting"].includes(workerAgent.state)) {
      return refusedReview(`${task.id}'s worker is still working (${workerAgent.activity}). Wait for it to finish, then call crew_review.`)
    }
    return startReviewFlow(root, task, str(input.focus))
  }

  const verdictHandler: CrewEngine["verdictHandler"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const taskID = str(input.taskID)
    if (!taskID) return { ok: false, content: "crew_verdict needs a taskID (e.g. T-1)." }
    const verdictIn = str(input.verdict)
    if (verdictIn !== "pass" && verdictIn !== "fail") {
      return { ok: false, content: 'crew_verdict needs verdict "pass" or "fail".' }
    }
    const verdict: "pass" | "fail" = verdictIn
    const notes = typeof input.notes === "string" ? input.notes.trim() : ""
    const root = await roots.hydrate(sessionID)
    const task = findTask(root.tasks, taskID)
    if (!task) {
      const known = root.tasks.length > 0 ? ` (known: ${root.tasks.map((t) => t.id).join(", ")})` : ""
      return { ok: false, content: `unknown task "${taskID}"${known}.` }
    }
    const isReviewer = sessionID === task.reviewerSessionID
    const isQa = sessionID === task.qaSessionID
    if (!isReviewer && !isQa) {
      return {
        ok: false,
        content: `crew_verdict refused: session ${sessionID} is not the current reviewer or QA session for ${taskID}; only the task's assigned reviewer or QA agent can record its verdict.`,
      }
    }
    let checks: string[] | undefined
    if (input.checks !== undefined) {
      if (!Array.isArray(input.checks) || input.checks.some((c) => typeof c !== "string")) {
        return { ok: false, content: "checks must be an array of strings (evidence paths and checks performed)." }
      }
      checks = input.checks
        .map((c) => (c as string).trim())
        .filter((c) => c.length > 0)
        .slice(0, 50)
        .map((c) => c.slice(0, 300))
    }

    if (isQa) {
      if (task.stage !== "qa_running" || !task.qa) {
        return { ok: false, content: `${taskID} is not in QA (stage ${task.stage}); no verdict recorded.` }
      }
      if (task.qa.status !== "running" || task.qa.agentVerdict) {
        return {
          ok: false,
          content: `a QA verdict is already recorded for ${taskID} (${task.qa.agentVerdict ?? task.qa.status}); only the first verdict counts.`,
        }
      }
      const now = deps.now()
      const qaName = root.agents.get(sessionID)?.name ?? `@qa-${taskID.toLowerCase()}`
      const failing = task.qa.commands.filter((c) => c.exitCode !== 0)
      if (verdict === "pass" && failing.length > 0) {
        const failedList = failing.map((c) => `${c.command} (exit ${c.exitCode ?? "unknown"})`).join(", ")
        task.qa.agentVerdict = "pass"
        if (checks !== undefined) task.qa.checks = checks
        task.qa.notes = notes
        task.qa.status = "failed"
        failTask(task, `QA commands failed (${failedList}); the QA agent's pass does not override them`, now)
        applyTask(root, task)
        appendFeed(root, { at: now, sessionID, agentName: qaName, role: "qa", kind: "gate", text: `QA failed for ${taskID}: plugin commands failed` })
        await roots.persist(root)
        await roots.publish(root, false)
        wakes.queue(root.rootID, qaFailed(task, notes))
        return {
          ok: true,
          content: `QA did not pass for ${taskID}: the plugin commands failed (${failedList}), so the agent's pass is overridden. The task failed and the coordinator has been woken.`,
        }
      }
      task.qa.agentVerdict = verdict
      if (checks !== undefined) task.qa.checks = checks
      task.qa.notes = notes
      if (verdict === "pass") {
        task.qa.status = "passed"
        task.stage = "done"
        task.health = "ok"
        task.failure = undefined
        task.stalledReason = undefined
        task.time.updatedAt = now
        applyTask(root, task)
        appendFeed(root, { at: now, sessionID, agentName: qaName, role: "qa", kind: "gate", text: `QA passed for ${taskID}` })
        await roots.persist(root)
        await roots.publish(root, false)
        wakes.queue(root.rootID, qaPassed(task))
        return {
          ok: true,
          content: `QA passed for ${taskID}: the task is done.${notes ? ` Notes: ${oneLine(notes, 200)}.` : ""}`,
        }
      }
      task.qa.status = "failed"
      failTask(task, `QA failed: ${oneLine(notes || "the QA agent reported fail", 500)}`, now)
      applyTask(root, task)
      appendFeed(root, { at: now, sessionID, agentName: qaName, role: "qa", kind: "gate", text: `QA failed for ${taskID}: ${oneLine(notes || "QA agent reported fail", 120)}` })
      await roots.persist(root)
      await roots.publish(root, false)
      wakes.queue(root.rootID, qaFailed(task, notes))
      return {
        ok: true,
        content: `QA failed for ${taskID}: ${notes || "the QA agent reported fail"}. The task failed and the coordinator has been woken with your notes.`,
      }
    }

    if (task.stage !== "reviewing" || !task.review || task.review.verdict !== "pending") {
      if (task.review && task.review.verdict !== "pending") {
        return { ok: false, content: `a reviewer verdict is already recorded for ${taskID} (${task.review.verdict}); only the first verdict counts.` }
      }
      return { ok: false, content: `${taskID} is not under review (stage ${task.stage}); no verdict recorded.` }
    }

    const config = await loadConfig(root)
    const now = deps.now()
    const outcome = recordVerdict(task, verdict, notes, now, config.roles.reviewer.maxRounds)
    if (!outcome) return { ok: false, content: `${taskID} is not under review; no verdict recorded.` }
    const round = task.review?.round ?? 1
    const reviewerName = root.agents.get(sessionID)?.name ?? `@review-${taskID.toLowerCase()}`

    if (outcome === "review_passed") {
      applyTask(root, task)
      appendFeed(root, { at: now, sessionID, agentName: reviewerName, role: "reviewer", kind: "gate", text: `Review passed for ${taskID} (round ${round})` })
      await roots.persist(root)
      await roots.publish(root, false)
      wakes.queue(root.rootID, reviewPassed(task))
      return {
        ok: true,
        content: `Review passed for ${taskID} (round ${round}). The coordinator has been told; call crew_merge to merge it.`,
      }
    }

    if (outcome === "fix_requested") {
      let promptError: string | null = null
      if (!task.workerSessionID) promptError = "the task has no worker session"
      else {
        try {
          await deps.sessions.prompt(task.workerSessionID, reviewFixPrompt(task, notes))
        } catch (err) {
          promptError = errText(err)
        }
      }
      if (promptError) {
        failTask(task, `could not send review notes to the developer: ${promptError}`, now)
        applyTask(root, task)
        appendFeed(root, { at: now, sessionID, agentName: reviewerName, role: "reviewer", kind: "gate", text: `${taskID} failed: could not send review notes` })
        await roots.persist(root)
        await roots.publish(root, false)
        wakes.queue(root.rootID, reviewFailed(task, notes))
        return {
          ok: true,
          content: `Changes requested for ${taskID}, but the developer could not be prompted (${promptError}); the task failed and the coordinator has been woken.`,
        }
      }
      applyTask(root, task)
      appendFeed(root, { at: now, sessionID, agentName: reviewerName, role: "reviewer", kind: "gate", text: `Changes requested for ${taskID} (round ${round})` })
      await roots.persist(root)
      await roots.publish(root, false)
      return {
        ok: true,
        content: `Changes requested for ${taskID} (round ${round} of ${config.roles.reviewer.maxRounds}): notes sent to the developer to fix and commit; the reviewer is re-dispatched automatically when the worker finishes.`,
      }
    }

    applyTask(root, task)
    appendFeed(root, { at: now, sessionID, agentName: reviewerName, role: "reviewer", kind: "gate", text: `Review failed for ${taskID}: ${task.failure ?? "no pass"}` })
    await roots.persist(root)
    await roots.publish(root, false)
    wakes.queue(root.rootID, reviewFailed(task, notes))
    return { ok: true, content: `Review failed for ${taskID}: ${task.failure}. The coordinator has been woken with the notes.` }
  }

  function tailOutput(output: string): string {
    const lines = String(output ?? "").replace(/\r\n/g, "\n").split("\n")
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
    const tail = lines.slice(-40).join("\n")
    return tail.length > 4000 ? tail.slice(-4000) : tail
  }

  interface QaStartResult {
    status: "agent" | "failed"
    content: string
  }

  /**
   * Run the configured QA commands in the merged checkout, then start the QA
   * agent (spec §8.3). A failing command fails the task fast without starting
   * the agent; with no commands the QA stage is agent-only.
   */
  async function startQa(root: RootState, task: CrewTask, config: CrewConfig, target: string): Promise<QaStartResult> {
    const results: { command: string; exitCode: number | null; outputTail: string }[] = []
    let failed: { command: string; exitCode: number | null; outputTail: string } | undefined
    for (const command of config.roles.qa.commands) {
      let res: { code: number | null; output: string }
      try {
        res = await deps.shell(command, root.directory)
      } catch (err) {
        res = { code: null, output: errText(err) }
      }
      const result = { command, exitCode: res.code, outputTail: tailOutput(res.output) }
      results.push(result)
      if (res.code !== 0) {
        failed = result
        break
      }
    }
    const qa: NonNullable<CrewTask["qa"]> = task.qa ?? { status: "running", commands: [], notes: "" }
    qa.commands = results
    qa.agentOnly = results.length === 0
    task.qa = qa

    if (failed) {
      const header = `QA command failed: ${failed.command} (exit ${failed.exitCode ?? "unknown"})`
      const detail = failed.outputTail ? `${header}\n${failed.outputTail}` : header
      qa.status = "failed"
      qa.notes = detail
      failTask(task, detail, deps.now())
      applyTask(root, task)
      appendFeed(root, {
        at: deps.now(),
        agentName: `@qa-${task.id.toLowerCase()}`,
        role: "qa",
        kind: "gate",
        text: `QA failed for ${task.id}: \`${failed.command}\` exited ${failed.exitCode ?? "unknown"}`,
      })
      await roots.persist(root)
      await roots.publish(root, false)
      wakes.queue(root.rootID, qaCommandsFailed(task))
      return {
        status: "failed",
        content: `${header}.${failed.outputTail ? `\nOutput tail:\n${failed.outputTail}\n` : ""}The task failed and the coordinator has been woken with the output tail. QA agent not started.`,
      }
    }

    const coordinator = await coordinatorModelOf(root)
    const resolved = effectiveModels(root, config, coordinator).qa
    let model: ModelRef | null = null
    if (resolved.model) {
      const catalog = await deps.models()
      const check = validateModel(resolved.model, catalog)
      if (!check.ok) {
        const reason = `cannot start QA for ${task.id}: the qa model "${resolved.model}" is unavailable. ${check.error}`
        qa.status = "failed"
        qa.notes = reason
        failTask(task, reason, deps.now())
        applyTask(root, task)
        appendFeed(root, { at: deps.now(), agentName: `@qa-${task.id.toLowerCase()}`, role: "qa", kind: "gate", text: `QA failed for ${task.id}: qa model unavailable` })
        await roots.persist(root)
        await roots.publish(root, false)
        wakes.queue(root.rootID, qaFailed(task))
        return { status: "failed", content: `${reason} The task failed and the coordinator has been woken.` }
      }
      model = check.model
    } else {
      model = coordinator
    }
    const modelLabel = model ? formatModel(model) : "coordinator's model"
    const commit = task.merge?.commit ?? "HEAD"
    const label = `qa-${task.id.toLowerCase()}`
    const name = `@${label}`
    const permissions = qaSessionPermissions(config.roles.qa.browser)
    let session
    try {
      session = await deps.sessions.create({
        title: `@qa ${task.id}`,
        agent: config.roles.qa.agent,
        ...(model ? { model: { ...model } } : {}),
        location: { directory: root.directory },
        metadata: { crew: { rootID: root.rootID, taskID: task.id, role: "qa", parentID: root.rootID, label } },
        ...(permissions ? { permissions } : {}),
      })
    } catch (err) {
      const reason = `could not create the QA session for ${task.id}: ${errText(err)}`
      qa.status = "failed"
      qa.notes = reason
      failTask(task, reason, deps.now())
      applyTask(root, task)
      await roots.persist(root)
      await roots.publish(root, false)
      wakes.queue(root.rootID, qaFailed(task))
      return { status: "failed", content: `${reason} The task failed and the coordinator has been woken.` }
    }

    const now = deps.now()
    task.qaSessionID = session.id
    const stat = await deps.git(["show", "--stat", "--oneline", commit], root.directory)
    const diffSummary = stat.code === 0 && stat.stdout.trim().length > 0 ? stat.stdout.trim() : `Merged commit ${commit} into ${target} (no diff stat available).`
    const commandLines =
      results.length === 0
        ? "No plugin-run commands are configured (roles.qa.commands is empty): this QA stage is agent-only, so your verdict alone decides."
        : results
            .map(
              (r) =>
                `- \`${r.command}\` — exit ${r.exitCode ?? "unknown"}\n  output tail:\n${r.outputTail
                  .split("\n")
                  .map((line) => `    ${line}`)
                  .join("\n")}`,
            )
            .join("\n")
    const browserRule = config.roles.qa.browser
      ? "Browser checks: allowed for this session. For web projects use a real browser (Playwright via shell or the configured browser tools) to exercise the changed flow, assert visible outcomes, capture screenshots/console errors/failed requests, and list the evidence paths in checks."
      : "Browser checks: disabled for this project (roles.qa.browser is false). Verify with reads, builds and tests only and do not open a browser."
    const extra = [
      "You are @crew-qa-e2e: load and follow `@crew-qa-e2e` before starting.",
      `QA runs in the merged checkout at ${root.directory} (branch \`${target}\`, commit \`${commit}\`). You are read-only: never edit files, never weaken a test to pass, and never test production.`,
      `Diff summary:\n${diffSummary}`,
      `Plugin-run QA command results (roles.qa.commands):\n${commandLines}`,
      browserRule,
      "Verify the merged behaviour end to end — do more than read: exercise the changed flow, check visible outcomes and capture evidence. Put evidence paths and checks in `checks`.",
      `Finish by calling \`crew_verdict\` with {"taskID":"${task.id}","verdict":"pass"|"fail","notes":"findings","checks":["evidence path", "..."]}. Ending without a verdict counts as a failure.`,
    ].join("\n\n")
    const briefText = buildBrief(task, null, extra)

    applyEvent(
      root,
      {
        id: `qa:${session.id}`,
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
    applyTask(root, task)
    appendFeed(root, { at: now, sessionID: session.id, agentName: name, role: "qa", kind: "status", text: `QA started for ${task.id}` })
    try {
      await deps.sessions.prompt(session.id, briefText)
    } catch (err) {
      const reason = `could not start the QA agent for ${task.id}: ${errText(err)}`
      qa.status = "failed"
      qa.notes = reason
      failTask(task, reason, now)
      applyTask(root, task)
      await roots.persist(root)
      await roots.publish(root, false)
      wakes.queue(root.rootID, qaFailed(task))
      return { status: "failed", content: `${reason} The task failed and the coordinator has been woken.` }
    }
    await roots.persist(root)
    await roots.publish(root, false)
    return {
      status: "agent",
      content: `QA started for ${task.id}: ${name} (session ${session.id}, model ${modelLabel}) is verifying the merged checkout${
        results.length === 0 ? " (agent-only: no plugin commands configured)" : ` after ${results.length} plugin command(s) passed`
      }. Wait for its crew_verdict.`,
    }
  }

  const mergeHandler: CrewEngine["mergeHandler"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return { ok: false, content: "crew_merge is the coordinator's tool: only the coordinator session can merge a task." }
    }
    const taskID = str(input.taskID)
    if (!taskID) return { ok: false, content: "crew_merge needs a taskID (e.g. T-1)." }
    const task = findTask(root.tasks, taskID)
    if (!task) {
      const known = root.tasks.length > 0 ? ` (known: ${root.tasks.map((t) => t.id).join(", ")})` : ""
      return { ok: false, content: `unknown task "${taskID}"${known}.` }
    }
    const gate = canMerge(task)
    if (!gate.ok) return { ok: false, content: `cannot merge ${task.id}: ${gate.reason}.` }
    const wt = task.worktree
    if (!wt) return { ok: false, content: `cannot merge ${task.id}: it has no worktree.` }
    if (!(await isClean(deps, wt.directory))) {
      return { ok: false, content: `cannot merge ${task.id}: the task worktree at ${wt.directory} has uncommitted changes; commit or discard them before merging.` }
    }

    const config = await loadConfig(root)
    const target = (typeof config.merge.target === "string" ? config.merge.target.trim() : "") || wt.target
    const merged = await mergeToTarget(deps, { mainDir: root.directory, branch: wt.branch, target, strategy: config.merge.strategy })
    if (!merged.ok) {
      if (merged.conflict) {
        const now = deps.now()
        failTask(task, merged.reason, now)
        applyTask(root, task)
        appendFeed(root, { at: now, agentName: "coordinator", role: "coordinator", kind: "gate", text: `Merge conflict for ${task.id}: ${merged.files.join(", ")}` })
        await roots.persist(root)
        await roots.publish(root, false)
        wakes.queue(
          root.rootID,
          `Crew: merging ${wt.branch} into ${target} conflicted for ${task.id} in ${merged.files.join(", ")}. The merge was aborted and the task failed. Call crew_retry with guidance to start a new attempt, or crew_abandon ${task.id} to stop.`,
        )
        return {
          ok: false,
          content: `cannot merge ${task.id}: ${merged.reason}. The merge was aborted, the task failed and the coordinator has been woken.`,
          data: { merged: false, taskID: task.id },
        }
      }
      return { ok: false, content: `cannot merge ${task.id}: ${merged.reason}. Nothing was changed.` }
    }

    const now = deps.now()
    const commit = merged.commit
    const rootRec = await deps.sessions.get(root.rootID)
    const projectID = rootRec?.projectID ?? deps.projectID ?? ""
    await removeTaskWorktree(deps, { name: wt.name, branch: wt.branch, directory: wt.directory, target: wt.target }, projectID)
    markMerged(task, commit, now)
    applyTask(root, task)
    appendFeed(root, { at: now, agentName: "coordinator", role: "coordinator", kind: "gate", text: `Merged ${task.id} into ${target} (${commit.slice(0, 7)})` })
    await roots.persist(root)
    await roots.publish(root, false)

    const qa = await startQa(root, task, config, target)
    return {
      ok: true,
      content: `Merged ${task.id} into ${target}: commit ${commit}. Removed the task worktree (branch ${wt.branch} kept). ${qa.content}`,
      data: { merged: true, commit, taskID: task.id, qa: qa.status },
    }
  }

  /** Session ids recorded on a task (worker, reviewer, QA), deduped, in that order. */
  function taskSessionIDs(task: CrewTask): string[] {
    return [
      ...new Set(
        [task.workerSessionID, task.reviewerSessionID, task.qaSessionID].filter(
          (sid): sid is string => typeof sid === "string" && sid.length > 0,
        ),
      ),
    ]
  }

  /** Brief for a retried attempt: the original brief + the prior failure detail + coordinator notes. */
  function buildRetryBrief(brief: string, failure: string, notes: string): string {
    const parts = [brief.trim(), "", "## Previous attempt failed", failure.trim()]
    if (notes.length > 0) parts.push("", "## Guidance from the coordinator for this attempt", notes)
    return parts.join("\n")
  }

  const retryHandler: CrewEngine["retryHandler"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return { ok: false, content: "crew_retry is the coordinator's tool: only the coordinator session can retry a task." }
    }
    const taskID = str(input.taskID)
    if (!taskID) return { ok: false, content: "crew_retry needs a taskID (e.g. T-1)." }
    const task = findTask(root.tasks, taskID)
    if (!task) {
      const known = root.tasks.length > 0 ? ` (known: ${root.tasks.map((t) => t.id).join(", ")})` : ""
      return { ok: false, content: `unknown task "${taskID}"${known}.` }
    }
    if (isTerminal(task)) {
      const why = task.stage === "done" ? "is done and cannot be retried" : "was abandoned and cannot be retried"
      return { ok: false, content: `${task.id} ${why}: done and abandoned tasks are terminal, so nothing changed.` }
    }
    if (task.stage !== "failed" && task.health !== "stalled") {
      return {
        ok: false,
        content: `${task.id} is in stage "${task.stage}" (health ${task.health}) and has not failed or stalled, so there is nothing to retry; nothing changed.`,
      }
    }
    const notes = typeof input.notes === "string" ? input.notes.trim() : ""
    const role: DispatchRole = task.role === "researcher" ? "researcher" : task.role === "devops" ? "devops" : "developer"
    const isWorktreeRole = role !== "researcher"
    const slug = slugify(task.title)
    const name = `@${slug}`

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
          content: `cannot retry ${task.id}: the ${role} model "${resolved.model}" is unavailable. ${check.error} Nothing changed.`,
        }
      }
      model = check.model
    } else {
      model = coordinator
    }
    const modelLabel = model ? formatModel(model) : "coordinator's model"

    const rootRec = await deps.sessions.get(root.rootID)
    const projectID = rootRec?.projectID ?? deps.projectID ?? ""

    // Resolve everything fallible before touching the old attempt.
    let target = ""
    if (isWorktreeRole) {
      const configured = typeof config.merge.target === "string" ? config.merge.target.trim() : ""
      target = configured || (await currentBranch(deps, root.directory)) || task.worktree?.target || ""
      if (!target) {
        return {
          ok: false,
          content: `cannot retry ${task.id}: could not determine the branch target for a fresh worktree (set merge.target in .opencode/crew.json). Nothing changed.`,
        }
      }
      if (!projectID) {
        return { ok: false, content: `cannot retry ${task.id}: the coordinator session has no project id for a worktree. Nothing changed.` }
      }
    }

    // Stop the old attempt's sessions (best effort).
    for (const sid of taskSessionIDs(task)) {
      try {
        await deps.sessions.interrupt(sid)
      } catch (err) {
        deps.log.warn(`retry: interrupt ${sid} failed: ${errText(err)}`)
      }
    }

    // Fresh worktree + branch from the current target; the old branch is deleted
    // first so the same branch name can be reused (best effort).
    let worktree: TaskWorktree | undefined
    if (isWorktreeRole) {
      const old = task.worktree
      if (old) {
        await removeTaskWorktree(deps, old, projectID)
        if (old.branch) {
          try {
            const del = await deps.git(["branch", "-D", old.branch], root.directory)
            if (del.code !== 0) {
              deps.log.warn(`retry: could not delete old branch ${old.branch}: ${oneLine((del.stderr || del.stdout || "git branch -D failed").trim(), 200)}`)
            }
          } catch (err) {
            deps.log.warn(`retry: could not delete old branch ${old.branch}: ${errText(err)}`)
          }
        }
      }
      try {
        worktree = await createTaskWorktree(deps, {
          sourceDirectory: root.directory,
          projectID,
          branchPrefix: config.worktrees.branchPrefix,
          taskID: task.id,
          slug,
          target,
        })
      } catch (err) {
        return {
          ok: false,
          content: `could not create a fresh worktree for ${task.id}: ${errText(err)}. The task was not changed (still ${task.stage === "failed" ? "failed" : "stalled"}).`,
        }
      }
    }

    const permissions = isWorktreeRole && worktree ? developerSessionPermissions() : undefined
    const workerAgent =
      role === "devops" ? config.roles.devops.agent : role === "developer" ? config.roles.developer.agent : config.roles.researcher.agent
    let session: Awaited<ReturnType<CrewDeps["sessions"]["create"]>>
    try {
      session = await deps.sessions.create({
        title: name,
        agent: workerAgent,
        ...(model ? { model: { ...model } } : {}),
        location: { directory: worktree ? worktree.directory : root.directory },
        metadata: { crew: { rootID: root.rootID, taskID: task.id, role, parentID: root.rootID, label: slug } },
        ...(permissions ? { permissions } : {}),
      })
    } catch (err) {
      if (worktree) await removeTaskWorktree(deps, worktree, projectID)
      return { ok: false, content: `could not create the ${role} session for ${task.id}: ${errText(err)}. The task was not changed.` }
    }

    const priorFailure = task.failure ?? task.stalledReason ?? "the previous attempt did not finish"
    const nextBrief = buildRetryBrief(task.brief, priorFailure, notes)
    const attemptNo = task.attempt + 1
    const extra =
      role === "developer"
        ? `You are @crew-develop: load and follow \`@crew-develop\` before starting. This is attempt ${attemptNo} of ${task.id} in a fresh worktree on branch \`${worktree!.branch}\`: the previous attempt failed and its detail is in the brief above. Work only in this worktree, commit your work on the branch, leave the worktree clean, never \`git push\`, and report what changed, what you ran and what is left when done.`
        : role === "devops"
          ? `You are @crew-devops: load and follow \`@crew-devops\` before starting. This is attempt ${attemptNo} of ${task.id} in a fresh worktree on branch \`${worktree!.branch}\`: the previous attempt failed and its detail is in the brief above. Work only in this worktree, validate locally, commit your work on the branch, leave the worktree clean, never \`git push\` or deploy, and report what changed, what you ran and what is left when done.`
          : `You are @crew-research: load and follow \`@crew-research\` before starting. This is attempt ${attemptNo} of ${task.id}: read-only investigation in the project checkout at \`${root.directory}\`. Do not edit files, create branches or commit. Return findings with file:line citations, confidence and open questions.`
    const briefText = buildBrief({ ...task, brief: nextBrief }, worktree ? { branch: worktree.branch, directory: worktree.directory } : null, extra)
    try {
      await deps.sessions.prompt(session.id, briefText)
    } catch (err) {
      if (worktree) await removeTaskWorktree(deps, worktree, projectID)
      return { ok: false, content: `could not start the retried ${role} for ${task.id}: ${errText(err)}. The task was not changed.` }
    }

    const now = deps.now()
    if (!retryTask(task, now)) {
      if (worktree) await removeTaskWorktree(deps, worktree, projectID)
      return { ok: false, content: `${task.id} changed state while retrying (stage ${task.stage}); nothing was changed.` }
    }
    task.brief = nextBrief
    task.workerSessionID = session.id
    task.worktree = worktree ? { ...worktree } : undefined
    if (model) task.model = { ...model }
    else task.model = undefined

    applyEvent(
      root,
      {
        id: `retry:${session.id}`,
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
    if (worker && worktree) worker.worktree = { name: worktree.name, branch: worktree.branch, directory: worktree.directory }
    applyTask(root, task)
    appendFeed(root, {
      at: now,
      sessionID: session.id,
      agentName: name,
      role,
      kind: "status",
      text: `Retry attempt ${task.attempt} started for ${task.id}: ${name}`,
    })
    await roots.persist(root)
    await roots.publish(root, false)

    if (worktree) {
      wakes.queue(
        root.rootID,
        `Crew: ${task.id} is on attempt ${task.attempt} — ${name} was re-dispatched to a fresh worktree on branch ${worktree.branch} (session ${session.id}, model ${modelLabel}). Wait for the worker to finish, then call crew_review.`,
      )
      return {
        ok: true,
        content: `Retrying ${task.id}: attempt ${task.attempt} started — ${name} (session ${session.id}, model ${modelLabel}) in fresh worktree ${worktree.directory} on branch ${worktree.branch}. It has the previous failure and your notes in its brief. Call crew_review when it reports done.`,
        data: {
          taskID: task.id,
          attempt: task.attempt,
          sessionID: session.id,
          role,
          label: slug,
          branch: worktree.branch,
          directory: worktree.directory,
          model: model ? formatModel(model) : modelLabel,
        },
      }
    }
    wakes.queue(
      root.rootID,
      `Crew: ${task.id} is on attempt ${task.attempt} — ${name} (researcher, session ${session.id}, model ${modelLabel}) was re-dispatched in ${root.directory}. Wait for the findings; no review is needed for a researcher.`,
    )
    return {
      ok: true,
      content: `Retrying ${task.id}: attempt ${task.attempt} started — researcher ${name} (session ${session.id}, model ${modelLabel}) in ${root.directory}. It has the previous failure and your notes in its brief.`,
      data: {
        taskID: task.id,
        attempt: task.attempt,
        sessionID: session.id,
        role,
        label: slug,
        directory: root.directory,
        model: model ? formatModel(model) : modelLabel,
      },
    }
  }

  const abandonHandler: CrewEngine["abandonHandler"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return { ok: false, content: "crew_abandon is the coordinator's tool: only the coordinator session can abandon a task." }
    }
    const taskID = str(input.taskID)
    if (!taskID) return { ok: false, content: "crew_abandon needs a taskID (e.g. T-1)." }
    const task = findTask(root.tasks, taskID)
    if (!task) {
      const known = root.tasks.length > 0 ? ` (known: ${root.tasks.map((t) => t.id).join(", ")})` : ""
      return { ok: false, content: `unknown task "${taskID}"${known}.` }
    }
    if (task.stage === "done") {
      return { ok: false, content: `${task.id} is done and cannot be abandoned; done and abandoned tasks are terminal. Nothing changed.` }
    }
    if (task.stage === "abandoned") {
      return { ok: false, content: `${task.id} is already abandoned; nothing changed.` }
    }
    const reason = typeof input.reason === "string" ? input.reason.trim() : ""
    const rootRec = await deps.sessions.get(root.rootID)
    const projectID = rootRec?.projectID ?? deps.projectID ?? ""

    const ids = taskSessionIDs(task)
    for (const sid of ids) {
      try {
        await deps.sessions.interrupt(sid)
      } catch (err) {
        deps.log.warn(`abandon: interrupt ${sid} failed: ${errText(err)}`)
      }
    }
    const wt = task.worktree
    if (wt) await removeTaskWorktree(deps, wt, projectID)

    const now = deps.now()
    if (!abandonTask(task, now)) {
      return { ok: false, content: `${task.id} is already ${task.stage}; nothing changed.` }
    }
    applyTask(root, task)
    appendFeed(root, {
      at: now,
      agentName: "coordinator",
      role: "coordinator",
      kind: "gate",
      text: `Abandoned ${task.id}${reason ? `: ${oneLine(reason, 160)}` : ""}`,
    })
    await roots.persist(root)
    await roots.publish(root, false)
    return {
      ok: true,
      content: `Abandoned ${task.id} (${task.title})${reason ? `: ${oneLine(reason, 160)}` : ""}. Interrupted ${ids.length} session(s)${wt ? `, removed worktree ${wt.directory} (branch ${wt.branch} kept)` : ""}. ${task.id} is terminal.`,
    }
  }

  const onSessionEnd: CrewEngine["onSessionEnd"] = async (root, sessionID, outcome) => {
    const task = root.tasks.find((t) => t.workerSessionID === sessionID || t.reviewerSessionID === sessionID || t.qaSessionID === sessionID)
    if (!task || isTerminal(task)) return
    const isWorker = task.workerSessionID === sessionID
    const isReviewer = task.reviewerSessionID === sessionID
    const isQa = task.qaSessionID === sessionID
    const actor = isWorker
      ? task.role === "researcher"
        ? "researcher"
        : task.role === "devops"
          ? "devops"
          : "developer"
      : isReviewer
        ? "reviewer"
        : "qa"
    const now = deps.now()

    if (outcome !== "succeeded") {
      const active =
        (isWorker && task.stage === "building") ||
        (isReviewer && task.stage === "reviewing") ||
        (isQa && (task.stage === "qa_running" || task.stage === "merging"))
      if (!active || task.health === "stalled") return
      setStalled(task, `${actor} run ${outcome === "failed" ? "failed" : "was interrupted"}`)
      task.time.updatedAt = now
      applyTask(root, task)
      await roots.persist(root)
      await roots.publish(root, false)
      const detail = oneLine(root.agents.get(sessionID)?.activity ?? "", 120) || task.stalledReason
      wakes.queue(
        root.rootID,
        `Crew: ${task.id}'s ${actor} run ended (${outcome}): ${detail}. The task is now stalled; call crew_retry with guidance to start a new attempt, or crew_abandon ${task.id} to stop.`,
      )
      return
    }

    if (isWorker) {
      if (task.stage !== "building") return
      const agentName = root.agents.get(sessionID)?.name
      if (task.role === "researcher") {
        wakes.queue(root.rootID, researcherFinishedWake(task, agentName))
        return
      }
      const reReview = task.review?.verdict === "fail" || (task.review?.round ?? 0) > 0
      if (reReview) {
        // The fix round is done: start the next review round automatically.
        const res = await startReviewFlow(root, task)
        if (!res.ok) {
          wakes.queue(root.rootID, `Crew: could not start the re-review for ${task.id}: ${oneLine(res.content, 240)} Call crew_review to start it when ready.`)
        }
        return
      }
      wakes.queue(root.rootID, workerFinishedWake(task, agentName))
      return
    }

    if (isReviewer) {
      if (task.stage !== "reviewing") return
      if (task.review?.verdict && task.review.verdict !== "pending") return
      failTask(task, "reviewer finished without a verdict", now)
      applyTask(root, task)
      appendFeed(root, {
        at: now,
        sessionID,
        agentName: root.agents.get(sessionID)?.name ?? `@review-${task.id.toLowerCase()}`,
        role: "reviewer",
        kind: "gate",
        text: `${task.id} failed: reviewer finished without a verdict`,
      })
      await roots.persist(root)
      await roots.publish(root, false)
      wakes.queue(root.rootID, reviewNoVerdict(task))
      return
    }

    if (isQa) {
      if (task.stage !== "qa_running" || !task.qa || task.qa.status !== "running" || task.qa.agentVerdict) return
      task.qa.status = "failed"
      failTask(task, "QA agent finished without a verdict", now)
      applyTask(root, task)
      appendFeed(root, {
        at: now,
        sessionID,
        agentName: root.agents.get(sessionID)?.name ?? `@qa-${task.id.toLowerCase()}`,
        role: "qa",
        kind: "gate",
        text: `${task.id} failed: QA agent finished without a verdict`,
      })
      await roots.persist(root)
      await roots.publish(root, false)
      wakes.queue(root.rootID, qaNoVerdict(task))
    }
  }

  const plan: CrewEngine["plan"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return { ok: false, content: "crew_plan is the coordinator's tool: only the coordinator session can declare the plan." }
    }
    const heading = typeof input.heading === "string" ? oneLine(input.heading.trim(), 200) : ""
    if (!heading) {
      return { ok: false, content: 'crew_plan needs a non-empty heading: one sentence saying what you will do (e.g. "I\'ll fix the login retry and add tests.").' }
    }
    if (!Array.isArray(input.tasks) || input.tasks.length === 0) {
      return { ok: false, content: "crew_plan needs a non-empty tasks array: one entry per task, in the order you intend to dispatch them." }
    }
    if (input.tasks.length > 40) {
      return { ok: false, content: "crew_plan accepts at most 40 tasks; split a larger plan into stages." }
    }
    const parsed: PlanTaskInput[] = []
    for (let i = 0; i < input.tasks.length; i++) {
      const raw = input.tasks[i]
      if (!isObj(raw)) return { ok: false, content: `tasks[${i}] must be an object with title, brief, optional role and files.` }
      const title = typeof raw.title === "string" ? oneLine(raw.title.trim(), 120) : ""
      if (!title) return { ok: false, content: `tasks[${i}] needs a non-empty title (one short line).` }
      const brief = typeof raw.brief === "string" ? raw.brief.trim() : ""
      if (!brief) return { ok: false, content: `tasks[${i}] ("${title}") needs a non-empty brief.` }
      const roleIn = typeof raw.role === "string" && raw.role.trim().length > 0 ? raw.role.trim() : "developer"
      if (roleIn !== "developer" && roleIn !== "devops" && roleIn !== "researcher") {
        return { ok: false, content: `tasks[${i}] has unknown role "${roleIn}": use developer, devops or researcher.` }
      }
      const files: string[] = []
      if (raw.files !== undefined) {
        if (!Array.isArray(raw.files)) return { ok: false, content: `tasks[${i}].files must be an array of path strings.` }
        const seen = new Set<string>()
        for (const f of raw.files) {
          if (typeof f !== "string") return { ok: false, content: `tasks[${i}].files must contain only path strings.` }
          const n = normalizeClaim(f)
          if (!n || seen.has(n)) continue
          seen.add(n)
          files.push(n)
        }
      }
      parsed.push({ title, brief, role: roleIn as DispatchRole, files })
    }

    const now = deps.now()
    // Replace only the not-yet-started queued tasks; started and terminal tasks stay.
    // Numbering continues after the highest id ever used (including the replaced queue).
    const kept = root.tasks.filter((t) => t.stage !== "queued")
    const planned: CrewTask[] = []
    let nextId = nextTaskID(root.tasks)
    for (const p of parsed) {
      const task = newPlannedTask({
        id: nextId,
        rootID: root.rootID,
        title: p.title,
        brief: p.brief,
        files: p.files ?? [],
        role: p.role,
        now,
      })
      planned.push(task)
      const n = /^T-(\d+)$/.exec(nextId)
      nextId = `T-${(n ? Number(n[1]) : 0) + 1}`
    }
    root.tasks = [...kept, ...planned]
    root.planHeading = heading
    root.version += 1
    await roots.persist(root)
    await roots.publish(root, false)
    const ids = planned.map((t) => t.id)
    const data: PlanData = {
      heading,
      plans: planned.map((t) => ({ taskID: t.id, title: t.title, role: t.role ?? "developer", files: [...t.files] })),
    }
    return {
      ok: true,
      content: `Plan saved: ${heading}\nQueued ${planned.length} task${planned.length === 1 ? "" : "s"}: ${ids.join(", ")}. Start each with crew_dispatch({ taskID }).`,
      data,
    }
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
    const plannedID = str(input.taskID)
    let planned: CrewTask | undefined
    if (plannedID) {
      planned = findTask(root.tasks, plannedID)
      if (!planned) {
        const known = root.tasks.length > 0 ? ` (known: ${root.tasks.map((t) => t.id).join(", ")})` : ""
        return { ok: false, content: `unknown task "${plannedID}"${known}.` }
      }
      if (planned.stage !== "queued") {
        return {
          ok: false,
          content: `${planned.id} is already ${planned.stage}; crew_dispatch({ taskID }) only starts planned queued tasks. Dispatch new work with title and brief, or omit taskID.`,
        }
      }
    }
    const title = planned ? planned.title : typeof input.title === "string" ? input.title.trim() : ""
    if (!title) {
      return {
        ok: false,
        content: "crew_dispatch needs a non-empty title (or taskID of a planned task): one short line naming the task.",
      }
    }
    const brief = planned ? planned.brief : typeof input.brief === "string" ? input.brief.trim() : ""
    if (!brief) {
      return { ok: false, content: "crew_dispatch needs a non-empty brief: what to build or investigate, constraints and how done is checked." }
    }
    const roleIn =
      typeof input.role === "string" && input.role.trim().length > 0
        ? input.role.trim()
        : planned?.role ?? "developer"
    if (roleIn !== "developer" && roleIn !== "devops" && roleIn !== "researcher") {
      return {
        ok: false,
        content: `unknown role "${roleIn}": use "developer" (default, own worktree), "devops" (own worktree, CI/CD and infrastructure) or "researcher" (read-only, main checkout).`,
      }
    }
    const role: DispatchRole = roleIn
    const isWorktreeRole = role !== "researcher"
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
    } else if (planned) {
      for (const f of planned.files) {
        const n = normalizeClaim(f)
        if (n && !files.includes(n)) files.push(n)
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

    if (isWorktreeRole) {
      const maxParallel = role === "devops" ? config.roles.devops.maxParallel : config.roles.developer.maxParallel
      const active = role === "devops" ? activeDevopsTasks(root.tasks) : activeDeveloperTasks(root.tasks)
      if (active.length >= maxParallel) {
        return {
          ok: false,
          content: `${role} limit reached (maxParallel ${maxParallel}): ${active.length} active ${role} tasks (${active.map((t) => t.id).join(", ")}). Wait for one to land or raise roles.${role}.maxParallel in .opencode/crew.json.`,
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

    const taskID = planned ? planned.id : nextTaskID(root.tasks)
    const slug = slugify(title)
    const name = `@${slug}`
    const rootRec = await deps.sessions.get(root.rootID)
    const projectID = rootRec?.projectID ?? deps.projectID ?? ""

    let worktree: TaskWorktree | undefined
    if (isWorktreeRole) {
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

    const permissions = isWorktreeRole && worktree ? developerSessionPermissions() : undefined
    const workerAgent =
      role === "devops" ? config.roles.devops.agent : role === "developer" ? config.roles.developer.agent : config.roles.researcher.agent
    let session
    try {
      session = await deps.sessions.create({
        title: name,
        agent: workerAgent,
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
    const task: CrewTask = planned ?? newTask({ id: taskID, rootID: root.rootID, title, brief, files, role, now })
    if (planned) {
      // A planned task leaves the queue: keep its identity and attempt history.
      task.stage = "building"
      task.health = "ok"
      task.title = title
      task.brief = brief
      task.role = role
      task.files = [...files]
      task.stalledReason = undefined
      task.failure = undefined
      task.time.updatedAt = now
    }
    task.workerSessionID = session.id
    if (model) task.model = { ...model }
    if (worktree) task.worktree = { ...worktree }

    const extra =
      role === "developer"
        ? `You are @crew-develop: load and follow \`@crew-develop\` before starting. Work only in this worktree on branch \`${worktree!.branch}\`. Commit your work on the branch, leave the worktree clean, never \`git push\`, and report what changed, what you ran and what is left when done.`
        : role === "devops"
          ? `You are @crew-devops: load and follow \`@crew-devops\` before starting. Work only in this worktree on branch \`${worktree!.branch}\`. Validate locally, commit your work on the branch, leave the worktree clean, never \`git push\` or deploy, and report what changed, what you ran and what is left when done.`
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
    appendFeed(root, { at: now, sessionID: session.id, agentName: name, role, kind: "status", text: `Dispatched ${taskID}: ${title}` })
    await roots.persist(root)
    await roots.publish(root, false)

    const content = worktree
      ? `Dispatched ${taskID} to ${role} (${workerAgent}) - session ${session.id}, branch ${worktree.branch}, worktree ${worktree.directory}, model ${modelLabel}. Call crew_review when the worker reports done.`
      : `Dispatched ${taskID} to ${role} (${workerAgent}) - session ${session.id}, in ${root.directory}, model ${modelLabel}. The researcher reports findings and has no worktree.`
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

  const ACTIVE_STATES: ReadonlySet<AgentState> = new Set<AgentState>(["thinking", "tool", "waiting", "blocked"])
  let skillStatusProvider: (() => SkillStatus) | null = null
  const setSkillStatus: CrewEngine["setSkillStatus"] = (provider) => {
    skillStatusProvider = provider
  }

  const agentStateText = (a: AgentNode): string => `${a.state}${a.activity ? `: ${a.activity}` : ""}`

  function taskStatusLine(t: CrewTask, root: RootState): string {
    const workerAgent = t.workerSessionID ? root.agents.get(t.workerSessionID) : undefined
    const worker = workerAgent
      ? `${workerAgent.name} (${agentStateText(workerAgent)})`
      : t.workerSessionID
        ? `${t.workerSessionID} (not in tree)`
        : "—"
    const review = t.review ? `${t.review.verdict} (round ${t.review.round})` : "—"
    const merge = t.merge ? (t.merge.commit ? t.merge.commit.slice(0, 7) : "merged") : "—"
    const qa = t.qa
      ? `${t.qa.status}${t.qa.agentOnly ? " (agent-only)" : ""}${t.qa.agentVerdict ? `, agent ${t.qa.agentVerdict}` : ""}`
      : "—"
    const attempt = t.attempt > 1 ? `, attempt ${t.attempt}` : ""
    const stalled = t.health === "stalled" && t.stalledReason ? ` (${t.stalledReason})` : ""
    const failure = t.failure ? `; failure: ${oneLine(t.failure, 180)}` : ""
    return `- ${t.id} ${t.title}: ${t.stage}, health ${t.health}${attempt}${stalled}; worker ${worker}; review ${review}; merge ${merge}; QA ${qa}${failure}`
  }

  /**
   * `crew_status`: a compact text picture for the coordinator, capped at 40
   * lines. It never mutates state; every section elides with a count so the
   * budget holds for any crew size.
   */
  const status: CrewEngine["status"] = async (sessionID, rawInput) => {
    const input = isObj(rawInput) ? rawInput : {}
    const root = await roots.hydrate(sessionID)
    if (sessionID !== root.rootID) {
      return { ok: false, content: "crew_status is the coordinator's tool: only the coordinator session can read the crew status." }
    }
    const taskID = str(input.taskID)
    let tasks = root.tasks
    if (taskID) {
      const task = findTask(root.tasks, taskID)
      if (!task) {
        const known = root.tasks.length > 0 ? ` (known: ${root.tasks.map((t) => t.id).join(", ")})` : ""
        return { ok: false, content: `unknown task "${taskID}"${known}.` }
      }
      tasks = [task]
    }

    const lines: string[] = [`Crew status: ${root.title}`]
    if (root.planHeading) lines.push(`Plan: ${root.planHeading}`)
    if (root.persistError) lines.push(`State not saved: ${oneLine(root.persistError, 120)}`)

    // Tasks: one compact line each, capped at 10 (+ elision line).
    lines.push(`Tasks (${tasks.length}):`)
    const MAX_TASKS = 10
    if (tasks.length === 0) {
      lines.push("- none yet (crew_dispatch starts one)")
    } else {
      for (const t of tasks.slice(0, MAX_TASKS)) lines.push(taskStatusLine(t, root))
      if (tasks.length > MAX_TASKS) {
        lines.push(`- … and ${tasks.length - MAX_TASKS} more task(s); pass taskID to focus one`)
      }
    }

    // Active agents: whoever is thinking, in a tool, waiting or blocked.
    const active = [...root.agents.values()].filter((a) => ACTIVE_STATES.has(a.state))
    lines.push(`Active agents (${active.length}):`)
    const MAX_AGENTS = 5
    for (const a of active.slice(0, MAX_AGENTS)) {
      const who = `${a.name} ${a.role}${a.taskID ? ` [${a.taskID}]` : ""}`
      lines.push(`- ${who}: ${a.state} — ${a.activity || "…"}`)
    }
    if (active.length > MAX_AGENTS) lines.push(`- … and ${active.length - MAX_AGENTS} more active agent(s)`)

    // Worker asks waiting on the coordinator (never Needs you items).
    const asks = root.asks.filter((a) => !a.escalated)
    lines.push(`Asks waiting on you (${asks.length}):`)
    const MAX_ASKS = 5
    for (const a of asks.slice(0, MAX_ASKS)) {
      lines.push(`- ${a.id} from ${a.agentName}${a.taskID ? ` [${a.taskID}]` : ""}: ${a.title}`)
    }
    if (asks.length > MAX_ASKS) lines.push(`- … and ${asks.length - MAX_ASKS} more ask(s)`)

    // Human-facing Needs you count and titles.
    lines.push(`Needs you: ${root.needs.length}`)
    const MAX_NEEDS = 4
    for (const n of root.needs.slice(0, MAX_NEEDS)) lines.push(`- ${n.title}`)
    if (root.needs.length > MAX_NEEDS) lines.push(`- … and ${root.needs.length - MAX_NEEDS} more item(s)`)

    // Effective models and the bundled-skill smoke check.
    const config = await loadConfig(root)
    const table = effectiveModels(root, config, await coordinatorModelOf(root))
    lines.push("Models:")
    for (const line of formatModelsTable(table).split("\n")) lines.push(line)
    const skills = skillStatusProvider ? skillStatusProvider() : { registered: [], missing: [...SKILL_IDS] }
    lines.push(skillSmokeCheck(skills.registered).line)

    // Final guard: never exceed the 40-line budget, whatever the inputs.
    if (lines.length > 40) {
      lines.length = 39
      lines.push("- … status truncated (use taskID to focus one task)")
    }
    return { ok: true, content: lines.join("\n") }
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
    plan,
    dispatch,
    status,
    setSkillStatus,
    reviewHandler,
    verdictHandler,
    mergeHandler,
    retryHandler,
    abandonHandler,
    onSessionEnd,
    wake,
    flushWakes: (rootID) => wakes.flush(rootID),
    dispose: () => wakes.dispose(),
  }
}
