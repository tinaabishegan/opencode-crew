import ui from "@opencode/ui"
import type { AgentNode, AgentSegment, CrewSnapshot } from "../lib/types.ts"
import { LANE_HEIGHT, layoutTimeline, timelineWindowMs, type TimelineLane } from "../lib/timeline.ts"
import { formatElapsed } from "../lib/selectors.ts"
import { agentLabel } from "../lib/plan.ts"
import { roleColor } from "../theme.ts"

/**
 * Timeline tab: one swimlane per agent (coordinator first), time left → right
 * over at most the newest 30 minutes. Bars are drawn with `ui.canvas`; the
 * pointer picks a bar for a tooltip and a click opens that agent on Overview.
 */

export interface TimelineHover {
  sessionID: string
  index: number
}

export interface TimelineProps {
  snap: CrewSnapshot
  segments: AgentSegment[]
  now: number
  panelWidth?: number
  hover: TimelineHover | null
  onHover(next: TimelineHover | null): void
  onPick(sessionID: string): void
}

const LABEL_W = 100
const TRACK_TOP = 6
const BAR_H = 10
const MIN_LAYOUT_W = 120

function barFill(kind: string, agent: AgentNode | undefined): Color {
  switch (kind) {
    case "tool":
      return roleColor(agent?.role ?? "subagent")
    case "blocked":
      return "status-warning"
    case "work":
    default:
      return "text-weaker"
  }
}

function hitBar(lane: TimelineLane, nx: number, layoutW: number, tolerance = 3): number {
  const x = nx * layoutW
  for (let i = lane.bars.length - 1; i >= 0; i--) {
    const b = lane.bars[i]
    if (x >= b.x - tolerance && x <= b.x + b.w + tolerance) return i
  }
  return -1
}

function barTitle(kind: string): string {
  switch (kind) {
    case "work":
      return "thinking"
    case "tool":
      return "tool"
    case "blocked":
      return "blocked"
    case "idle":
      return "idle"
    default:
      return kind
  }
}

