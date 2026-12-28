import ui from "@opencode/ui"
import type { ActInput, AgentStep, CrewSnapshot, CrewTask } from "../lib/types.ts"
import type { DrawerModel } from "../lib/selectors.ts"
import {
  agentTone,
  nodeLines,
  taskProgress,
  type BoughTaskProgress,
  type BoughTaskState,
} from "../lib/bough.ts"
import {
  agentDoing,
  agentGoal,
  agentLabel,
  agentPercent,
  planSummary,
  taskDetailText,
  taskPercent,
  taskStatusText,
} from "../lib/plan.ts"
import { BOUGH, roleColor, stateTitle, tooltipText } from "../theme.ts"
import { agentBeadTimeline } from "../lib/beads.ts"
import { renderBeadList } from "./Beads.ts"

/**
 * The Bough rail's task plan panel and compact agent inspector. The plan leads
 * with the coordinator's heading sentence, live milestone headline, overall
 * progress bar and a vertical checklist: done check / running spinner / queued
 * circle, wrapped task title, percent, per-task progress bar and status text.
 */

export interface TaskRailProps {
  snap: CrewSnapshot
  onSelectAgent(sessionID: string): void
  reducedMotion?: boolean
}

type RailTone = "accent" | "success" | "warning" | "danger" | "neutral"

function rowColor(state: BoughTaskState): Color {
  switch (state) {
    case "done":
      return BOUGH.sage
    case "active":
      return BOUGH.steel
    case "ready":
      return BOUGH.brass
    case "failed":
      return "status-danger"
    case "stalled":
      return "status-warning"
    case "queued":
    default:
      return "text-weaker"
  }
}

function rowTone(state: BoughTaskState): RailTone {
  switch (state) {
    case "done":
      return "success"
    case "active":
      return "accent"
    case "ready":
      return "warning"
    case "failed":
      return "danger"
    case "stalled":
      return "warning"
    case "queued":
    default:
      return "neutral"
  }
}

function taskStateIcon(state: BoughTaskState): IconName {
  switch (state) {
    case "done":
      return "check"
    case "ready":
      return "branch"
    case "failed":
      return "circle-x"
    case "stalled":
      return "circle-exclamation"
    case "active":
    default:
      return "refresh"
  }
}

function taskHelp(task: CrewTask, prog: BoughTaskProgress): string {
  return tooltipText(
    `${task.id} · ${prog.label}`,
    task.brief ? `${task.brief.slice(0, 180)}` : undefined,
    task.health === "stalled" ? `stalled — ${task.stalledReason ?? "reason unknown"}` : undefined,
    task.stage === "failed" ? `failed — ${task.failure ?? "reason unknown"}` : undefined,
  )
}

function taskIcon(
  task: CrewTask,
  state: BoughTaskState,
  reducedMotion: boolean | undefined,
): UiNode {
  if (state === "queued") {
    return ui.box({
      key: `task-circle-${task.id}`,
      w: 12,
      h: 12,
      radius: 6,
      border: BOUGH.steelLine,
      borderWidth: 1.3,
      shrink: false,
    })
  }
  if (state === "active" && !reducedMotion) {
    return ui.loader({ key: `task-loader-${task.id}`, size: 13, label: `${task.title} running` })
  }
  return ui.icon(taskStateIcon(state), {
    key: `task-state-${task.id}`,
    size: 14,
    color: rowColor(state),
    shrink: true,
  })
}

