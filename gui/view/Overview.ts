import ui from "@opencode/ui"
import type { ActInput, AgentNode, AgentSegment, CrewSnapshot, CrewTask, Need } from "../lib/types.ts"
import type { FeedKindFilter, UiAction, UiState, UiTab } from "../lib/store.ts"
import {
  MODEL_ROLES,
  cycleNeedSession,
  drawerModel,
  formatElapsed,
  modelLabel,
  modelSelectOptions,
  modelSelectValue,
  modelSourceLabel,
  moveSelection,
  navRows,
  needsCount,
  pipelineColumns,
  setModelPayload,
  summary,
  type AgentFilter,
  type DrawerModel,
  type PipelineChip,
} from "../lib/selectors.ts"
import { renderNeedsYou } from "./NeedsYou.ts"
import { renderAgentTree } from "./AgentTree.ts"
import { renderDetailDrawer, type ConfirmOptions } from "./DetailDrawer.ts"
import { renderTimeline, type TimelineHover } from "./Timeline.ts"
import { renderFeed } from "./Feed.ts"
import { tooltipText } from "../theme.ts"

/**
 * Crew Mission Control panel root: header + tabs (Overview / Timeline / Feed),
 * the panel-wide keyboard keymap layer, and the Overview tab body (Needs you,
 * summary, filters and search, agent tree + in-place detail drawer, pipeline).
 */

export interface OverviewProps {
  snap: CrewSnapshot | null
  ui: UiState
  now: number
  active: boolean
  loading?: boolean
  error?: string | null
  reducedMotion?: boolean
  /** Panel pane height in points, used to translate split-pane sizes into drawer height. */
  panelHeight?: number
  /** Panel pane width in points, used to fit the Timeline canvas. */
  panelWidth?: number
  /** Host-owned search field content for the Overview tree. */
  searchEditor: Editor
  /** Timeline segments from RPC `crew.timeline`. */
  segments: AgentSegment[]
  timelineHover: TimelineHover | null
  /** Feed entries newer than what the reader has seen while scrolled up. */
  feedUnseen: number
  onAction(action: UiAction): void
  onAct(input: ActInput): void
  /** Task ids whose retry/abandon RPC is in flight (drawer buttons disabled). */
  busyTaskIDs?: ReadonlySet<string>
  /** Host confirm dialog for the drawer's Retry / Abandon buttons. */
  confirm?(opts: ConfirmOptions): Promise<boolean>
  onOpenSession(sessionID: string): void
  onOpenChat(sessionID: string): void
  onCopy(text: string): void
  onOpenConfig?(need: Need): void
  onRetry?(): void
  onTimelineHover(next: TimelineHover | null): void
  onFeedVisibleRows(first: number, last: number): void
  onFeedFollow(follow: boolean): void
}

const TABS: Array<{ id: UiTab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "timeline", label: "Timeline" },
  { id: "feed", label: "Feed" },
]

const FILTERS: Array<{ id: AgentFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "working", label: "Working" },
  { id: "needs", label: "Needs you" },
  { id: "done", label: "Done" },
]

function treeVersion(snap: CrewSnapshot, ui: UiState, now: number): string {
  const anyTimer = snap.agents.some(
    (a) =>
      typeof a.time.startedAt === "number" &&
      a.state !== "idle" &&
      a.state !== "done" &&
      a.state !== "failed",
  )
  const agents = snap.agents
    .map((a: AgentNode) =>
      [
        a.sessionID,
        a.parentID,
        a.role,
        a.name,
        a.state,
        a.waitingOn ?? "",
        a.pendingAsks ?? 0,
        a.activity,
        a.presence?.text ?? "",
        a.presence?.at ?? "",
        a.tool?.name ?? "",
        a.tool?.since ?? "",
        a.tool?.status ?? "",
        a.taskID ?? "",
        a.worktree?.branch ?? "",
        a.model?.providerID ?? "",
        a.model?.id ?? "",
        a.time.startedAt ?? "",
        a.time.endedAt ?? "",
        a.time.updatedAt,
        a.files.length,
      ].join("~"),
    )
    .join("|")
  return `${snap.rootID}:${agents}:${ui.collapsed.join(",")}:${ui.selectedId ?? ""}:${ui.filter}:${ui.query}:${
    anyTimer ? Math.floor(now / 1000) : ""
  }`
}

