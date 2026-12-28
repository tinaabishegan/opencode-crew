import { applyEvent, type RootState } from "./state.ts"
import { askFromForm, askFromPermission } from "./asks.ts"
import type { CrewDeps, SessionRecord } from "./deps.ts"
import type { CrewEngine } from "./engine.ts"
import type { Roots } from "./roots.ts"
import type { CrewEvent } from "./types.ts"

/**
 * The observer subscribes to the host event stream (plus normalized hook
 * events from the deps adapter), resolves which root each event belongs to,
 * dedupes by event id, runs the pure reducer, lets the workflow engine react,
 * and schedules a persisted + published snapshot.
 */

export type SessionOutcome = "succeeded" | "failed" | "interrupted"

export interface ObserveHandlers {
  onEvent?(root: RootState, ev: CrewEvent): void
  /** Every observed event (even when the reducer changed nothing), after the reducer ran. */
  onEngineEvent?(root: RootState, ev: CrewEvent): void
  /** A worker's permission ask or question arrived (permission.asked / form.created on a non-root session). */
  onAsk?(root: RootState, ev: CrewEvent): void
  /** A worker's permission/form was settled by the host (permission.replied / form.replied / form.cancelled). */
  onAskReplied?(root: RootState, ev: CrewEvent): void
  onSessionEnd?(root: RootState, sessionID: string, outcome: SessionOutcome): void
}

/**
 * The observer handlers that route worker asks into the workflow engine: asks
 * become pending coordinator decisions (waking the coordinator, never the
 * human), and replies the engine did not send itself (e.g. the worker's form
 * answered in its own tab) wake the coordinator with the answer.
 */
export function engineHandlers(engine: CrewEngine): ObserveHandlers {
  const warn = (what: string) => (err: unknown) => {
    try {
      console.warn(`[crew] ${what} failed: ${err instanceof Error ? err.message : String(err)}`)
    } catch {
      // ignore
    }
  }
  return {
    onEngineEvent: (root, ev) => {
      void engine.onCrewEvent(root, ev).catch(warn("onCrewEvent"))
    },
    onAsk: (root, ev) => {
      const sid = isObj(ev.data) ? str(ev.data.sessionID) : undefined
      const agent = sid ? root.agents.get(sid) : undefined
      if (!agent) return
      const ask = ev.type === "form.created" ? askFromForm(ev, agent) : askFromPermission(ev, agent)
      if (!ask) return
      void engine.onWorkerAsk(root, ask).catch(warn("onWorkerAsk"))
    },
    onAskReplied: (root, ev) => {
      void engine.onAskReplied(root, ev).catch(warn("onAskReplied"))
    },
    onSessionEnd: (root, sessionID, outcome) => {
      void engine.onSessionEnd(root, sessionID, outcome).catch(warn("onSessionEnd"))
    },
  }
}

export const OBSERVED_EVENT_TYPES: readonly string[] = [
  "session.created",
  "session.renamed",
  "session.archived",
  "session.deleted",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.step.ended",
  "session.reasoning.started",
  "session.retry.scheduled",
  "session.tool.called",
  "session.tool.progress",
  "session.tool.success",
  "session.tool.failed",
  "session.tool.input.started",
  "tool.before",
  "tool.after",
  "session.text.started",
  "session.text.delta",
  "session.text.ended",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
]

const OBSERVED = new Set<string>(OBSERVED_EVENT_TYPES)
const LRU_LIMIT = 500
const COALESCE_MS = 50
const PERSIST_RETRY_MS = 2000
const MAX_PERSIST_RETRIES = 5

export interface ObserveOptions {
  /** Base delay before retrying a failed state persist (default 2000 ms; doubles per attempt). */
  persistRetryMs?: number
  /** Delay before reopening the host event subscription after it closes unexpectedly (default 1000 ms). */
  resubscribeMs?: number
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)

function crewRootFromMetadata(metadata: unknown): string | undefined {
  if (!isObj(metadata)) return undefined
  const crew = isObj(metadata.crew) ? metadata.crew : null
  return crew ? str(crew.rootID) : undefined
}

function crewRootOfSession(info: SessionRecord): string | undefined {
  return crewRootFromMetadata(info.metadata)
}

