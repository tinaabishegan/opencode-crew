import { test } from "node:test"
import assert from "node:assert/strict"
import {
  MODEL_INHERIT,
  MODEL_ROLES,
  buildTree,
  cycleNeedSession,
  filterAgents,
  formatElapsed,
  modelLabel,
  modelSelectOptions,
  modelSelectValue,
  modelSourceLabel,
  moveSelection,
  navRows,
  needsCount,
  pipelineColumns,
  setModelPayload,
  summary,
  visibleRows,
  withoutHiddenNeeds,
} from "../../gui/lib/selectors.ts"
import type { AgentNode, CrewSnapshot, CrewTask, Need } from "../../gui/lib/types.ts"

let seq = 0
function agent(over: Partial<AgentNode> & { sessionID: string; name: string }): AgentNode {
  seq += 1
  return {
    parentID: "root",
    rootID: "root",
    crew: false,
    role: "subagent",
    agent: "general",
    state: "idle",
    activity: "Idle",
    time: { startedAt: 100 + seq, updatedAt: 100 + seq },
    files: [],
    ...over,
  }
}

function task(over: Partial<CrewTask> & { id: string }): CrewTask {
  return {
    rootID: "root",
    title: `Task ${over.id}`,
    brief: "brief",
    files: [],
    stage: "building",
    health: "ok",
    attempt: 1,
    attempts: [],
    time: { createdAt: 1, updatedAt: 1 },
    ...over,
  }
}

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

test("buildTree is pre-order with depth and children sorted by startedAt then name", () => {
  const root = agent({ sessionID: "root", name: "coordinator", role: "coordinator", parentID: "root", time: { startedAt: 1, updatedAt: 1 } })
  const b = agent({ sessionID: "b", name: "@beta", parentID: "root", role: "developer", time: { startedAt: 20, updatedAt: 20 } })
  const a = agent({ sessionID: "a", name: "@alpha", parentID: "root", role: "developer", time: { startedAt: 10, updatedAt: 10 } })
  const a2 = agent({ sessionID: "a2", name: "@alpine", parentID: "root", role: "developer", time: { startedAt: 10, updatedAt: 10 } })
  const bchild = agent({ sessionID: "bchild", name: "@child", parentID: "b", role: "subagent", time: { startedAt: 30, updatedAt: 30 } })
  // deliberately shuffled input
  const rows = buildTree([bchild, b, a2, root, a])
  assert.deepEqual(
    rows.map((r) => [r.agent.sessionID, r.depth, r.hasChildren]),
    [
      ["root", 0, true],
      ["a", 1, false],
      ["a2", 1, false],
      ["b", 1, true],
      ["bchild", 2, false],
    ],
  )
})

test("buildTree treats orphans as top-level and never loops on cycles", () => {
  const orphan = agent({ sessionID: "o", name: "@orphan", parentID: "missing" })
  const x = agent({ sessionID: "x", name: "@x", parentID: "y" })
  const y = agent({ sessionID: "y", name: "@y", parentID: "x" })
  const rows = buildTree([orphan, x, y])
  assert.ok(rows.some((r) => r.agent.sessionID === "o" && r.depth === 0))
  assert.equal(rows.length, 3)
})

test("visibleRows hides children of a collapsed node but keeps the node", () => {
  const root = agent({ sessionID: "root", name: "coordinator", role: "coordinator", parentID: "root" })
  const b = agent({ sessionID: "b", name: "@beta", parentID: "root" })
  const bchild = agent({ sessionID: "bchild", name: "@child", parentID: "b" })
  const c = agent({ sessionID: "c", name: "@gamma", parentID: "root" })
  const agents = [root, b, bchild, c]
  assert.equal(visibleRows(agents, []).length, 4)
  assert.deepEqual(
    visibleRows(agents, ["b"]).map((r) => r.agent.sessionID),
    ["root", "b", "c"],
  )
  assert.deepEqual(
    visibleRows(agents, ["root"]).map((r) => r.agent.sessionID),
    ["root"],
  )
})

test("needsCount and summary reflect human-facing needs, working and done agents", () => {
  const s = snap({
    needs: [
      {
        id: "need:1",
        kind: "permission",
        rootID: "root",
        sessionID: "root",
        agentName: "coordinator",
        title: "Approve shell",
        createdAt: 1,
      },
    ],
    totals: { working: 3, waiting: 1, blocked: 1, done: 1, failed: 0 },
  })
  assert.equal(needsCount(s), 1)
  assert.deepEqual(summary(s), { working: 3, done: 1, needs: 1 })
  assert.equal(needsCount(snap()), 0)
  assert.deepEqual(summary(snap()), { working: 0, done: 0, needs: 0 })
})

