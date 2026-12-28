import { test } from "node:test"
import assert from "node:assert/strict"
import { agentBeadTimeline } from "../../gui/lib/beads.ts"
import { chronoLayout, formatClock } from "../../gui/lib/chronology.ts"
import type { AgentNode, AgentStep, CrewSnapshot, CrewTask } from "../../gui/lib/types.ts"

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
    time: { createdAt: 1_000_000, updatedAt: 1_300_000 },
    files: [],
    ...over,
  }
}

function task(over: Partial<CrewTask> & { id: string }): CrewTask {
  return {
    rootID: "root",
    title: "Task",
    brief: "b",
    files: [],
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
    title: "Auth",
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

const STEPS: AgentStep[] = [
  { kind: "thought", label: "Read the plan and inspect the repo", detail: "Let me read the plan and inspect the repo.", at: 1_030_000 },
  { kind: "edit", label: "Updated the database schema", at: 1_060_000 },
  { kind: "shell", label: "Verified tests and typecheck", at: 1_090_000 },
  { kind: "report", label: "Reported: All tests pass", detail: "All tests pass.", at: 1_120_000 },
]

test("agentBeadTimeline wraps moments with start and end beads, clocks and offsets", () => {
  const a = agent({ sessionID: "w1", taskID: "T-2" })
  const tl = agentBeadTimeline(a, snap({ tasks: [task({ id: "T-2", workerSessionID: "w1" })] }), STEPS)
  assert.deepEqual(
    tl.beads.map((b) => b.kind),
    ["start", "thought", "edit", "shell", "report", "end"],
  )
  assert.equal(tl.beads[0].label, "developer started · T-2")
  assert.equal(tl.beads[0].offset, "+0s")
  assert.equal(tl.beads[1].offset, "+30s")
  assert.equal(tl.beads[2].offset, "+1m 00s")
  assert.equal(tl.beads[4].clock, formatClock(1_120_000))
  assert.equal(tl.beads[5].label, "Finished")
  assert.equal(tl.durationMs, 300_000)
  assert.equal(tl.duration, "5m 00s")
  assert.equal(tl.stepCount, 4)
  assert.equal(tl.callCount, 4)
  assert.equal(tl.summary, "4 moments · 5m 00s")
})

test("agentBeadTimeline leaves the end bead open while the agent is still working", () => {
  const a = agent({ sessionID: "w1", state: "tool", time: { createdAt: 1_000_000, startedAt: 1_000_000, updatedAt: 2_000_000 } })
  const tl = agentBeadTimeline(a, snap(), STEPS.slice(0, 2))
  assert.deepEqual(tl.beads.map((b) => b.kind), ["start", "thought", "edit"])
  assert.equal(tl.beads.some((b) => b.kind === "end"), false)
})

test("agentBeadTimeline marks failures and tolerates missing steps", () => {
  const failed = agent({ sessionID: "w1", state: "failed", time: { createdAt: 1_000_000, updatedAt: 1_005_000 } })
  const tl = agentBeadTimeline(failed, snap(), [{ kind: "shell", label: "Verified tests", at: 1_003_000, error: true }])
  assert.equal(tl.beads[1].error, true)
  assert.equal(tl.beads.at(-1)?.label, "Failed")
  assert.equal(tl.beads.at(-1)?.error, true)

  const pending = agentBeadTimeline(agent({ sessionID: "w1", state: "done" }), snap(), undefined)
  assert.deepEqual(pending.beads.map((b) => b.kind), ["start", "end"])
  assert.equal(pending.stepCount, 0)
})

test("chronoLayout reserves extra height for a selected chapter with bead steps", () => {
  const plain = chronoLayout(640, 3)
  const expanded = chronoLayout(640, 3, [0, 84, 0])
  assert.equal(expanded.rows[1].height, plain.rows[1].height + 84)
  assert.equal(expanded.rows[2].top, plain.rows[2].top + 84)
  assert.equal(expanded.height, plain.height + 84)
  assert.equal(expanded.rows[0].top, plain.rows[0].top)
})
