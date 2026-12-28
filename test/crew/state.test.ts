import { test } from "node:test"
import assert from "node:assert/strict"
import {
  addAsk,
  addNeed,
  applyEvent,
  applyTask,
  buildSnapshot,
  createRoot,
  refreshPendingAsks,
  removeNeed,
  setPresence,
  settleAsk,
} from "../../src/crew/state.ts"
import type { CrewEvent, CrewTask, Need, PendingAsk } from "../../src/crew/types.ts"

const ev = (type: string, data: Record<string, unknown>, at: number): CrewEvent => ({ id: `e-${type}-${at}`, type, at, data })

function base() {
  const root = createRoot({ rootID: "r", title: "auth refactor", directory: "D:/p", now: 0 })
  applyEvent(root, ev("session.created", { sessionID: "r", title: "auth refactor", agent: "build" }, 1), 1)
  return root
}

function addWorker(root: ReturnType<typeof createRoot>, id: string, at: number, role = "developer", taskID = "T-1") {
  applyEvent(root, ev("session.created", { sessionID: id, parentID: "r", agent: `crew-${role}`, metadata: { crew: { rootID: "r", taskID, role, parentID: "r" } } }, at), at)
  return root.agents.get(id)!
}

test("scripted sequence: tool activity, worker ask, coordinator need, usage ignored", () => {
  const root = createRoot({ rootID: "r", title: "auth refactor", directory: "D:/p", now: 0 })
  applyEvent(root, ev("session.created", { sessionID: "r", title: "auth refactor" }, 1), 1)
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  applyEvent(root, ev("tool.before", { sessionID: "r", callID: "c1", tool: "bash", input: { command: "pytest -q" } }, 3), 3)
  assert.equal(root.agents.get("r")!.state, "tool")
  assert.equal(root.agents.get("r")!.activity, "Running pytest -q")
  applyEvent(root, ev("session.tool.success", { sessionID: "r", id: "c1" }, 4), 4)
  assert.equal(root.agents.get("r")!.state, "thinking")
  // worker permission ask -> PendingAsk, never a Need
  applyEvent(root, ev("session.created", { sessionID: "w1", parentID: "r", metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } } }, 5), 5)
  applyEvent(root, ev("permission.asked", { id: "req1", sessionID: "w1", action: "bash", resources: ["npm install"] }, 6), 6)
  assert.equal(root.agents.get("w1")!.waitingOn, "coordinator")
  assert.equal(root.agents.get("w1")!.state, "blocked")
  assert.equal(root.asks.length, 1)
  assert.equal(root.needs.length, 0)
  assert.equal(root.agents.get("r")!.pendingAsks, 1)
  // coordinator's own permission ask -> Need
  applyEvent(root, ev("permission.asked", { id: "req2", sessionID: "r", action: "bash", resources: ["git push"] }, 7), 7)
  assert.ok(root.needs.some((n) => n.kind === "permission" && n.requestID === "req2" && n.sessionID === "r"))
  // usage ignored
  const v = root.version
  assert.equal(applyEvent(root, ev("session.usage.updated", { sessionID: "r", cost: 5, tokens: {} }, 8), 8), false)
  assert.equal(root.version, v)
  const snap = buildSnapshot(root, 9)
  assert.ok(!JSON.stringify(snap).includes("cost"))
  assert.ok(!JSON.stringify(snap).includes("tokens"))
})

test("applyEvent returns false and leaves the version alone for no-ops and unknown types", () => {
  const root = createRoot({ rootID: "r", title: "x", directory: "D:/p", now: 0 })
  assert.equal(root.version, 0)
  assert.equal(applyEvent(root, ev("session.created", { sessionID: "r", title: "x" }, 1), 1), true)
  assert.equal(root.version, 1)
  assert.equal(applyEvent(root, ev("session.created", { sessionID: "r", title: "x" }, 2), 2), false)
  assert.equal(root.version, 1)
  assert.equal(applyEvent(root, ev("something.unknown", { sessionID: "r" }, 3), 3), false)
  assert.equal(applyEvent(root, ev("session.execution.started", { sessionID: "nobody" }, 4), 4), false)
  assert.equal(root.version, 1)
  const next = applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 5), 5)
  assert.equal(next, true)
  assert.equal(root.version, 2)
})

