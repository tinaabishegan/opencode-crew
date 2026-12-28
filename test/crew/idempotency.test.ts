import { test } from "node:test"
import assert from "node:assert/strict"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { applyTask } from "../../src/crew/state.ts"
import { startObserver, engineHandlers } from "../../src/crew/observe.ts"
import { newTask } from "../../src/crew/tasks.ts"
import type { CrewEvent, CrewTask } from "../../src/crew/types.ts"

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (cond()) return
    await tick(5)
  }
  throw new Error("timed out waiting for condition")
}

function setup() {
  const deps = createFakeDeps({ directory: "D:/proj", projectID: "proj_1" })
  deps.sessionsData.set("r", {
    id: "r",
    title: "Auth refactor",
    agent: "build",
    directory: "D:/proj",
    projectID: "proj_1",
  })
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

// ---------------------------------------------------------------------------
// Event id dedupe
// ---------------------------------------------------------------------------

test("a replayed event id changes the version once and adds no duplicate feed entries or agents", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    const created: CrewEvent = {
      id: "evt-created-1",
      type: "session.created",
      at: 1000,
      data: { sessionID: "w1", parentID: "r", title: "@api-tests", agent: "crew-developer" },
    }
    deps.push(created)
    await until(() => roots.get("r")?.agents.has("w1") === true)
    const snap1 = await roots.snapshot("r")
    const child = snap1.agents.find((a) => a.sessionID === "w1")
    assert.ok(child, "the child session is in the tree")
    assert.equal(child!.parentID, "r")
    assert.equal(child!.role, "subagent")
    assert.equal(child!.name, "@crew-developer")
    const agents1 = snap1.agents.length
    const v1 = snap1.version

    // Replay the exact same event id: the observer drops it before the reducer runs.
    deps.push({ ...created })
    await tick(100)
    const snap2 = await roots.snapshot("r")
    assert.equal(snap2.version, v1, "a duplicate event id does not bump the version")
    assert.equal(snap2.agents.length, agents1, "no duplicate agent nodes")

    // A distinct event adds exactly one tool feed entry and bumps the version once.
    const toolEv: CrewEvent = {
      id: "evt-tool-1",
      type: "tool.before",
      at: 1100,
      data: { sessionID: "w1", callID: "call-1", tool: "bash", input: { command: "npm test" } },
    }
    deps.push(toolEv)
    await until(() => (roots.get("r")?.feed.filter((f) => f.kind === "tool" && f.sessionID === "w1").length ?? 0) >= 1)
    const snap3 = await roots.snapshot("r")
    const toolsAfterOne = snap3.feed.filter((f) => f.kind === "tool" && f.sessionID === "w1")
    assert.equal(toolsAfterOne.length, 1)
    const v3 = snap3.version
    assert.ok(v3 > v1)

    // Replaying the tool event id adds nothing: no second feed entry, no version bump.
    deps.push({ ...toolEv })
    await tick(100)
    const snap4 = await roots.snapshot("r")
    assert.equal(snap4.version, v3, "a replayed tool event id does not bump the version")
    assert.equal(
      snap4.feed.filter((f) => f.kind === "tool" && f.sessionID === "w1").length,
      1,
      "no duplicate tool feed entry",
    )

    // A different event id is still processed (the dedupe cache does not swallow new events).
    deps.push({
      id: "evt-tool-2",
      type: "tool.before",
      at: 1200,
      data: { sessionID: "w1", callID: "call-2", tool: "read", input: { path: "src/a.ts" } },
    })
    await until(() => (roots.get("r")?.feed.filter((f) => f.kind === "tool" && f.sessionID === "w1").length ?? 0) >= 2)
    const snap5 = await roots.snapshot("r")
    assert.equal(snap5.feed.filter((f) => f.kind === "tool" && f.sessionID === "w1").length, 2)
    assert.ok(snap5.version > v3)
  } finally {
    stop()
  }
})

// ---------------------------------------------------------------------------
// Storage failures
// ---------------------------------------------------------------------------

test("a failing storage write keeps in-memory state, surfaces persistError in the snapshot and leaves the stored record at its previous state; the next successful persist clears it", async () => {
  const { deps, roots } = setup()
  const root = await roots.hydrate("r")

  // A first successful persist establishes the stored record with T-1 only.
  applyTask(root, newTask({ id: "T-1", rootID: "r", title: "First", brief: "b", now: 1 }))
  assert.equal(await roots.persist(root), true)
  assert.equal(root.persistError, undefined)
  const before = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
  assert.deepEqual(before.tasks.map((t) => t.id), ["T-1"])

  // Storage starts failing.
  let fail = true
  const realSet = deps.storage.set.bind(deps.storage)
  deps.storage.set = async (key: string, value: unknown) => {
    if (fail) throw new Error("disk full")
    return realSet(key, value)
  }

  applyTask(root, newTask({ id: "T-2", rootID: "r", title: "Second", brief: "b", now: 2 }))
  assert.equal(await roots.persist(root), false)
  assert.equal(root.persistError, "disk full")

  let snap = await roots.snapshot("r")
  assert.equal(snap.persistError, "disk full")
  assert.deepEqual(snap.tasks.map((t) => t.id), ["T-1", "T-2"], "in-memory state is kept")
  const storedAfterFailure = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
  assert.deepEqual(storedAfterFailure.tasks.map((t) => t.id), ["T-1"], "the persisted record still holds the previous state")
  assert.ok(
    deps.logs.warn.some((line) => line.includes("persist failed") && line.includes("disk full")),
    `persist failure is logged: ${deps.logs.warn.join(" | ")}`,
  )

  // The next successful persist saves the full current state and clears the error.
  fail = false
  assert.equal(await roots.persist(root), true)
  assert.equal(root.persistError, undefined)
  snap = await roots.snapshot("r")
  assert.equal(snap.persistError, undefined)
  assert.equal("persistError" in snap, false, "the cleared error is absent from the snapshot")
  const recovered = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
  assert.deepEqual(recovered.tasks.map((t) => t.id), ["T-1", "T-2"])

  // A failure on the very first persist (no stored record yet) is surfaced the same way.
  const fresh = setup()
  const freshRoot = await fresh.roots.hydrate("r")
  fresh.deps.storage.set = async () => {
    throw new Error("read-only storage")
  }
  assert.equal(await fresh.roots.persist(freshRoot), false)
  const freshSnap = await fresh.roots.snapshot("r")
  assert.equal(freshSnap.persistError, "read-only storage")
  assert.equal(fresh.deps.stored.has("crew/root/r"), false)
})

