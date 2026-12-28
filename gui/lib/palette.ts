import type { AgentState, WaitingOn } from "./types.ts"

/**
 * Pure board palette for the chronological Overview. Saturated role blocks
 * carry full-color phase cards, explicit state inks carry progress, and quiet
 * ink surfaces keep the dark board readable. Kept free of host ambient types so
 * plain-Node tests can assert the contrast vocabulary.
 */

export type BoardHex = `#${string}`

export const CREW = {
  bg: "#0d1117",
  rail: "#10151e",
  surface: "#151b26",
  surfaceRaised: "#1b2331",
  surfaceInset: "#101620",
  border: "#263041",
  borderSoft: "#1d2634",
  text: "#f3f6fa",
  textSoft: "#c6cfdd",
  textMuted: "#8794a8",
  textFaint: "#647086",
  done: "#16a34a",
  doneDeep: "#15803d",
  doneBright: "#22c55e",
  doneTint: "#0f2f21",
  doneBorder: "#1f6f4a",
  doneText: "#86efac",
  active: "#2563eb",
  activeBright: "#60a5fa",
  activeTint: "#13233f",
  activeBorder: "#2f5596",
  activeText: "#bfdbfe",
  warn: "#d97706",
  warnDeep: "#b45309",
  warnTint: "#3a2a10",
  warnBorder: "#7a5514",
  warnText: "#fcd34d",
  danger: "#dc2626",
  dangerTint: "#3a1519",
  dangerBorder: "#7f1d1d",
  dangerText: "#fca5a5",
  queued: "#334155",
  queuedTint: "#1a222f",
  queuedBorder: "#2d394d",
  queuedText: "#94a3b8",
  selection: "#93c5fd",
} as const satisfies Record<string, BoardHex>

/** Solid full-color block for each Crew role on the board (white text passes AA). */
export function roleBlockFill(role: string | undefined): BoardHex {
  switch (role) {
    case "developer":
      return "#4f46e5"
    case "reviewer":
      return "#c2410c"
    case "qa":
      return "#047857"
    case "devops":
      return "#b45309"
    case "researcher":
      return "#0e7490"
    case "coordinator":
      return "#2563eb"
    default:
      return "#475569"
  }
}

/** Bright role tone for small marks, bead strokes and role text on dark board surfaces. */
export function roleAccent(role: string | undefined): BoardHex {
  switch (role) {
    case "developer":
      return "#818cf8"
    case "reviewer":
      return "#fb923c"
    case "qa":
      return "#34d399"
    case "devops":
      return "#fbbf24"
    case "researcher":
      return "#22d3ee"
    case "coordinator":
      return "#60a5fa"
    default:
      return "#94a3b8"
  }
}

/** High-contrast state ink for dark board surfaces (text, glyphs and small marks). */
export function stateAccent(state: AgentState, _waitingOn?: WaitingOn): BoardHex {
  switch (state) {
    case "done":
      return CREW.doneBright
    case "failed":
      return CREW.dangerText
    case "blocked":
      return CREW.warnText
    case "thinking":
    case "tool":
    case "waiting":
      return CREW.activeBright
    case "idle":
    default:
      return CREW.textMuted
  }
}
