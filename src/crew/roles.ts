import type { Plugin } from "@opencode/plugin"
import type { PermissionRule } from "./deps.ts"
import { COORDINATOR_MARKER, coordinatorPrompt, rolePrompt } from "./prompts.ts"
import type { CrewConfig, RoleKey } from "./types.ts"

/**
 * Hidden role agents and the `/ship` command (spec §8.1).
 *
 * Agents are registered with `ctx.agent.transform` and stay hidden from the
 * agent picker; sessions still name them by id. Permissions follow the
 * worktree-scoped trust posture: an explicit `* ask` base so nothing outside
 * the allow list runs silently, allows for the role's own worktree and safe
 * read/test/git commands, outright denies for edits outside the worktree and
 * `git push`, and `{ action: "skill", resource: "crew-*", effect: "allow" }` so
 * the bundled skills load without asking. The platform appends its own trailing
 * rules for subagent agents (browser deny, skill browser deny); browser access
 * for QA is therefore granted per session at `session.create` (spike ruling
 * R3/R4), while the agent-level allow still reflects `roles.qa.browser`.
 */

/** Visible primary agent the user selects in the agent picker (like Build / Plan). */
export const COORDINATOR_AGENT_ID = "crew"

export const ROLE_IDS: Record<RoleKey, string> = {
  researcher: "crew-researcher",
  developer: "crew-developer",
  devops: "crew-devops",
  reviewer: "crew-reviewer",
  qa: "crew-qa",
}

const ROLE_ORDER: RoleKey[] = ["researcher", "developer", "devops", "reviewer", "qa"]

export interface RoleAgentDef {
  id: string
  name: string
  description: string
  hidden: true
  mode: "subagent"
  system: string
  color: string
  permissions: PermissionRule[]
}

export interface CoordinatorAgentDef {
  id: string
  name: string
  description: string
  hidden: false
  mode: "primary"
  system: string
  color: string
  permissions: PermissionRule[]
}

export type CrewAgentDef = RoleAgentDef | CoordinatorAgentDef

export interface RoleOptions {
  /** Absolute root of a developer's task worktree; edits are allowed only under it. */
  worktreeRoot?: string
  /** Absolute root of the coordinator's checkout; the Crew agent may edit only Crew config there. */
  coordinatorRoot?: string
}

const ROLE_META: Record<RoleKey, { name: string; description: string; color: string }> = {
  researcher: {
    name: "Crew Researcher",
    description: "Read-only investigation for a Crew task: searches the codebase and returns findings with file:line citations and confidence.",
    color: "#14b8a6",
  },
  developer: {
    name: "Crew Developer",
    description:
      "Implements one Crew task inside its own git worktree, runs tests and commits the change on its branch. May swarm explore/general subagents for parallel work.",
    color: "#3b82f6",
  },
  devops: {
    name: "Crew DevOps",
    description:
      "Implements one CI/CD, container, infrastructure or release-engineering task in its own git worktree, validates locally and commits on its branch. May swarm explore/general subagents for parallel pipeline research.",
    color: "#f59e0b",
  },
  reviewer: {
    name: "Crew Reviewer",
    description: "Reviews a Crew task's diff against its brief for correctness, security, tests and scope, and reports a pass or fail verdict.",
    color: "#a855f7",
  },
  qa: {
    name: "Crew QA",
    description: "Verifies a merged Crew task end to end with Playwright and browser checks and reports a verdict with evidence paths.",
    color: "#22c55e",
  },
}

// --- Permission building blocks ---------------------------------------------

const ASK_ALL: PermissionRule = { action: "*", resource: "*", effect: "ask" }
const SKILL_ALLOW: PermissionRule = { action: "skill", resource: "crew-*", effect: "allow" }
/** Workers post presence through crew_update; QA/reviewers return verdicts through crew_verdict. */
const UPDATE_ALLOW: PermissionRule = { action: "crew_update", resource: "*", effect: "allow" }
const VERDICT_ALLOW: PermissionRule = { action: "crew_verdict", resource: "*", effect: "allow" }

const READ_ALLOWS: PermissionRule[] = [
  { action: "read", resource: "*", effect: "allow" },
  { action: "glob", resource: "*", effect: "allow" },
  { action: "grep", resource: "*", effect: "allow" },
]

