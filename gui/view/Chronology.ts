import ui from "@opencode/ui"
import type { AgentFilter } from "../lib/selectors.ts"
import type { AgentNode, AgentStep, CrewSnapshot, Role } from "../lib/types.ts"
import {
  CHRONO_GEOMETRY,
  chronoLayout,
  formatDuration,
  taskChronologyRows,
  timelineSpan,
  type ChronoPhase,
  type ChronoPhaseState,
  type ChronoRow,
} from "../lib/chronology.ts"
import { agentDoing, agentPercent, planSummary, roleDisplayName } from "../lib/plan.ts"
import { agentBeadTimeline } from "../lib/beads.ts"
import { BOUGH, roleColor, roleIcon, stateTitle, tooltipText } from "../theme.ts"
import { beadListHeight, renderBeadList } from "./Beads.ts"

/** Fixed padding/header height added below the phase cards for the selected agent's bead strand. */
const EXPANDED_BEAD_PAD_H = 46

/**
 * Chronological Overview: the third dimension is time. Tasks are chapters in
 * the order they ran (top → bottom); the left spine is overall progress
 * (0% → 100%); each chapter lays out its worker → reviewer → QA phases left →
 * right at the time they happened. The sticky header keeps the coordinator,
 * plan heading, live headline and overall progress bar aligned with the spine.
 */

export interface ChronologyProps {
  snap: CrewSnapshot
  selectedId: string | null
  /** Bead steps for the selected agent (undefined while loading). */
  selectedSteps?: AgentStep[]
  filter: AgentFilter
  query: string
  reducedMotion?: boolean
  /** Tree viewport width (panel width minus the rail). */
  width: number
  onSelect(sessionID: string): void
}

interface RowPaint {
  disc: Color
  stroke: Color
  icon: Color
  accent: Color
  title: Color
  bar: "accent" | "success" | "warning" | "danger" | "neutral"
}

function rowPaint(state: ChronoRow["state"]): RowPaint {
  switch (state) {
    case "done":
      return {
        disc: BOUGH.sageDisc,
        stroke: BOUGH.sageStroke,
        icon: BOUGH.sageIcon,
        accent: BOUGH.sage,
        title: "text-base",
        bar: "success",
      }
    case "active":
      return {
        disc: BOUGH.steelDisc,
        stroke: BOUGH.steelLine,
        icon: BOUGH.steelIcon,
        accent: BOUGH.steel,
        title: "text-strong",
        bar: "accent",
      }
    case "failed":
      return {
        disc: BOUGH.failedDisc,
        stroke: BOUGH.failedStroke,
        icon: "status-danger",
        accent: "status-danger",
        title: "text-strong",
        bar: "danger",
      }
    case "stalled":
      return {
        disc: BOUGH.brassDisc,
        stroke: BOUGH.brassStroke,
        icon: BOUGH.brass,
        accent: BOUGH.brass,
        title: "text-strong",
        bar: "warning",
      }
    case "queued":
    default:
      return {
        disc: BOUGH.idleDisc,
        stroke: BOUGH.idleStroke,
        icon: BOUGH.idleIcon,
        accent: BOUGH.steel,
        title: "text-weak",
        bar: "neutral",
      }
  }
}

function phaseStateColor(state: ChronoPhaseState): Color {
  switch (state) {
    case "done":
      return BOUGH.sage
    case "active":
      return BOUGH.steel
    case "failed":
      return "status-danger"
    case "queued":
    default:
      return "text-weaker"
  }
}

function phaseConnectorColor(state: ChronoPhaseState): Color {
  switch (state) {
    case "done":
      return BOUGH.sageTick
    case "active":
      return BOUGH.steelLine
    case "failed":
      return BOUGH.failedStroke
    case "queued":
    default:
      return BOUGH.spine
  }
}

