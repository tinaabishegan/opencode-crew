import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { applyTask } from "../../src/crew/state.ts"
import { abandonTask, newTask, retryTask } from "../../src/crew/tasks.ts"
import { developerSessionPermissions } from "../../src/crew/worktrees.ts"
import { crewToolDefs } from "../../src/tools.ts"
import { act } from "../../src/index.ts"
import type { CrewTask, TaskStage } from "../../src/crew/types.ts"

const WT_DIR = "C:/fake/worktrees/t-1-add-api-tests"
const BRANCH = "crew/T-1-add-api-tests"
const SHA = "abc1234def5678901234567890abcdef12345678"
const QA_TAIL = "FAIL tests/api.test.ts\nAssertionError: expected 2 to be 3\n    at retry.test.ts:10:5"
const FAILURE = `QA command failed: npm test (exit 1)\n${QA_TAIL}`

function setup(config?: unknown) {
  const deps = createFakeDeps({ directory: "D:/proj", projectID: "proj_hub" })
  deps.modelsData = [
    { providerID: "go", id: "deepseek-v4.1-flash-1214" },
    { providerID: "go", id: "deepseek-v4.1-pro" },
  ]
  deps.sessionsData.set("r", {
    id: "r",
    title: "Auth refactor",
    agent: "build",
    directory: "D:/proj",
    projectID: "proj_1",
    model: { providerID: "go", id: "deepseek-v4.1-pro" },
  })
  deps.sessionsData.set("w1", {
    id: "w1",
    title: "@add-api-tests",
    agent: "crew-developer",
    directory: WT_DIR,
    projectID: "proj_1",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r", label: "add-api-tests" } },
  })
  deps.sessionsData.set("rv1", {
    id: "rv1",
    title: "@review-t-1",
    agent: "crew-reviewer",
    directory: WT_DIR,
    projectID: "proj_1",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "reviewer", parentID: "r", label: "review-t-1" } },
  })
  deps.sessionsData.set("qa1", {
    id: "qa1",
    title: "@qa-t-1",
    agent: "crew-qa",
    directory: "D:/proj",
    projectID: "proj_1",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "qa", parentID: "r", label: "qa-t-1" } },
  })
  if (config !== undefined) {
    deps.files.set(join("D:/proj", ".opencode", "crew.json"), JSON.stringify(config))
  }
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

async function seedTask(ctx: ReturnType<typeof setup>, over: Partial<CrewTask> = {}) {
  const root = await ctx.roots.hydrate("r")
  const task: CrewTask = {
    ...newTask({ id: "T-1", rootID: "r", title: "Add API tests", brief: "Write API tests for the retry endpoint.", files: ["tests/api.test.ts"], now: 10 }),
    stage: "failed",
    health: "ok",
    attempt: 1,
    failure: FAILURE,
    review: { verdict: "pass", notes: "Looks good.", round: 1 },
    merge: { commit: SHA },
    qa: {
      status: "failed",
      commands: [{ command: "npm test", exitCode: 1, outputTail: QA_TAIL }],
      agentOnly: false,
      notes: "",
    },
    workerSessionID: "w1",
    reviewerSessionID: "rv1",
    qaSessionID: "qa1",
    worktree: { name: "t-1-add-api-tests", branch: BRANCH, directory: WT_DIR, target: "main" },
    ...over,
  }
  applyTask(root, task)
  return { root, task }
}

const hub = (ctx: ReturnType<typeof setup>) => ({ deps: ctx.deps, roots: ctx.roots, engine: ctx.engine }) as never as Parameters<typeof act>[0]

