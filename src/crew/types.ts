/**
 * Crew domain types — mirrors spec §10 (data model) and §8.2 (config).
 * No token, cost or usage fields exist anywhere in this model.
 */

export type RoleKey = "researcher" | "developer" | "devops" | "reviewer" | "qa"
export type DispatchRole = "developer" | "devops" | "researcher"
export type Role = "coordinator" | RoleKey | "subagent"
export type AgentState = "idle" | "thinking" | "tool" | "blocked" | "waiting" | "done" | "failed"

export type TaskStage =
  | "queued"
  | "building"
  | "reviewing"
  | "review_passed"
  | "merging"
  | "qa_running"
  | "done"
  | "failed"
  | "abandoned"

export type TaskHealth = "ok" | "stalled"

export type ModelRef = { providerID: string; id: string }

export type RoleModel = {
  model: string | null
  source: "session" | "project" | "default" | "coordinator"
}

export interface AgentNode {
  sessionID: string
  /** Parent session (real parentID or metadata.crew.parentID); the root's parentID is its rootID. */
  parentID: string
  rootID: string
  /** True when the session is part of a Crew workflow (metadata.crew present). */
  crew: boolean
  role: Role
  /** "@api-tests" for workers/native subagents, "coordinator" for the root. */
  name: string
  label?: string
  agent: string
  model?: ModelRef
  state: AgentState
  /** Automatic plain-language line derived from events. */
  activity: string
  /** Last agent-written crew_update line. */
  presence?: { text: string; at: number }
  /** Set while blocked on a permission or form. */
  waitingOn?: "coordinator" | "user"
  /** On the coordinator node: worker asks awaiting its decision. */
  pendingAsks?: number
  tool?: { name: string; since: number; status: "running" | "ok" | "error" }
  taskID?: string
  worktree?: { name: string; branch: string; directory: string }
  time: { startedAt?: number; createdAt?: number; updatedAt: number; endedAt?: number }
  /** Last assistant text excerpt. */
  report?: string
  /** Touched paths (from edit/write tool inputs), capped at 20. */
  files: string[]
}

export interface CrewTask {
  /** "T-3" */
  id: string
  rootID: string
  title: string
  brief: string
  /** Advisory ownership list from crew_dispatch. */
  files: string[]
  /** Dispatch role: developers and devops get a worktree; researchers run read-only in the checkout. */
  role?: DispatchRole
  stage: TaskStage
  health: TaskHealth
  /** "worker session missing" | "worktree missing" | "worker failed" */
  stalledReason?: string
  /** 1, 2, ... (crew_retry starts a new attempt). */
  attempt: number
  workerSessionID?: string
  reviewerSessionID?: string
  qaSessionID?: string
  /** Model used for this attempt's worker. */
  model?: ModelRef
  worktree?: { name: string; branch: string; directory: string; target: string }
  review?: { verdict: "pending" | "pass" | "fail"; notes: string; round: number }
  merge?: { commit?: string; notes?: string }
  qa?: {
    status: "pending" | "running" | "passed" | "failed"
    /** Commands run by the plugin. */
    commands: { command: string; exitCode: number | null; outputTail: string }[]
    agentVerdict?: "pass" | "fail"
    /** Evidence paths / checks reported by the QA agent. */
    checks?: string[]
    /** True when roles.qa.commands is empty, so the QA agent's verdict alone decides. */
    agentOnly?: boolean
    notes: string
  }
  /** Reason the current attempt failed. */
  failure?: string
  /** History of failed attempts. */
  attempts: { attempt: number; failure: string; at: number }[]
  time: { createdAt: number; updatedAt: number }
}

/**
 * A worker's pending need. Answered by the coordinator first; escalated to the
 * human only if the coordinator calls crew_escalate.
 */
