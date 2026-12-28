import { test } from "node:test"
import assert from "node:assert/strict"
import {
  CHRONO_GEOMETRY,
  chronoLayout,
  chronologicalTasks,
  formatClock,
  formatDuration,
  phaseAgent,
  taskChronology,
  taskChronologyRows,
  timelineSpan,
} from "../../gui/lib/chronology.ts"
import type { AgentNode, CrewSnapshot, CrewTask } from "../../gui/lib/types.ts"

function agent(over: Partial<AgentNode> & { sessionID: string }): AgentNode {
  return {
    parentID: "root",
    rootID: "root",
    crew: true,
    role: "developer",
    name: "@dev",
    agent: "crew-developer",
    state: "idle",
    activity: "Idle",
    time: { createdAt: 100, startedAt: 100, updatedAt: 500, endedAt: 500 },
    files: [],
    ...over,
  }
}

function task(over: Partial<CrewTask> & { id: string }): CrewTask {
  return {
    rootID: "root",
    title: "Add API tests",
    brief: "Write API tests.",
    files: ["tests/api.test.ts"],
    stage: "done",
    health: "ok",
    attempt: 1,
    attempts: [],
    time: { createdAt: 1, updatedAt: 10 },
    ...over,
  }
}

function snap(over: Partial<CrewSnapshot> = {}): CrewSnapshot {
  return {
    rootID: "root",
    title: "Auth refactor",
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

test("chronologicalTasks orders by when each task was planned, then by T-number", () => {
  const s = snap({
    tasks: [
      task({ id: "T-3", time: { createdAt: 300, updatedAt: 900 } }),
      task({ id: "T-1", time: { createdAt: 100, updatedAt: 200 } }),
      task({ id: "T-10", time: { createdAt: 200, updatedAt: 800 } }),
      task({ id: "T-2", time: { createdAt: 200, updatedAt: 400 } }),
      task({ id: "T-9", stage: "abandoned", time: { createdAt: 50, updatedAt: 60 } }),
    ],
  })
  assert.deepEqual(
    chronologicalTasks(s).map((t) => t.id),
    ["T-1", "T-2", "T-10", "T-3"],
  )
})

test("a finished task chapter maps worker, reviewer and QA agents into lifecycle phases", () => {
  const dev = agent({ sessionID: "w1", role: "developer", taskID: "T-1", time: { createdAt: 100, updatedAt: 150, endedAt: 150 } })
  const rev = agent({ sessionID: "r1", role: "reviewer", taskID: "T-1", time: { createdAt: 160, updatedAt: 190, endedAt: 190 } })
  const qa = agent({ sessionID: "q1", role: "qa", taskID: "T-1", time: { createdAt: 200, updatedAt: 240, endedAt: 240 } })
  const helper = agent({ sessionID: "h1", role: "subagent", crew: false, parentID: "w1", time: { createdAt: 110, updatedAt: 120, endedAt: 120 } })
  const t = task({
    id: "T-1",
    stage: "done",
    workerSessionID: "w1",
    reviewerSessionID: "r1",
    qaSessionID: "q1",
    time: { createdAt: 100, updatedAt: 260 },
  })
  const s = snap({ tasks: [t], agents: [dev, rev, qa, helper] })
  const row = taskChronology(s, t, 0)
  assert.equal(row.state, "done")
  assert.equal(row.percent, 100)
  assert.equal(row.clock, formatClock(100))
  assert.equal(row.durationMs, 160)
  assert.deepEqual(row.phases.map((p) => p.key), ["worker", "reviewer", "qa"])
  assert.deepEqual(row.phases.map((p) => p.state), ["done", "done", "done"])
  assert.deepEqual(row.phases.map((p) => p.role), ["developer", "reviewer", "qa"])
  assert.deepEqual(row.phases.map((p) => p.agent?.sessionID), ["w1", "r1", "q1"])
  assert.equal(row.phases[0].helpers.length, 1)
  assert.equal(row.phases[0].helpers[0].sessionID, "h1")
  assert.equal(row.phases[1].helpers.length, 0)
})

test("phase state follows the task stage: queued, building, reviewing, review_passed, qa_running, failed", () => {
  const s = snap({ tasks: [] })
  const expect = (stage: CrewTask["stage"], over: Partial<CrewTask> = {}) =>
    taskChronology(s, task({ id: "T-1", stage, ...over }), 0).phases.map((p) => p.state)
  assert.deepEqual(expect("queued"), ["queued", "queued", "queued"])
  assert.deepEqual(expect("building"), ["active", "queued", "queued"])
  assert.deepEqual(expect("reviewing"), ["done", "active", "queued"])
  assert.deepEqual(expect("review_passed"), ["done", "done", "queued"])
  assert.deepEqual(expect("merging"), ["done", "done", "queued"])
  assert.deepEqual(expect("qa_running"), ["done", "done", "active"])
  assert.deepEqual(expect("failed", { review: { verdict: "fail", round: 1, notes: "" } }), ["done", "failed", "queued"])
  assert.deepEqual(
    expect("failed", { qa: { status: "failed", commands: [], notes: "", agentVerdict: "fail" } }),
    ["done", "done", "failed"],
  )
})

test("phaseAgent prefers the recorded task session over a same-role lookup", () => {
  const newer = agent({ sessionID: "w2", role: "developer", taskID: "T-1", time: { createdAt: 300, updatedAt: 320 } })
  const recorded = agent({ sessionID: "w1", role: "developer", taskID: "T-1", time: { createdAt: 100, updatedAt: 120 } })
  const t = task({ id: "T-1", stage: "building", workerSessionID: "w1" })
  const s = snap({ tasks: [t], agents: [newer, recorded] })
  assert.equal(phaseAgent(s, t, "worker")?.sessionID, "w1")
})

test("taskChronologyRows keeps one row per task in time order and rolls up overall progress", () => {
  const s = snap({
    tasks: [
      task({ id: "T-2", stage: "queued", time: { createdAt: 200, updatedAt: 200 } }),
      task({ id: "T-1", stage: "done", time: { createdAt: 100, updatedAt: 160 } }),
    ],
    agents: [agent({ sessionID: "w1", role: "developer", taskID: "T-1", state: "done", activity: "Done" })],
  })
  const rows = taskChronologyRows(s)
  assert.deepEqual(rows.map((r) => r.task.id), ["T-1", "T-2"])
  assert.deepEqual(rows.map((r) => r.state), ["done", "queued"])
  const span = timelineSpan(rows)
  assert.ok(span)
  assert.equal(span!.start, 100)
  assert.equal(span!.end, 200)
  assert.equal(span!.durationMs, 100)
})

test("chronoLayout stacks rows at one pitch and splits the content area into three phase cards", () => {
  const layout = chronoLayout(600, 3)
  assert.equal(layout.rows.length, 3)
  assert.equal(layout.rows[1].top - layout.rows[0].top, CHRONO_GEOMETRY.ROW_PITCH)
  const row = layout.rows[0]
  assert.equal(row.cardXs.length, 3)
  assert.equal(row.cardXs[1] - row.cardXs[0], row.cardW + CHRONO_GEOMETRY.CARD_GAP)
  assert.ok(row.cardXs[2] + row.cardW <= layout.width - CHRONO_GEOMETRY.CONTENT_RIGHT + 1)
  assert.ok(layout.height > layout.rows[2].top)
  assert.equal(chronoLayout(200, 0).width, 320)
})

test("duration and clock helpers format stable, human values", () => {
  assert.equal(formatDuration(0), "0s")
  assert.equal(formatDuration(65_000), "1m 05s")
  assert.equal(formatDuration(3_600_000 + 125_000), "1h 02m")
  assert.equal(formatClock(0), "")
  assert.equal(formatClock(Number.NaN), "")
  const d = new Date(2026, 0, 1, 14, 5, 0).getTime()
  assert.equal(formatClock(d), "14:05")
})
