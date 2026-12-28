# Crew — Mission Control for OpenCode

Crew is an OpenCode V2 plugin that adds a **Crew** side panel and a gated multi-agent workflow on top of ordinary OpenCode sessions. The panel answers one question in about five seconds: which agents are working right now, what each one is doing, and who is blocked — and on whom. Under it sits a worktree-based workflow: a coordinator breaks a request into tasks, dispatches researchers, developers and DevOps workers (the two implementation roles work in their own git worktrees), runs a reviewer and a merge gate, then a QA stage (plugin-run commands plus an independent QA agent that re-checks lint/types/test integrity and exercises the changed flow). Every role can use its own model and loads a deep bundled skill playbook with on-demand references; implementation agents can swarm built-in `explore`/`general` subagents for parallel work. Failures and stalls are recoverable with `crew_retry` or stoppable with `crew_abandon`, never by starting over.

One package, three parts in this folder:

| Part | Where | Role |
|---|---|---|
| Server half (Promise API) | `src/` | Owns all state, event observation, the gated workflow, role agents, skills and the typed `crew` RPC |
| Desktop GUI half | `gui/` | Renders snapshots in the **Crew** panel (Overview / Timeline / Feed), calls RPC only (`server-rpc` capability) |
| Bundled skills | `skills/` | `SKILL.md` files loaded by every role agent and registered with the host |

Crew never records tokens, cost or usage — there are no such fields in the snapshot, the panel, the feed or the timeline.

---

## Install

Crew is distributed from GitHub (`github:tinaabishegan/opencode-crew`, package version `1.4.0`; the npm package name `opencode-crew` is reserved for the npm registry release). Install it **globally**, so every project and the default (home) location share one hub and the Desktop RPC reaches it:

```sh
opencode plugin add 'github:tinaabishegan/opencode-crew#main'
```

That adds `"github:tinaabishegan/opencode-crew#main"` to the `plugins` array in `~/.config/opencode/opencode.json` and installs it. You can also edit the config yourself:

```json
{
  "plugins": [
    "github:tinaabishegan/opencode-crew#main"
  ]
}
```

`#main` follows the branch: OpenCode installs new commits on startup and every 24 hours (a bare `github:tinaabishegan/opencode-crew` stays on the commit it installed). Confirm the loaded plugin with `opencode plugin list` (it should show `crew` with the package source rather than `local`); OpenCode reloads the package from cache and the Desktop panel comes back automatically.

Once the package is on npm, the equivalent install is `opencode plugin add opencode-crew@latest` (or `"opencode-crew@latest"` in `opencode.json`).