test("execution.started sets thinking and startedAt without routine feed noise", () => {
  const root = base()
  const before = root.feed.length
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 20), 20)
  const a = root.agents.get("r")!
  assert.equal(a.state, "thinking")
  assert.equal(a.activity, "Thinking…")
  assert.equal(a.time.startedAt, 20)
  assert.equal(root.feed.length, before, "execution start is state, not a feed entry")
})

test("tool.called resolves the name and input when no hook fired first", () => {
  const root = base()
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  applyEvent(root, ev("session.tool.called", { sessionID: "r", id: "c1", name: "grep", input: { pattern: "retry" } }, 3), 3)
  const a = root.agents.get("r")!
  assert.equal(a.state, "tool")
  assert.equal(a.activity, 'Searching for "retry"')
  assert.deepEqual(a.tool, { name: "grep", since: 3, status: "running" })
  // progress message wins and is clamped
  applyEvent(root, ev("session.tool.progress", { sessionID: "r", id: "c1", metadata: { message: "  12 files scanned \n 3 matches " } }, 4), 4)
  assert.equal(a.activity, "12 files scanned 3 matches")
  assert.equal(a.tool!.status, "running")
  // success clears the tool; state stays thinking
  applyEvent(root, ev("session.tool.success", { sessionID: "r", id: "c1" }, 5), 5)
  assert.equal(a.state, "thinking")
  assert.equal(a.tool, undefined)
  // duplicate success is ignored
  assert.equal(applyEvent(root, ev("session.tool.success", { sessionID: "r", id: "c1" }, 6), 6), false)
})

test("tool.before then session.tool.called shares the start time and does not double-feed", () => {
  const root = base()
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  assert.equal(applyEvent(root, ev("tool.before", { sessionID: "r", callID: "c9", tool: "shell", input: { command: "npm test" } }, 3), 3), true)
  const feedCount = root.feed.length
  applyEvent(root, ev("session.tool.called", { sessionID: "r", id: "c9", input: { command: "npm test" } }, 4), 4)
  const a = root.agents.get("r")!
  assert.equal(a.tool!.since, 3)
  assert.equal(root.feed.length, feedCount)
  assert.equal(root.feed[0].kind, "tool")
  assert.equal(root.feed[0].text, "Running npm test")
  // normalized tool.after completes the call
  applyEvent(root, ev("tool.after", { sessionID: "r", callID: "c9", tool: "shell", status: "completed" }, 5), 5)
  assert.equal(a.state, "thinking")
  assert.equal(a.tool, undefined)
})

test("tool failure feeds a trimmed error and clears the running tool", () => {
  const root = base()
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  applyEvent(root, ev("tool.before", { sessionID: "r", callID: "c3", tool: "shell", input: { command: "npm run build" } }, 3), 3)
  applyEvent(root, ev("tool.after", { sessionID: "r", callID: "c3", tool: "shell", status: "error", error: "  exit code 1\n  see log  " }, 4), 4)
  const a = root.agents.get("r")!
  assert.equal(a.state, "thinking")
  assert.equal(a.tool, undefined)
  assert.equal(a.activity, "Running npm run build")
  assert.equal(root.feed[0].kind, "tool")
  assert.equal(root.feed[0].text, "Failed: exit code 1 see log")
})

test("session.tool.failed (native event) also feeds a failure note", () => {
  const root = base()
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  applyEvent(root, ev("session.tool.called", { sessionID: "r", id: "c4", name: "webfetch", input: { url: "https://docs.example.com/x" } }, 3), 3)
  applyEvent(root, ev("session.tool.failed", { sessionID: "r", id: "c4", error: { message: "timeout" } }, 4), 4)
  assert.equal(root.agents.get("r")!.state, "thinking")
  assert.equal(root.feed[0].text, "Failed: timeout")
})

