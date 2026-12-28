import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { buildSnapshot, tailReportText } from "../../src/crew/state.ts"
import { crewToolDefs } from "../../src/tools.ts"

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
  deps.sessionsData.set("w", {
    id: "w",
    title: "@old-worker",
    agent: "crew-developer",
    directory: "D:/proj",
    projectID: "proj_1",
    metadata: { crew: { rootID: "r", taskID: "T-0", role: "developer", parentID: "r" } },
  })
  if (config !== undefined) {
    deps.files.set(join("D:/proj", ".opencode", "crew.json"), JSON.stringify(config))
  }
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

const TASKS = [
  { title: "Add API tests", brief: "Write API tests for the retry endpoint.", files: ["tests/api.test.ts"] },
  { title: "Map auth flow", brief: "Read-only map of the auth flow.", role: "researcher", files: ["src/auth.ts"] },
  { title: "Ship CI cache fix", brief: "Fix the Docker cache step.", role: "devops", files: [".github/workflows/ci.yml"] },
]

test("crew_plan stores the heading and queued tasks, snapshot shows them, and persistence round-trips", async () => {
  const { deps, roots, engine } = setup()
  const tool = crewToolDefs(engine).find((d) => d.name === "plan")!
  assert.ok(tool, "plan tool registered")
  const schema = tool.input as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(schema.required, ["heading", "tasks"])
  assert.ok("heading" in schema.properties)
  assert.ok("tasks" in schema.properties)

  const res = await tool.execute(
    { heading: "I'll fix auth retries and verify the pipeline.", tasks: TASKS },
    { sessionID: "r" },
  )
  assert.ok(res.content.includes("T-1") && res.content.includes("T-3"))

  const snap = await roots.snapshot("r")
  assert.equal(snap.planHeading, "I'll fix auth retries and verify the pipeline.")
  assert.deepEqual(snap.tasks.map((t) => t.id), ["T-1", "T-2", "T-3"])
  assert.deepEqual(snap.tasks.map((t) => t.stage), ["queued", "queued", "queued"])
  assert.deepEqual(snap.tasks.map((t) => t.role), ["developer", "researcher", "devops"])
  assert.deepEqual(snap.tasks[0].files, ["tests/api.test.ts"])
  assert.equal(snap.tasks[1].title, "Map auth flow")
  assert.ok(!snap.feed.some((f) => f.text.includes("Map auth flow")), "plan does not spam the feed")
  assert.ok(deps.stored.has("crew/root/r"), "plan persisted")

  const status = await engine.status("r", {})
  assert.ok(status.content.includes("Plan: I'll fix auth retries and verify the pipeline."), status.content)
  assert.ok(status.content.includes("T-1") && status.content.includes("queued"), status.content)

  const fresh = createRoots(deps)
  const restored = await fresh.snapshot("r")
  assert.equal(restored.planHeading, "I'll fix auth retries and verify the pipeline.")
  assert.deepEqual(restored.tasks.map((t) => [t.id, t.stage]), [["T-1", "queued"], ["T-2", "queued"], ["T-3", "queued"]])
})

test("crew_plan validates the coordinator, heading, tasks, roles and files", async () => {
  const { deps, engine, roots } = setup()
  const worker = await engine.plan("w", { heading: "x", tasks: TASKS })
  assert.equal(worker.ok, false)
  assert.ok(/coordinator/i.test(worker.content), worker.content)
  const empty = await engine.plan("r", { tasks: TASKS })
  assert.equal(empty.ok, false)
  const noTasks = await engine.plan("r", { heading: "Hi" })
  assert.equal(noTasks.ok, false)
  const emptyTasks = await engine.plan("r", { heading: "Hi", tasks: [] })
  assert.equal(emptyTasks.ok, false)
  const badTask = await engine.plan("r", { heading: "Hi", tasks: [{ title: "", brief: "x" }] })
  assert.equal(badTask.ok, false)
  const badBrief = await engine.plan("r", { heading: "Hi", tasks: [{ title: "x", brief: "" }] })
  assert.equal(badBrief.ok, false)
  const badRole = await engine.plan("r", { heading: "Hi", tasks: [{ title: "x", brief: "y", role: "wizard" }] })
  assert.equal(badRole.ok, false)
  const badFiles = await engine.plan("r", { heading: "Hi", tasks: [{ title: "x", brief: "y", files: "nope" }] })
  assert.equal(badFiles.ok, false)
  const tooMany = await engine.plan("r", { heading: "Hi", tasks: Array.from({ length: 41 }, (_, i) => ({ title: `T${i}`, brief: "b" })) })
  assert.equal(tooMany.ok, false)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.stored.has("crew/root/r"), false, "refused plans store nothing")
  const snap = await roots.snapshot("r")
  assert.equal(snap.planHeading, undefined)
  assert.equal(snap.tasks.length, 0)
})

