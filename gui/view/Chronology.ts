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
import { agentDoing, planSummary, taskDisplayTitle } from "../lib/plan.ts"
import { agentBeadTimeline } from "../lib/beads.ts"
import { CREW, roleBlockFill, roleIcon, stateTitle, tooltipText } from "../theme.ts"
import { beadListHeight, renderBeadList } from "./Beads.ts"

/** Padding and header height added below the phase cards for the selected agent's bead strand. */
const EXPANDED_BEAD_PAD_H = 46

/**
 * Chronological Overview: the third dimension is time. Tasks are chapters in
 * the order they ran (top to bottom); the left spine is overall progress; each
 * chapter lays out worker → reviewer → QA as solid role color blocks.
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

interface RowVisual {
  fill: Color
  tint: Color
  border: Color
  text: Color
  bar: Color
}

function rowVisual(state: ChronoRow["state"]): RowVisual {
  switch (state) {
    case "done":
      return {
        fill: CREW.doneDeep,
        tint: CREW.doneTint,
        border: CREW.doneBorder,
        text: CREW.doneText,
        bar: CREW.doneBright,
      }
    case "active":
      return {
        fill: CREW.active,
        tint: CREW.activeTint,
        border: CREW.activeBorder,
        text: CREW.activeText,
        bar: CREW.activeBright,
      }
    case "failed":
      return {
        fill: CREW.danger,
        tint: CREW.dangerTint,
        border: CREW.dangerBorder,
        text: CREW.dangerText,
        bar: CREW.danger,
      }
    case "stalled":
      return {
        fill: CREW.warnDeep,
        tint: CREW.warnTint,
        border: CREW.warnBorder,
        text: CREW.warnText,
        bar: CREW.warn,
      }
    case "queued":
    default:
      return {
        fill: CREW.queued,
        tint: CREW.queuedTint,
        border: CREW.queuedBorder,
        text: CREW.queuedText,
        bar: CREW.queued,
      }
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

function phaseStateLabel(state: ChronoPhaseState): string {
  switch (state) {
    case "done":
      return "done"
    case "active":
      return "working"
    case "failed":
      return "failed"
    case "queued":
    default:
      return "queued"
  }
}

function renderPhaseStamp(phase: ChronoPhase, reducedMotion?: boolean): UiNode {
  if (phase.state === "done") {
    return ui.box(
      {
        key: "card-stamp",
        w: 20,
        h: 20,
        radius: 10,
        fill: "#00000038",
        align: "center",
        justify: "center",
        shrink: false,
      },
      [ui.icon("check", { key: "card-check", size: 11, color: "#ffffff" })],
    )
  }
  if (phase.state === "active") {
    if (!reducedMotion) return ui.loader({ key: "card-loader", size: 12, label: `${phase.role} working` })
    return ui.icon("refresh", { key: "card-status", size: 12, color: "#ffffff" })
  }
  if (phase.state === "failed") {
    return ui.icon("circle-x", { key: "card-status", size: 13, color: "#ffffff" })
  }
  return ui.box({
    key: "card-status",
    w: 10,
    h: 10,
    radius: 5,
    border: CREW.queuedText,
    borderWidth: 1.5,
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
  const selected = Boolean(agent && selectedId === agent.sessionID)
  const colored = phase.state === "done" || phase.state === "active" || phase.state === "failed"
  const fill: Color =
    phase.state === "failed"
      ? CREW.danger
      : colored
        ? roleBlockFill(phase.agent?.role ?? phase.role)
        : CREW.surfaceRaised
  const border: Color = selected ? "#ffffff" : colored ? "#ffffff2e" : CREW.border
  const textColor: Color = colored ? "#ffffff" : CREW.queuedText
  const subColor: Color = colored ? "#ffffff" : CREW.textMuted
  const iconBg: Color = colored ? "#00000038" : "#242f40"
  const helpers = phase.helpers.length > 0 ? `+${phase.helpers.length} helper${phase.helpers.length === 1 ? "" : "s"}` : ""
  const stateWord = phaseStateLabel(phase.state)
  const help = tooltipText(
    `${phase.role} · ${stateWord}${row.task.id ? ` · ${row.task.id}` : ""}`,
    agent?.name,
    phase.doing && phase.state !== "done" ? phase.doing : undefined,
    helpers || undefined,
    agent?.worktree?.branch ? `branch ${agent.worktree.branch}` : undefined,
  )
  const showSubline = (phase.state === "active" || phase.state === "failed") && Boolean(phase.doing)
  const card = ui.box(
    {
      key: `chrono-card-${row.task.id}-${phase.key}`,
      w: width,
      h: CHRONO_GEOMETRY.CARD_H,
      px: 8,
      py: 4,
      radius: 10,
      fill,
      border,
      borderWidth: selected ? 2 : 1,
      cursor: agent ? "pointer" : "default",
      focusable: Boolean(agent),
      role: agent ? "button" : "none",
      label: agent ? `${phase.role}, ${stateWord}${phase.state === "active" && phase.doing ? `, ${phase.doing}` : ""}` : `${phase.role}, ${stateWord}`,
      help,
      onPress: agent ? view.Handler(() => p.onSelect(agent.sessionID)) : undefined,
    },
    [
      ui.row({ key: "card-row", w: "full", h: "full", align: "center", gap: 7 }, [
        ui.box(
          {
            key: "card-icon",
            w: 26,
            h: 26,
            radius: 8,
            fill: iconBg,
            align: "center",
            justify: "center",
            shrink: false,
          },
          [ui.icon(phaseIcon(phase), { key: "card-icon-glyph", size: 14, color: colored ? "#ffffff" : CREW.queuedText })],
        ),
        ui.col({ key: "card-text", grow: 1, minW: 0, gap: 0 }, [
          ui.text(phase.role, {
            key: "card-role",
            size: 11.5,
            weight: "semibold",
            color: textColor,
            truncate: true,
            noWrap: true,
          }),
          ...(showSubline
            ? [
                ui.text(phase.doing, {
                  key: "card-doing",
                  size: 9.5,
                  color: subColor,
                  truncate: true,
                  noWrap: true,
                }),
              ]
            : []),
        ]),
        renderPhaseStamp(phase, p.reducedMotion),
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
  const g = CHRONO_GEOMETRY
  const visual = rowVisual(row.state)
  const done = row.state === "done"
  const statusLabel = row.status
  const title = taskDisplayTitle(row.task)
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
  const gapAfterGutter = lr.contentX - g.GUTTER_W
  const fullHelp = tooltipText(
    `${row.task.id} · ${row.task.title}`,
    `${statusLabel} · ${row.percent}%`,
    row.detail || undefined,
    row.clock ? `started ${row.clock}` : undefined,
    row.durationMs > 0 ? `took ${formatDuration(row.durationMs)}` : undefined,
  )

  const gutter = ui.col(
    {
      key: `chrono-gutter-${row.task.id}`,
      w: g.GUTTER_W,
      h: lr.height,
      align: "center",
      gap: 3,
      pt: 4,
      shrink: false,
      help: fullHelp,
    },
    [
      ui.box(
        {
          key: `chrono-bead-${row.task.id}`,
          w: g.BEAD_SIZE,
          h: g.BEAD_SIZE,
          radius: g.BEAD_SIZE / 2,
          fill: visual.fill,
          align: "center",
          justify: "center",
          shrink: false,
        },
        [
          row.state === "active" && !p.reducedMotion
            ? ui.loader({ key: "bead-loader", size: 13, label: `${row.task.id} active` })
            : ui.icon(beadIcon, { key: "bead-icon", size: 14, color: row.state === "queued" ? CREW.queuedText : "#ffffff" }),
        ],
      ),
      ...(row.percent < 100
        ? [
            ui.text(`${row.percent}%`, {
              key: `chrono-pct-${row.task.id}`,
              size: 9.5,
              weight: "semibold",
              color: visual.text,
              mono: true,
              tabular: true,
              mt: 1,
            }),
          ]
        : []),
      ...(row.clock
        ? [
            ui.text(row.clock, {
              key: `chrono-clock-${row.task.id}`,
              size: 8.5,
              color: CREW.textMuted,
              mono: true,
              tabular: true,
            }),
          ]
        : []),
    ],
  )

  const header = ui.row(
    {
      key: `chrono-head-${row.task.id}`,
      w: "full",
      h: g.HEADER_H,
      align: "center",
      gap: 8,
      shrink: false,
      help: fullHelp,
    },
    [
      ui.box(
        {
          key: `row-id-chip-${row.task.id}`,
          px: 6,
          py: 2,
          radius: 6,
          fill: visual.tint,
          border: visual.border,
          borderWidth: 1,
          shrink: true,
        },
        [
          ui.text(row.task.id, {
            key: "row-id",
            size: 10,
            weight: "semibold",
            color: visual.text,
            mono: true,
          }),
        ],
      ),
      ui.text(title, {
        key: "row-title",
        size: 13,
        weight: "semibold",
        color: CREW.text,
        grow: 1,
        truncate: true,
        noWrap: true,
      }),
      ...(!done
        ? [
            ui.box(
              {
                key: `row-status-${row.task.id}`,
                px: 7,
                py: 2,
                radius: 6,
                fill: visual.fill,
                shrink: true,
              },
              [
                ui.text(statusLabel, {
                  key: "row-status-text",
                  size: 9.5,
                  weight: "semibold",
                  color: "#ffffff",
                  noWrap: true,
                  truncate: true,
                }),
              ],
            ),
          ]
        : []),
      ...(row.durationMs > 0
        ? [
            ui.text(formatDuration(row.durationMs), {
              key: `row-duration-${row.task.id}`,
              size: 9.5,
              weight: "medium",
              color: CREW.textMuted,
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
    { key: `chrono-cards-${row.task.id}`, align: "center", gap: g.CARD_GAP, w: "full", h: g.CARD_H, shrink: false },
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
            gap: 4,
            px: 8,
            pt: 7,
            pb: 7,
            shrink: false,
            fill: CREW.surfaceInset,
            border: CREW.border,
            borderWidth: 1,
            radius: 8,
          },
          [
            ui.row({ key: `chrono-beads-head-${row.task.id}`, w: "full", align: "center", gap: 6, shrink: false }, [
              ui.box({
                key: `chrono-beads-accent-${row.task.id}`,
                w: 3,
                h: 10,
                radius: 1.5,
                fill: roleBlockFill(selectedAgent.role),
                shrink: true,
              }),
              ui.text("What it did", {
                key: "chrono-beads-label",
                size: 10,
                weight: "semibold",
                color: CREW.textSoft,
                shrink: true,
              }),
              ui.spacer({ key: "chrono-beads-gap", grow: 1 }),
              ...(selectedTimeline.summary
                ? [
                    ui.text(selectedTimeline.summary, {
                      key: "chrono-beads-summary",
                      size: 9,
                      color: CREW.textMuted,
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

  const panelOutline = row.phases.some((ph) => ph.agent?.sessionID === p.selectedId)
  const panel = ui.col(
    {
      key: `chrono-panel-${row.task.id}`,
      w: "full",
      h: lr.height,
      shrink: false,
      fill: CREW.surface,
      border: row.state === "queued" ? CREW.borderSoft : visual.border,
      borderWidth: 1,
      ...(panelOutline ? { outline: CREW.selection, outlineWidth: 2 } : {}),
      radius: 12,
      px: g.PANEL_PAD_X,
      pt: g.PANEL_PAD_Y,
      pb: g.PANEL_PAD_Y,
      gap: g.HEADER_GAP,
    },
    beadSummary ? [header, cards, beadSummary] : [header, cards],
  )

  const content = ui.col(
    {
      key: `chrono-content-${row.task.id}`,
      w: layout.width - g.GUTTER_W - g.CONTENT_RIGHT,
      h: lr.height,
      shrink: false,
      pl: gapAfterGutter,
    },
    [panel],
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

function renderProgressSegments(rows: ChronoRow[], percent: number): UiNode {
  if (rows.length === 0) {
    return ui.box({ key: "chrono-segments-empty", grow: 1, h: 8, radius: 4, fill: CREW.border })
  }
  return ui.row(
    {
      key: "chrono-segments",
      grow: 1,
      h: 8,
      gap: 3,
      align: "center",
      role: "status",
      label: `Timeline progress ${percent} percent`,
    },
    rows.map((row) => {
      const v = rowVisual(row.state)
      return ui.box({
        key: `chrono-seg-${row.task.id}`,
        grow: 1,
        h: 8,
        radius: 4,
        fill: v.bar,
        help: `${row.task.id} · ${row.status} · ${row.percent}%`,
      })
    }),
  )
}

function renderHeader(view: View, snap: CrewSnapshot, rows: ChronoRow[], p: ChronologyProps): UiNode {
  const hub =
    snap.agents.find((a) => a.sessionID === snap.rootID) ?? snap.agents.find((a) => a.role === "coordinator")
  const summary = planSummary(snap)
  const span = timelineSpan(rows)
  const percent = summary?.percent ?? 0
  const total = summary?.total ?? rows.length
  const done = summary?.done ?? rows.filter((r) => r.state === "done").length
  const allDone = total > 0 && done === total
  const fullyQueued = total > 0 && (summary?.queued ?? 0) === total
  const failedIdle = (summary?.failed ?? 0) > 0 && (summary?.active ?? 0) === 0 && !allDone
  const progressFill: Color = allDone ? CREW.doneDeep : failedIdle ? CREW.danger : fullyQueued ? CREW.queued : CREW.active
  const live = summary?.headline ?? ""
  const planHeading = summary?.heading
  const heroTitle = planHeading || snap.title || live || "Crew"
  const showLiveLine = Boolean(planHeading && live && live !== planHeading && !allDone)
  const liveTask = [...rows].reverse().find((r) => r.state !== "done" && r.state !== "queued")
  const liveDotColor: Color =
    liveTask?.state === "failed"
      ? CREW.danger
      : liveTask?.state === "stalled"
        ? CREW.warn
        : liveTask
          ? CREW.activeBright
          : allDone
            ? CREW.doneBright
            : CREW.queuedText
  const working =
    hub && (hub.state === "thinking" || hub.state === "tool" || hub.state === "waiting" || hub.state === "blocked")
  const hubFill: Color = hub?.state === "blocked" ? CREW.warn : roleBlockFill("coordinator")
  const hubState = hub ? stateTitle(hub.state, hub.waitingOn) : "idle"
  const hubStateFill: Color =
    hub?.state === "blocked"
      ? CREW.warnTint
      : hub?.state === "failed"
        ? CREW.dangerTint
        : working
          ? CREW.activeTint
          : CREW.surfaceRaised
  const hubStateText: Color =
    hub?.state === "blocked"
      ? CREW.warnText
      : hub?.state === "failed"
        ? CREW.dangerText
        : working
          ? CREW.activeText
          : CREW.textSoft
  const hubStateBorder: Color =
    hub?.state === "blocked"
      ? CREW.warnBorder
      : hub?.state === "failed"
        ? CREW.dangerBorder
        : working
          ? CREW.activeBorder
          : CREW.border

  const hubBead = ui.box(
    {
      key: "chrono-hub-bead",
      w: 42,
      h: 42,
      radius: 12,
      fill: hubFill,
      align: "center",
      justify: "center",
      shrink: false,
      cursor: hub ? "pointer" : "default",
      focusable: Boolean(hub),
      role: hub ? "button" : "none",
      label: hub ? `coordinator, ${hubState}` : "coordinator",
      help: hub
        ? tooltipText(
            `coordinator · ${hubState}`,
            heroTitle,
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
              { key: "chrono-hub-orbit", pin: { left: 0, top: 0 }, w: 42, h: 42, loop: "spin:4.2" },
              [
                ui.box({
                  key: "chrono-hub-orbit-dot",
                  pin: { left: 18.5, top: -4 },
                  w: 5,
                  h: 5,
                  radius: 2.5,
                  fill: "#ffffff",
                }),
              ],
            ),
          ]
        : []),
      ui.icon("outline-worktree", { key: "chrono-hub-icon", size: 21, color: "#ffffff" }),
    ],
  )

  const progressBlock = ui.col(
    {
      key: "chrono-progress-block",
      px: 10,
      py: 5,
      radius: 10,
      fill: progressFill,
      align: "center",
      justify: "center",
      shrink: true,
      role: "status",
      label: `${done} of ${total} tasks done, ${percent} percent`,
    },
    [
      ui.text(`${percent}%`, {
        key: "chrono-progress-pct",
        size: 14,
        weight: "semibold",
        color: "#ffffff",
        mono: true,
        tabular: true,
      }),
      ...(total > 0
        ? [
            ui.text(`${done}/${total}`, {
              key: "chrono-progress-count",
              size: 9,
              weight: "medium",
              color: "#ffffff",
              mono: true,
              tabular: true,
            }),
          ]
        : []),
    ],
  )

  const titleCol = ui.col({ key: "chrono-header-text", grow: 1, minW: 0, gap: 2 }, [
    ui.row({ key: "chrono-header-role-row", align: "center", gap: 6, w: "full" }, [
      ui.text("coordinator", {
        key: "chrono-role",
        size: 10.5,
        weight: "semibold",
        color: CREW.activeText,
        shrink: true,
      }),
      ui.box(
        {
          key: "chrono-state-pill",
          px: 6,
          py: 1,
          radius: 6,
          fill: hubStateFill,
          border: hubStateBorder,
          borderWidth: 1,
          shrink: true,
        },
        [
          ui.text(hubState, {
            key: "chrono-state",
            size: 9,
            weight: "medium",
            color: hubStateText,
            noWrap: true,
          }),
        ],
      ),
    ]),
    ui.text(heroTitle, {
      key: "chrono-heading",
      size: 15,
      weight: "semibold",
      color: CREW.text,
      truncate: true,
      noWrap: true,
      help: planHeading ? planHeading : snap.title,
    }),
    ...(showLiveLine
      ? [
          ui.row({ key: "chrono-live-row", align: "center", gap: 6, w: "full" }, [
            ui.box({
              key: "chrono-live-dot",
              w: 6,
              h: 6,
              radius: 3,
              fill: liveDotColor,
              shrink: true,
              loop: liveTask && !p.reducedMotion ? "blink:1.8:0.25" : undefined,
            }),
            ui.text(live, {
              key: "chrono-live",
              size: 10.5,
              weight: "medium",
              color: CREW.textSoft,
              grow: 1,
              truncate: true,
              noWrap: true,
            }),
          ]),
        ]
      : []),
  ])

  return ui.col({ key: "chrono-header", w: "full", shrink: false, gap: 0, fill: CREW.bg }, [
    ui.col({ key: "chrono-header-inner", w: "full", gap: 9, pl: 20, pr: 20, pt: 13, pb: 11, shrink: false }, [
      ui.row({ key: "chrono-header-row", w: "full", align: "center", gap: 10, shrink: false }, [
        hubBead,
        titleCol,
        progressBlock,
      ]),
      ui.row({ key: "chrono-time-row", w: "full", align: "center", gap: 8, shrink: false }, [
        ui.text(span?.startClock || "—", {
          key: "chrono-start-clock",
          size: 9,
          color: CREW.textMuted,
          mono: true,
          tabular: true,
          shrink: true,
        }),
        renderProgressSegments(rows, percent),
        ui.text(span?.endClock || "now", {
          key: "chrono-end-clock",
          size: 9,
          color: CREW.textMuted,
          mono: true,
          tabular: true,
          shrink: true,
        }),
        ...(span?.duration
          ? [
              ui.box(
                { key: "chrono-duration-pill", px: 7, py: 2, radius: 6, fill: CREW.surfaceRaised, shrink: true },
                [
                  ui.text(span.duration, {
                    key: "chrono-duration",
                    size: 9,
                    weight: "medium",
                    color: CREW.textSoft,
                    mono: true,
                    tabular: true,
                    noWrap: true,
                  }),
                ],
              ),
            ]
          : []),
      ]),
    ]),
    ui.box({ key: "chrono-header-rule", w: "full", h: 1, fill: CREW.border, shrink: false }),
  ])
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
  const doneCount = summary?.done ?? rows.filter((r) => r.state === "done").length
  const allDone = rows.length > 0 && doneCount === rows.length

  const shapes: CanvasOp[] = []
  if (rows.length > 0) {
    const firstY = layout.rows[0].spineY
    const lastY = layout.rows[layout.rows.length - 1].spineY
    shapes.push({ kind: "line", from: [g.SPINE_X, firstY], to: [g.SPINE_X, lastY], color: CREW.border, width: 2 })
    if (rows.length > 1) {
      const fillY = firstY + ((lastY - firstY) * Math.max(0, Math.min(100, percent))) / 100
      if (fillY > firstY) {
        shapes.push({
          kind: "line",
          from: [g.SPINE_X, firstY],
          to: [g.SPINE_X, fillY],
          color: allDone ? CREW.doneBright : CREW.activeBright,
          width: 3,
        })
      }
      shapes.push({
        kind: "circle",
        center: [g.SPINE_X, fillY],
        radius: 4,
        fill: allDone ? CREW.doneBright : CREW.activeBright,
        stroke: CREW.bg,
        strokeWidth: 2,
      })
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const lr = layout.rows[i]
    const visual = rowVisual(row.state)
    shapes.push({
      kind: "line",
      from: [g.SPINE_X + 15, lr.spineY],
      to: [lr.contentX - 1, lr.spineY],
      color: row.state === "queued" ? CREW.border : visual.bar,
      width: 1.4,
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
        color: phase.state === "done" ? CREW.doneBright : phase.state === "active" ? CREW.activeBright : phase.state === "failed" ? CREW.danger : CREW.border,
        width: 2,
        ...(phase.state === "queued" ? { dash: [2, 2] } : {}),
      })
    }
  }

  const chart = ui.col({ key: "chrono-chart", w: layout.width, h: layout.height, shrink: false, gap: 0 }, [
    ui.canvas({
      key: "chrono-canvas",
      w: layout.width,
      h: layout.height,
      viewBox: [0, 0, layout.width, layout.height],
      shapes,
    }),
    ...rows.map((row, i) => renderRow(view, p.snap, row, i, p, layout)),
  ])

  const filtering = p.filter !== "all" || p.query.trim() !== ""
  const empty =
    rows.length === 0
      ? ui.col({ key: "chrono-empty", w: "full", pad: 28, gap: 4, align: "center" }, [
          ui.text(filtering ? "No tasks match this filter." : "No planned tasks yet.", {
            key: "chrono-empty-title",
            size: 12,
            weight: "semibold",
            color: CREW.textSoft,
            textAlign: "center",
          }),
          ui.text(
            filtering
              ? "Clear the search or choose All to see the full timeline."
              : "Tasks appear here in the order they were planned and ran, one chapter per task from developer to reviewer to QA.",
            {
              key: "chrono-empty-body",
              size: 11,
              color: CREW.textMuted,
              textAlign: "center",
              wrap: true,
              maxLines: 3,
            },
          ),
        ])
      : null

  return ui.col(
    { key: "chrono-root", w: "full", h: "full", grow: 1, minH: 0, gap: 0, fill: CREW.bg },
    [
      renderHeader(view, p.snap, allRows, p),
      ui.col(
        {
          key: "chrono-scroll",
          w: "full",
          grow: 1,
          minH: 0,
          scrollY: true,
          fill: CREW.bg,
        },
        [chart, ...(empty ? [empty] : [])],
      ),
    ],
  )
}
