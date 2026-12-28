import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { createFakeDeps } from "../fakes/deps.ts"
import { createRoots } from "../../src/crew/roots.ts"
import { createEngine, effectiveModels, modelOverrides } from "../../src/crew/engine.ts"
import { DEFAULT_CONFIG } from "../../src/crew/config.ts"
import type { CrewConfig, RoleKey, RoleModel } from "../../src/crew/types.ts"
import { crewToolDefs, registerTools, type ToolDef } from "../../src/tools.ts"
import { act } from "../../src/index.ts"

const ROLE_KEYS: RoleKey[] = ["researcher", "developer", "devops", "reviewer", "qa"]
const FLASH = "go/deepseek-v4.1-flash-1214"

function setup() {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.modelsData = [
    { providerID: "go", id: "deepseek-v4.1-flash-1214" },
    { providerID: "go", id: "deepseek-v4.1-pro" },
    { providerID: "anthropic", id: "claude-sonnet-4" },
  ]
  deps.sessionsData.set("r", { id: "r", title: "auth refactor", agent: "build", directory: "D:/proj", projectID: "proj_1" })
  deps.sessionsData.set("w", {
    id: "w",
    agent: "crew-developer",
    directory: "D:/proj",
    projectID: "proj_1",
    metadata: { crew: { rootID: "r", taskID: "T-1", role: "developer", label: "api-tests", parentID: "r" } },
  })
  const roots = createRoots(deps)
  const engine = createEngine(deps, roots)
  return { deps, roots, engine }
}

test("crew_update from a worker sets presence, adds one feed update and persists/publishes", async () => {
  const { deps, roots, engine } = setup()
  const first = await engine.update("w", { note: "Found the cause: stale cache key" })
  assert.equal(first.ok, true)
  assert.equal(first.content.includes("stale cache key"), true)

  const root = await roots.hydrate("w")
  assert.equal(root.rootID, "r")
  const worker = root.agents.get("w")!
  assert.equal(worker.presence?.text, "Found the cause: stale cache key")
  const updates = root.feed.filter((f) => f.kind === "update")
  assert.equal(updates.length, 1)
  assert.equal(updates[0].text, "Found the cause: stale cache key")
  assert.equal(updates[0].sessionID, "w")
  assert.equal(updates[0].agentName, worker.name)
  assert.ok(deps.storageSets.includes("crew/root/r"), "persisted the root")
  assert.ok(deps.published.some((p) => p.event === "changed" && p.data?.rootID === "r"), "published changed")

  // Identical note: ok, but no new feed entry and no state change.
  const again = await engine.update("w", { note: "Found the cause: stale cache key" })
  assert.equal(again.ok, true)
  assert.equal(root.feed.filter((f) => f.kind === "update").length, 1)
})

test("crew_update rejects empty and over-140-character notes without changing state", async () => {
  const { roots, engine } = setup()
  const root = await roots.hydrate("w")
  const before = root.feed.length
  for (const bad of ["", "   ", "x".repeat(141), 42, null]) {
    const res = await engine.update("w", typeof bad === "string" || bad === null || bad === 42 ? { note: bad } : {})
    assert.equal(res.ok, false, `rejects ${JSON.stringify(bad)}`)
    assert.ok(res.content.length > 0)
  }
  assert.equal(root.agents.get("w")!.presence, undefined)
  assert.equal(root.feed.length, before)
  const atLimit = await engine.update("w", { note: "y".repeat(140) })
  assert.equal(atLimit.ok, true, "140 characters is allowed")
})