test("formatElapsed shows m:ss under an hour and h:mm:ss above", () => {
  assert.equal(formatElapsed(0), "0:00")
  assert.equal(formatElapsed(-5000), "0:00")
  assert.equal(formatElapsed(42_000), "0:42")
  assert.equal(formatElapsed(725_000), "12:05")
  assert.equal(formatElapsed(3_723_000), "1:02:03")
})

test("filterAgents: needs keeps only agents blocked on the human, never coordinator waits", () => {
  const rows = buildTree([
    agent({ sessionID: "user_wait", name: "@needs_human", state: "blocked", waitingOn: "user" }),
    agent({ sessionID: "coord_wait", name: "@needs_coord", state: "blocked", waitingOn: "coordinator" }),
    agent({ sessionID: "worker", name: "@worker", state: "tool" }),
    agent({ sessionID: "done", name: "@done", state: "done" }),
  ])
  assert.deepEqual(
    filterAgents(rows, "needs", "").map((r) => r.agent.sessionID),
    ["user_wait"],
  )
  assert.deepEqual(
    filterAgents(rows, "working", "").map((r) => r.agent.sessionID),
    ["worker"],
  )
  assert.deepEqual(
    filterAgents(rows, "done", "").map((r) => r.agent.sessionID),
    ["done"],
  )
  assert.equal(filterAgents(rows, "all", "").length, 4)
})

test("filterAgents query matches name, role, worktree branch and task title (case-insensitive)", () => {
  const rows = buildTree([
    agent({ sessionID: "1", name: "@api-tests", role: "developer", worktree: { name: "T-3", branch: "crew/T-3-retry", directory: "D:/wt" } }),
    agent({ sessionID: "2", name: "@docs", role: "researcher", taskID: "T-4" }),
    agent({ sessionID: "3", name: "@qa", role: "qa", state: "done" }),
  ])
  const tasks = [task({ id: "T-4", title: "Write auth docs" })]
  assert.deepEqual(filterAgents(rows, "all", "API-TEST").map((r) => r.agent.sessionID), ["1"])
  assert.deepEqual(filterAgents(rows, "all", "crew/t-3").map((r) => r.agent.sessionID), ["1"])
  assert.deepEqual(filterAgents(rows, "all", "researcher").map((r) => r.agent.sessionID), ["2"])
  assert.deepEqual(filterAgents(rows, "all", "auth docs", tasks).map((r) => r.agent.sessionID), ["2"])
  assert.deepEqual(filterAgents(rows, "all", "  ").length, 3)
  // filter + query combine
  assert.equal(filterAgents(rows, "done", "api").length, 0)
  assert.deepEqual(filterAgents(rows, "done", "nobody"), [])
})

test("navRows is the visible, filtered tree in display order; moveSelection steps and clamps", () => {
  const root = agent({ sessionID: "root", name: "coordinator", role: "coordinator", parentID: "root", state: "tool" })
  const b = agent({ sessionID: "b", name: "@beta", parentID: "root", state: "tool" })
  const bchild = agent({ sessionID: "bchild", name: "@child", parentID: "b", state: "done" })
  const c = agent({ sessionID: "c", name: "@gamma", parentID: "root", state: "done" })
  const s = snap({ agents: [root, b, bchild, c] })

  assert.deepEqual(navRows(s, [], "all", "").map((r) => r.agent.sessionID), ["root", "b", "bchild", "c"])
  // collapsed parents hide children, like the tree
  assert.deepEqual(navRows(s, ["b"], "all", "").map((r) => r.agent.sessionID), ["root", "b", "c"])
  // filter + query combine
  assert.deepEqual(navRows(s, [], "working", "").map((r) => r.agent.sessionID), ["root", "b"])
  assert.deepEqual(navRows(s, [], "all", "gamma").map((r) => r.agent.sessionID), ["c"])

  const rows = navRows(s, [], "all", "")
  assert.equal(moveSelection(rows, null, 1), "root")
  assert.equal(moveSelection(rows, null, -1), "c")
  assert.equal(moveSelection(rows, "root", 1), "b")
  assert.equal(moveSelection(rows, "b", 1), "bchild")
  assert.equal(moveSelection(rows, "c", 1), "c") // clamps at the end
  assert.equal(moveSelection(rows, "root", -1), "root") // clamps at the start
  assert.equal(moveSelection(rows, "bchild", -1), "b")
  // selection vanished from the filtered rows: jump to an end
  assert.equal(moveSelection(rows, "ghost", 1), "root")
  assert.equal(moveSelection(rows, "ghost", -1), "c")
  assert.equal(moveSelection([], null, 1), null)
})

