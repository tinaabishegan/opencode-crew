import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_CONFIG, loadCrewConfig, parseCrewConfig } from "../../src/crew/config.ts"

test("defaults: qa commands empty, browser on, no model", () => {
  const { config, errors } = parseCrewConfig({})
  assert.deepEqual(errors, [])
  assert.deepEqual(config.roles.qa.commands, [])
  assert.equal(config.roles.qa.browser, true)
  assert.equal(config.model, null)
  assert.equal(config.roles.developer.maxParallel, 4)
  assert.equal(config.roles.reviewer.maxRounds, 2)
  assert.equal(config.roles.researcher.agent, "crew-researcher")
  assert.equal(config.roles.developer.agent, "crew-developer")
  assert.equal(config.roles.devops.agent, "crew-devops")
  assert.equal(config.roles.devops.model, null)
  assert.equal(config.roles.devops.maxParallel, 2)
  assert.equal(config.roles.reviewer.agent, "crew-reviewer")
  assert.equal(config.roles.qa.agent, "crew-qa")
  assert.equal(config.roles.researcher.instructions, "")
  assert.equal(config.merge.target, null)
  assert.equal(config.merge.strategy, "merge")
  assert.equal(config.worktrees.branchPrefix, "crew/")
})

test("invalid json shape reports errors and falls back to defaults", () => {
  const { config, errors } = parseCrewConfig({ roles: { qa: { commands: "npm test" } } })
  assert.ok(errors.some((e) => e.includes("roles.qa.commands")))
  assert.deepEqual(config.roles.qa.commands, [])
})

test("errors name every bad path and keep good fields", () => {
  const { config, errors } = parseCrewConfig({
    model: 42,
    roles: {
      researcher: { instructions: 7 },
      developer: { maxParallel: 0, agent: "" },
      devops: { maxParallel: 0, agent: "", model: 7 },
      reviewer: { maxRounds: 1.5 },
      qa: { browser: "yes", commands: ["npm test", 3], agent: "crew-qa-custom" },
    },
    merge: { strategy: "rebase", target: "main" },
    worktrees: { branchPrefix: 9 },
  })
  for (const path of [
    "model",
    "roles.researcher.instructions",
    "roles.developer.maxParallel",
    "roles.developer.agent",
    "roles.devops.maxParallel",
    "roles.devops.agent",
    "roles.devops.model",
    "roles.reviewer.maxRounds",
    "roles.qa.browser",
    "roles.qa.commands[1]",
    "merge.strategy",
    "worktrees.branchPrefix",
  ]) {
    assert.ok(errors.some((e) => e.includes(path)), `expected an error for ${path}, got ${JSON.stringify(errors)}`)
  }
  // good fields survive next to bad ones
  assert.equal(config.roles.qa.agent, "crew-qa-custom")
  assert.equal(config.merge.target, "main")
  assert.equal(config.model, null)
  assert.deepEqual(config.roles.qa.commands, [])
  assert.equal(config.roles.qa.browser, true)
  assert.equal(config.roles.developer.maxParallel, 4)
  assert.equal(config.roles.devops.maxParallel, 2)
  assert.equal(config.roles.devops.agent, "crew-devops")
  assert.equal(config.roles.reviewer.maxRounds, 2)
})

test("a non-object config and non-object sections are reported, not thrown", () => {
  for (const raw of [null, 5, "x", [], true]) {
    const { config, errors } = parseCrewConfig(raw)
    assert.ok(errors.length > 0)
    assert.deepEqual(config, DEFAULT_CONFIG)
  }
  const bad = parseCrewConfig({ roles: "nope", merge: [], worktrees: null })
  assert.ok(bad.errors.some((e) => e.includes("roles")))
  assert.ok(bad.errors.some((e) => e.includes("merge")))
  assert.ok(bad.errors.some((e) => e.includes("worktrees")))
})

test("valid overrides parse cleanly", () => {
  const { config, errors } = parseCrewConfig({
    model: "go/flash",
    roles: {
      researcher: { instructions: "read only" },
      developer: { model: "go/dev", maxParallel: 2 },
      devops: { agent: "ops-custom", model: "go/ops", maxParallel: 3 },
      reviewer: { maxRounds: 3 },
      qa: { model: "go/qa", commands: ["npm test", "npm run e2e"], browser: false },
    },
    merge: { target: "main", strategy: "squash" },
    worktrees: { branchPrefix: "team/" },
    somethingElse: true,
  })
  assert.deepEqual(errors, [])
  assert.equal(config.model, "go/flash")
  assert.equal(config.roles.researcher.instructions, "read only")
  assert.equal(config.roles.developer.model, "go/dev")
  assert.equal(config.roles.developer.maxParallel, 2)
  assert.equal(config.roles.devops.agent, "ops-custom")
  assert.equal(config.roles.devops.model, "go/ops")
  assert.equal(config.roles.devops.maxParallel, 3)
  assert.equal(config.roles.reviewer.maxRounds, 3)
  assert.equal(config.roles.qa.model, "go/qa")
  assert.deepEqual(config.roles.qa.commands, ["npm test", "npm run e2e"])
  assert.equal(config.roles.qa.browser, false)
  assert.equal(config.merge.target, "main")
  assert.equal(config.merge.strategy, "squash")
  assert.equal(config.worktrees.branchPrefix, "team/")
})

test("parseCrewConfig clones: mutating the result never touches DEFAULT_CONFIG or later parses", () => {
  const first = parseCrewConfig({ roles: { qa: { commands: ["x"] } } }).config
  first.roles.qa.commands.push("y")
  first.roles.developer.maxParallel = 99
  first.roles.devops.maxParallel = 99
  assert.deepEqual(DEFAULT_CONFIG.roles.qa.commands, [])
  assert.equal(DEFAULT_CONFIG.roles.developer.maxParallel, 4)
  assert.equal(DEFAULT_CONFIG.roles.devops.maxParallel, 2)
  const second = parseCrewConfig({}).config
  assert.deepEqual(second.roles.qa.commands, [])
  assert.equal(second.roles.developer.maxParallel, 4)
  assert.equal(second.roles.devops.maxParallel, 2)
})

test("loadCrewConfig passes the directory path readFile should receive", async () => {
  let seen = ""
  const { errors } = await loadCrewConfig(async (p) => {
    seen = p
    return "{"
  }, "D:/proj")
  assert.ok(seen.endsWith(".opencode/crew.json") || seen.endsWith(".opencode\\crew.json"))
  assert.ok(seen.startsWith("D:/proj") || seen.startsWith("D:\\proj"))
  assert.ok(errors.length > 0) // invalid JSON reported, defaults returned
})

test("loadCrewConfig: missing file is all defaults with no errors", async () => {
  const { config, errors } = await loadCrewConfig(async () => null, "D:/proj")
  assert.deepEqual(errors, [])
  assert.deepEqual(config, DEFAULT_CONFIG)
})

test("loadCrewConfig: valid file is parsed", async () => {
  const { config, errors } = await loadCrewConfig(async () => JSON.stringify({ model: "p/m", roles: { qa: { commands: ["npm test"] } } }), "/tmp/proj")
  assert.deepEqual(errors, [])
  assert.equal(config.model, "p/m")
  assert.deepEqual(config.roles.qa.commands, ["npm test"])
})

test("loadCrewConfig: read failure is reported, defaults returned", async () => {
  const { config, errors } = await loadCrewConfig(async () => {
    throw new Error("EACCES")
  }, "D:/proj")
  assert.ok(errors.length > 0)
  assert.deepEqual(config, DEFAULT_CONFIG)
})
