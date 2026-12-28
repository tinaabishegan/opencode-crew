import { oneLine } from "./describe.ts"
import { addNeed, appendFeed, refreshPendingAsks, removeNeed, settleAsk, type RootState } from "./state.ts"
import type { CrewDeps } from "./deps.ts"
import type { CrewEvent, Need } from "./types.ts"

/**
 * Coordinator → human escalations (spec §8.8): `crew_escalate` blocks until
 * the human answers. The Needs-you item is human-facing; an escalation of a
 * worker's permission request or question keeps the worker's ask pending
 * (escalated) and resolves with the decision ("allow"/"deny") or the answer
 * text. First answer wins — the panel act branch, the mirrored form reply and
 * the worker's own settlement all funnel through `answer`/`event`.
 */

export const DISMISSED_ANSWER = "(dismissed)"
export const CANCELLED_ANSWER = "(cancelled)"

export interface EscalationInput {
  title: string
  detail?: string
  requestID?: string
  formID?: string
  options?: string[]
}

export interface EscalationHooks {
  /** Called after the root changed (Need added/removed); the engine persists + publishes. */
  onChange?(root: RootState, needsChanged: boolean): void | Promise<void>
}

export interface PendingEscalationInfo {
  escalationID: string
  rootID: string
  /** Session the human opens: the worker for a worker ask, the coordinator otherwise. */
  sessionID: string
  title: string
  kind: "escalation" | "permission"
  requestID?: string
  formID?: string
  askID?: string
  mirrorFormID?: string
  options?: string[]
}

export interface Escalations {
  create(root: RootState, input: EscalationInput, sessionID: string, signal?: AbortSignal): Promise<{ answer: string }>
  answer(root: RootState, escalationID: string, answer: string, opts?: { host?: boolean }): Promise<boolean>
  cancel(root: RootState, escalationID: string): Promise<void>
  pending(rootID?: string): number
  has(escalationID: string): boolean
  get(escalationID: string): PendingEscalationInfo | undefined
  /** Feed host events into waiting escalations (mirrored/worker form replies, permission replies). */
  onEvent(root: RootState, ev: CrewEvent): Promise<void>
}

interface WaitingEscalation extends PendingEscalationInfo {
  coordSessionID: string
  agentName: string
  needID: string
  settled: boolean
  signal?: AbortSignal
  abortHandler?: () => void
  resolve(answer: string): void
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined)

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Pull a plain answer string out of a form reply value. */
function answerText(v: unknown): string {
  if (typeof v === "string") return v.trim()
  if (typeof v === "number" || typeof v === "boolean") return String(v)
  if (isObj(v)) {
    const direct = str(v.answer) ?? str(v.value)
    if (direct) return direct
    try {
      return JSON.stringify(v)
    } catch {
      return ""
    }
  }
  return ""
}

