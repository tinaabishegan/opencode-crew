import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import { DEFAULT_CONFIG } from "../../src/crew/config.ts"
import type { CrewConfig } from "../../src/crew/types.ts"
import { COORDINATOR_MARKER, ROLE_SKILL, buildBrief, coordinatorPrompt, rolePrompt, shipPrompt } from "../../src/crew/prompts.ts"
import {
  COORDINATOR_AGENT_ID,
  ROLE_IDS,
  coordinatorAgentDef,
  registerRoles,
  registerShipCommand,
  roleAgentDefs,
} from "../../src/crew/roles.ts"

const ROLES = ["researcher", "developer", "devops", "reviewer", "qa"] as const

function withQaBrowser(browser: boolean): CrewConfig {
  return { ...DEFAULT_CONFIG, roles: { ...DEFAULT_CONFIG.roles, qa: { ...DEFAULT_CONFIG.roles.qa, browser } } }
}

test("ROLE_IDS and ROLE_SKILL map every role to its agent id and bundled skill", () => {
  assert.deepEqual(ROLE_IDS, {
    researcher: "crew-researcher",
    developer: "crew-developer",
    devops: "crew-devops",
    reviewer: "crew-reviewer",
    qa: "crew-qa",
  })
  assert.deepEqual(ROLE_SKILL, {
    researcher: "crew-research",
    developer: "crew-develop",
    devops: "crew-devops",
    reviewer: "crew-review",
    qa: "crew-qa-e2e",
  })
})