test("crew_dispatch({ taskID }) starts a planned task with its stored title, brief, role and files", async () => {
  const { deps, engine, roots } = setup({ merge: { target: "main" } })
  await engine.plan("r", { heading: "I'll build it.", tasks: TASKS })
  const res = await engine.dispatch("r", { taskID: "T-1" })
  assert.equal(res.ok, true, res.content)
  assert.equal(res.data?.taskID, "T-1")
  assert.ok(res.content.includes("crew-developer") || res.content.includes("developer"), res.content)
  assert.equal(deps.createdSessions.length, 1)
  const session = deps.createdSessions[0]
  assert.equal(session.agent, "crew-developer")
  assert.ok(session.metadata && JSON.stringify(session.metadata).includes('"taskID":"T-1"'))
  assert.equal(deps.prompts.length, 1)
  assert.ok(deps.prompts[0].text.includes("Add API tests"), "worker prompt carries the planned title")
  assert.ok(deps.prompts[0].text.includes("Write API tests for the retry endpoint."), "worker prompt carries the planned brief")

  const snap = await roots.snapshot("r")
  const t1 = snap.tasks.find((t) => t.id === "T-1")!
  assert.equal(t1.stage, "building")
  assert.equal(t1.title, "Add API tests")
  assert.equal(t1.brief, "Write API tests for the retry endpoint.")
  assert.deepEqual(t1.files, ["tests/api.test.ts"])
  assert.equal(t1.workerSessionID, session.id)
  assert.equal(t1.role, "developer")
  assert.equal(t1.worktree?.branch, "crew/T-1-add-api-tests")
  const t2 = snap.tasks.find((t) => t.id === "T-2")!
  assert.equal(t2.stage, "queued", "other planned tasks stay queued")
  assert.ok(snap.feed.some((f) => f.kind === "status" && f.text === "Dispatched T-1: Add API tests"), "dispatch milestone")

  // A second dispatch for the same task is refused, as are unknown ids and unplanned dispatch without title/brief.
  const again = await engine.dispatch("r", { taskID: "T-1" })
  assert.equal(again.ok, false)
  assert.ok(again.content.includes("already building"), again.content)
  const missing = await engine.dispatch("r", { taskID: "T-9" })
  assert.equal(missing.ok, false)
  assert.ok(missing.content.includes("unknown task"), missing.content)
  const empty = await engine.dispatch("r", {})
  assert.equal(empty.ok, false)
  assert.ok(/title/i.test(empty.content), empty.content)
})

test("crew_dispatch({ taskID }) starts a planned researcher with no worktree", async () => {
  const { deps, engine, roots } = setup()
  await engine.plan("r", { heading: "I'll map it.", tasks: TASKS })
  const res = await engine.dispatch("r", { taskID: "T-2" })
  assert.equal(res.ok, true, res.content)
  assert.equal(deps.worktreeRecords.length, 0, "researchers get no worktree")
  assert.equal(deps.createdSessions[0].agent, "crew-researcher")
  assert.equal(deps.createdSessions[0].directory, "D:/proj")
  const snap = await roots.snapshot("r")
  const t2 = snap.tasks.find((t) => t.id === "T-2")!
  assert.equal(t2.stage, "building")
  assert.equal(t2.role, "researcher")
  assert.deepEqual(t2.files, ["src/auth.ts"])
})

test("crew_plan replaces only still-queued tasks and keeps numbering after the highest id", async () => {
  const { engine, roots } = setup({ merge: { target: "main" } })
  await engine.plan("r", { heading: "First plan.", tasks: TASKS })
  const started = await engine.dispatch("r", { taskID: "T-1" })
  assert.equal(started.ok, true, started.content)

  const replanned = await engine.plan("r", {
    heading: "Revised plan.",
    tasks: [
      { title: "Document the retry", brief: "Write docs for the retry flow." },
      { title: "Clean the mocks", brief: "Remove dead mocks." },
    ],
  })
  assert.equal(replanned.ok, true, replanned.content)
  const data = replanned.data as { plans: Array<{ taskID: string }> }
  assert.deepEqual(data.plans.map((p) => p.taskID), ["T-4", "T-5"])

  const snap = await roots.snapshot("r")
  assert.equal(snap.planHeading, "Revised plan.")
  assert.deepEqual(
    snap.tasks.map((t) => [t.id, t.stage, t.title]),
    [
      ["T-1", "building", "Add API tests"],
      ["T-4", "queued", "Document the retry"],
      ["T-5", "queued", "Clean the mocks"],
    ],
  )
})

test("crew_abandon accepts a queued task without touching sessions or worktrees", async () => {
  const { deps, engine, roots } = setup()
  await engine.plan("r", { heading: "I'll do it.", tasks: TASKS })
  const tool = crewToolDefs(engine).find((d) => d.name === "abandon")!
  const res = await tool.execute({ taskID: "T-3", reason: "Not needed" }, { sessionID: "r" })
  assert.ok(res.content.includes("Abandoned T-3"), res.content)
  assert.equal(deps.interrupts.length, 0)
  assert.equal(deps.worktreeRemoves.length, 0)
  const snap = await roots.snapshot("r")
  assert.equal(snap.tasks.find((t) => t.id === "T-3")!.stage, "abandoned")
  const later = await engine.dispatch("r", { taskID: "T-3" })
  assert.equal(later.ok, false)
})

test("tailReportText keeps short text and trims long text at a word boundary", () => {
  assert.equal(tailReportText("short"), "short")
  const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ")
  const tail = tailReportText(long, 300)
  assert.ok(tail.length <= 300)
  assert.ok(tail.startsWith("word"), `starts on a word: ${tail.slice(0, 20)}`)
  assert.equal(long.endsWith(tail), true, "keeps the tail of the text")
  // No whitespace: hard cut at the cap.
  assert.equal(tailReportText("x".repeat(500), 300).length, 300)
  // Cut with whitespace right after the cap: trims the partial first word.
  const words = "alpha ".repeat(100) + "omega"
  const trimmed = tailReportText(words, 300)
  assert.ok(trimmed.length <= 300)
  assert.ok(trimmed.startsWith("alpha"), "begins on a whole word")
})

// buildSnapshot accepts the root state; sanity check the heading is only present when set.
test("snapshot omits planHeading until a plan exists", async () => {
  const { roots } = setup()
  const snap = await roots.snapshot("r")
  assert.equal("planHeading" in snap, false)
  assert.ok(buildSnapshot)
})
