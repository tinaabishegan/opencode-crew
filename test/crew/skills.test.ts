import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import { SKILL_IDS, loadBundledSkills, registerSkills, skillSmokeCheck } from "../../src/crew/skills.ts"

const skillsDir = fileURLToPath(new URL("../../skills/", import.meta.url))

test("loadBundledSkills reads all seven bundled SKILL.md files with parsed frontmatter", async () => {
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
    assert.match(head, /^description:\s*Use when\b/m, `${id} description starts with "Use when" trigger wording`)
    assert.ok(!/autoinvoke\s*:\s*false/i.test(head), `${id} is not hidden from auto-invocation`)
  }
})

test("crew-develop teaches worktree etiquette, crew_update milestones and never git push", async () => {
  const dev = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-develop")!
  assert.ok(dev.content.includes("crew_update"), "mentions crew_update")
  assert.ok(dev.content.includes("call `crew_update` when the picture meaningfully changes"), "presence only on meaningful change")
  assert.ok(dev.content.includes("Never for routine steps, tool calls or starting/finishing chit-chat, and never on a timer"))
  assert.ok(dev.content.includes("never `git push`"), "says never `git push`")
  assert.ok(dev.content.includes("stay inside the worktree"), "says stay inside the worktree")
  assert.ok(dev.content.includes("commit"), "says commit on your branch")
  assert.ok(dev.content.includes("references/commit-and-report.md"), "points at its reference")
  assert.ok(dev.content.includes("crew-verify"), "points at the shared verification skill")
  assert.ok(dev.content.includes("references/implementation-loop.md"), "points at the implementation loop reference")
  assert.ok(dev.content.includes("references/swarm.md"), "points at the swarm reference")
  assert.ok(/test-driven|TDD|failing test first/i.test(dev.content), "teaches test-first bug fixes")
  assert.ok(dev.content.includes("explore") && dev.content.includes("general"), "names the swarm helpers")
  const lines = dev.content.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 30)
  assert.equal(new Set(lines).size, lines.length, "no duplicated sentences in crew-develop")
})

test("crew-verify covers the verification pyramid, lint/type/test checks and evidence", async () => {
  const v = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-verify")!
  const lower = v.content.toLowerCase()
  for (const word of ["verification pyramid", "lint", "suppress", "typecheck", "test", "playwright", "e2e", "evidence"]) {
    assert.ok(lower.includes(word.toLowerCase()), `crew-verify mentions ${word}`)
  }
  for (const ref of ["references/static-checks.md", "references/test-authoring.md", "references/verification-report.md"]) {
    assert.ok(v.content.includes(ref), `crew-verify points at ${ref}`)
  }
})

test("crew-devops teaches CI/CD, containers and infrastructure with a strict safety matrix", async () => {
  const ops = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-devops")!
  const lower = ops.content.toLowerCase()
  for (const word of ["ci/cd", "workflow", "docker", "secrets", "rollback", "deploy", "ask", "never `git push`", "explore", "crew_update", "crew-verify"]) {
    assert.ok(lower.includes(word.toLowerCase()), `crew-devops mentions ${word}`)
  }
  assert.ok(ops.content.includes("references/cicd-playbook.md"))
  assert.ok(ops.content.includes("references/containers-infra.md"))
  assert.ok(ops.content.includes("references/pipeline-security.md"))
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
  assert.ok(qa.content.includes("references/static-and-test-verification.md"), "points at the static/test audit reference")
  assert.ok(qa.content.includes("independent") || qa.content.includes("Independently"), "independently re-checks static gates")
  assert.ok(/test integrity|weakened|weaken/i.test(qa.content), "audits test integrity")
  assert.ok(qa.content.includes("trace"), "mentions Playwright traces")
})

test("crew-review covers the review dimensions, severity and crew_verdict", async () => {
  const review = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-review")!
  for (const word of ["crew_verdict", "correctness", "security", "performance", "tests", "scope", "severity", "blocking"]) {
    assert.ok(review.content.toLowerCase().includes(word.toLowerCase()), `mentions ${word}`)
  }
  assert.ok(review.content.includes("never edit") || review.content.includes("read-only"), "is read-only")
  assert.ok(review.content.includes("references/review-checklist.md"), "points at its checklist")
  assert.ok(review.content.includes("references/verification-review.md"), "points at the verification review reference")
  assert.ok(review.content.includes("crew-verify"), "points at the shared verification skill")
  assert.ok(/test integrity|weaken/i.test(review.content), "audits test integrity")
  assert.ok(/CI|pipeline|workflow/i.test(review.content), "reviews CI/pipeline changes")
})

