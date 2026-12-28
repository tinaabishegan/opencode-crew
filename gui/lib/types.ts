/**
 * GUI-side mirror of the CrewSnapshot JSON shape (spec §10).
 *
 * The GUI never imports from `src/`; this file is the contract between the
 * server half's RPC output and the panel selectors/views. Keep it JSON-only
 * (no Dates, Maps or functions) and free of host ambient types so it can be
 * typechecked and unit-tested with plain Node.
 */

export type Role = "coordinator" | "researcher" | "developer" | "devops" | "reviewer" | "qa" | "subagent"

export type AgentState = "idle" | "thinking" | "tool" | "blocked" | "waiting" | "done" | "failed"

export type WaitingOn = "coordinator" | "user"

export interface ModelRef {
  providerID: string
  id: string
}

export interface AgentWorktree {
  name: string
  branch: string
  directory: string
}

export interface AgentNode {
  sessionID: string
  parentID: string
  rootID: string
  crew: boolean
  role: Role
  name: string
  label?: string
  agent: string
  model?: ModelRef
  state: AgentState
  activity: string
  presence?: { text: string; at: number }
  waitingOn?: WaitingOn
  pendingAsks?: number
  tool?: { name: string; since: number; status: "running" | "ok" | "error" }
  taskID?: string
  worktree?: AgentWorktree
  time: { startedAt?: number; createdAt?: number; updatedAt: number; endedAt?: number }
  report?: string
  files: string[]
}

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

export interface TaskWorktree extends AgentWorktree {
  target: string
}

export interface TaskQaCommand {
  command: string
  exitCode: number | null
  outputTail: string
}

export interface CrewTask {
  id: string
  rootID: string
  title: string
  brief: string
  files: string[]
  role?: "developer" | "devops" | "researcher"
  stage: TaskStage
  health: "ok" | "stalled"
  stalledReason?: string
  attempt: number
  workerSessionID?: string
  reviewerSessionID?: string
  qaSessionID?: string
  model?: ModelRef
  worktree?: TaskWorktree
  review?: { verdict: "pending" | "pass" | "fail"; notes: string; round: number }
  merge?: { commit?: string; notes?: string }
  qa?: {
    status: "pending" | "running" | "passed" | "failed"
    commands: TaskQaCommand[]
    agentVerdict?: "pass" | "fail"
    checks?: string[]
    /** True when roles.qa.commands is empty, so the QA agent's verdict alone decides. */
    agentOnly?: boolean
    notes: string
  }
  failure?: string
  attempts: { attempt: number; failure: string; at: number }[]
  time: { createdAt: number; updatedAt: number }
}

export interface PendingAsk {
  id: string
  kind: "permission" | "question"
  rootID: string
  sessionID: string
  agentName: string
  taskID?: string
  title: string
  detail?: string
  requestID?: string
  formID?: string
  escalated: boolean
  createdAt: number
}

export type NeedKind = "escalation" | "permission" | "question" | "config"

export interface Need {
  id: string
  kind: NeedKind
  rootID: string
  sessionID: string
  agentName: string
  title: string
  detail?: string
  requestID?: string
  askID?: string
  options?: string[]
  escalationID?: string
  createdAt: number
}

export type SegmentKind = "work" | "tool" | "blocked" | "idle"

/** One timeline bar as returned by RPC `crew.timeline` (mirrors `AgentSegment` in src/crew/types.ts). */
export interface AgentSegment {
  sessionID: string
  kind: SegmentKind
  start: number
  end: number
  label: string
}

export type AgentStepKind = "thought" | "read" | "edit" | "search" | "shell" | "web" | "agent" | "note" | "report" | "other"

/** One bead of an agent's activity timeline (mirrors `AgentStep` in src/crew/types.ts). */
export interface AgentStep {
  kind: AgentStepKind
  label: string
  detail?: string
  at?: number
  count?: number
  error?: boolean
}

export type FeedKind = "status" | "tool" | "update" | "report" | "gate" | "escalation"

export interface FeedEntry {
  id: string
  at: number
  sessionID?: string
  agentName: string
  role: Role
  kind: FeedKind
  text: string
}

export type RoleModelSource = "session" | "project" | "default" | "coordinator"

export interface RoleModel {
  model: string | null
  source: RoleModelSource
}

export type ModelRoleKey = "researcher" | "developer" | "devops" | "reviewer" | "qa"

export interface CrewSnapshot {
  rootID: string
  title: string
  /** One-sentence plan heading from `crew_plan` ("I'll build the redesign…"). */
  planHeading?: string
  directory: string
  version: number
  generatedAt: number
  agents: AgentNode[]
  tasks: CrewTask[]
  asks: PendingAsk[]
  needs: Need[]
  feed: FeedEntry[]
  models: Record<ModelRoleKey, RoleModel>
  /** Model catalog ids ("providerID/modelID") for the Models select, capped at 200. */
  availableModels?: string[]
  /** Set when the last state persist failed; cleared by the next successful persist. */
  persistError?: string
  totals: { working: number; waiting: number; blocked: number; done: number; failed: number }
}

/** Actions the panel can send through RPC `act` (mirrors `ActInput` in src/rpc.ts). */
export type ActAction =
  | "allow_once"
  | "deny"
  | "interrupt"
  | "abandon"
  | "retry"
  | "set_model"
  | "answer_escalation"
  | "dismiss"

export interface ActInput {
  sessionID: string
  action: ActAction
  targetID?: string
  payload?: Record<string, unknown>
}

export interface ActResult {
  ok: boolean
  error?: string
}
