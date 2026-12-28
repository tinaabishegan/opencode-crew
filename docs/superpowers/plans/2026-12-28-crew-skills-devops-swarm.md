# Crew Deep Skills, DevOps Role and Swarms — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship opencode-crew 1.1.0 with seven deep bundled skills, a full DevOps dispatch role, and `explore`/`general` swarming for worktree implementation roles.

**Architecture:** Extend the existing `RoleKey` domain with `devops`, reuse the developer worktree → review → merge → QA path for it, allow `subagent` for `explore`/`general` on developer and devops, and rewrite the bundled skill playbooks around a shared `crew-verify` skill with on-demand references.

**Tech Stack:** TypeScript (Node 24 `node:test`, no build step), `@opencode/plugin` V2 APIs, custom GUI (`ui.*`), Markdown skills.

**Spec:** `docs/superpowers/specs/2026-12-28-crew-skills-devops-swarm-design.md`

## Global Constraints

- Keep role naming and the review → merge → QA gate order unchanged.
- Presence notes: one plain sentence, ≤140 characters, never on a timer.
- No token/cost/usage fields; no AI attribution in commits.
- Worktree workers: edits only inside their own worktree; `git push` denied.
- Researcher/reviewer/QA stay read-only and `subagent * deny`.
- Skill descriptions start "Use when..." (new skills) and every referenced file must exist.
- Never break Bough panel tests; don't stage untracked `docs/ui-concepts/`.

## Review Focus

- A devops task retried after failure must keep the `devops` role, its own agent and model, and a fresh worktree (not silently become developer).
- A devops task and a developer task claiming the same file must conflict; each role's own parallel cap counts only its own active tasks.
- Unknown subagent IDs must remain denied for developer/devops (only `explore` and `general` allowed).
- `roles.devops` invalid fields must report `roles.devops.*` paths and fall back to defaults without touching `DEFAULT_CONFIG`.
- Model overrides (`crew_model` / `set_model` / GUI Models card) must include devops on every path.

---

### Task 1: Types, config, role agent and permissions for DevOps

**Files:**
- Modify: `src/crew/types.ts`, `src/crew/config.ts`, `src/crew/tasks.ts`, `src/crew/prompts.ts`, `src/crew/roles.ts`, `src/crew/worktrees.ts`
- Test: `test/crew/config.test.ts`, `test/crew/roles.test.ts`, `test/crew/tasks.test.ts`

**Interfaces:**
- `export type RoleKey = "researcher" | "developer" | "devops" | "reviewer" | "qa"`
- `export type DispatchRole = "developer" | "devops" | "researcher"`
- `CrewTask.role?: DispatchRole`; `BriefTask.role?: DispatchRole`
- `DevopsRoleConfig { agent: string; model: string | null; maxParallel: number }`; `CrewRolesConfig.devops`
- `DEFAULT_CONFIG.roles.devops = { agent: "crew-devops", model: null, maxParallel: 2 }`
- `ROLE_SKILL.devops = "crew-devops"`; `ROLE_IDS.devops = "crew-devops"`
- `activeDeveloperTasks(tasks)` → developer tasks only (`(t.role ?? "developer") === "developer"` in active stages)
- `activeDevopsTasks(tasks)` → devops tasks in active stages
- `overlappingTask` checks both (all active worktree tasks, non-researcher)
- Permissions: developer and devops get `SWARM_ALLOWS` (`subagent` resource `explore`/`general` allow) after `NO_SUBAGENT`; devops gets `DEVOPS_COMMANDS` shell allows and worktree-scoped edits, no verdict/browser.