test("edit/write tools record touched files, dedupe repeats, and cap at 20", () => {
  const root = base()
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  const a = root.agents.get("r")!
  for (let i = 0; i < 25; i++) {
    applyEvent(root, ev("tool.before", { sessionID: "r", callID: `c${i}`, tool: "write", input: { filePath: `src/f${i}.ts` } }, 10 + i), 10 + i)
    applyEvent(root, ev("session.tool.success", { sessionID: "r", id: `c${i}` }, 10 + i), 10 + i)
  }
  assert.equal(a.files.length, 20)
  assert.equal(a.files[0], "src/f5.ts")
  assert.equal(a.files[19], "src/f24.ts")

  const root2 = base()
  applyEvent(root2, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  const b = root2.agents.get("r")!
  applyEvent(root2, ev("tool.before", { sessionID: "r", callID: "e1", tool: "edit", input: { path: "src/a.ts" } }, 3), 3)
  applyEvent(root2, ev("session.tool.success", { sessionID: "r", id: "e1" }, 3), 3)
  applyEvent(root2, ev("tool.before", { sessionID: "r", callID: "e2", tool: "write", input: { filePath: "src/a.ts" } }, 4), 4)
  applyEvent(root2, ev("session.tool.success", { sessionID: "r", id: "e2" }, 4), 4)
  applyEvent(root2, ev("tool.before", { sessionID: "r", callID: "e3", tool: "read", input: { path: "src/b.ts" } }, 5), 5)
  applyEvent(root2, ev("session.tool.success", { sessionID: "r", id: "e3" }, 5), 5)
  assert.deepEqual(b.files, ["src/a.ts"])
})

test("text streaming builds the report (last 300 chars) and only worker text.ended feeds a report", () => {
  const root = base()
  addWorker(root, "w1", 1)
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  const a = root.agents.get("r")!
  applyEvent(root, ev("session.text.started", { sessionID: "r" }, 3), 3)
  assert.equal(a.activity, "Writing reply…")
  applyEvent(root, ev("session.text.delta", { sessionID: "r", delta: "Fixed the retry. " }, 4), 4)
  applyEvent(root, ev("session.text.delta", { sessionID: "r", delta: "Also added tests." }, 5), 5)
  assert.equal(a.report, "Fixed the retry. Also added tests.")
  const before = root.feed.length
  applyEvent(root, ev("session.text.ended", { sessionID: "r" }, 6), 6)
  assert.equal(root.feed.length, before, "coordinator narration is not a feed milestone")
  // long text keeps only the last 300 chars (tailReportText advances to a word boundary)
  applyEvent(root, ev("session.text.delta", { sessionID: "r", delta: "x".repeat(500) }, 7), 7)
  assert.equal(a.report!.length, 300)
  // text.ended may carry the full final text
  applyEvent(root, ev("session.text.ended", { sessionID: "r", text: "Fresh final answer. Extra." }, 8), 8)
  assert.equal(a.report, "Fresh final answer. Extra.")

  // a worker's final reply reaches the feed as one concise report line
  const w = root.agents.get("w1")!
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 9), 9)
  applyEvent(root, ev("session.text.delta", { sessionID: "w1", delta: "Fixed the retry. Also added tests." }, 10), 10)
  assert.equal(w.report, "Fixed the retry. Also added tests.")
  applyEvent(root, ev("session.text.ended", { sessionID: "w1" }, 11), 11)
  assert.equal(root.feed[0].kind, "report")
  assert.equal(root.feed[0].text, "Fixed the retry.")
  assert.equal(root.feed[0].agentName, "@developer-t-1")
})

