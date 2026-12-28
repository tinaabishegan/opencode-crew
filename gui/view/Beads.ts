import ui from "@opencode/ui"
import type { Bead, BeadTimeline } from "../lib/beads.ts"
import { BOUGH, roleColor } from "../theme.ts"
import type { Role } from "../lib/types.ts"

/**
 * Narrative bead-string renderers for an agent's timeline summary: a cord
 * threaded through a start bead, one bead per human-readable moment (thoughts,
 * actions, notes, report) and an end bead. Every bead is shown — nothing is
 * hidden behind a "+N more steps" placeholder.
 */

const VERTICAL_ROW_H = 28
const VERTICAL_CORD_X = 8
const VERTICAL_BEAD_Y = 14
const LOADING_H = 16
const EMPTY_H = 18

export function beadTone(bead: Bead, role?: Role): Color {
  if (bead.error) return "status-danger"
  switch (bead.kind) {
    case "start":
      return role ? roleColor(role) : BOUGH.steel
    case "end":
      return BOUGH.sage
    case "edit":
      return roleColor("developer")
    case "read":
    case "search":
      return BOUGH.steel
    case "shell":
      return BOUGH.brass
    case "web":
    case "agent":
    case "note":
      return BOUGH.steelTick
    case "report":
      return BOUGH.sage
    case "thought":
      return BOUGH.steel
    case "other":
    default:
      return BOUGH.idleIcon
  }
}

function beadRadius(bead: Bead): number {
  if (bead.kind === "start" || bead.kind === "end") return 5.5
  if (bead.kind === "report") return 5
  if (bead.error) return 5
  return 4.5
}

function beadHelp(bead: Bead): string {
  return [bead.label, bead.detail, bead.clock ? `at ${bead.clock}${bead.offset ? ` (${bead.offset})` : ""}` : undefined, bead.error ? "failed" : undefined]
    .filter((x): x is string => Boolean(x && x.length > 0))
    .join("\n")
}

function verticalBeadCanvas(bead: Bead, first: boolean, last: boolean, role?: Role): UiNode {
  const tone = beadTone(bead, role)
  const r = beadRadius(bead)
  const shapes: CanvasOp[] = [
    ...(first ? [] : [{ kind: "line" as const, from: [VERTICAL_CORD_X, 0], to: [VERTICAL_CORD_X, VERTICAL_BEAD_Y - r], color: BOUGH.spine, width: 1.6 }]),
    ...(last ? [] : [{ kind: "line" as const, from: [VERTICAL_CORD_X, VERTICAL_BEAD_Y + r], to: [VERTICAL_CORD_X, VERTICAL_ROW_H], color: BOUGH.spine, width: 1.6 }]),
    {
      kind: "circle",
      center: [VERTICAL_CORD_X, VERTICAL_BEAD_Y],
      radius: r,
      fill: BOUGH.nodeDisc,
      stroke: tone,
      strokeWidth: bead.kind === "start" || bead.kind === "end" || bead.kind === "report" ? 2.2 : 1.6,
    },
    ...(bead.kind === "start" || bead.kind === "end" || bead.kind === "report" || bead.error
      ? [{ kind: "circle" as const, center: [VERTICAL_CORD_X, VERTICAL_BEAD_Y], radius: 2, fill: tone }]
      : []),
  ]
  return ui.canvas({ key: `bead-canvas-${bead.id}`, w: 16, h: VERTICAL_ROW_H, viewBox: [0, 0, 16, VERTICAL_ROW_H], shapes, shrink: false })
}

/** Height of the vertical bead strand, used to reserve the expanded chapter row. */
export function beadListHeight(timeline: BeadTimeline, loading = false): number {
  const extra = loading ? LOADING_H : timeline.stepCount === 0 ? EMPTY_H : 0
  return timeline.beads.length * VERTICAL_ROW_H + extra
}

export interface BeadListProps {
  timeline: BeadTimeline
  role?: Role
  /** True while the step RPC is still in flight. */
  loading?: boolean
  /** Clamp labels to one line with an ellipsis (default true). */
  truncate?: boolean
}

/** Vertical narrative bead strand: start bead, moments, end bead. */
export function renderBeadList(view: View, p: BeadListProps): UiNode {
  const loading = Boolean(p.loading)
  const beads = p.timeline.beads
  const rows: UiNode[] = beads.map((bead, i) => {
    const tone = beadTone(bead, p.role)
    const isReport = bead.kind === "report"
    const isCap = bead.kind === "start" || bead.kind === "end"
    const color: Color = bead.error ? "status-danger" : isReport ? "text-strong" : isCap ? "text-weak" : "text-base"
    return ui.row(
      {
        key: `bead-row-${bead.id}`,
        w: "full",
        h: VERTICAL_ROW_H,
        align: "center",
        gap: 6,
        shrink: false,
        help: beadHelp(bead),
      },
      [
        verticalBeadCanvas(bead, i === 0, i === beads.length - 1, p.role),
        ui.text(bead.label, {
          key: `bead-label-${bead.id}`,
          size: 10.5,
          weight: isReport ? "medium" : "regular",
          color,
          grow: 1,
          minW: 0,
          noWrap: p.truncate !== false,
          truncate: p.truncate !== false,
          ...(p.truncate === false ? { wrap: true, maxLines: 2 } : {}),
        }),
        ...(bead.clock
          ? [
              ui.text(bead.clock, {
                key: `bead-clock-${bead.id}`,
                size: 8.5,
                color: "text-weaker",
                mono: true,
                tabular: true,
                shrink: true,
                noWrap: true,
              }),
            ]
          : []),
      ],
    )
  })
  return ui.col({ key: "bead-list", w: "full", gap: 0, shrink: false }, [
    ...(loading
      ? [
          ui.text("Reading what it did…", {
            key: "bead-loading",
            size: 10,
            color: "text-weaker",
            pl: 22,
            pb: 2,
          }),
        ]
      : []),
    ...rows,
    ...(!loading && p.timeline.stepCount === 0
      ? [
          ui.text("No narration recorded for this run yet.", {
            key: "bead-empty",
            size: 10,
            color: "text-weaker",
            pl: 22,
            pt: 2,
          }),
        ]
      : []),
  ])
}