test("the observer resubscribes when the host event stream closes and keeps reducing later events", async () => {
  const { deps, roots, engine } = setup()
  let subscriptions = 0
  const original = deps.events.subscribe.bind(deps.events)
  deps.events.subscribe = (types, signal) => {
    subscriptions += 1
    if (subscriptions === 1) {
      // Simulate the host closing the stream after one event (e.g. a plugin instance
      // reload): the observer must open a fresh subscription, not go silent forever.
      return (async function* () {
        yield {
          id: "stream-1",
          type: "session.created",
          at: 1000,
          data: { sessionID: "w1", parentID: "r", title: "@api-tests", agent: "crew-developer" },
        }
      })()
    }
    return original(types, signal)
  }
  const stop = startObserver(deps, roots, engineHandlers(engine), { resubscribeMs: 5 })
  try {
    await until(() => roots.get("r")?.agents.has("w1") === true)
    await until(() => subscriptions >= 2)
    deps.push({ id: "stream-2", type: "session.execution.started", at: 1100, data: { sessionID: "w1" } })
    await until(() => roots.get("r")?.agents.get("w1")?.state === "thinking")
    deps.push({ id: "stream-3", type: "session.execution.succeeded", at: 1200, data: { sessionID: "w1" } })
    await until(() => roots.get("r")?.agents.get("w1")?.state === "idle")
  } finally {
    stop()
  }
})

test("one failing event is logged and does not kill the observer", async () => {
  const { deps, roots, engine } = setup()
  const root = await roots.hydrate("r")
  const realGet = root.agents.get.bind(root.agents)
  let failOnce = true
  root.agents.get = ((key: string) => {
    if (failOnce) {
      failOnce = false
      throw new Error("boom")
    }
    return realGet(key)
  }) as typeof root.agents.get
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push({
      id: "bad-1",
      type: "session.created",
      at: 1000,
      data: { sessionID: "w1", parentID: "r", title: "@api-tests", agent: "crew-developer" },
    })
    await until(() => deps.logs.warn.some((line) => line.includes("event handling failed") && line.includes("boom")))
    assert.equal(root.agents.has("w1"), false, "the failing event was dropped")
    deps.push({
      id: "good-2",
      type: "session.created",
      at: 1100,
      data: { sessionID: "w1", parentID: "r", title: "@api-tests", agent: "crew-developer" },
    })
    await until(() => root.agents.has("w1") === true)
  } finally {
    stop()
  }
})

test("the observer retries a failed persist after storage recovers, clears persistError and publishes the recovery", async () => {
  const { deps, roots, engine } = setup()
  let fail = true
  const realSet = deps.storage.set.bind(deps.storage)
  deps.storage.set = async (key: string, value: unknown) => {
    if (fail) throw new Error("storage offline")
    return realSet(key, value)
  }
  const stop = startObserver(deps, roots, engineHandlers(engine), { persistRetryMs: 15 })
  try {
    deps.push({
      id: "evt-obs-1",
      type: "session.created",
      at: 1000,
      data: { sessionID: "w1", parentID: "r", title: "@api-tests", agent: "crew-developer" },
    })
    await until(() => roots.get("r")?.persistError === "storage offline")
    assert.equal(deps.stored.has("crew/root/r"), false, "nothing reached storage while it was failing")
    assert.ok((await roots.snapshot("r")).agents.some((a) => a.sessionID === "w1"), "in-memory state is kept")
    const publishedBefore = deps.published.filter((p) => p.event === "changed").length
    await tick(30) // let the first flush's publish settle

    fail = false
    await until(() => roots.get("r")?.persistError === undefined && deps.stored.has("crew/root/r"))
    const snap = await roots.snapshot("r")
    assert.equal(snap.persistError, undefined)
    assert.ok(snap.agents.some((a) => a.sessionID === "w1"))
    const stored = deps.stored.get("crew/root/r") as { tasks: CrewTask[] }
    assert.ok(Array.isArray(stored.tasks))
    await until(() => deps.published.filter((p) => p.event === "changed").length > publishedBefore)
  } finally {
    stop()
  }
})
