import { test } from "node:test"
import assert from "node:assert/strict"
import {
  agentDoing,
  agentGoal,
  agentLabel,
  agentPercent,
  feedEntryLabel,
  needAgentLabel,
  needTitle,
  planHeadline,
  planSummary,
  roleDisplayName,
  taskDetailText,
  taskDisplayTitle,
  taskForAgent,
  taskPercent,
  taskStatusText,
} from "../../gui/lib/plan.ts"
import { taskProgress } from "../../gui/lib/bough.ts"
import type { AgentNode, CrewSnapshot, CrewTask } from "../../gui/lib/types.ts"

function agent(over: Partial<AgentNode> & { sessionID: string }): AgentNode {
  return {
    parentID: "root",
    rootID: "root",
    crew: true,
    role: "developer",
    name: "@dev",
    agent: "crew-developer",
    state: "thinking",
    activity: "Thinking…",
    time: { startedAt: 100, updatedAt: 500 },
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
    stage: "queued",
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

test("role names are normal labels, never session slugs", () => {
  assert.equal(roleDisplayName("developer"), "developer")
  assert.equal(roleDisplayName("reviewer"), "reviewer")
  assert.equal(roleDisplayName("qa"), "qa")
  assert.equal(roleDisplayName("devops"), "devops")
  assert.equal(roleDisplayName(undefined), "subagent")
  const dev = agent({ sessionID: "w1", role: "developer", taskID: "T-1", name: "@stage-0-task-1-scaffold-app-env" })
  assert.equal(agentLabel(dev), "developer · T-1")
  const rev = agent({ sessionID: "rv1", role: "reviewer", taskID: "T-4", name: "@review-t-4" })
  assert.equal(agentLabel(rev), "reviewer · T-4")
  const qa = agent({ sessionID: "qa1", role: "qa", taskID: "T-4", name: "@qa-t-4" })
  assert.equal(agentLabel(qa), "qa · T-4")
  const coord = agent({ sessionID: "root", role: "coordinator", name: "@crew" })
  assert.equal(agentLabel(coord), "coordinator")
})

test("taskPercent maps stages to 0..100 and failed keeps the failure stage", () => {
  assert.equal(taskPercent(task({ id: "T-1", stage: "queued" })), 0)
  assert.equal(taskPercent(task({ id: "T-1", stage: "building" })), 20)
  assert.equal(taskPercent(task({ id: "T-1", stage: "building", attempt: 2 })), 30)
  assert.equal(taskPercent(task({ id: "T-1", stage: "reviewing" })), 55)
  assert.equal(taskPercent(task({ id: "T-1", stage: "review_passed" })), 70)
  assert.equal(taskPercent(task({ id: "T-1", stage: "merging" })), 80)
  assert.equal(taskPercent(task({ id: "T-1", stage: "qa_running" })), 90)
  assert.equal(taskPercent(task({ id: "T-1", stage: "done" })), 100)
  assert.equal(taskPercent(task({ id: "T-1", stage: "failed" })), 20)
  assert.equal(
    taskPercent(task({ id: "T-1", stage: "failed", review: { verdict: "fail", notes: "", round: 1 } })),
    55,
  )
  assert.equal(
    taskPercent(task({ id: "T-1", stage: "failed", merge: { notes: "conflict" } })),
    80,
  )
  assert.equal(
    taskPercent(task({ id: "T-1", stage: "failed", qa: { status: "failed", commands: [], notes: "" } })),
    90,
  )
  assert.equal(taskProgress(task({ id: "T-1", stage: "queued" })).state, "queued")
})

test("taskStatusText reads like plain progress, including done + QA passed and review rounds", () => {
  assert.equal(taskStatusText(task({ id: "T-1", stage: "queued" })), "queued")
  assert.equal(taskStatusText(task({ id: "T-1", stage: "building" })), "building")
  assert.equal(taskStatusText(task({ id: "T-1", stage: "building", attempt: 2 })), "building · fix round 1")
  assert.equal(
    taskStatusText(task({ id: "T-1", stage: "reviewing", review: { verdict: "pending", notes: "", round: 1 } })),
    "review running (round 1)",
  )
  assert.equal(
    taskStatusText(task({ id: "T-1", stage: "reviewing", review: { verdict: "pending", notes: "", round: 2 } })),
    "review running (round 2)",
  )
  assert.equal(taskStatusText(task({ id: "T-1", stage: "review_passed" })), "review passed — ready to merge")
  assert.equal(taskStatusText(task({ id: "T-1", stage: "qa_running" })), "QA running")
  assert.equal(
    taskStatusText(task({ id: "T-1", stage: "done", qa: { status: "passed", commands: [], notes: "" } })),
    "done + QA passed",
  )
  assert.equal(
    taskStatusText(task({ id: "T-1", stage: "done", qa: { status: "pending", commands: [], agentVerdict: "pass", notes: "" } })),
    "done + QA passed",
  )
  assert.equal(taskStatusText(task({ id: "T-1", stage: "done" })), "done")
  assert.equal(taskStatusText(task({ id: "T-1", stage: "failed", failure: "tests failed" })), "failed")
  assert.equal(taskStatusText(task({ id: "T-1", stage: "reviewing", health: "stalled" })), "stalled")
})

test("taskDetailText shows queued role, live agent activity, failure reasons and merge commit", () => {
  assert.equal(taskDetailText(task({ id: "T-1", stage: "queued" })), "developer · 1 file")
  assert.equal(taskDetailText(task({ id: "T-1", stage: "queued", role: "researcher", files: [] })), "researcher")
  assert.equal(taskDetailText(task({ id: "T-1", stage: "failed", failure: "npm test failed" })), "npm test failed")
  assert.equal(taskDetailText(task({ id: "T-1", stage: "reviewing", health: "stalled", stalledReason: "no events" })), "no events")
  assert.equal(
    taskDetailText(task({ id: "T-1", stage: "done", merge: { commit: "abcdef1234567890" } })),
    "merged abcdef1",
  )
  const worker = agent({
    sessionID: "w1",
    taskID: "T-1",
    state: "tool",
    activity: "Running npm test",
    presence: { text: "Reproduced the timeout in the store refresh", at: 400 },
  })
  const reviewing = task({ id: "T-1", stage: "reviewing", workerSessionID: "w1", reviewerSessionID: "rv1" })
  const reviewer = agent({
    sessionID: "rv1",
    role: "reviewer",
    taskID: "T-1",
    state: "thinking",
    activity: "Thinking…",
    presence: { text: "Checking the retry path against the brief", at: 500 },
  })
  assert.equal(taskDetailText(reviewing, snap({ agents: [worker, reviewer], tasks: [reviewing] })), "Checking the retry path against the brief")
  assert.equal(taskDetailText(task({ id: "T-1", stage: "building", workerSessionID: "w1" }), snap({ agents: [worker] })), "Reproduced the timeout in the store refresh")
})

test("planHeadline names the latest live milestone in a short sentence", () => {
  const reviewing = task({
    id: "T-4",
    stage: "reviewing",
    review: { verdict: "pending", notes: "", round: 1 },
    time: { createdAt: 1, updatedAt: 50 },
  })
  const building = task({ id: "T-1", stage: "building", time: { createdAt: 1, updatedAt: 20 } })
  const queued = task({ id: "T-5", stage: "queued" })
  assert.equal(planHeadline(snap({ tasks: [building, reviewing, queued] })), "T-4 review round 1 started.")
  assert.equal(planHeadline(snap({ tasks: [building] })), "T-1 building.")
  assert.equal(planHeadline(snap({ tasks: [task({ id: "T-2", stage: "building", attempt: 2 })] })), "T-2 fix round 1 started.")
  assert.equal(planHeadline(snap({ tasks: [task({ id: "T-3", stage: "qa_running" })] })), "T-3 QA started.")
  assert.equal(planHeadline(snap({ tasks: [task({ id: "T-3", stage: "merging" })] })), "T-3 merging.")
  assert.equal(
    planHeadline(snap({ tasks: [task({ id: "T-3", stage: "review_passed" })] })),
    "T-3 review passed — ready to merge.",
  )
  assert.equal(
    planHeadline(snap({ tasks: [task({ id: "T-2", stage: "reviewing", health: "stalled", stalledReason: "no events" })] })),
    "T-2 stalled — no events.",
  )
  assert.equal(planHeadline(snap({ tasks: [task({ id: "T-2", stage: "failed", failure: "tests failed" })] })), "T-2 failed — tests failed.")
  assert.equal(planHeadline(snap({ tasks: [task({ id: "T-1", stage: "queued" }), task({ id: "T-2", stage: "queued" })] })), "2 tasks queued.")
  assert.equal(planHeadline(snap({ tasks: [task({ id: "T-1", stage: "done" }), task({ id: "T-2", stage: "done" })] })), "All 2 tasks done.")
  // abandoned tasks are ignored when deciding what is live
  assert.equal(
    planHeadline(snap({ tasks: [task({ id: "T-1", stage: "done", time: { createdAt: 1, updatedAt: 9 } }), task({ id: "T-2", stage: "abandoned", time: { createdAt: 1, updatedAt: 99 } })] })),
    "T-1 done.",
  )
})

test("planSummary computes average percent, counts and the heading", () => {
  const tasks = [
    task({ id: "T-1", stage: "done" }),
    task({ id: "T-2", stage: "qa_running" }),
    task({ id: "T-3", stage: "queued" }),
    task({ id: "T-4", stage: "abandoned" }),
  ]
  const s = planSummary(snap({ planHeading: "I'll ship auth retries.", tasks }))
  assert.ok(s)
  assert.equal(s!.heading, "I'll ship auth retries.")
  assert.equal(s!.total, 3, "abandoned tasks do not count")
  assert.equal(s!.done, 1)
  assert.equal(s!.active, 1)
  assert.equal(s!.queued, 1)
  assert.equal(s!.percent, Math.round((100 + 90 + 0) / 3))
  assert.equal(s!.headline, "T-2 QA started.")
  assert.equal(planSummary(snap()), null)
  assert.ok(planSummary(snap({ planHeading: "I'll do it." })), "heading alone shows a summary")
})

test("agentGoal, agentDoing, agentPercent and taskForAgent narrate goal, now and progress", () => {
  const t4 = task({
    id: "T-4",
    title: "Fix vault extract purge",
    stage: "reviewing",
    review: { verdict: "pending", notes: "", round: 1 },
    workerSessionID: "w4",
    reviewerSessionID: "rv4",
    time: { createdAt: 1, updatedAt: 40 },
  })
  const reviewer = agent({
    sessionID: "rv4",
    role: "reviewer",
    taskID: "T-4",
    state: "thinking",
    activity: "Thinking…",
    presence: { text: "Reviewing vault/extract/purge changes", at: 45 },
  })
  const worker = agent({
    sessionID: "w4",
    role: "developer",
    taskID: "T-4",
    state: "idle",
    activity: "Finished: All tests pass. Branch ready.",
    report: "All tests pass. Branch ready.",
    presence: { text: "Stale earlier note", at: 10 },
    time: { startedAt: 1, updatedAt: 30, endedAt: 30 },
  })
  const coordinator = agent({
    sessionID: "root",
    parentID: "",
    role: "coordinator",
    state: "tool",
    activity: "Running npm test",
    presence: { text: "Checking T-4 review and merging queued work", at: 50 },
    name: "@crew",
  })
  const s = snap({ planHeading: "I'll fix auth retries.", tasks: [t4], agents: [worker, reviewer, coordinator] })

  assert.equal(taskForAgent(s, reviewer)?.id, "T-4")
  assert.equal(agentGoal(reviewer, s), "Fix vault extract purge")
  assert.equal(agentGoal(coordinator, s), "I'll fix auth retries.")
  assert.equal(agentDoing(reviewer, s), "Reviewing vault/extract/purge changes")
  // A finished worker shows its final report, not a stale presence from earlier.
  assert.equal(agentDoing(worker, s), "All tests pass")
  assert.equal(agentDoing(coordinator, s), "Checking T-4 review and merging queued work")
  assert.equal(agentPercent(reviewer, s), 55)
  assert.equal(agentPercent(coordinator, s), 55)
  assert.equal(agentPercent(worker, s), 55)

  const blocked = agent({
    sessionID: "w5",
    taskID: "T-5",
    state: "blocked",
    waitingOn: "coordinator",
    activity: "Waiting for the coordinator's approval to edit src/a.ts",
  })
  assert.equal(agentDoing(blocked, s), "approval to edit src/a.ts")

  // Old truncated reports that begin mid-word fall back to the task's stage.
  const doneTask = task({
    id: "T-1",
    stage: "done",
    workerSessionID: "w1",
    qa: { status: "passed", commands: [], notes: "" },
  })
  const legacy = agent({
    sessionID: "w1",
    taskID: "T-1",
    state: "idle",
    activity: "Finished: ects install with ERR_PNPM_IGNORED_BUILDS",
    report: "ects install with ERR_PNPM_IGNORED_BUILDS unless builds are approved",
    presence: { text: "Old stale note", at: 5 },
    time: { startedAt: 1, updatedAt: 30, endedAt: 30 },
  })
  assert.equal(agentDoing(legacy, snap({ tasks: [doneTask], agents: [legacy] })), "done + QA passed")

  // An idle agent with no report reads its task stage rather than "Idle".
  const quiet = agent({
    sessionID: "w1",
    taskID: "T-1",
    state: "idle",
    activity: "Idle",
    time: { startedAt: 1, updatedAt: 30, endedAt: 30 },
  })
  assert.equal(agentDoing(quiet, snap({ tasks: [doneTask], agents: [quiet] })), "done + QA passed")
})

test("taskDisplayTitle drops the plan's repetitive stage and task prefix", () => {
  assert.equal(
    taskDisplayTitle(task({ id: "T-1", title: "Stage 0 Task 1: scaffold app, env, tests, compose" })),
    "Scaffold app, env, tests, compose",
  )
  assert.equal(
    taskDisplayTitle(task({ id: "T-2", title: "Stage 0 Task 2 \u2014 tenants, roles, sessions" })),
    "Tenants, roles, sessions",
  )
  assert.equal(taskDisplayTitle(task({ id: "T-3", title: "Add API tests" })), "Add API tests")
  assert.equal(taskDisplayTitle(task({ id: "T-4", title: "Stage 0 Task 4" })), "Stage 0 Task 4")
})

test("feed and need labels use role names for worker sessions", () => {
  const s = snap({
    rootID: "root",
    agents: [
      agent({ sessionID: "rv1", role: "reviewer", taskID: "T-4", name: "@review-t-4" }),
      agent({ sessionID: "root", role: "coordinator", name: "@crew" }),
    ],
  })
  const entry = { id: "f1", at: 1, sessionID: "rv1", agentName: "@review-t-4", role: "reviewer" as const, kind: "gate" as const, text: "Review passed" }
  assert.equal(feedEntryLabel(entry, s), "reviewer · T-4")
  assert.equal(
    needAgentLabel({ id: "n1", kind: "escalation", rootID: "root", sessionID: "rv1", agentName: "@review-t-4", title: "Allow?", createdAt: 1 }, s),
    "reviewer · T-4",
  )
  assert.equal(
    needAgentLabel({ id: "n2", kind: "escalation", rootID: "root", sessionID: "root", agentName: "coordinator", title: "Allow?", createdAt: 1 }, s),
    "coordinator",
  )
  assert.equal(
    needTitle(
      { id: "n1", kind: "escalation", rootID: "root", sessionID: "rv1", agentName: "@review-t-4", title: "@review-t-4 asks permission to run npm test", createdAt: 1 },
      s,
    ),
    "reviewer · T-4 asks permission to run npm test",
  )
  assert.equal(
    needTitle({ id: "n3", kind: "question", rootID: "root", sessionID: "root", agentName: "coordinator", title: "Ship it?", createdAt: 1 }, s),
    "Ship it?",
  )
})