function drawerVersion(
  snap: CrewSnapshot,
  model: DrawerModel,
  ui: UiState,
  now: number,
  busyTaskIDs?: ReadonlySet<string>,
): string {
  const a = model.agent
  const ticking =
    typeof a.time.startedAt === "number" && a.state !== "idle" && a.state !== "done" && a.state !== "failed"
  return [
    snap.rootID,
    a.sessionID,
    a.state,
    a.waitingOn ?? "",
    a.activity,
    a.presence?.text ?? "",
    a.presence?.at ?? "",
    a.report ?? "",
    a.files.join(","),
    a.worktree?.branch ?? "",
    a.worktree?.directory ?? "",
    a.taskID ?? "",
    a.model?.id ?? "",
    a.time.startedAt ?? "",
    a.time.endedAt ?? "",
    a.time.updatedAt,
    model.feed.map((f) => `${f.id}:${f.at}`).join(","),
    model.actions.join(","),
    model.title,
    model.subtitle,
    ui.drawerHeight,
    snap.tasks.map((t) => `${t.id}:${t.stage}:${t.health}:${t.attempt}`).join("|"),
    busyTaskIDs && busyTaskIDs.size > 0 ? [...busyTaskIDs].sort().join(",") : "",
    ticking ? Math.floor(now / 1000) : "",
  ].join("~")
}

function pipelineVersion(snap: CrewSnapshot): string {
  return snap.tasks
    .map((t) => [t.id, t.stage, t.health, t.workerSessionID ?? "", t.failure ?? "", t.stalledReason ?? "", t.time.updatedAt].join("~"))
    .join("|")
}

function markerColor(marker: PipelineChip["marker"]): Color {
  switch (marker) {
    case "✓":
      return "status-success"
    case "✕":
      return "status-danger"
    case "⚠":
      return "status-warning"
    case "●":
      return "accent"
    case "○":
    case "🔒":
    default:
      return "text-weak"
  }
}

function renderHeader(view: View, p: OverviewProps): UiNode | null {
  const snap = p.snap
  const version = `${snap?.rootID ?? ""}:${snap?.title ?? ""}:${snap?.version ?? ""}:${snap ? 1 : 0}:${p.ui.tab}:${p.ui.modelsOpen ? 1 : 0}`
  return view.Memo("crew-header", version, () => {
    const title = snap?.title || "Crew"
    return ui.col(
      {
        key: "crew-header-box",
        pad: 10,
        pl: 12,
        pr: 12,
        pb: 6,
        gap: 4,
        fill: "bg-weak",
        border: "border-weak",
        borderWidth: 1,
      },
      [
        ui.row({ align: "center", gap: 6 }, [
          ui.icon("outline-worktree", { size: 14, color: "accent" }),
          ui.text("Crew", { size: 13, weight: "semibold", color: "text-strong" }),
          ui.text(title, { size: 12, color: "text-weak", grow: 1, truncate: true, help: snap?.directory ?? title }),
          ui.row({ key: "crew-live", align: "center", gap: 4, shrink: true }, [
            ui.text("●", { size: 10, color: snap ? "status-success" : "text-weaker" }),
            ui.text(snap ? "Live" : "Connecting", { size: 10, color: "text-weak" }),
          ]),
        ]),
        ui.row({ key: "crew-tabs-row", align: "center", gap: 6 }, [
          ui.tabs({
            key: "crew-tabs",
            items: TABS.map((t) => ({ id: t.id, label: t.label })),
            value: p.ui.tab,
            variant: "pill",
            size: "small",
            onChange: view.Handler((ev: UiEvent) => {
              const tab = ev.value
              if (tab === "overview" || tab === "timeline" || tab === "feed") p.onAction({ type: "tab", tab })
            }),
          }),
          ui.spacer({ grow: 1 }),
          ...(snap
            ? [
                ui.iconButton({
                  key: "crew-models-toggle",
                  icon: "outline-dots",
                  variant: p.ui.modelsOpen ? "outline" : "ghost",
                  size: "small",
                  label: "Models",
                  help: "Effective model per Crew role — show or hide the Models card",
                  pressed: p.ui.modelsOpen,
                  expanded: p.ui.modelsOpen,
                  onPress: view.Handler(() => p.onAction({ type: "modelsOpen", open: !p.ui.modelsOpen })),
                }),
                ui.text(`v${snap.version}`, { size: 10, color: "text-weaker", mono: true }),
              ]
            : []),
        ]),
      ],
    )
  })
}

