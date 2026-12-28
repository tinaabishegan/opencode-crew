import { test } from "node:test"
import assert from "node:assert/strict"
import { FEED_LIMIT, feedFor, formatAgo, unseenWhileScrolled } from "../../gui/lib/feed.ts"
import type { CrewSnapshot, FeedEntry, Need } from "../../gui/lib/types.ts"

function entry(over: Partial<FeedEntry> & { id: string; at: number }): FeedEntry {
  return {
    agentName: "@api-tests",
    role: "developer",
    kind: "status",
    text: `entry ${over.id}`,
    ...over,
  }
}

function snap(over: Partial<CrewSnapshot> = {}): CrewSnapshot {
  return {
    rootID: "root",
    title: "auth",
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

test("feedFor returns newest-first entries across agents", () => {
  const s = snap({
    feed: [
      entry({ id: "e1", at: 1000, sessionID: "w1", kind: "tool" }),
      entry({ id: "e3", at: 3000, sessionID: "w2", kind: "update" }),
      entry({ id: "e2", at: 2000, sessionID: "w1", kind: "tool" }),
      entry({ id: "e4", at: 2500, sessionID: "w1", kind: "update" }),
    ],
  })
  assert.deepEqual(feedFor(s, {}).map((e) => e.id), ["e3", "e4", "e2", "e1"])
  assert.deepEqual(feedFor(s, { kind: "all" }).map((e) => e.id), ["e3", "e4", "e2", "e1"])
})

test("feedFor filters by agent and by kind, combined", () => {
  const s = snap({
    feed: [
      entry({ id: "e1", at: 1000, sessionID: "w1", kind: "tool" }),
      entry({ id: "e2", at: 2000, sessionID: "w2", kind: "update" }),
      entry({ id: "e3", at: 3000, sessionID: "w1", kind: "update" }),
      entry({ id: "e4", at: 4000, sessionID: "root", kind: "status" }),
      entry({ id: "e5", at: 5000, kind: "status" }), // root/coordinator entries may carry no sessionID
    ],
  })
  assert.deepEqual(feedFor(s, { agent: "w1" }).map((e) => e.id), ["e3", "e1"])
  assert.deepEqual(feedFor(s, { kind: "update" }).map((e) => e.id), ["e3", "e2"])
  assert.deepEqual(feedFor(s, { agent: "w1", kind: "tool" }).map((e) => e.id), ["e1"])
  assert.deepEqual(feedFor(s, { agent: "w1", kind: "update" }).map((e) => e.id), ["e3"])
  assert.deepEqual(feedFor(s, { agent: "missing" }), [])
})

test("feedFor caps the result at 200 entries", () => {
  assert.equal(FEED_LIMIT, 200)
  const many = Array.from({ length: 250 }, (_, i) => entry({ id: `e${i}`, at: i + 1, sessionID: "w1" }))
  const out = feedFor(snap({ feed: many }), {})
  assert.equal(out.length, 200)
  assert.equal(out[0].id, "e249")
  assert.equal(out[199].id, "e50")
})

test("unseenWhileScrolled counts entries newer than lastSeenAt only while scrolled up", () => {
  const s = snap({
    feed: [
      entry({ id: "a", at: 4000 }),
      entry({ id: "b", at: 3000 }),
      entry({ id: "c", at: 2000 }),
      entry({ id: "d", at: 1000 }),
    ],
  })
  assert.equal(unseenWhileScrolled({ scrolledUp: true, lastSeenAt: 2000 }, s), 2)
  assert.equal(unseenWhileScrolled({ scrolledUp: false, lastSeenAt: 2000 }, s), 0)
  assert.equal(unseenWhileScrolled({ scrolledUp: true, lastSeenAt: 4000 }, s), 0)
  assert.equal(unseenWhileScrolled({ scrolledUp: true, lastSeenAt: 0 }, s), 4)
  assert.equal(unseenWhileScrolled({ scrolledUp: true, lastSeenAt: 3000 }, snap()), 0)
})

test("formatAgo renders short relative times", () => {
  const now = 100_000
  assert.equal(formatAgo(now, now), "just now")
  assert.equal(formatAgo(now - 2_000, now), "just now")
  assert.equal(formatAgo(now - 12_000, now), "12s ago")
  assert.equal(formatAgo(now - 3 * 60_000, now), "3m ago")
  assert.equal(formatAgo(now - 2 * 3_600_000, now), "2h ago")
  assert.equal(formatAgo(now - 3 * 86_400_000, now), "3d ago")
  assert.equal(formatAgo(now + 5_000, now), "just now")
})

test("feed entries never carry token or cost fields into the filtered view", () => {
  const s = snap({ feed: [entry({ id: "x", at: 1000, sessionID: "w1" })] })
  const keys = Object.keys(feedFor(s, {})[0])
  assert.equal(keys.some((k) => /token|cost|usage|price/i.test(k)), false)
})