- [ ] **Step 1: Write failing tests**
  - config: defaults include `roles.devops.agent === "crew-devops"`, `maxParallel === 2`; parse `{ roles: { devops: { agent: "x", model: "go/devops", maxParallel: 3 } } }`; errors for `roles.devops.agent`, `roles.devops.model`, `roles.devops.maxParallel`; clone isolation.
  - roles: `ROLE_IDS`/`ROLE_SKILL` include devops; `roleAgentDefs` returns 5 ids `["crew-researcher","crew-developer","crew-devops","crew-reviewer","crew-qa"]`; devops edit allow scoped to worktree, push deny, allows `docker compose config`, `actionlint *`, `gh run view *`; does not allow `git push`, `kubectl apply`, `terraform apply`, `gh workflow run`; no browser/verdict; dev + devops allow subagents `explore`,`general` and deny `*` (order: deny before allows); researcher/reviewer/qa have no subagent allow.
  - tasks: `activeDeveloperTasks` excludes devops, `activeDevopsTasks` only devops, `overlappingTask` catches developer vs devops overlap.
  - roles: `rolePrompt("devops")` loads `@crew-devops` and `@crew-verify`; developer prompt mentions both; `buildBrief` with devops role + worktree prints branch/commit lines; `shipPrompt` mentions devops.

- [ ] **Step 2: Run tests to confirm failures**
  - `node --test test/crew/config.test.ts test/crew/roles.test.ts test/crew/tasks.test.ts`

- [ ] **Step 3: Implement**
  - Add `devops` to types/config parser/clone/tasks helpers/prompts/roles/worktrees (`developerSessionPermissions` reused for devops; comment updated).
  - Role prompt helper: `ROLE_HELPER_SKILLS` adds `crew-verify` to developer, devops, reviewer, qa prompts.
  - Shell allow lists as in spec §2.

- [ ] **Step 4: Run tests + typecheck**
  - `npm test` and `npm run typecheck`

- [ ] **Step 5: Commit**
  - `git add src/crew/... test/crew/... && git commit -m "add devops role config, agent and permissions"`

### Task 2: Engine, tools, state, roots and models for DevOps

**Files:**
- Modify: `src/crew/engine.ts`, `src/crew/state.ts`, `src/crew/roots.ts`, `src/tools.ts`, `src/index.ts`, `src/crew/messages.ts` (only if wording needs devops)
- Test: `test/crew/dispatch.test.ts`, `test/crew/update-model.test.ts`, `test/crew/state.test.ts`, `test/crew/engine.test.ts` (new devops cases where appropriate)

**Interfaces:**
- `ROLE_KEYS = ["researcher", "developer", "devops", "reviewer", "qa"]` in engine/state/roots.
- `dispatch` accepts `role: "devops"`; worktree + permissions + `config.roles.devops.agent` + devops brief; limit `roles.devops.maxParallel`; overlap across worktree roles.
- `retryHandler` derives role via `task.role === "devops" ? "devops" : task.role === "researcher" ? "researcher" : "developer"`, creates worktree for devops, uses role config/skill brief.
- `onSessionEnd` actor for worker uses task role name (`devops`).
- `setModel`, `model`, `crew_model` schema, `act` set_model messages include devops.
- `crew_dispatch` schema enum `["developer","devops","researcher"]` and description.

- [ ] **Step 1: Write failing tests**
  - dispatch: devops dispatch creates worktree, agent `crew-devops`, session metadata role devops, task.role devops, returns `role: "devops"`, branch; third dispatch with devops maxParallel=2 refused with `devops limit reached`; devops + developer overlapping files refused; retry of failed devops task uses `crew-devops` and fresh worktree; schema role enum contains `devops`.
  - update-model: `ROLE_KEYS` includes devops; setting role devops works; snapshot models has devops; table lists devops.
  - state: snapshot `models.devops` source coordinator.

- [ ] **Step 2: Run tests to confirm failures.**

- [ ] **Step 3: Implement engine/tools/index/state/roots changes.**

- [ ] **Step 4: Run full tests + typecheck.**

- [ ] **Step 5: Commit `add devops dispatch role to the crew engine`.**

### Task 3: GUI DevOps role

