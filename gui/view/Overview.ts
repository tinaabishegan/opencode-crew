import ui from "@opencode/ui"
import type { ActInput, AgentNode, AgentSegment, AgentStep, CrewSnapshot, Need } from "../lib/types.ts"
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
  setModelPayload,
  type AgentFilter,
  type DrawerModel,
} from "../lib/selectors.ts"
import { BOUGH_HEADER_HEIGHT, railWidth, treeWidth } from "../lib/bough.ts"
import { renderNeedsYou } from "./NeedsYou.ts"
import { renderChronology } from "./Chronology.ts"
import { renderInspector, renderTaskRail } from "./Rail.ts"
import { renderDetailDrawer, type ConfirmOptions } from "./DetailDrawer.ts"
import { renderTimeline, type TimelineHover } from "./Timeline.ts"
import { renderFeed } from "./Feed.ts"
import { CREW, roleBlockFill, roleAccent } from "../theme.ts"

/**
 * Crew Mission Control panel root — the Bough board: a 58 pt header with the
 * session title and underline tabs, then a 308 pt rail (warm decision card,
 * tasks, compact inspector) beside the curved Bough tree. Timeline, Feed and
 * the full agent detail view keep their existing capability on the wide panel.
 */

export interface OverviewProps {
  snap: CrewSnapshot | null
  ui: UiState
  now: number
  active: boolean
  loading?: boolean
  error?: string | null
  reducedMotion?: boolean
  /** Panel pane height in points, used to size the tree and detail views. */
  panelHeight?: number
  /** Panel pane width in points, used to size the rail, tree and Timeline canvas. */
  panelWidth?: number
  /** Host-owned search field content for the Overview tree. */
  searchEditor: Editor
  /** Runtime: the search and filter strip is open. */
  searchOpen?: boolean
  onSearchOpen?(open: boolean): void
  /** Runtime: the full agent detail view replaces the tree. */
  detailsOpen?: boolean
  onDetails?(open: boolean): void
  /** Timeline segments from RPC `crew.timeline`. */
  segments: AgentSegment[]
  /** Summarized bead steps for the selected agent (undefined while loading). */
  selectedSteps?: AgentStep[]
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

/** Header row content height; the 1 pt hairline under it makes BOUGH_HEADER_HEIGHT total. */
const HEADER_INNER_H = BOUGH_HEADER_HEIGHT - 1
/** Approximate rendered height of the search strip (row + hairline) so tree geometry fits. */
const SEARCH_STRIP_HEIGHT = 55
const PANEL_DEFAULT_W = 960
const PANEL_DEFAULT_H = 764

// ---------------------------------------------------------------------------
// Versions for view.Memo
// ---------------------------------------------------------------------------

function stepsVersion(steps: AgentStep[] | undefined): string {
  if (steps === undefined) return "loading"
  return steps
    .map((s) => `${s.kind}:${s.label}:${s.at ?? ""}:${s.error ? 1 : 0}:${s.count ?? 1}`)
    .join("|")
}

function treeVersion(snap: CrewSnapshot, ui: UiState, width: number, height: number, stepsKey: string): string {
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
        a.tool?.status ?? "",
        a.taskID ?? "",
        a.worktree?.branch ?? "",
        a.files.length,
        a.report ?? "",
        a.time.createdAt ?? "",
        a.time.startedAt ?? "",
        a.time.endedAt ?? "",
      ].join("~"),
    )
    .join("|")
  const asks = snap.asks.map((a) => `${a.id}:${a.title}`).join(",")
  return `${snap.rootID}:${snap.version}:${snap.planHeading ?? ""}:${agents}:${asks}:${tasksVersion(snap)}:${ui.collapsed.join(",")}:${
    ui.selectedId ?? ""
  }:${ui.filter}:${ui.query}:${width}:${height}:${stepsKey}`
}

function drawerVersion(
  snap: CrewSnapshot,
  model: DrawerModel,
  ui: UiState,
  now: number,
  stepsKey: string,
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
    snap.planHeading ?? "",
    tasksVersion(snap),
    a.name,
    stepsKey,
    busyTaskIDs && busyTaskIDs.size > 0 ? [...busyTaskIDs].sort().join(",") : "",
    ticking ? Math.floor(now / 1000) : "",
  ].join("~")
}

