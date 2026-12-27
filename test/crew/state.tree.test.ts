import { test } from "node:test"
import assert from "node:assert/strict"
import { applyEvent, buildSnapshot, createRoot, sessionGone } from "../../src/crew/state.ts"
import type { CrewEvent } from "../../src/crew/types.ts"

const ev = (type: string, data: Record<string, unknown>, at: number): CrewEvent => ({ id: `e-${type}-${at}`, type, at, data })

function base() {
  const root = createRoot({ rootID: "r", title: "auth refactor", directory: "D:/p", now: 0 })
  applyEvent(root, ev("session.created", { sessionID: "r", title: "auth refactor", agent: "build" }, 1), 1)
  return root
}

test("native subagents and crew workers coexist with the right parent, role and crew flag", () => {
  const root = base()
  applyEvent(root, ev("session.created", { sessionID: "n1", parentID: "r", agent: "explore" }, 2), 2)
  applyEvent(root, ev("session.created", { sessionID: "w1", agent: "crew-developer", metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } } }, 3), 3)
  applyEvent(root, ev("session.created", { sessionID: "w2", agent: "crew-qa", metadata: { crew: { rootID: "r", taskID: "T-2", role: "qa", parentID: "r", label: "api-tests" } } }, 4), 4)
  const snap = buildSnapshot(root, 5)
  const byId = new Map(snap.agents.map((a) => [a.sessionID, a]))
  const coord = byId.get("r")!
  assert.equal(coord.role, "coordinator")
  assert.equal(coord.name, "coordinator")
  assert.equal(coord.parentID, "r")
  assert.equal(coord.crew, false)

  const native = byId.get("n1")!
  assert.equal(native.role, "subagent")
  assert.equal(native.crew, false)
  assert.equal(native.parentID, "r")
  assert.equal(native.name, "@explore")
  assert.equal(native.rootID, "r")
  assert.equal(native.taskID, undefined)

  const worker = byId.get("w1")!
  assert.equal(worker.role, "developer")
  assert.equal(worker.crew, true)
  assert.equal(worker.parentID, "r")
  assert.equal(worker.name, "@developer-t-1")
  assert.equal(worker.taskID, "T-1")

  const labeled = byId.get("w2")!
  assert.equal(labeled.role, "qa")
  assert.equal(labeled.crew, true)
  assert.equal(labeled.name, "@api-tests")
  assert.equal(labeled.label, "api-tests")
})

test("a worker's failed run sets 'failed' and leaves a feed entry starting with Failed:", () => {
  const root = base()
  applyEvent(root, ev("session.created", { sessionID: "w1", parentID: "r", metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } } }, 2), 2)
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 3), 3)
  applyEvent(root, ev("session.execution.failed", { sessionID: "w1", error: "provider crashed" }, 4), 4)
  const w = root.agents.get("w1")!
  assert.equal(w.state, "failed")
  assert.equal(root.feed[0].text, "Failed: provider crashed")
  assert.ok(root.feed[0].text.startsWith("Failed:"))
  assert.equal(root.feed[0].sessionID, "w1")
  assert.equal(root.feed[0].agentName, "@developer-t-1")
  assert.equal(root.feed[0].role, "developer")
})

test("sessionGone removes the session's asks, linked needs, and clears pendingAsks", () => {
  const root = base()
  applyEvent(root, ev("session.created", { sessionID: "w1", parentID: "r", metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } } }, 2), 2)
  applyEvent(root, ev("session.created", { sessionID: "w2", parentID: "r", metadata: { crew: { rootID: "r", taskID: "T-2", role: "reviewer", parentID: "r" } } }, 3), 3)
  applyEvent(root, ev("session.execution.started", { sessionID: "w2" }, 4), 4)
  applyEvent(root, ev("permission.asked", { id: "req1", sessionID: "w2", action: "shell", resources: ["npm test"] }, 5), 5)
  root.asks[0].escalated = true
  applyEvent(root, ev("session.created", { sessionID: "w3", parentID: "r", metadata: { crew: { rootID: "r", taskID: "T-3", role: "developer", parentID: "r" } } }, 6), 6)
  applyEvent(root, ev("permission.asked", { id: "req2", sessionID: "w3", action: "shell", resources: ["npm ci"] }, 7), 7)
  assert.equal(root.asks.length, 2)
  assert.equal(root.agents.get("r")!.pendingAsks, 1)

  sessionGone(root, "w3", 8)
  assert.equal(root.asks.length, 1)
  assert.equal(root.asks[0].sessionID, "w2")
  assert.equal(root.agents.get("r")!.pendingAsks, 0)
  assert.equal(root.agents.get("w3")!.state, "failed")
  assert.equal(root.agents.get("w3")!.waitingOn, undefined)

  sessionGone(root, "w2", 9)
  assert.equal(root.asks.length, 0)
  assert.equal(root.agents.get("w2")!.state, "failed")
  // unknown session is harmless
  sessionGone(root, "nope", 10)
})

test("session.deleted and session.archived route through sessionGone", () => {
  const root = base()
  applyEvent(root, ev("session.created", { sessionID: "n1", parentID: "r", agent: "explore" }, 2), 2)
  applyEvent(root, ev("session.created", { sessionID: "n2", parentID: "r", agent: "explore" }, 3), 3)
  applyEvent(root, ev("session.execution.started", { sessionID: "n1" }, 4), 4)
  applyEvent(root, ev("session.deleted", { sessionID: "n1" }, 4), 4)
  applyEvent(root, ev("session.archived", { sessionID: "n2" }, 5), 5)
  assert.equal(root.agents.get("n1")!.state, "failed")
  assert.equal(root.agents.get("n1")!.activity, "Session gone")
  // an idle session that disappears just stays idle, marked as gone
  assert.equal(root.agents.get("n2")!.state, "idle")
  assert.equal(root.agents.get("n2")!.activity, "Session gone")
  assert.equal(applyEvent(root, ev("session.deleted", { sessionID: "ghost" }, 6), 6), false)
})

test("native subagent permission asks still go to the coordinator, never Needs you", () => {
  const root = base()
  applyEvent(root, ev("session.created", { sessionID: "n1", parentID: "r", agent: "explore" }, 2), 2)
  applyEvent(root, ev("permission.asked", { id: "req9", sessionID: "n1", action: "edit", resources: ["src/auth.ts"] }, 3), 3)
  assert.equal(root.asks.length, 1)
  assert.equal(root.needs.length, 0)
  assert.equal(root.agents.get("n1")!.waitingOn, "coordinator")
  assert.equal(root.agents.get("n1")!.state, "blocked")
  assert.equal(root.agents.get("r")!.pendingAsks, 1)
})

test("an unrelated root session with no parent and no crew metadata is ignored", () => {
  const root = base()
  assert.equal(applyEvent(root, ev("session.created", { sessionID: "other", title: "someone else" }, 2), 2), false)
  assert.equal(root.agents.has("other"), false)
})