test("roleAgentDefs returns five hidden subagent definitions with role prompts", () => {
  const defs = roleAgentDefs(DEFAULT_CONFIG, false)
  assert.equal(defs.length, 5)
  assert.deepEqual(defs.map((d) => d.id), ["crew-researcher", "crew-developer", "crew-devops", "crew-reviewer", "crew-qa"])
  for (const d of defs) {
    assert.equal(d.hidden, true)
    assert.equal(d.mode, "subagent")
    assert.ok(d.name.length > 3)
    assert.ok(d.description.length > 20, `${d.id} has a description`)
    assert.match(d.color, /^#[0-9a-fA-F]{6}$/)
    assert.ok(d.system.includes("never on a timer"), `${d.id} prompt carries the crew_update rule`)
    assert.ok(d.system.includes("crew_update"), `${d.id} prompt names crew_update`)
    assert.equal(d.permissions[0].action, "*")
    assert.equal(d.permissions[0].effect, "ask")
  }
  for (const role of ROLES) {
    const def = defs.find((d) => d.id === ROLE_IDS[role])!
    assert.ok(def.system.includes(`@${ROLE_SKILL[role]}`), `${role} prompt loads @${ROLE_SKILL[role]}`)
  }
})

test("rolePrompt starts with the skill directive, carries milestones and appends project instructions", () => {
  const p = rolePrompt("developer")
  assert.ok(p.startsWith("Load and follow the `@crew-develop` skill"), "starts with the skill directive")
  assert.ok(p.includes("crew_update"))
  assert.ok(p.includes("never on a timer"))
  assert.ok(p.includes("@crew-verify"), "developer also loads the shared verification playbook")
  assert.ok(p.includes("explore") && p.includes("general"), "developer prompt mentions swarm agents")
  const ops = rolePrompt("devops")
  assert.ok(ops.startsWith("Load and follow the `@crew-devops` skill"), "devops starts with its skill directive")
  assert.ok(ops.includes("@crew-verify"))
  assert.ok(rolePrompt("reviewer").includes("@crew-verify"))
  assert.ok(rolePrompt("qa").includes("@crew-verify"))

  const withInstr = rolePrompt("developer", "Use pnpm, never npm.")
  assert.ok(withInstr.includes("Use pnpm, never npm."))
  const blank = rolePrompt("developer", "   ")
  assert.ok(!blank.includes("Project instructions"))
})

test("coordinatorPrompt starts with the marker, loads both skills and carries the full coordinator loop", () => {
  const p = coordinatorPrompt()
  assert.ok(p.startsWith(COORDINATOR_MARKER), "starts with the ownership marker")
  for (const part of [
    "@crew-orchestrate",
    "@crew-verify",
    "non-overlapping",
    "crew_plan",
    "crew_dispatch",
    "crew_review",
    "crew_merge",
    "crew_retry",
    "crew_abandon",
    "crew_decide",
    "crew_escalate",
    "devops",
    ".opencode/crew.json",
    "Do not edit source or other project files yourself",
    "answer directly",
  ]) {
    assert.ok(p.includes(part), `coordinator prompt mentions ${part}`)
  }
})

test("coordinatorAgentDef returns a visible primary Crew agent with read-only orchestration permissions", () => {
  const def = coordinatorAgentDef("D:\\repo")
  assert.equal(COORDINATOR_AGENT_ID, "crew")
  assert.equal(def.id, COORDINATOR_AGENT_ID)
  assert.equal(def.name, "Crew")
  assert.equal(def.mode, "primary")
  assert.equal(def.hidden, false)
  assert.match(def.color, /^#[0-9a-fA-F]{6}$/)
  assert.ok(def.description.length > 20)
  assert.ok(def.system.startsWith(COORDINATOR_MARKER))
  assert.ok(def.system.includes("@crew-orchestrate"))

  const has = (action: string, resource: string, effect: string) =>
    def.permissions.some((r) => r.action === action && r.resource === resource && r.effect === effect)
  assert.ok(has("*", "*", "ask"), "deny-by-default base")
  for (const tool of [
    "crew_update",
    "crew_model",
    "crew_decide",
    "crew_escalate",
    "crew_plan",
    "crew_dispatch",
    "crew_status",
    "crew_review",
    "crew_merge",
    "crew_retry",
    "crew_abandon",
  ]) {
    assert.ok(has(tool, "*", "allow"), `coordinator allows ${tool}`)
  }
  assert.ok(has("skill", "crew-*", "allow"))
  assert.ok(has("read", "*", "allow"))
  assert.ok(has("glob", "*", "allow"))
  assert.ok(has("grep", "*", "allow"))
  assert.ok(has("question", "*", "allow"))
  assert.ok(has("shell", "git log *", "allow"))
  assert.ok(has("shell", "git show *", "allow"))
  assert.ok(has("edit", "**", "deny"), "cannot edit source files")
  assert.ok(has("edit", "D:/repo/.opencode/**", "allow"), "may create Crew config")
  assert.ok(has("edit", "D:/repo/.git/info/exclude", "allow"), "may keep Crew config out of git")
  assert.ok(!has("edit", "D:/repo/src/**", "allow"), "source edits stay denied")
  assert.ok(has("subagent", "*", "deny"), "cannot spawn raw subagents")
  assert.ok(has("shell", "git push *", "deny"), "cannot push")
  assert.ok(!has("edit", "*", "allow"))
  const denyEdit = def.permissions.findIndex((r) => r.action === "edit" && r.effect === "deny")
  const allowEdit = def.permissions.findIndex((r) => r.action === "edit" && r.effect === "allow")
  assert.ok(denyEdit > 0 && allowEdit > denyEdit, "edit allow for Crew config follows the deny so last match wins")
})

test("developer permissions allow edits only inside the worktree, allow safe shell and deny git push", () => {
  const defs = roleAgentDefs(DEFAULT_CONFIG, false, { worktreeRoot: "D:\\wt\\crew-T-1" })
  const dev = defs.find((d) => d.id === "crew-developer")!
  assert.ok(dev.permissions.some((r) => r.action === "skill" && r.resource === "crew-*" && r.effect === "allow"))
  assert.ok(dev.permissions.some((r) => r.action === "crew_update" && r.effect === "allow"))

  const edits = dev.permissions.filter((r) => r.action === "edit")
  const allow = edits.find((r) => r.effect === "allow")
  assert.ok(allow, "has an edit allow")
  assert.ok(allow!.resource.includes("wt/crew-T-1"), `allow is scoped to the worktree root: ${allow!.resource}`)
  const denyIdx = edits.findIndex((r) => r.effect === "deny" && (r.resource === "**" || r.resource === "*"))
  const allowIdx = edits.indexOf(allow!)
  assert.ok(denyIdx !== -1, "has a wildcard edit deny")
  // Last match wins (spike ruling R3): the wildcard deny must come first so the worktree allow wins inside.
  assert.ok(denyIdx < allowIdx, "edit deny ** precedes the worktree allow")

  // Without a worktree root there is nothing to allow, only the deny.
  const noRoot = roleAgentDefs(DEFAULT_CONFIG, false).find((d) => d.id === "crew-developer")!
  const noRootEdits = noRoot.permissions.filter((r) => r.action === "edit")
  assert.ok(noRootEdits.length > 0)
  assert.ok(noRootEdits.every((r) => r.effect === "deny"))

  const shellAllow = dev.permissions.filter((r) => r.action === "shell" && r.effect === "allow").map((r) => r.resource)
  for (const pattern of ["npm test", "npm run *", "git status", "git commit *", "git checkout -b *"]) {
    assert.ok(shellAllow.includes(pattern), `allows ${pattern}`)
  }
  const shellDeny = dev.permissions.filter((r) => r.action === "shell" && r.effect === "deny")
  assert.ok(shellDeny.some((r) => r.resource.startsWith("git push")), "denies git push")
  assert.ok(!shellAllow.some((c) => c.includes("push")), "no allow for push")
  assert.ok(!shellAllow.some((c) => c.startsWith("npm install")), "installs still ask")
  // Deny comes after the allow list so it wins over any broad allow.
  const pushDenyIdx = dev.permissions.indexOf(shellDeny.find((r) => r.resource.startsWith("git push"))!)
  const lastShellAllowIdx = dev.permissions.map((r) => r.action === "shell" && r.effect === "allow").lastIndexOf(true)
  assert.ok(pushDenyIdx > lastShellAllowIdx)
})

test("researcher, reviewer and QA never edit; QA browser allow follows roles.qa.browser", () => {
  const defs = roleAgentDefs(DEFAULT_CONFIG, false)
  for (const id of ["crew-researcher", "crew-reviewer", "crew-qa"]) {
    const d = defs.find((x) => x.id === id)!
    assert.ok(d.permissions.some((r) => r.action === "skill" && r.resource === "crew-*" && r.effect === "allow"), `${id} allows crew skills`)
    assert.ok(d.permissions.some((r) => r.action === "edit" && r.effect === "deny"), `${id} denies edits`)
    assert.ok(!d.permissions.some((r) => r.action === "edit" && r.effect === "allow"), `${id} has no edit allow`)
  }
  const researcher = defs.find((x) => x.id === "crew-researcher")!
  assert.ok(!researcher.permissions.some((r) => r.action === "shell" && r.effect === "allow"), "researcher has no shell allows")
  assert.ok(researcher.permissions.some((r) => r.action === "webfetch" && r.effect === "allow"))
  const reviewer = defs.find((x) => x.id === "crew-reviewer")!
  const qa = defs.find((x) => x.id === "crew-qa")!
  for (const d of [reviewer, qa]) {
    assert.ok(d.permissions.some((r) => r.action === "crew_verdict" && r.effect === "allow"), `${d.id} allows crew_verdict`)
  }
  assert.ok(qa.permissions.some((r) => r.action === "browser" && r.resource === "*" && r.effect === "allow"))
  assert.ok(!reviewer.permissions.some((r) => r.action === "browser" && r.effect === "allow"))

  const noBrowser = roleAgentDefs(withQaBrowser(false), false).find((x) => x.id === "crew-qa")!
  assert.ok(!noBrowser.permissions.some((r) => r.action === "browser" && r.effect === "allow"), "qa browser:false has no browser allow")
})

test("devops is a worktree role with local validation allows, no push, no browser or verdict, and swarm agents", () => {
  const defs = roleAgentDefs(DEFAULT_CONFIG, false, { worktreeRoot: "D:\\wt\\crew-T-2" })
  const ops = defs.find((d) => d.id === "crew-devops")!
  assert.equal(ops.hidden, true)
  assert.equal(ops.mode, "subagent")
  assert.ok(ops.system.includes("@crew-devops"))
  assert.ok(ops.system.includes("@crew-verify"))
  assert.ok(!ops.permissions.some((r) => r.action === "crew_verdict" && r.effect === "allow"), "devops does not return verdicts")
  assert.ok(!ops.permissions.some((r) => r.action === "browser" && r.effect === "allow"), "devops has no browser")

  const edits = ops.permissions.filter((r) => r.action === "edit")
  const allow = edits.find((r) => r.effect === "allow")
  assert.ok(allow && allow.resource.includes("wt/crew-T-2"), "edits are scoped to the worktree")
  const noRoot = roleAgentDefs(DEFAULT_CONFIG, false).find((d) => d.id === "crew-devops")!
  assert.ok(noRoot.permissions.filter((r) => r.action === "edit").every((r) => r.effect === "deny"))

  const shellAllow = ops.permissions.filter((r) => r.action === "shell" && r.effect === "allow").map((r) => r.resource)
  for (const pattern of [
    "docker compose config*",
    "docker build*",
    "actionlint*",
    "shellcheck *",
    "terraform validate*",
    "helm template*",
    "kubectl apply --dry-run=client*",
    "gh run list*",
    "gh run view*",
    "npm test",
    "git status",
    "git commit *",
  ]) {
    assert.ok(shellAllow.includes(pattern), `devops allows ${pattern}`)
  }
  for (const forbidden of ["kubectl apply*", "terraform apply*", "gh workflow run*", "ssh *", "docker run *", "npm install*", "git push*"]) {
    assert.ok(!shellAllow.includes(forbidden), `devops does not auto-allow ${forbidden}`)
  }
  const shellDeny = ops.permissions.filter((r) => r.action === "shell" && r.effect === "deny")
  assert.ok(shellDeny.some((r) => r.resource.startsWith("git push")), "devops denies git push")
  const pushDenyIdx = ops.permissions.indexOf(shellDeny.find((r) => r.resource.startsWith("git push"))!)
  const lastShellAllowIdx = ops.permissions.map((r) => r.action === "shell" && r.effect === "allow").lastIndexOf(true)
  assert.ok(pushDenyIdx > lastShellAllowIdx)
})

test("developer and devops may spawn only the built-in explore and general subagents; read-only roles may not", () => {
  const defs = roleAgentDefs(DEFAULT_CONFIG, false)
  for (const id of ["crew-developer", "crew-devops"]) {
    const d = defs.find((x) => x.id === id)!
    const sub = d.permissions.filter((r) => r.action === "subagent")
    const deny = sub.findIndex((r) => r.effect === "deny" && r.resource === "*")
    const allowed = sub.filter((r) => r.effect === "allow").map((r) => r.resource).sort()
    assert.deepEqual(allowed, ["explore", "general"], `${id} allows only explore and general`)
    assert.ok(deny !== -1, `${id} keeps the wildcard subagent deny`)
    for (const r of sub.filter((r) => r.effect === "allow")) {
      assert.ok(sub.indexOf(r) > deny, `${id}: allow ${r.resource} comes after the wildcard deny (last match wins)`)
    }
  }
  for (const id of ["crew-researcher", "crew-reviewer", "crew-qa"]) {
    const d = defs.find((x) => x.id === id)!
    const sub = d.permissions.filter((r) => r.action === "subagent")
    assert.ok(sub.every((r) => r.effect === "deny"), `${id} cannot spawn subagents`)
    assert.equal(sub.length, 1)
  }
})

test("roleAgentDefs carries project instructions into the agent system prompt", () => {
  const cfg: CrewConfig = {
    ...DEFAULT_CONFIG,
    roles: { ...DEFAULT_CONFIG.roles, researcher: { ...DEFAULT_CONFIG.roles.researcher, instructions: "Always check docs/ first." } },
  }
  const researcher = roleAgentDefs(cfg, false).find((d) => d.id === "crew-researcher")!
  assert.ok(researcher.system.includes("Always check docs/ first."))
})

test("registerRoles creates hidden role agents, preserves user-defined ones and refreshes crew-owned ones", async () => {
  const store = new Map<string, Record<string, unknown>>()
  store.set("crew-qa", {
    id: "crew-qa",
    name: "My QA",
    description: "custom",
    mode: "primary",
    hidden: false,
    system: "my own prompt",
    permissions: [],
  })
  const ctx = {
    agent: {
      transform: async (cb: (editor: Record<string, unknown>) => void) => {
        cb({
          list: () => [...store.values()],
          get: (id: string) => store.get(id),
          update: (id: string, fn: (a: Record<string, unknown>) => void) => {
            const base = store.get(id) ?? { id }
            fn(base)
            store.set(id, base)
          },
          remove: (id: string) => store.delete(id),
        })
        return { dispose: async () => {} }
      },
    },
  }
  await registerRoles(ctx as unknown as Plugin.Context, DEFAULT_CONFIG, { coordinatorRoot: "D:\\repo" })
  assert.deepEqual([...store.keys()].sort(), [
    "crew",
    "crew-developer",
    "crew-devops",
    "crew-qa",
    "crew-researcher",
    "crew-reviewer",
  ])
  const dev = store.get("crew-developer")!
  assert.equal(dev.hidden, true)
  assert.equal(dev.mode, "subagent")
  assert.ok(String(dev.system).includes("@crew-develop"))
  assert.ok(Array.isArray(dev.permissions) && dev.permissions.length > 0)
  const coord = store.get("crew")!
  assert.equal(coord.name, "Crew")
  assert.equal(coord.mode, "primary")
  assert.equal(coord.hidden, false)
  assert.ok(String(coord.system).startsWith(COORDINATOR_MARKER))
  assert.ok(Array.isArray(coord.permissions) && coord.permissions.length > 0)
  const coordPerms = coord.permissions as Array<{ action: string; resource: string; effect: string }>
  assert.ok(
    coordPerms.some((r) => r.action === "edit" && r.resource === "D:/repo/.opencode/**" && r.effect === "allow"),
    "registered coordinator may edit Crew config at the checkout root",
  )
  // User-defined agent with the same id is preserved untouched.
  assert.deepEqual(store.get("crew-qa"), {
    id: "crew-qa",
    name: "My QA",
    description: "custom",
    mode: "primary",
    hidden: false,
    system: "my own prompt",
    permissions: [],
  })

  // A crew-owned agent (hidden + @crew- prompt) is refreshed when config changes.
  const cfg: CrewConfig = {
    ...DEFAULT_CONFIG,
    roles: { ...DEFAULT_CONFIG.roles, reviewer: { ...DEFAULT_CONFIG.roles.reviewer, model: null, maxRounds: 3 }, developer: { ...DEFAULT_CONFIG.roles.developer } },
  }
  const withInstr: CrewConfig = {
    ...cfg,
    roles: { ...cfg.roles, researcher: { ...cfg.roles.researcher, instructions: "Cite ADRs." } },
  }
  await registerRoles(ctx as unknown as Plugin.Context, withInstr)
  assert.ok(String(store.get("crew-researcher")!.system).includes("Cite ADRs."))
})

test("registerRoles preserves a user-defined crew agent and refreshes a Crew-owned coordinator", async () => {
  const makeCtx = (store: Map<string, Record<string, unknown>>) => ({
    agent: {
      transform: async (cb: (editor: Record<string, unknown>) => void) => {
        cb({
          list: () => [...store.values()],
          get: (id: string) => store.get(id),
          update: (id: string, fn: (a: Record<string, unknown>) => void) => {
            const base = store.get(id) ?? { id }
            fn(base)
            store.set(id, base)
          },
          remove: (id: string) => store.delete(id),
        })
        return { dispose: async () => {} }
      },
    },
  })

  const mine = {
    id: "crew",
    name: "My Crew",
    description: "custom coordinator",
    mode: "primary",
    hidden: false,
    system: "my own prompt",
    permissions: [],
  }
  const userStore = new Map<string, Record<string, unknown>>([["crew", { ...mine }]])
  await registerRoles(makeCtx(userStore) as unknown as Plugin.Context, DEFAULT_CONFIG)
  assert.deepEqual(userStore.get("crew"), mine, "user-defined crew agent is untouched")

  const crewStore = new Map<string, Record<string, unknown>>([
    ["crew", { id: "crew", name: "Crew", description: "old", mode: "primary", hidden: false, system: `${COORDINATOR_MARKER} old`, permissions: [] }],
  ])
  await registerRoles(makeCtx(crewStore) as unknown as Plugin.Context, DEFAULT_CONFIG)
  const refreshed = crewStore.get("crew")!
  assert.ok(String(refreshed.system).includes("@crew-orchestrate"))
  assert.ok(String(refreshed.system).includes("@crew-verify"))
  assert.equal(refreshed.color, "#06b6d4")
  assert.ok(Array.isArray(refreshed.permissions) && refreshed.permissions.length > 0)
})

test("registerShipCommand registers ship and hands raw prompt text and delivery to api.run", async () => {
  interface ShipDef {
    name: string
    description?: string
    execute: (input: unknown) => Promise<void>
  }
  const holder: { def: ShipDef | null } = { def: null }
  const ctx = {
    command: {
      transform: async (cb: (editor: { add: (d: ShipDef) => void }) => void) => {
        cb({ add: (d) => (holder.def = d) })
        return { dispose: async () => {} }
      },
    },
  }
  const calls: Array<[string, string, string | undefined]> = []
  await registerShipCommand(ctx as unknown as Plugin.Context, {
    run: async (sessionID, text, delivery) => {
      calls.push([sessionID, text, delivery])
    },
  })
  const def = holder.def as ShipDef | null
  assert.ok(def)
  assert.equal(def.name, "ship")
  assert.ok((def.description ?? "").length > 10)
  await def.execute({ sessionID: "ses_1", prompt: { text: "fix auth" }, delivery: "queue" })
  await def.execute({ sessionID: "ses_2", prompt: {}, delivery: "steer" })
  assert.deepEqual(calls, [
    ["ses_1", "fix auth", "queue"],
    ["ses_2", "", "steer"],
  ])
})

test("buildBrief states ownership, branch, commit rule, verdict rule, milestones and extra notes", () => {
  const task = { id: "T-3", title: "Fix auth", brief: "Make login work again.", files: ["src/auth.ts", "test/auth.test.ts"] }
  const b = buildBrief(task, { branch: "crew/T-3-fix-auth", directory: "D:\\wt\\T-3" })
  assert.ok(b.includes("T-3"))
  assert.ok(b.includes("Fix auth"))
  assert.ok(b.includes("Make login work again."))
  assert.ok(b.includes("src/auth.ts"))
  assert.ok(b.includes("test/auth.test.ts"))
  assert.ok(b.includes("crew/T-3-fix-auth"), "names the branch")
  assert.ok(b.includes("D:\\wt\\T-3"), "names the worktree directory")
  assert.ok(b.includes("commit your work"), "says commit your work")
  assert.ok(b.includes("crew_verdict"), "mentions the verdict tool for reviewer/QA")
  assert.ok(b.includes("crew_update"), "mentions crew_update milestones")
  assert.ok(b.includes("never on a timer"))
  assert.ok(b.includes("must not touch") || b.includes("Do not touch"), "says what not to touch")

  const withExtra = buildBrief(task, { branch: "crew/T-3-fix-auth", directory: "D:\\wt\\T-3" }, "Reviewer notes: tests are missing for the empty password case.")
  assert.ok(withExtra.includes("Reviewer notes: tests are missing for the empty password case."))

  const noFiles = buildBrief({ ...task, files: [] }, null)
  assert.ok(!noFiles.includes("Branch:"), "no branch section without a worktree")
  assert.ok(noFiles.toLowerCase().includes("no specific files"), "says no files are claimed")
})

test("shipPrompt gives the coordinator the full Crew loop and optional effective models", () => {
  const p = shipPrompt("fix auth")
  assert.ok(p.includes("fix auth"))
  assert.ok(p.includes("@crew-orchestrate"))
  for (const tool of ["crew_dispatch", "crew_review", "crew_merge", "crew_retry"]) {
    assert.ok(p.includes(tool), `mentions ${tool}`)
  }
  assert.ok(p.includes("non-overlapping") || p.includes("non-overlap"))
  const withModels = shipPrompt("fix auth", "developer: opencode-go/deepseek-v4.1-flash")
  assert.ok(withModels.includes("developer: opencode-go/deepseek-v4.1-flash"))
  assert.ok(!shipPrompt("fix auth").includes("Effective models"))
  assert.ok(p.includes("devops"), "ship prompt names the devops dispatch role")
  assert.ok(p.includes("crew-verify") || p.includes("verification"), "ship prompt mentions verification")
  const opsBrief = buildBrief(
    { id: "T-4", title: "Add CI workflow", brief: "Run tests on PRs.", files: [".github/workflows/ci.yml"], role: "devops" },
    { branch: "crew/T-4-add-ci-workflow", directory: "D:\\wt\\T-4" },
  )
  assert.ok(opsBrief.includes("crew/T-4-add-ci-workflow"))
  assert.ok(opsBrief.includes("commit your work"))
})