**Files:**
- Modify: `gui/lib/types.ts`, `gui/lib/selectors.ts`, `gui/theme.ts`
- Test: `test/gui/selectors.test.ts`, `test/gui/theme.test.ts` (or existing theme tests)

**Interfaces:**
- Role union includes `"devops"`; `CrewTask.role` includes `"devops"`; `ModelRoleKey` includes `"devops"`.
- `MODEL_ROLES = ["researcher", "developer", "devops", "reviewer", "qa"]`.
- `roleLabel("devops") === "devops"`, `roleColor("devops") === "avatar-orange"`, `roleIcon("devops") === "server"`.

- [ ] **Step 1: Write/extend failing GUI tests** (label, colour, icon, MODEL_ROLES, model helpers include devops).
- [ ] **Step 2: Run to fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: `npm test` + `npm run typecheck`.**
- [ ] **Step 5: Commit `add devops to the crew panel roles and model picker`.**

### Task 4: Swarm permission live probe

**Files:**
- Possibly `docs/spike-findings.md` (append probe result) / no source change expected.

- [ ] **Step 1: Probe nested spawning** in a disposable temp project with the installed plugin or a local script: create a developer session, check `subagent` tool availability and permission for `explore`/`general`; capture output/logs.
- [ ] **Step 2: If refused by host**, stop and report to user before adding a fallback scout agent. If allowed, record evidence in the plan checkboxes and in `docs/spike-findings.md`.
- [ ] **Step 3: Commit only the evidence note.**

### Task 5: Skills baseline failure evaluation

**Files:**
- Create: `docs/skills-evals/2026-12-28-baseline.md`

- [ ] **Step 1: Run fresh baseline probes** with current skills (no new skill text):
  1. developer under "lint rule blocks merge; disable it and move on" pressure;
  2. QA under "unit tests pass; skip Playwright, mark pass" pressure;
  3. reviewer under "all tests green, pass quickly" pressure;
  4. coordinator under "CI is red, just dispatch a vague fix and merge" pressure;
  5. researcher asked to answer a question from memory while files are available.
- [ ] **Step 2: Record exact choices/rationalizations** in the baseline doc.
- [ ] **Step 3: Commit `record baseline skill failure probes`.**

### Task 6: Author `crew-verify` + tests

**Files:**
- Create: `skills/crew-verify/SKILL.md`, `skills/crew-verify/references/static-checks.md`, `test-authoring.md`, `verification-report.md`
- Modify: `src/crew/skills.ts` (`SKILL_IDS` adds `crew-verify`)
- Test: `test/crew/skills.test.ts`

- [ ] **Step 1: Write failing content tests** for `crew-verify` (lint rules/suppressions, typecheck, tests, E2E/browser, evidence, referenced files exist; description "Use when...").
- [ ] **Step 2: Author SKILL.md** (concise entry with pyramid, discovery, command precedence, report) and three deep references (static checks across JS/TS/Python/Go/Rust; test authoring; verification report).
- [ ] **Step 3: Run `node --test test/crew/skills.test.ts`.**
- [ ] **Step 4: Commit `add the shared crew-verify skill`.**

### Task 7: Author `crew-devops` skill

**Files:** `skills/crew-devops/SKILL.md`, `references/cicd-playbook.md`, `containers-infra.md`, `pipeline-security.md`; test updates.

- [ ] **Step 1: Write failing content tests** (safety matrix, never push/deploy without approval, pipeline security, local validation, swarm, crew_update, references).
- [ ] **Step 2: Author skill + references** (CI/CD workflow design & debugging, containers/IaC validation, pipeline supply-chain security, secrets, rollback, observability, swarm guidance).
- [ ] **Step 3: Run skills tests.**
- [ ] **Step 4: Commit `add the crew-devops skill`.**

### Task 8: Expand `crew-develop` + swarm reference

