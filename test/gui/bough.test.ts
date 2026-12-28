import { test } from "node:test"
import assert from "node:assert/strict"
import {
  BOUGH_HEADER_HEIGHT,
  BOUGH_RAIL_WIDTH,
  agentTone,
  boughColumns,
  boughLayout,
  descendantCounts,
  nodeLines,
  nodeRadius,
  pendingDecisionsLabel,
  railWidth,
  taskProgress,
  treeWidth,
  type BoughLayoutNodeInput,
} from "../../gui/lib/bough.ts"
import { buildTree, filterAgents, visibleRows } from "../../gui/lib/selectors.ts"
import type { AgentNode, CrewSnapshot, CrewTask } from "../../gui/lib/types.ts"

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
    time: { startedAt: 100 + seq, updatedAt: 100 + seq },
    files: [],
    ...over,
  }
}

function root(over: Partial<AgentNode> = {}): AgentNode {
  return agent({
    sessionID: "root",
    parentID: "root",
    role: "coordinator",
    name: "coordinator",
    agent: "build",
    ...over,
  })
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

function snap(agents: AgentNode[], tasks: CrewTask[] = []): CrewSnapshot {
  const counts = { working: 0, waiting: 0, blocked: 0, done: 0, failed: 0 }
  if (agents.length === 0) agents = [root()]
  return {
    rootID: "root",
    title: "Acceptance run",
    directory: "D:/proj",
    version: 1,
    generatedAt: 1,
    agents,
    tasks,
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
    totals: counts,
  }
}

function rowsOf(s: CrewSnapshot, query = "", filter: "all" | "working" | "needs" | "done" = "all") {
  return filterAgents(visibleRows(s.agents, []), filter, query, s.tasks)
}

test("rail and tree split responsively around the 308 px rail", () => {
  assert.equal(BOUGH_RAIL_WIDTH, 308)
  assert.equal(BOUGH_HEADER_HEIGHT, 58)
  assert.equal(railWidth(960), 308)
  assert.equal(railWidth(1200), 308)
  assert.equal(railWidth(700), 252)
  assert.equal(railWidth(500), 220)
  assert.equal(treeWidth(960), 652)
  assert.equal(treeWidth(1200), 892)
  assert.equal(treeWidth(700), 448)
})

test("agent tones and radii follow the mockup's four visual states", () => {
  assert.equal(agentTone("blocked", "coordinator"), "blocked")
  assert.equal(agentTone("blocked", "user"), "blocked")
  assert.equal(agentTone("thinking"), "working")
  assert.equal(agentTone("tool"), "working")
  assert.equal(agentTone("waiting"), "working")
  assert.equal(agentTone("done"), "done")
  assert.equal(agentTone("failed"), "failed")
  assert.equal(agentTone("idle"), "idle")
  assert.equal(nodeRadius("blocked"), 26)
  assert.equal(nodeRadius("working"), 24)
  assert.equal(nodeRadius("done"), 21)
  assert.equal(nodeRadius("failed"), 22)
  assert.equal(nodeRadius("idle"), 19)
})

test("node lines only add sublines for blocked and active agents", () => {
  const blockedPerm = agent({
    sessionID: "w1",
    name: "slow-check",
    state: "blocked",
    waitingOn: "coordinator",
    activity: "Waiting for the coordinator's approval to edit src/a.ts",
  })
  assert.deepEqual(nodeLines(blockedPerm), {
    wait: "Waiting on coordinator",
    detail: "approval to edit src/a.ts",
  })

  const blockedAsk = agent({
    sessionID: "w2",
    name: "worker-2",
    state: "blocked",
    waitingOn: "coordinator",
    activity: "Asking the coordinator: Should we include a changelog?",
  })
  assert.deepEqual(nodeLines(blockedAsk), {
    wait: "Waiting on coordinator",
    detail: "Should we include a changelog?",
  })

  const blockedWithPrefix = agent({
    sessionID: "w3",
    name: "@slow-check",
    state: "blocked",
    waitingOn: "coordinator",
    activity: "Waiting for the coordinator: @slow-check asks: Which fixture?",
  })
  assert.deepEqual(nodeLines(blockedWithPrefix), {
    wait: "Waiting on coordinator",
    detail: "Which fixture?",
  })

  const blockedUser = agent({
    sessionID: "w4",
    name: "runner",
    state: "blocked",
    waitingOn: "user",
    activity: "Waiting for your approval to run rm -rf tmp",
  })
  assert.deepEqual(nodeLines(blockedUser), { wait: "Needs you", detail: "approval to run rm -rf tmp" })

  const blockedOnCoordinator = agent({
    sessionID: "w4b",
    name: "@slow-check",
    state: "blocked",
    waitingOn: "coordinator",
    activity: "Waiting on coordinator: Should we include a changelog?",
  })
  assert.deepEqual(nodeLines(blockedOnCoordinator), {
    wait: "Waiting on coordinator",
    detail: "Should we include a changelog?",
  })

  const askingUser = agent({
    sessionID: "w4c",
    name: "coordinator",
    state: "blocked",
    waitingOn: "user",
    activity: "Asking you: Release the acceptance fixture?",
  })
  assert.deepEqual(nodeLines(askingUser), { wait: "Needs you", detail: "Release the acceptance fixture?" })

  const thinking = agent({ sessionID: "w5", name: "reviewer", state: "tool", activity: "Thinking." })
  assert.deepEqual(nodeLines(thinking), { sub: "Thinking" })

  const tool = agent({ sessionID: "w6", name: "reviewer", state: "tool", activity: "Checking release notes" })
  assert.deepEqual(nodeLines(tool), { sub: "Checking release notes" })

  const waiting = agent({ sessionID: "w7", name: "waiter", state: "waiting", activity: "Waiting for subagent" })
  assert.deepEqual(nodeLines(waiting), { sub: "Waiting for subagent" })

  for (const state of ["idle", "done", "failed"] as const) {
    assert.deepEqual(
      nodeLines(agent({ sessionID: `x-${state}`, name: "x", state, activity: "Finished T-1 · Say hello crew" })),
      {},
    )
  }
})

test("descendantCounts counts every hidden agent under each node, safely with cycles", () => {
  const agents = [
    root(),
    agent({ sessionID: "a", name: "a", parentID: "root" }),
    agent({ sessionID: "b", name: "b", parentID: "root" }),
    agent({ sessionID: "c", name: "c", parentID: "a" }),
    agent({ sessionID: "d", name: "d", parentID: "c" }),
  ]
  const counts = descendantCounts(agents)
  assert.equal(counts.get("root"), 4)
  assert.equal(counts.get("a"), 2)
  assert.equal(counts.get("c"), 1)
  assert.equal(counts.get("b"), 0)
  assert.equal(counts.get("d"), 0)
})

test("boughColumns puts the hub at the crown and splits top-level agents across two spines", () => {
  const agents = [
    root({ pendingAsks: 1 }),
    agent({ sessionID: "w1", name: "slow-check" }),
    agent({ sessionID: "w2", name: "review-t-2" }),
    agent({ sessionID: "w3", name: "long-worker" }),
    agent({ sessionID: "w4", name: "gate-check" }),
    agent({ sessionID: "w5", name: "qa-t-1" }),
    agent({ sessionID: "w6", name: "review-t-3" }),
  ]
  const s = snap(agents)
  const cols = boughColumns(s, rowsOf(s), [])
  assert.equal(cols.hub?.agent.sessionID, "root")
  assert.equal(cols.hub?.pendingAsks, 1)
  assert.equal(cols.hub?.hasChildren, true)
  assert.deepEqual(cols.left.map((n) => n.agent.sessionID), ["w1", "w3", "w5"])
  assert.deepEqual(cols.right.map((n) => n.agent.sessionID), ["w2", "w4", "w6"])
  assert.equal(cols.total, 6)
  for (const n of [...cols.left, ...cols.right]) assert.equal(n.level, 0)
})

test("boughColumns keeps descendants on their ancestor's side, indented by visible level", () => {
  const agents = [
    root(),
    agent({ sessionID: "w1", name: "dev-1" }),
    agent({ sessionID: "sub1", name: "native-child", role: "subagent", parentID: "w1" }),
    agent({ sessionID: "sub2", name: "grandchild", role: "subagent", parentID: "sub1" }),
    agent({ sessionID: "w2", name: "dev-2" }),
    agent({ sessionID: "w3", name: "dev-3" }),
  ]
  const s = snap(agents)
  const cols = boughColumns(s, rowsOf(s), [])
  assert.deepEqual(cols.left.map((n) => [n.agent.sessionID, n.level]), [["w1", 0], ["sub1", 1], ["sub2", 2], ["w3", 0]])
  assert.deepEqual(cols.right.map((n) => [n.agent.sessionID, n.level]), [["w2", 0]])
})

test("boughColumns keeps the hub when filtering and re-roots orphaned search matches", () => {
  const agents = [
    root(),
    agent({ sessionID: "w1", name: "alpha", state: "tool" }),
    agent({ sessionID: "sub1", name: "needle", role: "subagent", parentID: "w1", state: "tool" }),
  ]
  const s = snap(agents)
  // query only matches the child: its parent is filtered out, so it alternates as top level
  const rows = rowsOf(s, "needle")
  assert.deepEqual(rows.map((r) => r.agent.sessionID), ["sub1"])
  const cols = boughColumns(s, rows, [])
  assert.equal(cols.hub?.agent.sessionID, "root")
  assert.deepEqual(cols.left.map((n) => [n.agent.sessionID, n.level]), [["sub1", 0]])
  assert.equal(cols.right.length, 0)
  assert.equal(cols.total, 1)
})

test("boughColumns reports collapse state and hidden descendant counts", () => {
  const agents = [
    root(),
    agent({ sessionID: "w1", name: "dev-1" }),
    agent({ sessionID: "sub1", name: "child", parentID: "w1" }),
    agent({ sessionID: "sub2", name: "grandchild", parentID: "sub1" }),
  ]
  const s = snap(agents)
  const rows = filterAgents(visibleRows(s.agents, ["w1"]), "all", "", s.tasks)
  const cols = boughColumns(s, rows, ["w1"])
  assert.deepEqual(cols.left.map((n) => n.agent.sessionID), ["w1"])
  const w1 = cols.left[0]
  assert.equal(w1.hasChildren, true)
  assert.equal(w1.collapsed, true)
  assert.equal(w1.descendants, 2)

  const expanded = boughColumns(s, rowsOf(s), [])
  assert.equal(expanded.hub?.collapsed, false)
  const hub = boughColumns(s, filterAgents(visibleRows(s.agents, ["root"]), "all", "", s.tasks), ["root"])
  assert.equal(hub.hub?.collapsed, true)
  assert.equal(hub.hub?.descendants, 3)
})

test("boughLayout matches the 960×764 Bough board geometry at 652×706", () => {
  const left: BoughLayoutNodeInput[] = [
    { sessionID: "l1", tone: "blocked", level: 0 },
    { sessionID: "l2", tone: "done", level: 0 },
    { sessionID: "l3", tone: "idle", level: 0 },
  ]
  const right: BoughLayoutNodeInput[] = [
    { sessionID: "r1", tone: "working", level: 0 },
    { sessionID: "r2", tone: "done", level: 0 },
    { sessionID: "r3", tone: "idle", level: 0 },
  ]
  const layout = boughLayout({ width: 652, height: 706, hasHub: true, left, right, selectedId: null })
  assert.deepEqual(layout.hub, { x: 326, y: 88, r: 36 })
  assert.equal(layout.forkY, 160)
  assert.equal(layout.leftX, 128)
  assert.equal(layout.rightX, 524)
  assert.equal(layout.height, 706)
  assert.equal(layout.trunk, "M326 124 V160")

  const byId = new Map(layout.placements.map((p) => [p.sessionID, p]))
  assert.deepEqual(
    ["l1", "l2", "l3", "r1", "r2", "r3"].map((id) => {
      const p = byId.get(id)!
      return [p.side, p.x, p.y, p.r]
    }),
    [
      ["left", 128, 266, 26],
      ["left", 128, 414, 21],
      ["left", 128, 562, 19],
      ["right", 524, 266, 24],
      ["right", 524, 414, 21],
      ["right", 524, 562, 19],
    ],
  )
  // blocked branch wins on the left, working branch on the right
  const leftBranch = layout.branches.find((b) => b.side === "left")!
  const rightBranch = layout.branches.find((b) => b.side === "right")!
  assert.equal(leftBranch.tone, "blocked")
  assert.equal(rightBranch.tone, "working")
  assert.equal(leftBranch.d, "M326 160 C326 194 128 168 128 226 V266")
  assert.equal(rightBranch.d, "M326 160 C326 194 524 168 524 226 V266")
  assert.deepEqual(layout.spines.map((s) => s.d).sort(), ["M128 266 V562", "M524 266 V562"])
  assert.deepEqual(layout.halos, [])
})

test("boughLayout tones idle sides neutral and marks the selected halo", () => {
  const layout = boughLayout({
    width: 652,
    height: 706,
    hasHub: true,
    left: [{ sessionID: "l1", tone: "idle", level: 0 }],
    right: [
      { sessionID: "r1", tone: "done", level: 0 },
      { sessionID: "r2", tone: "failed", level: 0 },
    ],
    selectedId: "r1",
  })
  assert.equal(layout.branches.find((b) => b.side === "left")?.tone, "neutral")
  assert.equal(layout.branches.find((b) => b.side === "right")?.tone, "neutral")
  assert.deepEqual(layout.halos, [{ x: 524, y: 266, r: 27 }])
  // a single node on a side has no vertical spine, just the curved branch
  assert.deepEqual(layout.spines.map((s) => s.side).sort(), ["right"])
})

test("boughLayout selects the hub halo when the coordinator is selected", () => {
  const layout = boughLayout({
    width: 652,
    height: 706,
    hasHub: true,
    hubID: "root",
    left: [],
    right: [],
    selectedId: "root",
  })
  assert.deepEqual(layout.halos, [{ x: 326, y: 88, r: 42 }])
})

test("boughLayout indents descendants inward and curves sub-branches from their parent", () => {
  const layout = boughLayout({
    width: 652,
    height: 706,
    hasHub: true,
    left: [
      { sessionID: "w1", tone: "working", level: 0 },
      { sessionID: "c1", parentID: "w1", tone: "working", level: 1 },
      { sessionID: "g1", parentID: "c1", tone: "idle", level: 2 },
    ],
    right: [],
    selectedId: null,
  })
  const byId = new Map(layout.placements.map((p) => [p.sessionID, p]))
  assert.equal(byId.get("w1")?.x, 128)
  assert.equal(byId.get("c1")?.x, 150)
  assert.equal(byId.get("g1")?.x, 172)
  assert.equal(byId.get("c1")?.y, 414)
  assert.equal(byId.get("g1")?.y, 562)
  // parent w1 (y 266, r 24) -> c1 (y 414, r 24): gap 100, controls at the midpoint
  assert.equal(layout.subBranches.length, 2)
  assert.equal(layout.subBranches[0], "M128 290 C128 340 150 340 150 390")
  // the spine only joins the top-level anchor nodes
  assert.deepEqual(layout.spines, [])
})

test("boughLayout grows the canvas when a spine cannot fit the viewport", () => {
  const side = (prefix: string): BoughLayoutNodeInput[] =>
    Array.from({ length: 5 }, (_, i) => ({ sessionID: `${prefix}${i}`, tone: "idle" as const, level: 0 }))
  const layout = boughLayout({ width: 652, height: 706, hasHub: true, left: side("l"), right: side("r"), selectedId: null })
  assert.equal(layout.height, 714)
  assert.deepEqual(
    layout.placements.filter((p) => p.side === "left").map((p) => p.y),
    [266, 366, 466, 566, 666],
  )
})

test("boughLayout compresses spacing for short panes before scrolling", () => {
  const side = (prefix: string): BoughLayoutNodeInput[] =>
    Array.from({ length: 3 }, (_, i) => ({ sessionID: `${prefix}${i}`, tone: "idle" as const, level: 0 }))
  const layout = boughLayout({ width: 652, height: 484, hasHub: true, left: side("l"), right: side("r"), selectedId: null })
  assert.deepEqual(layout.hub, { x: 326, y: 72, r: 36 })
  assert.equal(layout.forkY, 144)
  assert.equal(layout.height, 484)
  assert.deepEqual(
    layout.placements.filter((p) => p.side === "left").map((p) => p.y),
    [214, 325, 436],
  )
})

test("boughLayout leaves no dangling trunk when the hub has no visible branches", () => {
  const empty = boughLayout({ width: 652, height: 706, hasHub: true, left: [], right: [], selectedId: null })
  assert.equal(empty.trunk, null)
  assert.deepEqual(empty.branches, [])
  assert.deepEqual(empty.spines, [])
})

test("boughLayout widens the spine spacing with the tree area", () => {
  const layout = boughLayout({
    width: 892,
    height: 706,
    hasHub: true,
    left: [{ sessionID: "l1", tone: "idle", level: 0 }],
    right: [{ sessionID: "r1", tone: "idle", level: 0 }],
    selectedId: null,
  })
  assert.equal(layout.leftX, 140)
  assert.equal(layout.rightX, 752)
  assert.equal(layout.hub.x, 446)
  // no branches when there is no hub
  const noHub = boughLayout({
    width: 652,
    height: 706,
    hasHub: false,
    left: [{ sessionID: "l1", tone: "idle", level: 0 }],
    right: [],
    selectedId: null,
  })
  assert.equal(noHub.trunk, null)
  assert.deepEqual(noHub.branches, [])
  assert.equal(noHub.placements[0].y, 88)
})

test("taskProgress maps every CrewTask stage to five ticks and one row state", () => {
  assert.deepEqual(taskProgress(task({ id: "t", stage: "building" })), {
    ticks: ["done", "active", "pending", "pending", "pending"],
    state: "active",
    label: "building",
  })
  assert.equal(taskProgress(task({ id: "t", stage: "building", health: "stalled" })).state, "stalled")
  assert.deepEqual(taskProgress(task({ id: "t", stage: "reviewing" })).ticks, ["done", "done", "active", "pending", "pending"])
  assert.equal(taskProgress(task({ id: "t", stage: "reviewing", health: "stalled" })).state, "stalled")
  assert.deepEqual(taskProgress(task({ id: "t", stage: "review_passed" })), {
    ticks: ["done", "done", "done", "ready", "pending"],
    state: "ready",
    label: "ready to merge",
  })
  assert.deepEqual(taskProgress(task({ id: "t", stage: "merging" })).ticks, ["done", "done", "done", "active", "pending"])
  assert.deepEqual(taskProgress(task({ id: "t", stage: "qa_running" })).ticks, ["done", "done", "done", "done", "active"])
  assert.deepEqual(taskProgress(task({ id: "t", stage: "done" })), {
    ticks: ["done", "done", "done", "done", "done"],
    state: "done",
    label: "done",
  })
  assert.deepEqual(taskProgress(task({ id: "t", stage: "failed" })), {
    ticks: ["done", "failed", "pending", "pending", "pending"],
    state: "failed",
    label: "failed",
  })
  assert.deepEqual(taskProgress(task({ id: "t", stage: "failed", review: { verdict: "fail", notes: "", round: 1 } })).ticks, [
    "done",
    "done",
    "failed",
    "pending",
    "pending",
  ])
  assert.deepEqual(taskProgress(task({ id: "t", stage: "failed", review: { verdict: "pass", notes: "", round: 1 } })).ticks, [
    "done",
    "done",
    "done",
    "failed",
    "pending",
  ])
  assert.deepEqual(taskProgress(task({ id: "t", stage: "failed", merge: { commit: "abc123" } })).ticks, [
    "done",
    "done",
    "done",
    "done",
    "failed",
  ])
  assert.deepEqual(
    taskProgress(task({ id: "t", stage: "failed", qa: { status: "failed", commands: [], notes: "" } })).ticks,
    ["done", "done", "done", "done", "failed"],
  )
  assert.equal(taskProgress(task({ id: "t", stage: "failed", health: "stalled" })).state, "failed")
})

test("pendingDecisionsLabel pluralises and stays silent at zero", () => {
  assert.equal(pendingDecisionsLabel(0), "")
  assert.equal(pendingDecisionsLabel(1), "1 decision waiting")
  assert.equal(pendingDecisionsLabel(3), "3 decisions waiting")
})

test("bough tree rows can come from navRows for the Overview", () => {
  // small integration sanity: buildTree + filter + boughColumns produce left/right without the hub duplicating
  const s = snap([root(), agent({ sessionID: "w1", name: "dev" }), agent({ sessionID: "w2", name: "rev" })])
  const tree = buildTree(s.agents)
  assert.equal(tree.length, 3)
  const cols = boughColumns(s, rowsOf(s), [])
  assert.equal(cols.left.length + cols.right.length, 2)
})
