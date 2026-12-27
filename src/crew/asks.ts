import { oneLine } from "./describe.ts"
import { permissionTarget } from "./state.ts"
import type { AgentNode, CrewEvent, PendingAsk } from "./types.ts"

/**
 * Worker asks (spec §8.8): a worker's permission request or question becomes a
 * PendingAsk routed to the coordinator first. Only `crew_escalate` (Task 15)
 * turns one into a human-facing Need. This module builds the ask records from
 * host events and the short synthetic wake-up text the coordinator receives.
 */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined)

function isRootAgent(agent: AgentNode): boolean {
  return agent.role === "coordinator" || agent.sessionID === agent.rootID
}

function eventData(ev: CrewEvent): Obj {
  const raw = isObj(ev.data) ? ev.data : {}
  return raw
}

/**
 * PendingAsk for a non-root `permission.asked` event. Returns null for the root
 * session (its permission asks are the human's) and when the request id is
 * missing.
 */
export function askFromPermission(ev: CrewEvent, agent: AgentNode): PendingAsk | null {
  if (!agent || isRootAgent(agent)) return null
  const d = eventData(ev)
  const sid = str(d.sessionID)
  if (sid && sid !== agent.sessionID) return null
  const requestID = str(d.id) ?? str(d.requestID) ?? str(d.requestId)
  if (!requestID) return null
  const action = str(d.action) ?? "tool"
  const resources = Array.isArray(d.resources) ? d.resources.filter((r): r is string => typeof r === "string") : []
  const target = permissionTarget(action, resources)
  return {
    id: `perm:${requestID}`,
    kind: "permission",
    rootID: agent.rootID,
    sessionID: agent.sessionID,
    agentName: agent.name,
    ...(agent.taskID ? { taskID: agent.taskID } : {}),
    title: `${agent.name} asks permission to ${target}`,
    ...(resources.length > 0 ? { detail: resources.join("\n") } : {}),
    requestID,
    escalated: false,
    createdAt: Number.isFinite(ev.at) ? ev.at : 0,
  }
}

function formDetail(fields: unknown): string | undefined {
  if (!Array.isArray(fields)) return undefined
  const parts: string[] = []
  for (const f of fields) {
    if (!isObj(f)) continue
    const label = str(f.title) ?? str(f.key) ?? str(f.name)
    if (label) parts.push(label)
  }
  return parts.length > 0 ? parts.join("\n") : undefined
}

/**
 * PendingAsk for a non-root `form.created` event (a worker's question). Returns
 * null for the root session and when the form id is missing.
 */
export function askFromForm(ev: CrewEvent, agent: AgentNode): PendingAsk | null {
  if (!agent || isRootAgent(agent)) return null
  const d = eventData(ev)
  const form = isObj(d.form) ? d.form : d
  const sid = str(form.sessionID) ?? str(d.sessionID)
  if (sid && sid !== agent.sessionID) return null
  const formID = str(form.id) ?? str(d.formID) ?? str(d.formId)
  if (!formID) return null
  const title = oneLine(str(form.title) ?? str(form.name) ?? "Question", 80)
  const detail = formDetail(form.fields)
  return {
    id: `form:${formID}`,
    kind: "question",
    rootID: agent.rootID,
    sessionID: agent.sessionID,
    agentName: agent.name,
    ...(agent.taskID ? { taskID: agent.taskID } : {}),
    title: `${agent.name} asks: ${title}`,
    ...(detail ? { detail } : {}),
    formID,
    escalated: false,
    createdAt: Number.isFinite(ev.at) ? ev.at : 0,
  }
}

function stripPrefix(title: string, prefix: string): string {
  return title.startsWith(prefix) ? title.slice(prefix.length) : title
}

/**
 * One concise synthetic message for a worker ask. Names the worker (and task
 * when it has one), what it wants, the exact `crew_decide` call that answers
 * it and the `crew_escalate` route when the coordinator cannot decide.
 */
export function askWakeText(ask: PendingAsk): string {
  const who = ask.taskID ? `${ask.agentName} (${ask.taskID})` : ask.agentName
  if (ask.kind === "permission") {
    const req = ask.requestID ?? ask.id.replace(/^perm:/, "")
    const target = stripPrefix(ask.title, `${ask.agentName} asks permission to `)
    const where = ask.taskID ? " in its worktree" : ""
    return `Crew: ${who} asks permission to ${target}${where}. Allow: crew_decide({ requestID: "${req}", decision: "allow" }), deny: crew_decide({ requestID: "${req}", decision: "deny", message }), or crew_escalate({ requestID: "${req}", title, detail }).`
  }
  const id = ask.formID ?? ask.id.replace(/^form:/, "")
  const question = stripPrefix(ask.title, `${ask.agentName} asks: `)
  return `Crew: ${who} asks: ${question}. Answer: crew_decide({ formID: "${id}", decision: "answer", answer: { ... } }), or crew_escalate({ formID: "${id}", title, detail }).`
}