export function startObserver(deps: CrewDeps, roots: Roots, handlers: ObserveHandlers = {}, options: ObserveOptions = {}): () => void {
  const abort = new AbortController()
  let stopped = false
  const persistRetryMs =
    typeof options.persistRetryMs === "number" && Number.isFinite(options.persistRetryMs) && options.persistRetryMs > 0
      ? options.persistRetryMs
      : PERSIST_RETRY_MS
  const persistRetries = new Map<string, ReturnType<typeof setTimeout>>()

  // Per-root LRU of seen event ids (500 each).
  const seen = new Map<string, { ids: Set<string>; order: string[] }>()
  function isDuplicate(rootID: string, id: string | undefined): boolean {
    if (!id) return false
    let lru = seen.get(rootID)
    if (!lru) {
      lru = { ids: new Set(), order: [] }
      seen.set(rootID, lru)
    }
    if (lru.ids.has(id)) return true
    lru.ids.add(id)
    lru.order.push(id)
    if (lru.order.length > LRU_LIMIT) {
      const oldest = lru.order.shift()
      if (oldest !== undefined) lru.ids.delete(oldest)
    }
    return false
  }

  function warn(message: string): void {
    try {
      deps.log.warn(message)
    } catch {
      // ignore
    }
  }

  // Coalesced persist + publish: the first change flushes on a microtask,
  // further changes within 50 ms coalesce into one timer flush.
  let pending = new Map<string, { root: RootState; needsChanged: boolean }>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let microtaskQueued = false
  let lastFlush = 0

  function clearPersistRetry(rootID: string): void {
    const t = persistRetries.get(rootID)
    if (t !== undefined) {
      clearTimeout(t)
      persistRetries.delete(rootID)
    }
  }

  /**
   * Storage failure retry: when a persist fails the in-memory state is kept
   * and `root.persistError` drives the panel's "state not saved" banner. Retry
   * the full persist with exponential backoff for a few attempts; the next
   * transition also persists everything again on its own.
   */
  function schedulePersistRetry(root: RootState, attempt: number): void {
    if (stopped || attempt > MAX_PERSIST_RETRIES) return
    if (persistRetries.has(root.rootID)) return
    const delay = persistRetryMs * 2 ** (attempt - 1)
    const retryTimer = setTimeout(() => {
      persistRetries.delete(root.rootID)
      if (stopped || !root.persistError) return
      void roots
        .persist(root)
        .then((ok) => {
          if (stopped) return
          if (ok) {
            // Let the panel refresh so the "state not saved" banner clears.
            void roots.publish(root, false).catch((err: unknown) => warn(`publish failed: ${String(err)}`))
          } else {
            schedulePersistRetry(root, attempt + 1)
          }
        })
        .catch((err: unknown) => {
          warn(`persist retry failed: ${String(err)}`)
          schedulePersistRetry(root, attempt + 1)
        })
    }, delay)
    // Do not keep the process alive just for a storage retry.
    if (typeof retryTimer === "object" && retryTimer !== null && "unref" in retryTimer && typeof (retryTimer as { unref?: () => void }).unref === "function") {
      ;(retryTimer as { unref: () => void }).unref()
    }
    persistRetries.set(root.rootID, retryTimer)
  }

  function flush(): void {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    lastFlush = Date.now()
    const batch = pending
    pending = new Map()
    for (const { root, needsChanged } of batch.values()) {
      void roots
        .persist(root)
        .then((ok) => {
          if (stopped) return
          if (ok) clearPersistRetry(root.rootID)
          else schedulePersistRetry(root, 1)
        })
        .catch((err: unknown) => warn(`persist failed: ${String(err)}`))
      void roots.publish(root, needsChanged).catch((err: unknown) => warn(`publish failed: ${String(err)}`))
    }
  }

  function schedule(root: RootState, needsChanged: boolean): void {
    const prev = pending.get(root.rootID)
    pending.set(root.rootID, { root, needsChanged: needsChanged || (prev?.needsChanged ?? false) })
    if (stopped) return
    if (timer || microtaskQueued) return
    const since = Date.now() - lastFlush
    if (since >= COALESCE_MS) {
      microtaskQueued = true
      queueMicrotask(() => {
        microtaskQueued = false
        if (!stopped || pending.size > 0) flush()
      })
    } else {
      timer = setTimeout(() => {
        timer = null
        flush()
      }, COALESCE_MS - since)
      // Do not keep the process alive just for a publish flush.
      if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") timer.unref()
    }
  }

  async function rootIdForSession(sid: string): Promise<string> {
    for (const r of roots.all()) {
      if (r.rootID === sid || r.agents.has(sid)) return r.rootID
    }
    let cur = sid
    for (let depth = 0; depth < 12; depth++) {
      let info: SessionRecord | null = null
      try {
        info = await deps.sessions.get(cur)
      } catch {
        info = null
      }
      if (!info) break
      const crewRoot = crewRootOfSession(info)
      if (crewRoot) return crewRoot
      const parent = info.parentID
      if (!parent || parent === cur) return cur
      for (const r of roots.all()) {
        if (r.rootID === parent || r.agents.has(parent)) return r.rootID
      }
      cur = parent
    }
    return cur
  }

  const resubscribeMs =
    typeof options.resubscribeMs === "number" && Number.isFinite(options.resubscribeMs) && options.resubscribeMs >= 0
      ? options.resubscribeMs
      : 1000

  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms)
      if (typeof t === "object" && t !== null && "unref" in t && typeof (t as { unref?: () => void }).unref === "function") {
        ;(t as { unref: () => void }).unref()
      }
    })

  async function processEvent(ev: CrewEvent): Promise<void> {
    if (!ev || typeof ev.type !== "string" || !OBSERVED.has(ev.type)) return
    const d: Obj = isObj(ev.data) ? ev.data : {}
    const sid = str(d.sessionID)
    let rootID: string | undefined
    if (ev.type === "session.created") {
      const crewRoot = crewRootFromMetadata(d.metadata)
      if (crewRoot) {
        rootID = crewRoot
      } else if (str(d.parentID)) {
        rootID = await rootIdForSession(str(d.parentID)!)
      } else {
        rootID = sid
      }
    } else if (sid) {
      rootID = await rootIdForSession(sid)
    }
    if (!rootID) return
    if (isDuplicate(rootID, ev.id)) return

    let root: RootState
    try {
      root = await roots.hydrate(rootID)
    } catch (err) {
      warn(`observer hydrate failed for ${rootID}: ${String(err)}`)
      return
    }
    let now: number
    let needsBefore: number
    let changed: boolean
    try {
      now = deps.now()
      needsBefore = root.needs.length
      changed = applyEvent(root, ev, now)
    } catch (err) {
      // One malformed event must never stop observation of everything after it.
      warn(`observer event handling failed for ${ev.type}: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    try {
      handlers.onEngineEvent?.(root, ev)
    } catch (err) {
      warn(`onEngineEvent handler failed: ${String(err)}`)
    }
    if (!changed) return
    const needsChanged = root.needs.length !== needsBefore

    try {
      handlers.onEvent?.(root, ev)
    } catch (err) {
      warn(`onEvent handler failed: ${String(err)}`)
    }
    if ((ev.type === "permission.asked" || ev.type === "form.created") && sid && sid !== root.rootID) {
      try {
        handlers.onAsk?.(root, ev)
      } catch (err) {
        warn(`onAsk handler failed: ${String(err)}`)
      }
    }
    if ((ev.type === "permission.replied" || ev.type === "form.replied" || ev.type === "form.cancelled") && sid && sid !== root.rootID) {
      try {
        handlers.onAskReplied?.(root, ev)
      } catch (err) {
        warn(`onAskReplied handler failed: ${String(err)}`)
      }
    }
    if (sid && (ev.type === "session.execution.succeeded" || ev.type === "session.execution.failed" || ev.type === "session.execution.interrupted")) {
      const outcome: SessionOutcome =
        ev.type === "session.execution.succeeded" ? "succeeded" : ev.type === "session.execution.failed" ? "failed" : "interrupted"
      try {
        handlers.onSessionEnd?.(root, sid, outcome)
      } catch (err) {
        warn(`onSessionEnd handler failed: ${String(err)}`)
      }
    }
    schedule(root, needsChanged)
  }

  const run = (async () => {
    while (!stopped && !abort.signal.aborted) {
      try {
        const stream = deps.events.subscribe([...OBSERVED_EVENT_TYPES], abort.signal)
        for await (const ev of stream) {
          if (stopped || abort.signal.aborted) break
          try {
            await processEvent(ev)
          } catch (err) {
            warn(`observer event failed: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      } catch (err) {
        if (!stopped && !abort.signal.aborted) warn(`observer stream error: ${String(err)}`)
      }
      if (stopped || abort.signal.aborted) break
      // The host closed our subscription (for example while reloading plugin
      // instances): reopen it instead of going silent for the rest of the process.
      warn("observer event stream ended; resubscribing")
      if (resubscribeMs > 0) await wait(resubscribeMs)
      else await Promise.resolve()
    }
  })()

  return () => {
    if (stopped) return
    stopped = true
    abort.abort()
    for (const t of persistRetries.values()) clearTimeout(t)
    persistRetries.clear()
    if (pending.size > 0) flush()
    void run.catch(() => {})
  }
}