async function flushWakes(ctx: ReturnType<typeof setup>): Promise<void> {
  await ctx.engine.flushWakes()
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("abandonTask marks any non-terminal task abandoned and clears stall markers; terminal tasks are a no-op", () => {
  for (const stage of ["building", "reviewing", "review_passed", "qa_running", "merging", "failed"] as TaskStage[]) {
    const t = newTask({ id: "T-1", rootID: "r", title: "T", brief: "B", now: 1 })
    t.stage = stage
    t.health = "stalled"
    t.stalledReason = "worker failed"
    assert.equal(abandonTask(t, 55), true, stage)
    assert.equal(t.stage, "abandoned", stage)
    assert.equal(t.health, "ok", stage)
    assert.equal(t.stalledReason, undefined, stage)
    assert.equal(t.time.updatedAt, 55, stage)
  }
  for (const stage of ["done", "abandoned"] as TaskStage[]) {
    const t = newTask({ id: "T-2", rootID: "r", title: "T", brief: "B", now: 1 })
    t.stage = stage
    const before = JSON.stringify(t)
    assert.equal(abandonTask(t, 99), false, stage)
    assert.equal(JSON.stringify(t), before, stage)
  }
})

test("retryTask clears stale role session ids so an old session cannot act for the new attempt", () => {
  const t = newTask({ id: "T-1", rootID: "r", title: "T", brief: "B", now: 1 })
  t.stage = "failed"
  t.failure = "QA failed"
  t.workerSessionID = "w1"
  t.reviewerSessionID = "rv1"
  t.qaSessionID = "qa1"
  assert.equal(retryTask(t, 42), true)
  assert.equal(t.stage, "building")
  assert.equal(t.workerSessionID, undefined)
  assert.equal(t.reviewerSessionID, undefined)
  assert.equal(t.qaSessionID, undefined)
})

// ---------------------------------------------------------------------------
// crew_retry
// ---------------------------------------------------------------------------

test("crew_retry on a failed QA task starts attempt 2 with a fresh worktree and worker session, putting the failure tail and notes in the brief", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)

  const defs = crewToolDefs(engine)
  const retryTool = defs.find((d) => d.name === "retry")
  const abandonTool = defs.find((d) => d.name === "abandon")
  assert.ok(retryTool, "crew_retry tool registered")
  assert.ok(abandonTool, "crew_abandon tool registered")
  const schema = retryTool!.input as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(schema.required, ["taskID"])
  assert.ok("notes" in schema.properties)

  // The old branch is already gone: `git branch -D` fails and must be ignored.
  deps.gitResults.push({ code: 1, stdout: "", stderr: `error: branch '${BRANCH}' not found.` })

  const res = await engine.retryHandler("r", { taskID: "T-1", notes: "Fix the retry handler race" })
  assert.equal(res.ok, true, res.content)
  assert.ok(res.content.includes("attempt 2"), res.content)
  assert.ok(res.content.includes(BRANCH), res.content)

  // The crew_retry tool is wired to the same handler (the task is now healthy and active, so it is refused).
  const viaTool = await retryTool!.execute({ taskID: "T-1" }, { sessionID: "r" })
  assert.ok(viaTool.content.includes("T-1") && viaTool.content.includes("building"), viaTool.content)

  // Old sessions interrupted, old worktree removed, old branch deleted, fresh worktree + branch created.
  assert.deepEqual(deps.interrupts, ["w1", "rv1", "qa1"])
  assert.deepEqual(deps.worktreeRemoves, [{ projectID: "proj_1", directory: WT_DIR, force: true }])
  assert.deepEqual(
    deps.gitCalls.map((c) => ({ args: c.args, cwd: c.cwd })),
    [
      { args: ["branch", "-D", BRANCH], cwd: "D:/proj" },
      { args: ["checkout", "-b", BRANCH, "main"], cwd: WT_DIR },
    ],
  )
  assert.equal(deps.worktreeRecords.length, 1, "one fresh worktree was created")
  assert.deepEqual(deps.worktreeRecords[0], { projectID: "proj_1", directory: WT_DIR, strategy: "git", name: "t-1-add-api-tests" })

  assert.equal(deps.createdSessions.length, 1)
  const worker = deps.createdSessions[0]
  assert.equal(worker.agent, "crew-developer")
  assert.equal(worker.title, "@add-api-tests")
  assert.equal(worker.directory, WT_DIR)
  assert.deepEqual(worker.model, { providerID: "go", id: "deepseek-v4.1-pro" })
  assert.deepEqual(worker.metadata, { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r", label: "add-api-tests" } })
  assert.deepEqual(worker.permissions, developerSessionPermissions())

  assert.equal(deps.prompts.length, 1)
  assert.equal(deps.prompts[0].sessionID, worker.id)
  const prompt = deps.prompts[0].text
  for (const part of [
    "Write API tests for the retry endpoint.",
    "QA command failed: npm test (exit 1)",
    "AssertionError: expected 2 to be 3",
    "retry.test.ts:10:5",
    "Fix the retry handler race",
    "attempt 2",
    BRANCH,
    "@crew-develop",
  ]) {
    assert.ok(prompt.toLowerCase().includes(part.toLowerCase()), `retry brief mentions ${part}: ${prompt}`)
  }

  const snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "building")
  assert.equal(task.health, "ok")
  assert.equal(task.attempt, 2)
  assert.deepEqual(task.attempts, [{ attempt: 1, failure: FAILURE, at: deps.clock.now }])
  assert.equal(task.failure, undefined)
  assert.equal(task.stalledReason, undefined)
  assert.equal(task.review, undefined)
  assert.equal(task.merge, undefined)
  assert.equal(task.qa, undefined)
  assert.equal(task.workerSessionID, worker.id)
  assert.equal(task.reviewerSessionID, undefined)
  assert.equal(task.qaSessionID, undefined)
  assert.deepEqual(task.worktree, { name: "t-1-add-api-tests", branch: BRANCH, directory: WT_DIR, target: "main" })
  assert.deepEqual(task.model, { providerID: "go", id: "deepseek-v4.1-pro" })
  assert.ok(task.brief.startsWith("Write API tests for the retry endpoint."), task.brief)
  assert.ok(task.brief.includes("AssertionError: expected 2 to be 3"), task.brief)
  assert.ok(task.brief.includes("Fix the retry handler race"), task.brief)

  const agent = snap.agents.find((a) => a.sessionID === worker.id)
  assert.ok(agent, "the new worker appears in the tree immediately")
  assert.equal(agent!.role, "developer")
  assert.equal(agent!.name, "@add-api-tests")
  assert.equal(agent!.taskID, "T-1")
  assert.equal(agent!.parentID, "r")
  assert.deepEqual(agent!.worktree, { name: "t-1-add-api-tests", branch: BRANCH, directory: WT_DIR })
  assert.ok(snap.feed.some((f) => f.text.includes("attempt 2") && f.text.includes("T-1")), "feed records the retry")
  const stored = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
  assert.equal(stored.tasks[0].attempt, 2)
  assert.equal(stored.tasks[0].stage, "building")
  assert.ok(deps.published.some((p) => p.event === "changed" && p.data?.rootID === "r"))

  await flushWakes(ctx)
  assert.equal(deps.synthetics.length, 1)
  const wake = deps.synthetics[0]
  assert.equal(wake.sessionID, "r")
  for (const part of ["T-1", "attempt 2", BRANCH, "@add-api-tests"]) {
    assert.ok(wake.text.includes(part), `retry wake mentions ${part}: ${wake.text}`)
  }
})

