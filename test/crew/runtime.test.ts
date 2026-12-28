import { test } from "node:test"
import assert from "node:assert/strict"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { startObserver } from "../../src/crew/observe.ts"
import { applyTask } from "../../src/crew/state.ts"
import type { CrewEvent, CrewTask } from "../../src/crew/types.ts"

let seq = 0
const ev = (type: string, data: Record<string, unknown>, at = 0): CrewEvent => ({ id: `evt-${type}-${++seq}`, type, at, data })
const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (cond()) return
    await tick(5)
  }
  throw new Error("timed out waiting for condition")
}

const task = (over: Partial<CrewTask> = {}): CrewTask => ({
  id: "T-1",
  rootID: "r",
  title: "fix retry",
  brief: "b",
  files: ["src/a.ts"],
  stage: "building",
  health: "ok",
  attempt: 1,
  attempts: [],
  time: { createdAt: 10, updatedAt: 10 },
  ...over,
})

test("observer reduces events into a snapshot, persists the root and publishes changed", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth refactor", agent: "build", directory: "D:/proj", projectID: "proj" })
  const roots = createRoots(deps)
  const seenEvents: string[] = []
  const endings: Array<[string, string]> = []
  const stop = startObserver(deps, roots, {
    onEvent: (_root, e) => seenEvents.push(e.type),
    onSessionEnd: (_root, sid, outcome) => endings.push([sid, outcome]),
  })
  try {
    deps.push(ev("session.created", { sessionID: "r", title: "auth refactor", agent: "build" }, 1))
    deps.push(ev("session.execution.started", { sessionID: "r" }, 2))
    deps.push(ev("tool.before", { sessionID: "r", callID: "c1", tool: "shell", input: { command: "npm test" } }, 3))

    await until(() => roots.get("r")?.agents.get("r")?.state === "tool")
    const root = await roots.hydrate("r")
    assert.equal(root.agents.get("r")!.activity, "Running npm test")
    assert.deepEqual(root.agents.get("r")!.tool, { name: "shell", since: deps.clock.now, status: "running" })

    const snap = await roots.snapshot("r")
    assert.equal(snap.agents.find((a) => a.sessionID === "r")!.state, "tool")
    assert.equal(snap.title, "auth refactor")
    assert.equal(snap.rootID, "r")

    deps.push(ev("session.execution.succeeded", { sessionID: "r" }, 4))
    await until(() => root.agents.get("r")!.state === "done" && deps.published.some((p) => p.event === "changed"))
    assert.equal(root.agents.get("r")!.state, "done")
    assert.ok(endings.some(([sid, outcome]) => sid === "r" && outcome === "succeeded"))
    assert.ok(seenEvents.includes("tool.before"))
    assert.ok(seenEvents.includes("session.execution.succeeded"))

    await until(() => deps.stored.has("crew/root/r"))
    // The last coalesced flush carries the final version.
    await until(() => {
      const list = deps.published.filter((p) => p.event === "changed")
      return list.length > 0 && list[list.length - 1].data?.version === root.version
    })
    const stored = deps.stored.get("crew/root/r") as Record<string, unknown>
    assert.equal(stored.schemaVersion, 1)
    assert.equal(stored.rootID, "r")
    assert.equal(stored.title, "auth refactor")
    assert.equal(stored.directory, "D:/proj")
    assert.deepEqual(stored.tasks, [])
    assert.deepEqual(stored.modelOverrides, {})
    assert.equal(typeof stored.updatedAt, "number")
    const changed = deps.published.filter((p) => p.event === "changed")
    assert.ok(changed.length >= 1)
    assert.equal(changed[changed.length - 1].data?.rootID, "r")
    assert.equal(changed[changed.length - 1].data?.version, root.version)
  } finally {
    stop()
  }
})