function renderTaskRow(
  view: View,
  snap: CrewSnapshot,
  task: CrewTask,
  last: boolean,
  p: TaskRailProps,
): UiNode {
  const prog = taskProgress(task)
  const state = prog.state
  const percent = taskPercent(task)
  const status = taskStatusText(task)
  const detail = taskDetailText(task, snap)
  const clickable = Boolean(task.workerSessionID)
  const titleColor: Color = state === "done" ? "text-weak" : state === "failed" || state === "active" ? "text-strong" : "text-base"
  const statusColor: Color = state === "done" ? "text-weak" : state === "failed" || state === "stalled" ? rowColor(state) : "text-weak"

  const content = ui.row({ key: `task-body-${task.id}`, w: "full", align: "start", gap: 8 }, [
    ui.box(
      { key: `task-lead-${task.id}`, w: 16, h: 16, align: "center", justify: "center", shrink: false, mt: 1 },
      [taskIcon(task, state, p.reducedMotion)],
    ),
    ui.col({ key: `task-text-${task.id}`, grow: 1, minW: 0, gap: 3 }, [
      ui.row({ key: `task-head-${task.id}`, w: "full", align: "start", gap: 6 }, [
        ui.text(task.title, {
          key: `task-title-${task.id}`,
          size: 12.5,
          weight: state === "done" ? "medium" : "semibold",
          color: titleColor,
          grow: 1,
          wrap: true,
          maxLines: 2,
          lineHeight: 16,
        }),
        ui.text(`${percent}%`, {
          key: `task-pct-${task.id}`,
          size: 10,
          color: state === "queued" ? "text-weaker" : statusColor,
          mono: true,
          tabular: true,
          shrink: true,
          pt: 1,
        }),
      ]),
      ui.progressBar({
        key: `task-bar-${task.id}`,
        w: "full",
        value: percent,
        max: 100,
        tone: rowTone(state),
        height: 3,
      }),
      ui.text(`${task.id} · ${status}`, {
        key: `task-status-${task.id}`,
        size: 10.5,
        color: statusColor,
        weight: state === "failed" || state === "stalled" ? "medium" : "regular",
        truncate: true,
      }),
      ...(detail
        ? [
            ui.text(detail, {
              key: `task-detail-${task.id}`,
              size: 10.5,
              color: "text-weaker",
              lineHeight: 14,
              wrap: true,
              maxLines: 2,
              truncate: true,
            }),
          ]
        : []),
    ]),
  ])

  const help = tooltipText(
    `${task.id} · ${task.title}`,
    status,
    detail || undefined,
    task.health === "stalled" ? `stalled — ${task.stalledReason ?? "reason unknown"}` : undefined,
    task.stage === "failed" ? `failed — ${task.failure ?? "reason unknown"}` : undefined,
  )

  return ui.col({ key: `task-wrap-${task.id}`, w: "full", gap: 0 }, [
    clickable
      ? ui.box(
          {
            key: `task-press-${task.id}`,
            w: "full",
            px: 6,
            mx: -6,
            py: 9,
            radius: 6,
            cursor: "pointer",
            hover: "surface-hover",
            focusable: true,
            role: "button",
            label: `${task.title} — ${status}, ${percent} percent`,
            help,
            onPress: view.Handler(() => p.onSelectAgent(task.workerSessionID!)),
          },
          [content],
        )
      : ui.box(
          { key: `task-static-${task.id}`, w: "full", px: 6, mx: -6, py: 9, help },
          [content],
        ),
    ...(!last
      ? [ui.box({ key: `task-rule-${task.id}`, w: "full", h: 1, fill: BOUGH.hairlineSoft, ml: -6, mr: -6 })]
      : []),
  ])
}

