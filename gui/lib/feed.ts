import type { CrewSnapshot, FeedEntry, FeedKind } from "./types.ts"

/**
 * Pure helpers for the Feed tab: reverse-chronological filtering and the
 * "↓ N new" pill while the reader is scrolled away from the top.
 */

/** Most entries the feed ever shows. */
export const FEED_LIMIT = 200

export const FEED_KINDS: FeedKind[] = ["status", "tool", "update", "report", "gate", "escalation"]

export interface FeedFilter {
  /** Session id to narrow to; omitted means every agent. */
  agent?: string
  /** Kind to narrow to; omitted or "all" means every kind. */
  kind?: FeedKind | "all"
}

/** Newest-first feed entries matching the filter, capped at FEED_LIMIT. */
export function feedFor(snap: Pick<CrewSnapshot, "feed">, filter: FeedFilter = {}): FeedEntry[] {
  const kind = filter.kind && filter.kind !== "all" ? filter.kind : null
  const agent = filter.agent
  const out: FeedEntry[] = []
  for (const e of snap.feed) {
    if (agent !== undefined && e.sessionID !== agent) continue
    if (kind !== null && e.kind !== kind) continue
    out.push(e)
  }
  out.sort((a, b) => b.at - a.at)
  return out.length > FEED_LIMIT ? out.slice(0, FEED_LIMIT) : out
}

export interface FeedScrollState {
  /** The reader is away from the top, so auto-follow is paused. */
  scrolledUp: boolean
  /** Timestamp of the newest entry the reader had seen when they scrolled away. */
  lastSeenAt: number
}

/** Count of entries that arrived after `lastSeenAt`; zero unless the reader is scrolled up. */
export function unseenWhileScrolled(state: FeedScrollState, snap: Pick<CrewSnapshot, "feed">): number {
  if (!state.scrolledUp) return 0
  let n = 0
  for (const e of snap.feed) {
    if (e.at > state.lastSeenAt) n += 1
  }
  return n
}

/** A toast the window should show for a feed entry (gate transitions and worker failures). */
export interface FeedToast {
  title: string
  description: string
  tone: "success" | "error"
}

/**
 * Gate transitions ("review passed", "merged", "QA passed", "QA failed") and
 * worker failures ("Failed: ...") deserve a toast; ordinary feed chatter does not.
 */
export function feedToast(entry: FeedEntry): FeedToast | null {
  const text = typeof entry.text === "string" ? entry.text.trim() : ""
  if (!text) return null
  const lower = text.toLowerCase()
  if (entry.kind === "gate") {
    if (lower.includes("review passed")) return { title: "Review passed", description: text, tone: "success" }
    if (lower.includes("qa passed")) return { title: "QA passed", description: text, tone: "success" }
    if (lower.includes("qa failed")) return { title: "QA failed", description: text, tone: "error" }
    if (lower.includes("worker failed")) return { title: "Worker failed", description: text, tone: "error" }
    if (/\bmerged\b/.test(lower)) return { title: "Merged", description: text, tone: "success" }
    return null
  }
  if (entry.kind === "status" && /^failed\b/i.test(text)) {
    return { title: "Worker failed", description: text, tone: "error" }
  }
  return null
}

/** Short relative time for feed rows, e.g. "just now", "12s ago", "3m ago", "2h ago", "3d ago". */
export function formatAgo(at: number, now: number): string {
  const d = Math.max(0, now - at)
  if (d < 5_000) return "just now"
  if (d < 60_000) return `${Math.floor(d / 1000)}s ago`
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`
  return `${Math.floor(d / 86_400_000)}d ago`
}
