import type { CrewConfig, ModelRef, RoleKey, RoleModel } from "./types.ts"

/** "providerID/modelID" */
export function formatModel(m: ModelRef): string {
  return `${m.providerID}/${m.id}`
}

/** Parse "providerID/modelID" (the model id itself may contain slashes). */
export function parseModel(s: string): ModelRef | null {
  if (typeof s !== "string") return null
  const trimmed = s.trim()
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) return null
  const providerID = trimmed.slice(0, slash).trim()
  const id = trimmed.slice(slash + 1).trim()
  if (!providerID || !id) return null
  return { providerID, id }
}

export interface ResolveModelInput {
  role: RoleKey
  sessionOverride?: string | null
  project?: CrewConfig
  coordinator?: ModelRef | null
}

/**
 * Model precedence: session override > roles.<role>.model > top-level model >
 * coordinator's own model (returned as null).
 */
export function resolveModel(input: ResolveModelInput): RoleModel {
  const { role, sessionOverride, project } = input
  if (typeof sessionOverride === "string" && sessionOverride.trim().length > 0) {
    return { model: sessionOverride.trim(), source: "session" }
  }
  const roleModel = project?.roles?.[role]?.model
  if (typeof roleModel === "string" && roleModel.trim().length > 0) {
    return { model: roleModel, source: "project" }
  }
  const top = project?.model
  if (typeof top === "string" && top.trim().length > 0) {
    return { model: top, source: "default" }
  }
  return { model: null, source: "coordinator" }
}

export type ValidateModelResult =
  | { ok: true; model: ModelRef }
  | { ok: false; error: string; matches: string[] }

const MAX_MATCHES = 5
const MATCH_THRESHOLD = 300

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((t) => t.length > 0)
}

function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  let prev = new Array<number>(n + 1)
  let cur = new Array<number>(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    cur[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    const tmp = prev
    prev = cur
    cur = tmp
  }
  return prev[n]
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length)
  if (max === 0) return 1
  return 1 - levenshtein(a, b) / max
}

function scoreMatch(spec: string, parsed: ModelRef, candidate: ModelRef): number {
  const full = formatModel(candidate)
  const a = spec.toLowerCase()
  const b = full.toLowerCase()
  const sameProvider = parsed.providerID.toLowerCase() === candidate.providerID.toLowerCase()
  const ia = parsed.id.toLowerCase()
  const ib = candidate.id.toLowerCase()

  let score = 0
  if (sameProvider) score += 200
  if (a === b) score += 1000
  if (b.includes(a)) score += 400 + Math.min(a.length, 60)
  if (a.includes(b)) score += 300 + Math.min(b.length, 60)
  if (ib.includes(ia)) score += 250
  if (ia.includes(ib)) score += 150

  const ta = tokens(ia)
  const tb = tokens(ib)
  if (ta.length > 0 || tb.length > 0) {
    const setB = new Set(tb)
    let overlap = 0
    for (const t of new Set(ta)) if (setB.has(t)) overlap++
    score += ((2 * overlap) / (new Set(ta).size + setB.size)) * 150
  }
  score += similarity(ia, ib) * 150
  return score
}

/**
 * Validate a "providerID/modelID" spec against the catalog. On failure the
 * error names the spec and `matches` lists up to 5 close catalog ids (the
 * most similar first). Empty catalog fails cleanly.
 */
export function validateModel(spec: string, catalog: ModelRef[]): ValidateModelResult {
  const parsed = typeof spec === "string" ? parseModel(spec) : null
  if (!parsed) {
    return {
      ok: false,
      error: `invalid model ${JSON.stringify(typeof spec === "string" ? spec : String(spec))}: expected "providerID/modelID"`,
      matches: [],
    }
  }
  const exact = catalog.find((m) => m.providerID === parsed.providerID && m.id === parsed.id)
  if (exact) return { ok: true, model: { providerID: exact.providerID, id: exact.id } }

  const trimmed = spec.trim()
  const ranked = catalog
    .map((m) => ({ m, score: scoreMatch(trimmed, parsed, m) }))
    .filter((x) => x.score >= MATCH_THRESHOLD)
    .sort((x, y) => y.score - x.score || formatModel(x.m).localeCompare(formatModel(y.m)))
    .slice(0, MAX_MATCHES)
  const matches = ranked.map((x) => formatModel(x.m))
  const hint = matches.length > 0 ? ` Did you mean: ${matches.join(", ")}?` : ""
  return {
    ok: false,
    error: `unknown model ${JSON.stringify(trimmed)}: not in the model catalog (${catalog.length} models).${hint}`,
    matches,
  }
}
