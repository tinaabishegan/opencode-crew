import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { fromContext, type CrewDeps } from "./crew/deps.ts"
import { loadCrewConfig } from "./crew/config.ts"
import { createEngine, ROLE_KEYS, type CrewEngine } from "./crew/engine.ts"
import { startObserver, engineHandlers } from "./crew/observe.ts"
import { shipPrompt } from "./crew/prompts.ts"
import { registerRoles, registerShipCommand } from "./crew/roles.ts"
import { createRoots, type Roots } from "./crew/roots.ts"
import { SKILL_IDS, loadBundledSkills, registerSkills } from "./crew/skills.ts"
import type { RoleKey } from "./crew/types.ts"
import { registerRpc, type ActInput, type ActResult, type CrewRpcApi } from "./rpc.ts"
import { crewToolDefs, registerTools } from "./tools.ts"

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
  engine: CrewEngine
  api: CrewRpcApi
  stopObserver: (() => void) | null
  emitters: Set<Emitter>
  refs: number
  /** Bundled skills registered by the most recent setup (for crew_status). */
  skills: { registered: string[]; missing: string[] }
  emit(event: string, data: Record<string, unknown>): Promise<void>
}

/** Directory of the bundled `skills/` folder, next to `src/` in the plugin package. */
function bundledSkillsDir(): string {
  return fileURLToPath(new URL("../skills/", import.meta.url))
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
 * RPC `act` dispatcher: `interrupt`, `set_model`, `allow_once`, `deny`,
 * `answer_escalation`, `dismiss`, and `retry` / `abandon` (which resolve the
 * coordinator root of `sessionID` and call the engine's task handlers).
 */
export async function act(hub: Pick<Hub, "deps" | "roots" | "engine">, input: ActInput): Promise<ActResult> {
  try {
    switch (input.action) {
      case "interrupt": {
        const target = input.targetID ?? input.sessionID
        if (!target) return { ok: false, error: "interrupt needs a session id" }
        await hub.deps.sessions.interrupt(target)
        return { ok: true }
      }
      case "set_model": {
        if (!input.sessionID) return { ok: false, error: "set_model needs a session id" }
        const payload = input.payload ?? {}
        const role = typeof payload.role === "string" ? payload.role.trim() : ""
        const model = typeof payload.model === "string" ? payload.model.trim() : ""
        if (!role) return { ok: false, error: 'set_model needs payload.role ("researcher" | "developer" | "devops" | "reviewer" | "qa" | "all")' }
        if (role !== "all" && !ROLE_KEYS.includes(role as RoleKey)) {
          return { ok: false, error: `unknown role "${role}": use researcher, developer, devops, reviewer, qa or all` }
        }
        if (!model) return { ok: false, error: 'set_model needs payload.model ("providerID/modelID" or "inherit")' }
        const root = await hub.roots.hydrate(input.sessionID)
        return hub.engine.setModel(root, { role: role as RoleKey | "all", model })
      }
      case "allow_once":
      case "deny": {
        if (!input.sessionID) return { ok: false, error: `${input.action} needs a session id` }
        const root = await hub.roots.hydrate(input.sessionID)
        return hub.engine.resolvePermission(root, input.action === "allow_once" ? "allow" : "deny", input)
      }
      case "answer_escalation": {
        if (!input.sessionID) return { ok: false, error: "answer_escalation needs a session id" }
        const payload = input.payload ?? {}
        const answer = typeof payload.answer === "string" ? payload.answer.trim() : ""
        const target = input.targetID ?? (typeof payload.escalationID === "string" ? payload.escalationID : "")
        if (!target) return { ok: false, error: "answer_escalation needs targetID = escalationID" }
        if (!answer) return { ok: false, error: "answer_escalation needs payload.answer" }
        const root = await hub.roots.hydrate(input.sessionID)
        const ok = await hub.engine.escalations.answer(root, target, answer)
        return ok ? { ok: true } : { ok: false, error: "that escalation is not waiting for an answer" }
      }
      case "dismiss": {
        if (!input.sessionID) return { ok: false, error: "dismiss needs a session id" }
        const payload = input.payload ?? {}
        const target = input.targetID ?? (typeof payload.escalationID === "string" ? payload.escalationID : "")
        if (!target) return { ok: false, error: "dismiss needs targetID = escalationID" }
        const root = await hub.roots.hydrate(input.sessionID)
        if (!hub.engine.escalations.has(target)) return { ok: false, error: "that escalation is not waiting anymore" }
        await hub.engine.escalations.cancel(root, target)
        return { ok: true }
      }
      case "retry":
      case "abandon": {
        if (!input.sessionID) return { ok: false, error: `${input.action} needs a session id` }
        const payload = input.payload ?? {}
        const rawTaskID =
          typeof input.targetID === "string" && input.targetID.trim().length > 0
            ? input.targetID
            : typeof payload.taskID === "string"
              ? payload.taskID
              : ""
        const taskID = rawTaskID.trim()
        if (!taskID) return { ok: false, error: `${input.action} needs targetID = taskID` }
        // Operate on the coordinator root of the session the panel is showing.
        const root = await hub.roots.hydrate(input.sessionID)
        const res =
          input.action === "retry"
            ? await hub.engine.retryHandler(root.rootID, {
                taskID,
                ...(typeof payload.notes === "string" && payload.notes.trim().length > 0 ? { notes: payload.notes } : {}),
              })
            : await hub.engine.abandonHandler(root.rootID, {
                taskID,
                ...(typeof payload.reason === "string" && payload.reason.trim().length > 0 ? { reason: payload.reason } : {}),
              })
        return res.ok ? { ok: true } : { ok: false, error: res.content }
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
  const engine = createEngine(deps, roots)
  const emitters = new Set<Emitter>()
  const hub: Hub = {
    version: 1,
    deps,
    roots,
    engine,
    emitters,
    refs: 0,
    stopObserver: null,
    skills: { registered: [], missing: [...SKILL_IDS] },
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
    steps: (agentSessionID) => hub.roots.steps(agentSessionID),
  }
  deps.publish = async (event, data) => {
    await hub.emit(event, data ?? {})
  }
  hub.stopObserver = startObserver(deps, roots, engineHandlers(hub.engine))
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

    // Bundled role skills: `skills/` files are the source of truth. Register
    // them once per plugin instance; a missing or rejected file is logged and
    // kept in `missing` so crew_status can show it in its smoke-check line.
    const skillsDir = bundledSkillsDir()
    const bundled = await loadBundledSkills(skillsDir)
    for (const id of bundled.missing) deps.log.warn(`bundled skill file missing: ${id} (${join(skillsDir, id, "SKILL.md")})`)
    let registeredSkills: string[] = []
    let missingSkills: string[] = [...bundled.missing]
    if (bundled.length > 0) {
      try {
        const skillsReg = await registerSkills(ctx, bundled)
        registeredSkills = bundled.map((s) => s.id)
        missingSkills = skillsReg.missing
      } catch (err) {
        deps.log.warn(`skill registration failed: ${errorText(err)}`)
        missingSkills = [...SKILL_IDS]
      }
    }
    myHub.skills = { registered: registeredSkills, missing: missingSkills }
    myHub.engine.setSkillStatus(() => myHub.skills)

    // Hidden role agents (registered per location so project instructions and
    // roles.qa.browser from that project's crew.json apply) and the /ship command.
    const { config, errors: configErrors } = await loadCrewConfig(deps.readFile, ctx.location.directory)
    for (const line of configErrors) deps.log.warn(`crew.json: ${line}`)
    try {
      await registerRoles(ctx, config, { coordinatorRoot: ctx.location.directory })
    } catch (err) {
      deps.log.warn(`role agent registration failed: ${errorText(err)}`)
    }
    try {
      await registerShipCommand(ctx, {
        run: async (sessionID, text, delivery) => {
          await ctx.session.prompt({ sessionID, text: shipPrompt(text), ...(delivery ? { delivery } : {}) })
        },
      })
    } catch (err) {
      deps.log.warn(`ship command registration failed: ${errorText(err)}`)
    }
    try {
      await registerTools(ctx, crewToolDefs(myHub.engine))
    } catch (err) {
      deps.log.warn(`tool registration failed: ${errorText(err)}`)
    }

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
      // Keep the process-wide hub (its state, RPC registration and observer) alive
      // for the life of the server. OpenCode disposes and re-creates per-location
      // plugin instances during normal operation; tearing the hub down when the
      // last instance is disposed would leave the GUI RPC and tool registrations
      // pointing at a frozen hub with a stopped observer. The observer itself
      // reconnects if the host closes its event stream. The process exit cleans up.
    }
  },
})
