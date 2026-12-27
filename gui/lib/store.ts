import type { CrewSnapshot } from "./types.ts"

/**
 * Pure UI state for the Crew panel: the snapshot received over RPC plus local
 * view state (selection, tab, filters, collapse, drawer, models popover).
 * Kept free of ambient host types so it is unit-testable with plain Node.
 */

export type UiTab = "overview" | "timeline" | "feed"
export type UiFilter = "all" | "working" | "needs" | "done"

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
}

export type UiAction =
  | { type: "snapshot"; snap: CrewSnapshot }
  | { type: "select"; id: string }
  | { type: "closeDrawer" }
  | { type: "tab"; tab: UiTab }
  | { type: "filter"; filter: UiFilter }
  | { type: "query"; query: string }
  | { type: "toggleCollapse"; id: string }
  | { type: "drawerHeight"; height: number }
  | { type: "modelsOpen"; open: boolean }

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
    default:
      return state
  }
}