test("persisted tasks and model overrides survive a fresh roots instance on the same storage", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth", agent: "build", directory: "D:/proj" })
  const roots = createRoots(deps)
  const root = await roots.hydrate("r")
  applyTask(root, task({ workerSessionID: "w1" }))
  root.modelOverrides = { developer: "go/flash" }
  await roots.persist(root)
  assert.ok(deps.storageSets.includes("crew/root/r"))
  assert.ok(deps.stored.has("crew/root/r"))

  const deps2 = createFakeDeps({ directory: "D:/proj", store: deps.stored })
  deps2.sessionsData.set("r", deps.sessionsData.get("r")!)
  deps2.sessionsData.set("w1", {
    id: "w1",
    title: "@fix",
    agent: "crew-developer",
    directory: "D:/wt",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } },
  })
  const roots2 = createRoots(deps2)
  const snap = await roots2.snapshot("r")
  assert.equal(snap.tasks.length, 1)
  assert.equal(snap.tasks[0].id, "T-1")
  assert.equal(snap.tasks[0].workerSessionID, "w1")
  assert.deepEqual(snap.tasks[0].files, ["src/a.ts"])
  const root2 = roots2.get("r")!
  assert.equal(root2.modelOverrides?.developer, "go/flash")
  // the worker session recorded on the task is restored under the root
  const w1 = snap.agents.find((a) => a.sessionID === "w1")!
  assert.equal(w1.role, "developer")
  assert.equal(w1.crew, true)
  assert.equal(w1.parentID, "r")
  assert.equal(w1.taskID, "T-1")
})

test("hydrate rebuilds Needs you, pending asks and the report from live permissions, forms and messages", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth", agent: "build", directory: "D:/proj" })
  deps.sessionsData.set("w1", {
    id: "w1",
    agent: "crew-developer",
    directory: "D:/wt",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } },
  })
  deps.stored.set("crew/root/r", {
    schemaVersion: 1,
    rootID: "r",
    title: "auth",
    directory: "D:/proj",
    tasks: [task({ workerSessionID: "w1" })],
    modelOverrides: {},
    updatedAt: 1,
  })
  deps.permissionsData.set("r", [{ id: "perm_root", sessionID: "r", action: "shell", resources: ["git push origin main"] }])
  deps.permissionsData.set("w1", [{ id: "perm_w1", sessionID: "w1", action: "shell", resources: ["npm install"] }])
  deps.formsData.set("w1", [{ id: "frm_w1", sessionID: "w1", title: "Which env?", fields: [{ key: "env", title: "Env" }] }])
  deps.messagesData.set("w1", [
    { id: "m1", role: "user", text: "fix the retry" },
    { id: "m2", role: "assistant", text: "Fixed the retry. Waiting for review." },
  ])
  const roots = createRoots(deps)
  const snap = await roots.snapshot("r")
  assert.equal(snap.needs.length, 1)
  assert.equal(snap.needs[0].kind, "permission")
  assert.equal(snap.needs[0].requestID, "perm_root")
  assert.equal(snap.needs[0].sessionID, "r")
  assert.equal(snap.asks.length, 2)
  assert.deepEqual(snap.asks.map((a) => a.id).sort(), ["form:frm_w1", "perm:perm_w1"])
  const root = roots.get("r")!
  assert.equal(root.agents.get("w1")!.report, "Fixed the retry. Waiting for review.")
  assert.equal(root.agents.get("w1")!.state, "blocked")
  assert.equal(root.agents.get("w1")!.waitingOn, "coordinator")
  assert.equal(root.agents.get("w1")!.activity, "Asking the coordinator: Which env?")
  assert.equal(root.agents.get("r")!.pendingAsks, 2)
  assert.equal(root.agents.get("r")!.state, "blocked")
  assert.equal(root.agents.get("r")!.waitingOn, "user")
  assert.equal(root.feed.some((f) => /cost|token/i.test(f.text)), false)
})

