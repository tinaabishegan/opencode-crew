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
  taskDetailText,
  taskDisplayTitle,
  taskPercent,
  taskStatusText,
} from "../lib/plan.ts"
import { CREW, roleAccent, roleBlockFill, roleIcon, stateAccent, stateTitle, tooltipText } from "../theme.ts"
import { agentBeadTimeline } from "../lib/beads.ts"
import { renderBeadList } from "./Beads.ts"

/**
 * The rail's task plan and compact agent inspector. Each task is a compact
 * color-coded card: solid state badge, readable title, id and commit metadata;
 * active work also shows percent, progress and the live detail line.
 */

export interface TaskRailProps {
  snap: CrewSnapshot
  onSelectAgent(sessionID: string): void
  reducedMotion?: boolean
}

interface RailVisual {
  badge: Color
  tint: Color
  border: Color
  text: Color
  icon: IconName
  card: Color
  cardBorder: Color
  hover: Color
}

function railVisual(state: BoughTaskState): RailVisual {
  switch (state) {
    case "done":
      return {
        badge: CREW.doneDeep,
        tint: CREW.doneTint,
        border: CREW.doneBorder,
        text: CREW.doneText,
        icon: "check",
        card: CREW.surface,
        cardBorder: CREW.borderSoft,
        hover: "#1b2434",
      }
    case "active":
      return {
        badge: CREW.active,
        tint: CREW.activeTint,
        border: CREW.activeBorder,
        text: CREW.activeText,
        icon: "refresh",
        card: CREW.activeTint,
        cardBorder: CREW.activeBorder,
        hover: "#172a4a",
      }
    case "ready":
    case "stalled":
      return {
        badge: CREW.warnDeep,
        tint: CREW.warnTint,
        border: CREW.warnBorder,
        text: CREW.warnText,
        icon: state === "ready" ? "branch" : "circle-exclamation",
        card: CREW.warnTint,
        cardBorder: CREW.warnBorder,
        hover: "#473212",
      }
    case "failed":
      return {
        badge: CREW.danger,
        tint: CREW.dangerTint,
        border: CREW.dangerBorder,
        text: CREW.dangerText,
        icon: "circle-x",
        card: CREW.dangerTint,
        cardBorder: CREW.dangerBorder,
        hover: "#45191e",
      }
    case "queued":
    default:
      return {
        badge: "#334155",
        tint: CREW.queuedTint,
        border: CREW.queuedBorder,
        text: CREW.queuedText,
        icon: "clock",
        card: CREW.surface,
        cardBorder: CREW.borderSoft,
        hover: "#1b2434",
      }
  }
}

function rowTone(state: BoughTaskState): "accent" | "success" | "warning" | "danger" | "neutral" {
  switch (state) {
    case "done":
      return "success"
    case "active":
      return "accent"
    case "ready":
    case "stalled":
      return "warning"
    case "failed":
      return "danger"
    case "queued":
    default:
      return "neutral"
  }
}

function taskHelp(task: CrewTask, prog: BoughTaskProgress, qaPassed: boolean, commit: string | undefined): string {
  return tooltipText(
    `${task.id} · ${task.title}`,
    `${prog.label} · ${taskPercent(task)}%`,
    commit ? `merged ${commit}` : undefined,
    qaPassed ? "QA passed" : undefined,
    task.health === "stalled" ? `stalled — ${task.stalledReason ?? "reason unknown"}` : undefined,
    task.stage === "failed" ? `failed — ${task.failure ?? "reason unknown"}` : undefined,
  )
}

function taskBadge(task: CrewTask, state: BoughTaskState, visual: RailVisual, reducedMotion: boolean | undefined): UiNode {
  return ui.box(
    {
      key: `task-badge-${task.id}`,
      w: 26,
      h: 26,
      radius: 8,
      fill: visual.badge,
      ...(state === "queued" ? { border: visual.border, borderWidth: 1 } : {}),
      align: "center",
      justify: "center",
      shrink: false,
    },
    [
      state === "active" && !reducedMotion
        ? ui.loader({ key: `task-loader-${task.id}`, size: 13, label: `${task.title} running` })
        : ui.icon(visual.icon, {
            key: `task-state-${task.id}`,
            size: 14,
            color: state === "queued" ? CREW.queuedText : "#ffffff",
            shrink: true,
          }),
    ],
  )
}

