import { test } from "node:test"
import assert from "node:assert/strict"
import { createFakeDeps, type FakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { applyTask } from "../../src/crew/state.ts"
import { reconcileRoot } from "../../src/crew/reconcile.ts"
import { abandonTask, clearStalled, markMerged, newTask, retryTask, setStalled } from "../../src/crew/tasks.ts"
import type { CrewTask } from "../../src/crew/types.ts"

const SHA = "abc1234def5678901234567890abcdef12345678"
const WT = (id: string) => `C:/fake/worktrees/${id.toLowerCase()}-task`

function baseDeps(): FakeDeps {
  const deps = createFakeDeps({ directory: "D:/proj", projectID: "proj_1" })
  deps.sessionsData.set("r", {
    id: "r",
    title: "Auth refactor",
    agent: "build",
    directory: "D:/proj",
    projectID: "proj_1",
  })
  return deps
}

function wt(id: string) {
  return { name: `${id.toLowerCase()}-task`, branch: `crew/${id}-task`, directory: WT(id), target: "main" }
}

function storedTask(id: string, over: Partial<CrewTask> = {}): CrewTask {
  return { ...newTask({ id, rootID: "r", title: `Task ${id}`, brief: "Do the thing", now: 10 }), ...over }
}

function seedStored(deps: FakeDeps, tasks: CrewTask[]): void {
  deps.stored.set("crew/root/r", {
    schemaVersion: 1,
    rootID: "r",
    title: "Auth refactor",
    directory: "D:/proj",
    tasks,
    modelOverrides: {},
    updatedAt: 100,
  })
}

function boot(deps: FakeDeps) {
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { roots, engine }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("setStalled and clearStalled flip health and stalledReason and report whether anything changed", () => {
  const t = newTask({ id: "T-1", rootID: "r", title: "T", brief: "B", now: 1 })
  assert.equal(t.health, "ok")
  assert.equal(setStalled(t, "worktree missing"), true)
  assert.equal(t.health, "stalled")
  assert.equal(t.stalledReason, "worktree missing")
  assert.equal(setStalled(t, "worktree missing"), false, "same reason is not a change")
  assert.equal(setStalled(t, "worker session missing"), true)
  assert.equal(t.stalledReason, "worker session missing")
  assert.equal(clearStalled(t), true)
  assert.equal(t.health, "ok")
  assert.equal(t.stalledReason, undefined)
  assert.equal(clearStalled(t), false)

  // retryTask / abandonTask / markMerged all clear a stall marker.
  const retried = newTask({ id: "T-2", rootID: "r", title: "T", brief: "B", now: 1 })
  retried.stage = "failed"
  retried.failure = "boom"
  setStalled(retried, "worker failed")
  assert.equal(retryTask(retried, 5), true)
  assert.equal(retried.health, "ok")
  assert.equal(retried.stalledReason, undefined)

  const abandoned = newTask({ id: "T-3", rootID: "r", title: "T", brief: "B", now: 1 })
  setStalled(abandoned, "worker failed")
  assert.equal(abandonTask(abandoned, 5), true)
  assert.equal(abandoned.health, "ok")
  assert.equal(abandoned.stalledReason, undefined)

  const merged = newTask({ id: "T-4", rootID: "r", title: "T", brief: "B", now: 1 })
  merged.stage = "review_passed"
  setStalled(merged, "worker failed")
  markMerged(merged, SHA, 5)
  assert.equal(merged.health, "ok")
  assert.equal(merged.stalledReason, undefined)
})

// ---------------------------------------------------------------------------
// reconcileRoot (direct)
// ---------------------------------------------------------------------------

test("reconcileRoot checks the current stage's session and the worktree where one must exist, returning the stalled list", async () => {
  const deps = baseDeps()
  deps.sessionsData.set("rv-ok", {
    id: "rv-ok",
    agent: "crew-reviewer",
    directory: WT("T-3"),
    metadata: { crew: { rootID: "r", taskID: "T-3", role: "reviewer", parentID: "r" } },
  })
  deps.sessionsData.set("qa-ok", {
    id: "qa-ok",
    agent: "crew-qa",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-4", role: "qa", parentID: "r" } },
  })
  const roots = createRoots(deps) // no engine: reconcile is not wired automatically
  const root = await roots.hydrate("r")
  const before = root.version
  const tasks: CrewTask[] = [
    // building: the worker session is missing (id absent from the catalog).
    storedTask("T-1", { stage: "building", workerSessionID: undefined, worktree: wt("T-1") }),
    // building researcher with a missing worker session and no worktree.
    storedTask("T-6", { stage: "building", role: "researcher", workerSessionID: "gone-researcher" }),
    // reviewing: reviewer session exists, worktree does not (git says no).
    storedTask("T-3", { stage: "reviewing", reviewerSessionID: "rv-ok", worktree: wt("T-3") }),
    // review_passed with no worktree at all: nothing to check.
    storedTask("T-7", { stage: "review_passed", review: { verdict: "pass", notes: "ok", round: 1 } }),
    // review_passed whose worktree is missing on disk.
    storedTask("T-5", { stage: "review_passed", review: { verdict: "pass", notes: "ok", round: 1 }, worktree: wt("T-5") }),
    // qa_running with a missing QA session.
    storedTask("T-2", { stage: "qa_running", qaSessionID: "gone-qa", qa: { status: "running", commands: [], notes: "" } }),
    // qa_running with a live QA session: its worktree field is historical (removed on merge) and must not be checked.
    storedTask("T-4", { stage: "qa_running", qaSessionID: "qa-ok", merge: { commit: SHA }, worktree: wt("T-4"), qa: { status: "running", commands: [], notes: "" } }),
    // Terminal / failed tasks are never touched.
    storedTask("T-8", { stage: "done", workerSessionID: "gone", worktree: wt("T-8") }),
    storedTask("T-9", { stage: "abandoned", workerSessionID: "gone", worktree: wt("T-9") }),
    storedTask("T-10", { stage: "failed", failure: "boom", workerSessionID: "gone", worktree: wt("T-10") }),
  ]
  for (const t of tasks) applyTask(root, t)
  const v0 = root.version

  // Only T-3 and T-5 reach the git check (T-1/T-2/T-6 fail the session check first; T-4/T-7–T-10 are skipped).
  deps.gitResults.push({ code: 0, stdout: "false\n", stderr: "" }) // T-3: directory is not a worktree
  deps.gitResults.push({ code: 128, stdout: "", stderr: "fatal: cannot change to 'C:/fake/worktrees/t-5-task'" }) // T-5: missing

  const res = await reconcileRoot(root, deps, 777)
  assert.deepEqual(res.stalled, [
    { taskID: "T-1", reason: "worker session missing" },
    { taskID: "T-6", reason: "worker session missing" },
    { taskID: "T-3", reason: "worktree missing" },
    { taskID: "T-5", reason: "worktree missing" },
    { taskID: "T-2", reason: "QA session missing" },
  ])
  const byId = new Map(root.tasks.map((t) => [t.id, t]))
  for (const s of res.stalled) {
    const t = byId.get(s.taskID)!
    assert.equal(t.health, "stalled", s.taskID)
    assert.equal(t.stalledReason, s.reason, s.taskID)
    assert.equal(t.time.updatedAt, 777, s.taskID)
  }
  for (const id of ["T-7", "T-4", "T-8", "T-9", "T-10"]) {
    assert.equal(byId.get(id)!.health, "ok", id)
    assert.equal(byId.get(id)!.stalledReason, undefined, id)
    assert.equal(byId.get(id)!.time.updatedAt, 10, id)
  }
  assert.ok(root.version > v0, "stalling bumps the root version")
  assert.ok(root.version > before)

  // Only the two worktree checks ran; nothing was created, removed, prompted or interrupted.
  assert.deepEqual(
    deps.gitCalls.map((c) => ({ args: c.args, cwd: c.cwd })),
    [
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-3") },
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-5") },
    ],
  )
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.worktreeRecords.length, 0)
  assert.equal(deps.worktreeRemoves.length, 0)
  assert.equal(deps.prompts.length, 0)
  assert.equal(deps.interrupts.length, 0)

  // Running reconcile a second time finds nothing new (already stalled tasks are skipped).
  const again = await reconcileRoot(root, deps, 999)
  assert.deepEqual(again.stalled, [])
  assert.equal(deps.gitCalls.length, 2)
  assert.equal(byId.get("T-1")!.time.updatedAt, 777)
})

// ---------------------------------------------------------------------------
// Hydrate + engine reconciler
// ---------------------------------------------------------------------------

test("hydrate stalls active tasks whose session or worktree is missing and wakes the coordinator once with the full list", async () => {
  const deps = baseDeps()
  deps.sessionsData.set("w2", {
    id: "w2",
    agent: "crew-developer",
    directory: WT("T-2"),
    metadata: { crew: { rootID: "r", taskID: "T-2", role: "developer", parentID: "r" } },
  })
  deps.sessionsData.set("qa5", {
    id: "qa5",
    agent: "crew-qa",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-5", role: "qa", parentID: "r" } },
  })
  deps.sessionsData.set("res9", {
    id: "res9",
    agent: "crew-researcher",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-9", role: "researcher", parentID: "r" } },
  })
  deps.sessionsData.set("w10", {
    id: "w10",
    agent: "crew-developer",
    directory: WT("T-10"),
    metadata: { crew: { rootID: "r", taskID: "T-10", role: "developer", parentID: "r" } },
  })
  seedStored(deps, [
    storedTask("T-1", { stage: "building", workerSessionID: "gone-worker", worktree: wt("T-1") }),
    storedTask("T-2", { stage: "building", workerSessionID: "w2", worktree: wt("T-2") }),
    storedTask("T-3", { stage: "reviewing", reviewerSessionID: "gone-reviewer", workerSessionID: "w2", review: { verdict: "pending", notes: "", round: 1 }, worktree: wt("T-3") }),
    storedTask("T-4", { stage: "review_passed", review: { verdict: "pass", notes: "ok", round: 1 }, worktree: wt("T-4") }),
    storedTask("T-5", { stage: "qa_running", qaSessionID: "qa5", merge: { commit: SHA }, worktree: wt("T-5"), qa: { status: "running", commands: [], notes: "" } }),
    storedTask("T-6", { stage: "done", workerSessionID: "gone", worktree: wt("T-6") }),
    storedTask("T-7", { stage: "abandoned", workerSessionID: "gone", worktree: wt("T-7") }),
    storedTask("T-8", { stage: "failed", failure: "boom", workerSessionID: "gone", worktree: wt("T-8") }),
    storedTask("T-9", { stage: "building", role: "researcher", workerSessionID: "res9" }),
    storedTask("T-10", { stage: "building", workerSessionID: "w10", worktree: wt("T-10") }),
    storedTask("T-11", { stage: "qa_running", qaSessionID: "gone-qa", merge: { commit: SHA }, worktree: wt("T-11"), qa: { status: "running", commands: [], notes: "" } }),
  ])

  // Worktree checks, in task order: T-2 true, T-4 missing, T-10 true.
  deps.gitResults.push({ code: 0, stdout: "true\n", stderr: "" })
  deps.gitResults.push({ code: 128, stdout: "", stderr: "fatal: not a git repository" })
  deps.gitResults.push({ code: 0, stdout: "true\n", stderr: "" })

  const { roots, engine } = boot(deps)
  await roots.hydrate("r")

  assert.deepEqual(
    deps.gitCalls.map((c) => ({ args: c.args, cwd: c.cwd })),
    [
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-2") },
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-4") },
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-10") },
    ],
  )
  assert.equal(deps.createdSessions.length, 0, "reconcile never creates sessions")
  assert.equal(deps.worktreeRecords.length, 0, "reconcile never creates worktrees")
  assert.equal(deps.worktreeRemoves.length, 0)
  assert.equal(deps.prompts.length, 0)
  assert.equal(deps.interrupts.length, 0)

  const snap = await roots.snapshot("r")
  const byId = new Map(snap.tasks.map((t) => [t.id, t]))
  const expectStalled: Record<string, string> = {
    "T-1": "worker session missing",
    "T-3": "reviewer session missing",
    "T-4": "worktree missing",
    "T-11": "QA session missing",
  }
  for (const [id, reason] of Object.entries(expectStalled)) {
    assert.equal(byId.get(id)!.health, "stalled", id)
    assert.equal(byId.get(id)!.stalledReason, reason, id)
    assert.equal(byId.get(id)!.time.updatedAt, deps.clock.now, id)
  }
  assert.equal(byId.get("T-4")!.stage, "review_passed", "the stage is kept when stalled")
  for (const id of ["T-2", "T-5", "T-6", "T-7", "T-8", "T-9", "T-10"]) {
    assert.equal(byId.get(id)!.health, "ok", id)
    assert.equal(byId.get(id)!.stalledReason, undefined, id)
    assert.equal(byId.get(id)!.time.updatedAt, 10, id)
  }
  // Stalled state was persisted and published.
  assert.ok(deps.storageSets.includes("crew/root/r"), "the reconciled state is persisted")
  const stored = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
  assert.equal(stored.tasks.find((t) => t.id === "T-1")!.health, "stalled")
  assert.ok(deps.published.some((p) => p.event === "changed" && p.data?.rootID === "r"))

  // One coalesced wake lists every newly stalled task.
  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 1, "exactly one coordinator wake for all stalled tasks")
  const wake = deps.synthetics[0]
  assert.equal(wake.sessionID, "r")
  for (const part of [
    "Crew: 4 tasks need attention after restart:",
    "T-1 (worker session missing)",
    "T-3 (reviewer session missing)",
    "T-4 (worktree missing)",
    "T-11 (QA session missing)",
    "Use crew_retry or crew_abandon, or crew_status.",
  ]) {
    assert.ok(wake.text.includes(part), `wake mentions ${part}: ${wake.text}`)
  }

  // A cached hydrate does nothing new.
  await roots.hydrate("r")
  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 1)

  // A fresh process hydrating the same storage sees the persisted stalled state: the already-stalled
  // tasks are skipped, only the healthy active tasks with worktrees are re-checked, and there is no new wake.
  const gitCallsBefore = deps.gitCalls.length
  deps.gitResults.push({ code: 0, stdout: "true\n", stderr: "" }) // T-2
  deps.gitResults.push({ code: 0, stdout: "true\n", stderr: "" }) // T-10
  const fresh = boot(deps)
  await fresh.roots.hydrate("r")
  await fresh.engine.flushWakes()
  assert.equal(deps.synthetics.length, 1, "already-stalled tasks do not wake the coordinator again after a restart")
  assert.deepEqual(
    deps.gitCalls.slice(gitCallsBefore).map((c) => c.cwd),
    [WT("T-2"), WT("T-10")],
    "already-stalled tasks are skipped by reconcile; healthy active tasks are still verified",
  )
  const freshSnap = await fresh.roots.snapshot("r")
  assert.equal(freshSnap.tasks.find((t) => t.id === "T-1")!.stalledReason, "worker session missing")
})

