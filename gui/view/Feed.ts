import ui from "@opencode/ui"
import type { CrewSnapshot, FeedEntry, FeedKind } from "../lib/types.ts"
import type { FeedKindFilter } from "../lib/store.ts"
import { FEED_KINDS, feedFor, formatAgo } from "../lib/feed.ts"
import { feedEntryLabel } from "../lib/plan.ts"

/**
 * Feed tab: reverse-chronological plain-language entries (newest at top) in a
 * virtual list. Follow is on by default until the reader scrolls away; new
 * entries then show a "↓ N new" pill instead of yanking the scroll position.
 */

export interface FeedProps {
  snap: CrewSnapshot
  now: number
  kind: FeedKindFilter
  follow: boolean
  unseen: number
  onKind(kind: FeedKindFilter): void
  onFollow(follow: boolean): void
  onSelectAgent(sessionID: string): void
  onVisibleRows(first: number, last: number): void
}

const KIND_META: Record<FeedKind, { icon: IconName; color: Color; label: string }> = {
  status: { icon: "info", color: "text-weak", label: "status" },
  tool: { icon: "terminal", color: "status-info", label: "tool" },
  update: { icon: "speech-bubble", color: "accent", label: "update" },
  report: { icon: "file-document", color: "text-weak", label: "report" },
  gate: { icon: "shield", color: "status-warning", label: "gate" },
  escalation: { icon: "circle-exclamation", color: "status-warning", label: "escalation" },
}

const KIND_LABELS: Record<FeedKind, string> = {
  status: "Status",
  tool: "Tool",
  update: "Update",
  report: "Report",
  gate: "Gate",
  escalation: "Escalation",
}

const KIND_FILTERS: Array<{ id: FeedKindFilter; label: string }> = [
  { id: "all", label: "All" },
  ...FEED_KINDS.map((k) => ({ id: k as FeedKindFilter, label: KIND_LABELS[k] })),
]

function meta(kind: FeedKind): { icon: IconName; color: Color; label: string } {
  return KIND_META[kind] ?? KIND_META.status
}

function chip(view: View, key: string, label: string, active: boolean, onPress: () => void): UiNode {
  return ui.box(
    {
      key: `feed-kind-${key}`,
      pad: 3,
      px: 7,
      radius: 10,
      fill: active ? "surface-selected" : "surface-1",
      border: active ? "accent" : "border-weak",
      borderWidth: 1,
      cursor: "pointer",
      hover: "surface-hover",
      onPress: view.Handler(onPress),
      role: "button",
      label: `${label} feed filter`,
    },
    [ui.text(label, { size: 11, weight: active ? "semibold" : "regular", color: active ? "text-strong" : "text-weak" })],
  )
}

function renderEntry(view: View, entry: FeedEntry, p: FeedProps): UiNode {
  const m = meta(entry.kind)
  const sid = entry.sessionID
  const clickable = typeof sid === "string" && sid.length > 0
  const isUpdate = entry.kind === "update"
  const who = feedEntryLabel(entry, p.snap)
  return ui.col(
    {
      key: `feed-entry-${entry.id}`,
      pad: 6,
      px: 7,
      w: "full",
      minW: 0,
      radius: 7,
      gap: 3,
      fill: isUpdate ? "surface-selected" : "surface-1",
      border: "border-weak",
      borderWidth: 1,
      cursor: clickable ? "pointer" : "default",
      hover: clickable ? "surface-hover" : undefined,
      onPress: clickable ? view.Handler(() => p.onSelectAgent(sid)) : undefined,
      role: clickable ? "button" : "none",
      label: `${who}: ${entry.text}`,
    },
    [
      ui.row({ align: "center", gap: 5 }, [
        ui.icon(m.icon, { size: 11, color: m.color }),
        ui.badge({ text: who, variant: "subtle" }),
        ui.text(m.label.toUpperCase(), {
          size: 9,
          weight: "semibold",
          color: m.color === "text-weak" ? "text-weaker" : m.color,
          tracking: 0.4,
        }),
        ui.spacer({ grow: 1 }),
        ui.text(formatAgo(entry.at, p.now), { size: 10, color: "text-weaker", mono: true, tabular: true }),
      ]),
      ui.text(entry.text, {
        size: 12,
        weight: isUpdate ? "medium" : "regular",
        color: isUpdate ? "text-strong" : "text-base",
        wrap: true,
        maxLines: 4,
        help: entry.text.length > 140 ? entry.text : undefined,
      }),
    ],
  )
}

export function renderFeed(view: View, p: FeedProps): UiNode {
  const entries = feedFor(p.snap, { kind: p.kind })
  const version = `${p.snap.rootID}:${p.kind}:${p.follow ? 1 : 0}:${entries.map((e) => e.id).join(",")}:${Math.floor(
    p.now / 30_000,
  )}`

  const controls = ui.row({ key: "crew-feed-controls", align: "center", gap: 5 }, [
    ui.text("FEED", { size: 10, weight: "semibold", color: "text-weak", tracking: 0.6 }),
    ui.text(`${entries.length}`, { size: 10, color: "text-weaker", mono: true }),
    ui.spacer({ grow: 1 }),
    ...(p.unseen > 0
      ? [
          ui.button({
            key: "feed-new-pill",
            text: `↓ ${p.unseen} new`,
            variant: "primary",
            size: "small",
            help: "Jump to the newest entries and follow again",
            onPress: view.Handler(() => p.onFollow(true)),
          }),
        ]
      : []),
    ui.button({
      key: "feed-follow-toggle",
      text: p.follow ? "Following" : "Follow",
      icon: p.follow ? "check" : "arrow-up",
      variant: p.follow ? "outline" : "neutral",
      size: "small",
      pressed: p.follow,
      help: p.follow ? "Auto-following new activity — press to pause" : "Paused — press to follow the newest entries",
      onPress: view.Handler(() => p.onFollow(!p.follow)),
    }),
  ])

  const kinds = ui.row(
    { key: "crew-feed-kinds", gap: 4, wrap: true, align: "center" },
    KIND_FILTERS.map((k) => chip(view, k.id, k.label, p.kind === k.id, () => p.onKind(k.id))),
  )

  const list: UiNode =
    entries.length === 0
      ? ui.col({ key: "crew-feed-empty", pad: 10, gap: 4 }, [
          ui.text(
            p.kind === "all" ? "No crew activity yet." : `No ${p.kind} entries yet.`,
            { size: 11, color: "text-weaker" },
          ),
          ...(p.kind !== "all"
            ? [
                ui.text("Pick another kind or All to see the rest of the feed.", {
                  size: 11,
                  color: "text-weaker",
                }),
              ]
            : []),
        ])
      : ui.virtualList({
          key: "crew-feed-list",
          grow: 1,
          w: "full",
          count: entries.length,
          estimatedRowHeight: 56,
          version,
          rowKey: (i) => entries[i]?.id ?? String(i),
          renderRow: (i) => renderEntry(view, entries[i], p),
          ...(p.follow ? { scrollToIndex: 0 } : {}),
          onVisibleRows: view.Handler((ev: UiEvent) => {
            p.onVisibleRows(ev.first ?? 0, ev.last ?? 0)
          }),
        })

  return ui.col({ key: "crew-feed", w: "full", grow: 1, gap: 6, pad: 10, pt: 6 }, [
    controls,
    kinds,
    ui.col({ key: "crew-feed-list-wrap", grow: 1, w: "full", gap: 4 }, [list]),
  ])
}
