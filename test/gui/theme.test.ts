import { test } from "node:test"
import assert from "node:assert/strict"
import { ROLE_COLORS, ROLE_ICONS, ROLE_LABELS } from "../../gui/lib/roles.ts"

test("devops has its own label, colour and icon in the crew panel", () => {
  assert.equal(ROLE_LABELS.devops, "devops")
  assert.equal(ROLE_COLORS.devops, "avatar-orange")
  assert.equal(ROLE_ICONS.devops, "server")
})

test("existing role labels, colours and icons stay unchanged", () => {
  assert.equal(ROLE_LABELS.qa, "qa")
  assert.equal(ROLE_LABELS.coordinator, "coordinator")
  assert.equal(ROLE_COLORS.developer, "avatar-purple")
  assert.equal(ROLE_COLORS.reviewer, "status-warning")
  assert.equal(ROLE_COLORS.researcher, "status-info")
  assert.equal(ROLE_ICONS.developer, "code")
  assert.equal(ROLE_ICONS.reviewer, "eye")
  assert.equal(ROLE_ICONS.researcher, "magnifying-glass")
  assert.equal(ROLE_ICONS.qa, "shield")
})
