import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { startObserver, engineHandlers } from "../../src/crew/observe.ts"
import { beginReview, newTask, recordVerdict } from "../../src/crew/tasks.ts"
import { crewToolDefs } from "../../src/tools.ts"
import type { CrewEvent, CrewTask } from "../../src/crew/types.ts"

const FLASH = "go/deepseek-v4.1-flash-1214"
const PRO = "go/deepseek-v4.1-pro"
const WT_DIR = "C:/fake/worktrees/t-1-add-api-tests"

let seq = 0
const ev = (type: string, data: Record<string, unknown>, at = 1): CrewEvent => ({ id: `rev-${type}-${++seq}`, type, at, data })
const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (cond()) return
    await tick(5)
  }
  throw new Error("timed out waiting for condition")
}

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
  if (config !== undefined) {
    deps.files.set(join("D:/proj", ".opencode", "crew.json"), JSON.stringify(config))
  }
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

function cleanGit(deps: ReturnType<typeof createFakeDeps>, count = "2\n"): void {
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: count, stderr: "" })
}

async function dispatch(ctx: ReturnType<typeof setup>, title = "Add API tests", brief = "Write API tests for the retry endpoint.") {
  const res = await ctx.engine.dispatch("r", { title, brief })
  assert.equal(res.ok, true, res.content)
  return res
}

// ---------------------------------------------------------------------------
// Pure task helpers
// ---------------------------------------------------------------------------

test("beginReview and recordVerdict run the review round state machine", () => {
  const t: CrewTask = newTask({ id: "T-1", rootID: "r", title: "Add tests", brief: "Do it", now: 10 })
  assert.equal(recordVerdict(t, "pass", "n", 20), null, "not reviewing yet")

  assert.equal(beginReview(t, 15), true)
  assert.equal(t.stage, "reviewing")
  assert.deepEqual(t.review, { verdict: "pending", notes: "", round: 1 })
  assert.equal(t.time.updatedAt, 15)
  assert.equal(beginReview(t, 16), false, "already reviewing")

  assert.equal(recordVerdict(t, "fail", "  missing test for empty input  ", 20, 2), "fix_requested")
  assert.equal(t.stage, "building")
  assert.deepEqual(t.review, { verdict: "fail", notes: "missing test for empty input", round: 1 })
  assert.equal(t.time.updatedAt, 20)

  assert.equal(beginReview(t, 30), true)
  assert.deepEqual(t.review, { verdict: "pending", notes: "", round: 2 })
  assert.equal(recordVerdict(t, "fail", "still missing", 40, 2), "failed")
  assert.equal(t.stage, "failed")
  assert.deepEqual(t.review, { verdict: "fail", notes: "still missing", round: 2 })
  assert.equal(t.failure, "Review still failing after 2 rounds")
  assert.equal(recordVerdict(t, "pass", "late", 50, 2), null, "failed is out of reviewing")
  assert.equal(t.stage, "failed")

  const p = newTask({ id: "T-2", rootID: "r", title: "Two", brief: "B", now: 1 })
  assert.equal(beginReview(p, 2), true)
  assert.equal(recordVerdict(p, "pass", "looks good", 3, 2), "review_passed")
  assert.equal(p.stage, "review_passed")
  assert.deepEqual(p.review, { verdict: "pass", notes: "looks good", round: 1 })
  assert.equal(beginReview(p, 4), false, "review_passed cannot re-enter review")

  const one = newTask({ id: "T-3", rootID: "r", title: "Three", brief: "B", now: 1 })
  beginReview(one, 2)
  assert.equal(recordVerdict(one, "fail", "no", 3, 1), "failed", "maxRounds 1 fails on the first failed round")
  assert.equal(one.failure, "Review still failing after 1 round")
})

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

