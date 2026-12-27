import { test } from "node:test"
import assert from "node:assert/strict"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { startObserver, engineHandlers } from "../../src/crew/observe.ts"
import { askFromForm, askFromPermission, askWakeText } from "../../src/crew/asks.ts"
import { createWakeQueue } from "../../src/crew/messages.ts"
import { crewToolDefs } from "../../src/tools.ts"
import type { AgentNode, CrewEvent, PendingAsk } from "../../src/crew/types.ts"

let seq = 0
const ev = (type: string, data: Record<string, unknown>, at = 1): CrewEvent => ({ id: `evt-${type}-${++seq}`, type, at, data })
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
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "auth refactor", agent: "build", directory: "D:/proj", projectID: "proj_1" })
  deps.sessionsData.set("w", {
    id: "w",
    title: "@api-tests",
    agent: "crew-developer",
    directory: "D:/proj",
    projectID: "proj_1",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", label: "api-tests", parentID: "r" } },
  })
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

function worker(status: "blocked" | "thinking" = "thinking"): AgentNode {
  return {
    sessionID: "w",
    parentID: "r",
    rootID: "r",
    crew: true,
    role: "developer",
    name: "@api-tests",
    label: "api-tests",
    agent: "crew-developer",
    state: status,
    activity: "Thinking…",
    taskID: "T-1",
    time: { updatedAt: 1 },
    files: [],
  }
}

function coordinator(): AgentNode {
  return {
    sessionID: "r",
    parentID: "r",
    rootID: "r",
    crew: false,
    role: "coordinator",
    name: "coordinator",
    agent: "build",
    state: "thinking",
    activity: "Thinking…",
    pendingAsks: 0,
    time: { updatedAt: 1 },
    files: [],
  }
}

// ---------------------------------------------------------------------------
// asks.ts: building asks from events and wake texts
// ---------------------------------------------------------------------------

test("askFromPermission builds a pending ask for a worker and null for the root session", () => {
  const ask = askFromPermission(ev("permission.asked", { id: "perm_1", sessionID: "w", action: "shell", resources: ["npm install"] }, 42), worker())
  assert.ok(ask)
  assert.equal(ask!.id, "perm:perm_1")
  assert.equal(ask!.kind, "permission")
  assert.equal(ask!.rootID, "r")
  assert.equal(ask!.sessionID, "w")
  assert.equal(ask!.agentName, "@api-tests")
  assert.equal(ask!.taskID, "T-1")
  assert.equal(ask!.requestID, "perm_1")
  assert.equal(ask!.title, "@api-tests asks permission to run npm install")
  assert.equal(ask!.detail, "npm install")
  assert.equal(ask!.escalated, false)
  assert.equal(ask!.createdAt, 42)

  assert.equal(askFromPermission(ev("permission.asked", { id: "perm_r", sessionID: "r", action: "shell", resources: ["git push"] }), coordinator()), null)
  assert.equal(askFromPermission(ev("permission.asked", { sessionID: "w", action: "shell", resources: ["ls"] }), worker()), null, "no request id")
})

test("askFromForm builds a question ask and null for the root session", () => {
  const ask = askFromForm(ev("form.created", { id: "frm_1", sessionID: "w", title: "Which env?", fields: [{ key: "env", title: "Env" }] }, 9), worker())
  assert.ok(ask)
  assert.equal(ask!.id, "form:frm_1")
  assert.equal(ask!.kind, "question")
  assert.equal(ask!.formID, "frm_1")
  assert.equal(ask!.title, "@api-tests asks: Which env?")
  assert.equal(ask!.detail, "Env")
  assert.equal(askFromForm(ev("form.created", { id: "frm_r", sessionID: "r", title: "Q", fields: [] }), coordinator()), null)
  assert.equal(askFromForm(ev("form.created", { sessionID: "w", title: "Q", fields: [] }), worker()), null, "no form id")
})

