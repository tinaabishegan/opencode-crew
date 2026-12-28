import { test } from "node:test"
import assert from "node:assert/strict"
import { drawerModel, toolCallsPerMinute } from "../../gui/lib/selectors.ts"
import type { AgentNode, CrewSnapshot, CrewTask, FeedEntry } from "../../gui/lib/types.ts"

function agent(over: Partial<AgentNode> & { sessionID: string; name: string }): AgentNode {
  return {
    parentID: "root",
    rootID: "root",
    crew: false,
    role: "developer",
    agent: "crew-developer",
    state: "tool",
    activity: "Editing src/a.ts",
    time: { startedAt: 1000, updatedAt: 5000 },
    files: [],
    ...over,
  }
}

function task(over: Partial<CrewTask> & { id: string }): CrewTask {
  return {
    rootID: "root",
    title: "fix retry",
    brief: "b",
    files: [],
    stage: "building",
    health: "ok",
    attempt: 1,
    attempts: [],
    time: { createdAt: 1, updatedAt: 1 },
    ...over,
  }
}

function feed(n: number): FeedEntry[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `f${i}`,
    at: 10_000 + i * 1000,
    sessionID: "w1",
    agentName: "@api-tests",
    role: "developer",
    kind: "tool",
    text: `entry ${i}`,
  }))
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

const worktree = { name: "T-3", branch: "crew/T-3-retry", directory: "D:/wt/T-3", target: "D:/proj" }

test("drawerModel returns null when nothing or an unknown agent is selected", () => {
  const s = snap({ agents: [agent({ sessionID: "w1", name: "@api-tests" })] })
  assert.equal(drawerModel(s, null), null)
  assert.equal(drawerModel(s, "nope"), null)
})

test("drawerModel returns the base actions for an active developer", () => {
  const a = agent({ sessionID: "w1", name: "@api-tests", role: "developer", taskID: "T-3", worktree })
  const m = drawerModel(snap({ agents: [a] }), "w1")
  assert.ok(m)
  assert.equal(m!.agent.sessionID, "w1")
  assert.equal(m!.title, "developer · T-3")
  assert.ok(m!.subtitle.toLowerCase().includes("developer"))
  assert.deepEqual(m!.actions, ["open_chat", "stop", "copy_id", "copy_worktree"])
  assert.deepEqual(Object.keys(m!).sort(), ["actions", "agent", "feed", "subtitle", "title"])
})

test("drawerModel adds retry/abandon for a failed or stalled crew task only", () => {
  const a = agent({ sessionID: "w1", name: "@api-tests", taskID: "T-3", worktree })
  const healthy = task({ id: "T-3", workerSessionID: "w1", stage: "building" })
  assert.deepEqual(drawerModel(snap({ agents: [a], tasks: [healthy] }), "w1")!.actions, [
    "open_chat",
    "stop",
    "copy_id",
    "copy_worktree",
  ])

  const failed = task({ id: "T-3", workerSessionID: "w1", stage: "failed", failure: "boom" })
  assert.deepEqual(drawerModel(snap({ agents: [a], tasks: [failed] }), "w1")!.actions, [
    "open_chat",
    "stop",
    "copy_id",
    "copy_worktree",
    "retry",
    "abandon",
  ])

  const stalled = task({ id: "T-3", workerSessionID: "w1", stage: "reviewing", health: "stalled", stalledReason: "worker failed" })
  assert.deepEqual(drawerModel(snap({ agents: [a], tasks: [stalled] }), "w1")!.actions, [
    "open_chat",
    "stop",
    "copy_id",
    "copy_worktree",
    "retry",
    "abandon",
  ])

  // maps by agent.taskID too when workerSessionID is absent
  const byTaskID = task({ id: "T-3", stage: "failed" })
  assert.ok(drawerModel(snap({ agents: [a], tasks: [byTaskID] }), "w1")!.actions.includes("retry"))

  const done = task({ id: "T-3", workerSessionID: "w1", stage: "done" })
  assert.ok(!drawerModel(snap({ agents: [a], tasks: [done] }), "w1")!.actions.includes("retry"))
})

test("drawerModel feed is capped at 20 entries for the agent, newest first", () => {
  const a = agent({ sessionID: "w1", name: "@api-tests" })
  const other: FeedEntry = { id: "o1", at: 99_999, sessionID: "w2", agentName: "@docs", role: "developer", kind: "status", text: "other" }
  const entries = feed(25)
  // snapshot order newest first already; shuffle to prove the model orders it
  const shuffled = [...entries].sort((x, y) => x.at - y.at)
  const m = drawerModel(snap({ agents: [a], feed: [other, ...shuffled] }), "w1")!
  assert.equal(m.feed.length, 20)
  assert.ok(m.feed.every((f) => f.sessionID === "w1"))
  assert.deepEqual(
    m.feed.map((f) => f.at),
    Array.from({ length: 20 }, (_, i) => 34_000 - i * 1000),
  )
})

test("drawerModel never exposes token or cost keys", () => {
  const a = agent({
    sessionID: "w1",
    name: "@api-tests",
    worktree,
    taskID: "T-3",
    report: "Fixed it.",
    files: ["src/a.ts"],
    presence: { text: "Root cause found", at: 2000 },
  })
  const m = drawerModel(snap({ agents: [a], tasks: [task({ id: "T-3", workerSessionID: "w1", stage: "failed" })], feed: feed(3) }), "w1")!
  const keys: string[] = []
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk)
    else if (typeof v === "object" && v !== null) {
      for (const [k, val] of Object.entries(v)) {
        keys.push(k)
        walk(val)
      }
    }
  }
  walk(m)
  assert.ok(keys.length > 0)
  assert.equal(
    keys.some((k) => /token|cost|usage|price/i.test(k)),
    false,
    `unexpected metering keys: ${keys.filter((k) => /token|cost|usage|price/i.test(k)).join(", ")}`,
  )
  const text = JSON.stringify(m)
  assert.ok(!/"tokens"/.test(text))
  assert.ok(!/"cost"/.test(text))
})

test("toolCallsPerMinute buckets this agent's tool entries into the last N minutes", () => {
  const now = 600_000
  const entries: FeedEntry[] = [
    { id: "1", at: now - 5_000, sessionID: "w1", agentName: "@a", role: "developer", kind: "tool", text: "t" },
    { id: "2", at: now - 25_000, sessionID: "w1", agentName: "@a", role: "developer", kind: "tool", text: "t" },
    { id: "3", at: now - 70_000, sessionID: "w1", agentName: "@a", role: "developer", kind: "tool", text: "t" },
    { id: "4", at: now - 5_000, sessionID: "w1", agentName: "@a", role: "developer", kind: "status", text: "status" },
    { id: "5", at: now - 5_000, sessionID: "w2", agentName: "@b", role: "developer", kind: "tool", text: "other" },
    { id: "6", at: now - 3_000_000, sessionID: "w1", agentName: "@a", role: "developer", kind: "tool", text: "old" },
  ]
  const buckets = toolCallsPerMinute(entries, "w1", now, 5)
  assert.equal(buckets.length, 5)
  // 5 buckets covering [now-5min, now]; the newest bucket has the recent two calls
  assert.equal(buckets[buckets.length - 1], 2)
  assert.equal(buckets[buckets.length - 2], 1)
  assert.equal(buckets.reduce((a, b) => a + b, 0), 3)
  assert.ok(buckets.every((n) => Number.isInteger(n) && n >= 0))
})
