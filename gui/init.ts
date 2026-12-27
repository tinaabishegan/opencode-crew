import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  DEFAULT_PERSISTED_UI,
  persistableUi,
  reduceUi,
  restoreUiState,
  type PersistedUi,
  type UiAction,
  type UiState,
} from "./lib/store.ts"
import type { ActInput, ActResult, AgentSegment, CrewSnapshot } from "./lib/types.ts"
import { unseenWhileScrolled } from "./lib/feed.ts"
import { renderOverview } from "./view/Overview.ts"
import type { TimelineHover } from "./view/Timeline.ts"

/**
 * Crew GUI half: the Mission Control panel.
 *
 * State flows one way: the panel calls `crew.snapshot` for the routed
 * session's root, keeps the pure UI state from `lib/store.ts`, and refetches
 * (coalesced at 250 ms) whenever the server emits an `rpc.crew.*` event.
 */

const REFETCH_COALESCE_MS = 250

interface PanelState {
  ui: UiState
  error: string | null
  fetched: boolean
  inFlight: boolean
  dirty: boolean
  refetchTimer: number | null
  ticker: number | null
  /** Timeline segments (runtime only, never persisted). */
  segments: AgentSegment[]
  segmentsFetched: boolean
  segmentsInFlight: boolean
  segmentsDirty: boolean
  timelineHover: TimelineHover | null
  /** Feed scroll state: paused while the reader is away from the top. */
  feedScrolledUp: boolean
  feedLastSeenAt: number
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const Tabs = ctx.GetService("Tabs")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")
  const changed = ctx.CreateSignal<[]>()
  const panels = new Map<string, PanelState>()
  const uiStore = Store.SessionValue<PersistedUi>("crew.ui", DEFAULT_PERSISTED_UI)
  const searchEditor = ctx.CreateEditor("")

  let searchSessionId: string | null = null
  let searchEditorSession: string | null = null
  const searchConn = searchEditor.Changed.Connect((text: string) => {
    const sid = searchSessionId
    if (!sid) return
    const st = panels.get(sid)
    if (!st || st.ui.query === text) return
    st.ui = reduceUi(st.ui, { type: "query", query: text })
    uiStore.Set(sid, persistableUi(st.ui))
    changed.Fire()
  })
  // Esc inside the search field: close the drawer if open, else clear the
  // query and filter (same meaning as Esc on the panel frame), then blur so
  // the panel's keymap takes over again.
  const searchKeyConn = searchEditor.KeyPressed.Connect((key: string) => {
    if (key !== "Escape") return
    const sid = searchSessionId
    if (!sid) return
    const st = panels.get(sid)
    if (!st) return
    if (st.ui.drawerOpen) {
      st.ui = reduceUi(st.ui, { type: "closeDrawer" })
    } else {
      if (searchEditor.Text() !== "") searchEditor.SetText("")
      if (st.ui.query !== "") st.ui = reduceUi(st.ui, { type: "query", query: "" })
      if (st.ui.filter !== "all") st.ui = reduceUi(st.ui, { type: "filter", filter: "all" })
    }
    uiStore.Set(sid, persistableUi(st.ui))
    searchEditor.Blur()
    changed.Fire()
  })

  const stateFor = (sessionId: string): PanelState => {
    let st = panels.get(sessionId)
    if (!st) {
      st = {
        ui: restoreUiState(uiStore.Get(sessionId)),
        error: null,
        fetched: false,
        inFlight: false,
        dirty: false,
        refetchTimer: null,
        ticker: null,
        segments: [],
        segmentsFetched: false,
        segmentsInFlight: false,
        segmentsDirty: false,
        timelineHover: null,
        feedScrolledUp: false,
        feedLastSeenAt: 0,
      }
      panels.set(sessionId, st)
    }
    return st
  }

  const rpcError = (res: ServerResponse<unknown>): string => {
    if (typeof res.error === "string" && res.error.length > 0) return res.error
    const body = res.json as { message?: unknown; type?: unknown } | undefined
    if (body && typeof body.message === "string" && body.message.length > 0) return body.message
    const text = typeof res.text === "string" ? res.text.trim() : ""
    return text.length > 0 ? text.slice(0, 240) : `RPC failed (${res.status})`
  }