function renderSummary(view: View, snap: CrewSnapshot): UiNode {
  const s = summary(snap)
  const dot = (key: string) => ui.text("·", { key, size: 11, color: "text-weaker" })
  return ui.row({ key: "crew-summary", align: "center", gap: 6, pad: 2, px: 2 }, [
    ui.text(`${s.working} working`, {
      size: 12,
      weight: s.working > 0 ? "medium" : "regular",
      color: s.working > 0 ? "text-base" : "text-weaker",
    }),
    dot("d1"),
    ui.text(`${s.done} done`, {
      size: 12,
      weight: s.done > 0 ? "medium" : "regular",
      color: s.done > 0 ? "status-success" : "text-weaker",
    }),
    dot("d2"),
    ui.text(`${s.needs} needs you`, {
      size: 12,
      weight: s.needs > 0 ? "semibold" : "regular",
      color: s.needs > 0 ? "status-warning" : "text-weaker",
    }),
  ])
}

function filterChip(view: View, id: AgentFilter, label: string, active: boolean, onPress: () => void): UiNode {
  return ui.box(
    {
      key: `filter-${id}`,
      pad: 3,
      px: 8,
      radius: 10,
      fill: active ? "surface-selected" : "surface-1",
      border: active ? "accent" : "border-weak",
      borderWidth: 1,
      cursor: "pointer",
      hover: "surface-hover",
      onPress: view.Handler(onPress),
      role: "button",
      label: `${label} agents`,
    },
    [ui.text(label, { size: 11, weight: active ? "semibold" : "regular", color: active ? "text-strong" : "text-weak" })],
  )
}

function renderFilterBar(view: View, p: OverviewProps): UiNode {
  const chips = FILTERS.map((f) =>
    filterChip(view, f.id, f.label, p.ui.filter === f.id, () => p.onAction({ type: "filter", filter: f.id })),
  )
  return ui.col({ key: "crew-filterbar", gap: 6 }, [
    ui.row({ key: "crew-filter-chips", gap: 4, wrap: true, align: "center" }, chips),
    ui.field({
      key: "crew-search",
      editor: p.searchEditor,
      placeholder: "Search name, role, task, branch",
      size: "small",
      icon: "magnifying-glass",
      variant: "default",
      keys: ["Escape"],
      clearable: p.searchEditor.Text().length > 0,
      w: "full",
      onSubmit: view.Handler((ev: UiEvent) => {
        p.onAction({ type: "query", query: ev.text ?? p.searchEditor.Text() })
      }),
    }),
  ])
}

function chipTooltip(chip: PipelineChip, task: CrewTask | undefined): string {
  return tooltipText(
    `${chip.taskID}: ${chip.title}`,
    task?.health === "stalled" ? `stalled — ${task.stalledReason ?? "reason unknown"}` : undefined,
    task?.stage === "failed" ? `failed — ${task.failure ?? "reason unknown"}` : undefined,
    chip.marker === "🔒" ? "waiting for review to pass" : undefined,
    !chip.clickable && chip.workerSessionID ? "no clickable worker yet" : undefined,
  )
}

