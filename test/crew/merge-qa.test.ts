import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { startObserver, engineHandlers } from "../../src/crew/observe.ts"
import { applyTask } from "../../src/crew/state.ts"
import { canMerge, markMerged, newTask } from "../../src/crew/tasks.ts"
import { crewToolDefs } from "../../src/tools.ts"
import type { CrewEvent, CrewTask, TaskStage } from "../../src/crew/types.ts"

const PRO = "go/deepseek-v4.1-pro"
const WT_DIR = "C:/fake/worktrees/t-1-add-api-tests"
const SHA = "abc1234def5678901234567890abcdef12345678"
const BRANCH = "crew/T-1-add-api-tests"

let seq = 0
const ev = (type: string, data: Record<string, unknown>, at = 1): CrewEvent => ({ id: `mq-${type}-${++seq}`, type, at, data })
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
    stage: "review_passed",
    review: { verdict: "pass", notes: "Looks good.", round: 1 },
    workerSessionID: "w1",
    reviewerSessionID: "rv1",
    worktree: { name: "t-1-add-api-tests", branch: BRANCH, directory: WT_DIR, target: "main" },
    ...over,
  }
  applyTask(root, task)
  return { root, task }
}

/** Git results for: worktree clean, main branch, main clean, merge ok, HEAD, diff stat. */
function pushMergeGit(deps: ReturnType<typeof createFakeDeps>, sha = SHA): void {
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "main\n", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: `${sha}\n`, stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "abc1234 Add API tests\n src/api.test.ts | 20 +++++\n", stderr: "" })
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("canMerge gates on review_passed and markMerged starts QA", () => {
  const base = newTask({ id: "T-1", rootID: "r", title: "T", brief: "B", now: 1 })
  const ok = canMerge({ ...base, stage: "review_passed" })
  assert.deepEqual(ok, { ok: true })
  for (const stage of ["building", "reviewing", "qa_running", "merging", "failed", "done", "abandoned"] as TaskStage[]) {
    const res = canMerge({ ...base, stage })
    assert.equal(res.ok, false, stage)
    if (!res.ok) assert.ok(res.reason.length > 0, `${stage}: ${res.reason}`)
  }
  const done = canMerge({ ...base, stage: "done" })
  assert.equal(done.ok, false)
  if (!done.ok) assert.match(done.reason, /already merged\/done/)

  const t: CrewTask = { ...base, stage: "review_passed" }
  markMerged(t, SHA, 99)
  assert.equal(t.stage, "qa_running")
  assert.equal(t.health, "ok")
  assert.deepEqual(t.merge, { commit: SHA })
  assert.deepEqual(t.qa, { status: "running", commands: [], notes: "" })
  assert.equal(t.time.updatedAt, 99)
})

// ---------------------------------------------------------------------------
// Merge happy path + agent-only QA + QA pass
// ---------------------------------------------------------------------------