test("execution succeeded: coordinator is done, worker finishes with its first sentence", () => {
  const root = base()
  addWorker(root, "w1", 2)
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 3), 3)
  applyEvent(root, ev("session.text.delta", { sessionID: "w1", delta: "All tests pass. Branch is ready." }, 4), 4)
  const feedBefore = root.feed.length
  applyEvent(root, ev("session.execution.succeeded", { sessionID: "w1" }, 5), 5)
  const w = root.agents.get("w1")!
  assert.equal(w.state, "idle")
  assert.equal(w.activity, "Finished: All tests pass.")
  assert.equal(w.time.endedAt, 5)
  assert.equal(root.feed.length, feedBefore, "finish is state, not a feed entry")

  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 6), 6)
  applyEvent(root, ev("session.execution.succeeded", { sessionID: "r" }, 7), 7)
  assert.equal(root.agents.get("r")!.state, "done")
  assert.equal(root.feed.length, feedBefore)
})

test("execution failed and interrupted", () => {
  const root = base()
  addWorker(root, "w1", 2)
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 3), 3)
  applyEvent(root, ev("session.execution.failed", { sessionID: "w1", error: { message: "  provider 500\n boom " } }, 4), 4)
  const w = root.agents.get("w1")!
  assert.equal(w.state, "failed")
  assert.equal(w.activity, "Failed: provider 500 boom")
  assert.equal(root.feed[0].kind, "status")
  assert.ok(root.feed[0].text.startsWith("Failed:"))
  assert.equal(root.feed[0].text, "Failed: provider 500 boom")

  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 5), 5)
  applyEvent(root, ev("session.execution.interrupted", { sessionID: "r" }, 6), 6)
  assert.equal(root.agents.get("r")!.state, "idle")
  assert.equal(root.agents.get("r")!.activity, "Stopped")
  assert.equal(root.feed[0].text, "stopped")
})

test("retry scheduled and reasoning only change the activity", () => {
  const root = base()
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  applyEvent(root, ev("session.reasoning.started", { sessionID: "r" }, 3), 3)
  assert.equal(root.agents.get("r")!.activity, "Thinking…")
  const feed = root.feed.length
  applyEvent(root, ev("session.retry.scheduled", { sessionID: "r", attempt: 3 }, 4), 4)
  assert.equal(root.agents.get("r")!.activity, "Retrying (attempt 3)…")
  assert.equal(root.agents.get("r")!.state, "thinking")
  assert.equal(root.feed.length, feed)
  applyEvent(root, ev("session.retry.scheduled", { sessionID: "r" }, 5), 5)
  assert.equal(root.agents.get("r")!.activity, "Retrying (attempt 1)…")
})

test("presence: headline, identical notes ignored, update feed entry, clamped", () => {
  const root = base()
  assert.equal(setPresence(root, "r", "Splitting the fix: tests, session, docs", 10), true)
  assert.deepEqual(root.agents.get("r")!.presence, { text: "Splitting the fix: tests, session, docs", at: 10 })
  assert.equal(root.feed[0].kind, "update")
  assert.equal(root.feed[0].text, "Splitting the fix: tests, session, docs")
  assert.equal(root.feed[0].agentName, "coordinator")
  assert.equal(root.feed[0].role, "coordinator")
  const v = root.version
  assert.equal(setPresence(root, "r", "  Splitting   the fix: tests, session, docs ", 11), false)
  assert.equal(root.version, v)
  assert.equal(setPresence(root, "nope", "x", 12), false)
  assert.equal(setPresence(root, "r", "   ", 13), false)
  assert.equal(setPresence(root, "r", "a".repeat(200), 14), true)
  assert.equal(root.agents.get("r")!.presence!.text.length, 140)
  assert.equal(root.agents.get("r")!.presence!.at, 14)
})

