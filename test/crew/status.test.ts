import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { applyTask, refreshPendingAsks } from "../../src/crew/state.ts"
import { newTask } from "../../src/crew/tasks.ts"
import { crewToolDefs } from "../../src/tools.ts"
import { SKILL_IDS } from "../../src/crew/skills.ts"
import type { CrewTask } from "../../src/crew/types.ts"

const SHA = "abc1234def5678901234567890abcdef12345678"
const PRO = "go/deepseek-v4.1-pro"
const WT_DIR = "C:/fake/worktrees/t-1-add-api-tests"

function setup() {
  const deps = createFakeDeps({ directory: "D:/proj", projectID: "proj_1" })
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
    model: { providerID: "go", id: "deepseek-v4.1-flash-1214" },
  })
  deps.sessionsData.set("w1", {
    id: "w1",
    parentID: "r",
    title: "@add-api-tests",
    agent: "crew-developer",
    directory: WT_DIR,
    projectID: "proj_1",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r", label: "add-api-tests" } },
  })
  deps.files.set(
    join("D:/proj", ".opencode", "crew.json"),
    JSON.stringify({ roles: { qa: { model: PRO } } }),
  )
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

async function seed(ctx: ReturnType<typeof setup>) {
  const root = await ctx.roots.hydrate("r")
  const tasks: CrewTask[] = [
    {
      ...newTask({ id: "T-1", rootID: "r", title: "Add API tests", brief: "Write tests", files: ["tests/api.test.ts"], now: 10 }),
      stage: "building",
      workerSessionID: "w1",
    },
    {
      ...newTask({ id: "T-2", rootID: "r", title: "Fix docs", brief: "Docs", now: 20 }),
      stage: "done",
      review: { verdict: "pass", notes: "ok", round: 1 },
      merge: { commit: SHA },
      qa: { status: "passed", commands: [], agentVerdict: "pass", checks: ["evidence/docs.png"], agentOnly: true, notes: "Checked." },
    },
    {
      ...newTask({ id: "T-3", rootID: "r", title: "Broken thing", brief: "Fix it", now: 30 }),
      stage: "failed",
      attempt: 2,
      failure: "QA command failed: npm test (exit 1)\nAssertionError: expected 2 to be 3",
      attempts: [{ attempt: 1, failure: "old failure", at: 25 }],
      qa: { status: "failed", commands: [{ command: "npm test", exitCode: 1, outputTail: "AssertionError" }], agentOnly: false, notes: "" },
    },
  ]
  for (const t of tasks) applyTask(root, t)
  const w1 = root.agents.get("w1")!
  w1.state = "tool"
  w1.tool = { name: "bash", since: 100, status: "running" }
  w1.activity = "Running npm test"
  root.asks.push({
    id: "perm:req-1",
    kind: "permission",
    rootID: "r",
    sessionID: "w1",
    agentName: "@add-api-tests",
    taskID: "T-1",
    title: "allow bash npm install",
    requestID: "req-1",
    escalated: false,
    createdAt: 100,
  })
  refreshPendingAsks(root)
  root.needs.push({
    id: "need:esc:1",
    kind: "escalation",
    rootID: "r",
    sessionID: "r",
    agentName: "coordinator",
    title: "Which DB should we use?",
    createdAt: 100,
  })
  return root
}

