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
import type { ActInput, ActResult, AgentSegment, AgentStep, CrewSnapshot } from "./lib/types.ts"
import { feedToast, unseenWhileScrolled } from "./lib/feed.ts"
import { pillLabel, shouldNotify, tabTitle, withoutHiddenNeeds } from "./lib/selectors.ts"
import { pillIcon, toastVariant } from "./theme.ts"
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
/** At most one desktop notification per window of this length, even during a burst of new needs. */
const NOTIFY_COALESCE_MS = 15_000
/** Gate/failure toasts dismiss themselves after this long (the host does not always time out window-half toasts). */
const TOAST_AUTO_DISMISS_MS = 6_000

interface RootWatch {
  needIds: Set<string>
  needCount: number
  feedIds: Set<string>
}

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
  /** Bead step summaries keyed by agent session id (runtime only). */
  stepsByAgent: Record<string, AgentStep[]>
  stepsInFlight: Set<string>
  /** Last fetch time and agent updatedAt stamp per agent, to refresh live steps. */
  stepsFetchedAt: Record<string, number>
  stepsStamp: Record<string, number>
  timelineHover: TimelineHover | null
  /** Feed scroll state: paused while the reader is away from the top. */
  feedScrolledUp: boolean
  feedLastSeenAt: number
  /** Need ids removed optimistically after an inline action, until a snapshot confirms. */
  hiddenNeeds: Set<string>
  /** Task ids whose retry/abandon RPC is in flight (drawer buttons disabled). */
  pendingTaskActs: Set<string>
  /** Runtime: the Overview search + filter strip is open. */
  searchOpen: boolean
  /** Runtime: the full agent detail view replaces the Bough tree. */
  detailsOpen: boolean
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const Tabs = ctx.GetService("Tabs")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")
  const App = ctx.GetService("App")
  const Notifications = ctx.GetService("Notifications")
  const Toast = ctx.GetService("Toast")
  const Dialog = ctx.GetService("Dialog")
  const Sessions = ctx.GetService("Sessions")
  const changed = ctx.CreateSignal<[]>()
  const panels = new Map<string, PanelState>()
  // Per-root memory for change detection: new needs -> notification/announce,
  // new feed entries -> gate/failure toasts, needs totals -> dock badge.
  const rootWatches = new Map<string, RootWatch>()
  let lastNotifyAt = 0
  let notifyTimer: number | null = null
  let pendingNotify: { rootID: string; latestID: string; body: string; count: number } | null = null
  let lastBadge = 0
  const toastTimers = new Set<number>()

  /** Show a toast and take responsibility for dismissing it after a few seconds. */
  const showToast = (spec: ToastSpec): void => {
    try {
      const handle = Toast.Show(spec)
      const timer = setTimeout(() => {
        toastTimers.delete(timer)
        try {
          handle.Dismiss()
        } catch {
          /* already closed */
        }
      }, TOAST_AUTO_DISMISS_MS)
      toastTimers.add(timer)
    } catch {
      /* toasts unavailable */
    }
  }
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
    if (st.detailsOpen) {
      st.detailsOpen = false
    } else if (st.ui.drawerOpen) {
      st.detailsOpen = false
      st.ui = reduceUi(st.ui, { type: "closeDrawer" })
    } else {
      if (searchEditor.Text() !== "") searchEditor.SetText("")
      if (st.ui.query !== "") st.ui = reduceUi(st.ui, { type: "query", query: "" })
      if (st.ui.filter !== "all") st.ui = reduceUi(st.ui, { type: "filter", filter: "all" })
      st.searchOpen = false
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
        stepsByAgent: {},
        stepsInFlight: new Set<string>(),
        stepsFetchedAt: {},
        stepsStamp: {},
        timelineHover: null,
        feedScrolledUp: false,
        feedLastSeenAt: 0,
        hiddenNeeds: new Set<string>(),
        pendingTaskActs: new Set<string>(),
        searchOpen: false,
        detailsOpen: false,
      }
      panels.set(sessionId, st)
    }
    return st
  }

  const STEPS_THROTTLE_MS = 1500

  /**
   * Fetch (or refresh) the bead steps for one agent. Loaded once on selection;
   * active agents refresh when their snapshot stamp moves (throttled), and a
   * finished agent refreshes once when it settles so the final report bead lands.
   */
  const ensureSteps = (sessionId: string, agentID: string | null | undefined, force = false): void => {
    if (!agentID) return
    const st = stateFor(sessionId)
    if (st.stepsInFlight.has(agentID)) return
    const agent = st.ui.snapshot?.agents.find((a) => a.sessionID === agentID)
    const stamp = agent?.time.updatedAt ?? 0
    const active =
      agent !== undefined &&
      (agent.state === "thinking" || agent.state === "tool" || agent.state === "waiting" || agent.state === "blocked")
    const cached = st.stepsByAgent[agentID]
    const now = Date.now()
    if (!force && cached !== undefined) {
      if (st.stepsStamp[agentID] === stamp && !active) return
      if (st.stepsStamp[agentID] === stamp) return
      if (now - (st.stepsFetchedAt[agentID] ?? 0) < STEPS_THROTTLE_MS) return
    }
    if (!force && cached === undefined && now - (st.stepsFetchedAt[agentID] ?? 0) < STEPS_THROTTLE_MS) return
    st.stepsInFlight.add(agentID)
    st.stepsFetchedAt[agentID] = now
    st.stepsStamp[agentID] = stamp
    void (async () => {
      let ok = false
      try {
        const res = await Server.RpcAsync<{ output?: AgentStep[] }>("crew", "steps", {
          sessionID: sessionId,
          agentSessionID: agentID,
        })
        const steps = res.ok ? res.json?.output : undefined
        if (res.ok && Array.isArray(steps)) {
          st.stepsByAgent[agentID] = steps
          ok = true
        }
      } catch {
        // Leave the cache entry missing so the next selection or refresh retries.
      } finally {
        st.stepsInFlight.delete(agentID)
        if (!ok) st.stepsStamp[agentID] = -1
        changed.Fire()
      }
    })()
  }

  const rpcError = (res: ServerResponse<unknown>): string => {
    if (typeof res.error === "string" && res.error.length > 0) return res.error
    const body = res.json as { message?: unknown; type?: unknown } | undefined
    if (body && typeof body.message === "string" && body.message.length > 0) return body.message
    const text = typeof res.text === "string" ? res.text.trim() : ""
    return text.length > 0 ? text.slice(0, 240) : `RPC failed (${res.status})`
  }

  /** Latest known snapshot for a session: its own panel state, or one that contains it (root or agent). */
  const snapshotFor = (sessionId: string): CrewSnapshot | null => {
    const direct = panels.get(sessionId)?.ui.snapshot
    if (direct) return direct
    for (const st of panels.values()) {
      const s = st.ui.snapshot
      if (!s) continue
      if (s.rootID === sessionId) return s
      if (s.agents.some((a) => a.sessionID === sessionId)) return s
    }
    return null
  }

  /** The routed session's snapshot; lazily asks the server once even while the Crew panel is closed. */
  const routedSnapshot = (): CrewSnapshot | null => {
    const routed = Sessions.Routed()
    if (!routed) return null
    const snap = snapshotFor(routed.id)
    if (snap) return snap
    const target = stateFor(routed.id)
    if (!target.fetched && !target.inFlight) void fetchSnapshot(routed.id)
    return null
  }

  /** Human-facing needs summed over the unique roots this window knows about (never double-counted). */
  const aggregateNeeds = (): number => {
    const seen = new Set<string>()
    let n = 0
    for (const st of panels.values()) {
      const s = st.ui.snapshot
      if (!s || seen.has(s.rootID)) continue
      seen.add(s.rootID)
      n += s.needs.length
    }
    return n
  }

  const syncBadge = (): void => {
    const total = aggregateNeeds()
    if (total === lastBadge) return
    lastBadge = total
    try {
      App.SetBadge(total > 0 ? total : undefined)
    } catch {
      /* badge unsupported on this platform */
    }
  }

  /** Send the pending desktop notification now, or once the 15 s coalescing window allows it. */
  const pumpNotifications = (): void => {
    if (notifyTimer !== null) return
    const now = Date.now()
    const wait = lastNotifyAt > 0 ? NOTIFY_COALESCE_MS - (now - lastNotifyAt) : 0
    if (wait > 0) {
      notifyTimer = setTimeout(() => {
        notifyTimer = null
        pumpNotifications()
      }, wait)
      return
    }
    const pending = pendingNotify
    if (!pending) return
    pendingNotify = null
    lastNotifyAt = now
    try {
      Notifications.Notify({
        id: `crew-need-${pending.rootID}-${pending.latestID}`,
        title: pending.count > 1 ? `Crew: ${pending.count} items need you` : "Crew needs you",
        body: pending.body,
        sessionId: pending.rootID,
        sound: true,
      })
    } catch {
      /* notifications unavailable */
    }
  }

  /**
   * React to a freshly fetched snapshot: toast gate transitions and worker
   * failures that were not in the previous snapshot, notify (coalesced) when a
   * new need appears, announce routed needs-count changes, and keep the dock
   * badge in step. The first snapshot of a root only seeds the baseline.
   */
  const observeSnapshot = (snap: CrewSnapshot): void => {
    const rootID = snap.rootID
    const prev = rootWatches.get(rootID)
    if (!prev) {
      rootWatches.set(rootID, {
        needIds: new Set(snap.needs.map((n) => n.id)),
        needCount: snap.needs.length,
        feedIds: new Set(snap.feed.map((f) => f.id)),
      })
      syncBadge()
      return
    }

    const prevNeedIds = prev.needIds
    const added = snap.needs.filter((n) => !prevNeedIds.has(n.id))
    prev.needIds = new Set(snap.needs.map((n) => n.id))
    const prevCount = prev.needCount
    prev.needCount = snap.needs.length

    const freshFeed = snap.feed.filter((f) => !prev.feedIds.has(f.id))
    prev.feedIds = new Set(snap.feed.map((f) => f.id))
    // Oldest first, so if several land in one snapshot the newest toast is the one left on top.
    for (let i = freshFeed.length - 1; i >= 0; i--) {
      const toast = feedToast(freshFeed[i])
      if (!toast) continue
      showToast({
        title: toast.title,
        description: toast.description,
        variant: toastVariant(toast.tone),
        icon: toast.tone === "error" ? "circle-x" : "circle-check",
      })
    }

    if (added.length > 0) {
      const newest = [...added].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0]
      pendingNotify = {
        rootID,
        latestID: newest.id,
        body: `${newest.agentName}: ${newest.title}`,
        count: (pendingNotify?.count ?? 0) + added.length,
      }
      pumpNotifications()
    }

    if (prevCount !== snap.needs.length) {
      const routed = Sessions.Routed()
      const rs = routed ? snapshotFor(routed.id) : null
      if (rs && rs.rootID === rootID) {
        const n = snap.needs.length
        try {
          App.Announce(n > 0 ? `Crew: ${n} ${n === 1 ? "item needs" : "items need"} you` : "Crew: nothing needs you")
        } catch {
          /* announcements unavailable */
        }
      }
    }
    syncBadge()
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
        // Once the real snapshot no longer contains a hidden need, drop the optimistic mask.
        for (const id of [...st.hiddenNeeds]) {
          if (!snap.needs.some((n) => n.id === id)) st.hiddenNeeds.delete(id)
        }
        st.error = null
        observeSnapshot(snap)
        ensureSteps(sessionId, st.ui.selectedId)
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

  const sendAct = async (sessionId: string, input: ActInput, optimisticNeedID?: string): Promise<boolean> => {
    const st = stateFor(sessionId)
    let ok = false
    try {
      const res = await Server.RpcAsync<{ output?: ActResult }>("crew", "act", input)
      const out = res.ok ? res.json?.output : undefined
      if (!res.ok) {
        st.error = rpcError(res)
      } else if (out && out.ok === false) {
        st.error = out.error ?? "action failed"
      } else {
        st.error = null
        ok = true
        scheduleRefetch(sessionId)
      }
    } catch (err) {
      st.error = err instanceof Error ? err.message : String(err)
    }
    if (!ok && optimisticNeedID) st.hiddenNeeds.delete(optimisticNeedID)
    changed.Fire()
    return ok
  }

  const OPTIMISTIC_NEED_ACTIONS = new Set<ActInput["action"]>([
    "allow_once",
    "deny",
    "answer_escalation",
    "dismiss",
  ])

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
    // About half a 1920 display: the Bough board's rail + twin-spine tree.
    width: 960,
    wide: true,
    // The tab shows how many human-facing items wait for the user: "Crew (2)".
    tabTitle: (sessionId: string) => {
      const snap = snapshotFor(sessionId)
      return snap ? tabTitle(snap) : "Crew"
    },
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

      // Hide a need the moment the user clicks its inline action; the server
      // event/snapshot confirms it (and a failed act brings it back).
      const snapForView = st.ui.snapshot ? withoutHiddenNeeds(st.ui.snapshot, st.hiddenNeeds) : null
      return renderOverview(view, {
        snap: snapForView,
        ui: st.ui,
        now: Date.now(),
        active: props.active,
        loading: st.inFlight,
        error: st.error,
        reducedMotion: view.reducedMotion,
        panelHeight: props.height,
        panelWidth: props.width,
        searchEditor,
        searchOpen: st.searchOpen,
        detailsOpen: st.detailsOpen,
        onSearchOpen: (open: boolean) => {
          if (st.searchOpen === open) return
          st.searchOpen = open
          changed.Fire()
        },
        onDetails: (open: boolean) => {
          const next = open && st.ui.drawerOpen && st.ui.selectedId !== null
          if (st.detailsOpen === next) return
          st.detailsOpen = next
          changed.Fire()
        },
        segments: st.segments,
        selectedSteps: st.ui.selectedId ? st.stepsByAgent[st.ui.selectedId] : undefined,
        timelineHover: st.timelineHover,
        feedUnseen: unseen,
        onAction: (action: UiAction) => {
          const prevSelected = st.ui.selectedId
          st.ui = reduceUi(st.ui, action)
          // The full detail view only lives on Overview with a selected agent.
          if (!st.ui.drawerOpen || st.ui.tab !== "overview") st.detailsOpen = false
          // Selecting a new agent (or reopening the same one) refreshes its bead steps.
          if (st.ui.selectedId && (prevSelected !== st.ui.selectedId || action.type === "openAgent" || action.type === "select")) {
            ensureSteps(sessionId, st.ui.selectedId, prevSelected !== st.ui.selectedId)
          }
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
          const needID = typeof input.payload?.needID === "string" ? input.payload.needID : undefined
          if (needID && OPTIMISTIC_NEED_ACTIONS.has(input.action)) {
            st.hiddenNeeds.add(needID)
            changed.Fire()
          }
          if (input.action === "retry" || input.action === "abandon") {
            const rawTaskID = typeof input.payload?.taskID === "string" ? input.payload.taskID : input.targetID
            const taskID = typeof rawTaskID === "string" ? rawTaskID.trim() : ""
            if (taskID) {
              // One retry/abandon per task at a time: the drawer buttons stay disabled until the RPC settles.
              if (st.pendingTaskActs.has(taskID)) return
              st.pendingTaskActs.add(taskID)
              changed.Fire()
              void sendAct(sessionId, input).finally(() => {
                st.pendingTaskActs.delete(taskID)
                changed.Fire()
              })
              return
            }
          }
          void sendAct(sessionId, input, needID)
        },
        busyTaskIDs: st.pendingTaskActs,
        confirm: (opts) => Dialog.ConfirmAsync(opts),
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

  // Titlebar pill: "● 3 ⚠ 1" for the routed session's crew (hidden when idle),
  // clicking it toggles the Mission Control panel.
  ctx.AddTitlebarItem({
    id: "crew-pill",
    show: () => {
      const snap = routedSnapshot()
      if (!snap) return null
      const label = pillLabel(snap)
      if (!label) return null
      return {
        label,
        title: `Crew · ${snap.title}: ${label}`,
        icon: pillIcon(),
      }
    },
    run: () => {
      Layout.TogglePanel("mission")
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
    if (notifyTimer !== null) {
      clearTimeout(notifyTimer)
      notifyTimer = null
    }
    for (const timer of toastTimers) clearTimeout(timer)
    toastTimers.clear()
    for (const st of panels.values()) {
      if (st.refetchTimer !== null) clearTimeout(st.refetchTimer)
      if (st.ticker !== null) clearInterval(st.ticker)
    }
    panels.clear()
    rootWatches.clear()
  })
})