test("crew-orchestrate covers the /ship loop and the coordinator-first escalation ladder", async () => {
  const orc = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-orchestrate")!
  for (const tool of ["crew_dispatch", "crew_review", "crew_merge", "crew_decide", "crew_escalate", "crew_retry", "crew_model"]) {
    assert.ok(orc.content.includes(tool), `mentions ${tool}`)
  }
  assert.ok(orc.content.includes("/ship"), "mentions /ship")
  assert.ok(orc.content.includes("escalation ladder"), "explains the escalation ladder")
  assert.ok(orc.content.includes("coordinator first") || orc.content.includes("coordinator-first"), "worker needs come to the coordinator first")
  assert.ok(orc.content.includes("devops"), "names the devops dispatch role")
  assert.ok(orc.content.includes("crew-verify") || orc.content.includes("verification plan"), "plans verification")
  assert.ok(/swarm/i.test(orc.content), "covers swarm decisions")
  assert.ok(/build the lever/i.test(orc.content), "covers build-the-lever")
  assert.ok(orc.content.includes("references/brief-template.md"))
  assert.ok(orc.content.includes("references/escalation-and-retries.md"))
})

test("crew-research is read-only investigation with cited findings", async () => {
  const res = (await loadBundledSkills(skillsDir)).find((s) => s.id === "crew-research")!
  assert.ok(res.content.includes("file:line") || res.content.includes("path:line"), "asks for file:line citations")
  assert.ok(res.content.includes("never edit") || res.content.includes("Do not edit"), "forbids edits")
  assert.ok(res.content.toLowerCase().includes("confidence"), "asks for confidence")
  assert.ok(res.content.includes("crew_update"), "posts milestones")
  assert.ok(/git log|blame|archaeology/i.test(res.content), "uses git history")
  assert.ok(res.content.includes("references/research-playbook.md"))
})

test("supporting reference files exist, are not empty and are linked from their SKILL.md", async () => {
  const refs: Record<string, string[]> = {
    "crew-orchestrate": ["brief-template.md", "escalation-and-retries.md"],
    "crew-verify": ["static-checks.md", "test-authoring.md", "verification-report.md"],
    "crew-research": ["research-playbook.md"],
    "crew-develop": ["implementation-loop.md", "swarm.md", "commit-and-report.md"],
    "crew-devops": ["cicd-playbook.md", "containers-infra.md", "pipeline-security.md"],
    "crew-review": ["review-checklist.md", "verification-review.md"],
    "crew-qa-e2e": ["static-and-test-verification.md", "playwright-patterns.md", "browser-checklist.md"],
  }
  const loaded = await loadBundledSkills(skillsDir)
  for (const [skill, files] of Object.entries(refs)) {
    const body = loaded.find((s) => s.id === skill)?.content ?? ""
    for (const file of files) {
      const rel = `${skill}/references/${file}`
      const text = await readFile(join(skillsDir, rel), "utf8")
      assert.ok(text.trim().length > 1000, `${rel} has real content (${text.length} chars)`)
      assert.ok(body.includes(`references/${file}`), `${skill} SKILL.md links references/${file}`)
    }
  }
})

test("every bundled SKILL.md is a substantial playbook, not a stub", async () => {
  const loaded = await loadBundledSkills(skillsDir)
  const floors: Record<string, number> = {
    "crew-orchestrate": 5500,
    "crew-verify": 3500,
    "crew-research": 3000,
    "crew-develop": 4500,
    "crew-devops": 4000,
    "crew-review": 3500,
    "crew-qa-e2e": 4500,
  }
  let total = 0
  for (const s of loaded) {
    assert.ok(s.content.length >= floors[s.id], `${s.id} SKILL.md has at least ${floors[s.id]} chars (got ${s.content.length})`)
    total += s.content.length
  }
  assert.ok(total > 28000, `SKILL.md bodies are substantial (got ${total})`)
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

test("loadBundledSkills on an empty directory reports all seven ids missing", async () => {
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
  assert.equal(added.length, 7)
  const dev = added.find((a) => a.id === "crew-develop")!
  assert.equal(dev.name, "crew-develop")
  assert.ok(String(dev.description).length > 20)
  assert.ok(String(dev.path).endsWith("SKILL.md"))
  assert.ok(!String(dev.content).startsWith("---"))
  assert.equal("autoinvoke" in dev, false)

  const partial = await registerSkills(ctx as unknown as Plugin.Context, loaded.filter((s) => s.id !== "crew-qa-e2e"))
  assert.deepEqual(partial, { missing: ["crew-qa-e2e"] })
})