test("askWakeText names the worker, task, request id and both escalation routes", () => {
  const perm = askFromPermission(ev("permission.asked", { id: "perm_w1", sessionID: "w", action: "shell", resources: ["npm install"] }), worker())!
  assert.equal(
    askWakeText(perm),
    'Crew: @api-tests (T-1) asks permission to run npm install in its worktree. Allow: crew_decide({ requestID: "perm_w1", decision: "allow" }), deny: crew_decide({ requestID: "perm_w1", decision: "deny", message }), or crew_escalate({ requestID: "perm_w1", title, detail }).',
  )

  const question = askFromForm(ev("form.created", { id: "frm_w1", sessionID: "w", title: "Which env?", fields: [{ key: "env", title: "Env" }] }), worker())!
  const qtext = askWakeText(question)
  assert.ok(qtext.includes("@api-tests (T-1) asks: Which env?"))
  assert.ok(qtext.includes('crew_decide({ formID: "frm_w1", decision: "answer"'))
  assert.ok(qtext.includes('crew_escalate({ formID: "frm_w1", title, detail })'))

  // A native subagent (no task) has no task tag and no worktree phrase.
  const native = askFromPermission(
    ev("permission.asked", { id: "perm_n", sessionID: "n1", action: "shell", resources: ["git status"] }),
    { ...worker(), sessionID: "n1", name: "@general", taskID: undefined, crew: false, role: "subagent" },
  )!
  const ntext = askWakeText(native)
  assert.ok(ntext.startsWith("Crew: @general asks permission to run git status. Allow: crew_decide("))
  assert.equal(ntext.includes("in its worktree"), false)
})

// ---------------------------------------------------------------------------
// Observer + engine: worker asks go to the coordinator, never to Needs you
// ---------------------------------------------------------------------------

test("worker permission.asked becomes a pending ask, blocks the worker on the coordinator and wakes the coordinator once", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("permission.asked", { id: "req-1", sessionID: "w", action: "shell", resources: ["npm install"] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)

    const snap = await roots.snapshot("r")
    assert.equal(snap.asks.length, 1)
    assert.equal(snap.asks[0].kind, "permission")
    assert.equal(snap.asks[0].requestID, "req-1")
    assert.equal(snap.asks[0].taskID, "T-1")
    assert.equal(snap.asks[0].title, "@api-tests asks permission to run npm install")
    assert.equal(snap.needs.length, 0, "a worker ask never enters Needs you")
    const w = snap.agents.find((a) => a.sessionID === "w")!
    assert.equal(w.waitingOn, "coordinator")
    assert.equal(w.state, "blocked")
    const r = snap.agents.find((a) => a.sessionID === "r")!
    assert.equal(r.pendingAsks, 1)

    // The wake is coalesced: nothing sent until the window elapses / flushes.
    assert.equal(deps.synthetics.length, 0)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1)
    assert.equal(deps.synthetics[0].sessionID, "r")
    assert.equal(deps.synthetics[0].description, "crew")
    assert.ok(deps.synthetics[0].text.includes("req-1"))
    assert.ok(deps.synthetics[0].text.includes("npm install"))
    assert.ok(deps.synthetics[0].text.includes("crew_decide"))
    assert.ok(deps.synthetics[0].text.includes("crew_escalate"))

    await until(() => deps.published.some((p) => p.event === "changed" && p.data?.rootID === "r"))
    assert.equal(deps.published.some((p) => p.event === "needs"), false, "no needs event for a worker ask")
  } finally {
    stop()
  }
})

test("two asks within 100 ms coalesce into one coordinator message listing both", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("permission.asked", { id: "req-A", sessionID: "w", action: "shell", resources: ["npm install"] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)
    deps.advance(100)
    deps.push(ev("form.created", { id: "frm-B", sessionID: "w", title: "Which env?", fields: [{ key: "env", title: "Env" }] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 2)

    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1, "one coalesced message")
    const text = deps.synthetics[0].text
    assert.ok(text.includes("req-A"), "first ask listed")
    assert.ok(text.includes("frm-B"), "second ask listed")
    assert.equal(roots.get("r")!.agents.get("r")!.pendingAsks, 2)
  } finally {
    stop()
  }
})