test("hydrate carries each session's creation time into the agent timeline", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth", agent: "build", directory: "D:/proj", time: { created: 1000, updated: 5000 } })
  deps.sessionsData.set("w1", {
    id: "w1",
    agent: "crew-developer",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } },
    time: { created: 2000, updated: 3000 },
  })
  const roots = createRoots(deps)
  const snap = await roots.snapshot("r")
  const root = snap.agents.find((a) => a.sessionID === "r")!
  const worker = snap.agents.find((a) => a.sessionID === "w1")!
  assert.equal(root.time.createdAt, 1000)
  assert.equal(worker.time.createdAt, 2000)
  assert.equal(worker.time.updatedAt, 3000)
})

test("live session.created events with a nested time block also record creation time", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth", agent: "build", directory: "D:/proj", time: { created: 1000, updated: 1000 } })
  const roots = createRoots(deps)
  const stop = startObserver(deps, roots, {})
  try {
    deps.push(ev("session.created", { sessionID: "r", title: "auth", time: { created: 1000, updated: 1000 } }))
    deps.push(
      ev("session.created", {
        sessionID: "w1",
        parentID: "r",
        agent: "crew-developer",
        metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } },
        time: { created: 2500, updated: 2600 },
      }),
    )
    await until(() => roots.get("r")?.agents.has("w1") === true)
    const root = roots.get("r")!
    assert.equal(root.agents.get("w1")!.time.createdAt, 2500)
  } finally {
    stop()
  }
})

test("roots.steps summarizes an agent session's messages into narrative bead steps", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.messagesData.set("w1", [
    { id: "u1", role: "user", at: 1, text: "fix retry" },
    {
      id: "m1",
      role: "assistant",
      at: 2,
      text: "Fixed retry and tests pass.",
      tools: [
        { callID: "c1", name: "edit", input: { path: "src/retry.ts" }, status: "completed" },
        { callID: "c2", name: "bash", input: { command: "pnpm test" }, status: "completed" },
      ],
    },
  ])
  const roots = createRoots(deps)
  const steps = await roots.steps("w1")
  assert.deepEqual(
    steps.map((s) => [s.kind, s.label]),
    [
      ["edit", "Updated source files"],
      ["shell", "Ran tests"],
      ["report", "Reported: Fixed retry and tests pass"],
    ],
  )
  assert.deepEqual(await roots.steps("missing"), [])
})

test("an unknown stored schemaVersion is ignored and defaults are used", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth", agent: "build", directory: "D:/proj" })
  deps.stored.set("crew/root/r", { schemaVersion: 99, rootID: "r", tasks: [task()], modelOverrides: {} })
  const roots = createRoots(deps)
  const snap = await roots.snapshot("r")
  assert.equal(snap.tasks.length, 0)
  assert.ok(deps.logs.warn.some((w) => w.includes("schemaVersion")))
})

test("replayed event ids are ignored (dedupe per root)", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "t", agent: "build", directory: "D:/proj" })
  const roots = createRoots(deps)
  const seen: string[] = []
  const stop = startObserver(deps, roots, { onEvent: (_root, e) => seen.push(e.id) })
  try {
    deps.push(ev("session.created", { sessionID: "r", title: "t" }, 0))
    const started: CrewEvent = { id: "same-id", type: "session.execution.started", at: 1, data: { sessionID: "r" } }
    deps.push(started)
    deps.push({ ...started, at: 2 })
    deps.push({ ...started, at: 3 })
    await until(() => seen.includes("same-id"))
    await tick(30)
    assert.equal(seen.filter((id) => id === "same-id").length, 1)
    const root = roots.get("r")!
    assert.equal(root.segments.get("r")?.length ?? 0, 1, "replayed start opens one work segment")
    assert.ok(!root.feed.some((f) => f.text === "started working"), "start is not feed noise")
  } finally {
    stop()
  }
})