test("happy path: worker finish wakes the coordinator, crew_review starts a reviewer, a pass verdict wakes it again", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  const workerRes = await dispatch(ctx)
  const workerID = workerRes.data!.sessionID
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    // A session-scoped reviewer model override applies to the reviewer session.
    const override = await engine.model("r", { role: "reviewer", model: FLASH })
    assert.equal(override.ok, true, override.content)

    deps.push(ev("session.execution.succeeded", { sessionID: workerID }))
    await tick(30)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1)
    const wake = deps.synthetics[0]
    assert.equal(wake.sessionID, "r")
    for (const part of ["finished", "T-1", "@add-api-tests", "crew_review", "crew/T-1-add-api-tests"]) {
      assert.ok(wake.text.includes(part), `worker finish wake mentions ${part}: ${wake.text}`)
    }

    cleanGit(deps)
    const review = await engine.reviewHandler("r", { taskID: "T-1", focus: "error handling" })
    assert.equal(review.ok, true, review.content)
    assert.equal(review.status, "reviewing")
    assert.equal(deps.createdSessions.length, 2)
    const reviewer = deps.createdSessions[1]
    assert.equal(review.reviewID, reviewer.id)

    assert.deepEqual(deps.gitCalls.slice(-2), [
      { args: ["status", "--porcelain"], cwd: WT_DIR },
      { args: ["rev-list", "--count", "main..HEAD"], cwd: WT_DIR },
    ])

    assert.equal(reviewer.title, "@review-t-1")
    assert.equal(reviewer.agent, "crew-reviewer")
    assert.deepEqual(reviewer.model, { providerID: "go", id: "deepseek-v4.1-flash-1214" })
    assert.equal(reviewer.directory, WT_DIR)
    assert.deepEqual(reviewer.metadata, {
      crew: { rootID: "r", taskID: "T-1", role: "reviewer", parentID: "r", label: "review-t-1" },
    })

    assert.equal(deps.prompts.length, 2)
    assert.equal(deps.prompts[1].sessionID, reviewer.id)
    const prompt = deps.prompts[1].text
    for (const part of [
      "@crew-review",
      "git diff main...HEAD",
      "crew_verdict",
      "T-1",
      "round 1 of 2",
      "error handling",
      WT_DIR,
      "Write API tests for the retry endpoint.",
    ]) {
      assert.ok(prompt.includes(part), `reviewer prompt mentions ${part}: ${prompt}`)
    }

    let snap = await roots.snapshot("r")
    let task = snap.tasks[0]
    assert.equal(task.stage, "reviewing")
    assert.deepEqual(task.review, { verdict: "pending", notes: "", round: 1 })
    assert.equal(task.reviewerSessionID, reviewer.id)
    const rAgent = snap.agents.find((a) => a.sessionID === reviewer.id)!
    assert.ok(rAgent, "reviewer appears in the snapshot as soon as it is created")
    assert.equal(rAgent.role, "reviewer")
    assert.equal(rAgent.name, "@review-t-1")
    assert.equal(rAgent.parentID, "r")
    assert.equal(rAgent.taskID, "T-1")
    assert.deepEqual(rAgent.worktree, { name: "t-1-add-api-tests", branch: "crew/T-1-add-api-tests", directory: WT_DIR })
    assert.ok(snap.feed.some((f) => f.text.includes("Review round 1") && f.text.includes("T-1")), "feed shows review start")

    const defs = crewToolDefs(engine)
    const verdictTool = defs.find((d) => d.name === "verdict")
    assert.ok(verdictTool, "crew_verdict tool registered")
    const schema = verdictTool!.input as {
      properties: { taskID: Record<string, unknown>; verdict: { enum: string[] }; notes: Record<string, unknown>; checks: { type: string } }
      required: string[]
    }
    assert.deepEqual(schema.required, ["taskID", "verdict", "notes"])
    assert.deepEqual(schema.properties.verdict.enum, ["pass", "fail"])
    assert.equal(schema.properties.checks.type, "array")
    const reviewTool = defs.find((d) => d.name === "review")
    assert.ok(reviewTool, "crew_review tool registered")

    const res = await verdictTool!.execute({ taskID: "T-1", verdict: "pass", notes: "Looks good; tests cover retries." }, { sessionID: reviewer.id })
    assert.ok(/passed/i.test(res.content), res.content)

    snap = await roots.snapshot("r")
    task = snap.tasks[0]
    assert.equal(task.stage, "review_passed")
    assert.deepEqual(task.review, { verdict: "pass", notes: "Looks good; tests cover retries.", round: 1 })

    await engine.flushWakes()
    const passWake = deps.synthetics[deps.synthetics.length - 1]
    assert.equal(passWake.sessionID, "r")
    assert.ok(passWake.text.includes("passed"), passWake.text)
    assert.ok(passWake.text.includes("T-1"), passWake.text)
    assert.ok(passWake.text.includes("crew_merge"), passWake.text)
    assert.ok(passWake.text.includes("Looks good"), passWake.text)
  } finally {
    stop()
  }
})

