import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import { SKILL_IDS, loadBundledSkills, registerSkills, skillSmokeCheck } from "../../src/crew/skills.ts"

const skillsDir = fileURLToPath(new URL("../../skills/", import.meta.url))

test("loadBundledSkills reads all five bundled SKILL.md files with parsed frontmatter", async () => {
  const loaded = await loadBundledSkills(skillsDir)
  assert.deepEqual(loaded.missing, [])
  assert.deepEqual(loaded.map((s) => s.id), [...SKILL_IDS])
  for (const s of loaded) {
    assert.ok(s.name.length > 0, `${s.id} has a name`)
    assert.ok(s.description.length > 20, `${s.id} has a description`)
    assert.ok(s.content.length > 200, `${s.id} has body content`)
    assert.ok(s.path.endsWith(`${s.id}/SKILL.md`) || s.path.endsWith(`${s.id}\\SKILL.md`), `${s.id} path points at its SKILL.md`)
    assert.ok(s.path.includes("skills"), `${s.id} path is absolute (under skills/)`)
    assert.ok(!s.content.startsWith("---"), `${s.id} content has frontmatter stripped`)
    assert.ok(!s.content.includes("autoinvoke"), `${s.id} content does not carry frontmatter keys`)
  }
})

test("every bundled SKILL.md keeps name + description frontmatter and stays advertised (no autoinvoke: false)", async () => {
  for (const id of SKILL_IDS) {
    const raw = await readFile(join(skillsDir, id, "SKILL.md"), "utf8")
    const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(raw)
    assert.ok(fm, `${id} starts with frontmatter`)
    const head = fm[1]
    assert.match(head, /^name:\s*\S+/m, `${id} frontmatter has name`)
    assert.match(head, /^description:\s*\S+/m, `${id} frontmatter has description`)
    assert.ok(!/autoinvoke\s*:\s*false/i.test(head), `${id} is not hidden from auto-invocation`)
  }
})

test("crew-develop teaches worktree etiquette, crew_update milestones and never git push", async () => {
  const dev = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-develop")!
  assert.ok(dev.content.includes("crew_update"), "mentions crew_update")
  assert.ok(dev.content.includes("call `crew_update` when you start, when you find the cause or change plan, at a milestone, when blocked, when you finish — never on a timer"))
  assert.ok(dev.content.includes("never `git push`"), "says never `git push`")
  assert.ok(dev.content.includes("stay inside the worktree"), "says stay inside the worktree")
  assert.ok(dev.content.includes("commit"), "says commit on your branch")
  assert.ok(dev.content.includes("references/commit-and-report.md"), "points at its reference")
})

test("crew-qa-e2e teaches two-layer testing, Playwright rules and a strict verdict", async () => {
  const qa = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-qa-e2e")!
  assert.ok(qa.content.includes("crew_verdict"), "mentions crew_verdict")
  assert.ok(qa.content.includes("Playwright"), "mentions Playwright")
  assert.ok(qa.content.includes("never weaken"), "says never weaken a test")
  assert.ok(qa.content.includes("never test production"), "says never test production")
  assert.ok(qa.content.includes("checks"), "asks for evidence in checks")
  assert.ok(qa.content.includes("getByRole") || qa.content.includes("accessible"), "prefers accessible locators")
  assert.ok(qa.content.includes("waitForTimeout"), "bans fixed sleeps")
  assert.ok(qa.content.includes("roles.qa.commands"), "explains the plugin-run commands layer")
  assert.ok(qa.content.includes("references/playwright-patterns.md"), "points at playwright patterns")
  assert.ok(qa.content.includes("references/browser-checklist.md"), "points at the browser checklist")
})

test("crew-review covers the review dimensions, severity and crew_verdict", async () => {
  const review = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-review")!
  for (const word of ["crew_verdict", "correctness", "security", "performance", "tests", "scope", "severity", "blocking"]) {
    assert.ok(review.content.toLowerCase().includes(word.toLowerCase()), `mentions ${word}`)
  }
  assert.ok(review.content.includes("never edit") || review.content.includes("read-only"), "is read-only")
  assert.ok(review.content.includes("references/review-checklist.md"), "points at its checklist")
})

