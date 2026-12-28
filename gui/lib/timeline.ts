import type { AgentNode, AgentSegment } from "./types.ts"
import { buildTree } from "./selectors.ts"

/**
 * Pure layout math for the Timeline tab. Everything is in logical points:
 * time maps left → right across `[now - windowMs, now]`, `nowX === width`.
 * Free of ambient host types so plain Node tests cover it.
 */

/** Longest window the timeline keeps, in milliseconds. */
export const TIMELINE_WINDOW_MS = 30 * 60_000
/** Shortest window, so a crew that just started does not collapse the axis. */
export const MIN_TIMELINE_WINDOW_MS = 60_000
/** Minimum bar width in logical points, for zero-length segments. */
export const MIN_BAR_WIDTH = 2
/** Vertical space one swimlane occupies in logical points. */
export const LANE_HEIGHT = 22

export interface TimelineLayoutOptions {
  /** The right edge of the window, usually the panel's `now`. */
  now: number
  /** Canvas width in logical points (the x where now sits). */
  width: number
  /** Window length in milliseconds ending at `now`. */
  windowMs: number
}

export interface TimelineBar {
  x: number
  w: number
  kind: string
  label: string
}

export interface TimelineLane {
  sessionID: string
  /** Top edge of the lane in logical points (lane index * LANE_HEIGHT). */
  y: number
  bars: TimelineBar[]
}

export interface TimelineLayout {
  lanes: TimelineLane[]
  nowX: number
}

/** One swimlane per agent in tree order (coordinator first); unknown segment owners get lanes after them. */
function laneOrder(agents: AgentNode[], segments: AgentSegment[]): string[] {
  const ids = buildTree(agents).map((r) => r.agent.sessionID)
  const seen = new Set(ids)
  const extras = new Set<string>()
  for (const s of segments) {
    if (!seen.has(s.sessionID)) extras.add(s.sessionID)
  }
  return [...ids, ...[...extras].sort((a, b) => a.localeCompare(b))]
}

export function layoutTimeline(
  segments: AgentSegment[],
  agents: AgentNode[],
  opts: TimelineLayoutOptions,
): TimelineLayout {
  const now = Number.isFinite(opts.now) ? opts.now : 0
  const width = Math.max(0, Number.isFinite(opts.width) ? opts.width : 0)
  const windowMs = Number.isFinite(opts.windowMs) && opts.windowMs > 0 ? opts.windowMs : TIMELINE_WINDOW_MS
  const winStart = now - windowMs

  const bySession = new Map<string, TimelineBar[]>()
  for (const s of segments) {
    if (s.end < winStart || s.start > now) continue
    const clampedStart = Math.max(s.start, winStart)
    const clampedEnd = Math.min(s.end, now)
    let x = ((clampedStart - winStart) / windowMs) * width
    let w = ((clampedEnd - clampedStart) / windowMs) * width
    if (w < MIN_BAR_WIDTH) w = MIN_BAR_WIDTH
    if (x + w > width) x = Math.max(0, width - w)
    if (x < 0) {
      w = Math.max(0, w + x)
      x = 0
    }
    let list = bySession.get(s.sessionID)
    if (!list) {
      list = []
      bySession.set(s.sessionID, list)
    }
    list.push({ x, w, kind: s.kind, label: s.label })
  }

  const lanes: TimelineLane[] = laneOrder(agents, segments).map((sessionID, index) => ({
    sessionID,
    y: index * LANE_HEIGHT,
    bars: bySession.get(sessionID) ?? [],
  }))

  return { lanes, nowX: width }
}

/**
 * Window to draw for the current crew: from the earliest activity (first
 * segment start or agent start) to now, capped at 30 minutes and floored at
 * one minute. With no activity yet it returns the full 30-minute window.
 */
export function timelineWindowMs(
  segments: AgentSegment[],
  agents: AgentNode[],
  now: number,
  maxMs: number = TIMELINE_WINDOW_MS,
): number {
  let earliest = Number.POSITIVE_INFINITY
  for (const s of segments) if (Number.isFinite(s.start) && s.start <= now && s.start < earliest) earliest = s.start
  for (const a of agents) {
    const t = a.time?.startedAt
    if (typeof t === "number" && Number.isFinite(t) && t <= now && t < earliest) earliest = t
  }
  if (!Number.isFinite(earliest)) return maxMs
  const span = now - earliest
  return Math.min(maxMs, Math.max(MIN_TIMELINE_WINDOW_MS, span))
}
