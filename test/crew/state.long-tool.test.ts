import { test } from "node:test"
import assert from "node:assert/strict"
import { applyEvent, buildSnapshot, createRoot } from "../../src/crew/state.ts"
import type { CrewEvent } from "../../src/crew/types.ts"

const ev = (type: string, data: Record<string, unknown>, at: number): CrewEvent => ({ id: `e-${type}-${at}`, type, at, data })

test("a tool that runs for ten silent minutes stays 'tool' with its start time and no nag", () => {
  const root = createRoot({ rootID: "r", title: "slow", directory: "D:/p", now: 0 })
  applyEvent(root, ev("session.created", { sessionID: "r", title: "slow" }, 0), 0)
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 0), 0)
  applyEvent(root, ev("tool.before", { sessionID: "r", callID: "c1", tool: "bash", input: { command: "pytest -q" } }, 0), 0)

  const tenMinutes = 10 * 60_000
  const snap = buildSnapshot(root, tenMinutes)
  const a = snap.agents.find((x) => x.sessionID === "r")!
  assert.equal(a.state, "tool")
  assert.equal(a.activity, "Running pytest -q")
  assert.equal(a.tool!.since, 0)
  assert.equal(a.tool!.status, "running")
  // elapsed is derived from since/now by the panel; nothing mutated during the wait
  assert.equal(tenMinutes - a.tool!.since, tenMinutes)
  assert.deepEqual(snap.needs, [])
  assert.equal(snap.totals.working, 1)
  assert.deepEqual(
    snap.feed.filter((f) => /quiet|timeout|timed out|idle|stalled|nag|heartbeat|report in/i.test(f.text)),
    [],
  )
  // snapshot generation never bumps the version by itself
  const v = root.version
  buildSnapshot(root, tenMinutes + 60_000)
  assert.equal(root.version, v)
  // and when the tool finishes the segment closes at the real time
  applyEvent(root, ev("session.tool.success", { sessionID: "r", id: "c1" }, tenMinutes), tenMinutes)
  assert.equal(root.agents.get("r")!.state, "thinking")
  assert.equal(root.agents.get("r")!.tool, undefined)
})

test("a worker silent inside a long tool stays 'tool' and is not blocked or stalled either", () => {
  const root = createRoot({ rootID: "r", title: "slow", directory: "D:/p", now: 0 })
  applyEvent(root, ev("session.created", { sessionID: "r", title: "slow" }, 0), 0)
  applyEvent(root, ev("session.created", { sessionID: "w1", parentID: "r", metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } } }, 1), 1)
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 1), 1)
  applyEvent(root, ev("tool.before", { sessionID: "w1", callID: "c1", tool: "shell", input: { command: "npm run e2e" } }, 2), 2)

  // 25 minutes later, still the same tool, no asks, no needs, no "are you alive" prompt in the feed
  const snap = buildSnapshot(root, 25 * 60_000)
  const w = snap.agents.find((x) => x.sessionID === "w1")!
  assert.equal(w.state, "tool")
  assert.equal(w.activity, "Running npm run e2e")
  assert.equal(w.tool!.since, 2)
  assert.equal(w.waitingOn, undefined)
  assert.equal(snap.asks.length, 0)
  assert.deepEqual(snap.needs, [])
  assert.deepEqual(
    snap.feed.filter((f) => /quiet|timeout|timed out|idle|stalled|nag|heartbeat|check in|report in/i.test(f.text)),
    [],
  )
  const v = root.version
  buildSnapshot(root, 26 * 60_000)
  assert.equal(root.version, v)
})
