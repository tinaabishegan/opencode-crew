import { test } from "node:test"
import assert from "node:assert/strict"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine } from "../../src/crew/engine.ts"
import { applyEvent } from "../../src/crew/state.ts"
import { startObserver, engineHandlers } from "../../src/crew/observe.ts"
import { crewToolDefs } from "../../src/tools.ts"
import { act } from "../../src/index.ts"
import type { CrewEvent } from "../../src/crew/types.ts"

let seq = 0
const ev = (type: string, data: Record<string, unknown>, at = 1): CrewEvent => ({ id: `evt-${type}-${++seq}`, type, at, data })
const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (cond()) return
    await tick(2)
  }
  throw new Error("timed out waiting for condition")
}

function setup() {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.sessionsData.set("r", { id: "r", title: "release", agent: "build", directory: "D:/proj", projectID: "proj_1" })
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

type HubArg = Parameters<typeof act>[0]
const hub = (s: ReturnType<typeof setup>): HubArg => ({ deps: s.deps, roots: s.roots, engine: s.engine }) as never as HubArg

test("crew_escalate with options blocks until act answer_escalation resolves it; Need and feed entries track it", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")

  const p = engine.escalateFor("r", { title: "Ship to prod?", detail: "release 1.4", options: ["Yes", "No"] })
  await until(() => root.needs.length === 1)
  const need = root.needs[0]
  assert.equal(need.kind, "escalation")
  assert.equal(need.title, "Ship to prod?")
  assert.equal(need.detail, "release 1.4")
  assert.deepEqual(need.options, ["Yes", "No"])
  assert.equal(need.agentName, "coordinator")
  assert.equal(need.sessionID, "r")
  assert.ok(need.escalationID)
  assert.equal(deps.formCreates.length, 0, "an options escalation needs no mirrored form")
  assert.equal(engine.escalations.pending("r"), 1)
  assert.ok(deps.stored.has("crew/root/r"), "the Need is persisted")
  assert.ok(deps.published.some((x) => x.event === "needs" && x.data?.rootID === "r"), "needs event published")
  assert.ok(root.feed.some((f) => f.kind === "escalation" && f.text.includes("Ship to prod?")))
  const snap = await roots.snapshot("r")
  assert.equal(snap.needs.length, 1)
  assert.equal(snap.needs[0].escalationID, need.escalationID)

  const res = await act(hub(s), { sessionID: "r", action: "answer_escalation", targetID: need.escalationID!, payload: { answer: "No" } })
  assert.deepEqual(res, { ok: true })
  const out = await p
  assert.equal(out.ok, true)
  assert.ok(out.content.includes("No"), out.content)
  assert.equal(root.needs.length, 0)
  assert.equal(engine.escalations.pending("r"), 0)
  assert.equal(await engine.escalations.answer(root, need.escalationID!, "Yes"), false, "first answer wins; a late answer returns false")
  const late = await act(hub(s), { sessionID: "r", action: "answer_escalation", targetID: need.escalationID!, payload: { answer: "Yes" } })
  assert.equal(late.ok, false)
  assert.ok(root.feed.some((f) => f.kind === "escalation" && f.text.includes("No")), "answer is in the feed")
})

test("act answer_escalation validates the target and the answer", async () => {
  const s = setup()
  const { roots, engine } = s
  const root = await roots.hydrate("r")
  const p = engine.escalateFor("r", { title: "Pick a target", options: ["staging", "prod"] })
  await until(() => root.needs.length === 1)
  const escID = root.needs[0].escalationID!

  const noId = await act(hub(s), { sessionID: "r", action: "answer_escalation", payload: { answer: "prod" } })
  assert.equal(noId.ok, false)
  const empty = await act(hub(s), { sessionID: "r", action: "answer_escalation", targetID: escID, payload: { answer: "  " } })
  assert.equal(empty.ok, false)
  const missing = await act(hub(s), { sessionID: "r", action: "answer_escalation", targetID: "esc_nope", payload: { answer: "prod" } })
  assert.equal(missing.ok, false)
  assert.equal(root.needs.length, 1, "bad calls do not settle the escalation")

  await act(hub(s), { sessionID: "r", action: "answer_escalation", targetID: escID, payload: { answer: "prod" } })
  const out = await p
  assert.ok(out.content.includes("prod"))
})

