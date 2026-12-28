import type { AgentState, ModelRef, Role as CrewRole, WaitingOn } from "./lib/types.ts"
import type { FeedToast } from "./lib/feed.ts"

/**
 * Colour and glyph vocabulary for the Crew panel. Everything resolves through
 * semantic tokens (no raw hex) so the panel follows the host theme.
 */

export function roleColor(role: CrewRole): Color {
  switch (role) {
    case "coordinator":
      return "accent"
    case "researcher":
      return "status-info"
    case "developer":
      return "avatar-purple"
    case "reviewer":
      return "status-warning"
    case "qa":
      return "status-success"
    case "subagent":
    default:
      return "text-weak"
  }
}

/** Status glyph: ● working, ◐ waiting/blocked-on-coordinator, ⚠ needs you, ✓ done, ✕ failed, ○ idle. */
export function stateGlyph(state: AgentState, waitingOn?: WaitingOn): string {
  switch (state) {
    case "thinking":
    case "tool":
      return "●"
    case "blocked":
      return waitingOn === "user" ? "⚠" : "◐"
    case "waiting":
      return "◐"
    case "done":
      return "✓"
    case "failed":
      return "✕"
    case "idle":
    default:
      return "○"
  }
}

export function stateColor(state: AgentState, waitingOn?: WaitingOn): Color {
  switch (state) {
    case "blocked":
      return waitingOn === "user" ? "status-warning" : "text-weak"
    case "done":
      return "status-success"
    case "failed":
      return "status-danger"
    case "thinking":
    case "tool":
      return "status-info"
    case "idle":
    case "waiting":
    default:
      return "text-weak"
  }
}

export function roleLabel(role: CrewRole): string {
  switch (role) {
    case "coordinator":
      return "coordinator"
    case "researcher":
      return "researcher"
    case "developer":
      return "developer"
    case "reviewer":
      return "reviewer"
    case "qa":
      return "QA"
    case "subagent":
    default:
      return "subagent"
  }
}

/** Short model label: just the model id, or "inherited" when unset. */
export function modelShort(model?: ModelRef | null): string {
  if (!model) return "inherited"
  return model.id
}

export function tooltipText(...lines: Array<string | undefined | null | false>): string {
  return lines.filter((l): l is string => typeof l === "string" && l.length > 0).join("\n")
}

/** Titlebar pill icon: the crew worktree glyph; the label itself carries the counts. */
export function pillIcon(): IconName {
  return "outline-worktree"
}

/** Host toast variant for a feed toast tone. */
export function toastVariant(tone: FeedToast["tone"]): ToastVariant {
  return tone === "error" ? "error" : "success"
}
