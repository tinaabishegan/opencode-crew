import type { MessageRecord } from "./deps.ts"
import { firstSentence, shortPath } from "./describe.ts"
import type { AgentStep, AgentStepKind } from "./types.ts"

/**
 * Turn an agent's session messages into a compact string of bead steps:
 * grouped reads/searches/edits, each shell command, web lookups, delegation,
 * presence updates, and the final report sentence. Pure and deterministic so
 * the GUI can render an agent's activity as a bead timeline for both live and
 * long-finished hydrated sessions.
 */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined)

const MAX_STEPS = 18
const HEAD_STEPS = 5
const TAIL_STEPS = 8
const LABEL_MAX = 64
const DETAIL_MAX = 260
const MERGE_KINDS = new Set<AgentStepKind>(["read", "edit", "search"])

function clip(text: string, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim()
  if (s.length <= max) return s
  return s.slice(0, Math.max(0, max - 1)) + "…"
}

function toolKind(name: string): AgentStepKind | null {
  switch (name.toLowerCase()) {
    case "read":
    case "read_file":
      return "read"
    case "edit":
    case "write":
    case "apply_patch":
    case "patch":
    case "multi_edit":
      return "edit"
    case "grep":
    case "glob":
    case "search":
    case "list":
      return "search"
    case "bash":
    case "shell":
    case "execute":
      return "shell"
    case "webfetch":
    case "websearch":
      return "web"
    case "task":
      return "agent"
    case "question":
      return "note"
    case "crew_update":
      return "note"
    case "todowrite":
    case "skill":
    case "crew_plan":
    case "crew_dispatch":
      // Planning and skill loading are meta steps, not "what it did" for the task.
      return null
    default:
      return name.trim().length > 0 ? "other" : null
  }
}

function fileOf(input: unknown): string | undefined {
  if (!isObj(input)) return undefined
  return str(input.path) ?? str(input.filePath) ?? str(input.file) ?? str(input.file_path)
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url
  } catch {
    return url
  }
}

type RawStep = AgentStep & { items?: string[] }

function rawToolStep(name: string, input: unknown, at: number | undefined, status: string | undefined): RawStep | null {
  const kind = toolKind(name)
  if (!kind) return null
  const error = status === "error" || status === "failed"
  switch (kind) {
    case "read": {
      const path = fileOf(input)
      return { kind, label: path ? `Read ${shortPath(path)}` : "Read a file", at, ...(path ? { detail: path, items: [path] } : { items: [] }) }
    }
    case "edit": {
      const path = fileOf(input)
      const write = name.toLowerCase() === "write"
      const verb = write ? "Wrote" : "Edited"
      return {
        kind,
        label: path ? `${verb} ${shortPath(path)}` : verb + " a file",
        at,
        ...(path ? { detail: path, items: [path] } : { items: [] }),
        ...(error ? { error: true } : {}),
      }
    }
    case "search": {
      const pattern = isObj(input) ? (str(input.pattern) ?? str(input.query) ?? str(input.path)) : undefined
      return {
        kind,
        label: pattern ? `Searched ${clip(pattern, 36)}` : "Searched the codebase",
        at,
        ...(pattern ? { detail: pattern, items: [pattern] } : { items: [] }),
      }
    }
    case "shell": {
      const command = isObj(input) ? str(input.command) : undefined
      return {
        kind,
        label: command ? `Ran ${clip(command, 48)}` : "Ran a command",
        at,
        ...(command ? { detail: command } : {}),
        ...(error ? { error: true } : {}),
      }
    }
    case "web": {
      const target = isObj(input) ? (str(input.url) ? hostOf(str(input.url)!) : str(input.query)) : undefined
      return {
        kind,
        label: target ? `Looked up ${clip(target, 40)}` : "Looked something up",
        at,
        ...(target ? { detail: target } : {}),
      }
    }
    case "agent": {
      const sub = isObj(input) ? (str(input.subagent_type) ?? str(input.subagent)) : undefined
      const desc = isObj(input) ? str(input.description) : undefined
      return {
        kind,
        label: sub ? `Delegated to @${clip(sub, 30)}` : "Delegated to a subagent",
        at,
        ...(desc ? { detail: desc } : {}),
      }
    }
    case "note": {
      if (name.toLowerCase() === "crew_update") {
        const text = isObj(input) ? str(input.text) : undefined
        if (!text) return null
        return { kind: "note", label: `Update: ${clip(text, 44)}`, detail: text, at }
      }
      const q = isObj(input) ? str(input.question) : undefined
      return { kind: "note", label: q ? `Asked: ${clip(q, 44)}` : "Asked a question", ...(q ? { detail: q } : {}), at }
    }
    default:
      return { kind: "other", label: `Used ${clip(name, 40)}`, at }
  }
}