// ---------------------------------------------------------------------------
// Fail loop + max rounds
// ---------------------------------------------------------------------------

test("fail loop: a fail verdict prompts the developer with the notes and the next worker finish re-dispatches the reviewer; maxRounds fails the task", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  const workerRes = await dispatch(ctx)
  const workerID = workerRes.data!.sessionID
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("session.execution.succeeded", { sessionID: workerID }))
    await tick(30)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1)

    cleanGit(deps)
    const first = await engine.reviewHandler("r", { taskID: "T-1" })
    assert.equal(first.ok, true, first.content)
    assert.equal(first.status, "reviewing")
    const reviewer1 = deps.createdSessions[1]

    const verdictTool = crewToolDefs(engine).find((d) => d.name === "verdict")!
    const fail1 = await verdictTool.execute({ taskID: "T-1", verdict: "fail", notes: "Missing a test for empty input." }, { sessionID: reviewer1.id })
    assert.ok(/changes requested/i.test(fail1.content), fail1.content)

    let snap = await roots.snapshot("r")
    assert.equal(snap.tasks[0].stage, "building")
    assert.deepEqual(snap.tasks[0].review, { verdict: "fail", notes: "Missing a test for empty input.", round: 1 })
    assert.equal(deps.prompts.length, 3)
    const fixPrompt = deps.prompts[2]
    assert.equal(fixPrompt.sessionID, workerID)
    for (const part of ["T-1", "Missing a test for empty input.", "commit", "on your branch", "round 1"]) {
      assert.ok(fixPrompt.text.includes(part), `fix prompt mentions ${part}: ${fixPrompt.text}`)
    }
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1, "a fix round under maxRounds does not wake the coordinator")

    // The developer finishes again: the plugin re-dispatches the reviewer with no crew_review call.
    cleanGit(deps)
    deps.push(ev("session.execution.succeeded", { sessionID: workerID }))
    await until(() => roots.get("r")?.tasks[0].stage === "reviewing" && deps.createdSessions.length === 3)
    const reviewer2 = deps.createdSessions[2]
    snap = await roots.snapshot("r")
    assert.equal(snap.tasks[0].stage, "reviewing")
    assert.deepEqual(snap.tasks[0].review, { verdict: "pending", notes: "", round: 2 })
    assert.equal(snap.tasks[0].reviewerSessionID, reviewer2.id)
    assert.equal(reviewer2.agent, "crew-reviewer")
    assert.equal(reviewer2.directory, WT_DIR)
    const round2Prompt = deps.prompts[deps.prompts.length - 1]
    assert.equal(round2Prompt.sessionID, reviewer2.id)
    assert.ok(round2Prompt.text.includes("round 2 of 2"), round2Prompt.text)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1, "auto re-review wakes nobody")

    const fail2 = await verdictTool.execute({ taskID: "T-1", verdict: "fail", notes: "Still missing the edge-case test." }, { sessionID: reviewer2.id })
    assert.ok(/Review still failing after 2 rounds/.test(fail2.content), fail2.content)
    snap = await roots.snapshot("r")
    const task = snap.tasks[0]
    assert.equal(task.stage, "failed")
    assert.equal(task.failure, "Review still failing after 2 rounds")
    assert.equal(task.review?.verdict, "fail")
    assert.equal(task.review?.round, 2)
    assert.equal(deps.prompts.length, 4, "no fix prompt at max rounds")

    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 2)
    const failWake = deps.synthetics[1]
    for (const part of ["Review still failing after 2 rounds", "T-1", "Still missing the edge-case test.", "crew_retry", "crew_abandon"]) {
      assert.ok(failWake.text.includes(part), `failure wake mentions ${part}: ${failWake.text}`)
    }
  } finally {
    stop()
  }
})

