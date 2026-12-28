import type { MessageRecord } from "./deps.ts"
import { firstSentence } from "./describe.ts"
import type { AgentStep, AgentStepKind } from "./types.ts"

/**
 * Turn an agent's session messages into a short narrative bead timeline:
 * reasoning/thought summaries and semantic commentary ("Wrote tests",
 * "Ran tests and typecheck", "Updated the migration"), never raw commands.
 * Works for live sessions and long-finished hydrated ones via `crew.steps`.
 */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined)

const MAX_STEPS = 10
const LABEL_MAX = 82
const DETAIL_MAX = 300

function clip(text: string, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim()
  if (s.length <= max) return s
  return s.slice(0, Math.max(0, max - 1)).replace(/\s+\S*$/, "") + "…"
}

type Cat = "read" | "write" | "verify" | "setup" | "git" | "db" | "note" | "other"

interface Intent {
  cat: Cat
  phrase: string
  kind: AgentStepKind
  detail?: string
  error?: boolean
}

function lower(s: string): string {
  return s.toLowerCase().replace(/\\/g, "/")
}

function fileWord(path: string): string {
  const p = lower(path)
  if (/(^|\/)tests\/helpers\//.test(p)) return "test helpers"
  if (/\.(test|spec)\./.test(p) || /(^|\/)tests\//.test(p)) return "tests"
  if (/(^|\/)drizzle\/.*\.(sql|json|js)$/.test(p) || /migrate\.(ts|js)$/.test(p)) return "migrations"
  if (/(^|\/)src\/db\//.test(p) || /schema\.(ts|js)$/.test(p)) return "database code"
  if (/(^|\/)src\/lib\/(auth|audit)/.test(p)) return "auth and audit helpers"
  if (/(^|\/)src\/lib\//.test(p)) return "library helpers"
  if (/(^|\/)scripts\//.test(p)) return "scripts"
  if (/(package\.json|tsconfig|pnpm-workspace|vitest\.config|drizzle\.config|\.gitignore|\.env)/.test(p)) {
    return "project config"
  }
  if (/\.md$/.test(p) || /(^|\/)docs\//.test(p)) return "the docs"
  return "source files"
}

function toolPath(input: unknown): string | undefined {
  if (!isObj(input)) return undefined
  return str(input.path) ?? str(input.filePath) ?? str(input.file) ?? str(input.file_path)
}

function shellIntent(cmd: string, error: boolean): Intent {
  const l = cmd.toLowerCase()
  const detail = clip(cmd, DETAIL_MAX)
  const err = error ? { error: true } : {}
  const hasInstall = /\b(pnpm|npm|yarn)\s+(install|i|ci)\b/.test(l) || /\bpnpm install\b/.test(l)
  const hasTest =
    /\b(pnpm|npm|yarn)\s+(run\s+)?test\b/.test(l) ||
    /\b(?:pnpm\s+(?:exec\s+)?|npx\s+)?(?:vitest|jest|playwright)\s+(?:run|test|--run)\b/.test(l) ||
    /\bnode\s+--test\b/.test(l)
  const hasType = /\btypecheck\b/.test(l) || /\bpnpm\s+(?:exec\s+)?tsc\b/.test(l)
  const hasLint = /\blint\b/.test(l)
  const hasBuild = /\b(pnpm|npm|yarn)\s+(run\s+)?build\b/.test(l)
  const hasGenerate = /\bdb:generate\b/.test(l) || /\bdrizzle-kit\s+generate\b/.test(l)
  const hasMigrate = /\bdb:migrate\b/.test(l) || /\bscripts\/migrate\b/.test(l)
  const hasQaProbe = /\.crew\/qa\//.test(l) || /\bprobe\d*\.(ts|mjs|js)\b/.test(l)
  const hasDb =
    /\b(psql|postgres|postgresql|create database|drop database)\b/.test(l) || /\brequire\((`|')pg(`|')\)|\bfrom\s+["']pg["']/.test(l)
  const commits = /\bgit\s+commit\b/.test(l)
  const stages = /\bgit\s+add\b/.test(l)
  const writesProjectFile = /\b(set-content|add-content|new-item|out-file)\b/.test(l)

  if (hasInstall) return { cat: "setup", phrase: "Installed dependencies", kind: "shell", detail, ...err }
  if (hasQaProbe) return { cat: "verify", phrase: "Ran QA probes", kind: "shell", detail, ...err }
  if (hasGenerate) return { cat: "db", phrase: "Generated the database migration", kind: "shell", detail, ...err }
  if (hasMigrate) return { cat: "verify", phrase: "Ran the database migrations", kind: "shell", detail, ...err }
  if (commits) return { cat: "git", phrase: "Committed the changes", kind: "shell", detail, ...err }
  if (stages) return { cat: "git", phrase: "Staged the changes", kind: "shell", detail, ...err }
  if (hasTest && hasType) return { cat: "verify", phrase: "Ran tests and typecheck", kind: "shell", detail, ...err }
  if (hasTest) return { cat: "verify", phrase: "Ran the tests", kind: "shell", detail, ...err }
  if (hasType) return { cat: "verify", phrase: "Typechecked the project", kind: "shell", detail, ...err }
  if (hasLint) return { cat: "verify", phrase: "Linted the project", kind: "shell", detail, ...err }
  if (hasBuild) return { cat: "verify", phrase: "Ran the build", kind: "shell", detail, ...err }
  if (/\bgit\s+(status|log|diff|show|rev-parse|ls-files)\b/.test(l)) {
    return { cat: "read", phrase: "Checked the code changes", kind: "read", detail, ...err }
  }
  if (hasDb) return { cat: "db", phrase: "Checked the database state", kind: "shell", detail, ...err }
  if (writesProjectFile) return { cat: "setup", phrase: "Prepared project files", kind: "shell", detail, ...err }
  if (/\b(get-childitem|select-string|get-content|test-path|ls\b|cat\b|dir\b)\b/.test(l)) {
    return { cat: "read", phrase: "Inspected project files", kind: "read", detail, ...err }
  }
  return { cat: "other", phrase: "Worked in the terminal", kind: "shell", detail, ...err }
}

function intentForTool(name: string, input: unknown, status: string | undefined): Intent | null {
  const n = name.toLowerCase()
  const error = status === "error" || status === "failed"
  const err = error ? { error: true } : {}
  switch (n) {
    case "read":
    case "read_file": {
      const path = toolPath(input)
      if (!path) return { cat: "read", phrase: "Inspected project files", kind: "read" }
      const word = fileWord(path)
      const phrase =
        word === "migrations" || word === "database code"
          ? "Read the database code"
          : word === "the docs"
            ? "Read the docs"
            : word === "tests"
              ? "Read the tests"
              : word === "project config"
                ? "Checked the project config"
                : "Read source files"
      return { cat: "read", phrase, kind: "read", detail: path }
    }
    case "edit":
    case "write":
    case "apply_patch":
    case "patch":
    case "multi_edit": {
      const path = toolPath(input)
      if (!path) return { cat: "write", phrase: n === "edit" ? "Updated files" : "Wrote files", kind: "edit", ...err }
      const verb = n === "write" ? "Wrote" : "Updated"
      return { cat: "write", phrase: `${verb} ${fileWord(path)}`, kind: "edit", detail: path, ...err }
    }
    case "grep":
    case "glob":
    case "search":
    case "list": {
      const pat = isObj(input) ? (str(input.pattern) ?? str(input.query)) : undefined
      return { cat: "read", phrase: "Searched the codebase", kind: "search", ...(pat ? { detail: pat } : {}) }
    }
    case "webfetch":
    case "websearch":
      return { cat: "read", phrase: "Checked the documentation", kind: "web" }
    case "task":
      return { cat: "note", phrase: "Delegated to a subagent", kind: "agent" }
    case "bash":
    case "shell":
    case "execute": {
      const cmd = isObj(input) ? (str(input.command) ?? "") : ""
      if (!cmd) return { cat: "other", phrase: "Worked in the terminal", kind: "shell", ...err }
      return shellIntent(cmd, error)
    }
    case "crew_update": {
      const note = isObj(input) ? (str(input.note) ?? str(input.text)) : undefined
      if (!note) return null
      return { cat: "note", phrase: note, kind: "note", detail: note }
    }
    case "crew_verdict": {
      const verdict = isObj(input) ? (str(input.verdict) ?? str(input.verdictText)) : undefined
      return { cat: "note", phrase: verdict ? `Recorded verdict: ${verdict}` : "Recorded the verdict", kind: "note" }
    }
    case "question":
      return { cat: "note", phrase: "Asked a question", kind: "note" }
    case "todowrite":
    case "skill":
    case "crew_plan":
    case "crew_dispatch":
      return null
    default:
      return n.length > 0 ? { cat: "other", phrase: `Used ${name}`, kind: "other" } : null
  }
}

// ---------------------------------------------------------------------------
// Reasoning commentary
// ---------------------------------------------------------------------------

const TECH_OR_COMMAND =
  /`|\$|pnpm|npm |npx|yarn |node -e|git |powershell|dcg|\bselect\b|create table|drop table|set-content|get-content|select-string|test-path|remove-item|new-item|add-content|get-childitem|\.cjs|set_config|stdout|stderr|exit\s+(?:code|\d+)|vitest|tsconfig|require\(|conninfo|\btsx\b|\btsc\b|\.config\.|\.d\.ts|line \d|lines \d|\btemp\b|\bprobe\b|\bbase64\b|here-string|worktree|psql|postgres|app_user|\brls\b|\bdiff\b|\bnode\b|\ball\s+\d+\b|\.\w+\.(?:ts|js|json|sql|md)\b/i

const THOUGHT_LEADING_VERB =
  /^(?:run|rerun|re-run|check|read|review|inspect|compare|verify|confirm|ensure|test|write|implement|add|update|fix|create|commit|stage|generate|migrate|explore|search|find|trace|prove|validate|audit|keep|use|make|investigate|look|analy[sz]e|prepare|finish|clean|record|report|note|start|continue|walk|go through|double-check|sanity-check)\b/i

const THOUGHT_INTERJECTION = /^(?:wait|actually|hmm|huh|ah|oh|oops|ugh|meh|weird|welp|whoa|okay|ok|alright|interesting|good|great|nice|yes|no|sure)\b/i

function cleanThought(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const text = trimmed
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!text || text.startsWith("{")) return null
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !TECH_OR_COMMAND.test(s) && !/:\s*\d/.test(s) && !/^\(?\d+[.)]\s/.test(s))
  const filler = /^(?:okay|ok|good|great|nice|alright|so|now|then|next|well|interesting)[,.:!\s—–-]+/i
  const lead = /^(?:now\s+)?(?:let me|let's|let us|i'll|i will|i'm going to|i am going to|i need to|we need to|need to|we should|we can|time to|time for)\s+/i
  for (const sentence of sentences) {
    if (THOUGHT_INTERJECTION.test(sentence)) continue
    let out = sentence.replace(filler, "").replace(lead, "").replace(filler, "").replace(lead, "").replace(/[.!?]+$/, "").trim()
    if (out.length < 14 || out.length > LABEL_MAX) continue
    if (!THOUGHT_LEADING_VERB.test(out)) continue
    out = out.charAt(0).toUpperCase() + out.slice(1)
    return out
  }
  return null
}

function packClauses(parts: string[], sep: string): string {
  let out = ""
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!out && part.length < 8 && i < parts.length - 1) continue
    if (out && part.length < 8 && i < parts.length - 1) continue
    const candidate = out ? `${out}${sep}${part}` : part
    if (candidate.length > LABEL_MAX) return out
    out = candidate
  }
  return out
}

/** Turn a human crew_update note into one clean narration line without dangling ellipses. */
function cleanNote(raw: string): string {
  let t = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  t = t.replace(/\s+on\s+crew\/[^\s;.,]+/i, "").replace(/\s*\([0-9a-f]{7,40}\)/gi, "")
  t = t.replace(/[.;]+$/, "")
  if (t.length <= LABEL_MAX) return t
  const sentences = t
    .split(/(?<=[.!?])\s+|\s*;\s*|\s+[—–]\s+/)
    .map((p) => p.trim().replace(/[.!?;,]+$/, ""))
    .filter(Boolean)
  const packed = packClauses(sentences, " · ")
  if (packed && packed.length >= 14) return clip(packed, LABEL_MAX)
  const clauses = sentences[0]
    .split(/,\s+/)
    .map((p) => p.trim().replace(/[.!?;,]+$/, ""))
    .filter(Boolean)
  const packedClauses = packClauses(clauses, ", ")
  if (packedClauses) return clip(packedClauses, LABEL_MAX)
  if (packed) return clip(packed, LABEL_MAX)
  return clip(sentences[0], LABEL_MAX)
}

// ---------------------------------------------------------------------------
// Narrative beats
// ---------------------------------------------------------------------------

function joinWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ""
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
}

function uniq(items: string[]): string[] {
  return [...new Set(items.filter((x) => x.length > 0))]
}

function writeLabel(intents: Intent[], forceUpdated: boolean): string {
  const objects: string[] = []
  let sawUpdated = forceUpdated
  for (const i of intents) {
    const m = /^(\w+)\s+(.*)$/.exec(i.phrase)
    if (m) {
      if (m[1].toLowerCase() === "updated") sawUpdated = true
      objects.push(m[2])
    } else {
      objects.push(i.phrase)
    }
  }
  const count = new Map<string, number>()
  for (const o of objects) count.set(o, (count.get(o) ?? 0) + 1)
  const ranked = uniq(objects)
    .map((o, idx) => ({ o, idx, n: count.get(o) ?? 0 }))
    .sort((a, b) => b.n - a.n || a.idx - b.idx)
    .slice(0, 3)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.o)
  return clip(`${sawUpdated ? "Updated" : "Wrote"} ${joinWords(ranked)}`, LABEL_MAX)
}

function verifyTokens(intents: Intent[]): string[] {
  const set = new Set<string>()
  for (const i of intents) {
    const p = i.phrase.toLowerCase()
    if (p.includes("test")) set.add("tests")
    if (p.includes("typecheck")) set.add("typecheck")
    if (p.includes("migration")) set.add("migrations")
    if (p.includes("build")) set.add("build")
    if (p.includes("lint")) set.add("lint")
    if (p.includes("qa probe")) set.add("QA probes")
  }
  return [...set]
}

function inspectLabel(intents: Intent[]): string {
  const buckets = new Set<string>()
  for (const i of intents) {
    if (/docs|plan/i.test(i.phrase)) buckets.add("plan")
    if (/config|env|workspace/i.test(i.phrase)) buckets.add("config")
    if (/tests/i.test(i.phrase)) buckets.add("tests")
    if (/database|migration/i.test(i.phrase)) buckets.add("code")
    if (/source files|code changes|project files/i.test(i.phrase)) buckets.add("code")
  }
  if (buckets.has("plan") || buckets.size >= 2) return "Reviewed the plan and project setup"
  if (buckets.has("tests")) return "Reviewed the tests"
  if (buckets.has("code")) return "Reviewed the codebase"
  return "Inspected the project"
}

interface Beat {
  macro: "note" | "inspect" | "setup" | "write" | "verify"
  sub?: "tests" | "code" | "fix"
  step: AgentStep
  at?: number
  details: string[]
  intents: Intent[]
  score: number
}

function detailOf(details: string[]): string | undefined {
  const clean = uniq(details.map((d) => d.replace(/\s+/g, " ").trim()))
  return clean.length > 0 ? clip(clean.join(" · "), DETAIL_MAX) : undefined
}

function chunkMessages(messages: MessageRecord[]): Array<{ at?: number; intents: Intent[]; reasoning: string[] }> {
  const out: Array<{ at?: number; intents: Intent[]; reasoning: string[] }> = []
  for (const m of messages) {
    if (m.role !== "assistant") continue
    const tools = Array.isArray(m.tools) ? m.tools : []
    const intents: Intent[] = []
    for (const t of tools) {
      const intent = intentForTool(str(t?.name) ?? "", t?.input, str(t?.status))
      // Failed/probe noise (blocked shell commands, rejected writes) is left out of the narrative.
      if (intent && !intent.error) intents.push(intent)
    }
    const reasoning = Array.isArray(m.reasoning) ? m.reasoning.filter((r) => typeof r === "string" && r.trim().length > 0) : []
    const hasText = (m.text ?? "").trim().length > 0
    const at = typeof m.at === "number" && Number.isFinite(m.at) ? m.at : undefined
    if (intents.length === 0) {
      if (reasoning.length > 0 && !hasText) {
        const prev = out[out.length - 1]
        if (prev) prev.reasoning.push(...reasoning)
      }
      continue
    }
    out.push({ ...(at !== undefined ? { at } : {}), intents, reasoning })
  }
  return out
}

function buildBeats(messages: MessageRecord[]): Beat[] {
  const chunks = chunkMessages(messages)
  const beats: Beat[] = []
  let leadingInspect: Beat | null = null
  let lastWrite: Beat | null = null
  let fixBeat: Beat | null = null
  let lastVerify: Beat | null = null
  let finalVerify: Beat | null = null
  let mainCodeWritten = false
  let fixMode = false
  let verifySinceLastWrite = false
  let workStarted = false

  const pushNote = (intent: Intent, at?: number) => {
    const label = cleanNote(intent.phrase)
    beats.push({
      macro: "note",
      step: {
        kind: "note",
        label,
        ...(intent.detail ? { detail: intent.detail } : {}),
        ...(at !== undefined ? { at } : {}),
      },
      ...(at !== undefined ? { at } : {}),
      details: intent.detail ? [intent.detail] : [],
      intents: [intent],
      score: 5,
    })
    // A human update starts a fresh write/verify group, but later small fixes
    // still belong to the same fix milestone.
    lastWrite = null
    lastVerify = null
    verifySinceLastWrite = false
  }

  const mergeIntentsIntoWrite = (target: Beat, intents: Intent[], reasoning: string[]) => {
    target.intents.push(...intents)
    target.details.push(...reasoning)
    const detail = detailOf(target.details)
    target.step = {
      kind: "edit",
      label: writeLabel(target.intents, target.sub === "fix"),
      ...(detail ? { detail } : {}),
      ...(target.at !== undefined ? { at: target.at } : {}),
    }
  }

  const addWrite = (intents: Intent[], at: number | undefined, reasoning: string[], fix: boolean) => {
    const isFix = fix || fixMode
    if (isFix) {
      fixMode = true
      if (fixBeat) {
        mergeIntentsIntoWrite(fixBeat, intents, reasoning)
      } else {
        const details = [...reasoning]
        const detail = detailOf(details)
        fixBeat = {
          macro: "write",
          sub: "fix",
          at,
          step: {
            kind: "edit",
            label: writeLabel(intents, true),
            ...(detail ? { detail } : {}),
            ...(at !== undefined ? { at } : {}),
          },
          details,
          intents: [...intents],
          score: 4,
        }
        beats.push(fixBeat)
        lastWrite = fixBeat
      }
    } else {
      const hasTests = intents.some((i) => /test/i.test(i.phrase))
      const sub: "tests" | "code" = hasTests && !intents.some((i) => !/test/i.test(i.phrase)) ? "tests" : "code"
      const existing = lastWrite && !verifySinceLastWrite && lastWrite.sub === sub ? lastWrite : null
      if (existing) {
        mergeIntentsIntoWrite(existing, intents, reasoning)
      } else {
        const details = [...reasoning]
        const detail = detailOf(details)
        const beat: Beat = {
          macro: "write",
          sub,
          at,
          step: {
            kind: "edit",
            label: writeLabel(intents, false),
            ...(detail ? { detail } : {}),
            ...(at !== undefined ? { at } : {}),
          },
          details,
          intents: [...intents],
          score: 4,
        }
        beats.push(beat)
        lastWrite = beat
      }
      if (sub === "code") mainCodeWritten = true
    }
    lastVerify = null
    verifySinceLastWrite = false
  }

  const makeVerifyStep = (
    intents: Intent[],
    reasoning: string[],
    at: number | undefined,
    forceAction = false,
    prefix?: string,
  ): AgentStep => {
    if (!forceAction) {
      for (const raw of reasoning) {
        const thought = cleanThought(raw)
        if (thought) {
          const detail = detailOf([raw])
          return { kind: "thought", label: thought, ...(detail ? { detail } : {}), ...(at !== undefined ? { at } : {}) }
        }
      }
    }
    const tokens = verifyTokens(intents)
    const words = tokens.length > 0 ? tokens : ["the checks"]
    return {
      kind: "shell",
      label: clip(`${prefix ?? (fixMode ? "Verified" : "Ran")} ${joinWords(words)}`, LABEL_MAX),
      ...(at !== undefined ? { at } : {}),
    }
  }

  const addVerify = (intents: Intent[], at: number | undefined, reasoning: string[]) => {
    if (fixMode) {
      // Every verification after the first fix collapses into one closing milestone.
      if (finalVerify) {
        finalVerify.intents.push(...intents)
        finalVerify.details.push(...reasoning)
        if (at !== undefined) finalVerify.at = at
        finalVerify.step = makeVerifyStep(finalVerify.intents, [], finalVerify.at, true, "Verified")
      } else {
        const details = [...reasoning]
        finalVerify = {
          macro: "verify",
          at,
          step: makeVerifyStep(intents, [], at, true, "Verified"),
          details,
          intents: [...intents],
          score: 3,
        }
        beats.push(finalVerify)
      }
      lastWrite = null
      lastVerify = null
      verifySinceLastWrite = true
      return
    }
    if (lastVerify) {
      lastVerify.intents.push(...intents)
      lastVerify.details.push(...reasoning)
      lastVerify.step = makeVerifyStep(lastVerify.intents, lastVerify.details, lastVerify.at)
    } else {
      const details = [...reasoning]
      lastVerify = {
        macro: "verify",
        at,
        step: makeVerifyStep(intents, reasoning, at),
        details,
        intents: [...intents],
        score: 3,
      }
      beats.push(lastVerify)
    }
    lastWrite = null
    verifySinceLastWrite = true
  }

  for (const chunk of chunks) {
    const { intents, reasoning, at } = chunk
    const notes = intents.filter((i) => i.cat === "note")
    for (const n of notes) pushNote(n, at)
    const work = intents.filter((i) => i.cat !== "note")
    if (work.length === 0) continue

    const writeIntents: Intent[] = work
      .filter((i) => i.cat === "write")
      .concat(
        work
          .filter((i) => i.cat === "db" && /Generated/i.test(i.phrase))
          .map((i) => ({ cat: "write" as const, phrase: "Wrote migrations", kind: "edit" as const, ...(i.detail ? { detail: i.detail } : {}) })),
      )
    const verifyIntents = work.filter((i) => i.cat === "verify")
    const setupIntents = work.filter((i) => i.cat === "setup" && /Installed/i.test(i.phrase))

    if (writeIntents.length === 0 && verifyIntents.length === 0 && setupIntents.length === 0) {
      // Inspections lead the story once, then stay out of the short narrative.
      if (workStarted) continue
      const inspectIntents = work.filter((i) => i.cat === "read" || i.cat === "git" || i.cat === "other")
      if (inspectIntents.length === 0) continue
      if (leadingInspect) {
        leadingInspect.intents.push(...inspectIntents)
        leadingInspect.details.push(...reasoning)
        const detail = detailOf(leadingInspect.details)
        leadingInspect.step = {
          kind: "read",
          label: inspectLabel(leadingInspect.intents),
          ...(detail ? { detail } : {}),
          ...(leadingInspect.at !== undefined ? { at: leadingInspect.at } : {}),
        }
      } else {
        const details = [...reasoning]
        const detail = detailOf(details)
        leadingInspect = {
          macro: "inspect",
          at,
          step: {
            kind: "read",
            label: inspectLabel(inspectIntents),
            ...(detail ? { detail } : {}),
            ...(at !== undefined ? { at } : {}),
          },
          details,
          intents: [...inspectIntents],
          score: 1,
        }
        beats.push(leadingInspect)
      }
      continue
    }

    workStarted = true

    if (setupIntents.length > 0) {
      const existing = beats.find((b) => b.macro === "setup")
      if (existing) {
        existing.intents.push(...setupIntents)
      } else {
        beats.push({
          macro: "setup",
          at,
          step: { kind: "shell", label: "Installed dependencies", ...(at !== undefined ? { at } : {}) },
          details: [...reasoning],
          intents: [...setupIntents],
          score: 2,
        })
      }
    }

    if (writeIntents.length > 0) {
      const isFix = fixMode || (mainCodeWritten && verifySinceLastWrite)
      addWrite(writeIntents, at, reasoning, isFix)
    }

    if (verifyIntents.length > 0) {
      addVerify(verifyIntents, at, reasoning)
    }
  }

  return beats
}

function compactBeats(beats: Beat[]): Beat[] {
  if (beats.length <= MAX_STEPS) return beats
  const keep = new Set<number>([0, beats.length - 1])
  const ranked = beats
    .map((b, i) => ({ i, score: b.macro === "verify" ? 4 : b.score }))
    .filter((x) => !keep.has(x.i))
    .sort((a, b) => b.score - a.score || b.i - a.i)
  for (const r of ranked) {
    if (keep.size >= MAX_STEPS) break
    keep.add(r.i)
  }
  return [...keep].sort((a, b) => a - b).map((i) => beats[i])
}

function cleanReport(text: string): string {
  let t = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  const verdict = /\bverdict\s*:?\s*(pass|fail)\b/i.exec(t)?.[1]?.toLowerCase()
  t = t.replace(/\s+on\s+crew\/[^\s;.,]+/i, "")
  t = t.replace(/\s+[—–]\s+.*$/, "")
  t = t.replace(/\s+-\s+commit\b.*$/i, "")
  const first = firstSentence(t).replace(/[.!?]+$/, "").trim()
  const base = clip(first || t, LABEL_MAX - 12)
  if (verdict && !new RegExp(verdict, "i").test(base)) return `${base} — ${verdict}`
  return base
}

/** Derive the narrative bead summary for one agent session from its ordered messages. */
export function stepsFromMessages(messages: MessageRecord[]): AgentStep[] {
  const beats = compactBeats(buildBeats(messages))
  const steps: AgentStep[] = beats.map((b) => b.step)

  // A closing note that already says the work finished or records the verdict stands in for the report.
  const last = steps[steps.length - 1]
  const noteCoversOutcome = last?.kind === "note" && /(done|complete|finished|passed|verdict|committed)/i.test(last.label)
  if (!noteCoversOutcome) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role !== "assistant") continue
      const text = (m.text ?? "").trim()
      if (text.length < 4) continue
      const label = cleanReport(text)
      if (!label) break
      steps.push({
        kind: "report",
        label: clip(`Reported: ${label}`, LABEL_MAX + 10),
        detail: clip(text, DETAIL_MAX),
        ...(m.at !== undefined ? { at: m.at } : {}),
      })
      break
    }
  }
  return steps
}
