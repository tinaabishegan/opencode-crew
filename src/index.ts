import { homedir } from "node:os"
import { Plugin } from "@opencode/plugin"
import { fromContext, type CrewDeps } from "./crew/deps.ts"
import { startObserver } from "./crew/observe.ts"
import { createRoots, type Roots } from "./crew/roots.ts"
import { registerRpc, type ActInput, type ActResult, type CrewRpcApi } from "./rpc.ts"

/**
 * Crew server entry.
 *
 * The plugin is installed globally, so OpenCode runs `setup` once per location
 * inside the same server process. All mutable state therefore lives in one
 * process-wide hub on `globalThis` (ruling R1): the first instance creates it
 * and owns the observer; every instance registers the RPC so `Server.RpcAsync`
 * and direct HTTP calls work from any location, and emits are routed through
 * the home-directory instance (the one the Desktop RPC reaches by default).
 */

const HUB_KEY = "__opencodeCrewHub_v1"

type CrewEventName = "changed" | "needs"

interface Emitter {
  emit(event: CrewEventName, data: Record<string, unknown>): Promise<void>
  dispose(): Promise<void> | void
  home: boolean
  directory: string
}

interface Hub {
  version: 1
  deps: CrewDeps
  roots: Roots
  api: CrewRpcApi
  stopObserver: (() => void) | null
  emitters: Set<Emitter>
  refs: number
  emit(event: string, data: Record<string, unknown>): Promise<void>
}

function hubStore(): Record<string, unknown> {
  return globalThis as unknown as Record<string, unknown>
}

function normPath(p: string): string {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "")
  return process.platform === "win32" ? s.toLowerCase() : s
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * RPC `act` dispatcher. Later tasks add branches (allow_once, deny, set_model,
 * retry, abandon, answer_escalation, dismiss); Task 6 ships `interrupt`.
 */
async function act(hub: Hub, input: ActInput): Promise<ActResult> {
  try {
    switch (input.action) {
      case "interrupt": {
        const target = input.targetID ?? input.sessionID
        if (!target) return { ok: false, error: "interrupt needs a session id" }
        await hub.deps.sessions.interrupt(target)
        return { ok: true }
      }
      default:
        return { ok: false, error: `action not available yet: ${input.action}` }
    }
  } catch (err) {
    return { ok: false, error: errorText(err) }
  }
}

function createHub(deps: CrewDeps): Hub {
  const roots = createRoots(deps)
  const emitters = new Set<Emitter>()
  const hub: Hub = {
    version: 1,
    deps,
    roots,
    emitters,
    refs: 0,
    stopObserver: null,
    api: null as unknown as CrewRpcApi,
    async emit(event, data) {
      const list = [...hub.emitters]
      if (list.length === 0) return
      const primary = list.find((e) => e.home) ?? list[0]
      try {
        await primary.emit(event as CrewEventName, data)
      } catch (err) {
        deps.log.warn(`rpc emit ${event} failed: ${errorText(err)}`)
      }
    },
  }
  hub.api = {
    snapshot: (sessionID) => hub.roots.snapshot(sessionID),
    act: (input) => act(hub, input),
    timeline: (sessionID) => hub.roots.timeline(sessionID),
  }
  deps.publish = async (event, data) => {
    await hub.emit(event, data ?? {})
  }
  hub.stopObserver = startObserver(deps, roots, {})
  return hub
}

export default Plugin.define({
  id: "crew",
  async setup(ctx) {
    const deps = fromContext(ctx)
    const store = hubStore()
    let hub = store[HUB_KEY] as Hub | undefined
    if (!hub) {
      hub = createHub(deps)
      store[HUB_KEY] = hub
    }
    const myHub = hub
    myHub.refs += 1

    const reg = await registerRpc(ctx, myHub.api)
    const emitter: Emitter = {
      emit: (event, data) => reg.events.emit(event, data),
      dispose: () => reg.dispose(),
      home: normPath(ctx.location.directory) === normPath(homedir()),
      directory: ctx.location.directory,
    }
    myHub.emitters.add(emitter)

    let disposed = false
    return async () => {
      if (disposed) return
      disposed = true
      myHub.emitters.delete(emitter)
      try {
        await emitter.dispose()
      } catch {
        // registration already gone
      }
      myHub.refs -= 1
      if (myHub.refs <= 0) {
        try {
          myHub.stopObserver?.()
        } catch {
          // ignore
        }
        myHub.stopObserver = null
        if (store[HUB_KEY] === myHub) delete store[HUB_KEY]
      }
    }
  },
})
