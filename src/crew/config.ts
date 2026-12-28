import { join } from "node:path"
import type { CrewConfig } from "./types.ts"

/** All-defaults crew configuration (.opencode/crew.json missing or empty). */
export const DEFAULT_CONFIG: CrewConfig = {
  model: null,
  roles: {
    researcher: { agent: "crew-researcher", model: null, instructions: "" },
    developer: { agent: "crew-developer", model: null, maxParallel: 4 },
    devops: { agent: "crew-devops", model: null, maxParallel: 2 },
    reviewer: { agent: "crew-reviewer", model: null, maxRounds: 2 },
    qa: { agent: "crew-qa", model: null, commands: [], browser: true },
  },
  merge: { target: null, strategy: "merge" },
  worktrees: { branchPrefix: "crew/" },
}

type Obj = Record<string, unknown>

function cloneConfig(c: CrewConfig): CrewConfig {
  return {
    model: c.model,
    roles: {
      researcher: { ...c.roles.researcher },
      developer: { ...c.roles.developer },
      devops: { ...c.roles.devops },
      reviewer: { ...c.roles.reviewer },
      qa: { ...c.roles.qa, commands: [...c.roles.qa.commands] },
    },
    merge: { ...c.merge },
    worktrees: { ...c.worktrees },
  }
}

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0
}

function parseModelField(v: unknown, path: string, out: { model: string | null }, errors: string[]): void {
  if (v === null || v === undefined) {
    out.model = null
    return
  }
  if (nonEmptyString(v)) {
    out.model = v
    return
  }
  errors.push(`${path}: expected "providerID/modelID" or null`)
}

function positiveInt(v: unknown, path: string, fallback: number, errors: string[]): number {
  if (typeof v === "number" && Number.isInteger(v) && v >= 1) return v
  errors.push(`${path}: expected an integer >= 1`)
  return fallback
}

/**
 * Parse a raw `.opencode/crew.json` value. Invalid fields are reported in
 * `errors` (each naming its path) and fall back to defaults; valid fields are
 * kept. Never mutates DEFAULT_CONFIG and never throws.
 */