- **From source while developing:** point the global `plugins` entry at the checkout (`"D:\\workbase\\plugin"` or `"D:/workbase/plugin"`), or close Desktop and launch a fresh instance with `opencode-desktop --plugin-dir D:\workbase\plugin` (and `--plugin-hot` to reload the GUI half in place on save). The app is single-instance — a second launch only focuses the existing window. The plugin needs no local `node_modules`; the host supplies `@opencode/plugin` and `@opencode/ui`, and TypeScript is executed directly.
- **Per project:** nothing has to be installed per project. A project may add an optional `.opencode/crew.json` (see [Configuration](#configuration)).
- **Agents:** Crew registers six agents. The visible primary **Crew** agent (`crew`, `mode: "primary"`) appears in the agent picker next to Build and Plan; selecting it makes ordinary requests run the coordinator workflow without `/ship`. Its source edits are denied in your checkout — it may edit only `.opencode/crew.json` (and `.git/info/exclude`) for Crew setup — and it has no direct subagents and no `git push`; code work goes through `crew_*` tools and dispatched workers. Five hidden role agents — `crew-researcher`, `crew-developer`, `crew-devops`, `crew-reviewer`, `crew-qa` — use `hidden: true`, `mode: "subagent"`, and explicit permission rules. A user-defined agent with id `crew` is preserved, not overwritten.

## Quick start

1. Pick **Crew** in the agent picker (next to Build and Plan) and type your request — for example `add rate limiting to the login endpoint with tests`. The Crew agent's system prompt is the coordinator: every build/change request runs plan, briefs, dispatch, review, merge, QA and report automatically; pure questions can be answered directly.
2. Or, from Build, Plan or any other agent, type `/ship <task>` in the composer (for example `/ship add rate limiting to the login endpoint with tests`). `/ship` sends the same Crew coordinator prompt into the current session.
3. Open the **Crew** panel for the routed session:
   - the command **Crew: Toggle Mission Control** (`mod+alt+m`), or
   - the **Crew** panel tab in the side-panel strip, or
   - the titlebar pill (`● N ⚠ M`) when the crew has active work; clicking it toggles the panel.
4. You can also use the tools directly from any coordinator session: `crew_plan`, then `crew_dispatch`, `crew_review`, `crew_merge`, `crew_retry`, `crew_abandon`, `crew_status`. A normal session with no subagents shows only the coordinator card — quiet when unused, and no `crew.json` is required.

The panel opens at half a 1920 display (960 pt) and has three tabs:

- **Overview** — the Bough board. A 58 pt header carries the session title, a live dot and underline tabs (Overview / Timeline / Feed) plus search and models buttons. Below it a 308 pt left rail shows, in order: the warm **Needs you** card (human-facing escalations, permissions, questions and config items; one brass-marked block each, with inline answers and no timers), the **task plan panel**, and the **compact inspector** for the selected agent. The plan panel leads with the coordinator's one-sentence heading from `crew_plan` ("I'll build the redesign…"), a live milestone headline ("T-4 review round 1 started."), an overall progress bar with done/total and percent, then a vertical checklist of every live task — including queued future work — with a check / spinner / circle / failure icon, the wrapped task title, its percent and mini progress bar, a plain status line (`queued`, `building`, `review running (round 1)`, `review passed — ready to merge`, `QA running`, `done + QA passed`, `failed`, `stalled`) and a secondary line with the active agent's latest meaningful activity, a stall/failure reason or the merge commit. The inspector shows the selected agent's role label, state, goal, what it is doing and progress bar, with Open chat, Stop and the details toggle. The rest of the panel is the **Bough tree**: the coordinator hub at the crown (pending-decisions badge to the left; the hub label carries the plan heading, coordinator activity and overall progress), curved branches forking into left and right spines of agent beads. Beads are role icons sized and coloured by state — brass with a pulsing dot when blocked, steel with a pulse ring and orbiting dot while working, sage with a check when done, dim when idle, red when failed — and nested agents hang from their visible parent on a curved sub-branch. Each node label uses the role name (developer, reviewer, qa, devops, researcher, never the session slug) with its task id, the task goal, what the agent is doing now and a mini progress bar with percent; a quiet block only when reduced motion is on. A search/filter strip opens below the header (the search button or `/`), the Models card (per-role models for the next dispatch) opens in the rail from the `…` button, and the inspector's details toggle swaps the tree for the full detail view (feed, files, report, retry / abandon, copy, open chat). Nodes with children and the hub carry a small `−` / `+N` collapse chip.
- **Timeline** — one lane per agent with work / tool / blocked / idle bars over the last 30 minutes (or the crew's age, whichever is shorter).
- **Feed** — newest-first gate, status, tool, update and report milestones; routine execution start/finish lines and coordinator chat narration are not fed, so the feed stays about meaningful changes. Authors show as role names + task ids. Gate/failure entries also raise a toast. Scroll up to pause following and see an unseen counter.

The panel keeps its view state per session and refreshes automatically from `rpc.crew.changed` / `rpc.crew.needs` events (coalesced). Escape unwinds the full detail view, then the selection, then the search strip and filters. Dock badge and desktop notifications count **Needs you** items only and are coalesced (one notification per 15 s window).

## Configuration — `.opencode/crew.json`

Optional, project-local, read from the coordinator's directory at each tool call. Missing file = all defaults. Invalid fields are logged as warnings and fall back to defaults; valid fields are kept.

```json
{
  "model": null,
  "roles": {
    "researcher": { "agent": "crew-researcher", "model": null, "instructions": "" },
    "developer": { "agent": "crew-developer", "model": null, "maxParallel": 4 },
    "devops": { "agent": "crew-devops", "model": null, "maxParallel": 2 },
    "reviewer": { "agent": "crew-reviewer", "model": null, "maxRounds": 2 },
    "qa": { "agent": "crew-qa", "model": null, "commands": [], "browser": true }
  },
  "merge": { "target": null, "strategy": "merge" },
  "worktrees": { "branchPrefix": "crew/" }
}
```

| Field | Default | Meaning |
|---|---|---|
| `model` | `null` | Default model for every role when the role has none. `"providerID/modelID"` or `null`. |
| `roles.researcher.agent` | `"crew-researcher"` | Agent id used for researcher sessions. |
| `roles.researcher.model` | `null` | Model for researchers. |
| `roles.researcher.instructions` | `""` | Extra project instructions appended to the researcher's role prompt. |
| `roles.developer.agent` | `"crew-developer"` | Agent id used for developer sessions. |
| `roles.developer.model` | `null` | Model for developers. |
| `roles.developer.maxParallel` | `4` | Maximum healthy active developer tasks at once (integer ≥ 1). DevOps tasks and researchers do not count. |
| `roles.devops.agent` | `"crew-devops"` | Agent id used for DevOps sessions (CI/CD, containers, infrastructure, release/observability config). |
| `roles.devops.model` | `null` | Model for DevOps workers; falls back like every role. |
| `roles.devops.maxParallel` | `2` | Maximum healthy active DevOps tasks at once (integer ≥ 1). Developers do not count; file claims collide across both worktree roles. |
| `roles.reviewer.agent` | `"crew-reviewer"` | Agent id used for reviewer sessions. |
| `roles.reviewer.model` | `null` | Model for reviewers. |
| `roles.reviewer.maxRounds` | `2` | Failed review rounds allowed before the task fails (integer ≥ 1). |
| `roles.qa.agent` | `"crew-qa"` | Agent id used for the QA session. |
| `roles.qa.model` | `null` | Model for QA. |
| `roles.qa.commands` | `[]` | Commands the plugin runs itself in the merged checkout, in order, failing fast on the first non-zero exit. Default `[]` — Crew **never** assumes `npm test`. With `[]`, the QA stage is labelled **agent-only**. |
| `roles.qa.browser` | `true` | Grants the QA session browser permission (session-scoped). Set `false` to turn browser allowance off for projects where it makes no sense. |
| `merge.target` | `null` | Branch merges go into. `null` = the current branch of the coordinator's checkout at dispatch/merge time. |
| `merge.strategy` | `"merge"` | `"merge"` (`git merge --no-ff`) or `"squash"` (`git merge --squash` + commit). |
| `worktrees.branchPrefix` | `"crew/"` | Prefix for task branches, e.g. `crew/T-1-add-api-tests`. |

**Model precedence** (highest first): session override set with `crew_model` / the Models popover → `roles.<role>.model` → top-level `model` → the coordinator session's own model (shown as "coordinator's model" / *inherited*). `crew_model` validates against the host model catalog and lists close matches on a typo; an unavailable model is refused before any session is created.

**QA and browser reality:** hidden QA sessions run in the merged checkout and are not open in a Desktop tab, so the in-app `browser_*` tools usually report `browser.not_attached`. The reliable path is **Playwright via the shell** (`npx playwright test`, a small `node` script using the project's Playwright, screenshots/traces as evidence); the role's shell rules allow Playwright and local dev-server commands. `roles.qa.browser` still passes a session-scoped browser allow so the host's trailing subagent deny does not block browser tools when an attached browser is available. QA agents never edit code and never weaken tests.

## Choosing models in chat and in the panel

- **In chat:** `crew_model({ role: "all", model: "providerID/modelID" })` sets a session-scoped override for every role; pass a single role (`researcher`, `developer`, `devops`, `reviewer`, `qa`) to target one; use `"inherit"` to clear an override. Calling `crew_model` with no arguments prints the effective model per role and where it comes from. Overrides persist with the root's crew state and apply from the next dispatch.
- **In config:** set `model` and/or `roles.<role>.model` in `.opencode/crew.json` (no chat step needed).
- **In the panel:** the Models popover in the panel header edits the same session-scoped overrides, with the catalog list and the effective source per role. The drawer shows the model each worker/reviewer/QA session runs on.

## Bundled skills

Each role loads its skill by id (`@crew-*` in its system prompt and task brief) and its permissions allow `skill crew-*`. At setup the server reads `skills/<id>/SKILL.md`, strips frontmatter and registers the content with `ctx.skill.transform`; the on-disk files stay in place so agents can read `references/` (deep material is loaded on demand to protect the context window) and you can edit them. A missing or rejected file is logged as a warning, the role prompt still carries its core rules, and the smoke check in `crew_status` reports `<id> missing`.

Seven bundled skills ship in `skills/`. The entry `SKILL.md` is a focused playbook; each `references/*.md` is the detailed companion:

| Skill | Used by | Covers (references) |
|---|---|---|
| `crew-orchestrate` | Coordinator (Crew agent and `/ship`) | The `/ship` loop: plan, split non-overlapping tasks, role choice (developer / devops / researcher), verification plans in briefs, gates, swarm decisions, build-the-lever, escalation ladder, reporting (`brief-template.md`, `escalation-and-retries.md`) |
| `crew-verify` | Shared by developer, devops, reviewer, QA | The verification pyramid: discover the repo's real gates, lint rules and anti-suppression policy, type checks, test authoring/integrity, evidence reports (`static-checks.md`, `test-authoring.md`, `verification-report.md`) |
| `crew-research` | `crew-researcher` | Read-only investigation: search strategy, reference following, git archaeology, docs verification, citations, confidence, open questions (`research-playbook.md`) |
| `crew-develop` | `crew-developer` | Worktree etiquette, implementation loop (baseline → TDD → static gates → commit), swarm protocol, reporting (`implementation-loop.md`, `swarm.md`, `commit-and-report.md`) |
| `crew-devops` | `crew-devops` | CI/CD workflows, Docker/Compose, Kubernetes/Helm, Terraform/OpenTofu, scripts and observability; safety matrix (local validate, remote/deploy ask, push deny); secrets and pipeline security; swarm for pipeline research (`cicd-playbook.md`, `containers-infra.md`, `pipeline-security.md`) |
| `crew-review` | `crew-reviewer` | Layered review: brief/scope, correctness, security, performance, test integrity, static/CI impact, CI/pipeline review lens, severity and verdict notes (`review-checklist.md`, `verification-review.md`) |
| `crew-qa-e2e` | `crew-qa` | Three layers: plugin-run commands → independent lint/type/test-integrity audit → Playwright/browser E2E; evidence paths; never weaken tests; never test production (`static-and-test-verification.md`, `playwright-patterns.md`, `browser-checklist.md`) |

A skill's `description` says only when to use it, heavy detail lives in `references/`, and `test/crew/skills.test.ts` enforces frontmatter, linked references, size floors and no duplicated sentences. Baseline and post-write scenario probes are recorded in `docs/skills-evals/`.

## Tools

All tools live in the `crew` namespace (`crew_<name>`). They are registered with `codemode: false` so Code Mode does not wrap them.

| Tool | Who calls it | What it does |
|---|---|---|
| `crew_plan` | coordinator | Declare the plan before dispatching: a one-sentence `heading` ("I'll build the redesign and verify it end to end.") and every task in order (`title`, `brief`, optional `role` and `files`). Adds them as `queued` tasks, so the panel shows the heading, full checklist and overall progress before workers start. Calling it again replaces only still-queued tasks; dispatched, done, failed and abandoned tasks stay, and numbering continues after the highest id. Returns the assigned task ids. |
| `crew_dispatch` | coordinator | Start a task: pass `taskID` for a queued task from `crew_plan` (title, brief, role and files come from the plan), or `title` + `brief` for an unplanned task. A developer gets a fresh worktree + branch from the merge target, a `crew-developer` session and the task brief; a devops worker gets the same worktree/session flow with `crew-devops` for CI/CD, container, infrastructure and release-engineering changes (reviewed and QA-gated like a developer); a researcher runs read-only in the root checkout with `crew-researcher`. Refuses beyond `roles.developer.maxParallel` active developers or `roles.devops.maxParallel` active devops tasks, and when `files` overlaps another active worktree task (either role). Returns `{ taskID, sessionID, branch?, model }` immediately. |
| `crew_status` | coordinator | Compact text snapshot (≤ 40 lines): plan heading, tasks (including queued) with stage, health, worker state, review, merge and QA; active agents; worker asks waiting on the coordinator; Needs you count; effective models; skill smoke check. Optional `taskID` narrows to one task. Read-only. |
| `crew_review` | coordinator | Start a review for a `building` worktree task (developer or devops) whose work is committed. If the worktree is dirty or has no commits beyond the target, asks the worker to commit and returns `waiting_for_worker` (the review then starts automatically). Otherwise creates the reviewer session in the worktree and returns `{ status: "reviewing", reviewID }`. |
| `crew_verdict` | reviewer, QA | Record `pass` or `fail` with notes (and `checks` evidence paths from QA). Accepted only from that task's current reviewer/QA session; first call wins; missing verdict on session end = fail. |
| `crew_merge` | coordinator | Gate: only `review_passed`, clean task worktree, clean main checkout on the target. Merges (or squashes), removes the worktree (branch kept), records the commit, moves to `qa_running`, runs `roles.qa.commands`, then starts the QA agent. A conflict aborts the merge, fails the task with the conflicted files and wakes the coordinator. |
| `crew_retry` | coordinator | The only way out of `failed` or `stalled`: starts attempt n+1 in a fresh worktree/branch and worker session; the new brief is the original brief plus the failure detail and your optional `notes`. Prior failure is kept in `attempts`; review/merge/QA records reset. Done and abandoned are terminal. Also a drawer button (with confirmation). |
| `crew_abandon` | coordinator | Terminal stop for any non-terminal task: interrupts its worker/reviewer/QA sessions, removes its worktree (branch kept), appends a gate feed entry. Done/already-abandoned are refused. Also a drawer button (destructive confirmation). |
| `crew_decide` | coordinator | Answer a worker's pending ask: permission `allow`/`deny` (forwards to the host permission reply) or question `answer` (replies to the worker's form). Refuses if the ask is no longer pending or was escalated. |
| `crew_escalate` | coordinator | Bring a real decision to the human: creates a Needs you item (with optional choice `options`) and blocks the tool call until answered in the panel; optional `requestID` also settles the worker's permission request. |
| `crew_model` | coordinator | Show effective models per role (`researcher`, `developer`, `devops`, `reviewer`, `qa`) and source, or set a session-scoped override (`role` + `model`, or `"inherit"`). |
| `crew_update` | any crew session | Set the agent's presence headline (one plain sentence, ≤ 140 chars) and add a Feed `update`. Post only when the picture meaningfully changes — a plan/approach change, real milestone, blocker or final result — never for routine steps, tool calls or start/finish chit-chat, and never on a timer. Identical repeats are ignored; never required for the panel to work. |

## Escalation ladder

Worker needs go to the **coordinator first**; only human decisions reach **Needs you**.

1. A worker hits a permission or question outside its policy (for example a shell command not allow-listed, or a form it raises). The worker's agent node shows `waitingOn: "coordinator"` (`◯ waiting on coordinator`), the coordinator gets `pendingAsks` and the count badge (`⟳ N to decide`), and one coalesced wake. It does **not** appear in Needs you.
2. The coordinator answers with `crew_decide` (or the panel's Allow once / Deny buttons on the coordinator's pending ask). The worker continues.
3. When only the human can decide, the coordinator calls `crew_escalate({ title, detail, options?, requestID?, formID? })`. This creates a Needs you item and blocks until the human answers in the panel (choice buttons, or a mirrored form on the coordinator's session; with `requestID` it also settles the worker's permission). The answer returns to the coordinator.
4. **Needs you** is strictly human-facing: escalations, the coordinator's own permission/question blockers, and config errors. Worker asks never enter it directly.

Role permissions follow worktree-scoped trust: developer and devops sessions are created with a session-scoped `edit` allow only under their task worktree (`<worktree>/**`, with escape-path denies), allow-listed read/test/git rules and a `git push` deny. DevOps additionally gets local CI/infrastructure validation commands (`docker build`, `docker compose config`/`build`, `actionlint`, `shellcheck`, `hadolint`, `yamllint`, `terraform fmt -check`/`validate`, `tofu validate`, `helm lint`/`template`, `kubectl ... --dry-run=client`, and read-only `gh run/pr/workflow/release/issue view|list`); deploy/apply/remote/install commands stay `ask` and go through the coordinator, never auto-allowed. Researchers can read/search/fetch and cannot edit; reviewers read, run tests and call `crew_verdict`; QA reads, runs tests/Playwright/dev servers and calls `crew_verdict` (browser allow only when `roles.qa.browser` is true). Anything else raises a permission ask that routes to the coordinator.

**Swarming:** developer and devops agents may spawn only the built-in `explore` and `general` subagents (`subagent` rules: wildcard deny, then allows for `explore` and `general`; the host default `experimental.subagent_depth: 2` allows one nested level and stops there). Researchers, reviewers and QA keep `subagent * deny`. `crew-develop/references/swarm.md` defines the protocol: Frame → Fan-out (≤ 3 children) → Aggregate → Report; children never commit, push, deploy, read outside the worktree or edit outside the parent's file claim; the parent verifies every claim and owns all edits, gates and commits. Spawned children show in the Crew tree as native `@explore`/`@general` subagents under the worker.

## Failure, retry and recovery

- **Stages:** `building → reviewing → review_passed → qa_running → done`, with `failed` and `abandoned` as terminal/failure outcomes and `merging` reserved while a merge runs. `done` and `abandoned` are terminal; `crew_retry` is the only way out of `failed` or a stalled active task.
- **What fails a task automatically:** worker failure or interruption, reviewer ending without a verdict, `maxRounds` failed reviews, merge conflict, a non-zero `roles.qa.commands` exit (fails fast, no QA session; the coordinator wake carries the output tail), QA agent `fail`, or QA ending without a verdict. Every failure is shown on the pipeline strip and in the Feed and wakes the coordinator — it appears in Needs you only if the coordinator escalates it.
- **`crew_retry` / `crew_abandon`:** both are tools for the coordinator and buttons in the task drawer (Retry asks for confirmation; Abandon confirms destructively; buttons show busy labels while the RPC is in flight and ignore repeats).
- **Restart and reconcile:** crew state persists per root in host storage. The first hydration in a process reconciles every healthy active task: `building` needs its worker session (developer, devops or researcher), `reviewing` its reviewer session, `qa_running` its QA session, and any task that still owns a worktree (`building`, `reviewing`, `review_passed`) must have a directory where `git rev-parse --is-inside-work-tree` succeeds. Missing pieces mark the task **stalled** with a reason (the stage is kept), persist the state, and send the coordinator **one** coalesced wake listing every newly stalled task. Already-stalled, failed, done and abandoned tasks are left alone; reconcile never creates worktrees or sessions, never interrupts and never deletes anything. Hydration also rebuilds the tree, pending asks and Needs you (open permissions and forms) from live host records, so a restart re-attaches a worker whose session still exists and keeps pending escalations visible. (A blocked `crew_escalate` tool call that was in flight across a process restart cannot be resumed; the escalation item remains in Needs you and can be dismissed.)
- **Idempotency:** the observer drops replayed event ids (per-root 500-id LRU), so a redelivered event changes nothing. A second `crew_merge` returns the current state instead of merging twice; a second verdict is refused; a second `crew_abandon` is refused; a late form/permission reply after settlement is ignored.
- **Storage failures:** if a state write fails, the in-memory state is kept, the snapshot carries `persistError`, the coordinator sees a `State not saved` notice in `crew_status`, and the panel shows a warning banner. The observer retries the full persist with exponential backoff (a few attempts) and every later transition persists the full state; the next success clears the banner. A failed write never corrupts the previous stored record.
- **Duplicate or lost worktrees:** worktree removal is best-effort (Windows can refuse with `Permission denied`); a leftover task directory or branch does not block correctness. `crew_retry` ignores a failed `git branch -D` and creates the branch fresh. Clean leftovers manually with `git worktree prune` and `git branch -D <branch>` when convenient.

## Troubleshooting

- **The Crew panel or tools are missing.** Crew must be listed in the global `~/.config/opencode/opencode.json` `plugins` (a project-only install loads the server half for that project but the Desktop RPC reaches the default home location and returns `400 rpc.unavailable`). Restart the background service/Desktop after changing config. On Windows `opencode-desktop.exe --plugin-index` is a GUI-subsystem binary and prints nothing to a terminal; if you run it, check the plugin loads via the panel/tab appearing rather than stdout.
- **Panel shows "RPC failed" / `rpc.unavailable`.** The plugin is not loaded at the default (home) location, or the service still runs old code. Re-check the global plugin entry and restart OpenCode Desktop.
- **RPC events not arriving.** The panel still fetches a fresh snapshot whenever it renders or is reopened. If live updates lag, toggle the panel closed/open (or run a panel action) to force a snapshot refresh; the server side (`crew_status`) always has the current state.
- **Skills reported missing.** `crew_status` ends with `skill: <id> ok|missing …`. A missing skill means `skills/<id>/SKILL.md` could not be read or the host rejected registration; check the plugin package contains `skills/`, check the log line `bundled skill file missing: …` or `skill registration failed: …` in `~/.local/share/opencode/log/opencode.log`, and remember role prompts still contain the core rules. There is no need to copy skills into `~/.config/opencode/skills/` — registration goes through the host skill transform.
- **Panel not rendering after a GUI edit.** Use `--plugin-hot` with `--plugin-dir` during development; without it, restart Desktop. Plugin errors are shown in the panel's error banner because GUI console output is not reliably logged on Windows.
- **Merge refused.** Read the refusal: review not passed yet, task worktree dirty, main checkout on the wrong branch or dirty, or a merge conflict (the conflict aborts the merge and fails the task with the list of files). Fix the checkout state and retry; never work around the gate.
- **Model refused.** The model must exist in the host catalog as `providerID/modelID`; the error lists close matches. `"inherit"` (via `crew_model`) clears an override.
- **Leftover worktree/state after restart.** Hydration leaves an unhealthy task `stalled` with Retry/Abandon rather than guessing; use `crew_retry` (fresh worktree and branch) or `crew_abandon` (removes the worktree, keeps the branch).

## Development

Requirements: Node 24+ (runs TypeScript directly with native type stripping), git, OpenCode v2.6.7 desktop/CLI for live checks.

```powershell
npm test          # node --test "test/**/*.test.ts" — fake deps only, never touches the network or a real server
npm run typecheck # tsc --noEmit for src/ and gui/
```

- Server logic lives behind the narrow `CrewDeps` seam (`src/crew/deps.ts`, adapted from `ctx` in `src/index.ts`) with pure reducers (`state.ts`, `tasks.ts`, `describe.ts`, `config.ts`, `models.ts`) so everything is testable with Node's built-in test runner and `test/fakes/deps.ts`.
- The GUI's pure selectors, store and layout logic live in `gui/lib/` and are unit-tested under `test/gui/` without importing `@opencode/plugin` or `@opencode/ui`.
- TypeScript must stay erasable (no `enum`, `namespace`, parameter properties); relative imports use explicit `.ts` extensions.
- Design and plan: `docs/superpowers/specs/2026-12-27-crew-design.md`, `docs/superpowers/plans/2026-12-27-crew.md`, the 1.1.0 deep-skills/DevOps/swarm and 1.2.0 Crew primary agent specs and plans under `docs/superpowers/{specs,plans}/2026-12-28-*`, skill eval records under `docs/skills-evals/`, spike findings in `docs/spike-findings.md` (R10 nested subagents), acceptance record in `docs/acceptance.md`.

### Publishing a release

The package is **`opencode-crew`** (`package.json` and `gui/plugin.toml` carry the same version). To cut a release:

```sh
npm test && npm run typecheck
npm pack --dry-run          # verify src/, skills/, gui/, README, LICENSE are included
npm publish --access public # needs an npm login with publish rights to opencode-crew
```

Pushing to `github.com/tinaabishegan/opencode-crew` (`main`) publishes immediately to GitHub installs (`opencode plugin add 'github:tinaabishegan/opencode-crew#main'`); the npm release is only needed once npm credentials are available.

## Deviations from the design spec (forced by the live host)

Recorded here and in `docs/spike-findings.md`; the spec itself is kept as the frozen design.

- **Process-wide hub (R1):** OpenCode runs the global plugin once per known location in one process. All mutable state lives in a hub on `globalThis`; every location instance forwards tool/hook calls into it, and the default-location instance serves the Desktop RPC.
- **Tools set `options: { namespace: "crew", codemode: false }` (R2)** in addition to the `crew` namespace declaration, otherwise the host exposes the un-prefixed name.
- **Role permissions use V2 action names (R3):** `shell` (not `bash`), `edit`, `read`, `glob`, `grep`, `skill`, `subagent`, `question`, `webfetch`, `websearch`, `browser`, `external_directory`. Agents start with `* ask` and add explicit allows/denies.
- **QA browser permission is session-scoped (R4):** the platform appends `browser deny` to subagent agents after the transform, so `roles.qa.browser` is enforced with a session-scoped `browser * allow` at QA `session.create`, not only in the agent definition.
- **QA browser surface is Playwright via the shell (R5):** hidden worker sessions have no Desktop-attached browser; `browser_*` tools return `browser.not_attached` unless a browser is attached. The QA skill and prompt teach Playwright-first E2E and treat in-app browser tools as a bonus.
- **Worktree removal is best-effort on Windows (R6):** the host worktree remove API can fail with `Permission denied` on idle worktrees; Crew logs it and never fails a merge/abandon on it.
- **GUI verification (R7):** `--plugin-index` stdout is unavailable on the Windows GUI build; live verification uses the real Desktop window, snapshot RPC and screenshots. `skill.list()` returns `{ location, data }` (R8).