// ---------------------------------------------------------------------------
// Verdict identity / idempotency
// ---------------------------------------------------------------------------

test("crew_verdict refuses wrong sessions, unknown tasks and bad input, and ignores a second verdict", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  const workerRes = await dispatch(ctx)
  const workerID = workerRes.data!.sessionID
  cleanGit(deps)
  const review = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(review.status, "reviewing", review.content)
  const reviewer = deps.createdSessions[1]
  const version = (await roots.snapshot("r")).version

  const unknown = await engine.verdictHandler(reviewer.id, { taskID: "T-99", verdict: "pass", notes: "x" })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.content.includes("T-99"), unknown.content)

  const fromRoot = await engine.verdictHandler("r", { taskID: "T-1", verdict: "pass", notes: "x" })
  assert.equal(fromRoot.ok, false)
  assert.ok(/reviewer/i.test(fromRoot.content), fromRoot.content)

  const fromWorker = await engine.verdictHandler(workerID, { taskID: "T-1", verdict: "pass", notes: "x" })
  assert.equal(fromWorker.ok, false)
  assert.ok(/reviewer/i.test(fromWorker.content), fromWorker.content)

  const badVerdict = await engine.verdictHandler(reviewer.id, { taskID: "T-1", verdict: "maybe", notes: "x" })
  assert.equal(badVerdict.ok, false)
  assert.ok(/pass|fail/i.test(badVerdict.content), badVerdict.content)

  let snap = await roots.snapshot("r")
  assert.equal(snap.version, version, "refused verdicts do not mutate the root")
  assert.equal(snap.tasks[0].stage, "reviewing")
  assert.deepEqual(snap.tasks[0].review, { verdict: "pending", notes: "", round: 1 })

  const ok = await engine.verdictHandler(reviewer.id, { taskID: "T-1", verdict: "pass", notes: "Ship it." })
  assert.equal(ok.ok, true, ok.content)
  snap = await roots.snapshot("r")
  const versionAfterPass = snap.version
  assert.equal(snap.tasks[0].stage, "review_passed")

  const second = await engine.verdictHandler(reviewer.id, { taskID: "T-1", verdict: "fail", notes: "Changed my mind." })
  assert.equal(second.ok, false)
  assert.ok(/already|first|not under review/i.test(second.content), second.content)
  snap = await roots.snapshot("r")
  assert.equal(snap.version, versionAfterPass, "the second verdict changes nothing")
  assert.equal(snap.tasks[0].stage, "review_passed")
  assert.deepEqual(snap.tasks[0].review, { verdict: "pass", notes: "Ship it.", round: 1 })
})

// ---------------------------------------------------------------------------
// Reviewer ends without a verdict
// ---------------------------------------------------------------------------

test("a reviewer session that ends without a verdict fails the task and wakes the coordinator", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await dispatch(ctx)
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    cleanGit(deps)
    const review = await engine.reviewHandler("r", { taskID: "T-1" })
    assert.equal(review.status, "reviewing", review.content)
    const reviewer = deps.createdSessions[1]
    await engine.flushWakes()
    const before = deps.synthetics.length

    deps.push(ev("session.execution.succeeded", { sessionID: reviewer.id }))
    await until(() => roots.get("r")?.tasks[0].stage === "failed")

    const snap = await roots.snapshot("r")
    const task = snap.tasks[0]
    assert.equal(task.stage, "failed")
    assert.equal(task.failure, "reviewer finished without a verdict")
    assert.equal(task.review?.verdict, "pending")
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, before + 1)
    const wake = deps.synthetics[before]
    for (const part of ["without a verdict", "T-1", "crew_retry", "crew_abandon"]) {
      assert.ok(wake.text.includes(part), `no-verdict wake mentions ${part}: ${wake.text}`)
    }
  } finally {
    stop()
  }
})

// ---------------------------------------------------------------------------
// Worktree preconditions
// ---------------------------------------------------------------------------