test("crew_model all sets a session override, updates the snapshot and survives a fresh hydrate", async () => {
  const { deps, roots, engine } = setup()
  const res = await engine.model("r", { role: "all", model: FLASH })
  assert.equal(res.ok, true, res.content)

  const root = await roots.hydrate("r")
  assert.deepEqual(modelOverrides(root), { researcher: FLASH, developer: FLASH, devops: FLASH, reviewer: FLASH, qa: FLASH })
  const eff = effectiveModels(root, DEFAULT_CONFIG, null)
  for (const role of ROLE_KEYS) assert.deepEqual(eff[role], { model: FLASH, source: "session" })

  const snap = await roots.snapshot("r")
  for (const role of ROLE_KEYS) assert.deepEqual(snap.models[role], { model: FLASH, source: "session" })
  assert.ok(Array.isArray(snap.availableModels))
  assert.ok(snap.availableModels!.includes(FLASH), "snapshot carries the model catalog")
  assert.ok(deps.stored.has("crew/root/r"))

  // Fresh process: same storage, new roots + engine, re-hydrated from disk.
  const roots2 = createRoots(deps)
  const root2 = await roots2.hydrate("r")
  const eff2 = effectiveModels(root2, DEFAULT_CONFIG, null)
  for (const role of ROLE_KEYS) assert.deepEqual(eff2[role], { model: FLASH, source: "session" })
})

test("crew_model unknown model fails with close matches and leaves overrides unchanged", async () => {
  const { roots, engine } = setup()
  const res = await engine.model("r", { role: "developer", model: "go/deepseek-v4.1-flsh-1214" })
  assert.equal(res.ok, false)
  assert.ok(res.content.includes("deepseek-v4.1-flash-1214"), `lists close matches: ${res.content}`)
  const root = await roots.hydrate("r")
  assert.deepEqual(modelOverrides(root), { researcher: null, developer: null, devops: null, reviewer: null, qa: null })
})

test("crew_model inherit clears one role and falls back to project or coordinator", async () => {
  const { deps, roots, engine } = setup()
  const cfgPath = join("D:/proj", ".opencode", "crew.json")
  deps.files.set(cfgPath, JSON.stringify({ roles: { qa: { model: "anthropic/claude-sonnet-4" } } }))
  await engine.model("r", { role: "all", model: FLASH })
  const cleared = await engine.model("r", { role: "qa", model: "inherit" })
  assert.equal(cleared.ok, true, cleared.content)
  const root = await roots.hydrate("r")
  const overrides = modelOverrides(root)
  assert.equal(overrides.qa, null)
  assert.equal(overrides.developer, FLASH)

  const snap = await roots.snapshot("r")
  assert.deepEqual(snap.models.qa, { model: "anthropic/claude-sonnet-4", source: "project" })
  assert.deepEqual(snap.models.developer, { model: FLASH, source: "session" })

  // With no project model, qa falls back to the coordinator's model.
  deps.files.delete(cfgPath)
  const roots2 = createRoots(deps)
  const engine2 = createEngine(deps, roots2)
  await engine2.model("r", { role: "all", model: FLASH })
  await engine2.model("r", { role: "qa", model: "inherit" })
  const snap2 = await roots2.snapshot("r")
  assert.deepEqual(snap2.models.qa, { model: null, source: "coordinator" })
})

test("crew_model without arguments prints the effective model table with sources", async () => {
  const { engine } = setup()
  await engine.model("r", { role: "reviewer", model: FLASH })
  const table = await engine.model("r", {})
  assert.equal(table.ok, true)
  for (const role of ROLE_KEYS) assert.ok(table.content.includes(role), `shows ${role}`)
  assert.ok(table.content.includes(FLASH))
  assert.ok(table.content.includes("from session"))
  assert.ok(table.content.includes("inherited"))
})

test("effectiveModels follows precedence: session > role model > top-level model > coordinator", () => {
  const cfg: CrewConfig = {
    ...DEFAULT_CONFIG,
    model: "go/deepseek-v4.1-pro",
    roles: { ...DEFAULT_CONFIG.roles, developer: { ...DEFAULT_CONFIG.roles.developer, model: "anthropic/claude-sonnet-4" } },
  }
  const root = { modelOverrides: { researcher: FLASH } } as never as Parameters<typeof effectiveModels>[0]
  const eff: Record<RoleKey, RoleModel> = effectiveModels(root, cfg, { providerID: "go", id: "coord" })
  assert.deepEqual(eff.researcher, { model: FLASH, source: "session" })
  assert.deepEqual(eff.developer, { model: "anthropic/claude-sonnet-4", source: "project" })
  assert.deepEqual(eff.devops, { model: "go/deepseek-v4.1-pro", source: "default" })
  assert.deepEqual(eff.reviewer, { model: "go/deepseek-v4.1-pro", source: "default" })
  assert.deepEqual(eff.qa, { model: "go/deepseek-v4.1-pro", source: "default" })
  const bare = effectiveModels({ modelOverrides: {} } as never, DEFAULT_CONFIG, { providerID: "go", id: "coord" })
  assert.deepEqual(bare.qa, { model: null, source: "coordinator" })
})