test("crew_status gives the coordinator a compact text snapshot within 40 lines", async () => {
  const ctx = setup()
  const { roots, engine } = ctx
  await seed(ctx)
  engine.setSkillStatus(() => ({ registered: [...SKILL_IDS], missing: [] }))

  const defs = crewToolDefs(engine)
  const statusTool = defs.find((d) => d.name === "status")
  assert.ok(statusTool, "crew_status tool registered")
  const schema = statusTool!.input as { properties: Record<string, unknown>; required?: string[] }
  assert.ok("taskID" in schema.properties)
  assert.equal(schema.required, undefined)

  const res = await engine.status("r", {})
  assert.equal(res.ok, true, res.content)
  const lines = res.content.split("\n")
  assert.ok(lines.length <= 40, `status must stay within 40 lines, got ${lines.length}:\n${res.content}`)
  assert.ok(lines[0].startsWith("Crew status"), lines[0])
  assert.ok(res.content.includes("Tasks (3):"))
  assert.ok(
    res.content.includes("T-1 Add API tests: building, health ok; worker @add-api-tests (tool: Running npm test); review —; merge —; QA —"),
    res.content,
  )
  assert.ok(
    res.content.includes("T-2 Fix docs: done, health ok; worker —; review pass (round 1); merge abc1234; QA passed (agent-only), agent pass"),
    res.content,
  )
  assert.ok(res.content.includes("T-3 Broken thing: failed, health ok, attempt 2;"), res.content)
  assert.ok(res.content.includes("QA command failed: npm test (exit 1)"), res.content)
  assert.ok(res.content.includes("Active agents (1):"), res.content)
  assert.ok(res.content.includes("- @add-api-tests developer [T-1]: tool — Running npm test"), res.content)
  assert.ok(res.content.includes("Asks waiting on you (1):"), res.content)
  assert.ok(res.content.includes("perm:req-1 from @add-api-tests [T-1]: allow bash npm install"), res.content)
  assert.ok(res.content.includes("Needs you: 1"), res.content)
  assert.ok(res.content.includes("Which DB should we use?"), res.content)
  assert.ok(res.content.includes("- developer: coordinator's model (inherited)"), res.content)
  assert.ok(res.content.includes(`- qa: ${PRO} (from project)`), res.content)
  assert.ok(
    res.content.includes(
      "skill: crew-orchestrate ok, crew-verify ok, crew-research ok, crew-develop ok, crew-devops ok, crew-review ok, crew-qa-e2e ok",
    ),
    res.content,
  )

  // The tool wrapper reaches the same handler.
  const viaTool = await statusTool!.execute({}, { sessionID: "r" })
  assert.ok(viaTool.content.includes("Tasks (3):"))

  // Filtering by taskID narrows the task list.
  const one = await engine.status("r", { taskID: "T-2" })
  assert.equal(one.ok, true)
  assert.ok(one.content.includes("Tasks (1):"))
  assert.ok(one.content.includes("T-2 Fix docs"))
  assert.ok(!one.content.includes("- T-1 "), one.content)
  assert.ok(!one.content.includes("- T-3 "), one.content)

  // Results are live: after a change the next call reflects it.
  const root = await roots.hydrate("r")
  root.tasks.find((t) => t.id === "T-1")!.stage = "review_passed"
  const after = await engine.status("r", {})
  assert.ok(after.content.includes("T-1 Add API tests: review_passed"), after.content)
})

test("crew_status handles missing skills, many tasks, unknown taskID and non-coordinator callers", async () => {
  const ctx = setup()
  const { roots, engine } = ctx
  const root = await seed(ctx)

  // Partial skill registration shows the missing skill.
  engine.setSkillStatus(() => ({ registered: SKILL_IDS.filter((id) => id !== "crew-develop") as unknown as string[], missing: ["crew-develop"] }))
  const partial = await engine.status("r", {})
  assert.ok(partial.content.includes("crew-develop missing"), partial.content)
  assert.ok(partial.content.includes("crew-orchestrate ok"), partial.content)

  // Without a provider every bundled skill is reported missing rather than silently ok.
  const fresh = createEngine(ctx.deps, ctx.roots)
  const unwired = await fresh.status("r", {})
  assert.ok(unwired.content.includes("crew-orchestrate missing"), unwired.content)

  // Many tasks stay within the 40-line budget and say how many were elided.
  for (let i = 0; i < 30; i++) {
    applyTask(root, newTask({ id: `T-${20 + i}`, rootID: "r", title: `Bulk task ${i}`, brief: "b", now: 50 + i }))
  }
  const big = await engine.status("r", {})
  assert.ok(big.content.split("\n").length <= 40, `got ${big.content.split("\n").length} lines`)
  assert.ok(big.content.includes("more task(s)"), big.content)

  const unknown = await engine.status("r", { taskID: "T-999" })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.content.includes("T-999"), unknown.content)
  const worker = await engine.status("w1", {})
  assert.equal(worker.ok, false)
  assert.ok(/coordinator/i.test(worker.content), worker.content)
})
