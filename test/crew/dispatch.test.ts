import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { crewToolDefs } from "../../src/tools.ts"

const FLASH = "go/deepseek-v4.1-flash-1214"
const PRO = "go/deepseek-v4.1-pro"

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
    metadata: { crew: { rootID: "r", taskID: "T-0", role: "developer", label: "old-worker", parentID: "r" } },
  })
  if (config !== undefined) {
    deps.files.set(join("D:/proj", ".opencode", "crew.json"), JSON.stringify(config))
  }
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

test("developer dispatch creates a worktree, branch and worker session, stores T-1 and prompts the brief", async () => {
  const { deps, roots, engine } = setup()
  const override = await engine.model("r", { role: "developer", model: FLASH })
  assert.equal(override.ok, true, override.content)
  // The main checkout's current branch resolves the merge target.
  deps.gitResults.push({ code: 0, stdout: "main\n", stderr: "" })

  const res = await engine.dispatch("r", {
    title: "Add API tests",
    brief: "Write API tests for the retry endpoint.",
    files: ["tests/api.test.ts"],
  })
  assert.equal(res.ok, true, res.content)
  const dir = "C:/fake/worktrees/t-1-add-api-tests"
  assert.equal(deps.worktreeRecords.length, 1)
  assert.equal(deps.worktreeRecords[0].projectID, "proj_1", "uses the root project's projectID, not the hub's")
  assert.equal(deps.worktreeRecords[0].name, "t-1-add-api-tests")
  assert.equal(deps.createdSessions.length, 1)
  const session = deps.createdSessions[0]

  for (const part of ["T-1", session.id, "crew/T-1-add-api-tests", FLASH]) {
    assert.ok(res.content.includes(part), `content mentions ${part}: ${res.content}`)
  }
  assert.equal(res.data?.taskID, "T-1")
  assert.equal(res.data?.sessionID, session.id)
  assert.equal(res.data?.branch, "crew/T-1-add-api-tests")
  assert.equal(res.data?.model, FLASH)

  // git: currentBranch in the root dir, then the branch checkout in the worktree.
  assert.deepEqual(deps.gitCalls[0], { args: ["rev-parse", "--abbrev-ref", "HEAD"], cwd: "D:/proj" })
  assert.deepEqual(deps.gitCalls[1], { args: ["checkout", "-b", "crew/T-1-add-api-tests", "main"], cwd: dir })

  // session created in the worktree with the crew developer agent, model and metadata
  assert.equal(session.title, "@add-api-tests")
  assert.equal(session.agent, "crew-developer")
  assert.deepEqual(session.model, { providerID: "go", id: "deepseek-v4.1-flash-1214" }, "session model override honored")
  assert.equal(session.directory, dir)
  assert.deepEqual(session.metadata, {
    crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r", label: "add-api-tests" },
  })
  assert.deepEqual(session.permissions, [
    { action: "edit", resource: "**", effect: "allow" },
    { action: "edit", resource: "../*", effect: "deny" },
    { action: "edit", resource: "/*", effect: "deny" },
    { action: "edit", resource: "*:*", effect: "deny" },
  ], "session-scoped edit rules are Location-relative (worktree = session Location) with escape denies")

  // the prompt is the task brief for @crew-develop
  assert.equal(deps.prompts.length, 1)
  assert.equal(deps.prompts[0].sessionID, session.id)
  const prompt = deps.prompts[0].text
  for (const part of ["@crew-develop", "crew/T-1-add-api-tests", "T-1", "Add API tests", "Write API tests for the retry endpoint.", "tests/api.test.ts", dir]) {
    assert.ok(prompt.includes(part), `prompt mentions ${part}`)
  }

  // snapshot: task + agent under the coordinator
  const snap = await roots.snapshot("r")
  assert.equal(snap.tasks.length, 1)
  const t = snap.tasks[0]
  assert.equal(t.id, "T-1")
  assert.equal(t.rootID, "r")
  assert.equal(t.title, "Add API tests")
  assert.equal(t.brief, "Write API tests for the retry endpoint.")
  assert.deepEqual(t.files, ["tests/api.test.ts"])
  assert.equal(t.stage, "building")
  assert.equal(t.health, "ok")
  assert.equal(t.attempt, 1)
  assert.equal(t.role, "developer")
  assert.equal(t.workerSessionID, session.id)
  assert.deepEqual(t.model, { providerID: "go", id: "deepseek-v4.1-flash-1214" })
  assert.deepEqual(t.worktree, { name: "t-1-add-api-tests", branch: "crew/T-1-add-api-tests", directory: dir, target: "main" })
  assert.deepEqual(t.attempts, [])

  const worker = snap.agents.find((a) => a.sessionID === session.id)
  assert.ok(worker, "worker agent appears in the snapshot right after dispatch")
  assert.equal(worker.role, "developer")
  assert.equal(worker.name, "@add-api-tests")
  assert.equal(worker.agent, "crew-developer")
  assert.equal(worker.parentID, "r")
  assert.equal(worker.taskID, "T-1")
  assert.deepEqual(worker.model, { providerID: "go", id: "deepseek-v4.1-flash-1214" })
  assert.deepEqual(worker.worktree, { name: "t-1-add-api-tests", branch: "crew/T-1-add-api-tests", directory: dir })

  assert.ok(deps.stored.has("crew/root/r"), "task persisted")
  assert.ok(deps.published.some((p) => p.event === "changed" && p.data?.rootID === "r"))
  const feed = await roots.hydrate("r")
  assert.ok(feed.feed.some((f) => f.kind === "status" && f.text === "Dispatched T-1: Add API tests"), "dispatch feed entry")
})

