import { test } from "node:test"
import assert from "node:assert/strict"
import { pillLabel, shouldNotify, tabTitle } from "../../gui/lib/selectors.ts"
import { feedToast } from "../../gui/lib/feed.ts"
import type { CrewSnapshot, FeedEntry, Need } from "../../gui/lib/types.ts"

function snap(over: Partial<CrewSnapshot> = {}): CrewSnapshot {
  return {
    rootID: "root",
    title: "auth refactor",
    directory: "D:/proj",
    version: 1,
    generatedAt: 1000,
    agents: [],
    tasks: [],
    asks: [],
    needs: [],
    feed: [],
    models: {
      researcher: { model: null, source: "coordinator" },
      developer: { model: null, source: "coordinator" },
      devops: { model: null, source: "coordinator" },
      reviewer: { model: null, source: "coordinator" },
      qa: { model: null, source: "coordinator" },
    },
    totals: { working: 0, waiting: 0, blocked: 0, done: 0, failed: 0 },
    ...over,
  }
}

function need(id: string, over: Partial<Need> = {}): Need {
  return {
    id,
    kind: "question",
    rootID: "root",
    sessionID: "root",
    agentName: "coordinator",
    title: `Question ${id}`,
    createdAt: 1,
    ...over,
  }
}

function entry(over: Partial<FeedEntry> & { text: string }): FeedEntry {
  return {
    id: "f-1",
    at: 1000,
    agentName: "@qa",
    role: "qa",
    kind: "gate",
    ...over,
  }
}

test("pillLabel is null when nothing is working and nothing needs you", () => {
  assert.equal(pillLabel(snap()), null)
  assert.equal(pillLabel(snap({ totals: { working: 0, waiting: 2, blocked: 1, done: 4, failed: 1 } })), null)
})

test("pillLabel shows only the non-zero parts: working dot, then needs warning", () => {
  const three = snap({ totals: { working: 3, waiting: 0, blocked: 0, done: 0, failed: 0 } })
  assert.equal(pillLabel(three), "● 3")
  const oneNeed = snap({ needs: [need("n1")] })
  assert.equal(pillLabel(oneNeed), "⚠ 1")
  const both = snap({
    totals: { working: 3, waiting: 0, blocked: 0, done: 0, failed: 0 },
    needs: [need("n1"), need("n2")],
  })
  assert.equal(pillLabel(both), "● 3 ⚠ 2")
})

test("tabTitle adds the needs count in parentheses only when someone needs you", () => {
  assert.equal(tabTitle(snap()), "Crew")
  assert.equal(tabTitle(snap({ needs: [need("n1")] })), "Crew (1)")
  assert.equal(tabTitle(snap({ needs: [need("n1"), need("n2")] })), "Crew (2)")
})

test("shouldNotify is true only when a need id appears that was not there before", () => {
  const a = need("a")
  const b = need("b")
  assert.equal(shouldNotify([a, b], [a, b]), false)
  assert.equal(shouldNotify([a, b], [b]), false)
  assert.equal(shouldNotify([a, b], []), false)
  assert.equal(shouldNotify([a], [a, b]), true)
  assert.equal(shouldNotify([], [a]), true)
  assert.equal(shouldNotify([a], [b]), true)
  // Only ids matter, not order or the rest of the need payload.
  assert.equal(shouldNotify([a, b], [need("b"), need("a")]), false)
})

test("feedToast names gate transitions and worker failures, and ignores chatter", () => {
  assert.deepEqual(feedToast(entry({ text: "T-2 review passed" })), {
    title: "Review passed",
    description: "T-2 review passed",
    tone: "success",
  })
  assert.equal(feedToast(entry({ text: "T-2 merged into main" }))?.title, "Merged")
  assert.equal(feedToast(entry({ text: "T-2 merged into main" }))?.tone, "success")
  assert.equal(feedToast(entry({ text: "T-2 QA passed" }))?.title, "QA passed")
  assert.equal(feedToast(entry({ text: "T-2 QA passed" }))?.tone, "success")
  const qaFailed = feedToast(entry({ text: "T-2 QA failed: 2 tests failed" }))
  assert.equal(qaFailed?.title, "QA failed")
  assert.equal(qaFailed?.tone, "error")
  const workerFailed = feedToast(entry({ kind: "status", text: 'Failed: Agent not found: "x"' }))
  assert.equal(workerFailed?.title, "Worker failed")
  assert.equal(workerFailed?.tone, "error")
  assert.equal(feedToast(entry({ kind: "status", text: "started working" })), null)
  assert.equal(feedToast(entry({ kind: "tool", text: "shell npm test" })), null)
  assert.equal(feedToast(entry({ kind: "update", text: "Merged the two config files by hand" })), null)
  assert.equal(feedToast(entry({ kind: "gate", text: "T-2 review failed: missing tests" })), null)
})