test("crew_review asks the worker to commit when the worktree is dirty or has no commits, keeping the task building", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await dispatch(ctx)
  const workerID = deps.createdSessions[0].id

  deps.gitResults.push({ code: 0, stdout: " M src/auth.ts\n", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "2\n", stderr: "" })
  const dirty = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(dirty.ok, true, dirty.content)
  assert.equal(dirty.status, "waiting_for_worker")
  let snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "building")
  assert.equal(snap.tasks[0].review, undefined)
  assert.equal(snap.tasks[0].reviewerSessionID, undefined)
  assert.equal(deps.createdSessions.length, 1, "no reviewer session for a dirty worktree")
  assert.equal(deps.prompts.length, 2)
  const dirtyPrompt = deps.prompts[1]
  assert.equal(dirtyPrompt.sessionID, workerID)
  for (const part of ["T-1", "uncommitted", "commit your work on your branch", "then finish"]) {
    assert.ok(dirtyPrompt.text.toLowerCase().includes(part.toLowerCase()), `dirty prompt mentions ${part}: ${dirtyPrompt.text}`)
  }

  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "0\n", stderr: "" })
  const empty = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(empty.ok, true, empty.content)
  assert.equal(empty.status, "waiting_for_worker")
  snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "building")
  assert.equal(snap.tasks[0].review, undefined)
  assert.equal(deps.createdSessions.length, 1)
  assert.equal(deps.prompts.length, 3)
  const emptyPrompt = deps.prompts[2]
  assert.equal(emptyPrompt.sessionID, workerID)
  for (const part of ["T-1", "no commits", "main", "commit your work on your branch", "then finish"]) {
    assert.ok(emptyPrompt.text.toLowerCase().includes(part.toLowerCase()), `zero-commit prompt mentions ${part}: ${emptyPrompt.text}`)
  }
  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 0, "waiting for the worker does not wake the coordinator")
})

// ---------------------------------------------------------------------------
// Other refusals
// ---------------------------------------------------------------------------

test("crew_review refuses non-coordinator callers, unknown tasks, non-building stages, researcher tasks and an unavailable reviewer model", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  const dev = await dispatch(ctx)
  const researcher = await engine.dispatch("r", { title: "Research auth", brief: "Map auth", role: "researcher" })
  assert.equal(researcher.ok, true, researcher.content)

  const fromWorker = await engine.reviewHandler(dev.data!.sessionID, { taskID: "T-1" })
  assert.equal(fromWorker.ok, false)
  assert.ok(/coordinator/i.test(fromWorker.content), fromWorker.content)

  const unknown = await engine.reviewHandler("r", { taskID: "T-42" })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.content.includes("T-42"), unknown.content)

  const missing = await engine.reviewHandler("r", {})
  assert.equal(missing.ok, false)
  assert.ok(/taskID/i.test(missing.content), missing.content)

  const researchReview = await engine.reviewHandler("r", { taskID: "T-2" })
  assert.equal(researchReview.ok, false)
  assert.ok(/researcher/i.test(researchReview.content), researchReview.content)

  // The worker has not finished yet: refuse before inspecting git or creating a reviewer.
  const root = await roots.hydrate("r")
  const workerAgent = root.agents.get(dev.data!.sessionID)!
  const gitCallsBefore = deps.gitCalls.length
  workerAgent.state = "thinking"
  workerAgent.activity = "Thinking…"
  const busy = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(busy.ok, false)
  assert.ok(/still working|wait/i.test(busy.content), busy.content)
  assert.equal(deps.gitCalls.length, gitCallsBefore, "no git checks while the worker is still running")
  workerAgent.state = "idle"

  deps.files.set(
    join("D:/proj", ".opencode", "crew.json"),
    JSON.stringify({ merge: { target: "main" }, roles: { reviewer: { model: "go/does-not-exist" } } }),
  )
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "2\n", stderr: "" })
  const badModel = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(badModel.ok, false)
  assert.ok(badModel.content.includes("go/does-not-exist"), badModel.content)
  assert.ok(/reviewer/i.test(badModel.content), badModel.content)
  let snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "building")
  assert.equal(snap.tasks[0].review, undefined)
  assert.equal(snap.tasks[0].reviewerSessionID, undefined)
  const createdBefore = deps.createdSessions.length

  deps.files.set(join("D:/proj", ".opencode", "crew.json"), JSON.stringify({ merge: { target: "main" } }))
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "2\n", stderr: "" })
  const started = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(started.status, "reviewing", started.content)
  assert.equal(deps.createdSessions.length, createdBefore + 1)
  snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "reviewing")
  const version = snap.version

  const again = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(again.ok, false)
  assert.ok(/already|reviewing|under review/i.test(again.content), again.content)
  snap = await roots.snapshot("r")
  assert.equal(snap.version, version, "a refused review changes nothing")
  assert.equal(snap.tasks[0].stage, "reviewing")
  assert.equal(deps.createdSessions.length, createdBefore + 1)
})