test("researcher dispatch creates no worktree and runs in the root directory with crew-researcher", async () => {
  const { deps, roots, engine } = setup()
  const res = await engine.dispatch("r", {
    title: "Research auth flow",
    brief: "Map the auth flow and list the files involved.",
    role: "researcher",
    files: ["src/auth.ts"],
  })
  assert.equal(res.ok, true, res.content)
  assert.equal(deps.worktreeRecords.length, 0, "researchers get no worktree")
  assert.equal(deps.gitCalls.length, 0, "no branch operations for a researcher")
  assert.equal(deps.createdSessions.length, 1)
  const session = deps.createdSessions[0]
  for (const part of ["T-1", session.id, "researcher", "crew-researcher", PRO]) {
    assert.ok(res.content.includes(part), `content mentions ${part}: ${res.content}`)
  }
  assert.equal(session.title, "@research-auth-flow")
  assert.equal(session.agent, "crew-researcher")
  assert.equal(session.directory, "D:/proj")
  assert.deepEqual(session.model, { providerID: "go", id: "deepseek-v4.1-pro" }, "inherits the coordinator model")
  assert.deepEqual(session.metadata, {
    crew: { rootID: "r", taskID: "T-1", role: "researcher", parentID: "r", label: "research-auth-flow" },
  })
  assert.equal(session.permissions, undefined, "read-only role needs no session-scoped allow")

  assert.equal(deps.prompts.length, 1)
  const prompt = deps.prompts[0].text
  for (const part of ["@crew-research", "T-1", "Research auth flow", "Map the auth flow", "read-only", "src/auth.ts"]) {
    assert.ok(prompt.includes(part), `prompt mentions ${part}`)
  }
  assert.ok(!prompt.includes("@crew-develop"))

  const snap = await roots.snapshot("r")
  const t = snap.tasks[0]
  assert.equal(t.id, "T-1")
  assert.equal(t.role, "researcher")
  assert.equal(t.stage, "building")
  assert.equal(t.workerSessionID, session.id)
  assert.equal(t.worktree, undefined)
  assert.deepEqual(t.model, { providerID: "go", id: "deepseek-v4.1-pro" })
  const worker = snap.agents.find((a) => a.sessionID === session.id)!
  assert.equal(worker.role, "researcher")
  assert.equal(worker.name, "@research-auth-flow")
  assert.equal(worker.parentID, "r")
  assert.equal(worker.taskID, "T-1")
  assert.equal(worker.worktree, undefined)
})