function inspectorVersion(snap: CrewSnapshot, model: DrawerModel, detailsOpen: boolean, stepsKey: string): string {
  const a = model.agent
  return [
    a.sessionID,
    a.name,
    a.role,
    a.state,
    a.waitingOn ?? "",
    a.activity,
    a.presence?.text ?? "",
    a.presence?.at ?? "",
    a.report ?? "",
    a.taskID ?? "",
    a.time.updatedAt,
    a.time.endedAt ?? "",
    model.title,
    tasksVersion(snap),
    snap.planHeading ?? "",
    stepsKey,
    detailsOpen ? 1 : 0,
  ].join("~")
}

function tasksVersion(snap: CrewSnapshot): string {
  return `${snap.planHeading ?? ""}|${snap.tasks
    .map((t) =>
      [
        t.id,
        t.title,
        t.stage,
        t.health,
        t.attempt,
        t.role ?? "",
        t.workerSessionID ?? "",
        t.reviewerSessionID ?? "",
        t.qaSessionID ?? "",
        t.time.createdAt,
        t.time.updatedAt,
        t.stalledReason ?? "",
        t.failure ?? "",
        t.review?.verdict ?? "",
        t.review?.round ?? "",
        t.merge?.commit ?? "",
        t.merge?.notes ?? "",
        t.qa?.status ?? "",
        t.qa?.agentVerdict ?? "",
        t.qa?.commands.length ?? 0,
        t.qa?.notes ?? "",
      ].join("~"),
    )
    .join("|")}`
}

function modelsVersion(snap: CrewSnapshot, open: boolean): string {
  const models = MODEL_ROLES.map((r) => `${r}:${snap.models?.[r]?.model ?? ""}:${snap.models?.[r]?.source ?? ""}`).join("|")
  return `${open ? 1 : 0}:${snap.rootID}:${models}:${(snap.availableModels ?? []).join(",")}`
}

// ---------------------------------------------------------------------------
// Header, tabs and search strip
// ---------------------------------------------------------------------------

function renderTab(
  view: View,
  id: UiTab,
  label: string,
  active: boolean,
  onPress: () => void,
): UiNode {
  const tabW = Math.max(18, Math.round(label.length * 6.1))
  return ui.col(
    {
      key: `bough-tab-${id}`,
      h: HEADER_INNER_H,
      align: "center",
      gap: 0,
      cursor: "pointer",
      focusable: true,
      role: "tab",
      label: active ? `${label}, selected` : label,
      selected: active,
      onPress: view.Handler(onPress),
    },
    [
      ui.box(
        { key: `bough-tab-${id}-body`, grow: 1, w: "full", align: "center", justify: "center" },
        [
          ui.text(label, {
            key: `bough-tab-${id}-text`,
            size: 11.5,
            weight: active ? "semibold" : "medium",
            color: active ? CREW.text : CREW.textMuted,
          }),
        ],
      ),
      ui.box({
        key: `bough-tab-${id}-line`,
        w: tabW,
        h: 2,
        radius: 1,
        fill: active ? CREW.activeBright : CREW.rail,
      }),
    ],
  )
}

function clearSearch(p: OverviewProps): void {
  if (p.searchEditor.Text() !== "") p.searchEditor.SetText("")
  if (p.ui.query !== "") p.onAction({ type: "query", query: "" })
  if (p.ui.filter !== "all") p.onAction({ type: "filter", filter: "all" })
  p.onSearchOpen?.(false)
}