/** Task plan panel: plan heading, live milestone headline, overall bar and checklist rows. */
export function renderTaskRail(view: View, p: TaskRailProps): UiNode | null {
  const tasks = p.snap.tasks.filter((t) => t.stage !== "abandoned")
  const summary = planSummary(p.snap)
  if (tasks.length === 0 && !summary?.heading) return null
  const percent = summary?.percent ?? 0
  const overallTone: RailTone =
    tasks.length > 0 && tasks.every((t) => t.stage === "done")
      ? "success"
      : summary && summary.failed > 0 && summary.active === 0
        ? "danger"
        : "accent"
  const liveTask = [...tasks]
    .filter((t) => t.stage !== "done" && t.stage !== "queued")
    .sort((a, b) => b.time.updatedAt - a.time.updatedAt)[0]
  const headlineColor: Color = liveTask
    ? liveTask.stage === "failed"
      ? "status-danger"
      : liveTask.health === "stalled"
        ? "status-warning"
        : "text-strong"
    : "text-weak"

  const header: UiNode[] = []
  if (summary?.heading) {
    header.push(
      ui.text(summary.heading, {
        key: "bough-plan-heading",
        size: 13.5,
        weight: "semibold",
        color: "text-strong",
        lineHeight: 19,
        wrap: true,
        maxLines: 3,
      }),
    )
  } else {
    header.push(
      ui.text("Tasks", {
        key: "bough-tasks-label",
        size: 10.5,
        weight: "semibold",
        color: "text-weak",
        tracking: 0.45,
        pb: 2,
      }),
    )
  }
  if (summary?.headline) {
    header.push(
      ui.row({ key: "bough-plan-headline-row", w: "full", align: "center", gap: 6, mt: 6 }, [
        ui.box({
          key: "bough-plan-live-dot",
          w: 6,
          h: 6,
          radius: 3,
          fill: liveTask ? rowColor(taskProgress(liveTask).state) : BOUGH.sage,
          shrink: true,
          loop: liveTask && !p.reducedMotion ? "blink:1.8:0.25" : undefined,
        }),
        ui.text(summary.headline, {
          key: "bough-plan-headline",
          size: 11.5,
          weight: "medium",
          color: headlineColor,
          grow: 1,
          wrap: true,
          maxLines: 2,
          lineHeight: 15,
        }),
      ]),
    )
  }
  if (tasks.length > 0) {
    header.push(
      ui.row({ key: "bough-plan-progress", w: "full", align: "center", gap: 8, mt: 8 }, [
        ui.progressBar({
          key: "bough-plan-bar",
          grow: 1,
          value: percent,
          max: 100,
          tone: overallTone,
          height: 5,
          label: `Plan progress ${percent} percent`,
        }),
        ui.text(`${summary?.done ?? 0}/${summary?.total ?? tasks.length} · ${percent}%`, {
          key: "bough-plan-percent",
          size: 10,
          weight: "semibold",
          color: "text-base",
          mono: true,
          tabular: true,
          shrink: true,
        }),
      ]),
    )
  }

  return ui.col({ key: "bough-tasks", w: "full", gap: 0 }, [
    ui.col({ key: "bough-plan-head", w: "full", gap: 0 }, header),
    ...(tasks.length > 0
      ? [
          ui.col(
            { key: "bough-task-list", w: "full", gap: 0, mt: 8 },
            tasks.map((task, i) => renderTaskRow(view, p.snap, task, i === tasks.length - 1, p)),
          ),
        ]
      : []),
  ])
}

export interface InspectorProps {
  snap: CrewSnapshot
  model: DrawerModel
  detailsOpen: boolean
  /** Summarized bead steps for the selected agent (undefined while loading). */
  steps?: AgentStep[]
  onOpenChat(sessionID: string): void
  onAct(input: ActInput): void
  onDetails(open: boolean): void
}