test("devops dispatch creates a worktree with the crew-devops agent and goes through the normal worker brief", async () => {
  const { deps, roots, engine } = setup({ merge: { target: "main" } })
  const override = await engine.model("r", { role: "devops", model: FLASH })
  assert.equal(override.ok, true, override.content)

  const res = await engine.dispatch("r", {
    title: "Add CI workflow",
    brief: "Add a GitHub Actions workflow that runs lint, typecheck and tests on pull requests.",
    role: "devops",
    files: [".github/workflows/ci.yml"],
  })
  assert.equal(res.ok, true, res.content)
  assert.equal(res.data?.role, "devops")
  assert.equal(res.data?.taskID, "T-1")
  assert.equal(res.data?.branch, "crew/T-1-add-ci-workflow")
  assert.equal(res.data?.model, FLASH)
  const dir = "C:/fake/worktrees/t-1-add-ci-workflow"
  assert.equal(deps.worktreeRecords.length, 1)
  assert.equal(deps.worktreeRecords[0].name, "t-1-add-ci-workflow")
  assert.equal(deps.createdSessions.length, 1)
  const session = deps.createdSessions[0]
  assert.equal(session.agent, "crew-devops")
  assert.equal(session.directory, dir)
  assert.deepEqual(session.model, { providerID: "go", id: "deepseek-v4.1-flash-1214" })
  assert.deepEqual(session.metadata, {
    crew: { rootID: "r", taskID: "T-1", role: "devops", parentID: "r", label: "add-ci-workflow" },
  })
  assert.ok(Array.isArray(session.permissions) && session.permissions.length > 0, "devops gets session-scoped worktree edit rules")
  const prompt = deps.prompts[0].text
  for (const part of ["@crew-devops", "crew/T-1-add-ci-workflow", "T-1", "Add CI workflow", "tests on pull requests", ".github/workflows/ci.yml", dir, "never `git push`"]) {
    assert.ok(prompt.includes(part), `devops prompt mentions ${part}: ${prompt}`)
  }
  assert.ok(!prompt.includes("@crew-develop"), "devops prompt does not load the developer skill")

  const snap = await roots.snapshot("r")
  const t = snap.tasks[0]
  assert.equal(t.role, "devops")
  assert.equal(t.stage, "building")
  assert.equal(t.workerSessionID, session.id)
  assert.deepEqual(t.worktree, { name: "t-1-add-ci-workflow", branch: "crew/T-1-add-ci-workflow", directory: dir, target: "main" })
  const worker = snap.agents.find((a) => a.sessionID === session.id)!
  assert.equal(worker.role, "devops")
  assert.equal(worker.agent, "crew-devops")
  assert.equal(worker.name, "@add-ci-workflow")
  assert.equal(worker.taskID, "T-1")
})

test("devops has its own maxParallel limit and does not count against developers; claims collide across both worktree roles", async () => {
  const { deps, engine } = setup({ merge: { target: "main" }, roles: { devops: { maxParallel: 2 } } })
  for (let i = 1; i <= 2; i++) {
    const res = await engine.dispatch("r", { title: `CI task ${i}`, brief: `CI brief ${i}`, role: "devops" })
    assert.equal(res.ok, true, res.content)
  }
  const third = await engine.dispatch("r", { title: "CI task 3", brief: "Third", role: "devops" })
  assert.equal(third.ok, false)
  assert.match(third.content, /devops limit reached/i)
  assert.match(third.content, /roles\.devops\.maxParallel/)
  assert.match(third.content, /maxParallel 2/)

  // A developer is still allowed while two devops tasks are active, and a researcher never counts.
  const dev = await engine.dispatch("r", { title: "Feature", brief: "Implement a feature", files: ["src/feature.ts"] })
  assert.equal(dev.ok, true, dev.content)
  const research = await engine.dispatch("r", { title: "Probe", brief: "Look around", role: "researcher" })
  assert.equal(research.ok, true, research.content)
  assert.equal(deps.createdSessions.length, 4, "two devops, one developer and one researcher were created")
})

test("file claims collide across developer and devops tasks in both directions", async () => {
  const { deps, engine } = setup({ merge: { target: "main" } })
  const devClaim = await engine.dispatch("r", { title: "Dockerfile tweak", brief: "Tweak the runtime image", files: ["Dockerfile"] })
  assert.equal(devClaim.ok, true, devClaim.content)
  const opsClash = await engine.dispatch("r", { title: "CI Dockerfile", brief: "Update Dockerfile", role: "devops", files: ["Dockerfile"] })
  assert.equal(opsClash.ok, false)
  assert.ok(opsClash.content.includes(devClaim.data!.taskID as string), opsClash.content)
  assert.ok(opsClash.content.includes("Dockerfile"), opsClash.content)

  const opsClaim = await engine.dispatch("r", { title: "Compose", brief: "Add compose file", role: "devops", files: ["docker-compose.yml"] })
  assert.equal(opsClaim.ok, true, opsClaim.content)
  const devClash = await engine.dispatch("r", { title: "Compose docs", brief: "Document compose", files: ["docker-compose.yml"] })
  assert.equal(devClash.ok, false)
  assert.ok(devClash.content.includes(opsClaim.data!.taskID as string), devClash.content)
  assert.equal(deps.createdSessions.length, 2, "only the two non-overlapping dispatches created sessions")
})