function renderHeader(view: View, p: OverviewProps, searchShown: boolean): UiNode | null {
  const snap = p.snap
  const panelW =
    typeof p.panelWidth === "number" && Number.isFinite(p.panelWidth) && p.panelWidth > 0 ? p.panelWidth : PANEL_DEFAULT_W
  const version = `${snap?.rootID ?? ""}:${snap?.title ?? ""}:${p.ui.tab}:${p.ui.modelsOpen ? 1 : 0}:${
    searchShown ? 1 : 0
  }:${snap ? 1 : 0}:${panelW}`
  return view.Memo("bough-header-section", version, () => {
    const title = snap?.title?.trim() || "Crew"
    const showTools = Boolean(snap) && p.ui.tab === "overview"
    const tools: UiNode[] = []
    if (showTools) {
      tools.push(
        ui.iconButton({
          key: "bough-search-toggle",
          icon: "magnifying-glass",
          variant: searchShown ? "outline" : "ghost",
          size: "small",
          label: "Search",
          help: "Search and filter agents (/)",
          pressed: searchShown,
          expanded: searchShown,
          onPress: view.Handler(() => {
            if (searchShown) clearSearch(p)
            else p.onSearchOpen?.(true)
          }),
        }),
        ui.iconButton({
          key: "bough-models-toggle",
          icon: "outline-dots",
          variant: p.ui.modelsOpen ? "outline" : "ghost",
          size: "small",
          label: "Models",
          help: "Models per Crew role",
          pressed: p.ui.modelsOpen,
          expanded: p.ui.modelsOpen,
          onPress: view.Handler(() => p.onAction({ type: "modelsOpen", open: !p.ui.modelsOpen })),
        }),
      )
    }
    return ui.col({ key: "bough-header", w: "full", shrink: false, gap: 0, fill: CREW.rail }, [
      ui.row(
        { key: "bough-head-row", w: "full", h: HEADER_INNER_H, align: "center", gap: 9, pl: 20, pr: 14, shrink: false },
        [
          ui.box(
            {
              key: "bough-mark-box",
              w: 26,
              h: 26,
              radius: 8,
              fill: roleBlockFill("coordinator"),
              align: "center",
              justify: "center",
              shrink: false,
              help: snap?.directory ? `${title}\n${snap.directory}` : title,
            },
            [ui.icon("outline-worktree", { key: "bough-mark", size: 15, color: "#ffffff" })],
          ),
          ui.text("Crew", {
            key: "bough-title",
            size: 13.5,
            weight: "semibold",
            color: CREW.text,
            shrink: true,
            help: title,
          }),
          ui.box({
            key: "bough-live",
            w: 6,
            h: 6,
            radius: 3,
            fill: snap ? CREW.doneBright : CREW.textMuted,
            shrink: true,
            role: "status",
            label: snap ? "Live" : "Connecting",
            help: snap ? "Live" : "Connecting",
          }),
          ui.spacer({ key: "bough-head-gap", grow: 1 }),
          ui.row(
            { key: "bough-tabs", align: "center", gap: 18, h: HEADER_INNER_H, shrink: false },
            TABS.map((t) =>
              renderTab(view, t.id, t.label, p.ui.tab === t.id, () => p.onAction({ type: "tab", tab: t.id })),
            ),
          ),
          ...(tools.length > 0
            ? [ui.row({ key: "bough-tools", align: "center", gap: 2, ml: 4, shrink: false }, tools)]
            : []),
        ],
      ),
      ui.box({ key: "bough-header-rule", w: "full", h: 1, fill: CREW.border, shrink: false }),
    ])
  })
}

function renderSearchStrip(view: View, p: OverviewProps): UiNode {
  const chips = FILTERS.map((f) => {
    const active = p.ui.filter === f.id
    return ui.box(
      {
        key: `bough-filter-${f.id}`,
        pad: 3,
        px: 9,
        radius: 8,
        fill: active ? CREW.active : CREW.surface,
        border: active ? CREW.activeBright : CREW.border,
        borderWidth: 1,
        cursor: "pointer",
        hover: active ? CREW.active : CREW.surfaceRaised,
        focusable: true,
        role: "button",
        label: `${f.label} agents`,
        selected: active,
        onPress: view.Handler(() => p.onAction({ type: "filter", filter: f.id })),
      },
      [
        ui.text(f.label, {
          size: 11,
          weight: active ? "semibold" : "medium",
          color: active ? "#ffffff" : CREW.textSoft,
        }),
      ],
    )
  })
  return ui.col({ key: "bough-search-wrap", w: "full", shrink: false, gap: 0, fill: CREW.rail }, [
    ui.row({ key: "bough-search-strip", w: "full", align: "center", gap: 8, px: 20, py: 8 }, [
      ui.row({ key: "bough-filters", align: "center", gap: 4, shrink: true }, chips),
      ui.field({
        key: "crew-search",
        editor: p.searchEditor,
        placeholder: "Search name, role, task, branch",
        size: "small",
        icon: "magnifying-glass",
        variant: "default",
        keys: ["Escape"],
        clearable: p.searchEditor.Text().length > 0,
        grow: 1,
        minW: 140,
        onSubmit: view.Handler((ev: UiEvent) => {
          p.onAction({ type: "query", query: ev.text ?? p.searchEditor.Text() })
        }),
      }),
      ui.iconButton({
        key: "bough-search-close",
        icon: "close",
        variant: "ghost",
        size: "small",
        label: "Close search",
        help: "Clear search and filters",
        onPress: view.Handler(() => clearSearch(p)),
      }),
    ]),
    ui.box({ key: "bough-search-rule", w: "full", h: 1, fill: CREW.border, shrink: false }),
  ])
}

