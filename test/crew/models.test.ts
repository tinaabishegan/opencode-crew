import { test } from "node:test"
import assert from "node:assert/strict"
import { parseCrewConfig } from "../../src/crew/config.ts"
import { formatModel, parseModel, resolveModel, validateModel } from "../../src/crew/models.ts"

test("precedence: session > role > top-level > coordinator", () => {
  const project = parseCrewConfig({ model: "p/default", roles: { developer: { model: "p/dev" } } }).config
  const coord = { providerID: "p", id: "coord" }
  assert.deepEqual(resolveModel({ role: "developer", sessionOverride: "p/sess", project, coordinator: coord }), { model: "p/sess", source: "session" })
  assert.deepEqual(resolveModel({ role: "developer", project, coordinator: coord }), { model: "p/dev", source: "project" })
  assert.deepEqual(resolveModel({ role: "qa", project, coordinator: coord }), { model: "p/default", source: "default" })
  const bare = parseCrewConfig({}).config
  assert.deepEqual(resolveModel({ role: "qa", project: bare, coordinator: coord }), { model: null, source: "coordinator" })
})

test("resolveModel without a project or coordinator falls back to coordinator source", () => {
  assert.deepEqual(resolveModel({ role: "qa" }), { model: null, source: "coordinator" })
  assert.deepEqual(resolveModel({ role: "qa", sessionOverride: null, coordinator: null }), { model: null, source: "coordinator" })
  assert.deepEqual(resolveModel({ role: "qa", sessionOverride: "" }), { model: null, source: "coordinator" })
  assert.deepEqual(resolveModel({ role: "qa", sessionOverride: "  " }), { model: null, source: "coordinator" })
})

test("validateModel rejects unknown ids and lists close matches", () => {
  const catalog = [{ providerID: "go", id: "deepseek-v4.1-flash-1214" }, { providerID: "go", id: "deepseek-v4.1-flash" }]
  assert.equal(validateModel("go/deepseek-v4.1-flash-1214", catalog).ok, true)
  const bad = validateModel("go/deepseek-v4.1-flash-12", catalog)
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.ok(bad.matches.includes("go/deepseek-v4.1-flash-1214"))
  assert.equal(validateModel("not-a-model", catalog).ok, false)
})

test("validateModel accepts the exact catalog entry and returns its model", () => {
  const catalog = [{ providerID: "opencode-go", id: "deepseek-v4.1-flash" }]
  const res = validateModel("opencode-go/deepseek-v4.1-flash", catalog)
  assert.deepEqual(res, { ok: true, model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } })
})

test("validateModel handles ids containing slashes", () => {
  const catalog = [{ providerID: "nvidia", id: "qwen/qwen4-35b-a3b" }]
  assert.equal(validateModel("nvidia/qwen/qwen4-35b-a3b", catalog).ok, true)
  assert.equal(validateModel("nvidia/qwen/qwen4-35b", catalog).ok, false)
})

test("validateModel: malformed and empty specs are rejected with no matches", () => {
  const catalog = [{ providerID: "go", id: "flash" }]
  for (const spec of ["", "   ", "noslash", "/flash", "go/", "go"]) {
    const res = validateModel(spec, catalog)
    assert.equal(res.ok, false)
    if (!res.ok) assert.deepEqual(res.matches, [])
  }
})

test("validateModel: matches are capped at 5 and ranked", () => {
  const catalog = Array.from({ length: 9 }, (_, i) => ({ providerID: "go", id: `model-${i}` }))
  const res = validateModel("go/model", catalog)
  assert.equal(res.ok, false)
  if (!res.ok) {
    assert.equal(res.matches.length, 5)
    assert.ok(res.matches.every((m) => m.startsWith("go/model-")))
  }
})

test("validateModel: an empty catalog fails cleanly", () => {
  const res = validateModel("go/flash", [])
  assert.equal(res.ok, false)
  if (!res.ok) {
    assert.deepEqual(res.matches, [])
    assert.ok(res.error.includes("go/flash"))
  }
})

test("formatModel and parseModel round-trip, including nested ids", () => {
  assert.equal(formatModel({ providerID: "go", id: "flash" }), "go/flash")
  assert.equal(formatModel({ providerID: "nvidia", id: "qwen/qwen4-35b-a3b" }), "nvidia/qwen/qwen4-35b-a3b")
  assert.deepEqual(parseModel("go/flash"), { providerID: "go", id: "flash" })
  assert.deepEqual(parseModel("nvidia/qwen/qwen4-35b-a3b"), { providerID: "nvidia", id: "qwen/qwen4-35b-a3b" })
  assert.deepEqual(parseModel("  go/flash  "), { providerID: "go", id: "flash" })
  assert.equal(parseModel("noslash"), null)
  assert.equal(parseModel(""), null)
  assert.equal(parseModel("go/"), null)
  assert.equal(parseModel("/flash"), null)
})