test("worker events resolve to the coordinator root; onAsk fires for worker asks; timeline closes bars at now", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth", agent: "build", directory: "D:/proj" })
  const roots = createRoots(deps)
  const asked: Array<{ sessionID: string; type: string }> = []
  const stop = startObserver(deps, roots, { onAsk: (_root, e) => asked.push({ sessionID: String(e.data.sessionID), type: e.type }) })
  try {
    deps.push(ev("session.created", { sessionID: "r", title: "auth" }))
    deps.push(
      ev("session.created", {
        sessionID: "w1",
        parentID: "r",
        agent: "crew-developer",
        metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } },
      }),
    )
    deps.push(ev("session.execution.started", { sessionID: "w1" }))
    deps.push(ev("tool.before", { sessionID: "w1", callID: "c1", tool: "edit", input: { path: "src/a.ts" } }))
    await until(() => roots.get("r")?.agents.get("w1")?.state === "tool")
    deps.advance(500)
    deps.push(ev("tool.after", { sessionID: "w1", callID: "c1", tool: "edit", status: "completed" }))
    await until(() => roots.get("r")?.agents.get("w1")?.state === "thinking")
    deps.advance(1000)
    deps.push(ev("permission.asked", { id: "req1", sessionID: "w1", action: "shell", resources: ["npm ci"] }))
    await until(() => roots.get("r")?.asks.length === 1)
    const root = roots.get("r")!
    assert.equal(root.agents.get("w1")!.waitingOn, "coordinator")
    assert.equal(root.agents.get("w1")!.state, "blocked")
    assert.equal(root.agents.get("r")!.pendingAsks, 1)
    assert.equal(root.needs.length, 0)
    assert.deepEqual(asked, [{ sessionID: "w1", type: "permission.asked" }])
    assert.deepEqual(root.agents.get("w1")!.files, ["src/a.ts"])

    deps.advance(5000)
    const timeline = await roots.timeline("r")
    const w1 = timeline.filter((s) => s.sessionID === "w1")
    const toolSeg = w1.find((s) => s.kind === "tool")
    assert.ok(toolSeg)
    assert.equal(toolSeg!.label, "Editing src/a.ts")
    assert.ok(toolSeg!.end > toolSeg!.start)
    assert.ok(toolSeg!.end <= deps.clock.now)
    const blockedSeg = w1.find((s) => s.kind === "blocked")
    assert.ok(blockedSeg)
    assert.equal(blockedSeg!.end, deps.clock.now)
    assert.equal(timeline[0].start <= timeline[timeline.length - 1].start, true)

    deps.push(ev("permission.replied", { sessionID: "w1", requestID: "req1" }))
    await until(() => roots.get("r")!.asks.length === 0)
    assert.equal(root.agents.get("r")!.pendingAsks, 0)
    assert.equal(root.agents.get("w1")!.state, "thinking")
    assert.equal(root.agents.get("w1")!.waitingOn, undefined)
  } finally {
    stop()
  }
})

test("snapshot/hydrate resolve a native child or crew worker session to the coordinator root", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "root", agent: "build", directory: "D:/proj" })
  deps.sessionsData.set("c1", { id: "c1", title: "child", parentID: "r", agent: "general", directory: "D:/proj" })
  deps.sessionsData.set("w1", {
    id: "w1",
    title: "@crew developer",
    agent: "crew-developer",
    directory: "D:/proj",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", parentID: "r" } },
  })
  const roots = createRoots(deps)
  const fromChild = await roots.snapshot("c1")
  assert.equal(fromChild.rootID, "r")
  const fromWorker = await roots.snapshot("w1")
  assert.equal(fromWorker.rootID, "r")
  assert.equal(roots.all().length, 1)
  assert.ok(roots.get("r"))
  assert.ok(fromWorker.agents.some((a) => a.sessionID === "w1" && a.crew))
})

test("concurrent hydrate calls share one RootState; snapshot of an unknown session creates the root", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  const roots = createRoots(deps)
  const [a, b] = await Promise.all([roots.hydrate("r"), roots.hydrate("r")])
  assert.equal(a, b)
  assert.equal(a.rootID, "r")
  assert.equal(a.directory, "D:/proj")
  const snap = await roots.snapshot("r")
  assert.equal(snap.rootID, "r")
  assert.equal(snap.agents.length, 1)
  assert.equal(snap.agents[0].role, "coordinator")
  assert.deepEqual(roots.all().map((r) => r.rootID), ["r"])
})
