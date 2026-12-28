import ui from "@opencode/ui"
import type { ActInput, AgentNode, AgentStep, CrewSnapshot, CrewTask, FeedEntry } from "../lib/types.ts"
import type { DrawerAction, DrawerModel } from "../lib/selectors.ts"
import { formatElapsed, stateLabel, toolCallsPerMinute } from "../lib/selectors.ts"
import { modelShort, roleColor, roleLabel, stateColor, stateGlyph, tooltipText } from "../theme.ts"
import { agentBeadTimeline } from "../lib/beads.ts"
import { renderBeadList } from "./Beads.ts"

/**
 * In-place detail drawer rendered under the tree inside a vertical split pane.
 * Selecting another agent swaps this content; the tree above stays mounted.
 */

/** Options for the host confirm dialog (structurally matches `DialogConfirmSpec`). */
export interface ConfirmOptions {
  title: string
  body?: string
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
}

export interface DetailDrawerProps {
  snap: CrewSnapshot
  model: DrawerModel
  now: number
  /** Task ids whose retry/abandon RPC is in flight; their drawer buttons stay disabled. */
  busyTaskIDs?: ReadonlySet<string>
  /** Summarized bead steps for the selected agent (undefined while loading). */
  steps?: AgentStep[]
  /** Host confirm dialog (`Dialog.ConfirmAsync`); without it the action is sent directly. */
  confirm?(opts: ConfirmOptions): Promise<boolean>
  onClose(): void
  onOpenChat(sessionID: string): void
  onCopy(text: string): void
  onAct(input: ActInput): void
}

const SPARK_MINUTES = 12
const REPORT_EXCERPT = 300

function agentElapsed(agent: AgentNode, now: number): string | null {
  const start = agent.time?.startedAt
  if (typeof start !== "number") return null
  if (agent.state === "idle") return null
  const end = agent.state === "done" || agent.state === "failed" ? (agent.time.endedAt ?? agent.time.updatedAt) : now
  return formatElapsed(Math.max(0, end - start))
}

function taskForAgent(snap: CrewSnapshot, agent: AgentNode): CrewTask | undefined {
  return (
    snap.tasks.find((t) => t.workerSessionID === agent.sessionID) ??
    (agent.taskID ? snap.tasks.find((t) => t.id === agent.taskID) : undefined)
  )
}

function entryElapsed(agent: AgentNode, entry: FeedEntry, now: number): string {
  const start = agent.time?.startedAt
  if (typeof start === "number") return formatElapsed(Math.max(0, entry.at - start))
  return formatElapsed(Math.max(0, now - entry.at))
}

function sectionLabel(key: string, text: string): UiNode {
  return ui.text(text, { key, size: 10, weight: "semibold", color: "text-weak", tracking: 0.6 })
}