// ---------------------------------------------------------------------------
// Models card (rail, toggled from the header's dots icon)
// ---------------------------------------------------------------------------

function renderModels(view: View, p: OverviewProps, snap: CrewSnapshot): UiNode {
  const rows = MODEL_ROLES.map((role) => {
    const m = snap.models?.[role] ?? { model: null, source: "coordinator" as const }
    return ui.col({ key: `model-row-${role}`, gap: 3 }, [
      ui.row({ key: `model-row-${role}-head`, align: "center", gap: 6 }, [
        ui.box({ key: `model-dot-${role}`, w: 7, h: 7, radius: 3.5, fill: roleBlockFill(role), shrink: true }),
        ui.text(role, { size: 11, weight: "semibold", color: roleAccent(role) }),
        ui.text(modelLabel(m), {
          size: 11,
          color: CREW.textSoft,
          grow: 1,
          truncate: true,
          mono: true,
          help: m.model ?? "inherits the coordinator's model",
        }),
        ui.text(modelSourceLabel(m.source), {
          size: 10,
          color: m.source === "session" ? CREW.activeText : CREW.textMuted,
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
      w: "full",
      pad: 11,
      gap: 8,
      fill: CREW.surface,
      border: CREW.border,
      borderWidth: 1,
      radius: 12,
    },
    [
      ui.row({ key: "crew-models-head", w: "full", align: "center", gap: 6 }, [
        ui.box({ key: "crew-models-accent", w: 3, h: 12, radius: 1.5, fill: CREW.activeBright, shrink: true }),
        ui.text("Models", { key: "crew-models-label", size: 12, weight: "semibold", color: CREW.text }),
        ui.spacer({ key: "crew-models-gap", grow: 1 }),
        ui.iconButton({
          key: "crew-models-close",
          icon: "close",
          variant: "ghost",
          size: "small",
          label: "Close models",
          help: "Close models",
          onPress: view.Handler(() => p.onAction({ type: "modelsOpen", open: false })),
        }),
      ]),
      ui.text("Applies to the next dispatch", { key: "crew-models-hint", size: 10, color: CREW.textMuted }),
      ...rows,
    ],
  )
}

// ---------------------------------------------------------------------------
// Placeholder (loading / first-load error)
// ---------------------------------------------------------------------------

function renderPlaceholder(view: View, p: OverviewProps): UiNode {
  if (p.error) {
    return ui.col(
      { key: "crew-error", pad: 12, gap: 8, radius: 12, fill: CREW.dangerTint, border: CREW.dangerBorder, borderWidth: 1 },
      [
        ui.text("Crew could not load this session", { size: 12, weight: "semibold", color: CREW.dangerText }),
        ui.text(p.error, { size: 11, color: CREW.textSoft, mono: true, wrap: true }),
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
      ],
    )
  }
  return ui.col({ key: "crew-loading", pad: 12, gap: 4 }, [
    p.reducedMotion
      ? ui.text("Loading crew…", { size: 12, weight: "medium", color: CREW.textMuted })
      : ui.shimmer("Loading crew…", { size: 12 }),
    ui.text("Reading the agent tree for this session.", { size: 11, color: CREW.textMuted }),
  ])
}

// ---------------------------------------------------------------------------
// Overview root
// ---------------------------------------------------------------------------

export function renderOverview(view: View, p: OverviewProps): UiNode {
  const snap = p.snap
  const st = p.ui
  const panelW =
    typeof p.panelWidth === "number" && Number.isFinite(p.panelWidth) && p.panelWidth > 0 ? p.panelWidth : PANEL_DEFAULT_W
  const panelH =
    typeof p.panelHeight === "number" && Number.isFinite(p.panelHeight) && p.panelHeight > 240
      ? p.panelHeight
      : PANEL_DEFAULT_H

  // Panel keymap layer: works while focus is on the frame or inside it, outside
  // a text field. Keys are only claimed on tabs where they mean something.
  const keys =
    st.tab === "overview" && snap
      ? ["Escape", "ArrowUp", "ArrowDown", "Enter", "n", "shift+n", "/"]
      : ["Escape", "n", "shift+n", "/"]

  const onKey = view.Handler((ev: UiEvent) => {
    const key = ev.keyName ?? ""
    if (key === "Escape") {
      if (p.detailsOpen) {
        p.onDetails?.(false)
        return
      }
      if (st.drawerOpen) {
        p.onAction({ type: "closeDrawer" })
        return
      }
      if (st.tab === "overview" && (st.query !== "" || st.filter !== "all" || p.searchOpen)) {
        if (st.query !== "") {
          p.searchEditor.SetText("")
          p.onAction({ type: "query", query: "" })
        }
        if (st.filter !== "all") p.onAction({ type: "filter", filter: "all" })
        if (p.searchOpen) p.onSearchOpen?.(false)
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
      p.onSearchOpen?.(true)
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
    fill: CREW.bg,
    focusable: true,
    label: "Crew panel",
    keys,
    onKey,
  }

  const searchShown = Boolean(snap) && st.tab === "overview" && (Boolean(p.searchOpen) || st.query !== "" || st.filter !== "all")

  if (!snap) {
    return ui.frame(rootProps, [
      renderHeader(view, p, false),
      ui.col({ key: "crew-placeholder", grow: 1, w: "full", scrollY: true, pad: 16, gap: 10 }, [
        renderPlaceholder(view, p),
      ]),
    ])
  }

  let content: UiNode
  if (st.tab === "timeline") {
    content = ui.col({ key: "crew-tab-body", grow: 1, w: "full", minH: 0 }, [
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
    content = ui.col({ key: "crew-tab-body", grow: 1, w: "full", minH: 0 }, [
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
    const rw = railWidth(panelW)
    const tw = treeWidth(panelW)
    const bodyH = Math.max(
      200,
      Math.round(panelH - BOUGH_HEADER_HEIGHT - (searchShown ? SEARCH_STRIP_HEIGHT : 0)),
    )
    const selectedModel = st.drawerOpen ? drawerModel(snap, st.selectedId) : null
    const detailsOpen = Boolean(p.detailsOpen && selectedModel)
    const railW = Math.max(0, rw - 1)

    const railItems: UiNode[] = []
    if (p.error) {
      railItems.push(
        ui.box(
          { key: "crew-error-banner", pad: 7, px: 9, radius: 8, fill: CREW.dangerTint, border: CREW.dangerBorder, borderWidth: 1 },
          [ui.text(p.error, { size: 11, color: CREW.dangerText, wrap: true })],
        ),
      )
    }
    if (snap.persistError) {
      railItems.push(
        ui.box(
          { key: "crew-persist-banner", pad: 7, px: 9, radius: 8, fill: CREW.warnTint, border: CREW.warnBorder, borderWidth: 1 },
          [
            ui.text(`State not saved: ${snap.persistError}`, {
              size: 11,
              color: CREW.warnText,
              wrap: true,
              help: "Crew keeps the in-memory state and saves it on the next successful write.",
            }),
          ],
        ),
      )
    }
    if (st.modelsOpen) {
      const modelsNode = view.Memo("crew-models-section", modelsVersion(snap, st.modelsOpen), () =>
        renderModels(view, p, snap),
      )
      if (modelsNode) railItems.push(modelsNode)
    }
    const needsNode = renderNeedsYou(view, {
      snap,
      act: p.onAct,
      openSession: p.onOpenSession,
      ...(p.onOpenConfig ? { openConfig: p.onOpenConfig } : {}),
    })
    if (needsNode) railItems.push(needsNode)
    if (snap.tasks.some((t) => t.stage !== "abandoned") || snap.planHeading) {
      const tasksNode = view.Memo("bough-tasks-section", `${snap.version}:${tasksVersion(snap)}`, () => {
        return (
          renderTaskRail(view, {
            snap,
            onSelectAgent: (sid) => p.onAction({ type: "openAgent", id: sid }),
            reducedMotion: p.reducedMotion,
          }) ?? ui.col({ key: "bough-tasks-empty" })
        )
      })
      if (tasksNode) railItems.push(tasksNode)
    }

    const railChildren: UiNode[] = [
      ui.col(
        {
          key: "bough-rail-scroll",
          w: "full",
          grow: 1,
          minH: 0,
          scrollY: true,
          pt: 16,
          pl: 20,
          pr: 16,
          pb: 14,
          gap: 16,
        },
        railItems,
      ),
    ]
    const stepsKey = stepsVersion(p.selectedSteps)
    if (selectedModel) {
      const inspectorNode = view.Memo(
        "bough-inspector-section",
        inspectorVersion(snap, selectedModel, detailsOpen, stepsKey),
        () =>
          renderInspector(view, {
            snap,
            model: selectedModel,
            detailsOpen,
            steps: p.selectedSteps,
            onOpenChat: p.onOpenChat,
            onAct: p.onAct,
            onDetails: (open) => p.onDetails?.(open),
          }),
      )
      if (inspectorNode) railChildren.push(inspectorNode)
    }

    const rails: UiNode[] = [
      ui.col(
        {
          key: "bough-rail",
          w: railW,
          h: "full",
          shrink: false,
          fill: CREW.bg,
          gap: 0,
        },
        railChildren,
      ),
      ui.box({ key: "bough-rail-rule", w: 1, h: "full", fill: CREW.border, shrink: true }),
    ]

    let treePane: UiNode
    if (detailsOpen && selectedModel) {
      const drawerNode = view.Memo(
        "crew-drawer-section",
        drawerVersion(snap, selectedModel, st, p.now, stepsKey, p.busyTaskIDs),
        () =>
          renderDetailDrawer(view, {
            snap,
            model: selectedModel,
            now: p.now,
            busyTaskIDs: p.busyTaskIDs,
            steps: p.selectedSteps,
            confirm: p.confirm,
            onClose: () => p.onDetails?.(false),
            onOpenChat: p.onOpenChat,
            onCopy: p.onCopy,
            onAct: p.onAct,
          }),
      )
      treePane = ui.col(
        {
          key: "bough-detail-pane",
          grow: 1,
          minW: 0,
          h: "full",
          minH: 0,
          pad: 12,
          fill: CREW.bg,
        },
        drawerNode ? [drawerNode] : [],
      )
    } else {
      const boughNode = view.Memo("bough-tree-section", treeVersion(snap, st, tw, bodyH, stepsKey), () =>
        renderChronology(view, {
          snap,
          selectedId: st.selectedId,
          selectedSteps: p.selectedSteps,
          filter: st.filter,
          query: st.query,
          reducedMotion: p.reducedMotion,
          width: tw,
          onSelect: (id) => p.onAction({ type: "select", id }),
        }),
      )
      treePane = ui.col(
        {
          key: "bough-tree-pane",
          grow: 1,
          minW: 0,
          h: "full",
          minH: 0,
          fill: CREW.bg,
        },
        boughNode ? [boughNode] : [],
      )
    }

    const body = ui.row(
      {
        key: "bough-body",
        grow: 1,
        w: "full",
        minH: 0,
        gap: 0,
        align: "stretch",
        fill: CREW.bg,
      },
      [...rails, treePane],
    )

    const overviewChildren: UiNode[] = [body]
    if (searchShown) overviewChildren.unshift(renderSearchStrip(view, p))

    content = ui.col({ key: "bough-main", grow: 1, w: "full", minH: 0, gap: 0 }, overviewChildren)
  }

  return ui.frame(rootProps, [renderHeader(view, p, searchShown), content])
}

/** Exported for the panel header's summary needs count if later views want it. */
export function snapshotNeeds(snap: CrewSnapshot): number {
  return needsCount(snap)
}

/** Compact elapsed helper shared by header/future drawer. */
export function elapsedSince(startedAt: number | undefined, now: number): string {
  return startedAt === undefined ? "0:00" : formatElapsed(now - startedAt)
}