  const fetchSnapshot = async (sessionId: string): Promise<void> => {
    const st = stateFor(sessionId)
    if (st.inFlight) {
      st.dirty = true
      return
    }
    st.inFlight = true
    try {
      const res = await Server.RpcAsync<{ output?: CrewSnapshot }>("crew", "snapshot", { sessionID: sessionId })
      const snap = res.ok ? res.json?.output : undefined
      if (res.ok && snap && typeof snap === "object" && typeof snap.rootID === "string") {
        st.ui = reduceUi(st.ui, { type: "snapshot", snap })
        st.error = null
      } else {
        st.error = res.ok ? "crew.snapshot returned no snapshot" : rpcError(res)
      }
    } catch (err) {
      st.error = err instanceof Error ? err.message : String(err)
    } finally {
      st.inFlight = false
      st.fetched = true
      changed.Fire()
      if (st.dirty) {
        st.dirty = false
        scheduleRefetch(sessionId)
      }
    }
  }

  const fetchTimeline = async (sessionId: string): Promise<void> => {
    const st = stateFor(sessionId)
    if (st.segmentsInFlight) {
      st.segmentsDirty = true
      return
    }
    st.segmentsInFlight = true
    try {
      const res = await Server.RpcAsync<{ output?: AgentSegment[] }>("crew", "timeline", { sessionID: sessionId })
      const segs = res.ok ? res.json?.output : undefined
      if (res.ok && Array.isArray(segs)) st.segments = segs
    } catch {
      // Keep the last good timeline; the snapshot error path reports load issues.
    } finally {
      st.segmentsInFlight = false
      st.segmentsFetched = true
      changed.Fire()
      if (st.segmentsDirty) {
        st.segmentsDirty = false
        scheduleRefetch(sessionId)
      }
    }
  }

  const refresh = (sessionId: string): void => {
    void fetchSnapshot(sessionId)
    void fetchTimeline(sessionId)
  }

  const scheduleRefetch = (sessionId: string): void => {
    const st = stateFor(sessionId)
    if (st.refetchTimer !== null) return
    st.refetchTimer = setTimeout(() => {
      st.refetchTimer = null
      refresh(sessionId)
    }, REFETCH_COALESCE_MS)
  }

  const sendAct = async (sessionId: string, input: ActInput): Promise<void> => {
    const st = stateFor(sessionId)
    try {
      const res = await Server.RpcAsync<{ output?: ActResult }>("crew", "act", input)
      const out = res.ok ? res.json?.output : undefined
      if (!res.ok) {
        st.error = rpcError(res)
      } else if (out && out.ok === false) {
        st.error = out.error ?? "action failed"
      } else {
        st.error = null
        scheduleRefetch(sessionId)
      }
    } catch (err) {
      st.error = err instanceof Error ? err.message : String(err)
    }
    changed.Fire()
  }

  const eventConn = Server.OnEvent<{ rootID?: string; sessionID?: string }>("rpc.crew.", {
    allServers: false,
  }).Connect((ev) => {
    const data = ev?.data ?? {}
    const ids = new Set<string>()
    if (typeof data.rootID === "string") ids.add(data.rootID)
    if (typeof data.sessionID === "string") ids.add(data.sessionID)
    let matched = false
    for (const [sid, st] of panels) {
      const root = st.ui.snapshot?.rootID
      if (ids.has(sid) || (root !== undefined && ids.has(root))) {
        scheduleRefetch(sid)
        matched = true
      }
    }
    if (!matched) {
      // An event can race the panel's first snapshot load; refresh panels
      // that have not loaded yet.
      for (const [sid, st] of panels) {
        if (!st.ui.snapshot) scheduleRefetch(sid)
      }
    }
  })