function phaseIcon(phase: ChronoPhase): IconName {
  if (phase.agent) return roleIcon(phase.agent.role)
  switch (phase.role) {
    case "reviewer":
      return "eye"
    case "qa":
      return "shield"
    case "devops":
      return "server"
    case "researcher":
      return "magnifying-glass"
    case "developer":
    default:
      return "code"
  }
}

function phaseRoleColor(phase: ChronoPhase): Color {
  const role = (phase.agent?.role ?? phase.role) as Role
  return roleColor(role)
}

function rowMatches(row: ChronoRow, filter: AgentFilter, query: string): boolean {
  const agents = row.phases.flatMap((p) => (p.agent ? [p.agent] : []))
  if (filter === "working") {
    if (row.state !== "active" && !agents.some((a) => a.state === "thinking" || a.state === "tool")) return false
  } else if (filter === "needs") {
    if (!agents.some((a) => a.state === "blocked" && a.waitingOn === "user")) return false
  } else if (filter === "done") {
    if (row.state !== "done") return false
  }
  const q = query.trim().toLowerCase()
  if (!q) return true
  const haystack = [
    row.task.id,
    row.task.title,
    row.status,
    row.detail,
    ...agents.flatMap((a) => [a.name, a.label ?? "", a.role, a.agent, a.taskID ?? "", a.worktree?.branch ?? ""]),
  ]
    .join(" ")
    .toLowerCase()
  return haystack.includes(q)
}

function renderPhaseGlyph(phase: ChronoPhase, reducedMotion?: boolean): UiNode {
  if (phase.state === "active") {
    if (!reducedMotion) return ui.loader({ key: "phase-glyph", size: 11, label: `${phase.role} working` })
    return ui.icon("refresh", { key: "phase-glyph", size: 11, color: BOUGH.steel })
  }
  if (phase.state === "done") {
    return ui.icon("check", { key: "phase-glyph", size: 11, color: BOUGH.sage })
  }
  if (phase.state === "failed") {
    return ui.icon("circle-x", { key: "phase-glyph", size: 11, color: "status-danger" })
  }
  return ui.box({
    key: "phase-glyph",
    w: 7,
    h: 7,
    radius: 3.5,
    border: BOUGH.steelLine,
    borderWidth: 1.2,
    shrink: false,
  })
}