/** Fallback edit policy for a role that never edits. */
const EDIT_DENY_ALL: PermissionRule = { action: "edit", resource: "**", effect: "deny" }

const NO_QUESTION: PermissionRule = { action: "question", resource: "*", effect: "deny" }
const NO_SUBAGENT: PermissionRule = { action: "subagent", resource: "*", effect: "deny" }

/**
 * Implementation roles may swarm the two built-in helpers. The wildcard deny
 * comes first and the explicit allows come after it (last match wins), so every
 * other agent id stays denied.
 */
const SWARM_ALLOWS: PermissionRule[] = [
  NO_SUBAGENT,
  { action: "subagent", resource: "explore", effect: "allow" },
  { action: "subagent", resource: "general", effect: "allow" },
]

/** Test, typecheck, lint and build commands a developer/reviewer/QA may run without asking. */
const TEST_BUILD_COMMANDS = [
  "npm test",
  "npm test *",
  "npm run *",
  "npm run-script *",
  "pnpm test",
  "pnpm test *",
  "pnpm run *",
  "yarn test",
  "yarn test *",
  "yarn run *",
  "bun test",
  "bun test *",
  "bun run *",
  "npx tsc*",
  "npx eslint*",
  "npx prettier --check *",
  "npx vitest*",
  "npx jest*",
  "node --test",
  "node --test *",
  "pytest",
  "pytest *",
  "python -m pytest*",
  "cargo test*",
  "cargo check*",
  "cargo build*",
  "go test*",
  "go build*",
  "go vet*",
]

/**
 * Local CI/CD, container and infrastructure validation a DevOps worker may run
 * without asking. Remote, deploy, cluster-mutating and install commands are
 * deliberately absent: they fall through to `ask` and reach the coordinator.
 */
const DEVOPS_COMMANDS = [
  "docker build*",
  "docker compose config*",
  "docker compose build*",
  "docker compose ps*",
  "docker compose logs*",
  "actionlint*",
  "shellcheck *",
  "hadolint *",
  "yamllint *",
  "terraform fmt -check*",
  "terraform validate*",
  "tofu fmt -check*",
  "tofu validate*",
  "helm lint*",
  "helm template*",
  "kubectl apply --dry-run=client*",
  "kubectl create --dry-run=client*",
  "gh run list*",
  "gh run view*",
  "gh workflow list*",
  "gh workflow view*",
  "gh pr view*",
  "gh pr checks*",
  "gh pr list*",
  "gh release list*",
  "gh release view*",
  "gh issue list*",
  "gh issue view*",
  "gh repo view*",
]

/** Read-only git commands plus the local branch/commit moves a developer or DevOps worker owns. */
const GIT_READ = [
  "git status",
  "git status *",
  "git diff",
  "git diff *",
  "git log",
  "git log *",
  "git show",
  "git show *",
  "git rev-parse *",
  "git ls-files*",
  "git blame *",
  "git merge-base *",
  "git show-ref *",
  "git remote -v",
  "git branch",
  "git branch --show-current",
  "git branch --list*",
  "git branch -a",
  "git branch -vv",
]
const GIT_WRITE = ["git add *", "git commit *", "git checkout -b *", "git switch -c *"]
const GIT_PUSH_DENY: PermissionRule[] = [
  { action: "shell", resource: "git push", effect: "deny" },
  { action: "shell", resource: "git push *", effect: "deny" },
]

/** QA may start the app's local dev server and drive Playwright from the shell. */
const QA_SERVER_COMMANDS = [
  "npm start",
  "npm start *",
  "npm run dev",
  "npm run dev *",
  "npm run preview",
  "npm run preview *",
  "npm run serve",
  "npm run serve *",
  "npx vite*",
  "npx serve *",
  "npx http-server *",
]
const PLAYWRIGHT_COMMANDS = [
  "npx playwright test*",
  "npx playwright show-trace *",
  "npx playwright screenshot *",
  "npx playwright codegen *",
  "npx playwright open *",
  "playwright test*",
]

function shellAllow(resources: string[]): PermissionRule[] {
  const seen = new Set<string>()
  const out: PermissionRule[] = []
  for (const resource of resources) {
    if (seen.has(resource)) continue
    seen.add(resource)
    out.push({ action: "shell", resource, effect: "allow" })
  }
  return out
}