export function parseCrewConfig(raw: unknown): { config: CrewConfig; errors: string[] } {
  const config = cloneConfig(DEFAULT_CONFIG)
  const errors: string[] = []

  if (!isObj(raw)) {
    errors.push("config: expected a JSON object")
    return { config, errors }
  }

  if ("model" in raw) parseModelField(raw.model, "model", config, errors)

  if ("roles" in raw && raw.roles !== undefined) {
    if (!isObj(raw.roles)) {
      errors.push("roles: expected an object")
    } else {
      const roles = raw.roles
      if (isObj(roles.researcher)) {
        const r = roles.researcher
        if ("agent" in r) {
          if (nonEmptyString(r.agent)) config.roles.researcher.agent = r.agent
          else errors.push("roles.researcher.agent: expected a non-empty string")
        }
        if ("model" in r) parseModelField(r.model, "roles.researcher.model", config.roles.researcher, errors)
        if ("instructions" in r) {
          if (typeof r.instructions === "string") config.roles.researcher.instructions = r.instructions
          else errors.push("roles.researcher.instructions: expected a string")
        }
      } else if ("researcher" in roles && roles.researcher !== undefined) {
        errors.push("roles.researcher: expected an object")
      }

      if (isObj(roles.developer)) {
        const r = roles.developer
        if ("agent" in r) {
          if (nonEmptyString(r.agent)) config.roles.developer.agent = r.agent
          else errors.push("roles.developer.agent: expected a non-empty string")
        }
        if ("model" in r) parseModelField(r.model, "roles.developer.model", config.roles.developer, errors)
        if ("maxParallel" in r) {
          config.roles.developer.maxParallel = positiveInt(r.maxParallel, "roles.developer.maxParallel", config.roles.developer.maxParallel, errors)
        }
      } else if ("developer" in roles && roles.developer !== undefined) {
        errors.push("roles.developer: expected an object")
      }

      if (isObj(roles.devops)) {
        const r = roles.devops
        if ("agent" in r) {
          if (nonEmptyString(r.agent)) config.roles.devops.agent = r.agent
          else errors.push("roles.devops.agent: expected a non-empty string")
        }
        if ("model" in r) parseModelField(r.model, "roles.devops.model", config.roles.devops, errors)
        if ("maxParallel" in r) {
          config.roles.devops.maxParallel = positiveInt(r.maxParallel, "roles.devops.maxParallel", config.roles.devops.maxParallel, errors)
        }
      } else if ("devops" in roles && roles.devops !== undefined) {
        errors.push("roles.devops: expected an object")
      }

      if (isObj(roles.reviewer)) {
        const r = roles.reviewer
        if ("agent" in r) {
          if (nonEmptyString(r.agent)) config.roles.reviewer.agent = r.agent
          else errors.push("roles.reviewer.agent: expected a non-empty string")
        }
        if ("model" in r) parseModelField(r.model, "roles.reviewer.model", config.roles.reviewer, errors)
        if ("maxRounds" in r) {
          config.roles.reviewer.maxRounds = positiveInt(r.maxRounds, "roles.reviewer.maxRounds", config.roles.reviewer.maxRounds, errors)
        }
      } else if ("reviewer" in roles && roles.reviewer !== undefined) {
        errors.push("roles.reviewer: expected an object")
      }

      if (isObj(roles.qa)) {
        const r = roles.qa
        if ("agent" in r) {
          if (nonEmptyString(r.agent)) config.roles.qa.agent = r.agent
          else errors.push("roles.qa.agent: expected a non-empty string")
        }
        if ("model" in r) parseModelField(r.model, "roles.qa.model", config.roles.qa, errors)
        if ("commands" in r) {
          if (!Array.isArray(r.commands)) {
            errors.push("roles.qa.commands: expected an array of command strings")
          } else {
            const commands: string[] = []
            let bad = false
            for (let i = 0; i < r.commands.length; i++) {
              const cmd: unknown = r.commands[i]
              if (nonEmptyString(cmd)) {
                commands.push(cmd)
              } else {
                errors.push(`roles.qa.commands[${i}]: expected a non-empty string`)
                bad = true
              }
            }
            if (!bad) config.roles.qa.commands = commands
          }
        }
        if ("browser" in r) {
          if (typeof r.browser === "boolean") config.roles.qa.browser = r.browser
          else errors.push("roles.qa.browser: expected a boolean")
        }
      } else if ("qa" in roles && roles.qa !== undefined) {
        errors.push("roles.qa: expected an object")
      }
    }
  }

  if ("merge" in raw && raw.merge !== undefined) {
    if (!isObj(raw.merge)) {
      errors.push("merge: expected an object")
    } else {
      const m = raw.merge
      if ("target" in m) {
        if (m.target === null) config.merge.target = null
        else if (nonEmptyString(m.target)) config.merge.target = m.target
        else errors.push("merge.target: expected a branch name or null")
      }
      if ("strategy" in m) {
        if (m.strategy === "merge" || m.strategy === "squash") config.merge.strategy = m.strategy
        else errors.push('merge.strategy: expected "merge" or "squash"')
      }
    }
  }

  if ("worktrees" in raw && raw.worktrees !== undefined) {
    if (!isObj(raw.worktrees)) {
      errors.push("worktrees: expected an object")
    } else if ("branchPrefix" in raw.worktrees) {
      if (nonEmptyString(raw.worktrees.branchPrefix)) config.worktrees.branchPrefix = raw.worktrees.branchPrefix
      else errors.push("worktrees.branchPrefix: expected a non-empty string")
    }
  }

  return { config, errors }
}

/**
 * Read `<directory>/.opencode/crew.json` via the supplied reader. A missing
 * file (reader returns null) is all defaults and no errors. Invalid JSON or a
 * read failure returns defaults plus an error string; shape errors from
 * parseCrewConfig are returned alongside the partially-valid config.
 */
export async function loadCrewConfig(
  readFile: (path: string) => Promise<string | null>,
  directory: string,
): Promise<{ config: CrewConfig; errors: string[] }> {
  const path = join(directory, ".opencode", "crew.json")
  let text: string | null
  try {
    text = await readFile(path)
  } catch (err) {
    return {
      config: cloneConfig(DEFAULT_CONFIG),
      errors: [`crew.json could not be read: ${err instanceof Error ? err.message : String(err)}`],
    }
  }
  if (text === null || text === undefined) {
    return { config: cloneConfig(DEFAULT_CONFIG), errors: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    return {
      config: cloneConfig(DEFAULT_CONFIG),
      errors: [`crew.json is invalid: ${err instanceof Error ? err.message : String(err)}`],
    }
  }
  return parseCrewConfig(parsed)
}
