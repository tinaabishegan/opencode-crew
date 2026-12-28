import ui from "@opencode/ui"
import type { ActInput, CrewSnapshot, CrewTask } from "../lib/types.ts"
import type { DrawerModel } from "../lib/selectors.ts"
import { agentTone, nodeLines, taskProgress, type BoughTaskProgress, type BoughTick } from "../lib/bough.ts"
import { BOUGH, roleLabel, stateTitle, tooltipText } from "../theme.ts"

/**
 * The Bough rail's lower half: the Tasks list (title + state glyph + five gate
 * ticks) and the compact inspector for the selected agent. The inspector shows
 * only what answers "what is this agent doing"; full feed/files/report/retry
 * live behind its details toggle.
 */

export interface TaskRailProps {
  snap: CrewSnapshot
  onSelectAgent(sessionID: string): void
}

function tickFill(tick: BoughTick): Color {
  switch (tick) {
    case "done":
      return BOUGH.sageTick
    case "active":
      return BOUGH.steelTick
    case "ready":
      return BOUGH.taskReady
    case "failed":
      return "status-danger"
    case "pending":
    default:
      return BOUGH.taskTrack
  }
}

function taskStateColor(prog: BoughTaskProgress): Color {
  switch (prog.state) {
    case "done":
      return BOUGH.sage
    case "active":
      return BOUGH.steel
    case "ready":
      return BOUGH.brass
    case "failed":
      return "status-danger"
    case "stalled":
    default:
      return "status-warning"
  }
}

function taskStateIcon(prog: BoughTaskProgress): IconName {
  switch (prog.state) {
    case "done":
      return "check"
    case "active":
      return "refresh"
    case "ready":
      return "branch"
    case "failed":
      return "circle-x"
    case "stalled":
    default:
      return "circle-exclamation"
  }
}

function taskHelp(task: CrewTask, prog: BoughTaskProgress): string {
  return tooltipText(
    `${task.id} · ${prog.label}`,
    task.health === "stalled" ? `stalled — ${task.stalledReason ?? "reason unknown"}` : undefined,
    task.stage === "failed" ? `failed — ${task.failure ?? "reason unknown"}` : undefined,
  )
}

function renderTaskRow(view: View, task: CrewTask, last: boolean, p: TaskRailProps): UiNode {
  const prog = taskProgress(task)
  const clickable = Boolean(task.workerSessionID)
  const titleColor: Color = prog.state === "done" ? "text-weak" : prog.state === "failed" ? "text-base" : "text-strong"
  const content = ui.col({ key: `task-${task.id}`, w: "full", gap: 0 }, [
    ui.row({ key: `task-head-${task.id}`, w: "full", align: "center", gap: 8 }, [
      ui.text(task.title, {
        key: `task-title-${task.id}`,
        size: 12.5,
        weight: prog.state === "done" ? "medium" : "semibold",
        color: titleColor,
        grow: 1,
        truncate: true,
      }),
      ui.icon(taskStateIcon(prog), {
        key: `task-state-${task.id}`,
        size: 14,
        color: taskStateColor(prog),
      }),
    ]),
    ui.row(
      { key: `task-ticks-${task.id}`, w: "full", align: "center", gap: 4, mt: 9 },
      prog.ticks.map((tick, i) =>
        ui.box({ key: `task-tick-${task.id}-${i}`, grow: 1, h: 2, radius: 1, fill: tickFill(tick) }),
      ),
    ),
  ])
  return ui.col({ key: `task-wrap-${task.id}`, w: "full", gap: 0 }, [
    clickable
      ? ui.box(
          {
            key: `task-press-${task.id}`,
            w: "full",
            px: 6,
            mx: -6,
            py: 10,
            radius: 6,
            cursor: "pointer",
            hover: "surface-hover",
            focusable: true,
            role: "button",
            label: `${task.title} — ${prog.label}`,
            help: taskHelp(task, prog),
            onPress: view.Handler(() => p.onSelectAgent(task.workerSessionID!)),
          },
          [content],
        )
      : ui.box({ key: `task-static-${task.id}`, w: "full", px: 6, mx: -6, py: 10, help: taskHelp(task, prog) }, [
          content,
        ]),
    ...(!last
      ? [ui.box({ key: `task-rule-${task.id}`, w: "full", h: 1, fill: BOUGH.hairlineSoft, ml: -6, mr: -6 })]
      : []),
  ])
}

/** Tasks rail section, or null when the crew has no live (non-abandoned) tasks yet. */
export function renderTaskRail(view: View, p: TaskRailProps): UiNode | null {
  const tasks = p.snap.tasks.filter((t) => t.stage !== "abandoned")
  if (tasks.length === 0) return null
  return ui.col({ key: "bough-tasks", w: "full", gap: 0 }, [
    ui.text("Tasks", {
      key: "bough-tasks-label",
      size: 10.5,
      weight: "semibold",
      color: "text-weak",
      tracking: 0.45,
      pl: 6,
      pb: 2,
    }),
    ...tasks.map((task, i) => renderTaskRow(view, task, i === tasks.length - 1, p)),
  ])
}

export interface InspectorProps {
  snap: CrewSnapshot
  model: DrawerModel
  detailsOpen: boolean
  onOpenChat(sessionID: string): void
  onAct(input: ActInput): void
  onDetails(open: boolean): void
}

/** Compact inspector shown at the bottom of the rail while an agent is selected. */
export function renderInspector(view: View, p: InspectorProps): UiNode {
  const a = p.model.agent
  const tone = agentTone(a.state, a.waitingOn)
  const rawWhat = (a.activity ?? "").trim()
  const lines = nodeLines(a)
  const what =
    lines.detail ?? (rawWhat && rawWhat.toLowerCase() !== "idle" ? rawWhat : stateTitle(a.state, a.waitingOn))
  const meta = `${roleLabel(a.role)} · ${stateTitle(a.state, a.waitingOn)}`
  const metaColor: Color = tone === "blocked" ? BOUGH.brass : "text-weak"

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
      label: `${a.name} inspector`,
    },
    [
      ui.box({ key: "bough-inspector-rule", w: "full", h: 1, fill: BOUGH.hairline, shrink: false }),
      ui.col({ key: "bough-inspector-body", w: "full", pt: 14, gap: 3 }, [
        ui.text(a.name, {
          key: "insp-name",
          size: 12.5,
          weight: "semibold",
          color: "text-strong",
          truncate: true,
        }),
        ui.text(meta, {
          key: "insp-meta",
          size: 11,
          color: metaColor,
          truncate: true,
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
          help: tooltipText(lines.wait, lines.detail, what),
        }),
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