test("crew_retry keeps a devops task on the devops role, agent, model and a fresh worktree", async () => {
  const ctx = setup({ merge: { target: "main" }, roles: { devops: { model: "go/deepseek-v4.1-flash-1214" } } })
  const { deps, roots, engine } = ctx
  const opsDir = "C:/fake/worktrees/t-1-add-ci-workflow"
  const opsBranch = "crew/T-1-add-ci-workflow"
  await seedTask(ctx, {
    title: "Add CI workflow",
    brief: "Add CI that runs lint and tests on pull requests.",
    files: [".github/workflows/ci.yml"],
    role: "devops",
    workerSessionID: "w1",
    worktree: { name: "t-1-add-ci-workflow", branch: opsBranch, directory: opsDir, target: "main" },
  })
  deps.gitResults.push({ code: 1, stdout: "", stderr: `error: branch '${opsBranch}' not found.` })

  const res = await engine.retryHandler("r", { taskID: "T-1", notes: "Pin actions to full commit SHAs." })
  assert.equal(res.ok, true, res.content)
  assert.equal(res.data?.role, "devops")
  assert.equal(res.data?.branch, opsBranch)

  assert.deepEqual(deps.interrupts, ["w1", "rv1", "qa1"])
  assert.equal(deps.worktreeRecords.length, 1, "devops retry creates a fresh worktree")
  assert.equal(deps.createdSessions.length, 1)
  const worker = deps.createdSessions[0]
  assert.equal(worker.agent, "crew-devops")
  assert.equal(worker.model?.id, "deepseek-v4.1-flash-1214", "uses roles.devops.model")
  assert.deepEqual(worker.metadata, { crew: { rootID: "r", taskID: "T-1", role: "devops", parentID: "r", label: "add-ci-workflow" } })
  assert.deepEqual(worker.permissions, developerSessionPermissions())
  const prompt = deps.prompts[0].text
  for (const part of ["@crew-devops", "attempt 2", "Pin actions to full commit SHAs.", "Add CI that runs lint and tests on pull requests.", opsBranch]) {
    assert.ok(prompt.includes(part), `devops retry brief mentions ${part}: ${prompt}`)
  }
  assert.ok(!prompt.includes("@crew-develop"), "devops retry does not switch to the developer skill")

  const snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.role, "devops")
  assert.equal(task.stage, "building")
  assert.equal(task.attempt, 2)
  assert.equal(task.workerSessionID, worker.id)
  assert.equal(task.worktree?.branch, opsBranch)
  const agent = snap.agents.find((a) => a.sessionID === worker.id)!
  assert.equal(agent.role, "devops")
  assert.equal(agent.agent, "crew-devops")
})

