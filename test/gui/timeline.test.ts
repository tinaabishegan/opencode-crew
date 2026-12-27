import { test } from "node:test"
import assert from "node:assert/strict"
import {
  LANE_HEIGHT,
  MIN_BAR_WIDTH,
  TIMELINE_WINDOW_MS,
  layoutTimeline,
  timelineWindowMs,
} from "../../gui/lib/timeline.ts"
import type { AgentNode, AgentSegment } from "../../gui/lib/types.ts"

const MIN = 60_000

let seq = 0
function agent(over: Partial<AgentNode> & { sessionID: string; name: string }): AgentNode {
  seq += 1
  return {
    parentID: "root",
    rootID: "root",
    crew: false,
    role: "developer",
    agent: "crew-developer",
    state: "idle",
    activity: "Idle",
    time: { startedAt: 1000 + seq, updatedAt: 1000 + seq },
    files: [],
    ...over,
  }
}

function seg(over: Partial<AgentSegment> & { sessionID: string; start: number; end: number }): AgentSegment {
  return { kind: "work", label: "work", ...over }
}

test("layoutTimeline clamps bars to the window, including bars that began before it", () => {
  const now = 30 * MIN
  const windowMs = 20 * MIN // window = [10min, 30min]
  const segments: AgentSegment[] = [
    // started 10 min before the window and ended 5 min into it -> clamped to [10min, 15min]
    seg({ sessionID: "a", kind: "work", start: 0, end: 15 * MIN, label: "thinking" }),
    // spans past now -> clamped to the right edge, second half of the window
    seg({ sessionID: "a", kind: "tool", start: 20 * MIN, end: 40 * MIN, label: "Running tests" }),
    // ended before the window -> dropped
    seg({ sessionID: "a", kind: "blocked", start: 0, end: 5 * MIN, label: "old" }),
  ]
  const out = layoutTimeline(segments, [agent({ sessionID: "a", name: "@api-tests" })], { now, width: 400, windowMs })
  assert.equal(out.nowX, 400)
  assert.equal(out.lanes.length, 1)
  const bars = out.lanes[0].bars
  assert.equal(bars.length, 2)
  assert.deepEqual(bars[0], { x: 0, w: 100, kind: "work", label: "thinking" })
  assert.deepEqual(bars[1], { x: 200, w: 200, kind: "tool", label: "Running tests" })
})

test("layoutTimeline lane order follows tree order and y is the lane top", () => {
  const agents = [
    agent({ sessionID: "w1", name: "@api-tests", parentID: "root", role: "developer", time: { startedAt: 3000, updatedAt: 3000 } }),
    agent({ sessionID: "root", name: "coordinator", parentID: "", role: "coordinator", time: { startedAt: 1000, updatedAt: 1000 } }),
    agent({ sessionID: "n1", name: "@general", parentID: "root", role: "subagent", time: { startedAt: 2000, updatedAt: 2000 } }),
  ]
  const now = 10 * MIN
  const segments = [
    seg({ sessionID: "w1", start: 10_000, end: 20_000 }),
    seg({ sessionID: "root", start: 10_000, end: 20_000 }),
    seg({ sessionID: "n1", start: 10_000, end: 20_000 }),
  ]
  const out = layoutTimeline(segments, agents, { now, width: 300, windowMs: 10 * MIN })
  assert.deepEqual(out.lanes.map((l) => l.sessionID), ["root", "n1", "w1"])
  assert.deepEqual(out.lanes.map((l) => l.y), [0, LANE_HEIGHT, 2 * LANE_HEIGHT])
  // segments stay on their own lane
  for (const lane of out.lanes) assert.equal(lane.bars.length, 1)
})

test("layoutTimeline puts now at the right edge and gives zero-length bars the minimum width", () => {
  const now = 10 * MIN
  const agents = [agent({ sessionID: "a", name: "@a" })]
  const segments: AgentSegment[] = [
    // zero-length bar halfway through the window
    seg({ sessionID: "a", start: now - 5 * MIN, end: now - 5 * MIN, label: "ping" }),
    // zero-length bar right at now -> clamped so it stays inside the canvas
    seg({ sessionID: "a", start: now, end: now, label: "now" }),
  ]
  const out = layoutTimeline(segments, agents, { now, width: 200, windowMs: 10 * MIN })
  assert.equal(out.nowX, 200)
  const bars = out.lanes[0].bars
  assert.equal(bars.length, 2)
  assert.equal(bars[0].x, 100)
  assert.equal(bars[0].w, MIN_BAR_WIDTH)
  assert.equal(bars[1].w, MIN_BAR_WIDTH)
  assert.ok(bars[1].x + bars[1].w <= 200)
  // tiny bar keeps proportional width when it is wider than the minimum
  const tiny = layoutTimeline([seg({ sessionID: "a", start: now - 5 * MIN, end: now - 4.5 * MIN })], agents, {
    now,
    width: 200,
    windowMs: 10 * MIN,
  })
  assert.equal(tiny.lanes[0].bars[0].w, 10)
})

test("layoutTimeline can append lanes for segments whose agent is not in the tree", () => {
  const now = 1000
  const out = layoutTimeline(
    [seg({ sessionID: "ghost", start: now - 500, end: now - 100 })],
    [agent({ sessionID: "a", name: "@a" })],
    { now, width: 100, windowMs: 2000 },
  )
  assert.deepEqual(out.lanes.map((l) => l.sessionID), ["a", "ghost"])
  assert.equal(out.lanes[1].y, LANE_HEIGHT)
  assert.equal(out.lanes[1].bars.length, 1)
})

test("timelineWindowMs keeps at most 30 minutes, at least one minute, and fits shorter crews", () => {
  const now = 100 * MIN
  assert.equal(TIMELINE_WINDOW_MS, 30 * MIN)
  const idle = agent({ sessionID: "a", name: "@a", time: { updatedAt: now } })
  // no activity at all -> full window
  assert.equal(timelineWindowMs([], [idle], now), 30 * MIN)
  // started 10 min ago -> 10 min window
  const started = agent({ sessionID: "a", name: "@a", time: { startedAt: now - 10 * MIN, updatedAt: now } })
  assert.equal(timelineWindowMs([], [started], now), 10 * MIN)
  // earliest segment start counts too
  assert.equal(timelineWindowMs([seg({ sessionID: "a", start: now - 4 * MIN, end: now - MIN })], [started], now), 10 * MIN)
  // long-running crew -> capped at 30 min
  const old = agent({ sessionID: "a", name: "@a", time: { startedAt: now - 120 * MIN, updatedAt: now } })
  assert.equal(timelineWindowMs([], [old], now), 30 * MIN)
  // just started -> at least one minute so the axis is not degenerate
  const fresh = agent({ sessionID: "a", name: "@a", time: { startedAt: now - 5000, updatedAt: now } })
  assert.equal(timelineWindowMs([], [fresh], now), 60_000)
})
