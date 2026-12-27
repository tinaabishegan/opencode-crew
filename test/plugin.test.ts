import { test } from "node:test"
import assert from "node:assert/strict"
import plugin from "../src/index.ts"

test("plugin is the crew Plugin.define definition", () => {
  assert.equal(plugin.id, "crew")
  assert.equal(typeof plugin.setup, "function")
})