// ---------------------------------------------------------------------------
// Failed / interrupted runs and researcher finish
// ---------------------------------------------------------------------------

test("a failed or interrupted run stalls the task and wakes the coordinator", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  const dev = await dispatch(ctx)
  const workerID = dev.data!.sessionID
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("session.execution.failed", { sessionID: workerID, error: "provider exploded" }))
    await until(() => roots.get("r")?.tasks[0].health === "stalled")
    let snap = await roots.snapshot("r")
    assert.equal(snap.tasks[0].stage, "building", "the stage is kept")
    assert.equal(snap.tasks[0].health, "stalled")
    assert.ok(snap.tasks[0].stalledReason?.includes("developer"), String(snap.tasks[0].stalledReason))
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1)
    for (const part of ["T-1", "stalled", "crew_retry", "crew_abandon"]) {
      assert.ok(deps.synthetics[0].text.includes(part), `stalled wake mentions ${part}: ${deps.synthetics[0].text}`)
    }

    await engine.dispatch("r", { title: "Second task", brief: "Do more" })
    cleanGit(deps)
    const review = await engine.reviewHandler("r", { taskID: "T-2" })
    assert.equal(review.status, "reviewing", review.content)
    const reviewer = deps.createdSessions[deps.createdSessions.length - 1]
    await engine.flushWakes()
    const wakesBefore = deps.synthetics.length
    deps.push(ev("session.execution.interrupted", { sessionID: reviewer.id }))
    await until(() => roots.get("r")?.tasks.find((t) => t.id === "T-2")?.health === "stalled")
    snap = await roots.snapshot("r")
    const t2 = snap.tasks.find((t) => t.id === "T-2")!
    assert.equal(t2.stage, "reviewing", "the stage is kept")
    assert.equal(t2.health, "stalled")
    assert.ok(/reviewer/i.test(t2.stalledReason ?? ""), String(t2.stalledReason))
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, wakesBefore + 1)
    assert.ok(deps.synthetics[wakesBefore].text.includes("stalled"), deps.synthetics[wakesBefore].text)
  } finally {
    stop()
  }
})

test("a researcher finishing wakes the coordinator without asking for review", async () => {
  const ctx = setup()
  const { deps, roots, engine } = ctx
  const res = await engine.dispatch("r", { title: "Research auth", brief: "Map the auth flow.", role: "researcher" })
  assert.equal(res.ok, true, res.content)
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("session.execution.succeeded", { sessionID: res.data!.sessionID }))
    await tick(30)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1)
    const text = deps.synthetics[0].text
    assert.ok(text.includes("T-1"), text)
    assert.ok(text.includes("@research-auth"), text)
    assert.equal(text.includes("crew_review"), false, "researchers are not reviewed")
  } finally {
    stop()
  }
})

// Keep PRO referenced for catalogs that include it.
test("reviewer model defaults to the coordinator's model when no override or config is set", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, engine } = ctx
  await dispatch(ctx)
  cleanGit(deps)
  const res = await engine.reviewHandler("r", { taskID: "T-1" })
  assert.equal(res.status, "reviewing", res.content)
  assert.deepEqual(deps.createdSessions[1].model, { providerID: "go", id: "deepseek-v4.1-pro" })
  assert.ok(res.content.includes(PRO), res.content)
})