test("escalating a worker requestID creates a permission Need; act allow_once replies once and resolves it as allow", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  applyEvent(
    root,
    { id: "e1", type: "permission.asked", at: 10, data: { id: "req-1", sessionID: "w", action: "shell", resources: ["npm install"] } },
    10,
  )
  assert.equal(root.asks.length, 1)

  const p = engine.escalateFor("r", { title: "Allow npm install?", detail: "dependency refresh", requestID: "req-1" })
  await until(() => root.needs.length === 1)
  const need = root.needs[0]
  assert.equal(need.kind, "permission")
  assert.equal(need.requestID, "req-1")
  assert.equal(need.askID, "perm:req-1")
  assert.equal(need.title, "Allow npm install?")
  assert.equal(need.detail, "dependency refresh")
  assert.equal(need.sessionID, "w")
  assert.equal(need.agentName, "@api-tests")
  assert.ok(need.escalationID)
  assert.equal(root.asks[0].escalated, true)

  const snap = await roots.snapshot("r")
  assert.equal(snap.asks.length, 0, "an escalated ask leaves the coordinator's pending list")
  assert.equal(snap.agents.find((a) => a.sessionID === "r")!.pendingAsks, 0)
  const w = snap.agents.find((a) => a.sessionID === "w")!
  assert.equal(w.waitingOn, "user")
  assert.equal(w.state, "blocked")
  assert.equal(snap.needs.length, 1)

  const res = await act(hub(s), { sessionID: "r", action: "allow_once", targetID: "req-1" })
  assert.deepEqual(res, { ok: true })
  assert.deepEqual(deps.permissionReplies, [{ sessionID: "w", requestID: "req-1", decision: "once" }])
  const out = await p
  assert.equal(out.ok, true)
  assert.ok(out.content.includes("allow"), out.content)
  assert.equal(root.needs.length, 0)
  assert.equal(root.asks.length, 0)
  assert.equal(root.agents.get("w")!.waitingOn, undefined)
  assert.equal(root.agents.get("w")!.state, "thinking")
  assert.equal(await engine.escalations.answer(root, need.escalationID!, "deny"), false, "late answer is ignored")
})

test("act deny on an escalated worker permission rejects the request and resolves the escalation as deny", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  applyEvent(
    root,
    { id: "e2", type: "permission.asked", at: 10, data: { id: "req-2", sessionID: "w", action: "shell", resources: ["npm publish"] } },
    10,
  )
  const p = engine.escalateFor("r", { title: "Publish to npm?", requestID: "req-2" })
  await until(() => root.needs.length === 1)
  const escID = root.needs[0].escalationID!

  const res = await act(hub(s), { sessionID: "r", action: "deny", targetID: "req-2", payload: { needID: root.needs[0].id } })
  assert.deepEqual(res, { ok: true })
  assert.deepEqual(deps.permissionReplies, [{ sessionID: "w", requestID: "req-2", decision: "reject" }])
  const out = await p
  assert.equal(out.ok, true)
  assert.ok(out.content.includes("deny"), out.content)
  assert.equal(root.needs.length, 0)
  assert.equal(root.asks.length, 0)
  assert.equal(await engine.escalations.answer(root, escID, "allow"), false)
})

test("escalating a worker formID resolves with the worker form's reply", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    applyEvent(
      root,
      { id: "f1", type: "form.created", at: 5, data: { id: "frm-1", sessionID: "w", title: "Which env?", fields: [{ key: "env", title: "Env" }] } },
      5,
    )
    const p = engine.escalateFor("r", { title: "Worker needs the target env", formID: "frm-1" })
    await until(() => root.needs.length === 1)
    const need = root.needs[0]
    assert.equal(need.kind, "escalation")
    assert.equal(need.askID, "form:frm-1")
    assert.equal(need.sessionID, "w")
    assert.equal(root.asks[0].escalated, true)

    deps.push(ev("form.replied", { id: "frm-1", sessionID: "w", answer: { env: "staging" } }))
    const out = await p
    assert.equal(out.ok, true)
    assert.ok(out.content.includes("staging"), out.content)
    assert.equal(root.needs.length, 0)
    assert.equal(root.asks.length, 0)
  } finally {
    stop()
  }
})