export interface PendingAsk {
  /** "perm:<requestID>" | "form:<formID>" */
  id: string
  kind: "permission" | "question"
  rootID: string
  /** The worker session that is waiting. */
  sessionID: string
  agentName: string
  taskID?: string
  /** "@api-tests asks permission to run npm install" */
  title: string
  /** Resources / form field list. */
  detail?: string
  requestID?: string
  formID?: string
  escalated: boolean
  createdAt: number
}

/** A human-facing item. Only these enter "Needs you". */
export interface Need {
  id: string
  kind: "escalation" | "permission" | "question" | "config"
  rootID: string
  /** Where the human answers / opens. */
  sessionID: string
  agentName: string
  title: string
  detail?: string
  /** For Allow once / Deny buttons. */
  requestID?: string
  /** Links back to the PendingAsk. */
  askID?: string
  /** Choice buttons for an escalation. */
  options?: string[]
  /** Matches the waiting crew_escalate call. */
  escalationID?: string
  createdAt: number
}

export interface FeedEntry {
  id: string
  at: number
  sessionID?: string
  agentName: string
  role: Role
  kind: "status" | "tool" | "update" | "report" | "gate" | "escalation"
  text: string
}

export interface AgentSegment {
  sessionID: string
  kind: "work" | "tool" | "blocked" | "idle"
  start: number
  end: number
  label: string
}

/** One summarized bead in an agent's activity timeline ("Read 2 files", "Ran pnpm test", …). */
export type AgentStepKind = "thought" | "read" | "edit" | "search" | "shell" | "web" | "agent" | "note" | "report" | "other"

export interface AgentStep {
  kind: AgentStepKind
  /** Short past-tense summary shown on the bead. */
  label: string
  /** Longer tooltip detail (file list, command output context, full report). */
  detail?: string
  /** Timestamp of the assistant message that produced the step. */
  at?: number
  /** Number of underlying calls folded into this bead. */
  count?: number
  /** True when the tool reported an error. */
  error?: boolean
}

export interface CrewEvent {
  id: string
  type: string
  at: number
  data: Record<string, unknown>
}

export interface CrewSnapshot {
  rootID: string
  title: string
  /** One-sentence plan heading from `crew_plan` ("I'll build the redesign…"). */
  planHeading?: string
  directory: string
  version: number
  generatedAt: number
  /** Flat; the tree is built by grouping on parentID. */
  agents: AgentNode[]
  tasks: CrewTask[]
  /** Waiting on the coordinator (not escalated). */
  asks: PendingAsk[]
  /** Human-facing only. */
  needs: Need[]
  /** Newest first, max 200. */
  feed: FeedEntry[]
  models: Record<RoleKey, RoleModel>
  /** Model catalog ids ("providerID/modelID"), newest snapshot only, capped at 200. */
  availableModels?: string[]
  /** Set when the last state persist failed; cleared by the next successful persist. */
  persistError?: string
  totals: { working: number; waiting: number; blocked: number; done: number; failed: number }
}

// ---------------------------------------------------------------------------
// Config (.opencode/crew.json) — spec §8.2
// ---------------------------------------------------------------------------

export interface ResearcherRoleConfig {
  agent: string
  model: string | null
  instructions: string
}

export interface DeveloperRoleConfig {
  agent: string
  model: string | null
  maxParallel: number
}

export interface DevopsRoleConfig {
  agent: string
  model: string | null
  maxParallel: number
}

export interface ReviewerRoleConfig {
  agent: string
  model: string | null
  maxRounds: number
}

export interface QaRoleConfig {
  agent: string
  model: string | null
  commands: string[]
  browser: boolean
}

export interface CrewRolesConfig {
  researcher: ResearcherRoleConfig
  developer: DeveloperRoleConfig
  devops: DevopsRoleConfig
  reviewer: ReviewerRoleConfig
  qa: QaRoleConfig
}

export interface CrewConfig {
  /** Default for every crew role: "providerID/modelID"; null = coordinator's model. */
  model: string | null
  roles: CrewRolesConfig
  merge: { target: string | null; strategy: "merge" | "squash" }
  worktrees: { branchPrefix: string }
}