// ---------------------------------------------------------------------------
// crew_decide
// ---------------------------------------------------------------------------

test("crew_decide allow replies once, settles the ask and the worker returns to thinking", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("permission.asked", { id: "req-1", sessionID: "w", action: "shell", resources: ["npm install"] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)
    await engine.flushWakes()
    const root = await roots.hydrate("r")
    const before = deps.storageSets.length

    const res = await engine.decide(root, { requestID: "req-1", decision: "allow" })
    assert.deepEqual(res, { ok: true })
    assert.deepEqual(deps.permissionReplies, [{ sessionID: "w", requestID: "req-1", decision: "once" }])
    assert.equal(root.asks.length, 0)
    assert.equal(root.agents.get("r")!.pendingAsks, 0)
    assert.equal(root.agents.get("w")!.state, "thinking")
    assert.equal(root.agents.get("w")!.waitingOn, undefined)
    assert.ok(deps.storageSets.length > before, "persisted the settled root")
    assert.ok(deps.published.some((p) => p.event === "changed"))

    // The host then emits permission.replied; state stays settled and nothing new is woken.
    deps.push(ev("permission.replied", { sessionID: "w", requestID: "req-1", decision: "once" }))
    await tick(20)
    assert.equal(root.asks.length, 0)
    assert.equal(root.agents.get("w")!.state, "thinking")
    assert.equal(root.agents.get("r")!.pendingAsks, 0)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1, "no extra wake after the decided ask replays its reply")
  } finally {
    stop()
  }
})

test("crew_decide deny rejects with the message; invalid decisions and missing asks are refused", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    const root = await roots.hydrate("r")
    assert.equal((await engine.decide(root, { decision: "allow" })).ok, false)
    assert.equal((await engine.decide(root, { requestID: "nope", decision: "allow" })).ok, false)

    deps.push(ev("permission.asked", { id: "req-2", sessionID: "w", action: "shell", resources: ["rm -rf build"] }))
    await until(() => root.asks.length === 1)
    const wrong = await engine.decide(root, { requestID: "req-2", decision: "answer", answer: { x: 1 } })
    assert.equal(wrong.ok, false)
    assert.match(wrong.error ?? "", /allow.*deny/)
    assert.equal(deps.permissionReplies.length, 0)

    const denied = await engine.decide(root, { requestID: "req-2", decision: "deny", message: "do not wipe build" })
    assert.deepEqual(denied, { ok: true })
    assert.deepEqual(deps.permissionReplies, [{ sessionID: "w", requestID: "req-2", decision: "reject", message: "do not wipe build" }])
    assert.equal(root.asks.length, 0)
  } finally {
    stop()
  }
})

test("crew_decide refuses an escalated ask with the panel error and leaves it pending", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("permission.asked", { id: "req-esc", sessionID: "w", action: "shell", resources: ["npm publish"] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)
    const root = await roots.hydrate("r")
    root.asks[0].escalated = true
    const res = await engine.decide(root, { requestID: "req-esc", decision: "allow" })
    assert.deepEqual(res, { ok: false, error: "already escalated — answer in the panel or wait" })
    assert.equal(deps.permissionReplies.length, 0)
    assert.equal(root.asks.length, 1)
  } finally {
    stop()
  }
})