test("hydrate leaves healthy active tasks, researchers and terminal tasks untouched and writes nothing when nothing is stalled", async () => {
  const deps = baseDeps()
  deps.sessionsData.set("w1", {
    id: "w1",
    agent: "crew-developer",
    directory: WT("T-1"),
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } },
  })
  deps.sessionsData.set("rv2", {
    id: "rv2",
    agent: "crew-reviewer",
    directory: WT("T-2"),
    metadata: { crew: { rootID: "r", taskID: "T-2", role: "reviewer", parentID: "r" } },
  })
  deps.sessionsData.set("qa4", {
    id: "qa4",
    agent: "crew-qa",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-4", role: "qa", parentID: "r" } },
  })
  deps.sessionsData.set("res5", {
    id: "res5",
    agent: "crew-researcher",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-5", role: "researcher", parentID: "r" } },
  })
  const tasks = [
    storedTask("T-1", { stage: "building", workerSessionID: "w1", worktree: wt("T-1") }),
    storedTask("T-2", { stage: "reviewing", reviewerSessionID: "rv2", review: { verdict: "pending", notes: "", round: 1 }, worktree: wt("T-2") }),
    storedTask("T-3", { stage: "review_passed", review: { verdict: "pass", notes: "ok", round: 1 }, worktree: wt("T-3") }),
    storedTask("T-4", { stage: "qa_running", qaSessionID: "qa4", merge: { commit: SHA }, worktree: wt("T-4"), qa: { status: "running", commands: [], notes: "" } }),
    storedTask("T-5", { stage: "building", role: "researcher", workerSessionID: "res5" }),
    storedTask("T-6", { stage: "done", workerSessionID: "gone", worktree: wt("T-6") }),
    storedTask("T-7", { stage: "abandoned", workerSessionID: "gone", worktree: wt("T-7") }),
    storedTask("T-8", { stage: "failed", failure: "boom", workerSessionID: "gone", worktree: wt("T-8") }),
    storedTask("T-9", { stage: "building", health: "stalled", stalledReason: "worker failed", workerSessionID: "gone", worktree: wt("T-9") }),
  ]
  seedStored(deps, tasks)
  deps.gitResults.push({ code: 0, stdout: "true\n", stderr: "" }) // T-1
  deps.gitResults.push({ code: 0, stdout: "true\n", stderr: "" }) // T-2
  deps.gitResults.push({ code: 0, stdout: "true\n", stderr: "" }) // T-3

  const { roots, engine } = boot(deps)
  await roots.hydrate("r")

  assert.deepEqual(
    deps.gitCalls.map((c) => ({ args: c.args, cwd: c.cwd })),
    [
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-1") },
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-2") },
      { args: ["rev-parse", "--is-inside-work-tree"], cwd: WT("T-3") },
    ],
    "only tasks with worktrees in building/reviewing/review_passed are checked; T-9 is already stalled",
  )
  const snap = await roots.snapshot("r")
  for (const orig of tasks) {
    const current = snap.tasks.find((t) => t.id === orig.id)!
    assert.equal(current.health, orig.health, orig.id)
    assert.equal(current.stalledReason, orig.stalledReason, orig.id)
    assert.equal(current.time.updatedAt, 10, `${orig.id} untouched`)
  }
  assert.equal(snap.tasks.find((t) => t.id === "T-9")!.stalledReason, "worker failed")

  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 0, "no wake when nothing stalled")
  assert.equal(deps.storageSets.length, 0, "no persist when nothing changed")
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.worktreeRecords.length, 0)
  assert.equal(deps.worktreeRemoves.length, 0)
  assert.equal(deps.prompts.length, 0)
  assert.equal(deps.interrupts.length, 0)
})
