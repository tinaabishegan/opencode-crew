# Crew deep skills, DevOps role and implementation swarms — design

**Date:** 2026-12-28
**Status:** approved in conversation (Approve all)
**Scope:** `opencode-crew@1.1.0` — bundled skills, a fifth Crew role, and
subagent swarming for worktree implementation roles.

## Intent

Crew's five bundled skills were thin (35 KB total; `crew-develop` was 3.5 KB
with a duplicated sentence). The coordinator and workers knew the loop but not
how to verify software deeply: lint rules, type checks, unit/integration/E2E,
browser and Playwright checks, evidence. The user also asked for a DevOps
agent for CI/CD and server work, and for implementation agents to be able to
swarm subagents when a task calls for it.

The research inputs were the `pstack` skills and Lauren Tan's talk notes. The
transferable ideas are:

- **Inverted verification pyramid:** cheap deterministic gates (types, lint,
  architecture, tests) before prose review and manual browsing.
- **Verification artifacts / feature map:** a brief names how done is checked;
  QA maps each requirement to evidence.
- **Test behavior, not implementation; TDD for bug fixes.**
- **Build the lever:** repeated corrections become a lint rule, script or
  check, not another reminder.
- **Swarm:** Frame → Fan-out → Aggregate → Report, with the parent owning the
  result.
- **Guard the context window:** skill entry files stay focused; deep material
  lives in `references/` loaded on demand.
- **Skills need regression tests:** structural content tests and scenario
  evals.

## Goals

1. Expand the five existing skills into deep, reference-based playbooks and
   add `crew-verify` (shared verification) and `crew-devops`.
2. Add **DevOps** as a full Crew role: hidden agent `crew-devops`, config
   `roles.devops`, `crew_dispatch role: "devops"`, worktree + review + merge +
   QA like a developer.
3. Allow **developer and DevOps** agents to spawn built-in `explore` and
   `general` subagents, with written guardrails.
4. Keep every existing gate and naming decision unchanged: workers are
   developer / researcher / devops, reviewer, QA; review → merge → QA stays
   fixed; done/abandoned stay terminal.

## Non-goals

- No new gates or stage names, no role renames.
- No arbitrary server access: DevOps commits CI/CD/IaC changes through the
  normal worktree; remote, deploy, cluster-mutating and cloud commands stay
  `ask` and go through the coordinator / human.
- No nested swarms beyond the host's `experimental.subagent_depth` limit; no
  swarming for reviewer, QA or researcher.
- No change to merge strategy, worktree provider, or Bough panel layout
  (new role gets a colour, label and icon only).
- npm publishing stays out of scope (GitHub install remains the distribution).

## Approaches considered

| Approach | Trade-off | Decision |
|---|---|---|
| **A. DevOps as a full dispatch role** with its own worktree, agent, skill, config, model key and GUI row | More plumbing (types, config, engine, models, GUI, tests), but CI/CD changes get the same review/QA protection and model override as code | **Chosen** |
| B. DevOps as an advisory role/skill only | Tiny footprint, but no worktree, no commits, no review gate — not "another agent doing CI/CD" | Rejected |
| C. Developer-only swarm | Less permission surface, but DevOps writes pipeline code too | Rejected in favour of both implementation roles |
| D. Per-role duplicated testing guidance | Simpler discovery, but drifts | Rejected: shared `crew-verify` skill; role skills point to it |

## Design

### 1. Bundled skills (7)

`SKILL_IDS` order: `crew-orchestrate`, `crew-verify`, `crew-research`,
`crew-develop`, `crew-devops`, `crew-review`, `crew-qa-e2e`.

Each `SKILL.md` keeps valid frontmatter (`name`, `description` starting with
"Use when..." where rewritten), a clear overview, and links to
`references/*.md`. Deep material lives in references. Every referenced file
must exist (test enforced).

| Skill | Entry content | References |
|---|---|---|
| `crew-orchestrate` | planning, decomposition & claims, dispatch matrix including devops, verification plan in briefs, gates, retry vs abandon, build-the-lever, swarm decision, escalation | `brief-template.md`, `escalation-and-retries.md` |
| `crew-verify` (new) | shared verification playbook: inverted pyramid, discover gates from repo/CI, lint rules and suppressions, type checks, test writing vs running, evidence report | `static-checks.md`, `test-authoring.md`, `verification-report.md` |
| `crew-research` | question mapping, search strategy, reference following, git archaeology, docs verification, evidence/confidence, context discipline, output shape | `research-playbook.md` |
| `crew-develop` | worktree etiquette, implementation loop (reproduce → TDD → static gates → commit → report), scope, swarm playbook, when to load `crew-verify`, presence, finish criteria | `implementation-loop.md`, `swarm.md`, `commit-and-report.md` |
| `crew-devops` (new) | CI/CD, containers, IaC, release/rollback, observability; local validation; safe-command matrix; secrets; swarm for parallel pipeline research; commit/report; presence | `cicd-playbook.md`, `containers-infra.md`, `pipeline-security.md` |
| `crew-review` | layered review (brief/scope, correctness/edge cases, security, performance, tests integrity, static/CI impact, style), severity, verdict notes, optional checks | `review-checklist.md`, `verification-review.md` |
| `crew-qa-e2e` | independent two-layer verification: plugin command results first, then own lint/type/test integrity audit, Playwright/browser E2E, evidence, verdict | `static-and-test-verification.md`, `playwright-patterns.md`, `browser-checklist.md` |

Role prompts name the primary skill (`ROLE_SKILL`) and tell
developer/devops/reviewer/QA to also load `@crew-verify` before running or
auditing checks. `crew-devops` is the primary skill for the DevOps agent.