test("worker permission ask waits on the coordinator; reply unblocks and settles", () => {
  const root = base()
  const w = addWorker(root, "w1", 2)
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 3), 3)
  assert.equal(applyEvent(root, ev("permission.asked", { id: "req1", sessionID: "w1", action: "shell", resources: ["npm install"] }, 4), 4), true)
  assert.equal(root.asks.length, 1)
  assert.equal(root.needs.length, 0)
  const ask = root.asks[0]
  assert.equal(ask.id, "perm:req1")
  assert.equal(ask.kind, "permission")
  assert.equal(ask.requestID, "req1")
  assert.equal(ask.sessionID, "w1")
  assert.equal(ask.taskID, "T-1")
  assert.equal(ask.escalated, false)
  assert.ok(ask.title.includes("@developer-t-1"))
  assert.ok(ask.title.includes("npm install"))
  assert.equal(w.state, "blocked")
  assert.equal(w.waitingOn, "coordinator")
  assert.equal(w.activity, "Waiting for the coordinator's approval to run npm install")
  assert.equal(root.agents.get("r")!.pendingAsks, 1)
  // duplicate ask is ignored
  assert.equal(applyEvent(root, ev("permission.asked", { id: "req1", sessionID: "w1", action: "shell", resources: ["npm install"] }, 5), 5), false)
  assert.equal(root.asks.length, 1)
  // escalated asks leave the coordinator's snapshot list
  root.asks[0].escalated = true
  assert.equal(buildSnapshot(root, 6).asks.length, 0)
  root.asks[0].escalated = false

  assert.equal(applyEvent(root, ev("permission.replied", { sessionID: "w1", requestID: "req1" }, 7), 7), true)
  assert.equal(root.asks.length, 0)
  assert.equal(root.agents.get("r")!.pendingAsks, 0)
  assert.equal(w.state, "thinking")
  assert.equal(w.waitingOn, undefined)
  assert.equal(w.activity, "Thinking…")
  // a late reply changes nothing
  assert.equal(applyEvent(root, ev("permission.replied", { sessionID: "w1", requestID: "req1" }, 8), 8), false)
})

test("escalated worker ask: settling removes it and its linked human Need", () => {
  const root = base()
  addWorker(root, "w1", 2)
  applyEvent(root, ev("permission.asked", { id: "req1", sessionID: "w1", action: "shell", resources: ["npm ci"] }, 3), 3)
  addNeed(root, { id: "need:esc:1", kind: "escalation", rootID: "r", sessionID: "r", agentName: "coordinator", title: "Allow install?", requestID: "req1", askID: "perm:req1", createdAt: 4 })
  root.asks[0].escalated = true
  assert.equal(refreshPendingAsks(root), true)
  assert.equal(root.agents.get("r")!.pendingAsks, 0)
  const snap = buildSnapshot(root, 5)
  assert.equal(snap.asks.length, 0)
  assert.equal(snap.needs.length, 1)
  const settled = settleAsk(root, "perm:req1", 6)
  assert.equal(settled?.id, "perm:req1")
  assert.equal(root.asks.length, 0)
  assert.equal(root.needs.length, 0)
  assert.equal(root.agents.get("w1")!.state, "thinking")
  assert.equal(settleAsk(root, "perm:req1", 7), undefined)
})

test("coordinator's own permission ask and form are Needs you; replies clear them", () => {
  const root = base()
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 2), 2)
  assert.equal(applyEvent(root, ev("permission.asked", { id: "req2", sessionID: "r", action: "shell", resources: ["git push origin main"] }, 3), 3), true)
  assert.equal(root.asks.length, 0)
  const need = root.needs[0]
  assert.equal(need.kind, "permission")
  assert.equal(need.requestID, "req2")
  assert.equal(need.sessionID, "r")
  assert.ok(need.title.includes("git push origin main"))
  assert.equal(root.agents.get("r")!.state, "blocked")
  assert.equal(root.agents.get("r")!.waitingOn, "user")
  assert.equal(root.agents.get("r")!.activity, "Waiting for your approval to run git push origin main")
  assert.equal(applyEvent(root, ev("permission.replied", { sessionID: "r", requestID: "req2" }, 4), 4), true)
  assert.equal(root.needs.length, 0)
  assert.equal(root.agents.get("r")!.state, "thinking")
  assert.equal(root.agents.get("r")!.waitingOn, undefined)
  assert.equal(applyEvent(root, ev("permission.replied", { sessionID: "r", requestID: "req2" }, 5), 5), false)

  assert.equal(applyEvent(root, ev("form.created", { sessionID: "r", id: "frm1", title: "Which env?", fields: [{ key: "env", title: "Environment" }] }, 6), 6), true)
  assert.equal(root.needs.length, 1)
  assert.equal(root.needs[0].kind, "question")
  assert.equal(root.needs[0].id, "need:form:frm1")
  assert.ok(root.needs[0].title.includes("Which env?"))
  assert.equal(root.agents.get("r")!.state, "blocked")
  assert.equal(root.agents.get("r")!.waitingOn, "user")
  assert.equal(root.agents.get("r")!.activity, "Asking you: Which env?")
  assert.equal(applyEvent(root, ev("form.replied", { sessionID: "r", id: "frm1", answer: { env: "staging" } }, 7), 7), true)
  assert.equal(root.needs.length, 0)
  assert.equal(root.agents.get("r")!.state, "thinking")
  assert.equal(applyEvent(root, ev("form.replied", { sessionID: "r", id: "frm1", answer: { env: "staging" } }, 8), 8), false)
})