/** Compact inspector shown at the bottom of the rail while an agent is selected. */
export function renderInspector(view: View, p: InspectorProps): UiNode {
  const a = p.model.agent
  const tone = agentTone(a.state, a.waitingOn)
  const label = agentLabel(a, p.snap)
  const goal = agentGoal(a, p.snap)
  const percent = agentPercent(a, p.snap)
  const rawWhat = (a.activity ?? "").trim()
  const lines = nodeLines(a)
  const what =
    lines.detail ?? (rawWhat && rawWhat.toLowerCase() !== "idle" ? rawWhat : stateTitle(a.state, a.waitingOn))
  const meta = `${stateTitle(a.state, a.waitingOn)}${goal && goal !== label ? ` · ${goal}` : ""}`
  const metaColor: Color = tone === "blocked" ? BOUGH.brass : "text-weak"
  const doing = agentDoing(a, p.snap)
  const beadTimeline = agentBeadTimeline(a, p.snap, p.steps)

  return ui.col(
    {
      key: "bough-inspector",
      w: "full",
      shrink: false,
      gap: 0,
      pl: 28,
      pr: 24,
      pb: 18,
      role: "region",
      label: `${label} inspector`,
    },
    [
      ui.box({ key: "bough-inspector-rule", w: "full", h: 1, fill: BOUGH.hairline, shrink: false }),
      ui.col({ key: "bough-inspector-body", w: "full", pt: 14, gap: 3 }, [
        ui.text(label, {
          key: "insp-name",
          size: 12.5,
          weight: "semibold",
          color: roleColor(a.role),
          truncate: true,
        }),
        ui.text(meta, {
          key: "insp-meta",
          size: 11,
          color: metaColor,
          truncate: true,
          help: goal || undefined,
        }),
        ui.text(what, {
          key: "insp-what",
          size: 11.5,
          color: "text-base",
          lineHeight: 16,
          mt: 3,
          maxLines: 3,
          wrap: true,
          truncate: true,
          help: tooltipText(lines.wait, lines.detail, doing, what),
        }),
        ui.row({ key: "insp-progress", w: "full", align: "center", gap: 8, mt: 8 }, [
          ui.progressBar({
            key: "insp-progress-bar",
            grow: 1,
            value: percent,
            max: 100,
            tone: tone === "failed" ? "danger" : tone === "done" ? "success" : tone === "blocked" ? "warning" : "accent",
            height: 4,
            label: `Agent progress ${percent} percent`,
          }),
          ui.text(`${percent}%`, {
            key: "insp-pct",
            size: 10,
            color: "text-weak",
            mono: true,
            tabular: true,
            shrink: true,
          }),
        ]),
        ui.col({ key: "insp-beads", w: "full", gap: 3, mt: 10 }, [
          ui.row({ key: "insp-beads-head", w: "full", align: "center", gap: 6 }, [
            ui.text("WHAT IT DID", {
              key: "insp-beads-label",
              size: 9.5,
              weight: "semibold",
              color: "text-weak",
              tracking: 0.5,
            }),
            ui.spacer({ key: "insp-beads-gap", grow: 1 }),
            ...(beadTimeline.summary
              ? [
                  ui.text(beadTimeline.summary, {
                    key: "insp-beads-summary",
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
            timeline: beadTimeline,
            role: a.role,
            loading: p.steps === undefined,
            maxBeads: 5,
          }),
        ]),
        ui.row({ key: "insp-actions", align: "center", gap: 7, mt: 10, wrap: true }, [
          ui.button({
            key: "insp-open-chat",
            text: "Open chat",
            variant: "outline",
            size: "small",
            onPress: view.Handler(() => p.onOpenChat(a.sessionID)),
          }),
          ui.button({
            key: "insp-stop",
            text: "Stop",
            variant: "outline",
            size: "small",
            onPress: view.Handler(() =>
              p.onAct({
                sessionID: p.snap.rootID,
                action: "interrupt",
                targetID: a.sessionID,
                payload: { agentSessionID: a.sessionID },
              }),
            ),
          }),
          ui.spacer({ grow: 1 }),
          ui.iconButton({
            key: "insp-details",
            icon: p.detailsOpen ? "collapse" : "expand",
            variant: p.detailsOpen ? "outline" : "ghost",
            size: "small",
            label: p.detailsOpen ? "Hide full details" : "Show full details",
            help: p.detailsOpen ? "Back to the tree" : "Full activity, files and report",
            pressed: p.detailsOpen,
            expanded: p.detailsOpen,
            onPress: view.Handler(() => p.onDetails(!p.detailsOpen)),
          }),
        ]),
      ]),
    ],
  )
}