test("merge happy path with no QA commands merges, removes the worktree, starts an agent-only QA session and QA pass marks the task done", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)

  const defs = crewToolDefs(engine)
  const mergeTool = defs.find((d) => d.name === "merge")
  assert.ok(mergeTool, "crew_merge tool registered")
  const schema = mergeTool!.input as { properties: { taskID: Record<string, unknown> }; required: string[] }
  assert.deepEqual(schema.required, ["taskID"])

  pushMergeGit(deps)
  const res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, true, res.content)
  assert.equal(res.data?.merged, true)
  assert.equal(res.data?.commit, SHA)
  assert.ok(res.content.includes(SHA), res.content)

  assert.deepEqual(
    deps.gitCalls.map((c) => ({ args: c.args, cwd: c.cwd })),
    [
      { args: ["status", "--porcelain"], cwd: WT_DIR },
      { args: ["rev-parse", "--abbrev-ref", "HEAD"], cwd: "D:/proj" },
      { args: ["status", "--porcelain"], cwd: "D:/proj" },
      { args: ["merge", "--no-ff", BRANCH, "-m", `crew: merge ${BRANCH}`], cwd: "D:/proj" },
      { args: ["rev-parse", "HEAD"], cwd: "D:/proj" },
      { args: ["show", "--stat", "--oneline", SHA], cwd: "D:/proj" },
    ],
  )
  assert.equal(deps.worktreeRemoves.length, 1)
  assert.deepEqual(deps.worktreeRemoves[0], { projectID: "proj_1", directory: WT_DIR, force: true })
  assert.equal(deps.shellCalls.length, 0, "no QA commands configured")
  assert.equal(deps.createdSessions.length, 1)
  const qa = deps.createdSessions[0]
  assert.equal(qa.agent, "crew-qa")
  assert.equal(qa.title, "@qa T-1")
  assert.equal(qa.directory, "D:/proj")
  assert.deepEqual(qa.model, { providerID: "go", id: "deepseek-v4.1-pro" })
  assert.deepEqual(qa.metadata, { crew: { rootID: "r", taskID: "T-1", role: "qa", parentID: "r", label: "qa-t-1" } })
  assert.deepEqual(qa.permissions, [{ action: "browser", resource: "*", effect: "allow" }])

  assert.equal(deps.prompts.length, 1)
  assert.equal(deps.prompts[0].sessionID, qa.id)
  const prompt = deps.prompts[0].text
  for (const part of ["@crew-qa-e2e", "crew_verdict", "checks", "agent-only", "T-1", "Write API tests for the retry endpoint.", SHA, "src/api.test.ts", "browser", "never weaken a test", "never test production"]) {
    assert.ok(prompt.toLowerCase().includes(part.toLowerCase()), `QA prompt mentions ${part}: ${prompt}`)
  }

  let snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "qa_running")
  assert.equal(task.health, "ok")
  assert.deepEqual(task.merge, { commit: SHA })
  assert.deepEqual(task.qa, { status: "running", commands: [], agentOnly: true, notes: "" })
  assert.equal(task.qaSessionID, qa.id)
  const agent = snap.agents.find((a) => a.sessionID === qa.id)!
  assert.ok(agent, "QA agent appears in the snapshot immediately")
  assert.equal(agent.role, "qa")
  assert.equal(agent.name, "@qa-t-1")
  assert.equal(agent.parentID, "r")
  assert.equal(agent.taskID, "T-1")
  assert.equal(agent.agent, "crew-qa")
  assert.deepEqual(agent.model, { providerID: "go", id: "deepseek-v4.1-pro" })
  assert.equal(agent.worktree, undefined)
  assert.ok(snap.feed.some((f) => f.kind === "gate" && f.text.includes("Merged T-1")), "feed shows the merge")
  assert.ok(deps.published.some((p) => p.event === "changed" && p.data?.rootID === "r"))
  const stored = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
  assert.equal(stored.tasks[0].stage, "qa_running")

  const tool = defs.find((d) => d.name === "verdict")!
  const v = await tool.execute({ taskID: "T-1", verdict: "pass", notes: "Verified the flow end to end.", checks: ["evidence/retry.png", "playwright: 3 passed"] }, { sessionID: qa.id })
  assert.ok(/passed/i.test(v.content), v.content)
  snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "done")
  assert.equal(snap.tasks[0].qa?.status, "passed")
  assert.equal(snap.tasks[0].qa?.agentVerdict, "pass")
  assert.deepEqual(snap.tasks[0].qa?.checks, ["evidence/retry.png", "playwright: 3 passed"])
  assert.equal(snap.tasks[0].qa?.notes, "Verified the flow end to end.")
  assert.equal(snap.tasks[0].qa?.agentOnly, true)

  await engine.flushWakes()
  const wake = deps.synthetics[deps.synthetics.length - 1]
  assert.equal(wake.sessionID, "r")
  assert.ok(wake.text.includes("QA passed"), wake.text)
  assert.ok(wake.text.includes("T-1"), wake.text)
  assert.ok(wake.text.includes("done"), wake.text)

  const version = snap.version
  const again = await engine.verdictHandler(qa.id, { taskID: "T-1", verdict: "fail", notes: "Changed my mind." })
  assert.equal(again.ok, false)
  assert.ok(/already|first|not .*QA/i.test(again.content), again.content)
  const after = await roots.snapshot("r")
  assert.equal(after.version, version, "a second QA verdict changes nothing")
  assert.equal(after.tasks[0].stage, "done")
})

// ---------------------------------------------------------------------------
// QA fail verdict
// ---------------------------------------------------------------------------