/** Glob pattern for every path under a worktree root, using forward slashes. */
export function worktreeEditPattern(worktreeRoot: string): string {
  const norm = worktreeRoot.replace(/\\/g, "/").replace(/\/+$/, "")
  return `${norm}/**`
}

function permissionsFor(role: RoleKey, config: CrewConfig, worktreeRoot?: string): PermissionRule[] {
  const base: PermissionRule[] = [ASK_ALL, SKILL_ALLOW, UPDATE_ALLOW]
  switch (role) {
    case "researcher":
      return [
        ...base,
        ...READ_ALLOWS,
        { action: "webfetch", resource: "*", effect: "allow" },
        { action: "websearch", resource: "*", effect: "allow" },
        EDIT_DENY_ALL,
        NO_QUESTION,
        NO_SUBAGENT,
      ]
    case "developer":
      // Last match wins (spike ruling R3): the wildcard deny comes BEFORE the
      // worktree allow, so edits inside the worktree are allowed and every
      // other edit is denied outright.
      return [
        ...base,
        ...READ_ALLOWS,
        EDIT_DENY_ALL,
        ...(worktreeRoot ? [{ action: "edit", resource: worktreeEditPattern(worktreeRoot), effect: "allow" as const }] : []),
        ...shellAllow([...TEST_BUILD_COMMANDS, ...GIT_READ, ...GIT_WRITE]),
        ...GIT_PUSH_DENY,
        NO_QUESTION,
        ...SWARM_ALLOWS,
      ]
    case "devops":
      return [
        ...base,
        ...READ_ALLOWS,
        EDIT_DENY_ALL,
        ...(worktreeRoot ? [{ action: "edit", resource: worktreeEditPattern(worktreeRoot), effect: "allow" as const }] : []),
        ...shellAllow([...TEST_BUILD_COMMANDS, ...DEVOPS_COMMANDS, ...GIT_READ, ...GIT_WRITE]),
        ...GIT_PUSH_DENY,
        NO_QUESTION,
        ...SWARM_ALLOWS,
      ]
    case "reviewer":
      return [
        ...base,
        VERDICT_ALLOW,
        ...READ_ALLOWS,
        EDIT_DENY_ALL,
        ...shellAllow([...TEST_BUILD_COMMANDS, ...GIT_READ]),
        ...GIT_PUSH_DENY,
        NO_QUESTION,
        NO_SUBAGENT,
      ]
    case "qa":
      return [
        ...base,
        VERDICT_ALLOW,
        ...READ_ALLOWS,
        EDIT_DENY_ALL,
        ...shellAllow([...TEST_BUILD_COMMANDS, ...PLAYWRIGHT_COMMANDS, ...QA_SERVER_COMMANDS]),
        ...GIT_PUSH_DENY,
        ...(config.roles.qa.browser ? [{ action: "browser", resource: "*", effect: "allow" as const }] : []),
        NO_QUESTION,
        NO_SUBAGENT,
      ]
  }
}

const COORDINATOR_TOOLS = [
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
] as const

/**
 * Crew config paths the coordinator may edit itself so the edit/write tools
 * exist for setting up `.opencode/crew.json` (and keeping it out of git).
 * Source edits stay denied and must go through dispatched workers.
 */
function coordinatorEditAllows(coordinatorRoot: string): PermissionRule[] {
  const norm = coordinatorRoot.replace(/\\/g, "/").replace(/\/+$/, "")
  return [
    { action: "edit", resource: `${norm}/.opencode/**`, effect: "allow" },
    { action: "edit", resource: `${norm}/.git/info/exclude`, effect: "allow" },
  ]
}

/**
 * Read-only orchestrator rules: `* ask` base, the coordinator's own `crew_*`
 * tools, skills, reads, web and read-only git are allowed; edits, direct
 * subagents and `git push` are denied outright (last match wins), except
 * Crew config files under the coordinator root.
 */
function coordinatorPermissions(coordinatorRoot?: string): PermissionRule[] {
  const toolAllows: PermissionRule[] = COORDINATOR_TOOLS.map((action) => ({ action, resource: "*", effect: "allow" }))
  return [
    ASK_ALL,
    SKILL_ALLOW,
    ...READ_ALLOWS,
    { action: "webfetch", resource: "*", effect: "allow" },
    { action: "websearch", resource: "*", effect: "allow" },
    { action: "question", resource: "*", effect: "allow" },
    ...toolAllows,
    ...shellAllow([...GIT_READ]),
    EDIT_DENY_ALL,
    ...(coordinatorRoot ? coordinatorEditAllows(coordinatorRoot) : []),
    ...GIT_PUSH_DENY,
    NO_SUBAGENT,
  ]
}