test("a fifth concurrent developer is refused at maxParallel 4 and researchers do not count against it", async () => {
  const { deps, roots, engine } = setup({ merge: { target: "main" } })
  for (let i = 1; i <= 4; i++) {
    const res = await engine.dispatch("r", { title: `Task ${i}`, brief: `Brief ${i}` })
    assert.equal(res.ok, true, res.content)
    assert.equal(res.data?.taskID, `T-${i}`)
  }
  // A researcher is allowed alongside four active developers...
  const research = await engine.dispatch("r", { title: "Probe the code", brief: "Look around", role: "researcher" })
  assert.equal(research.ok, true, research.content)
  assert.equal(research.data?.taskID, "T-5")
  assert.equal(deps.worktreeRecords.length, 4, "only developers get worktrees")

  // ...and the fifth developer is still refused.
  const fifth = await engine.dispatch("r", { title: "Task 5", brief: "Brief 5" })
  assert.equal(fifth.ok, false)
  assert.ok(/max|limit|active|parallel|4/i.test(fifth.content), fifth.content)
  assert.equal(deps.createdSessions.length, 5)
  const snap = await roots.snapshot("r")
  assert.equal(snap.tasks.length, 5)
  assert.equal(snap.tasks.filter((t) => t.role === "developer").length, 4)
})

test("overlapping files are refused naming the conflicting task; empty and disjoint files are allowed", async () => {
  const { deps, roots, engine } = setup({ merge: { target: "main" } })
  const first = await engine.dispatch("r", {
    title: "Auth tests",
    brief: "Test auth",
    files: ["src/auth.ts", "src/shared.ts"],
  })
  assert.equal(first.ok, true, first.content)

  const clash = await engine.dispatch("r", { title: "Session fix", brief: "Fix session", files: ["src/shared.ts"] })
  assert.equal(clash.ok, false)
  assert.ok(clash.content.includes("T-1"), `names the conflicting task: ${clash.content}`)
  assert.ok(clash.content.includes("src/shared.ts"), clash.content)
  assert.equal(deps.createdSessions.length, 1, "no session for the refused dispatch")
  assert.equal(deps.worktreeRecords.length, 1, "no worktree for the refused dispatch")
  assert.equal((await roots.snapshot("r")).tasks.length, 1)

  const disjoint = await engine.dispatch("r", { title: "Docs", brief: "Write docs", files: ["docs/readme.md"] })
  assert.equal(disjoint.ok, true, disjoint.content)
  assert.equal(disjoint.data?.taskID, "T-2")

  const empty1 = await engine.dispatch("r", { title: "Refactor one", brief: "No claims" })
  assert.equal(empty1.ok, true, empty1.content)
  const empty2 = await engine.dispatch("r", { title: "Refactor two", brief: "No claims either", files: [] })
  assert.equal(empty2.ok, true, empty2.content)
  assert.equal(empty2.data?.taskID, "T-4")
  assert.equal(deps.createdSessions.length, 4)
})

test("a worktree API error returns an error and creates no session or task", async () => {
  const { deps, roots, engine } = setup({ merge: { target: "main" } })
  deps.worktrees.create = async () => {
    throw new Error("worktree boom")
  }
  const res = await engine.dispatch("r", { title: "Add tests", brief: "Write tests" })
  assert.equal(res.ok, false)
  assert.ok(/worktree/i.test(res.content), res.content)
  assert.ok(res.content.includes("worktree boom") || /worktree/i.test(res.content))
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.prompts.length, 0)
  assert.equal(deps.worktreeRecords.length, 0)
  const snap = await roots.snapshot("r")
  assert.equal(snap.tasks.length, 0)
})