test("crew-orchestrate covers the /ship loop and the coordinator-first escalation ladder", async () => {
  const orc = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-orchestrate")!
  for (const tool of ["crew_dispatch", "crew_review", "crew_merge", "crew_decide", "crew_escalate", "crew_retry", "crew_model"]) {
    assert.ok(orc.content.includes(tool), `mentions ${tool}`)
  }
  assert.ok(orc.content.includes("/ship"), "mentions /ship")
  assert.ok(orc.content.includes("escalation ladder"), "explains the escalation ladder")
  assert.ok(orc.content.includes("coordinator first") || orc.content.includes("coordinator-first"), "worker needs come to the coordinator first")
})

test("crew-research is read-only investigation with cited findings", async () => {
  const res = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-research")!
  assert.ok(res.content.includes("file:line") || res.content.includes("path:line"), "asks for file:line citations")
  assert.ok(res.content.includes("never edit") || res.content.includes("Do not edit"), "forbids edits")
  assert.ok(res.content.toLowerCase().includes("confidence"), "asks for confidence")
  assert.ok(res.content.includes("crew_update"), "posts milestones")
})

test("supporting reference files exist and are not empty", async () => {
  const refs = [
    "crew-develop/references/commit-and-report.md",
    "crew-review/references/review-checklist.md",
    "crew-qa-e2e/references/playwright-patterns.md",
    "crew-qa-e2e/references/browser-checklist.md",
  ]
  for (const rel of refs) {
    const text = await readFile(join(skillsDir, rel), "utf8")
    assert.ok(text.trim().length > 100, `${rel} has content`)
  }
})

test("skillSmokeCheck reports every registered skill as ok, or names the missing ones", () => {
  const good = skillSmokeCheck([...SKILL_IDS])
  assert.equal(good.ok, true)
  assert.ok(good.line.startsWith("skill: "))
  assert.ok(good.line.includes("crew-qa-e2e ok"))
  assert.ok(good.line.includes("crew-orchestrate ok"))

  const bad = skillSmokeCheck(SKILL_IDS.filter((id) => id !== "crew-develop"))
  assert.equal(bad.ok, false)
  assert.ok(bad.line.includes("crew-develop missing"), `line: ${bad.line}`)
  assert.ok(bad.line.includes("crew-review ok"))
})

test("loadBundledSkills on an empty directory reports all five ids missing", async () => {
  const empty = await mkdtemp(join(tmpdir(), "crew-skills-"))
  try {
    const loaded = await loadBundledSkills(empty)
    assert.equal(loaded.length, 0)
    assert.deepEqual(loaded.missing, [...SKILL_IDS])
  } finally {
    await rm(empty, { recursive: true, force: true })
  }
})

test("registerSkills adds every loaded skill through ctx.skill.transform and reports missing ids", async () => {
  const loaded = await loadBundledSkills(skillsDir)
  const added: Array<Record<string, unknown>> = []
  const ctx = {
    skill: {
      transform: async (cb: (editor: { add(skill: Record<string, unknown>): void }) => void) => {
        cb({ add: (skill) => added.push(skill) })
        return { dispose: async () => {} }
      },
    },
  }
  const res = await registerSkills(ctx as unknown as Plugin.Context, loaded)
  assert.deepEqual(res, { missing: [] })
  assert.equal(added.length, 5)
  const dev = added.find((a) => a.id === "crew-develop")!
  assert.equal(dev.name, "crew-develop")
  assert.ok(String(dev.description).length > 20)
  assert.ok(String(dev.path).endsWith("SKILL.md"))
  assert.ok(!String(dev.content).startsWith("---"))
  assert.equal("autoinvoke" in dev, false)

  const partial = await registerSkills(ctx as unknown as Plugin.Context, loaded.filter((s) => s.id !== "crew-qa-e2e"))
  assert.deepEqual(partial, { missing: ["crew-qa-e2e"] })
})