### 2. DevOps role

- **Types:** `RoleKey = "researcher" | "developer" | "devops" | "reviewer" | "qa"`.
  `DispatchRole = "developer" | "devops" | "researcher"` lives in `types.ts`
  and is used by `CrewTask.role`, `NewTaskInput.role`, `BriefTask.role` and
  the engine.
- **Agent:** `ROLE_IDS.devops = "crew-devops"`, hidden, `mode: "subagent"`,
  colour `#f59e0b`, description covering CI/CD, containers, IaC and
  observability. Registered by `roleAgentDefs` / `registerRoles` like the
  other four.
- **Config:** `roles.devops = { agent: "crew-devops", model: null, maxParallel: 2 }`.
  Parser validates agent (non-empty string), model (model field or null) and
  maxParallel (integer ≥ 1) with paths `roles.devops.*`; cloned in
  `cloneConfig`.
- **Engine:**
  - `ROLE_KEYS` includes devops everywhere (engine, state, roots, GUI).
  - `crew_dispatch` accepts `devops`; worktree roles are `developer` and
    `devops` (branch, worktree, session permissions, config agent, role
    brief). `researcher` stays read-only in the main checkout.
  - Parallel limit and overlap check: each worktree role is capped by its own
    `maxParallel`; `overlappingTask` checks all active worktree tasks
    (developer + devops), so a developer and a DevOps task cannot claim the
    same file.
  - `crew_retry` preserves `task.role` including devops (fresh worktree,
    branch, session, agent and brief).
  - `crew_review`, `crew_verdict`, `crew_merge`, QA flow work unchanged for
    devops tasks.
- **Permissions (worktree-scoped):** same base as developer (edit only in
  worktree, read/glob/grep, skills, crew_update, question deny, git push
  deny) plus DevOps validation commands:
  - local/static: `docker build*`, `docker compose config*`,
    `docker compose build*`, `docker compose ps*`, `docker compose logs*`,
    `actionlint*`, `shellcheck *`, `hadolint *`, `yamllint *`,
    `terraform fmt -check*`, `terraform validate*`, `tofu fmt -check*`,
    `tofu validate*`, `helm lint*`, `helm template*`,
    `kubectl apply --dry-run=client*`, `kubectl create --dry-run=client*`
  - read-only GitHub CLI: `gh run list*`, `gh run view*`,
    `gh workflow list*`, `gh workflow view*`, `gh pr view*`, `gh pr checks*`,
    `gh pr list*`, `gh release list*`, `gh release view*`, `gh issue list*`,
    `gh issue view*`, `gh repo view*`
  - everything else (deploy, `kubectl apply` without dry-run, `terraform apply`,
    `ssh`, `docker run`, `gh workflow run`, `npm install`, …) falls through to
    `ask`; `git push` is denied.
- **GUI:** `Role`/`ModelRoleKey` include devops; `MODEL_ROLES` is
  `["researcher", "developer", "devops", "reviewer", "qa"]`; `roleLabel`
  returns "devops"; `roleColor` returns `avatar-orange`; `roleIcon` returns
  `server`; Overview Models card gains the devops row automatically.
- **Tools/index:** `crew_model` schema role enum, `set_model` validation and
  error strings, `crew_dispatch` schema/description include devops.

### 3. Swarming

- **Permission:** developer and devops role agents keep `NO_SUBAGENT`
  (`subagent * deny`) followed by explicit allows for `explore` and
  `general` (last match wins, so other agents stay denied). Researcher,
  reviewer and QA keep deny.
- **Guidance:** `crew-develop/references/swarm.md` and the DevOps skill /
  `orch` docs describe when to swarm (2+ independent workstreams, broad
  read-only sweeps, parallel test-matrix or CI research), Frame → Fan-out
  (≤3 children) → Aggregate → Report, child prompt template, parent owns all
  writes/commits and verifies child claims, never spawn nested swarms beyond
  the host depth, never ask children to push or touch files outside the
  parent's claim.
- **Host requirement:** `experimental.subagent_depth` default is 2. A live
  probe must confirm a Crew developer session can spawn `explore` / `general`
  and that the child appears under the worker in the Bough tree; if the host
  refuses, the fallback is a dedicated Crew scout agent — stop and report
  before switching.
- **Telemetry:** spawned children appear as native subagents (`role:
  "subagent"`, `crew: false`) under the worker; existing reducer handles
  grandchild depth and permission asks to the coordinator.

### 4. Tests and verification

- Update exact-list assertions: 5 roles/agents, 7 skills, 5 model keys,
  dispatch role enum includes devops, skill smoke output.
- New tests: DevOps config parse/defaults/errors; DevOps role agent
  (permissions, worktree edits, validation allows, push deny, browser/verdict
  absent, swarm allows); dispatch devops creates worktree/session/agent,
  respects `roles.devops.maxParallel`, conflicts with developer claims,
  retry keeps devops; model override for devops; GUI role label/colour/icon;
  skill content tests for new/expanded coverage, reference links resolve,
  duplicate-line check, size floors.
- Run `npm test`, `npm run typecheck`; live `opencode plugin update`, API and
  GUI checks on the installed plugin.

## Constraints

- Presence notes ≤140 chars, never on a timer; no token/cost/usage fields.
- Skills must work without the on-disk reference files (brief carries the
  non-negotiable rules); reference files are supporting detail.
- No AI attribution in commits.
- Existing Bough panel code is not to regress.

## What is left to the builder

- Exact skill prose (write with `writing-skills`: baseline failure scenarios
  first, then content), reference bodies and the structural content tests.
- Live nested-subagent probe design and execution.
- README / acceptance doc updates and version bump to 1.1.0.