test("escalate without options creates a mirrored coordinator form; form.replied answers it once", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  const stop = startObserver(deps, roots, engineHandlers(engine))
  try {
    const p = engine.escalateFor("r", { title: "Which region?", detail: "prod rollout" })
    await until(() => root.needs.length === 1 && deps.formCreates.length === 1)
    assert.equal(deps.formCreates.length, 1)
    assert.equal(deps.formCreates[0].sessionID, "r")
    assert.equal(deps.formCreates[0].title, "Which region?")
    assert.deepEqual(deps.formCreates[0].fields, [{ key: "answer", type: "string", required: true }])
    const formID = (deps.formsData.get("r") ?? [])[0]?.id
    assert.ok(formID, "the mirrored form exists on the coordinator session")
    const need = root.needs[0]
    assert.equal(need.kind, "escalation")
    assert.equal(need.options, undefined)
    assert.ok(need.escalationID)
    assert.equal(engine.escalations.pending("r"), 1)

    deps.push(ev("form.replied", { id: formID!, sessionID: "r", answer: { answer: "eu-west" } }))
    const out = await p
    assert.equal(out.ok, true)
    assert.ok(out.content.includes("eu-west"), out.content)
    assert.equal(root.needs.length, 0)
    assert.equal(engine.escalations.pending("r"), 0)
    assert.equal(await engine.escalations.answer(root, need.escalationID!, "late"), false, "duplicate/late answer ignored")

    // A duplicate form.replied event is harmless and does not re-add anything.
    deps.push(ev("form.replied", { id: formID!, sessionID: "r", answer: { answer: "us-east" } }))
    await tick(30)
    assert.equal(root.needs.length, 0)
    assert.equal(
      root.feed.filter((f) => f.kind === "escalation" && f.text.includes("eu-west")).length,
      1,
    )
  } finally {
    stop()
  }
})

test("escalate rejects an empty title and unknown worker asks before creating a Need", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  for (const input of [{}, { title: "" }, { title: "   \n " }, { title: 42 }]) {
    const res = await engine.escalateFor("r", input)
    assert.equal(res.ok, false)
    assert.ok(res.content.toLowerCase().includes("title"), res.content)
  }
  const missing = await engine.escalateFor("r", { title: "Allow?", requestID: "nope" })
  assert.equal(missing.ok, false)
  assert.ok(missing.content.includes("nope"))
  const missingForm = await engine.escalateFor("r", { title: "Answer?", formID: "nope" })
  assert.equal(missingForm.ok, false)
  assert.ok(missingForm.content.includes("nope"))
  assert.equal(root.needs.length, 0)
  assert.equal(engine.escalations.pending("r"), 0)
  assert.equal(deps.formCreates.length, 0)

  const worker = await engine.escalateFor("w", { title: "Worker escalate?" })
  assert.equal(worker.ok, false)
  assert.ok(worker.content.toLowerCase().includes("coordinator"))
  assert.equal(root.needs.length, 0)
})

test("aborting crew_escalate via signal removes the Need and settles the call", async () => {
  const { roots, engine } = setup()
  const root = await roots.hydrate("r")

  // Pre-aborted signal never creates a Need.
  const pre = new AbortController()
  pre.abort()
  const preRes = await engine.escalateFor("r", { title: "Too late", options: ["A", "B"] }, pre.signal)
  assert.equal(preRes.ok, false)
  assert.equal(root.needs.length, 0)

  const ac = new AbortController()
  const p = engine.escalateFor("r", { title: "Risky deploy?", options: ["Go", "Wait"] }, ac.signal)
  await until(() => root.needs.length === 1)
  const escID = root.needs[0].escalationID!
  ac.abort()
  const res = await p
  assert.equal(res.ok, false)
  assert.match(res.content, /cancel|abort/i)
  assert.equal(root.needs.length, 0)
  assert.equal(engine.escalations.pending("r"), 0)
  assert.equal(await engine.escalations.answer(root, escID, "Go"), false)
})