/**
 * Visible primary agent: selecting Crew in the agent picker makes a normal
 * request run the coordinator loop without `/ship`. It is an orchestrator,
 * not an editor: source is read-only, only Crew config may be edited, no
 * direct subagents, no push.
 */
export function coordinatorAgentDef(coordinatorRoot?: string): CoordinatorAgentDef {
  return {
    id: COORDINATOR_AGENT_ID,
    name: "Crew",
    description:
      "Runs work through the Crew workflow: plans, dispatches developer, DevOps and researcher workers in worktrees, reviews, merges, runs QA and reports.",
    hidden: false,
    mode: "primary",
    system: coordinatorPrompt(),
    color: "#06b6d4",
    permissions: coordinatorPermissions(coordinatorRoot),
  }
}

/**
 * Definitions for the five hidden role agents. `override` is reserved for
 * registration policy (whether an existing agent with the same id may be
 * replaced); the definitions themselves are identical either way.
 * `options.worktreeRoot` scopes the developer/devops edit allow to a task worktree.
 */
export function roleAgentDefs(config: CrewConfig, override: boolean, options: RoleOptions = {}): RoleAgentDef[] {
  void override
  return ROLE_ORDER.map((role) => ({
    id: ROLE_IDS[role],
    name: ROLE_META[role].name,
    description: ROLE_META[role].description,
    hidden: true as const,
    mode: "subagent" as const,
    system: rolePrompt(role, role === "researcher" ? config.roles.researcher.instructions : undefined),
    color: ROLE_META[role].color,
    permissions: permissionsFor(role, config, options.worktreeRoot),
  }))
}

/**
 * True when an existing agent looks like one Crew registered: a hidden role
 * agent whose prompt references `@crew-*`, or the visible coordinator whose
 * prompt starts with `COORDINATOR_MARKER`.
 */
function isCrewOwned(agent: { hidden?: boolean; system?: string }): boolean {
  if (typeof agent.system !== "string") return false
  if (agent.system.startsWith(COORDINATOR_MARKER)) return true
  return agent.hidden === true && agent.system.includes("@crew-")
}

/**
 * Register (or refresh) the visible Crew coordinator and the five hidden role
 * agents in the host agent registry. Agents without our ids are untouched; an
 * existing agent with one of our ids is refreshed only when it is Crew-owned,
 * otherwise the user's own definition is preserved.
 */
export async function registerRoles(ctx: Plugin.Context, config: CrewConfig, options: RoleOptions = {}): Promise<void> {
  const defs: CrewAgentDef[] = [...roleAgentDefs(config, false, options), coordinatorAgentDef(options.coordinatorRoot)]
  await ctx.agent.transform((editor) => {
    for (const def of defs) {
      const existing = editor.get(def.id) as unknown as { hidden?: boolean; system?: string } | undefined
      if (existing && !isCrewOwned(existing)) continue
      editor.update(def.id, (agent) => {
        const target = agent as unknown as Record<string, unknown>
        target.name = def.name
        target.description = def.description
        target.mode = def.mode
        target.hidden = def.hidden
        target.color = def.color
        target.system = def.system
        target.permissions = def.permissions.map((r) => ({ ...r }))
      })
    }
  })
}

export type ShipDelivery = "steer" | "queue"

export interface ShipApi {
  /** Deliver the raw `/ship` text for a session (the wiring builds the prompt and keeps the delivery). */
  run(sessionID: string, text: string, delivery?: ShipDelivery): Promise<void>
}

/** Register the `/ship <task>` command; its execute hands the raw prompt text to `api.run`. */
export async function registerShipCommand(ctx: Plugin.Context, api: ShipApi): Promise<void> {
  await ctx.command.transform((editor) => {
    editor.add({
      name: "ship",
      description: "Start the Crew workflow for a task: plan, dispatch workers, review, merge, QA and report",
      execute: async (input) => {
        const text = typeof input.prompt?.text === "string" ? input.prompt.text : ""
        await api.run(String(input.sessionID), text, input.delivery)
      },
    })
  })
}
