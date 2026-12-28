import type { AgentState, ModelRef, Role as CrewRole, WaitingOn } from "./lib/types.ts"
import type { FeedToast } from "./lib/feed.ts"
import { ROLE_COLORS, ROLE_ICONS, ROLE_LABELS } from "./lib/roles.ts"
import { stateLabel } from "./lib/selectors.ts"
import {
  CREW as CREW_PALETTE,
  roleAccent as roleAccentHex,
  roleBlockFill as roleBlockFillHex,
  stateAccent as stateAccentHex,
} from "./lib/palette.ts"

/**
 * Colour and glyph vocabulary for the Crew panel. Everything resolves through
 * semantic tokens (no raw hex) so the panel follows the host theme.
 */

export function roleColor(role: CrewRole): Color {
  return ROLE_COLORS[role] ?? "text-weak"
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
  return ROLE_LABELS[role] ?? "subagent"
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

/**
 * Bough board palette (design reference: docs/ui-concepts/more.html, board F).
 * Surfaces, body text and hairlines stay on host semantic tokens; these few
 * muted accents carry the tree's meaning: brass = human decision / blocked
 * branch, sage = done, steel = working, danger = failed.
 */
export const BOUGH = {
  // brass (human decision, blocked branch, ready-to-merge gate)
  brass: "#c9a45c",
  brassSoft: "#ddc08a",
  brassInk: "#1b1509",
  brassTitle: "#f0ebe1",
  brassCardBg: "#1c1b18",
  brassCardBorder: "#322c21",
  brassRule: "#2c261d",
  brassQuietBorder: "#3c3529",
  brassQuietText: "#cdbfa3",
  brassLine: "#5b4c30",
  brassStroke: "#6a5938",
  brassDisc: "#1e1d1a",
  // sage (done)
  sage: "#8fa88f",
  sageTick: "#6f8872",
  sageIcon: "#8da58e",
  sageDisc: "#1a1c1b",
  sageStroke: "#2f3431",
  sageName: "#9fa1a3",
  // steel (working / active)
  steel: "#93a6ba",
  steelTick: "#8093a6",
  steelIcon: "#d8d9db",
  steelLine: "#4e545c",
  steelDisc: "#1c1e21",
  // graphite hairlines, trunk, discs
  trunk: "#303237",
  spine: "#24262a",
  hairline: "#232427",
  hairlineSoft: "#202225",
  hubDisc: "#1d1f22",
  hubStroke: "#3c3f44",
  hubIcon: "#b9bbbe",
  nodeDisc: "#1c1e21",
  nodeStroke: "#36393e",
  idleDisc: "#191a1c",
  idleStroke: "#27292c",
  idleIcon: "#5d5f64",
  idleName: "#707277",
  selectedHalo: "#a9adb3",
  taskTrack: "#2a2c30",
  taskReady: "#b28f4e",
  tabUnderline: "#c9c9c6",
  failedDisc: "#1f1a1b",
  failedStroke: "#6a3a3a",
} as const

/**
 * Bold board palette for the chronological Overview: saturated role blocks for
 * phase cards, clear state colors for progress, quiet ink surfaces. The pure
 * values live in `lib/palette.ts` so Node tests can assert the vocabulary.
 */
export const CREW = CREW_PALETTE

/** Solid full-color block for each Crew role on the board. */
export function roleBlockFill(role: string | undefined): Color {
  return roleBlockFillHex(role)
}

/** Bright role tone for small marks, bead strokes and role text on dark board surfaces. */
export function roleAccent(role: string | undefined): Color {
  return roleAccentHex(role)
}

/** High-contrast state ink for dark board surfaces (text, glyphs and small marks). */
export function stateAccent(state: AgentState, waitingOn?: WaitingOn): Color {
  return stateAccentHex(state, waitingOn)
}

/** Role icon shown in a Bough bead: roles are read as glyphs, never text tags. */
export function roleIcon(role: CrewRole): IconName {
  return ROLE_ICONS[role] ?? "branch"
}

/** Capitalised state wording for the hub subline and inspector meta ("Thinking", "Needs you"). */
export function stateTitle(state: AgentState, waitingOn?: WaitingOn): string {
  const label = stateLabel(state, waitingOn)
  return label.length > 0 ? label[0].toUpperCase() + label.slice(1) : label
}

/** Host toast variant for a feed toast tone. */
export function toastVariant(tone: FeedToast["tone"]): ToastVariant {
  return tone === "error" ? "error" : "success"
}