test("act dismiss cancels an escalation and resolves the coordinator with (dismissed)", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  const p = engine.escalateFor("r", { title: "Delete old branches?", options: ["Yes", "No"] })
  await until(() => root.needs.length === 1)
  const escID = root.needs[0].escalationID!

  const res = await act(hub(s), { sessionID: "r", action: "dismiss", targetID: escID, payload: { needID: root.needs[0].id } })
  assert.deepEqual(res, { ok: true })
  const out = await p
  assert.equal(out.ok, false)
  assert.ok(out.content.includes("dismissed"), out.content)
  assert.equal(root.needs.length, 0)
  assert.equal(engine.escalations.pending("r"), 0)
  assert.equal(await engine.escalations.answer(root, escID, "Yes"), false)

  const again = await act(hub(s), { sessionID: "r", action: "dismiss", targetID: escID })
  assert.equal(again.ok, false)
  assert.ok(deps.logs.warn.length >= 0)
})

test("act allow_once on the coordinator's own permission replies once and clears the Need", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  applyEvent(
    root,
    { id: "rp", type: "permission.asked", at: 3, data: { id: "req-root", sessionID: "r", action: "shell", resources: ["git push origin main"] } },
    3,
  )
  assert.equal(root.needs.length, 1)
  const res = await act(hub(s), { sessionID: "r", action: "allow_once", targetID: "req-root", payload: { needID: "need:perm:req-root" } })
  assert.deepEqual(res, { ok: true })
  assert.deepEqual(deps.permissionReplies, [{ sessionID: "r", requestID: "req-root", decision: "once" }])
  assert.equal(root.needs.length, 0)
  assert.equal(root.agents.get("r")!.waitingOn, undefined)

  const unknown = await act(hub(s), { sessionID: "r", action: "allow_once", targetID: "req-missing" })
  assert.equal(unknown.ok, false)
})

test("dismissing an escalated worker permission gives the ask back to the coordinator", async () => {
  const s = setup()
  const { roots, engine } = s
  const root = await roots.hydrate("r")
  applyEvent(
    root,
    { id: "e3", type: "permission.asked", at: 10, data: { id: "req-3", sessionID: "w", action: "shell", resources: ["rm -rf dist"] } },
    10,
  )
  const p = engine.escalateFor("r", { title: "Clear dist?", requestID: "req-3" })
  await until(() => root.needs.length === 1)
  const escID = root.needs[0].escalationID!
  await act(hub(s), { sessionID: "r", action: "dismiss", targetID: escID })
  const out = await p
  assert.equal(out.ok, false)
  assert.equal(root.needs.length, 0)
  assert.equal(root.asks.length, 1, "the ask stays pending")
  assert.equal(root.asks[0].escalated, false)
  assert.equal(root.agents.get("w")!.waitingOn, "coordinator")
  const snap = await roots.snapshot("r")
  assert.equal(snap.asks.length, 1)
  assert.equal(snap.agents.find((a) => a.sessionID === "r")!.pendingAsks, 1)
  const decided = await engine.decide(root, { requestID: "req-3", decision: "allow" })
  assert.equal(decided.ok, true, "the coordinator can still decide after a dismiss")
})

test("crew_escalate tool schema and tool execute block and return the human answer", async () => {
  const s = setup()
  const { deps, roots, engine } = s
  const root = await roots.hydrate("r")
  const defs = crewToolDefs(engine)
  assert.ok(defs.some((d) => d.name === "escalate"))
  const tool = defs.find((d) => d.name === "escalate")!
  const schema = tool.input as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(schema.required, ["title"])
  for (const key of ["title", "detail", "requestID", "formID", "options"]) assert.ok(schema.properties[key], `schema has ${key}`)

  const p = tool.execute({ title: "Proceed?", options: ["Yes", "No"] }, { sessionID: "r" })
  await until(() => root.needs.length === 1)
  const escID = root.needs[0].escalationID!
  await act(hub(s), { sessionID: "r", action: "answer_escalation", targetID: escID, payload: { answer: "Yes" } })
  const res = await p
  assert.ok(res.content.includes("Yes"), res.content)

  const worker = await tool.execute({ title: "Nope" }, { sessionID: "w" })
  assert.ok(worker.content.toLowerCase().includes("coordinator"))
  assert.equal(deps.permissionReplies.length, 0)
})