test("worker form asks go to the coordinator; reply and cancel settle them", () => {
  const root = base()
  const w = addWorker(root, "w1", 2)
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 3), 3)
  assert.equal(applyEvent(root, ev("form.created", { sessionID: "w1", id: "frm2", title: "Use staging or prod?", fields: [{ key: "env", title: "Env" }] }, 4), 4), true)
  assert.equal(root.asks.length, 1)
  assert.equal(root.needs.length, 0)
  const ask = root.asks[0]
  assert.equal(ask.id, "form:frm2")
  assert.equal(ask.kind, "question")
  assert.equal(ask.formID, "frm2")
  assert.ok(ask.title.includes("@developer-t-1"))
  assert.ok(ask.title.includes("Use staging or prod?"))
  assert.equal(w.state, "blocked")
  assert.equal(w.waitingOn, "coordinator")
  assert.equal(w.activity, "Asking the coordinator: Use staging or prod?")
  assert.equal(root.agents.get("r")!.pendingAsks, 1)
  assert.equal(applyEvent(root, ev("form.replied", { sessionID: "w1", id: "frm2", answer: { env: "staging" } }, 5), 5), true)
  assert.equal(root.asks.length, 0)
  assert.equal(root.needs.length, 0)
  assert.equal(root.agents.get("w1")!.state, "thinking")
  assert.equal(root.agents.get("r")!.pendingAsks, 0)

  applyEvent(root, ev("form.created", { sessionID: "w1", id: "frm3", title: "Another?" }, 6), 6)
  assert.equal(root.asks.length, 1)
  assert.equal(applyEvent(root, ev("form.cancelled", { sessionID: "w1", id: "frm3" }, 7), 7), true)
  assert.equal(root.asks.length, 0)
  assert.equal(root.agents.get("w1")!.state, "thinking")
})

test("mutators: addAsk, settleAsk, addNeed, removeNeed, applyTask bump the version only on change", () => {
  const root = base()
  let v = root.version
  const ask: PendingAsk = { id: "perm:x", kind: "permission", rootID: "r", sessionID: "w1", agentName: "@w1", title: "t", requestID: "x", escalated: false, createdAt: 10 }
  addAsk(root, ask)
  assert.equal(root.version, v + 1)
  v = root.version
  addAsk(root, { ...ask })
  assert.equal(root.version, v)
  assert.equal(root.asks.length, 1)
  addAsk(root, { ...ask, id: "perm:y", requestID: "y", escalated: true })
  assert.equal(root.agents.get("r")!.pendingAsks, 1)
  assert.equal(settleAsk(root, "perm:none", 11), undefined)
  assert.equal(root.version, v + 1) // only the escalated addAsk bumped
  v = root.version
  assert.equal(settleAsk(root, "perm:x", 12)?.id, "perm:x")
  assert.equal(root.version, v + 1)
  assert.equal(root.agents.get("r")!.pendingAsks, 0)

  v = root.version
  const need: Need = { id: "need:1", kind: "config", rootID: "r", sessionID: "r", agentName: "coordinator", title: "crew.json is invalid", createdAt: 13 }
  addNeed(root, need)
  assert.equal(root.version, v + 1)
  v = root.version
  addNeed(root, { ...need })
  assert.equal(root.version, v)
  removeNeed(root, "need:none")
  assert.equal(root.version, v)
  removeNeed(root, "need:1")
  assert.equal(root.version, v + 1)
  assert.equal(root.needs.length, 0)

  const task: CrewTask = {
    id: "T-1", rootID: "r", title: "fix retry", brief: "b", files: ["a.ts"], stage: "building", health: "ok", attempt: 1, attempts: [], time: { createdAt: 14, updatedAt: 14 },
  }
  v = root.version
  applyTask(root, task)
  assert.equal(root.version, v + 1)
  assert.equal(root.tasks.length, 1)
  applyTask(root, { ...task, stage: "reviewing" })
  assert.equal(root.tasks.length, 1)
  assert.equal(root.tasks[0].stage, "reviewing")
  assert.equal(root.version, v + 2)
})