function renderPhaseCard(
  view: View,
  snap: CrewSnapshot,
  phase: ChronoPhase,
  row: ChronoRow,
  width: number,
  selectedId: string | null,
  p: ChronologyProps,
): UiNode {
  const agent = phase.agent
  const color = phaseRoleColor(phase)
  const dim = phase.state === "queued"
  const selected = Boolean(agent && selectedId === agent.sessionID)
  const helpers = phase.helpers.length > 0 ? `+${phase.helpers.length} helper${phase.helpers.length === 1 ? "" : "s"}` : ""
  const help = tooltipText(
    agent ? `${phase.role}${agent.taskID ? ` · ${agent.taskID}` : ""}` : phase.role,
    phase.doing,
    helpers || undefined,
    agent ? `${stateTitle(agent.state, agent.waitingOn)} · ${agentPercent(agent, snap)}%` : undefined,
    agent?.worktree?.branch ? `branch ${agent.worktree.branch}` : undefined,
    agent?.name,
  )
  const card = ui.box(
    {
      key: `chrono-card-${row.task.id}-${phase.key}`,
      w: width,
      h: CHRONO_GEOMETRY.CARD_H,
      px: 7,
      py: 5,
      radius: 8,
      fill: selected ? "surface-selected" : phase.state === "active" ? "surface-1" : undefined,
      border: selected
        ? BOUGH.selectedHalo
        : phase.state === "active"
          ? BOUGH.steelLine
          : phase.state === "failed"
            ? BOUGH.failedStroke
            : phase.state === "done"
              ? BOUGH.sageStroke
              : BOUGH.hairlineSoft,
      borderWidth: 1,
      cursor: agent ? "pointer" : "default",
      hover: agent ? "surface-hover" : undefined,
      focusable: Boolean(agent),
      role: agent ? "button" : "none",
      label: agent ? `${phase.role} ${phase.doing}` : `${phase.role} ${phase.state}`,
      help,
      onPress: agent ? view.Handler(() => p.onSelect(agent.sessionID)) : undefined,
    },
    [
      ui.row({ key: "card-row", w: "full", h: "full", align: "center", gap: 6 }, [
        ui.box(
          {
            key: "card-bead",
            w: 22,
            h: 22,
            radius: 11,
            fill: dim ? BOUGH.idleDisc : phase.state === "failed" ? BOUGH.failedDisc : BOUGH.nodeDisc,
            border: dim ? BOUGH.idleStroke : phase.state === "active" ? BOUGH.steelLine : BOUGH.nodeStroke,
            borderWidth: 1,
            align: "center",
            justify: "center",
            shrink: false,
            opacity: dim ? 0.55 : 1,
          },
          [
            ui.icon(phaseIcon(phase), {
              key: "card-bead-icon",
              size: 12,
              color: dim ? BOUGH.idleIcon : color,
            }),
          ],
        ),
        ui.col({ key: "card-text", grow: 1, minW: 0, gap: 1 }, [
          ui.row({ key: "card-top", w: "full", align: "center", gap: 4 }, [
            ui.text(phase.role, {
              key: "card-role",
              size: 10.5,
              weight: "semibold",
              color: dim ? "text-weaker" : color,
              grow: 1,
              truncate: true,
              noWrap: true,
            }),
            ...(helpers
              ? [
                  ui.text(helpers, {
                    key: "card-helpers",
                    size: 8.5,
                    color: "text-weaker",
                    shrink: true,
                    noWrap: true,
                  }),
                ]
              : []),
            renderPhaseGlyph(phase, p.reducedMotion),
          ]),
          ui.text(phase.doing, {
            key: "card-doing",
            size: 9.5,
            color: dim ? "text-weaker" : "text-weak",
            lineHeight: 12,
            noWrap: true,
            truncate: true,
            w: "full",
          }),
        ]),
      ]),
    ],
  )
  return card
}