function need(id: string, sessionID: string, over: Partial<Need> = {}): Need {
  return { id, kind: "question", rootID: "root", sessionID, agentName: "@x", title: "t", createdAt: 1, ...over }
}

test("cycleNeedSession steps through unique need sessions and wraps", () => {
  const needs = [need("n1", "root"), need("n2", "w1"), need("n3", "root")]
  assert.equal(cycleNeedSession([], "root", 1), null)
  assert.equal(cycleNeedSession(needs, null, 1), "root")
  assert.equal(cycleNeedSession(needs, null, -1), "w1")
  assert.equal(cycleNeedSession(needs, "root", 1), "w1")
  assert.equal(cycleNeedSession(needs, "w1", 1), "root")
  assert.equal(cycleNeedSession(needs, "root", -1), "w1")
  // selection is not a need -> jump to the first / last need session
  assert.equal(cycleNeedSession(needs, "other", 1), "root")
  assert.equal(cycleNeedSession(needs, "other", -1), "w1")
})

test("withoutHiddenNeeds masks optimistically answered items and returns the same snapshot otherwise", () => {
  const s = snap({ needs: [need("n1", "root"), need("n2", "w1")] })
  assert.equal(withoutHiddenNeeds(s, new Set()), s)
  assert.equal(withoutHiddenNeeds(s, new Set(["nope"])), s)
  const masked = withoutHiddenNeeds(s, new Set(["n1"]))
  assert.deepEqual(masked.needs.map((n) => n.id), ["n2"])
  assert.equal(s.needs.length, 2, "the source snapshot is not mutated")
})

test("pipelineColumns always returns the five columns in order", () => {
  const cols = pipelineColumns([])
  assert.deepEqual(
    cols.map((c) => c.stage),
    ["plan", "build", "review", "merge", "qa"],
  )
  assert.ok(cols.every((c) => c.chips.length === 0))
})

test("pipelineColumns: building task shows in Plan, Build and as a locked non-clickable Merge chip", () => {
  const cols = pipelineColumns([task({ id: "T-3", title: "fix retry", stage: "building", workerSessionID: "w3" })])
  const by = Object.fromEntries(cols.map((c) => [c.stage, c.chips]))
  assert.deepEqual(by.plan, [{ taskID: "T-3", title: "fix retry", marker: "✓", workerSessionID: "w3", clickable: true }])
  assert.deepEqual(by.build, [{ taskID: "T-3", title: "fix retry", marker: "●", workerSessionID: "w3", clickable: true }])
  assert.equal(by.review.length, 0)
  assert.deepEqual(by.merge, [{ taskID: "T-3", title: "fix retry", marker: "🔒", workerSessionID: "w3", clickable: false }])
  assert.equal(by.qa.length, 0)
})

test("pipelineColumns: reviewing is a 🔒 chip in Review, review_passed turns Review ✓ and unlocks Merge", () => {
  const reviewing = Object.fromEntries(
    pipelineColumns([task({ id: "T-2", stage: "reviewing", workerSessionID: "w2" })]).map((c) => [c.stage, c.chips]),
  )
  assert.deepEqual(reviewing.review.map((c) => [c.taskID, c.marker, c.clickable]), [["T-2", "🔒", true]])
  assert.equal(reviewing.merge[0].clickable, false)
  assert.equal(reviewing.merge[0].marker, "🔒")

  const passed = Object.fromEntries(
    pipelineColumns([task({ id: "T-2", stage: "review_passed", workerSessionID: "w2" })]).map((c) => [c.stage, c.chips]),
  )
  assert.deepEqual(passed.review.map((c) => [c.taskID, c.marker]), [["T-2", "✓"]])
  assert.deepEqual(passed.merge.map((c) => [c.taskID, c.marker, c.clickable]), [["T-2", "○", true]])
})