function renderActions(view: View, p: DetailDrawerProps, task: CrewTask | undefined): UiNode {
  const agent = p.model.agent
  const rootID = p.snap.rootID
  const buttons: UiNode[] = []
  const act = (input: ActInput) => p.onAct(input)
  for (const action of p.model.actions) {
    switch (action) {
      case "open_chat":
        buttons.push(
          ui.button({
            key: "drawer-open-chat",
            text: "Open chat ↗",
            variant: "outline",
            size: "small",
            onPress: view.Handler(() => {
              p.onOpenChat(agent.sessionID)
            }),
          }),
        )
        break
      case "stop":
        buttons.push(
          ui.button({
            key: "drawer-stop",
            text: "Stop",
            variant: "neutral",
            size: "small",
            onPress: view.Handler(() => {
              act({ sessionID: rootID, action: "interrupt", targetID: agent.sessionID, payload: { agentSessionID: agent.sessionID } })
            }),
          }),
        )
        break
      case "copy_id":
        buttons.push(
          ui.button({
            key: "drawer-copy-id",
            text: "Copy id",
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => {
              p.onCopy(agent.sessionID)
            }),
          }),
        )
        break
      case "copy_worktree":
        buttons.push(
          ui.button({
            key: "drawer-copy-wt",
            text: "Copy worktree path",
            variant: "ghost",
            size: "small",
            disabled: !agent.worktree?.directory,
            onPress: view.Handler(() => {
              if (agent.worktree?.directory) p.onCopy(agent.worktree.directory)
            }),
          }),
        )
        break
      case "retry": {
        const busy = Boolean(task && p.busyTaskIDs?.has(task.id))
        buttons.push(
          ui.button({
            key: "drawer-retry",
            text: busy ? "Retrying…" : "Retry",
            variant: "outline",
            size: "small",
            disabled: !task || busy,
            onPress: view.Handler(async () => {
              if (!task || busy) return
              if (p.confirm) {
                const confirmed = await p
                  .confirm({
                    title: `Retry ${task.id}?`,
                    body: `Starts attempt ${task.attempt + 1} for ${task.id} with a fresh worktree and a new worker session. The failure detail stays in the brief.`,
                    confirmLabel: "Retry",
                  })
                  .catch(() => false)
                if (!confirmed) return
              }
              act({
                sessionID: rootID,
                action: "retry",
                targetID: task.id,
                payload: { taskID: task.id, agentSessionID: agent.sessionID },
              })
            }),
          }),
        )
        break
      }
      case "abandon": {
        const busy = Boolean(task && p.busyTaskIDs?.has(task.id))
        buttons.push(
          ui.button({
            key: "drawer-abandon",
            text: busy ? "Abandoning…" : "Abandon",
            variant: "danger",
            size: "small",
            disabled: !task || busy,
            onPress: view.Handler(async () => {
              if (!task || busy) return
              if (p.confirm) {
                const confirmed = await p
                  .confirm({
                    title: `Abandon ${task.id}?`,
                    body: `Stops ${task.id}'s running agents, removes its worktree and marks the task abandoned. This cannot be undone.`,
                    confirmLabel: "Abandon",
                    destructive: true,
                  })
                  .catch(() => false)
                if (!confirmed) return
              }
              act({
                sessionID: rootID,
                action: "abandon",
                targetID: task.id,
                payload: { taskID: task.id, agentSessionID: agent.sessionID },
              })
            }),
          }),
        )
        break
      }
      default:
        break
    }
  }
  return ui.row({ key: "crew-drawer-actions", gap: 5, align: "center", wrap: true }, buttons)
}

function renderFeed(view: View, p: DetailDrawerProps): UiNode {
  const agent = p.model.agent
  if (p.model.feed.length === 0) {
    return ui.text("No activity recorded for this agent yet.", { size: 11, color: "text-weaker" })
  }
  const rows: UiNode[] = p.model.feed.map((entry) => {
    const isUpdate = entry.kind === "update"
    return ui.row(
      {
        key: `feed-${entry.id}`,
        align: "start",
        gap: 6,
      },
      [
        ui.text(entryElapsed(agent, entry, p.now), {
          size: 10,
          mono: true,
          tabular: true,
          color: "text-weaker",
          w: 42,
          shrink: true,
        }),
        ui.text(entry.text, {
          size: 11,
          color: isUpdate ? "text-strong" : entry.kind === "gate" || entry.kind === "escalation" ? "status-warning" : "text-weak",
          weight: isUpdate ? "medium" : "regular",
          grow: 1,
          wrap: true,
          help: tooltipText(entry.text, `kind: ${entry.kind}`),
        }),
        ...(isUpdate
          ? [ui.text("(update)", { size: 10, color: "text-weaker", shrink: true })]
          : []),
      ],
    )
  })
  return ui.col({ key: "crew-drawer-feed", gap: 4 }, rows)
}

function renderFiles(view: View, p: DetailDrawerProps): UiNode | null {
  const files = p.model.agent.files ?? []
  if (files.length === 0) return null
  const chips: UiNode[] = files.slice(0, 20).map((file, i) =>
    ui.box(
      {
        key: `file-${i}`,
        pad: 2,
        px: 5,
        radius: 4,
        fill: "surface-2",
        help: file,
      },
      [ui.text(file, { size: 10, mono: true, color: "text-weak" })],
    ),
  )
  return ui.col({ key: "crew-drawer-files", gap: 4 }, [
    sectionLabel("files-label", "FILES"),
    ui.row({ key: "files-row", gap: 4, wrap: true, align: "center" }, chips),
  ])
}

function renderSparkline(view: View, p: DetailDrawerProps): UiNode | null {
  const values = toolCallsPerMinute(p.snap.feed, p.model.agent.sessionID, p.now, SPARK_MINUTES)
  if (values.every((n) => n === 0)) return null
  return ui.col({ key: "crew-drawer-spark", gap: 3 }, [
    sectionLabel("spark-label", "TOOLS / MIN"),
    ui.chart({
      key: "crew-drawer-spark-chart",
      kind: "sparkline",
      series: [{ name: "tools/min", values, color: roleColor(p.model.agent.role) }],
      height: 34,
    }),
  ])
}

