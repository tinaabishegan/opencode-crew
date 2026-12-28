import { test } from "node:test"
import assert from "node:assert/strict"
import { ROLE_COLORS, ROLE_ICONS, ROLE_LABELS } from "../../gui/lib/roles.ts"
import { CREW, roleAccent, roleBlockFill, stateAccent } from "../../gui/lib/palette.ts"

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

test("each crew role has its own full-color block and bright board accent", () => {
  const roles = ["developer", "reviewer", "qa", "devops", "researcher", "coordinator"]
  const blocks = roles.map((role) => roleBlockFill(role))
  const accents = roles.map((role) => roleAccent(role))
  assert.equal(new Set(blocks).size, roles.length)
  assert.equal(new Set(accents).size, roles.length)
  for (const color of [...blocks, ...accents]) {
    assert.match(String(color), /^#[0-9a-f]{6}$/i)
  }
  assert.equal(roleAccent("subagent"), "#94a3b8")
})

test("state accents use high-contrast board inks", () => {
  assert.equal(stateAccent("done"), CREW.doneBright)
  assert.equal(stateAccent("failed"), CREW.dangerText)
  assert.equal(stateAccent("blocked", "user"), CREW.warnText)
  assert.equal(stateAccent("thinking"), CREW.activeBright)
  assert.equal(stateAccent("idle"), CREW.textMuted)
})
