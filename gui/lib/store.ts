import type { CrewSnapshot, FeedKind } from "./types.ts"

/**
 * Pure UI state for the Crew panel: the snapshot received over RPC plus local
 * view state (selection, tab, filters, collapse, drawer, models popover).
 * Kept free of ambient host types so it is unit-testable with plain Node.
 */

export type UiTab = "overview" | "timeline" | "feed"
export type UiFilter = "all" | "working" | "needs" | "done"
export type FeedKindFilter = FeedKind | "all"

export interface UiState {
  snapshot: CrewSnapshot | null
  selectedId: string | null
  drawerOpen: boolean
  tab: UiTab
  filter: UiFilter
  query: string
  collapsed: string[]
  drawerHeight: number
  modelsOpen: boolean
  /** Feed auto-follow (newest at top); paused by scrolling away or the toggle. */
  follow: boolean
  /** Feed kind filter on the Feed tab. */
  feedKind: FeedKindFilter
}

export type UiAction =
  | { type: "snapshot"; snap: CrewSnapshot }
  | { type: "select"; id: string }
  | { type: "openAgent"; id: string }
  | { type: "closeDrawer" }
  | { type: "tab"; tab: UiTab }
  | { type: "filter"; filter: UiFilter }
  | { type: "query"; query: string }
  | { type: "toggleCollapse"; id: string }
  | { type: "drawerHeight"; height: number }
  | { type: "modelsOpen"; open: boolean }
  | { type: "follow"; follow: boolean }
  | { type: "feedKind"; kind: FeedKindFilter }

export const DEFAULT_DRAWER_HEIGHT = 280

export function createUiState(): UiState {
  return {
    snapshot: null,
    selectedId: null,
    drawerOpen: false,
    tab: "overview",
    filter: "all",
    query: "",
    collapsed: [],
    drawerHeight: DEFAULT_DRAWER_HEIGHT,
    modelsOpen: false,
    follow: true,
    feedKind: "all",
  }
}

/** The plain-data slice of UiState persisted per session in the host Store. */
export interface PersistedUi {
  tab: UiTab
  selectedId: string | null
  drawerOpen: boolean
  drawerHeight: number
  filter: UiFilter
  query: string
  collapsed: string[]
  modelsOpen: boolean
  follow: boolean
  feedKind: FeedKindFilter
}

export const DEFAULT_PERSISTED_UI: PersistedUi = Object.freeze({
  tab: "overview",
  selectedId: null,
  drawerOpen: false,
  drawerHeight: DEFAULT_DRAWER_HEIGHT,
  filter: "all",
  query: "",
  collapsed: [],
  modelsOpen: false,
  follow: true,
  feedKind: "all",
})

export function persistableUi(state: UiState): PersistedUi {
  return {
    tab: state.tab,
    selectedId: state.selectedId,
    drawerOpen: state.drawerOpen,
    drawerHeight: state.drawerHeight,
    filter: state.filter,
    query: state.query,
    collapsed: [...state.collapsed],
    modelsOpen: state.modelsOpen,
    follow: state.follow,
    feedKind: state.feedKind,
  }
}

const UI_TABS: UiTab[] = ["overview", "timeline", "feed"]
const UI_FILTERS: UiFilter[] = ["all", "working", "needs", "done"]
const FEED_KIND_FILTERS: FeedKindFilter[] = ["all", "status", "tool", "update", "report", "gate", "escalation"]

/** Rebuild UiState from an untyped stored value; invalid fields fall back to defaults. */
export function restoreUiState(saved: unknown): UiState {
  const base = createUiState()
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return base
  const s = saved as Record<string, unknown>
  const selectedId = typeof s.selectedId === "string" && s.selectedId.length > 0 ? s.selectedId : null
  return {
    ...base,
    tab: typeof s.tab === "string" && (UI_TABS as string[]).includes(s.tab) ? (s.tab as UiTab) : base.tab,
    selectedId,
    drawerOpen: s.drawerOpen === true && selectedId !== null,
    drawerHeight:
      typeof s.drawerHeight === "number" && Number.isFinite(s.drawerHeight) && s.drawerHeight > 0
        ? Math.round(s.drawerHeight)
        : base.drawerHeight,
    filter: typeof s.filter === "string" && (UI_FILTERS as string[]).includes(s.filter) ? (s.filter as UiFilter) : base.filter,
    query: typeof s.query === "string" ? s.query : base.query,
    collapsed: Array.isArray(s.collapsed) ? s.collapsed.filter((x): x is string => typeof x === "string") : [],
    modelsOpen: s.modelsOpen === true,
    follow: typeof s.follow === "boolean" ? s.follow : base.follow,
    feedKind:
      typeof s.feedKind === "string" && (FEED_KIND_FILTERS as string[]).includes(s.feedKind)
        ? (s.feedKind as FeedKindFilter)
        : base.feedKind,
  }
}

export function reduceUi(state: UiState, action: UiAction): UiState {
  switch (action.type) {
    case "snapshot":
      return { ...state, snapshot: action.snap }
    case "select": {
      // Same agent toggles the drawer closed; a different one swaps the
      // selection and opens it. Collapse state is never touched.
      if (state.selectedId === action.id) {
        return { ...state, selectedId: null, drawerOpen: false }
      }
      return { ...state, selectedId: action.id, drawerOpen: true }
    }
    case "openAgent":
      // Same as select without the toggle: used by keyboard navigation,
      // timeline bars, feed entries and needs jumps.
      return { ...state, selectedId: action.id, drawerOpen: true }
    case "closeDrawer":
      return { ...state, selectedId: null, drawerOpen: false }
    case "tab":
      return { ...state, tab: action.tab }
    case "filter":
      return { ...state, filter: action.filter }
    case "query":
      return { ...state, query: action.query }
    case "toggleCollapse": {
      const has = state.collapsed.includes(action.id)
      return {
        ...state,
        collapsed: has ? state.collapsed.filter((id) => id !== action.id) : [...state.collapsed, action.id],
      }
    }
    case "drawerHeight":
      return { ...state, drawerHeight: Math.max(0, Math.round(action.height)) }
    case "modelsOpen":
      return { ...state, modelsOpen: action.open }
    case "follow":
      return { ...state, follow: action.follow }
    case "feedKind":
      return { ...state, feedKind: action.kind }
    default:
      return state
  }
}
