import ui from "@opencode/ui"
import type { Bead, BeadTimeline } from "../lib/beads.ts"
import { BOUGH, roleColor } from "../theme.ts"
import type { Role } from "../lib/types.ts"

/**
 * Bead-string renderers for an agent's timeline summary: a cord threaded
 * through one bead per step (start → reads/edits/shells/report → end).
 * `renderBeadList` is the vertical strand used by the inspector and detail
 * drawer; `renderBeadStrip` is the horizontal strand shown inside a selected
 * Overview chapter.
 */

const VERTICAL_ROW_H = 30
const VERTICAL_CORD_X = 8
const VERTICAL_BEAD_Y = 15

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

function foldBeads(beads: Bead[], max: number): Bead[] {
  if (beads.length <= max) return beads
  const head = 2
  const tail = Math.max(1, max - head - 1)
  const middle = beads.slice(head, beads.length - tail)
  const overflow: Bead = {
    id: "overflow",
    kind: "note",
    label: `+${middle.length} more step${middle.length === 1 ? "" : "s"}`,
    detail: middle.map((b) => b.label).join(" · "),
    ...(middle[0]?.at !== undefined ? { at: middle[0].at, clock: middle[0].clock } : {}),
    ...(middle[0]?.offset !== undefined ? { offset: middle[0].offset } : {}),
    count: middle.length,
  }
  return [...beads.slice(0, head), overflow, ...beads.slice(beads.length - tail)]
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

export interface BeadListProps {
  timeline: BeadTimeline
  role?: Role
  /** True while the step RPC is still in flight. */
  loading?: boolean
  /** Max bead rows before folding the middle into "+N more". */
  maxBeads?: number
  /** Clamp labels to one line with an ellipsis (default true). */
  truncate?: boolean
}

/** Vertical bead strand: start bead, step beads, end bead. */
export function renderBeadList(view: View, p: BeadListProps): UiNode {
  const loading = Boolean(p.loading)
  const max = Math.max(3, p.maxBeads ?? 8)
  const beads = foldBeads(p.timeline.beads, max)
  const rows: UiNode[] = beads.map((bead, i) => {
    const tone = beadTone(bead, p.role)
    const isReport = bead.kind === "report"
    const isCap = bead.kind === "start" || bead.kind === "end"
    const isOverflow = bead.id === "overflow"
    const color: Color = bead.error
      ? "status-danger"
      : isReport
        ? "text-strong"
        : isCap || isOverflow
          ? "text-weak"
          : "text-base"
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
          ui.text("Reading its steps…", {
            key: "bead-loading",
            size: 10,
            color: "text-weaker",
            pl: 22,
            pb: 2,
          }),
        ]
      : []),
    ...rows,
  ])
}

// ---------------------------------------------------------------------------
// Horizontal strand for the selected Overview chapter
// ---------------------------------------------------------------------------

const HORIZONTAL_CORD_Y = 11
const HORIZONTAL_BEAD_Y = 11

function horizontalBeadCanvas(bead: Bead, first: boolean, last: boolean, colW: number, role?: Role): UiNode {
  const tone = beadTone(bead, role)
  const r = beadRadius(bead)
  const cx = colW / 2
  const shapes: CanvasOp[] = [
    ...(first
      ? []
      : [{ kind: "line" as const, from: [0, HORIZONTAL_CORD_Y], to: [cx - r, HORIZONTAL_CORD_Y], color: BOUGH.spine, width: 1.6 }]),
    ...(last
      ? []
      : [{ kind: "line" as const, from: [cx + r, HORIZONTAL_CORD_Y], to: [colW, HORIZONTAL_CORD_Y], color: BOUGH.spine, width: 1.6 }]),
    {
      kind: "circle",
      center: [cx, HORIZONTAL_BEAD_Y],
      radius: r,
      fill: BOUGH.nodeDisc,
      stroke: tone,
      strokeWidth: bead.kind === "start" || bead.kind === "end" || bead.kind === "report" ? 2.2 : 1.6,
    },
    ...(bead.kind === "start" || bead.kind === "end" || bead.kind === "report" || bead.error
      ? [{ kind: "circle" as const, center: [cx, HORIZONTAL_BEAD_Y], radius: 2, fill: tone }]
      : []),
  ]
  return ui.canvas({ key: `bead-hcanvas-${bead.id}`, w: colW, h: 22, viewBox: [0, 0, colW, 22], shapes, shrink: false })
}

export interface BeadStripProps {
  timeline: BeadTimeline
  role?: Role
  /** Available width in points. */
  width: number
  loading?: boolean
  maxBeads?: number
}

/** Horizontal bead string for the chapter expanded under the selected phase card. */
export function renderBeadStrip(view: View, p: BeadStripProps): UiNode {
  const max = Math.max(3, p.maxBeads ?? 6)
  const beads = foldBeads(p.timeline.beads, max)
  const colW = Math.max(62, Math.floor(p.width / Math.max(1, beads.length)))
  const columns = beads.map((bead, i) => {
    const tone = beadTone(bead, p.role)
    const isReport = bead.kind === "report"
    const isCap = bead.kind === "start" || bead.kind === "end"
    const color: Color = bead.error ? "status-danger" : isReport ? "text-strong" : isCap ? "text-weak" : "text-base"
    return ui.col(
      {
        key: `bead-col-${bead.id}`,
        w: colW,
        shrink: false,
        align: "center",
        gap: 1,
        help: beadHelp(bead),
      },
      [
        horizontalBeadCanvas(bead, i === 0, i === beads.length - 1, colW, p.role),
        ui.text(bead.label, {
          key: `bead-hlabel-${bead.id}`,
          size: 9,
          weight: isReport ? "medium" : "regular",
          color,
          w: "full",
          textAlign: "center",
          noWrap: true,
          truncate: true,
        }),
        ui.text(bead.clock ?? "", {
          key: `bead-hclock-${bead.id}`,
          size: 8,
          color: "text-weaker",
          mono: true,
          tabular: true,
          noWrap: true,
          grow: 0,
        }),
      ],
    )
  })
  return ui.col({ key: "bead-strip", w: "full", gap: 0, shrink: false }, [
    ui.row({ key: "bead-strip-row", w: "full", align: "start", gap: 0, shrink: false }, columns),
    ...(p.loading
      ? [ui.text("Reading its steps…", { key: "bead-strip-loading", size: 9, color: "text-weaker", pl: 2, pt: 2 })]
      : []),
  ])
}

export function stripHeight(hasLoading: boolean): number {
  return 48 + (hasLoading ? 14 : 0)
}