function renderTaskRow(
  view: View,
  snap: CrewSnapshot,
  task: CrewTask,
  p: TaskRailProps,
): UiNode {
  const prog = taskProgress(task)
  const state = prog.state
  const visual = railVisual(state)
  const percent = taskPercent(task)
  const status = taskStatusText(task)
  const detail = taskDetailText(task, snap)
  const clickable = Boolean(task.workerSessionID)
  const done = state === "done"
  const title = taskDisplayTitle(task)
  const qaPassed = task.qa?.status === "passed" || task.qa?.agentVerdict === "pass"
  const commit = task.merge?.commit ? task.merge.commit.slice(0, 7) : undefined
  const help = taskHelp(task, prog, qaPassed, commit)

  const meta = ui.row({ key: `task-meta-${task.id}`, w: "full", align: "center", gap: 5 }, [
    ui.box(
      {
        key: `task-id-chip-${task.id}`,
        px: 5,
        py: 1,
        radius: 5,
        fill: CREW.surfaceInset,
        border: visual.border,
        borderWidth: 1,
        shrink: true,
      },
      [
        ui.text(task.id, {
          key: `task-id-${task.id}`,
          size: 9.5,
          weight: "semibold",
          color: visual.text,
          mono: true,
        }),
      ],
    ),
    ...(qaPassed
      ? [ui.icon("shield", { key: `task-qa-${task.id}`, size: 10, color: CREW.doneText, help: "QA passed" })]
      : []),
    ...(commit
      ? [
          ui.icon("branch", { key: `task-merge-icon-${task.id}`, size: 10, color: CREW.textMuted, help: `merged ${task.merge!.commit}` }),
          ui.text(commit, {
            key: `task-commit-${task.id}`,
            size: 9.5,
            color: CREW.textMuted,
            mono: true,
            shrink: true,
            noWrap: true,
          }),
        ]
      : []),
    ...(!done
      ? [
          ui.spacer({ key: `task-meta-gap-${task.id}`, grow: 1 }),
          ui.text(`${percent}%`, {
            key: `task-pct-${task.id}`,
            size: 9.5,
            weight: "semibold",
            color: visual.text,
            mono: true,
            tabular: true,
            shrink: true,
          }),
        ]
      : []),
  ])

  const content = ui.row({ key: `task-body-${task.id}`, w: "full", align: "start", gap: 8 }, [
    taskBadge(task, state, visual, p.reducedMotion),
    ui.col({ key: `task-text-${task.id}`, grow: 1, minW: 0, gap: 2 }, [
      ui.text(title, {
        key: `task-title-${task.id}`,
        size: 12,
        weight: done ? "medium" : "semibold",
        color: CREW.text,
        wrap: true,
        maxLines: 2,
        lineHeight: 15,
      }),
      ...(!done
        ? [
            ui.text(status, {
              key: `task-status-${task.id}`,
              size: 10,
              weight: "semibold",
              color: visual.text,
              truncate: true,
              noWrap: true,
            }),
            ...(detail
              ? [
                  ui.text(detail, {
                    key: `task-detail-${task.id}`,
                    size: 9.5,
                    color: CREW.textSoft,
                    lineHeight: 13,
                    wrap: true,
                    maxLines: 2,
                    truncate: true,
                  }),
                ]
              : []),
            ui.progressBar({
              key: `task-bar-${task.id}`,
              w: "full",
              value: percent,
              max: 100,
              tone: rowTone(state),
              height: 4,
            }),
          ]
        : []),
      meta,
    ]),
  ])

  return ui.box(
    {
      key: `task-card-${task.id}`,
      w: "full",
      px: 9,
      py: 8,
      radius: 10,
      fill: visual.card,
      border: visual.cardBorder,
      borderWidth: 1,
      ...(clickable
        ? {
            cursor: "pointer" as const,
            hover: visual.hover,
            focusable: true,
            role: "button" as const,
            onPress: view.Handler(() => p.onSelectAgent(task.workerSessionID!)),
          }
        : {}),
      label: `${task.id} ${title}, ${status}, ${percent} percent`,
      help,
    },
    [content],
  )
}