test("crew_retry works for a stalled task with a missing worker session, ignores interrupt errors and records the stall reason", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx, {
    stage: "building",
    health: "stalled",
    stalledReason: "worker session missing",
    failure: undefined,
    review: undefined,
    merge: undefined,
    qa: undefined,
    workerSessionID: "gone",
    reviewerSessionID: undefined,
    qaSessionID: undefined,
  })
  const attempted: string[] = []
  deps.sessions.interrupt = async (sessionID: string) => {
    attempted.push(sessionID)
    throw new Error("session not found")
  }

  const res = await engine.retryHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, true, res.content)
  assert.deepEqual(attempted, ["gone"], "interrupt was attempted once and its error ignored")
  assert.equal(deps.createdSessions.length, 1)
  const worker = deps.createdSessions[0]
  const prompt = deps.prompts[0].text
  assert.equal(deps.prompts[0].sessionID, worker.id)
  assert.ok(prompt.includes("worker session missing"), prompt)
  assert.ok(prompt.includes("Write API tests for the retry endpoint."), prompt)

  const snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "building")
  assert.equal(task.health, "ok")
  assert.equal(task.attempt, 2)
  assert.equal(task.stalledReason, undefined)
  assert.equal(task.failure, undefined)
  assert.deepEqual(task.attempts, [{ attempt: 1, failure: "worker session missing", at: deps.clock.now }])
  assert.equal(task.workerSessionID, worker.id)
  assert.ok(task.brief.includes("worker session missing"), task.brief)

  await flushWakes(ctx)
  assert.equal(deps.synthetics.length, 1)
  assert.ok(deps.synthetics[0].text.includes("attempt 2"), deps.synthetics[0].text)
})

test("crew_retry on done, abandoned or healthy active tasks is a no-op with a message naming the current state", async () => {
  for (const stage of ["done", "abandoned", "building", "reviewing", "review_passed", "qa_running"] as TaskStage[]) {
    const ctx = setup({ merge: { target: "main" } })
    const { deps, roots, engine } = ctx
    await seedTask(ctx, stage === "done" ? { stage, health: "ok", failure: undefined, stalledReason: undefined } : { stage, health: "ok", failure: undefined, stalledReason: undefined })
    const before = await roots.snapshot("r")
    const res = await engine.retryHandler("r", { taskID: "T-1", notes: "please" })
    assert.equal(res.ok, false, stage)
    assert.ok(res.content.includes("T-1"), `${stage}: ${res.content}`)
    assert.ok(res.content.toLowerCase().includes(stage === "done" ? "done" : stage === "abandoned" ? "abandoned" : stage), `${stage}: ${res.content}`)
    assert.equal(deps.gitCalls.length, 0, `${stage}: no git calls`)
    assert.equal(deps.interrupts.length, 0, `${stage}: no interrupts`)
    assert.equal(deps.worktreeRemoves.length, 0, `${stage}: no worktree removals`)
    assert.equal(deps.createdSessions.length, 0, `${stage}: no sessions created`)
    assert.equal(deps.prompts.length, 0, `${stage}: no prompts`)
    await flushWakes(ctx)
    assert.equal(deps.synthetics.length, 0, `${stage}: no wakes`)
    const after = await roots.snapshot("r")
    assert.equal(after.version, before.version, `${stage}: version unchanged`)
    assert.deepEqual(after.tasks[0], before.tasks[0], `${stage}: task unchanged`)
  }
})