function renderPipelineChip(
  view: View,
  stage: string,
  chip: PipelineChip,
  task: CrewTask | undefined,
  onAction: (action: UiAction) => void,
): UiNode {
  const clickable = chip.clickable && Boolean(chip.workerSessionID)
  const color = markerColor(chip.marker)
  const box = ui.box(
    {
      key: `chip-${stage}-${chip.taskID}`,
      pad: 4,
      px: 6,
      radius: 6,
      fill: clickable ? "surface-2" : "surface-1",
      opacity: clickable ? 1 : 0.55,
      cursor: clickable ? "pointer" : "default",
      hover: clickable ? "surface-hover" : undefined,
      border: chip.marker === "✕" ? "status-danger" : chip.marker === "⚠" ? "status-warning" : "border-weak",
      borderWidth: 1,
      onPress: clickable
        ? view.Handler(() => onAction({ type: "select", id: chip.workerSessionID! }))
        : undefined,
      role: clickable ? "button" : "none",
      label: `${chip.taskID} ${chip.title} ${chip.marker}`,
    },
    [
      ui.row({ align: "center", gap: 4 }, [
        ui.text(chip.taskID, { size: 10, mono: true, color: "text-weak", weight: "medium" }),
        ui.text(chip.marker, { size: 11, color }),
      ]),
    ],
  )
  const tip = chipTooltip(chip, task)
  return ui.tooltip({ key: `tip-${stage}-${chip.taskID}`, side: "top" }, [
    box,
    ui.text(tip, { size: 11, wrap: true, maxW: 260, color: "text-base" }),
  ])
}

function renderPipeline(view: View, snap: CrewSnapshot, onAction: (action: UiAction) => void): UiNode {
  const tasks = snap.tasks
  const columns = pipelineColumns(tasks)
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const titleByStage: Record<string, string> = { plan: "Plan", build: "Build", review: "Review", merge: "Merge", qa: "QA" }
  const hasTasks = tasks.some((t) => t.stage !== "abandoned")
  return ui.col(
    {
      key: "crew-pipeline",
      pad: 8,
      gap: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 8,
    },
    [
      ui.text("PIPELINE", { size: 10, weight: "semibold", color: "text-weak", tracking: 0.6 }),
      ...(!hasTasks
        ? [ui.text("No crew tasks yet — run /ship <task>", { size: 11, color: "text-weaker" })]
        : [
            ui.row({ key: "crew-pipeline-cols", gap: 6, align: "start" }, columns.map((col) =>
              ui.col({ key: `pcol-${col.stage}`, grow: 1, minW: 0, gap: 4 }, [
                ui.text(titleByStage[col.stage] ?? col.stage, {
                  size: 10,
                  weight: "semibold",
                  color: "text-weak",
                }),
                ...(col.chips.length > 0
                  ? col.chips.map((chip) => renderPipelineChip(view, col.stage, chip, byId.get(chip.taskID), onAction))
                  : [ui.text("—", { size: 11, color: "text-weaker" })]),
              ]),
            )),
          ]),
    ],
  )
}

function renderPlaceholder(view: View, p: OverviewProps): UiNode {
  if (p.error) {
    return ui.col({ key: "crew-error", pad: 10, gap: 6, radius: 8, fill: "status-danger-bg", border: "status-danger", borderWidth: 1 }, [
      ui.text("Crew could not load this session", { size: 12, weight: "semibold", color: "status-danger" }),
      ui.text(p.error, { size: 11, color: "text-weak", mono: true, wrap: true }),
      ...(p.onRetry
        ? [
            ui.row({ gap: 6 }, [
              ui.button({
                key: "crew-retry-load",
                text: "Retry",
                variant: "outline",
                size: "small",
                onPress: view.Handler(() => p.onRetry?.()),
              }),
            ]),
          ]
        : []),
    ])
  }
  return ui.col({ key: "crew-loading", pad: 10, gap: 4 }, [
    p.reducedMotion
      ? ui.text("Loading crew…", { size: 12, weight: "medium", color: "text-weak" })
      : ui.shimmer("Loading crew…", { size: 12 }),
    ui.text("Reading the agent tree for this session.", { size: 11, color: "text-weaker" }),
  ])
}

