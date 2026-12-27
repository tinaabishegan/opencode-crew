import { DEFAULT_CONFIG, loadCrewConfig } from "./config.ts"
import { oneLine } from "./describe.ts"
import { resolveModel, validateModel } from "./models.ts"
import { setPresence, type RootState } from "./state.ts"
import type { CrewDeps } from "./deps.ts"
import type { Roots } from "./roots.ts"
import type { ActResult } from "../rpc.ts"
import type { CrewConfig, ModelRef, RoleKey, RoleModel } from "./types.ts"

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

  return { presence, setModel, update, model, modelsFor }
}
