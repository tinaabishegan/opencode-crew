import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { Skill } from "@opencode/plugin"
import type { Plugin } from "@opencode/plugin"

/**
 * Bundled role skills live as plain `SKILL.md` files under `skills/` in the
 * plugin package (the source of truth). At setup the server half reads each
 * file, strips its frontmatter and registers the content with
 * `ctx.skill.transform`; the on-disk files stay in place so the agents can read
 * the supporting `references/` documents and humans can edit them.
 */

/** Bundled role skills, in display order. */
export const SKILL_IDS = [
  "crew-orchestrate",
  "crew-verify",
  "crew-research",
  "crew-develop",
  "crew-devops",
  "crew-review",
  "crew-qa-e2e",
] as const

export interface BundledSkill {
  id: string
  name: string
  description: string
  /** Absolute path of the `SKILL.md` file (metadata for the skill list). */
  path: string
  /** Markdown body without the YAML frontmatter. */
  content: string
}

/** Loaded skills plus the ids whose `SKILL.md` could not be read. */
export type BundledSkillList = BundledSkill[] & { missing: string[] }

export interface ParsedSkillFile {
  name: string
  description: string
  content: string
}

/**
 * Split a `SKILL.md` into its frontmatter fields (`name`, `description`) and
 * the markdown body. Tolerates CRLF, a BOM and quoted values; anything without
 * a leading `---` block is treated as body-only.
 */
export function parseSkillFile(raw: string, fallbackName = ""): ParsedSkillFile {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
  let head = ""
  let body = text
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4)
    if (end !== -1) {
      head = text.slice(4, end)
      const after = text.indexOf("\n", end + 4)
      body = after === -1 ? "" : text.slice(after + 1)
    }
  }
  let name = ""
  let description = ""
  for (const line of head.split("\n")) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    let value = m[2].trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    if (key === "name") name = value
    else if (key === "description") description = value
  }
  return { name: name || fallbackName, description, content: body.trim() }
}

/** `new URL(...).pathname` on Windows yields `/C:/...`; drop the slash before a drive letter. */
function normalizeDir(dir: string): string {
  return /^\/[A-Za-z]:[\\/]/.test(dir) ? dir.slice(1) : dir
}

/**
 * Read every bundled `SKILL.md` from `<skillsDir>/<id>/SKILL.md`. Missing files
 * are skipped and reported in the returned array's `missing` list so setup can
 * log a warning while the rest of the plugin keeps working.
 */
export async function loadBundledSkills(skillsDir: string): Promise<BundledSkillList> {
  const base = normalizeDir(skillsDir)
  const loaded: BundledSkill[] = []
  const missing: string[] = []
  for (const id of SKILL_IDS) {
    const path = resolve(join(base, id, "SKILL.md"))
    let raw: string
    try {
      raw = await readFile(path, "utf8")
    } catch {
      missing.push(id)
      continue
    }
    const parsed = parseSkillFile(raw, id)
    loaded.push({
      id,
      name: parsed.name || id,
      description: parsed.description,
      path,
      content: parsed.content,
    })
  }
  return Object.assign(loaded, { missing })
}

/**
 * Register loaded skills with the host skill registry. Returns the bundled ids
 * that were not registered (no `SKILL.md` on disk), which `crew_status` reports
 * in its smoke-check line.
 */
export async function registerSkills(ctx: Plugin.Context, skills: BundledSkill[]): Promise<{ missing: string[] }> {
  const have = new Set(skills.map((s) => s.id))
  if (skills.length > 0) {
    await ctx.skill.transform((editor) => {
      for (const s of skills) {
        editor.add({
          id: Skill.ID.make(s.id),
          name: Skill.Name.make(s.name),
          description: s.description,
          path: Skill.Info.fields.path.make(s.path),
          content: s.content,
        })
      }
    })
  }
  return { missing: SKILL_IDS.filter((id) => !have.has(id)) }
}

/**
 * One-line smoke check for `crew_status`: `skill: crew-orchestrate ok, …` or
 * `<id> missing` for any bundled skill the host does not currently list.
 */
export function skillSmokeCheck(registeredIds: string[]): { ok: boolean; line: string } {
  const have = new Set(registeredIds)
  const parts = SKILL_IDS.map((id) => `${id} ${have.has(id) ? "ok" : "missing"}`)
  return { ok: parts.every((p) => p.endsWith(" ok")), line: `skill: ${parts.join(", ")}` }
}