const MIN_TREE_HEIGHT = 140
const MIN_DRAWER_HEIGHT = 120

function modelsVersion(snap: CrewSnapshot, open: boolean): string {
  const models = MODEL_ROLES.map((r) => `${r}:${snap.models?.[r]?.model ?? ""}:${snap.models?.[r]?.source ?? ""}`).join("|")
  return `${open ? 1 : 0}:${snap.rootID}:${models}:${(snap.availableModels ?? []).join(",")}`
}

function renderModels(view: View, p: OverviewProps, snap: CrewSnapshot): UiNode {
  const rows = MODEL_ROLES.map((role) => {
    const m = snap.models?.[role] ?? { model: null, source: "coordinator" as const }
    return ui.col({ key: `model-row-${role}`, gap: 3 }, [
      ui.row({ key: `model-row-${role}-head`, align: "center", gap: 6 }, [
        ui.text(role, { size: 11, weight: "semibold", color: "text-strong" }),
        ui.text(modelLabel(m), { size: 11, color: "text-base", grow: 1, truncate: true, mono: true, help: m.model ?? "inherits the coordinator's model" }),
        ui.text(modelSourceLabel(m.source), {
          size: 10,
          color: m.source === "session" ? "accent" : "text-weaker",
        }),
      ]),
      ui.select({
        key: `model-select-${role}`,
        w: "full",
        value: modelSelectValue(m),
        options: modelSelectOptions(snap.availableModels, m),
        label: `Model for ${role}`,
        onChange: view.Handler((ev: UiEvent) => {
          const value = typeof ev.value === "string" ? ev.value : ""
          if (!value) return
          p.onAct({ sessionID: snap.rootID, action: "set_model", payload: setModelPayload(role, value) })
        }),
      }),
    ])
  })
  return ui.col(
    {
      key: "crew-models-card",
      pad: 8,
      gap: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 8,
    },
    [
      ui.row({ key: "crew-models-head", align: "center", gap: 6 }, [
        ui.text("MODELS", { size: 10, weight: "semibold", color: "text-weak", tracking: 0.6 }),
        ui.text("Session overrides apply from the next dispatch", {
          size: 10,
          color: "text-weaker",
          grow: 1,
          truncate: true,
        }),
      ]),
      ...rows,
    ],
  )
}