test("pipelineColumns: merging in Merge, qa_running and done in QA", () => {
  const cols = pipelineColumns([
    task({ id: "T-5", stage: "merging", workerSessionID: "w5" }),
    task({ id: "T-6", stage: "qa_running", workerSessionID: "w6" }),
    task({ id: "T-7", stage: "done", workerSessionID: "w7" }),
  ])
  const by = Object.fromEntries(cols.map((c) => [c.stage, c.chips]))
  assert.deepEqual(by.merge.map((c) => [c.taskID, c.marker, c.clickable]), [["T-5", "●", true]])
  assert.deepEqual(by.qa.map((c) => [c.taskID, c.marker, c.clickable]), [
    ["T-6", "●", true],
    ["T-7", "✓", true],
  ])
})

test("pipelineColumns: stalled shows ⚠, failed shows ✕ on the stage it failed at, abandoned is omitted", () => {
  const cols = pipelineColumns([
    task({ id: "T-8", stage: "building", health: "stalled", stalledReason: "worker session missing", workerSessionID: "w8" }),
    task({
      id: "T-9",
      stage: "failed",
      workerSessionID: "w9",
      review: { verdict: "fail", notes: "n", round: 1 },
    }),
    task({
      id: "T-10",
      stage: "failed",
      workerSessionID: "w10",
      qa: { status: "failed", commands: [], notes: "e2e failed" },
    }),
    task({ id: "T-11", stage: "failed", workerSessionID: "w11" }),
    task({ id: "T-12", stage: "abandoned", workerSessionID: "w12" }),
  ])
  const by = Object.fromEntries(cols.map((c) => [c.stage, c.chips]))
  const allIds = cols.flatMap((c) => c.chips.map((chip) => chip.taskID))
  assert.ok(!allIds.includes("T-12"))
  assert.deepEqual(by.plan.map((c) => [c.taskID, c.marker]).filter(([id]) => id === "T-8"), [["T-8", "⚠"]])
  assert.deepEqual(by.build.filter((c) => c.taskID === "T-8").map((c) => c.marker), ["⚠"])
  assert.deepEqual(by.build.filter((c) => c.taskID === "T-9"), [])
  assert.deepEqual(by.review.filter((c) => c.taskID === "T-9").map((c) => c.marker), ["✕"])
  assert.deepEqual(by.qa.filter((c) => c.taskID === "T-10").map((c) => c.marker), ["✕"])
  assert.deepEqual(by.build.filter((c) => c.taskID === "T-11").map((c) => c.marker), ["✕"])
  // chips without a worker are not clickable
  const noWorker = Object.fromEntries(
    pipelineColumns([task({ id: "T-13", stage: "building" })]).map((c) => [c.stage, c.chips]),
  )
  assert.equal(noWorker.build[0].clickable, false)
  assert.equal("workerSessionID" in noWorker.build[0], false)
})

test("MODEL_ROLES lists every role in display order including devops", () => {
  assert.deepEqual(MODEL_ROLES, ["researcher", "developer", "devops", "reviewer", "qa"])
})

test("model helpers label effective models, sources, select options and the set_model payload", () => {
  assert.equal(modelLabel({ model: "go/deepseek-v4.1-flash", source: "session" }), "deepseek-v4.1-flash")
  assert.equal(modelLabel({ model: null, source: "coordinator" }), "coordinator's model")
  assert.equal(modelSourceLabel("session"), "from session")
  assert.equal(modelSourceLabel("project"), "from project")
  assert.equal(modelSourceLabel("default"), "from project")
  assert.equal(modelSourceLabel("coordinator"), "inherited")

  const fromSession = { model: "go/a", source: "session" as const }
  const inherited = { model: null, source: "coordinator" as const }
  assert.equal(modelSelectValue(fromSession), "go/a")
  assert.equal(modelSelectValue(inherited), MODEL_INHERIT)

  const opts = modelSelectOptions(["go/a", "go/b", "go/a"], inherited)
  assert.deepEqual(opts.map((o) => o.value), [MODEL_INHERIT, "go/a", "go/b"])
  const stale = modelSelectOptions(["go/other"], { model: "go/gone", source: "session" })
  assert.deepEqual(stale.map((o) => o.value), [MODEL_INHERIT, "go/gone", "go/other"])

  assert.deepEqual(setModelPayload("qa", "go/a"), { role: "qa", model: "go/a" })
  assert.deepEqual(setModelPayload("all", MODEL_INHERIT), { role: "all", model: "inherit" })
})