export function createEscalations(deps: CrewDeps, hooks: EscalationHooks = {}): Escalations {
  const waiting = new Map<string, WaitingEscalation>()
  let seq = 0

  const notify = async (root: RootState, needsChanged: boolean): Promise<void> => {
    if (!hooks.onChange) return
    try {
      await hooks.onChange(root, needsChanged)
    } catch (err) {
      deps.log.warn(`escalation change hook failed: ${errorText(err)}`)
    }
  }

  /** Put an escalated worker ask back in the coordinator's queue (dismiss, cancel or free-text answer). */
  function revertAsk(root: RootState, askID: string | undefined): void {
    if (!askID) return
    const ask = root.asks.find((a) => a.id === askID)
    if (!ask || !ask.escalated) return
    ask.escalated = false
    const worker = root.agents.get(ask.sessionID)
    if (worker) {
      worker.waitingOn = "coordinator"
      worker.state = "blocked"
      worker.activity = `Waiting for the coordinator: ${oneLine(ask.title, 80)}`
      worker.time.updatedAt = deps.now()
    }
  }

  /**
   * Shared settlement used by panel answers, dismiss, aborts and host events.
   * Only a host settlement (the worker's own permission/form was answered, or
   * the panel Allow/Deny replied to it) clears the worker ask; a dismissed,
   * cancelled or free-text answer hands the ask back to the coordinator.
   */
  async function settle(
    root: RootState,
    p: WaitingEscalation,
    rawAnswer: string,
    opts: { host?: boolean } = {},
  ): Promise<boolean> {
    if (p.settled) return false
    p.settled = true
    waiting.delete(p.escalationID)
    if (p.signal && p.abortHandler) {
      try {
        p.signal.removeEventListener("abort", p.abortHandler)
      } catch {
        // ignore
      }
    }
    const answer = rawAnswer == null ? "" : String(rawAnswer)
    const now = deps.now()
    removeNeed(root, p.needID)
    if (p.askID && root.asks.some((a) => a.id === p.askID)) {
      if (opts.host) settleAsk(root, p.askID, now)
      else revertAsk(root, p.askID)
    }
    refreshPendingAsks(root)
    const verb = answer === DISMISSED_ANSWER ? "Dismissed" : answer === CANCELLED_ANSWER ? "Cancelled" : "Answered"
    appendFeed(root, {
      at: now,
      sessionID: p.sessionID,
      agentName: p.agentName,
      role: "coordinator",
      kind: "escalation",
      text: `${verb}: ${oneLine(p.title, 80)}${verb === "Answered" ? ` → ${oneLine(answer, 80)}` : ""}`,
    })
    p.resolve(answer)
    await notify(root, true)
    return true
  }

  async function create(root: RootState, input: EscalationInput, sessionID: string, signal?: AbortSignal): Promise<{ answer: string }> {
    const title = String(input?.title ?? "").trim()
    if (!title) throw new Error("an escalation needs a non-empty title")
    if (signal?.aborted) return { answer: CANCELLED_ANSWER }
    const detail = typeof input.detail === "string" && input.detail.trim().length > 0 ? input.detail.trim() : undefined
    const requestID = str(input.requestID)
    const formID = str(input.formID)
    const options = Array.isArray(input.options)
      ? input.options
          .filter((o): o is string => typeof o === "string")
          .map((o) => o.trim())
          .filter((o) => o.length > 0)
          .slice(0, 6)
      : []
    const ask = requestID
      ? root.asks.find((a) => a.requestID === requestID)
      : formID
        ? root.asks.find((a) => a.formID === formID)
        : undefined

    seq += 1
    const escalationID = `esc_${seq}_${Date.now().toString(36)}`

    // No options: mirror the question as a form on the coordinator's session so
    // the human can answer free text in chat too.
    let mirrorFormID: string | undefined
    if (options.length === 0) {
      let form: { id?: string } | null = null
      try {
        form = await deps.sessions.forms.create({
          sessionID,
          title,
          fields: [{ key: "answer", type: "string", required: true }],
          metadata: { crew: { escalationID, rootID: root.rootID } },
        })
      } catch (err) {
        throw new Error(`could not create the question form: ${errorText(err)}`)
      }
      mirrorFormID = typeof form?.id === "string" && form.id.length > 0 ? form.id : undefined
    }
    if (signal?.aborted) return { answer: CANCELLED_ANSWER }

    const coordName = root.agents.get(root.rootID)?.name ?? "coordinator"
    const kind: WaitingEscalation["kind"] = requestID ? "permission" : "escalation"
    const needID = `need:esc:${escalationID}`
    const needSessionID = ask ? ask.sessionID : sessionID
    const agentName = ask ? ask.agentName : coordName
    const need: Need = {
      id: needID,
      kind,
      rootID: root.rootID,
      sessionID: needSessionID,
      agentName,
      title,
      ...(detail ? { detail } : {}),
      ...(requestID ? { requestID } : {}),
      ...(ask ? { askID: ask.id } : {}),
      ...(options.length > 0 ? { options } : {}),
      escalationID,
      createdAt: deps.now(),
    }

    let resolveFn: (answer: string) => void = () => {}
    const promise = new Promise<{ answer: string }>((resolve) => {
      resolveFn = (answer: string) => resolve({ answer })
    })
    const pending: WaitingEscalation = {
      escalationID,
      rootID: root.rootID,
      sessionID: needSessionID,
      coordSessionID: sessionID,
      agentName,
      title,
      kind,
      needID,
      ...(options.length > 0 ? { options } : {}),
      ...(requestID ? { requestID } : {}),
      ...(formID ? { formID } : {}),
      ...(ask ? { askID: ask.id } : {}),
      ...(mirrorFormID ? { mirrorFormID } : {}),
      settled: false,
      resolve: resolveFn,
    }

    if (signal) {
      const onAbort = () => {
        if (pending.settled) return
        void settle(root, pending, CANCELLED_ANSWER)
      }
      pending.signal = signal
      pending.abortHandler = onAbort
      signal.addEventListener("abort", onAbort, { once: true })
    }
    waiting.set(escalationID, pending)

    if (ask && !ask.escalated) {
      ask.escalated = true
      const worker = root.agents.get(ask.sessionID)
      if (worker) {
        worker.waitingOn = "user"
        worker.state = "blocked"
        worker.activity = `Waiting for you: ${oneLine(title, 80)}`
        worker.time.updatedAt = deps.now()
      }
      refreshPendingAsks(root)
      root.version += 1
    }
    addNeed(root, need)
    appendFeed(root, {
      at: deps.now(),
      sessionID: needSessionID,
      agentName,
      role: "coordinator",
      kind: "escalation",
      text: `Needs you: ${oneLine(title, 100)}`,
    })
    await notify(root, true)
    return promise
  }

  async function answer(
    root: RootState,
    escalationID: string,
    rawAnswer: string,
    opts: { host?: boolean } = {},
  ): Promise<boolean> {
    const p = waiting.get(escalationID)
    if (!p || p.settled || p.rootID !== root.rootID) return false
    return settle(root, p, rawAnswer, opts)
  }

  async function cancel(root: RootState, escalationID: string): Promise<void> {
    const p = waiting.get(escalationID)
    if (!p || p.settled || p.rootID !== root.rootID) return
    await settle(root, p, DISMISSED_ANSWER)
  }

  function pending(rootID?: string): number {
    let n = 0
    for (const p of waiting.values()) {
      if (p.settled) continue
      if (rootID !== undefined && p.rootID !== rootID) continue
      n += 1
    }
    return n
  }

  return {
    create,
    answer,
    cancel,
    pending,
    has: (escalationID) => waiting.has(escalationID),
    get(escalationID) {
      const p = waiting.get(escalationID)
      if (!p) return undefined
      return {
        escalationID: p.escalationID,
        rootID: p.rootID,
        sessionID: p.sessionID,
        title: p.title,
        kind: p.kind,
        ...(p.requestID ? { requestID: p.requestID } : {}),
        ...(p.formID ? { formID: p.formID } : {}),
        ...(p.askID ? { askID: p.askID } : {}),
        ...(p.mirrorFormID ? { mirrorFormID: p.mirrorFormID } : {}),
        ...(p.options ? { options: [...p.options] } : {}),
      }
    },

    async onEvent(root: RootState, ev: CrewEvent): Promise<void> {
      if (!ev || typeof ev.type !== "string") return
      const d = isObj(ev.data) ? ev.data : {}
      if (ev.type === "permission.replied") {
        const requestID = str(d.requestID) ?? str(d.requestId) ?? str(d.id)
        if (!requestID) return
        const reply = str(d.reply) ?? str(d.decision)
        const verdict = reply === "reject" ? "deny" : "allow"
        for (const p of [...waiting.values()]) {
          if (p.rootID === root.rootID && p.requestID === requestID) await settle(root, p, verdict, { host: true })
        }
        return
      }
      if (ev.type === "form.replied" || ev.type === "form.cancelled") {
        const formObj = isObj(d.form) ? d.form : null
        const formID = str(d.formID) ?? str(d.formId) ?? str(d.id) ?? (formObj ? str(formObj.id) : undefined)
        if (!formID) return
        const text = ev.type === "form.cancelled" ? CANCELLED_ANSWER : answerText(d.answer) || "(answered)"
        for (const p of [...waiting.values()]) {
          if (p.rootID !== root.rootID) continue
          if (p.mirrorFormID === formID || p.formID === formID) {
            // The worker's own form reply is a host settlement; the mirrored coordinator form is not.
            await settle(root, p, text, { host: p.formID === formID })
          }
        }
      }
    },
  }
}