/** Task plan panel: a quiet heading and one color-coded card per task. */
export function renderTaskRail(view: View, p: TaskRailProps): UiNode | null {
  const tasks = p.snap.tasks.filter((t) => t.stage !== "abandoned")
  if (tasks.length === 0) return null
  const allDone = tasks.every((t) => t.stage === "done")
  return ui.col({ key: "bough-tasks", w: "full", gap: 0 }, [
    ui.row({ key: "bough-tasks-head", w: "full", align: "center", gap: 7, pb: 8, shrink: false }, [
      ui.box({
        key: "bough-tasks-accent",
        w: 3,
        h: 13,
        radius: 1.5,
        fill: allDone ? CREW.doneBright : CREW.activeBright,
        shrink: true,
      }),
      ui.text("Tasks", {
        key: "bough-tasks-label",
        size: 12,
        weight: "semibold",
        color: CREW.text,
        shrink: true,
      }),
    ]),
    ui.col(
      { key: "bough-task-list", w: "full", gap: 6 },
      tasks.map((task) => renderTaskRow(view, p.snap, task, p)),
    ),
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
  const stateWord = stateTitle(a.state, a.waitingOn)
  const what = lines.detail ?? (rawWhat && rawWhat.toLowerCase() !== "idle" ? rawWhat : "")
  const doing = agentDoing(a, p.snap)
  const beadTimeline = agentBeadTimeline(a, p.snap, p.steps)

  return ui.col(
    {
      key: "bough-inspector",
      w: "full",
      shrink: false,
      gap: 0,
      pl: 20,
      pr: 16,
      pb: 14,
      fill: CREW.rail,
      role: "region",
      label: `${label} inspector`,
    },
    [
      ui.box({ key: "bough-inspector-rule", w: "full", h: 1, fill: CREW.border, shrink: false }),
      ui.col({ key: "bough-inspector-body", w: "full", pt: 12, gap: 3 }, [
        ui.row({ key: "insp-head", w: "full", align: "center", gap: 8 }, [
          ui.box(
            {
              key: "insp-role-block",
              w: 28,
              h: 28,
              radius: 8,
              fill: roleBlockFill(a.role),
              align: "center",
              justify: "center",
              shrink: false,
            },
            [ui.icon(roleIcon(a.role), { key: "insp-role-icon", size: 15, color: "#ffffff" })],
          ),
          ui.col({ key: "insp-head-text", grow: 1, minW: 0, gap: 1 }, [
            ui.text(label, {
              key: "insp-name",
              size: 12.5,
              weight: "semibold",
              color: roleAccent(a.role),
              truncate: true,
              noWrap: true,
            }),
            ui.row({ key: "insp-meta-row", w: "full", align: "center", gap: 4 }, [
              ui.text(stateWord, {
                key: "insp-state",
                size: 10.5,
                weight: "medium",
                color: stateAccent(a.state, a.waitingOn),
                shrink: true,
                noWrap: true,
              }),
              ...(goal && goal !== label
                ? [
                    ui.text(`· ${goal}`, {
                      key: "insp-meta",
                      size: 10.5,
                      color: CREW.textMuted,
                      grow: 1,
                      truncate: true,
                      noWrap: true,
                      help: goal,
                    }),
                  ]
                : []),
            ]),
          ]),
        ]),
        ...(what
          ? [
              ui.text(what, {
                key: "insp-what",
                size: 11.5,
                color: CREW.textSoft,
                lineHeight: 16,
                mt: 5,
                maxLines: 3,
                wrap: true,
                truncate: true,
                help: tooltipText(lines.wait, lines.detail, doing, what),
              }),
            ]
          : []),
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
            color: CREW.textSoft,
            mono: true,
            tabular: true,
            shrink: true,
          }),
        ]),
        ui.col({ key: "insp-beads", w: "full", gap: 3, mt: 10 }, [
          ui.row({ key: "insp-beads-head", w: "full", align: "center", gap: 6 }, [
            ui.box({
              key: "insp-beads-accent",
              w: 3,
              h: 10,
              radius: 1.5,
              fill: roleBlockFill(a.role),
              shrink: true,
            }),
            ui.text("What it did", {
              key: "insp-beads-label",
              size: 10,
              weight: "semibold",
              color: CREW.textSoft,
            }),
            ui.spacer({ key: "insp-beads-gap", grow: 1 }),
            ...(beadTimeline.summary
              ? [
                  ui.text(beadTimeline.summary, {
                    key: "insp-beads-summary",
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
            timeline: beadTimeline,
            role: a.role,
            loading: p.steps === undefined,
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
