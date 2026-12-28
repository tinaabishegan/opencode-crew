# Crew Primary Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a visible primary `Crew` agent (id `crew`) that automatically runs the Crew coordinator workflow when selected in the Build/Plan-style agent picker.

**Architecture:** The plugin registers one more agent through the existing `ctx.agent.transform` path: a visible primary agent whose system prompt is the coordinator prompt and whose permissions make it a read-only orchestrator (crew tools, reads, read-only git; no edits, no direct subagents, no push). `/ship` and the hidden role agents are unchanged.

**Tech Stack:** TypeScript, Node test runner, `@opencode/plugin` V2 agent transform.

**Spec:** `docs/superpowers/specs/2026-12-28-crew-agent-design.md`

## Global Constraints

- Agent id `crew`, name `Crew`, mode `primary`, hidden `false`, colour `#06b6d4`.
- Keep the five hidden role agents unchanged (`crew-researcher`, `crew-developer`, `crew-devops`, `crew-reviewer`, `crew-qa`).
- Keep `/ship` working and preserve a user-defined agent with id `crew`.
- Version `1.2.0` in `package.json`, `package-lock.json` root + `packages[""]`, `gui/plugin.toml`.
- No change to config schema, panel, gates or role agents.

## Review Focus

- A user-defined agent with id `crew` must never be overwritten (system prompt without `COORDINATOR_MARKER`).
- A Crew-owned coordinator must refresh on plugin reload, not be skipped by the hidden-only ownership check.
- The coordinator must not be able to edit files or spawn raw subagents directly; its `crew_*` tool permissions must still be allowed under the `* ask` base.
- Selecting Crew and typing a request must not require `/ship`; `/ship` in a normal session must behave exactly as before and not double-run.

---

### Task 1: Coordinator prompt

**Files:**
- Modify: `src/crew/prompts.ts`
- Test: `test/crew/roles.test.ts`

**Interfaces:**
- Produces: `COORDINATOR_MARKER: string`, `coordinatorPrompt(): string`; `shipPrompt(task, modelsLine?)` unchanged in signature/behaviour.

- [ ] **Step 1:** Add tests asserting `coordinatorPrompt()` starts with `COORDINATOR_MARKER`, names `@crew-orchestrate` and `@crew-verify`, includes non-overlapping dispatch, `crew_dispatch`, `crew_review`, `crew_merge`, `crew_retry`, `crew_abandon`, `crew_decide`, `crew_escalate`, devops, direct answer for quick questions, and the no-edit rule; `shipPrompt` still passes existing tests.
- [ ] **Step 2:** Implement `COORDINATOR_MARKER` and `coordinatorPrompt()` with a shared numbered `coordinatorSteps()` helper used by `shipPrompt` so both stay in sync. `coordinatorPrompt` begins with the marker and the `@crew-orchestrate`/`@crew-verify` directive.
- [ ] **Step 3:** Run `node --test test/crew/roles.test.ts`; expect pass.

### Task 2: Coordinator agent definition and registration

**Files:**
- Modify: `src/crew/roles.ts`
- Test: `test/crew/roles.test.ts`

**Interfaces:**
- Consumes: `coordinatorPrompt`, `COORDINATOR_MARKER` from Task 1.
- Produces: `COORDINATOR_AGENT_ID = "crew"`, `CoordinatorAgentDef`, `coordinatorAgentDef(): CoordinatorAgentDef`; `registerRoles` registers role + coordinator agents.

- [ ] **Step 1:** Write failing tests: `coordinatorAgentDef()` shape/prompt/permissions; `registerRoles` creates `crew` visible primary alongside the five roles; user-defined `crew` agent is preserved; Crew-owned coordinator is refreshed.
- [ ] **Step 2:** Implement `COORDINATOR_AGENT_ID`, `CoordinatorAgentDef`, `coordinatorPermissions()`, `coordinatorAgentDef()`. Extend registration to loop over `[...roleAgentDefs(...), coordinatorAgentDef()]`; extend ownership check to also recognise `system.startsWith(COORDINATOR_MARKER)`.
- [ ] **Step 3:** Update existing `registerRoles` key expectation to include `crew`; run `node --test test/crew/roles.test.ts`; expect pass.

### Task 3: Docs, version and full verification

**Files:**
- Modify: `README.md`, `skills/crew-orchestrate/SKILL.md`, `package.json`, `package-lock.json`, `gui/plugin.toml`, `docs/acceptance.md`

- [ ] **Step 1:** README: quick start documents choosing **Crew** from the agent picker (plus `/ship`), roles line documents six agents (five hidden + visible Crew), version `1.2.0`; `crew-orchestrate` skill notes it can be started by the Crew primary agent or `/ship`; keep skill tests green (links, no duplicate lines, size floor).
- [ ] **Step 2:** Bump version to `1.2.0`; run `npm test` (all tests) and `npm run typecheck`.
- [ ] **Step 3:** Commit, push origin main, `opencode plugin update 'github:tinaabishegan/opencode-crew#main'`, verify live agent list includes `crew` (name Crew, mode primary, hidden false) via service API, write acceptance section 1.2.0 with evidence, commit/push docs.