test("crew_retry refuses unknown tasks, missing taskID and non-coordinator callers without changing anything", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  const before = await roots.snapshot("r")

  const unknown = await engine.retryHandler("r", { taskID: "T-9" })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.content.includes("T-9"), unknown.content)
  const missing = await engine.retryHandler("r", {})
  assert.equal(missing.ok, false)
  assert.ok(/taskID/i.test(missing.content), missing.content)
  const workerCaller = await engine.retryHandler("w1", { taskID: "T-1" })
  assert.equal(workerCaller.ok, false)
  assert.ok(/coordinator/i.test(workerCaller.content), workerCaller.content)

  assert.equal(deps.gitCalls.length, 0)
  assert.equal(deps.interrupts.length, 0)
  assert.equal(deps.worktreeRemoves.length, 0)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal((await roots.snapshot("r")).version, before.version)
})

test("crew_retry refuses when the role model is unavailable, before touching sessions or worktrees", async () => {
  const ctx = setup({ merge: { target: "main" }, model: "go/missing-model" })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  const before = await roots.snapshot("r")

  const res = await engine.retryHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, false)
  assert.ok(res.content.includes("go/missing-model"), res.content)
  assert.equal(deps.interrupts.length, 0)
  assert.equal(deps.worktreeRemoves.length, 0)
  assert.equal(deps.gitCalls.length, 0)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal((await roots.snapshot("r")).version, before.version)
})

// ---------------------------------------------------------------------------
// crew_abandon
// ---------------------------------------------------------------------------

test("crew_abandon interrupts the task's sessions, removes its worktree and marks the task abandoned; a second abandon is a no-op", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx, { stage: "reviewing", health: "ok", review: { verdict: "pending", notes: "", round: 1 }, merge: undefined, qa: undefined })
  const tool = crewToolDefs(engine).find((d) => d.name === "abandon")!
  const schema = tool.input as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(schema.required, ["taskID"])
  assert.ok("reason" in schema.properties)

  const res = await tool.execute({ taskID: "T-1", reason: "No longer needed" }, { sessionID: "r" })
  assert.ok(res.content.includes("Abandoned T-1"), res.content)
  assert.ok(res.content.includes("No longer needed"), res.content)
  assert.deepEqual(deps.interrupts, ["w1", "rv1", "qa1"])
  assert.deepEqual(deps.worktreeRemoves, [{ projectID: "proj_1", directory: WT_DIR, force: true }])
  assert.equal(deps.gitCalls.length, 0, "the branch is kept, not deleted")
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.prompts.length, 0)

  let snap = await roots.snapshot("r")
  let task = snap.tasks[0]
  assert.equal(task.stage, "abandoned")
  assert.equal(task.health, "ok")
  assert.equal(task.stalledReason, undefined)
  assert.ok(snap.feed.some((f) => f.kind === "gate" && f.text.includes("Abandoned T-1") && f.text.includes("No longer needed")), "feed records the abandon")
  assert.ok(deps.published.some((p) => p.event === "changed" && p.data?.rootID === "r"))
  const stored = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
  assert.equal(stored.tasks[0].stage, "abandoned")

  const version = snap.version
  const again = await tool.execute({ taskID: "T-1" }, { sessionID: "r" })
  assert.ok(/already abandoned/i.test(again.content), again.content)
  assert.equal(deps.interrupts.length, 3, "no extra interrupts")
  assert.equal(deps.worktreeRemoves.length, 1, "no extra worktree removal")
  snap = await roots.snapshot("r")
  assert.equal(snap.version, version, "a second abandon changes nothing")
  task = snap.tasks[0]
  assert.equal(task.stage, "abandoned")
})