test("a QA fail verdict fails the task and wakes the coordinator with the notes and evidence", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  pushMergeGit(deps)
  const merged = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(merged.ok, true, merged.content)
  const qa = deps.createdSessions[0]
  const before = await roots.snapshot("r")

  for (const sid of ["r", "w1", "rv1"]) {
    const bad = await engine.verdictHandler(sid, { taskID: "T-1", verdict: "pass", notes: "x" })
    assert.equal(bad.ok, false, sid)
    assert.ok(/reviewer|QA/i.test(bad.content), bad.content)
  }
  assert.equal((await roots.snapshot("r")).version, before.version, "wrong callers change nothing")

  const res = await engine.verdictHandler(qa.id, { taskID: "T-1", verdict: "fail", notes: "Clicking Retry does nothing after a 500.", checks: ["evidence/retry-fail.png"] })
  assert.equal(res.ok, true, res.content)
  assert.ok(res.content.includes("Clicking Retry does nothing after a 500."), res.content)
  const snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "failed")
  assert.ok(task.failure?.includes("Clicking Retry does nothing after a 500."), String(task.failure))
  assert.equal(task.qa?.status, "failed")
  assert.equal(task.qa?.agentVerdict, "fail")
  assert.deepEqual(task.qa?.checks, ["evidence/retry-fail.png"])
  assert.equal(task.qa?.notes, "Clicking Retry does nothing after a 500.")

  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 1)
  const wake = deps.synthetics[0]
  for (const part of ["QA failed", "T-1", "Clicking Retry does nothing after a 500.", "crew_retry", "crew_abandon"]) {
    assert.ok(wake.text.includes(part), `QA fail wake mentions ${part}: ${wake.text}`)
  }
})

test("a QA pass verdict is forced to fail when a plugin-run command did not exit 0", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  deps.sessionsData.set("qa1", {
    id: "qa1",
    agent: "crew-qa",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "qa", parentID: "r", label: "qa-t-1" } },
  })
  await seedTask(ctx, {
    stage: "qa_running",
    merge: { commit: SHA },
    qaSessionID: "qa1",
    qa: { status: "running", commands: [{ command: "npm test", exitCode: 1, outputTail: "boom" }], agentOnly: false, notes: "" },
  })
  const res = await engine.verdictHandler("qa1", { taskID: "T-1", verdict: "pass", notes: "Looks fine to me.", checks: ["e.png"] })
  assert.equal(res.ok, true, res.content)
  const snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "failed")
  assert.equal(task.qa?.status, "failed")
  assert.equal(task.qa?.agentVerdict, "pass")
  assert.ok(task.failure?.includes("npm test"), String(task.failure))
  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 1)
  assert.ok(deps.synthetics[0].text.includes("QA failed"), deps.synthetics[0].text)
})

// ---------------------------------------------------------------------------
// QA session ending without a verdict
// ---------------------------------------------------------------------------

test("a QA session that ends without a verdict fails the task and wakes the coordinator", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  pushMergeGit(deps)
  const merged = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(merged.ok, true, merged.content)
  const qa = deps.createdSessions[0]
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("session.execution.succeeded", { sessionID: qa.id }))
    await until(() => roots.get("r")?.tasks[0].stage === "failed")
    const snap = await roots.snapshot("r")
    assert.equal(snap.tasks[0].stage, "failed")
    assert.equal(snap.tasks[0].failure, "QA agent finished without a verdict")
    assert.equal(snap.tasks[0].qa?.status, "failed")
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1)
    const wake = deps.synthetics[0]
    for (const part of ["without a verdict", "T-1", "crew_retry", "crew_abandon"]) {
      assert.ok(wake.text.includes(part), `QA no-verdict wake mentions ${part}: ${wake.text}`)
    }
  } finally {
    stop()
  }
})

// ---------------------------------------------------------------------------
// Configured QA commands
// ---------------------------------------------------------------------------

test("configured QA commands run sequentially in the merged checkout and the QA agent starts with results and browser disabled when configured", async () => {
  const ctx = setup({ merge: { target: "main" }, roles: { qa: { commands: ["npm test", "npm run e2e"], browser: false } } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  pushMergeGit(deps)
  deps.shellResults.push({ code: 0, output: "all tests passed\n 12 passing\n" })
  deps.shellResults.push({ code: 0, output: "e2e ok\n" })

  const res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, true, res.content)
  assert.deepEqual(deps.shellCalls, [
    { command: "npm test", cwd: "D:/proj" },
    { command: "npm run e2e", cwd: "D:/proj" },
  ])
  let snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "qa_running")
  assert.equal(task.qa?.status, "running")
  assert.equal(task.qa?.agentOnly, false)
  assert.equal(task.qa?.commands.length, 2)
  assert.equal(task.qa?.commands[0].command, "npm test")
  assert.equal(task.qa?.commands[0].exitCode, 0)
  assert.ok(task.qa?.commands[0].outputTail.includes("12 passing"), task.qa?.commands[0].outputTail)
  assert.equal(task.qa?.commands[1].command, "npm run e2e")
  assert.equal(task.qa?.commands[1].exitCode, 0)
  assert.ok(task.qa?.commands[1].outputTail.includes("e2e ok"), task.qa?.commands[1].outputTail)

  assert.equal(deps.createdSessions.length, 1)
  const qa = deps.createdSessions[0]
  assert.equal(qa.permissions, undefined, "roles.qa.browser false grants no session browser allow")
  const prompt = deps.prompts[0].text
  for (const part of ["npm test", "exit 0", "12 passing", "npm run e2e", "e2e ok", "browser checks: disabled", "@crew-qa-e2e", "crew_verdict", "checks"]) {
    assert.ok(prompt.toLowerCase().includes(part.toLowerCase()), `QA prompt mentions ${part}: ${prompt}`)
  }

  const v = await engine.verdictHandler(qa.id, { taskID: "T-1", verdict: "pass", notes: "All good.", checks: ["evidence/e2e.png"] })
  assert.equal(v.ok, true, v.content)
  snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "done")
  assert.deepEqual(snap.tasks[0].qa?.checks, ["evidence/e2e.png"])
})