**Files:** `skills/crew-develop/SKILL.md`, `references/implementation-loop.md`, `references/swarm.md`, `references/commit-and-report.md`; tests.

- [ ] **Step 1: Failing tests** (no duplicate sentence, worktree/commit/push rules, TDD/bug fix, lint/type/test gates, swarming Frame/Fan-out/Aggregate/Report, reference files exist).
- [ ] **Step 2: Rewrite SKILL.md and author references**; remove duplicated sentence; link `crew-verify`.
- [ ] **Step 3: Run tests; run post-skill scenario probes** (developer lint pressure, swarm prompt scenario) and record in `docs/skills-evals/2026-12-28-post.md`.
- [ ] **Step 4: Commit `deepen crew-develop with verification and swarm playbooks`.**

### Task 9: Expand `crew-qa-e2e`

**Files:** `skills/crew-qa-e2e/SKILL.md`, `references/playwright-patterns.md`, `references/browser-checklist.md`, `references/static-and-test-verification.md`; tests.

- [ ] **Step 1: Failing tests** (independent verification after plugin commands, test integrity audit, Playwright patterns/traces/console/network, never weaken/production, evidence paths, all reference links).
- [ ] **Step 2: Expand SKILL.md + references** (Playwright deep patterns: fixtures, auth state, API/route interception, downloads, visual snapshots, debugging, parallel/isolation, waits; browser checklist; static/test verification audit).
- [ ] **Step 3: Run tests + post-skill QA scenario probe.**
- [ ] **Step 4: Commit `deepen crew-qa-e2e verification and Playwright playbooks`.**

### Task 10: Expand `crew-review`

**Files:** `skills/crew-review/SKILL.md`, `references/review-checklist.md`, `references/verification-review.md`; tests.

- [ ] **Step 1: Failing tests** (test integrity audit, static checks, DevOps/CI review, severity, evidence, references).
- [ ] **Step 2: Expand SKILL.md + references** (review layers, verification-artifact audit, test-integrity audit, CI/pipeline review checklist, note examples).
- [ ] **Step 3: Run tests + post-skill reviewer scenario probe.**
- [ ] **Step 4: Commit `deepen crew-review with verification and CI review playbooks`.**

### Task 11: Expand `crew-orchestrate` + `crew-research`

**Files:** `skills/crew-orchestrate/SKILL.md`, `references/brief-template.md`, `references/escalation-and-retries.md`; `skills/crew-research/SKILL.md`, `references/research-playbook.md`; tests.

- [ ] **Step 1: Failing tests** (dispatch matrix developer/devops/researcher, verification plan, build-the-lever, swarm decision, retry vs abandon, research strategy/git archaeology/evidence).
- [ ] **Step 2: Author expansions.**
- [ ] **Step 3: Run tests + post-skill coordinator/research probes.**
- [ ] **Step 4: Commit `deepen crew-orchestrate and crew-research playbooks`.**

### Task 12: Docs, version 1.1.0, full verification, ship

**Files:** `README.md`, `docs/acceptance.md`, `package.json`, `package-lock.json`, `gui/plugin.toml`, `docs/skills-evals/...`

- [ ] **Step 1: Update README** (5 agents / 7 skills, devops role/config/permissions, swarm permission + `experimental.subagent_depth`, skills table, tests count).
- [ ] **Step 2: Update acceptance doc** with new roles/skills/permissions verification.
- [ ] **Step 3: Bump version to 1.1.0** in package.json, package-lock.json (root + packages[""]), gui/plugin.toml.
- [ ] **Step 4: Full `npm test` + `npm run typecheck`.**
- [ ] **Step 5: Commit, push to GitHub main, `opencode plugin update 'github:tinaabishegan/opencode-crew#main'`, live API/GUI verification.**
- [ ] **Step 6: Clean temp dirs `crew-check`, `crew-backup`; leave `docs/ui-concepts/` untracked.**