test("a failed branch checkout cleans up the worktree and creates no session or task", async () => {
  const { deps, roots, engine } = setup({ merge: { target: "main" } })
  deps.gitResults.push({ code: 128, stdout: "", stderr: "fatal: a branch named 'crew/T-1-add-tests' already exists" })
  const res = await engine.dispatch("r", { title: "Add tests", brief: "Write tests" })
  assert.equal(res.ok, false)
  assert.ok(/branch/i.test(res.content), res.content)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.worktreeRecords.length, 0, "the half-created worktree is removed")
  assert.equal(deps.worktreeRemoves.length, 1)
  assert.equal((await roots.snapshot("r")).tasks.length, 0)
})

test("dispatch validates its inputs, the role and the calling session", async () => {
  const { deps, engine } = setup({ merge: { target: "main" } })
  const emptyTitle = await engine.dispatch("r", { title: "   ", brief: "Do it" })
  assert.equal(emptyTitle.ok, false)
  assert.ok(/title/i.test(emptyTitle.content), emptyTitle.content)
  const emptyBrief = await engine.dispatch("r", { title: "Thing", brief: "" })
  assert.equal(emptyBrief.ok, false)
  assert.ok(/brief/i.test(emptyBrief.content), emptyBrief.content)
  const badRole = await engine.dispatch("r", { title: "Thing", brief: "Do it", role: "qa" as never })
  assert.equal(badRole.ok, false)
  assert.ok(/developer|devops|researcher/i.test(badRole.content), badRole.content)
  const fromWorker = await engine.dispatch("w", { title: "Thing", brief: "Do it" })
  assert.equal(fromWorker.ok, false)
  assert.ok(/coordinator/i.test(fromWorker.content), fromWorker.content)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal(deps.worktreeRecords.length, 0)
})

test("an unavailable model fails dispatch naming the model and role before anything is created", async () => {
  const { deps, roots, engine } = setup({
    merge: { target: "main" },
    roles: { developer: { model: "go/does-not-exist" } },
  })
  const res = await engine.dispatch("r", { title: "Add tests", brief: "Write tests" })
  assert.equal(res.ok, false)
  assert.ok(res.content.includes("go/does-not-exist"), res.content)
  assert.ok(res.content.includes("developer"), res.content)
  assert.equal(deps.worktreeRecords.length, 0)
  assert.equal(deps.createdSessions.length, 0)
  assert.equal((await roots.snapshot("r")).tasks.length, 0)
})

test("a project-configured developer model is used when there is no session override", async () => {
  const { deps, engine } = setup({
    merge: { target: "main" },
    roles: { developer: { model: FLASH } },
  })
  const res = await engine.dispatch("r", { title: "Add tests", brief: "Write tests" })
  assert.equal(res.ok, true, res.content)
  assert.deepEqual(deps.createdSessions[0].model, { providerID: "go", id: "deepseek-v4.1-flash-1214" })
  assert.ok(res.content.includes(FLASH))
})

test("crew_dispatch tool exposes the schema and dispatches only for the coordinator", async () => {
  const { deps, engine } = setup({ merge: { target: "main" } })
  const defs = crewToolDefs(engine)
  assert.ok(defs.some((d) => d.name === "dispatch"))
  const tool = defs.find((d) => d.name === "dispatch")!
  const schema = tool.input as {
    properties: {
      taskID: { type: string }
      title: Record<string, unknown>
      brief: Record<string, unknown>
      role: { enum: string[] }
      files: { type: string; items: { type: string } }
    }
    required?: string[]
  }
  assert.equal(schema.required, undefined, "taskID or title+brief: validated at runtime")
  assert.equal(schema.properties.taskID.type, "string")
  assert.deepEqual(schema.properties.role.enum, ["developer", "devops", "researcher"])
  assert.equal(schema.properties.files.type, "array")
  assert.equal(schema.properties.files.items.type, "string")

  const fromWorker = await tool.execute({ title: "Nope", brief: "Nope" }, { sessionID: "w" })
  assert.ok(/coordinator/i.test(fromWorker.content), fromWorker.content)
  assert.equal(deps.createdSessions.length, 0)

  const ok = await tool.execute({ title: "Add tests", brief: "Write tests" }, { sessionID: "r" })
  assert.ok(ok.content.includes("T-1"), ok.content)
  assert.ok(ok.content.includes(deps.createdSessions[0].id), ok.content)
})