  ctx.AddPanel({
    id: "mission",
    title: "Crew",
    description: "Crew Mission Control",
    icon: "outline-worktree",
    width: 380,
    render: (view, props) => {
      const sessionId = props.sessionId
      if (!sessionId) return ui.text("No session selected", { pad: 10, color: "text-weak", size: 12 })
      const st = stateFor(sessionId)
      if (!st.fetched && !st.inFlight) void fetchSnapshot(sessionId)
      if (!st.segmentsFetched && !st.segmentsInFlight) void fetchTimeline(sessionId)

      // One host search field is shared by the panels of this window; keep its
      // text in sync with the session whose panel is being rendered.
      searchSessionId = sessionId
      if (searchEditorSession !== sessionId) {
        searchEditorSession = sessionId
        if (searchEditor.Text() !== st.ui.query) searchEditor.SetText(st.ui.query)
      }

      // Elapsed timers tick once a second only while the panel is active.
      if (props.active) {
        if (st.ticker === null) {
          st.ticker = setInterval(() => {
            changed.Fire()
          }, 1000)
        }
      } else if (st.ticker !== null) {
        clearInterval(st.ticker)
        st.ticker = null
      }

      const unseen = unseenWhileScrolled(
        { scrolledUp: st.feedScrolledUp, lastSeenAt: st.feedLastSeenAt },
        st.ui.snapshot ?? { feed: [] },
      )

      return renderOverview(view, {
        snap: st.ui.snapshot,
        ui: st.ui,
        now: Date.now(),
        active: props.active,
        loading: st.inFlight,
        error: st.error,
        reducedMotion: view.reducedMotion,
        panelHeight: props.height,
        panelWidth: props.width,
        searchEditor,
        segments: st.segments,
        timelineHover: st.timelineHover,
        feedUnseen: unseen,
        onAction: (action: UiAction) => {
          st.ui = reduceUi(st.ui, action)
          // Persist the plain slice per session (never the snapshot).
          uiStore.Set(sessionId, persistableUi(st.ui))
          changed.Fire()
        },
        onTimelineHover: (next: TimelineHover | null) => {
          const prev = st.timelineHover
          if (prev?.sessionID === next?.sessionID && prev?.index === next?.index) return
          st.timelineHover = next
          changed.Fire()
        },
        onFeedVisibleRows: (first: number) => {
          if (first > 0) {
            if (!st.feedScrolledUp) {
              st.feedScrolledUp = true
              st.feedLastSeenAt = st.ui.snapshot?.feed?.[0]?.at ?? Date.now()
              if (st.ui.follow) {
                st.ui = reduceUi(st.ui, { type: "follow", follow: false })
                uiStore.Set(sessionId, persistableUi(st.ui))
              }
              changed.Fire()
            }
          } else if (st.feedScrolledUp) {
            st.feedScrolledUp = false
            st.feedLastSeenAt = Date.now()
            if (!st.ui.follow) {
              st.ui = reduceUi(st.ui, { type: "follow", follow: true })
              uiStore.Set(sessionId, persistableUi(st.ui))
            }
            changed.Fire()
          }
        },
        onFeedFollow: (follow: boolean) => {
          if (follow) {
            st.feedScrolledUp = false
            st.feedLastSeenAt = Date.now()
          }
          st.ui = reduceUi(st.ui, { type: "follow", follow })
          uiStore.Set(sessionId, persistableUi(st.ui))
          changed.Fire()
        },
        onAct: (input) => {
          void sendAct(sessionId, input)
        },
        onOpenSession: (sid) => {
          Tabs.Open({ sessionId: sid })
        },
        onOpenChat: (sid) => {
          Tabs.Open({ sessionId: sid })
        },
        onCopy: (text) => {
          if (text) System.CopyText(text)
        },
        onOpenConfig: (need) => {
          Tabs.Open({ sessionId: need.sessionID })
        },
        onRetry: () => {
          st.fetched = false
          st.segmentsFetched = false
          st.error = null
          refresh(sessionId)
        },
      })
    },
  })

  ctx.AddCommand({
    id: "mission",
    title: "Crew: Toggle Mission Control",
    bind: "mod+alt+m",
    requiresSession: true,
    run: () => {
      Layout.TogglePanel("mission")
    },
  })

  ctx.Disposing.Connect(() => {
    eventConn.Disconnect()
    searchConn.Disconnect()
    searchKeyConn.Disconnect()
    for (const st of panels.values()) {
      if (st.refetchTimer !== null) clearTimeout(st.refetchTimer)
      if (st.ticker !== null) clearInterval(st.ticker)
    }
    panels.clear()
  })
})