test("a failing QA command fails the task, skips the QA agent and wakes the coordinator with the output tail", async () => {
  const ctx = setup({ merge: { target: "main" }, roles: { qa: { commands: ["npm test", "npm run e2e"] } } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  pushMergeGit(deps)
  deps.shellResults.push({ code: 1, output: "FAIL tests/api.test.ts\nAssertionError: expected 2 to be 3\n    at retry.test.ts:10:5\n" })

  const res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, true, res.content)
  assert.equal(res.data?.merged, true)
  assert.ok(res.content.includes("npm test"), res.content)
  assert.ok(res.content.includes("AssertionError: expected 2 to be 3"), res.content)
  assert.equal(deps.shellCalls.length, 1, "stops at the first failing command")
  assert.equal(deps.createdSessions.length, 0, "no QA agent after a command failure")
  assert.equal(deps.prompts.length, 0)

  const snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "failed")
  assert.equal(task.qa?.status, "failed")
  assert.equal(task.qaSessionID, undefined)
  assert.equal(task.qa?.commands.length, 1)
  assert.equal(task.qa?.commands[0].exitCode, 1)
  assert.ok(task.qa?.commands[0].outputTail.includes("AssertionError: expected 2 to be 3"), task.qa?.commands[0].outputTail)
  assert.ok(task.failure?.includes("npm test"), String(task.failure))
  assert.ok(task.failure?.includes("AssertionError: expected 2 to be 3"), String(task.failure))

  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 1)
  const wake = deps.synthetics[0]
  for (const part of ["npm test", "exit 1", "AssertionError: expected 2 to be 3", "retry.test.ts:10", "T-1", "crew_retry", "crew_abandon"]) {
    assert.ok(wake.text.includes(part), `QA command wake mentions ${part}: ${wake.text}`)
  }
})

// ---------------------------------------------------------------------------
// Merge conflict and refusals
// ---------------------------------------------------------------------------

test("a merge conflict aborts the merge, fails the task with the conflicted files and starts no QA", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "main\n", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({
    code: 1,
    stdout: "",
    stderr: "CONFLICT (content): Merge conflict in src/a.ts\nAutomatic merge failed; fix conflicts and then commit the result.\n",
  })
  deps.gitResults.push({ code: 0, stdout: "src/a.ts\nsrc/b.ts\n", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })

  const res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, false)
  assert.ok(res.content.includes("src/a.ts"), res.content)
  assert.ok(res.content.includes("src/b.ts"), res.content)
  assert.deepEqual(
    deps.gitCalls.slice(3).map((c) => c.args),
    [
      ["merge", "--no-ff", BRANCH, "-m", `crew: merge ${BRANCH}`],
      ["diff", "--name-only", "--diff-filter=U"],
      ["merge", "--abort"],
    ],
  )
  const snap = await roots.snapshot("r")
  const task = snap.tasks[0]
  assert.equal(task.stage, "failed")
  assert.ok(task.failure?.includes("src/a.ts") && task.failure?.includes("src/b.ts"), String(task.failure))
  assert.equal(task.qa, undefined)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.shellCalls.length, 0)
  assert.equal(deps.worktreeRemoves.length, 0, "worktree kept for inspection or retry")

  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 1)
  for (const part of ["conflict", "src/a.ts", "src/b.ts", "T-1", "crew_retry", "crew_abandon"]) {
    assert.ok(deps.synthetics[0].text.toLowerCase().includes(part.toLowerCase()), `conflict wake mentions ${part}: ${deps.synthetics[0].text}`)
  }
})