test("crew_decide for a worker's form replies with the answer object and settles the ask", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("form.created", { id: "frm-1", sessionID: "w", title: "Which env?", fields: [{ key: "env", title: "Env" }] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)
    const snap = await roots.snapshot("r")
    assert.equal(snap.asks[0].kind, "question")
    assert.equal(snap.asks[0].title, "@api-tests asks: Which env?")
    assert.equal(snap.needs.length, 0)

    const root = await roots.hydrate("r")
    const wrong = await engine.decide(root, { formID: "frm-1", decision: "allow" })
    assert.equal(wrong.ok, false)
    assert.equal(deps.formReplies.length, 0)

    const res = await engine.decide(root, { formID: "frm-1", decision: "answer", answer: { env: "staging" } })
    assert.deepEqual(res, { ok: true })
    assert.deepEqual(deps.formReplies, [{ sessionID: "w", formID: "frm-1", answer: { env: "staging" } }])
    assert.equal(root.asks.length, 0)
    assert.equal(root.agents.get("r")!.pendingAsks, 0)
    assert.equal(root.agents.get("w")!.state, "thinking")

    deps.push(ev("form.replied", { id: "frm-1", sessionID: "w", answer: { env: "staging" } }))
    await tick(20)
    assert.equal(root.asks.length, 0, "form.replied after crew_decide is a no-op")
    assert.equal(deps.synthetics.length, 0, "the coordinator is not woken about its own decision")
  } finally {
    stop()
  }
})

test("a worker form answered outside crew_decide wakes the coordinator with the answer", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("form.created", { id: "frm-2", sessionID: "w", title: "Which env?", fields: [{ key: "env", title: "Env" }] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1)

    deps.push(ev("form.replied", { id: "frm-2", sessionID: "w", answer: { env: "prod" } }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 0)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 2)
    assert.ok(deps.synthetics[1].text.includes("frm-2"))
    assert.ok(deps.synthetics[1].text.includes("prod"))
  } finally {
    stop()
  }
})

test("a worker permission answered outside crew_decide wakes the coordinator with the reply", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("permission.asked", { id: "req-host", sessionID: "w", action: "shell", resources: ["npm ci"] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)
    deps.push(ev("permission.replied", { sessionID: "w", requestID: "req-host", reply: "reject" }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 0)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 1, "ask and resolution coalesce into one wake")
    const text = deps.synthetics[0].text
    assert.ok(text.includes('asks permission to run npm ci'))
    assert.ok(text.includes('the permission request "req-host" for a worker was answered (reject)'))
  } finally {
    stop()
  }
})

test("a permission.asked on the root session is a Needs-you item, not a coordinator ask", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("permission.asked", { id: "req-root", sessionID: "r", action: "shell", resources: ["git push origin main"] }))
    await until(() => (roots.get("r")?.needs.length ?? 0) === 1)
    const snap = await roots.snapshot("r")
    assert.equal(snap.asks.length, 0)
    assert.equal(snap.needs.length, 1)
    assert.equal(snap.needs[0].kind, "permission")
    assert.equal(snap.needs[0].requestID, "req-root")
    const r = snap.agents.find((a) => a.sessionID === "r")!
    assert.equal(r.waitingOn, "user")
    assert.equal(r.pendingAsks, 0)
    await engine.flushWakes()
    assert.equal(deps.synthetics.length, 0, "root blockers do not wake the root")
  } finally {
    stop()
  }
})