function summarizeGroup(group: RawStep[]): AgentStep {
  const first = group[0]
  const count = group.length
  if (count === 1) {
    const { items: _items, ...step } = first
    return step
  }
  const items = group.flatMap((g) => g.items ?? [])
  const uniq = [...new Set(items)]
  const detail = uniq.length > 0 ? uniq.join(" · ") : group.map((g) => g.label).join(" · ")
  const error = group.some((g) => g.error) ? { error: true } : {}
  const at = group[group.length - 1].at ?? first.at
  const atField = at !== undefined ? { at } : {}
  switch (first.kind) {
    case "read":
      return {
        kind: "read",
        label: uniq.length > 0 ? `Read ${uniq.length} file${uniq.length === 1 ? "" : "s"}` : `Read ${count} times`,
        detail: clip(detail, DETAIL_MAX),
        count,
        ...atField,
        ...error,
      }
    case "edit":
      return {
        kind: "edit",
        label: uniq.length > 0 ? `Edited ${uniq.length} file${uniq.length === 1 ? "" : "s"}` : `Edited ${count} times`,
        detail: clip(detail, DETAIL_MAX),
        count,
        ...atField,
        ...error,
      }
    default:
      return {
        kind: first.kind,
        label: first.kind === "search" ? `Searched ${count} times` : `Searched the codebase`,
        detail: clip(detail, DETAIL_MAX),
        count,
        ...atField,
        ...error,
      }
  }
}

/** Fold adjacent same-kind reads/edits/searches into one bead. */
function foldGroups(raw: RawStep[]): AgentStep[] {
  const out: AgentStep[] = []
  let pending: RawStep[] = []
  const flush = () => {
    if (pending.length === 0) return
    out.push(summarizeGroup(pending))
    pending = []
  }
  for (const step of raw) {
    const last = pending[pending.length - 1]
    if (last && step.kind === last.kind && MERGE_KINDS.has(step.kind)) {
      pending.push(step)
      continue
    }
    flush()
    pending = [step]
  }
  flush()
  return out
}

/** Keep the beginning and end of a long step list, folding the middle into one bead. */
function compactSteps(steps: AgentStep[]): AgentStep[] {
  if (steps.length <= MAX_STEPS) return steps
  const head = steps.slice(0, HEAD_STEPS)
  const tail = steps.slice(steps.length - TAIL_STEPS)
  const middle = steps.slice(HEAD_STEPS, steps.length - TAIL_STEPS)
  const kinds = new Set(middle.map((s) => s.kind))
  const label = kinds.size === 1 ? `… ${middle.length} more ${[...kinds][0]} steps` : `… ${middle.length} more steps`
  return [
    ...head,
    {
      kind: "note",
      label,
      detail: middle.map((s) => s.label).join(" · "),
      ...(middle[0]?.at !== undefined ? { at: middle[0].at } : {}),
      count: middle.length,
    },
    ...tail,
  ]
}

/** Derive the bead summary for one agent session from its ordered messages. */
export function stepsFromMessages(messages: MessageRecord[]): AgentStep[] {
  const raw: RawStep[] = []
  for (const m of messages) {
    const tools = Array.isArray(m.tools) ? m.tools : []
    for (const t of tools) {
      const name = str(t?.name) ?? ""
      const status = str(t?.status)
      const step = rawToolStep(name, t?.input, m.at, status)
      if (step) raw.push(step)
    }
  }
  const folded = foldGroups(raw)
  // The final non-empty assistant text is the report bead; earlier narration is skipped.
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== "assistant") continue
    const text = (m.text ?? "").trim()
    if (text.length < 4) continue
    const sentence = firstSentence(text)
    folded.push({
      kind: "report",
      label: `Reported: ${clip(sentence, LABEL_MAX - 10)}`,
      detail: clip(text.length > DETAIL_MAX ? text.slice(text.length - DETAIL_MAX) : text, DETAIL_MAX),
      ...(m.at !== undefined ? { at: m.at } : {}),
    })
    break
  }
  return compactSteps(folded)
}