export function renderDetailDrawer(view: View, p: DetailDrawerProps): UiNode {
  const agent = p.model.agent
  const rc = roleColor(agent.role)
  const sc = stateColor(agent.state, agent.waitingOn)
  const glyph = stateGlyph(agent.state, agent.waitingOn)
  const elapsed = agentElapsed(agent, p.now)
  const task = taskForAgent(p.snap, agent)
  const presence = agent.presence?.text?.trim()
  const report = agent.report?.trim()

  const metaParts: string[] = []
  if (elapsed) metaParts.push(`since ${elapsed}`)
  if (agent.worktree?.branch) metaParts.push(agent.worktree.branch)
  if (agent.taskID ?? task?.id) metaParts.push(agent.taskID ?? task!.id)
  if (task) metaParts.push(`attempt ${task.attempt}`)

  const header = ui.col({ key: "crew-drawer-header", gap: 4 }, [
    ui.row({ key: "crew-drawer-title-row", align: "center", gap: 6 }, [
      ui.text(glyph, { size: 13, weight: "semibold", color: sc }),
      ui.text(p.model.title, { size: 13, weight: "semibold", color: "text-strong", truncate: true, grow: 1 }),
      ui.box({ pad: 2, px: 5, radius: 4, fill: "surface-2", shrink: true }, [
        ui.text(roleLabel(agent.role), { size: 10, weight: "semibold", color: rc }),
      ]),
      ui.text(modelShort(agent.model), { size: 10, color: "text-weaker", mono: true, shrink: true }),
      ui.iconButton({
        key: "crew-drawer-close",
        icon: "close",
        variant: "ghost",
        size: "small",
        label: "Close detail",
        help: "Close detail",
        onPress: view.Handler(() => p.onClose()),
      }),
    ]),
    ui.row({ key: "crew-drawer-state-row", align: "center", gap: 6 }, [
      ui.text(stateLabel(agent.state, agent.waitingOn), {
        size: 11,
        weight: "medium",
        color: agent.state === "blocked" && agent.waitingOn === "user" ? "status-warning" : sc,
      }),
      ...(metaParts.length > 0
        ? [
            ui.text("·", { size: 11, color: "text-weaker" }),
            ui.text(metaParts.join(" · "), { size: 11, color: "text-weak", mono: true, truncate: true, grow: 1 }),
          ]
        : []),
    ]),
  ])

  const activity = ui.col({ key: "crew-drawer-activity", gap: 4 }, [
    sectionLabel("activity-label", "ACTIVITY"),
    renderFeed(view, p),
  ])

  const presenceLine = presence
    ? ui.row({ key: "crew-drawer-presence", align: "start", gap: 6 }, [
        ui.text(`"${presence}"`, { size: 12, color: "text-strong", weight: "medium", grow: 1, wrap: true }),
        ui.text("(update)", { size: 10, color: "text-weaker", shrink: true }),
      ])
    : null

  const reportSection = report
    ? ui.col({ key: "crew-drawer-report", gap: 4 }, [
        sectionLabel("report-label", "LATEST REPORT"),
        ui.text(report.length > REPORT_EXCERPT ? `${report.slice(0, REPORT_EXCERPT)}…` : report, {
          size: 11,
          color: "text-base",
          maxLines: 4,
          wrap: true,
          help: report,
          selectable: true,
        }),
      ])
    : null

  const files = renderFiles(view, p)
  const spark = renderSparkline(view, p)
  const beads = agentBeadTimeline(agent, p.snap, p.steps)
  const beadsSection = ui.col({ key: "crew-drawer-beads", gap: 4 }, [
    ui.row({ key: "crew-drawer-beads-head", w: "full", align: "center", gap: 6 }, [
      sectionLabel("beads-label", "WHAT IT DID"),
      ui.spacer({ key: "beads-gap", grow: 1 }),
      ...(beads.summary
        ? [
            ui.text(beads.summary, {
              key: "beads-summary",
              size: 10,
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
      timeline: beads,
      role: agent.role,
      loading: p.steps === undefined,
      maxBeads: 40,
    }),
  ])

  return ui.col(
    {
      key: "crew-detail-drawer",
      grow: 1,
      gap: 8,
      pad: 10,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 8,
      scrollY: true,
    },
    [
      header,
      renderActions(view, p, task),
      ...(presenceLine ? [presenceLine] : []),
      beadsSection,
      activity,
      ...(reportSection ? [reportSection] : []),
      ...(files ? [files] : []),
      ...(spark ? [spark] : []),
    ],
  )
}