test("buildSnapshot clones deeply, totals from agents, and caps the feed at 200", () => {
  const root = base()
  addWorker(root, "w1", 2)
  addWorker(root, "w2", 3)
  applyEvent(root, ev("session.execution.started", { sessionID: "r" }, 4), 4)
  applyEvent(root, ev("tool.before", { sessionID: "r", callID: "c1", tool: "read", input: { path: "src/a.ts" } }, 5), 5)
  applyEvent(root, ev("session.execution.started", { sessionID: "w1" }, 6), 6)
  applyEvent(root, ev("session.execution.started", { sessionID: "w2" }, 6), 6)
  applyEvent(root, ev("permission.asked", { id: "q1", sessionID: "w2", action: "shell", resources: ["rm -rf dist"] }, 7), 7)
  const snap = buildSnapshot(root, 8)
  assert.deepEqual(snap.totals, { working: 2, waiting: 0, blocked: 1, done: 0, failed: 0 })
  assert.equal(snap.rootID, "r")
  assert.equal(snap.title, "auth refactor")
  assert.equal(snap.directory, "D:/p")
  assert.equal(snap.generatedAt, 8)
  assert.equal(snap.version, root.version)
  assert.equal(snap.models.developer.source, "coordinator")
  assert.equal(snap.models.developer.model, null)

  // deep-copy isolation
  snap.agents[0].files.push("hack.ts")
  snap.feed[0].text = "changed"
  assert.ok(!root.agents.get("r")!.files.includes("hack.ts"))
  assert.notEqual(root.feed[0].text, "changed")

  const task: CrewTask = {
    id: "T-1", rootID: "r", title: "t", brief: "b", files: ["a.ts"], stage: "building", health: "ok", attempt: 1,
    qa: { status: "pending", commands: [{ command: "npm test", exitCode: 0, outputTail: "ok" }], notes: "" },
    attempts: [{ attempt: 0, failure: "x", at: 1 }],
    time: { createdAt: 1, updatedAt: 1 },
  }
  applyTask(root, task)
  const snap2 = buildSnapshot(root, 9)
  snap2.tasks[0].files.push("b.ts")
  snap2.tasks[0].qa!.commands[0].command = "hacked"
  snap2.tasks[0].attempts.push({ attempt: 9, failure: "y", at: 2 })
  assert.deepEqual(root.tasks[0].files, ["a.ts"])
  assert.equal(root.tasks[0].qa!.commands[0].command, "npm test")
  assert.equal(root.tasks[0].attempts.length, 1)

  for (let i = 0; i < 205; i++) setPresence(root, "r", `note ${i}`, 100 + i)
  assert.equal(root.feed.length, 200)
  const snap3 = buildSnapshot(root, 400)
  assert.equal(snap3.feed.length, 200)
  assert.equal(snap3.feed[0].text, "note 204")
  assert.equal(snap3.feed[199].text, "note 5")
})