test("crew_decide tool answers the coordinator's root and refuses calls from other sessions", async () => {
  const { deps, roots, engine } = setup()
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    deps.push(ev("permission.asked", { id: "req-tool", sessionID: "w", action: "shell", resources: ["npm run lint"] }))
    await until(() => (roots.get("r")?.asks.length ?? 0) === 1)
    const defs = crewToolDefs(engine)
    assert.ok(defs.some((d) => d.name === "decide"))
    const decide = defs.find((d) => d.name === "decide")!
    const schema = decide.input as {
      properties: { decision: { enum: string[] }; requestID?: unknown; formID?: unknown; answer?: unknown; message?: unknown }
      required: string[]
    }
    assert.deepEqual(schema.properties.decision.enum, ["allow", "deny", "answer"])
    assert.deepEqual(schema.required, ["decision"])

    const fromWorker = await decide.execute({ requestID: "req-tool", decision: "allow" }, { sessionID: "w" })
    assert.equal(fromWorker.content.includes("coordinator"), true)
    assert.equal(deps.permissionReplies.length, 0, "a worker cannot answer its own ask")

    const ok = await decide.execute({ requestID: "req-tool", decision: "allow" }, { sessionID: "r" })
    assert.ok(ok.content.includes("req-tool") || ok.content.includes("allow"))
    assert.deepEqual(deps.permissionReplies, [{ sessionID: "w", requestID: "req-tool", decision: "once" }])
    assert.equal((await roots.hydrate("r")).asks.length, 0)

    const bad = await decide.execute({ requestID: "missing", decision: "deny" }, { sessionID: "r" })
    assert.ok(bad.content.length > 0)
  } finally {
    stop()
  }
})

// ---------------------------------------------------------------------------
// wake sender + coalescing queue
// ---------------------------------------------------------------------------

test("wake retries once on failure and logs when both attempts fail", async () => {
  const { deps, roots, engine } = setup()
  const root = await roots.hydrate("r")
  const real = deps.sessions.synthetic
  let calls = 0
  deps.sessions.synthetic = async (sessionID, text, description) => {
    calls += 1
    if (calls === 1) throw new Error("inbox busy")
    await real(sessionID, text, description)
  }
  await engine.wake(root, "Crew: first try fails")
  assert.equal(calls, 2)
  assert.equal(deps.synthetics.length, 1)
  assert.equal(deps.synthetics[0].text, "Crew: first try fails")
  assert.equal(deps.synthetics[0].description, "crew")

  deps.sessions.synthetic = async () => {
    calls += 1
    throw new Error("still busy")
  }
  const before = deps.logs.warn.length
  await engine.wake(root, "Crew: both fail")
  assert.equal(calls, 4)
  assert.ok(deps.logs.warn.length > before, "failure is logged")
  assert.ok(deps.logs.warn.some((w) => w.includes("still busy")))
})

test("wake queue sends one message per window with a real timer and lists every queued line", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  const queue = createWakeQueue(deps, { delayMs: 25 })
  try {
    queue.queue("r", "line one")
    queue.queue("r", "line two")
    assert.equal(deps.synthetics.length, 0)
    await until(() => deps.synthetics.length === 1)
    assert.equal(deps.synthetics[0].text, "line one\nline two")
    assert.equal(deps.synthetics[0].description, "crew")

    queue.queue("r", "later")
    await until(() => deps.synthetics.length === 2)
    assert.equal(deps.synthetics[1].text, "later")
  } finally {
    queue.dispose()
  }
})

test("engine flushWakes is a no-op when nothing is queued and a direct onWorkerAsk adds the ask", async () => {
  const { deps, roots, engine } = setup()
  const root = await roots.hydrate("r")
  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 0)

  const ask: PendingAsk = {
    id: "perm:direct",
    kind: "permission",
    rootID: "r",
    sessionID: "w",
    agentName: "@api-tests",
    taskID: "T-1",
    title: "@api-tests asks permission to run npm test",
    requestID: "direct",
    escalated: false,
    createdAt: 5,
  }
  await engine.onWorkerAsk(root, ask)
  assert.equal(root.asks.length, 1)
  assert.equal(root.agents.get("r")!.pendingAsks, 1)
  assert.equal(deps.stored.has("crew/root/r"), true, "a direct ask is persisted")
  await engine.flushWakes()
  assert.equal(deps.synthetics.length, 1)
  assert.ok(deps.synthetics[0].text.includes('"direct"'))
  // Repeating the same ask does not duplicate state or wake again.
  await engine.onWorkerAsk(root, ask)
  await engine.flushWakes()
  assert.equal(root.asks.length, 1)
  assert.equal(deps.synthetics.length, 1)
})