export function renderOverview(view: View, p: OverviewProps): UiNode {
  const snap = p.snap
  const st = p.ui
  const panelH =
    typeof p.panelHeight === "number" && Number.isFinite(p.panelHeight) && p.panelHeight > 240 ? p.panelHeight : 620

  // Panel keymap layer: works while focus is on the frame or inside it, outside
  // a text field. Keys are only claimed on tabs where they mean something.
  const keys =
    st.tab === "overview" && snap
      ? ["Escape", "ArrowUp", "ArrowDown", "Enter", "n", "shift+n", "/"]
      : ["Escape", "n", "shift+n", "/"]

  const onKey = view.Handler((ev: UiEvent) => {
    const key = ev.keyName ?? ""
    if (key === "Escape") {
      if (st.drawerOpen) {
        p.onAction({ type: "closeDrawer" })
        return
      }
      if (st.tab === "overview" && (st.query !== "" || st.filter !== "all")) {
        if (st.query !== "") {
          p.searchEditor.SetText("")
          p.onAction({ type: "query", query: "" })
        }
        if (st.filter !== "all") p.onAction({ type: "filter", filter: "all" })
      }
      return
    }
    if (!snap) return
    if (key === "n" || key === "shift+n" || key === "N") {
      const dir = key === "n" ? 1 : -1
      const sid = cycleNeedSession(snap.needs, st.selectedId, dir)
      if (!sid) return
      if (st.tab !== "overview") p.onAction({ type: "tab", tab: "overview" })
      p.onAction({ type: "openAgent", id: sid })
      return
    }
    if (key === "/") {
      if (st.tab !== "overview") p.onAction({ type: "tab", tab: "overview" })
      // Defer so the field (re)rendered for the Overview tab is in place first.
      try {
        task.delay(st.tab !== "overview" ? 0.1 : 0.05, () => {
          try {
            p.searchEditor.Focus()
          } catch {
            /* field not ready */
          }
        })
      } catch {
        p.searchEditor.Focus()
      }
      return
    }
    if (st.tab !== "overview") return
    if (key === "ArrowDown" || key === "ArrowUp") {
      const rows = navRows(snap, st.collapsed, st.filter, st.query)
      const target = moveSelection(rows, st.selectedId, key === "ArrowDown" ? 1 : -1)
      if (!target || target === st.selectedId) return
      p.onAction({ type: "select", id: target })
      return
    }
    if (key === "Enter") {
      const rows = navRows(snap, st.collapsed, st.filter, st.query)
      if (rows.length === 0) return
      const target =
        st.selectedId && rows.some((r) => r.agent.sessionID === st.selectedId)
          ? st.selectedId
          : rows[0].agent.sessionID
      p.onAction({ type: "select", id: target })
      return
    }
  })

  const rootProps: UiFrameProps = {
    key: "crew-overview",
    w: "full",
    h: "full",
    grow: 1,
    direction: "col",
    fill: "bg-base",
    focusable: true,
    label: "Crew panel",
    keys,
    onKey,
  }

  if (!snap) {
    return ui.frame(rootProps, [
      renderHeader(view, p),
      ui.col({ key: "crew-placeholder", grow: 1, scrollY: true, pad: 10, gap: 10 }, [renderPlaceholder(view, p)]),
    ])
  }

  let content: UiNode
  if (st.tab === "timeline") {
    content = ui.col({ key: "crew-tab-body", grow: 1, w: "full" }, [
      renderTimeline(view, {
        snap,
        segments: p.segments,
        now: p.now,
        panelWidth: p.panelWidth,
        hover: p.timelineHover,
        onHover: p.onTimelineHover,
        onPick: (sid) => {
          p.onAction({ type: "openAgent", id: sid })
          p.onAction({ type: "tab", tab: "overview" })
        },
      }),
    ])
  } else if (st.tab === "feed") {
    content = ui.col({ key: "crew-tab-body", grow: 1, w: "full" }, [
      renderFeed(view, {
        snap,
        now: p.now,
        kind: st.feedKind,
        follow: st.follow,
        unseen: p.feedUnseen,
        onKind: (kind: FeedKindFilter) => p.onAction({ type: "feedKind", kind }),
        onFollow: p.onFeedFollow,
        onSelectAgent: (sid) => {
          p.onAction({ type: "openAgent", id: sid })
          p.onAction({ type: "tab", tab: "overview" })
        },
        onVisibleRows: p.onFeedVisibleRows,
      }),
    ])
  } else {
    const model = st.drawerOpen ? drawerModel(snap, st.selectedId) : null
    const topItems: Array<UiNode | null | false> = []
    if (p.error) {
      topItems.push(
        ui.box({ key: "crew-error-banner", pad: 6, px: 8, radius: 6, fill: "status-danger-bg", border: "status-danger", borderWidth: 1 }, [
          ui.text(p.error, { size: 11, color: "status-danger", wrap: true }),
        ]),
      )
    }
    if (snap.persistError) {
      topItems.push(
        ui.box(
          { key: "crew-persist-banner", pad: 6, px: 8, radius: 6, fill: "status-warning-bg", border: "status-warning", borderWidth: 1 },
          [
            ui.text(`State not saved: ${snap.persistError}`, {
              size: 11,
              color: "status-warning",
              wrap: true,
              help: "Crew keeps the in-memory state and saves it on the next successful write.",
            }),
          ],
        ),
      )
    }
    topItems.push(
      renderNeedsYou(view, {
        snap,
        now: p.now,
        act: p.onAct,
        openSession: p.onOpenSession,
        ...(p.onOpenConfig ? { openConfig: p.onOpenConfig } : {}),
      }),
    )
    topItems.push(
      view.Memo("crew-summary-section", `${snap.totals.working}:${snap.totals.done}:${needsCount(snap)}`, () =>
        renderSummary(view, snap),
      ),
    )
    topItems.push(
      ui.col({ key: "crew-filterbar-wrap" }, [renderFilterBar(view, p)]),
    )
    const top = ui.col({ key: "crew-top", pad: 10, pb: 6, gap: 8 }, topItems)

    // The tree pane keeps its own memo key so selecting agents only swaps the
    // drawer below; the tree itself stays mounted above the drawer.
    const treePane = ui.col({ key: "crew-tree-pane", w: "full", grow: 1, scrollY: true, pad: 10, pt: 6, gap: 10 }, [
      ...(st.modelsOpen
        ? [
            view.Memo("crew-models-section", modelsVersion(snap, st.modelsOpen), () =>
              renderModels(view, p, snap),
            ),
          ]
        : []),
      view.Memo("crew-tree-section", treeVersion(snap, st, p.now), () =>
        renderAgentTree(view, {
          snap,
          now: p.now,
          collapsed: st.collapsed,
          selectedId: st.selectedId,
          filter: st.filter,
          query: st.query,
          reducedMotion: p.reducedMotion,
          onSelect: (id) => p.onAction({ type: "select", id }),
          onToggleCollapse: (id) => p.onAction({ type: "toggleCollapse", id }),
        }),
      ),
      view.Memo("crew-pipeline-section", pipelineVersion(snap), () => renderPipeline(view, snap, p.onAction)),
    ])

    let lower: UiNode = treePane
    if (model) {
      const total = panelH
      const maxTree = Math.max(MIN_TREE_HEIGHT, total - MIN_DRAWER_HEIGHT)
      const maxDrawer = Math.max(MIN_DRAWER_HEIGHT, total - MIN_TREE_HEIGHT)
      const drawerH = Math.min(maxDrawer, Math.max(MIN_DRAWER_HEIGHT, st.drawerHeight))
      const treeSize = Math.min(maxTree, Math.max(MIN_TREE_HEIGHT, total - drawerH))
      const onResize = view.Handler((ev: UiEvent) => {
        if (typeof ev.size !== "number" || !Number.isFinite(ev.size)) return
        const height = Math.round(Math.min(maxDrawer, Math.max(MIN_DRAWER_HEIGHT, total - ev.size)))
        p.onAction({ type: "drawerHeight", height })
      })
      const drawer = ui.col({ key: "crew-drawer-pane", grow: 1, minH: 0, pad: 10, pt: 6 }, [
        view.Memo("crew-drawer-section", drawerVersion(snap, model, st, p.now, p.busyTaskIDs), () =>
          renderDetailDrawer(view, {
            snap,
            model,
            now: p.now,
            busyTaskIDs: p.busyTaskIDs,
            confirm: p.confirm,
            onClose: () => p.onAction({ type: "closeDrawer" }),
            onOpenChat: p.onOpenChat,
            onCopy: p.onCopy,
            onAct: p.onAct,
          }),
        ),
      ])
      lower = ui.splitPane(
        {
          key: "crew-split",
          dir: "vertical",
          grow: 1,
          w: "full",
          size: treeSize,
          minSize: MIN_TREE_HEIGHT,
          maxSize: maxTree,
          onResize,
        },
        [treePane, drawer],
      )
    }

    content = ui.col({ key: "crew-body", grow: 1, w: "full", gap: 0 }, [top, lower])
  }

  return ui.frame(rootProps, [renderHeader(view, p), content])
}

/** Exported for the panel header's summary needs count if later views want it. */
export function snapshotNeeds(snap: CrewSnapshot): number {
  return needsCount(snap)
}

/** Compact elapsed helper shared by header/future drawer. */
export function elapsedSince(startedAt: number | undefined, now: number): string {
  return startedAt === undefined ? "0:00" : formatElapsed(now - startedAt)
}