export function renderTimeline(view: View, p: TimelineProps): UiNode {
  const now = p.now
  const windowMs = timelineWindowMs(p.segments, p.snap.agents, now)
  const winStart = now - windowMs
  const panelW = typeof p.panelWidth === "number" && p.panelWidth > 160 ? p.panelWidth : 380
  const layoutW = Math.max(MIN_LAYOUT_W, Math.round(panelW - 20 - LABEL_W - 10))
  const layout = layoutTimeline(p.segments, p.snap.agents, { now, width: layoutW, windowMs })
  const byId = new Map(p.snap.agents.map((a) => [a.sessionID, a]))

  // Segments that fall inside the window, grouped in input order so bar i maps
  // back to segment i for the tooltip.
  const segsBySession = new Map<string, AgentSegment[]>()
  for (const s of p.segments) {
    if (s.end < winStart || s.start > now) continue
    const list = segsBySession.get(s.sessionID)
    if (list) list.push(s)
    else segsBySession.set(s.sessionID, [s])
  }

  const lanes = layout.lanes.filter((lane) => byId.has(lane.sessionID) || lane.bars.length > 0)
  const minutes = Math.max(1, Math.round(windowMs / 60_000))

  const laneNodes: UiNode[] = lanes.map((lane) => {
    const agent = byId.get(lane.sessionID)
    const segs = segsBySession.get(lane.sessionID) ?? []
    const hoverIndex = p.hover && p.hover.sessionID === lane.sessionID ? p.hover.index : -1
    const hoveredBar = hoverIndex >= 0 && hoverIndex < lane.bars.length ? lane.bars[hoverIndex] : null

    const shapes: CanvasOp[] = [
      { kind: "rect", rect: [0, TRACK_TOP, layoutW, BAR_H], radius: 4, fill: "surface-2" },
      ...lane.bars.flatMap((b): CanvasOp[] => {
        if (b.kind === "idle") return []
        return [
          {
            kind: "rect",
            rect: [b.x, TRACK_TOP, Math.max(1, b.w), BAR_H],
            radius: Math.min(4, Math.max(1, b.w / 2)),
            fill: barFill(b.kind, agent),
          },
        ]
      }),
      {
        kind: "line",
        from: [Math.max(0.5, layout.nowX - 0.5), 1],
        to: [Math.max(0.5, layout.nowX - 0.5), LANE_HEIGHT - 1],
        stroke: "status-warning",
        width: 1,
        dash: [2, 2],
      },
    ]

    const canvas = ui.canvas({
      key: `tl-canvas-${lane.sessionID}`,
      w: layoutW,
      h: LANE_HEIGHT,
      viewBox: [layoutW, LANE_HEIGHT],
      shapes,
      cursor: lane.bars.length > 0 ? "pointer" : "default",
      role: "img",
      label: `${agent ? agentLabel(agent, p.snap) : lane.sessionID} timeline`,
      onPointerMove: view.Handler((ev: UiEvent) => {
        const idx = hitBar(lane, ev.nx ?? 0, layoutW)
        if (idx !== hoverIndex) p.onHover(idx >= 0 ? { sessionID: lane.sessionID, index: idx } : null)
      }),
      onPointerDown: view.Handler((ev: UiEvent) => {
        const idx = hitBar(lane, ev.nx ?? 0, layoutW)
        if (idx < 0) return
        p.onHover(null)
        p.onPick(lane.sessionID)
      }),
    })

    const tip = hoveredBar
      ? ui.col({ key: "tl-tip-body", gap: 2, maxW: 240 }, [
          ui.text(agent ? agentLabel(agent, p.snap) : lane.sessionID, { size: 11, weight: "semibold", color: "text-strong" }),
          ui.text(hoveredBar.label || barTitle(hoveredBar.kind), { size: 11, color: "text-base", wrap: true }),
          ui.text(
            `${barTitle(hoveredBar.kind)} · ${formatElapsed(
              Math.max(0, Math.min(segs[hoverIndex].end, now) - Math.max(segs[hoverIndex].start, winStart)),
            )}`,
            { size: 10, color: "text-weak", mono: true },
          ),
        ])
      : ui.text(agent ? agentLabel(agent, p.snap) : lane.sessionID, { size: 10, color: "text-weak" })

    return ui.row({ key: `tl-lane-${lane.sessionID}`, align: "center", gap: 6, h: LANE_HEIGHT }, [
      ui.row({ key: `tl-label-${lane.sessionID}`, align: "center", gap: 4, w: LABEL_W, shrink: true }, [
        ui.text("●", { size: 8, color: agent ? roleColor(agent.role) : "text-weaker", shrink: true }),
        ui.text(agent ? agentLabel(agent, p.snap) : lane.sessionID, {
          size: 11,
          weight: "medium",
          color: agent ? "text-base" : "text-weaker",
          truncate: true,
          grow: 1,
          help: agent ? `${agentLabel(agent, p.snap)}${agent.name ? ` · ${agent.name}` : ""}` : lane.sessionID,
        }),
      ]),
      ui.tooltip({ key: `tl-tip-${lane.sessionID}`, side: "top", open: hoveredBar !== null }, [canvas, tip]),
    ])
  })

  return ui.col({ key: "crew-timeline", w: "full", grow: 1, gap: 6, pad: 10, pt: 6, scrollY: true }, [
    ui.row({ key: "tl-head", align: "center", gap: 6 }, [
      ui.text("TIMELINE", { size: 10, weight: "semibold", color: "text-weak", tracking: 0.6 }),
      ui.text(`last ${minutes} min`, { size: 10, color: "text-weaker" }),
      ui.spacer({ grow: 1 }),
      ui.row({ key: "tl-legend", align: "center", gap: 6, shrink: true }, [
        ui.row({ align: "center", gap: 3 }, [
          ui.box({ w: 8, h: 8, radius: 2, fill: "text-weaker" }),
          ui.text("thinking", { size: 9, color: "text-weaker" }),
        ]),
        ui.row({ align: "center", gap: 3 }, [
          ui.box({ w: 8, h: 8, radius: 2, fill: "status-info" }),
          ui.text("tool", { size: 9, color: "text-weaker" }),
        ]),
        ui.row({ align: "center", gap: 3 }, [
          ui.box({ w: 8, h: 8, radius: 2, fill: "status-warning" }),
          ui.text("blocked", { size: 9, color: "text-weaker" }),
        ]),
      ]),
    ]),
    ...(lanes.length === 0
      ? [ui.text("No agents to draw yet.", { size: 11, color: "text-weaker", pad: 4 })]
      : laneNodes),
    ...(lanes.length > 0
      ? [
          ui.row({ key: "tl-axis", align: "center", gap: 6 }, [
            ui.box({ w: LABEL_W, h: 1, shrink: true }),
            ui.row({ grow: 1, align: "center", gap: 4 }, [
              ui.text(`-${minutes}m`, { size: 9, color: "text-weaker", mono: true }),
              ui.spacer({ grow: 1 }),
              ui.text("now", { size: 9, color: "status-warning", mono: true }),
            ]),
          ]),
        ]
      : []),
    ...(p.segments.length === 0 && lanes.length > 0
      ? [ui.text("No activity recorded yet — bars appear as agents work.", { size: 11, color: "text-weaker", pad: 4 })]
      : []),
  ])
}