test("registerTools sets the crew namespace and registers tools with codemode:false", async () => {
  const calls: Array<Record<string, unknown>> = []
  let namespace: unknown = null
  const ctx = {
    tool: {
      transform: async (cb: (editor: Record<string, unknown>) => void) => {
        cb({
          namespace: (ns: unknown) => {
            namespace = ns
          },
          add: (def: Record<string, unknown>) => calls.push(def),
        })
        return { dispose: async () => {} }
      },
    },
  }
  const { engine } = setup()
  const defs = crewToolDefs(engine)
  assert.deepEqual(defs.map((d) => d.name).sort(), ["abandon", "decide", "dispatch", "escalate", "merge", "model", "plan", "retry", "review", "status", "update", "verdict"])
  await registerTools(ctx as unknown as Plugin.Context, defs)
  assert.deepEqual(namespace, { name: "crew", description: "Crew orchestration and mission control" })
  assert.equal(calls.length, 12)
  for (const c of calls) {
    assert.deepEqual(c.options, { namespace: "crew", codemode: false })
    assert.equal(typeof c.description, "string")
    assert.equal(typeof c.input, "object")
  }
  const update = defs.find((d) => d.name === "update")!
  const input = update.input as { properties: { note: { maxLength: number; minLength: number } }; required: string[] }
  assert.equal(input.properties.note.maxLength, 140)
  assert.equal(input.properties.note.minLength, 1)
  assert.deepEqual(input.required, ["note"])
  const model = defs.find((d) => d.name === "model")!
  const mschema = model.input as { properties: { role: { enum: string[] } }; required?: string[] }
  assert.deepEqual(mschema.properties.role.enum, ["researcher", "developer", "devops", "reviewer", "qa", "all"])
  assert.equal(mschema.required, undefined)
})

test("crew_update and crew_model tools call the engine with the calling session id", async () => {
  const { roots, engine } = setup()
  const defs = crewToolDefs(engine)
  const update = defs.find((d) => d.name === "update")!
  const model = defs.find((d) => d.name === "model")!
  const ures = await update.execute({ note: "Halfway: tests added" }, { sessionID: "w" })
  assert.ok(ures.content.includes("tests added"))
  const root = await roots.hydrate("r")
  assert.equal(root.agents.get("w")!.presence?.text, "Halfway: tests added")

  const mres = await model.execute({ role: "all", model: FLASH }, { sessionID: "r" })
  assert.ok(mres.content.includes(FLASH))
  assert.equal(root.modelOverrides?.developer, FLASH)
})

test("RPC act set_model validates payload and applies the override through the engine", async () => {
  const { deps, roots, engine } = setup()
  const hub = { deps, roots, engine } as never as Parameters<typeof act>[0]
  const bad = await act(hub, { sessionID: "r", action: "set_model", payload: { role: "nope", model: FLASH } })
  assert.equal(bad.ok, false)
  const missing = await act(hub, { sessionID: "r", action: "set_model", payload: {} })
  assert.equal(missing.ok, false)
  const ok = await act(hub, { sessionID: "r", action: "set_model", payload: { role: "qa", model: FLASH } })
  assert.equal(ok.ok, true)
  const ops = await act(hub, { sessionID: "r", action: "set_model", payload: { role: "devops", model: FLASH } })
  assert.equal(ops.ok, true)
  const root = await roots.hydrate("r")
  assert.equal(root.modelOverrides?.qa, FLASH)
  assert.equal(root.modelOverrides?.devops, FLASH)
  const snap = await roots.snapshot("r")
  assert.deepEqual(snap.models.devops, { model: FLASH, source: "session" })
})