function renderRow(
  view: View,
  snap: CrewSnapshot,
  row: ChronoRow,
  index: number,
  p: ChronologyProps,
  layout: ReturnType<typeof chronoLayout>,
): UiNode {
  const lr = layout.rows[index]
  const paint = rowPaint(row.state)
  const done = row.state === "done"
  const beadIcon: IconName =
    row.state === "failed"
      ? "circle-x"
      : row.state === "done"
        ? "check"
        : row.state === "queued"
          ? "clock"
          : row.state === "stalled"
            ? "circle-exclamation"
            : "outline-worktree"
  const gapAfterGutter = lr.contentX - CHRONO_GEOMETRY.GUTTER_W

  const gutter = ui.col(
    {
      key: `chrono-gutter-${row.task.id}`,
      w: CHRONO_GEOMETRY.GUTTER_W,
      h: CHRONO_GEOMETRY.ROW_H,
      align: "center",
      gap: 0,
      pt: 2,
      shrink: false,
      help: tooltipText(
        `${row.task.id} · ${row.percent}% · ${row.status}`,
        row.clock ? `started ${row.clock}` : undefined,
        row.durationMs > 0 ? `took ${formatDuration(row.durationMs)}` : undefined,
        row.detail || undefined,
      ),
    },
    [
      ui.box(
        {
          key: `chrono-bead-${row.task.id}`,
          w: CHRONO_GEOMETRY.BEAD_SIZE,
          h: CHRONO_GEOMETRY.BEAD_SIZE,
          radius: CHRONO_GEOMETRY.BEAD_SIZE / 2,
          fill: paint.disc,
          border: paint.stroke,
          borderWidth: 1.2,
          align: "center",
          justify: "center",
          shrink: false,
        },
        [
          row.state === "active" && !p.reducedMotion
            ? ui.loader({ key: "bead-loader", size: 12, label: `${row.task.id} active` })
            : ui.icon(beadIcon, { key: "bead-icon", size: 13, color: paint.icon }),
        ],
      ),
      ui.text(`${row.percent}%`, {
        key: `chrono-pct-${row.task.id}`,
        size: 9.5,
        weight: "semibold",
        color: paint.accent,
        mono: true,
        tabular: true,
        mt: 2,
      }),
      ui.text(row.clock || "—", {
        key: `chrono-clock-${row.task.id}`,
        size: 8.5,
        color: "text-weaker",
        mono: true,
        tabular: true,
      }),
    ],
  )

  const header = ui.row(
    {
      key: `chrono-head-${row.task.id}`,
      w: "full",
      h: CHRONO_GEOMETRY.HEADER_H,
      align: "center",
      gap: 6,
      help: tooltipText(
        `${row.task.id} · ${row.task.title}`,
        `${row.status} · ${row.percent}%`,
        row.detail || undefined,
        row.clock ? `started ${row.clock}` : undefined,
        row.durationMs > 0 ? `took ${formatDuration(row.durationMs)}` : undefined,
      ),
    },
    [
      ui.text(row.task.id, {
        key: "row-id",
        size: 10.5,
        weight: "semibold",
        color: paint.accent,
        mono: true,
        shrink: true,
      }),
      ui.text(row.task.title, {
        key: "row-title",
        size: 12.5,
        weight: "semibold",
        color: paint.title,
        grow: 1,
        truncate: true,
        noWrap: true,
      }),
      ui.text(row.status, {
        key: "row-status",
        size: 10,
        color: done ? BOUGH.sage : row.state === "failed" ? "status-danger" : row.state === "stalled" ? BOUGH.brass : row.state === "queued" ? "text-weaker" : BOUGH.steel,
        shrink: true,
        noWrap: true,
      }),
      ...(row.durationMs > 0
        ? [
            ui.text(formatDuration(row.durationMs), {
              key: "row-duration",
              size: 9,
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

  const cards = ui.row(
    { key: `chrono-cards-${row.task.id}`, align: "start", gap: CHRONO_GEOMETRY.CARD_GAP, w: "full" },
    row.phases.map((phase) => renderPhaseCard(view, snap, phase, row, lr.cardW, p.selectedId, p)),
  )

  const selectedAgent = row.phases.find((ph) => ph.agent?.sessionID === p.selectedId)?.agent
  const selectedTimeline = selectedAgent ? agentBeadTimeline(selectedAgent, snap, p.selectedSteps) : null
  const beadSummary =
    selectedAgent && selectedTimeline
      ? ui.col(
          {
            key: `chrono-beads-${row.task.id}`,
            w: "full",
            gap: 2,
            mt: 8,
            px: 8,
            pt: 8,
            pb: 8,
            shrink: false,
            fill: "surface-1",
            border: BOUGH.hairlineSoft,
            borderWidth: 1,
            radius: 8,
          },
          [
            ui.row({ key: `chrono-beads-head-${row.task.id}`, w: "full", align: "center", gap: 6, shrink: false }, [
              ui.text(`${roleDisplayName(selectedAgent.role)} · what it did`, {
                key: "chrono-beads-label",
                size: 9.5,
                weight: "semibold",
                color: roleColor(selectedAgent.role),
                tracking: 0.4,
                shrink: true,
              }),
              ui.spacer({ key: "chrono-beads-gap", grow: 1 }),
              ...(selectedTimeline.summary
                ? [
                    ui.text(selectedTimeline.summary, {
                      key: "chrono-beads-summary",
                      size: 9,
                      color: "text-weaker",
                      mono: true,
                      tabular: true,
                      shrink: true,
                      noWrap: true,
                    }),
                  ]
                : []),
            ]),
            renderBeadList(view, {
              timeline: selectedTimeline,
              role: selectedAgent.role,
              loading: p.selectedSteps === undefined,
            }),
          ],
        )
      : null

  const content = ui.col(
    {
      key: `chrono-content-${row.task.id}`,
      w: lr.contentW,
      h: lr.height,
      gap: CHRONO_GEOMETRY.HEADER_GAP,
      shrink: false,
      pl: gapAfterGutter,
    },
    beadSummary ? [header, cards, beadSummary] : [header, cards],
  )

  return ui.row(
    {
      key: `chrono-row-${row.task.id}`,
      pin: { left: 0, top: lr.top },
      w: layout.width,
      h: lr.height,
      align: "start",
      gap: 0,
    },
    [gutter, content],
  )
}

function renderHeader(view: View, snap: CrewSnapshot, rows: ChronoRow[], p: ChronologyProps): UiNode {
  const hub =
    snap.agents.find((a) => a.sessionID === snap.rootID) ?? snap.agents.find((a) => a.role === "coordinator")
  const summary = planSummary(snap)
  const span = timelineSpan(rows)
  const heading = summary?.heading ?? snap.title ?? "Crew"
  const percent = summary?.percent ?? 0
  const live = summary?.headline ?? ""
  const liveTask = [...rows].reverse().find((r) => r.state !== "done" && r.state !== "queued")
  const liveColor: Color =
    liveTask?.state === "failed"
      ? "status-danger"
      : liveTask?.state === "stalled"
        ? BOUGH.brass
        : liveTask
          ? BOUGH.steel
          : BOUGH.sage
  const working =
    hub && (hub.state === "thinking" || hub.state === "tool" || hub.state === "waiting" || hub.state === "blocked")
  const hubBead = ui.box(
    {
      key: "chrono-hub-bead",
      w: 44,
      h: 44,
      radius: 22,
      fill: BOUGH.hubDisc,
      border: hub?.state === "blocked" ? BOUGH.brassStroke : BOUGH.hubStroke,
      borderWidth: 1.25,
      align: "center",
      justify: "center",
      shrink: false,
      cursor: hub ? "pointer" : "default",
      focusable: Boolean(hub),
      role: hub ? "button" : "none",
      label: hub ? `coordinator, ${stateTitle(hub.state, hub.waitingOn)}` : "coordinator",
      help: hub
        ? tooltipText(
            `coordinator · ${stateTitle(hub.state, hub.waitingOn)}`,
            heading,
            hub ? agentDoing(hub, snap) : undefined,
            snap.planHeading ? undefined : "legacy session: no stored plan heading",
          )
        : "coordinator",
      onPress: hub ? view.Handler(() => p.onSelect(hub.sessionID)) : undefined,
    },
    [
      ...(working && !p.reducedMotion
        ? [
            ui.box(
              { key: "chrono-hub-orbit", pin: { left: 0, top: 0 }, w: 44, h: 44, loop: "spin:4.2" },
              [
                ui.box({
                  key: "chrono-hub-orbit-dot",
                  pin: { left: 19.5, top: -4 },
                  w: 5,
                  h: 5,
                  radius: 2.5,
                  fill: BOUGH.steel,
                }),
              ],
            ),
          ]
        : []),
      ui.icon("outline-worktree", { key: "chrono-hub-icon", size: 22, color: BOUGH.hubIcon }),
    ],
  )

  const clockMeta = span ? `start ${span.startClock} · ${span.duration} · last ${span.endClock}` : ""

  return ui.col(
    { key: "chrono-header", w: "full", shrink: false, gap: 0, fill: "bg-base" },
    [
      ui.row(
        { key: "chrono-header-row", w: "full", align: "center", gap: 11, pl: 20, pr: 20, pt: 16 },
        [
          hubBead,
          ui.col({ key: "chrono-header-text", grow: 1, minW: 0, gap: 2 }, [
            ui.row({ key: "chrono-header-role-row", align: "center", gap: 6, w: "full" }, [
              ui.text("coordinator", {
                key: "chrono-role",
                size: 10.5,
                weight: "semibold",
                color: roleColor("coordinator"),
                shrink: true,
              }),
              ui.text(hub ? stateTitle(hub.state, hub.waitingOn) : "idle", {
                key: "chrono-state",
                size: 9.5,
                color: hub?.state === "blocked" ? BOUGH.brass : "text-weaker",
                shrink: true,
              }),
              ui.spacer({ key: "chrono-role-gap", grow: 1 }),
              ...(clockMeta
                ? [
                    ui.text(clockMeta, {
                      key: "chrono-span",
                      size: 9,
                      color: "text-weaker",
                      mono: true,
                      tabular: true,
                      truncate: true,
                    }),
                  ]
                : []),
            ]),
            ui.text(heading, {
              key: "chrono-heading",
              size: 13.5,
              weight: "semibold",
              color: "text-strong",
              truncate: true,
              noWrap: true,
              help: heading,
            }),
            ui.row({ key: "chrono-live-row", align: "center", gap: 6, w: "full" }, [
              ...(live
                ? [
                    ui.box({
                      key: "chrono-live-dot",
                      w: 5,
                      h: 5,
                      radius: 2.5,
                      fill: liveColor,
                      shrink: true,
                      loop: liveTask && !p.reducedMotion ? "blink:1.8:0.25" : undefined,
                    }),
                    ui.text(live, {
                      key: "chrono-live",
                      size: 10.5,
                      weight: "medium",
                      color: "text-base",
                      grow: 1,
                      truncate: true,
                      noWrap: true,
                    }),
                  ]
                : [
                    ui.text(hub ? agentDoing(hub, snap) || "Idle" : "Idle", {
                      key: "chrono-live",
                      size: 10.5,
                      color: "text-weak",
                      grow: 1,
                      truncate: true,
                      noWrap: true,
                    }),
                  ]),
              ...(summary
                ? [
                    ui.text(`${summary.done}/${summary.total} · ${percent}%`, {
                      key: "chrono-total",
                      size: 10.5,
                      weight: "semibold",
                      color: "text-base",
                      mono: true,
                      tabular: true,
                      shrink: true,
                      noWrap: true,
                    }),
                  ]
                : []),
            ]),
          ]),
        ],
      ),
      ui.row(
        { key: "chrono-header-bar-row", w: "full", align: "center", gap: 8, pl: 20, pr: 20, pt: 10, pb: 10 },
        [
          ui.text(span?.startClock || "start", {
            key: "chrono-start-clock",
            size: 8.5,
            color: "text-weaker",
            mono: true,
            tabular: true,
            shrink: true,
          }),
          ui.progressBar({
            key: "chrono-overall-bar",
            grow: 1,
            value: percent,
            max: 100,
            tone: percent >= 100 ? "success" : "accent",
            height: 5,
            label: `Timeline progress ${percent} percent`,
          }),
          ui.text(span?.endClock || "now", {
            key: "chrono-end-clock",
            size: 8.5,
            color: "text-weaker",
            mono: true,
            tabular: true,
            shrink: true,
          }),
        ],
      ),
      ui.box({ key: "chrono-header-rule", w: "full", h: 1, fill: BOUGH.hairline, shrink: false }),
    ],
  )
}

export function renderChronology(view: View, p: ChronologyProps): UiNode {
  const allRows = taskChronologyRows(p.snap)
  const rows = allRows.filter((r) => rowMatches(r, p.filter, p.query))
  const extras = rows.map((r) => {
    const agent = r.phases.find((ph) => ph.agent?.sessionID === p.selectedId)?.agent
    if (!agent) return 0
    const timeline = agentBeadTimeline(agent, p.snap, p.selectedSteps)
    return EXPANDED_BEAD_PAD_H + beadListHeight(timeline, p.selectedSteps === undefined)
  })
  const layout = chronoLayout(p.width, rows.length, extras)
  const g = CHRONO_GEOMETRY
  const summary = planSummary(p.snap)
  const percent = summary?.percent ?? 0

  const shapes: CanvasOp[] = []
  if (rows.length > 0) {
    const firstY = layout.rows[0].spineY
    const lastY = layout.rows[layout.rows.length - 1].spineY
    // Base spine + overall progress fill + playhead knob.
    shapes.push({ kind: "line", from: [g.SPINE_X, firstY], to: [g.SPINE_X, lastY], color: BOUGH.spine, width: 1.6 })
    if (rows.length > 1) {
      const fillY = firstY + (lastY - firstY) * Math.max(0, Math.min(100, percent)) / 100
      if (fillY > firstY) {
        shapes.push({
          kind: "line",
          from: [g.SPINE_X, firstY],
          to: [g.SPINE_X, fillY],
          color: percent >= 100 ? BOUGH.sageTick : BOUGH.steel,
          width: 2.2,
        })
      }
      shapes.push({
        kind: "circle",
        center: [g.SPINE_X, fillY],
        radius: 3.5,
        fill: percent >= 100 ? BOUGH.sage : BOUGH.steel,
        stroke: "bg-base",
        strokeWidth: 1.5,
      })
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const lr = layout.rows[i]
    const paint = rowPaint(row.state)
    shapes.push({
      kind: "line",
      from: [g.SPINE_X + 14, lr.spineY],
      to: [lr.contentX - 2, lr.spineY],
      color: row.state === "queued" ? BOUGH.spine : paint.stroke,
      width: 1.2,
      ...(row.state === "queued" ? { dash: [2, 3] } : {}),
    })
    for (let j = 0; j < 2; j++) {
      const phase = row.phases[j]
      const fromX = lr.cardXs[j] + lr.cardW + 1
      const toX = lr.cardXs[j + 1] - 1
      if (toX <= fromX) continue
      shapes.push({
        kind: "line",
        from: [fromX, lr.cardY],
        to: [toX, lr.cardY],
        color: phase.state === "done" ? BOUGH.sageTick : phase.state === "active" ? BOUGH.steel : BOUGH.spine,
        width: 1.4,
        ...(phase.state === "queued" ? { dash: [2, 2] } : {}),
      })
    }
  }

  const chart = ui.col(
    { key: "chrono-chart", w: layout.width, h: layout.height, shrink: false, gap: 0 },
    [
      ui.canvas({
        key: "chrono-canvas",
        w: layout.width,
        h: layout.height,
        viewBox: [0, 0, layout.width, layout.height],
        shapes,
      }),
      ...rows.map((row, i) => renderRow(view, p.snap, row, i, p, layout)),
    ],
  )

  const filtering = p.filter !== "all" || p.query.trim() !== ""
  const empty =
    rows.length === 0
      ? ui.col({ key: "chrono-empty", w: "full", pad: 28, gap: 4, align: "center" }, [
          ui.text(filtering ? "No tasks match this filter." : "No planned tasks yet.", {
            key: "chrono-empty-title",
            size: 12,
            weight: "semibold",
            color: "text-weak",
            textAlign: "center",
          }),
          ui.text(
            filtering
              ? "Clear the search or choose All to see the full timeline."
              : "Tasks appear here in the order they were planned and ran, one chapter per task from developer to reviewer to QA.",
            {
              key: "chrono-empty-body",
              size: 11,
              color: "text-weaker",
              textAlign: "center",
              wrap: true,
              maxLines: 3,
            },
          ),
        ])
      : null

  return ui.col(
    { key: "chrono-root", w: "full", h: "full", grow: 1, minH: 0, gap: 0, fill: "bg-base" },
    [
      renderHeader(view, p.snap, allRows, p),
      ui.col(
        {
          key: "chrono-scroll",
          w: "full",
          grow: 1,
          minH: 0,
          scrollY: true,
          fill: "bg-base",
        },
        [chart, ...(empty ? [empty] : [])],
      ),
    ],
  )
}