test("crew_merge refuses when the task worktree or main checkout is dirty or on the wrong branch, without changing state", async () => {
  const ctx = setup({ merge: { target: "main" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  const before = (await roots.snapshot("r")).version

  deps.gitResults.push({ code: 0, stdout: " M src/api.test.ts\n", stderr: "" })
  let res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, false)
  assert.ok(/worktree/i.test(res.content) && /uncommitted|clean/i.test(res.content), res.content)
  assert.deepEqual(deps.gitCalls.map((c) => c.args), [["status", "--porcelain"]])
  assert.equal((await roots.snapshot("r")).version, before)

  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "main\n", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: " M README.md\n", stderr: "" })
  res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, false)
  assert.ok(/main checkout/i.test(res.content) && /uncommitted|clean|dirty/i.test(res.content), res.content)
  let snap = await roots.snapshot("r")
  assert.equal(snap.version, before)
  assert.equal(snap.tasks[0].stage, "review_passed")
  assert.equal(snap.tasks[0].merge, undefined)

  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "feature/x\n", stderr: "" })
  res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, false)
  assert.ok(/main checkout/i.test(res.content) && res.content.includes("feature/x") && res.content.includes("main"), res.content)
  snap = await roots.snapshot("r")
  assert.equal(snap.version, before)
  assert.equal(snap.tasks[0].stage, "review_passed")
  assert.equal(deps.worktreeRemoves.length, 0)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.shellCalls.length, 0)
  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 0, "refusals do not wake the coordinator")
})

test("crew_merge refuses non-review_passed tasks, unknown tasks and non-coordinator callers without touching git", async () => {
  for (const stage of ["building", "reviewing", "qa_running", "merging", "failed", "abandoned"] as TaskStage[]) {
    const ctx = setup({ merge: { target: "main" } })
    await seedTask(ctx, {
      stage,
      review: undefined,
      merge: undefined,
      qa: undefined,
      ...(stage === "failed" ? { failure: "boom" } : {}),
    })
    const before = (await ctx.roots.snapshot("r")).version
    const res = await ctx.engine.mergeHandler("r", { taskID: "T-1" })
    assert.equal(res.ok, false, stage)
    assert.ok(/cannot merge/i.test(res.content), `${stage}: ${res.content}`)
    assert.equal(ctx.deps.gitCalls.length, 0, `${stage}: no git calls`)
    assert.equal(ctx.deps.createdSessions.length, 0)
    assert.equal((await ctx.roots.snapshot("r")).version, before, `${stage}: no state change`)
  }

  const ctx = setup({ merge: { target: "main" } })
  await seedTask(ctx, { stage: "done", merge: { commit: SHA }, qa: { status: "passed", commands: [], notes: "" } })
  const before = (await ctx.roots.snapshot("r")).version
  const done = await ctx.engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(done.ok, false)
  assert.ok(done.content.includes("already merged/done"), done.content)
  assert.equal(ctx.deps.gitCalls.length, 0)

  const unknown = await ctx.engine.mergeHandler("r", { taskID: "T-9" })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.content.includes("T-9"), unknown.content)
  const missing = await ctx.engine.mergeHandler("r", {})
  assert.equal(missing.ok, false)
  assert.ok(/taskID/i.test(missing.content), missing.content)
  const worker = await ctx.engine.mergeHandler("w1", { taskID: "T-1" })
  assert.equal(worker.ok, false)
  assert.ok(/coordinator/i.test(worker.content), worker.content)
  assert.equal(ctx.deps.gitCalls.length, 0)
  assert.equal((await ctx.roots.snapshot("r")).version, before, "refusals change nothing")
})

test("squash strategy runs merge --squash and commits the squashed change before QA", async () => {
  const ctx = setup({ merge: { target: "main", strategy: "squash" } })
  const { deps, roots, engine } = ctx
  await seedTask(ctx)
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "main\n", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "", stderr: "" })
  deps.gitResults.push({ code: 0, stdout: `${SHA}\n`, stderr: "" })
  deps.gitResults.push({ code: 0, stdout: "abc1234 Add API tests\n", stderr: "" })

  const res = await engine.mergeHandler("r", { taskID: "T-1" })
  assert.equal(res.ok, true, res.content)
  assert.equal(res.data?.commit, SHA)
  assert.deepEqual(
    deps.gitCalls.slice(3, 6).map((c) => c.args),
    [
      ["merge", "--squash", BRANCH],
      ["commit", "-m", `crew: squash ${BRANCH}`],
      ["rev-parse", "HEAD"],
    ],
  )
  const snap = await roots.snapshot("r")
  assert.equal(snap.tasks[0].stage, "qa_running")
  assert.equal(snap.tasks[0].merge?.commit, SHA)
})