test("crew_abandon works for every non-terminal stage (including failed/stalled) and refuses done, unknown, missing taskID and non-coordinator callers", async () => {
  for (const stage of ["building", "reviewing", "review_passed", "qa_running", "failed"] as TaskStage[]) {
    const ctx = setup({ merge: { target: "main" } })
    const { deps, roots, engine } = ctx
    await seedTask(ctx, { stage, health: stage === "qa_running" ? "stalled" : "ok", failure: stage === "failed" ? "boom" : undefined, stalledReason: stage === "qa_running" ? "qa run failed" : undefined })
    const res = await engine.abandonHandler("r", { taskID: "T-1" })
    assert.equal(res.ok, true, `${stage}: ${res.content}`)
    const snap = await roots.snapshot("r")
    assert.equal(snap.tasks[0].stage, "abandoned", stage)
    assert.equal(snap.tasks[0].health, "ok", stage)
    assert.equal(snap.tasks[0].stalledReason, undefined, stage)
    assert.equal(deps.worktreeRemoves.length, 1, stage)
    assert.deepEqual(deps.interrupts, ["w1", "rv1", "qa1"], stage)
  }

  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx, { stage: "done", failure: undefined })
  const before = await roots.snapshot("r")
  const done = await engine.abandonHandler("r", { taskID: "T-1" })
  assert.equal(done.ok, false)
  assert.ok(/done/i.test(done.content) && done.content.includes("T-1"), done.content)
  assert.equal(deps.interrupts.length, 0)
  assert.equal(deps.worktreeRemoves.length, 0)

  const unknown = await engine.abandonHandler("r", { taskID: "T-9" })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.content.includes("T-9"), unknown.content)
  const missing = await engine.abandonHandler("r", {})
  assert.equal(missing.ok, false)
  assert.ok(/taskID/i.test(missing.content), missing.content)
  const workerCaller = await engine.abandonHandler("w1", { taskID: "T-1" })
  assert.equal(workerCaller.ok, false)
  assert.ok(/coordinator/i.test(workerCaller.content), workerCaller.content)
  assert.equal(deps.gitCalls.length, 0)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal((await roots.snapshot("r")).version, before.version, "refusals change nothing")
})

test("crew_abandon ignores session interrupt errors and still removes the worktree and abandons", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx, { stage: "reviewing", health: "ok", review: { verdict: "pending", notes: "", round: 1 }, merge: undefined, qa: undefined })
  const attempted: string[] = []
  deps.sessions.interrupt = async (sessionID: string) => {
    attempted.push(sessionID)
    throw new Error("already stopped")
  }
  const res = await engine.abandonHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, true, res.content)
  assert.deepEqual(attempted, ["w1", "rv1", "qa1"])
  assert.equal((await roots.snapshot("r")).tasks[0].stage, "abandoned")
  assert.equal(deps.worktreeRemoves.length, 1)
})

// ---------------------------------------------------------------------------
// RPC act
// ---------------------------------------------------------------------------

test("RPC act retry and abandon operate on the root of sessionID and return ActResult", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots } = ctx
  await seedTask(ctx)

  // Called with a worker's session id: the root is resolved and the retry runs as the coordinator.
  const retried = await act(hub(ctx), {
    sessionID: "w1",
    action: "retry",
    targetID: "T-1",
    payload: { taskID: "T-1", notes: "Handle the 500 case too" },
  })
  assert.deepEqual(retried, { ok: true })
  let snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "building")
  assert.equal(snap.tasks[0].attempt, 2)
  assert.ok(snap.tasks[0].brief.includes("Handle the 500 case too"), snap.tasks[0].brief)
  assert.equal(deps.createdSessions.length, 1)
  const newWorker = deps.createdSessions[0]

  const abandoned = await act(hub(ctx), {
    sessionID: "r",
    action: "abandon",
    targetID: "T-1",
    payload: { taskID: "T-1", reason: "Stop here" },
  })
  assert.deepEqual(abandoned, { ok: true })
  snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "abandoned")
  assert.ok(deps.interrupts.includes(newWorker.id), "abandon interrupts the retried worker")

  const refused = await act(hub(ctx), { sessionID: "r", action: "retry", targetID: "T-1", payload: { taskID: "T-1" } })
  assert.equal(refused.ok, false)
  assert.ok(typeof refused.error === "string" && /abandoned/i.test(refused.error), String(refused.error))
  const noTarget = await act(hub(ctx), { sessionID: "r", action: "retry", payload: {} })
  assert.equal(noTarget.ok, false)
  assert.ok(typeof noTarget.error === "string" && /taskID|targetID/i.test(noTarget.error), String(noTarget.error))
  const noSession = await act(hub(ctx), { sessionID: "", action: "abandon", targetID: "T-1" })
  assert.equal(noSession.ok, false)
  assert.equal((await roots.snapshot("r")).tasks[0].stage, "abandoned")
})
