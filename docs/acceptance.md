# Crew acceptance pass — 2026-12-28

This is the record of the acceptance run for the Crew plugin (`opencode-crew`, id `crew`)
against **OpenCode V2 Desktop 2.6.7 on Windows** (background `opencode-cli serve --service`,
plugin installed globally from `D:\workbase\plugin`). Every item in spec §14 was exercised
with the real Desktop window, the real plugin process, a scratch git repository, and the local
REST/RPC surface the Desktop uses. Items that depend on host behaviour this machine cannot
hold (see [Host limits](#host-limits-observed-during-the-run)) also carry automated coverage
under `test/`.

| Result | Count |
|---|---|
| PASS | 16 (items 1–14, plus 5b and 5c) |
| FAIL at end of pass | 0 |
| Defects found live and fixed | 2 (commit `3c78673`; see [Defects found and fixed](#defects-found-and-fixed)) |

Final gate: `npm test` **251 passed / 0 failed**, `npm run typecheck` clean (`node .superpowers/sdd/2026-12-27-crew/check.mjs`).

Coverage labels used below:

- **Live** — observed in the real Desktop window / live plugin process.
- **Live + automated** — the main behaviour was observed live; variants that the live host would not hold still are covered by automated tests (unit/integration with fake deps).
- **Automated** — proven only by automated tests, with the reason stated.

---

## Environment and fixtures

### Machine and build

| Item | Value |
|---|---|
| OS / shell | Windows, PowerShell; git bash for the plan ledger |
| OpenCode | V2 Desktop 2.6.7 (`opencode-desktop` window + `opencode-cli serve --service` background service, REST at `http://127.0.0.1:28894`) |
| Plugin under test | `D:\workbase\plugin`, branch `crew-mission-control`, acceptance code commit `3c78673` (+ docs commit) |
| Global config | `~/.config/opencode/opencode.json` `plugins` included `D:\workbase\plugin` for the run; restored afterwards |
| Model used by live agents | `opencode-go/deepseek-v4.1-flash` (coordinator and inherited roles) |

`opencode-desktop --plugin-index` exits 0 and prints nothing on the Windows GUI build (spike
deviation R7). Plugin loading was therefore verified by the **Crew** side-panel tab appearing
and answering RPC in the real window.

### Scratch fixture repository

`D:\workbase\plugin\.superpowers\sdd\2026-12-27-crew\acceptance-repo` — a small git repository
(branch `main`), created for this pass and driven by live agents. It is not part of the plugin.

Initial commit `0f45e22 fixture: initial failing state`:

| File | Contents / purpose |
|---|---|
| `package.json` | `"type": "module"`; scripts `test: node test.mjs`, `qa: node qa-check.mjs` |
| `feature.txt` | `hello world` — the developer task T-1 must change it to `hello crew` |
| `test.mjs` | asserts `feature.txt` contains `hello crew`, exits 1 otherwise |
| `qa-check.mjs` | asserts `public/index.html` contains `<h1>Crew Fixture</h1>` |
| `public/index.html` | one-line page: `<h1>Crew Fixture</h1><p id="status">ready</p>` |
| `.opencode/crew.json` | `{ "merge": { "target": "main", "strategy": "merge" }, "roles": { "qa": { "commands": ["npm test", "npm run qa"], "browser": true } } }` |

After T-1 and T-2 completed, fixture commit `dda0b2f fixture: gate QA on gate.txt` changed
`roles.qa.commands` to `["npm test", "node qa-gate.mjs"]` and added `qa-gate.mjs`:
exits 1 with `gate.txt is missing: QA gate not ready` unless `gate.txt` contains `ready`.
This makes the first T-3 attempt fail at the QA command gate so `crew_retry` can be exercised.

Resulting fixture history at the end of the run:

```
afaa2e6 crew: merge crew/T-3-gate-check      <- T-3 attempt 2, QA passed
7873046 add gate.txt with ready for QA gate
2634174 crew: merge crew/T-3-gate-check      <- T-3 attempt 1, QA command failed
fa175d7 add t3.txt with T-3 attempt 1 line
dda0b2f fixture: gate QA on gate.txt
56ff335 crew: merge crew/T-2-slow-check      <- T-2, QA passed (npm test exit 0, npm run qa exit 0)
63580d5 chore: record T-2 slow check completion (no file changes)
ed82dbd crew: merge crew/T-1-say-hello-crew  <- T-1, QA passed with Playwright evidence
a3a9fac update feature.txt to say hello crew
0f45e22 fixture: initial failing state
```

Enabled-by design: the fixture's `.opencode/crew.json` was read on every operation; the
mid-run edit (adding the gate command) applied to T-3 without restarting the plugin.

### Coordinator session and driver

- Coordinator session (root): `ses_d459f6b3bffeS1I4oqhTYEX2Hr`, title **Acceptance run (temp)**, created in the fixture repo via `POST /api/session` with `{ title, location: { directory } }`.
- Live actions were driven through the same surface Desktop uses:
  - `POST /api/session`, `POST /api/session/:id/prompt`, `POST /api/session/:id/form`, `GET /api/session/:id/context`, `DELETE /api/session/:id`
  - `POST /api/rpc/crew/snapshot { input: { sessionID } }`, `POST /api/rpc/crew/timeline`, `POST /api/rpc/crew/act`
  - prompt text was fed to the live coordinator/worker sessions to make them call the Crew tools; no Crew state was edited directly.
- Local helper scripts in `.superpowers/sdd/2026-12-27-crew/` (untracked working-copy scaffolding, not part of the plugin):
  - `accept.mjs` — REST helpers (`snap`, `timeline`, `rpc`, `act`, `new`, `newnative`, `mkworker`, `prompt`, `form`, `replyform`, `context`, `delete`, `wait`).
  - `accept-seed.json` — root/worker IDs used by the helper.
  - `win.ps1`, `winshot.ps1`, `closewin.ps1` — real mouse click, key send, and `PrintWindow` screenshots of the OpenCode window.
  - `plugin-on.mjs` / `plugin-off.mjs` — add/remove the plugin path in the global config (backup `opencode.json.task21-backup`).
  - `snapjson.mjs`, `fulltext.mjs` — untruncated snapshot / assistant-message dumps.
- Screenshots referenced as `accept-N.png` are in that same directory (`accept-0.png` … `accept-17.png`).
- QA evidence from the live agents:
  - T-1: `C:\Users\tinaabishegan\AppData\Local\Temp\opencode\crew-qa-T-1\` — `qa-e2e.mjs`, `result.json`, `page-wide.png` (1280×720), `page-narrow.png` (375×667), captured by the QA agent with Playwright Chromium.
  - T-3: `C:\Users\tinaabishegan\AppData\Local\Temp\opencode\crew-qa-T-3\qa-evidence.txt`.

### How to reproduce the live setup

1. Create the fixture repo above (`git init -b main`, commit the files as `fixture: initial failing state`).
2. Add `D:\workbase\plugin` to `~/.config/opencode/opencode.json` `plugins` (back up the file) and restart OpenCode Desktop; confirm the **Crew** tab appears in the side-panel strip.
3. Create the coordinator session in the fixture directory and open its **Crew** panel (right-pane strip tab, or add the Crew card from the `+` picker).
4. Drive the coordinator/worker sessions with the prompts listed per item below (or use `accept.mjs`).

### Host limits observed during the run

These are properties of this machine's OpenCode install, not Crew defects; they shaped how
some items were verified live.

- **Permissions are auto-answered.** The host answered `permission.asked` requests within
  milliseconds (`permission.replied reply:"once"`), so a worker permission could not be held
  pending long enough for a human to click **Allow once** in the Needs you card, and each
  auto-answer woke the coordinator with a "Noted — request … was already answered" turn.
  Crew still routed those permission asks to the coordinator (never Needs you); the
  Allow once / Deny path is covered by automated tests.
- **A shell guard blocks some complex commands** executed by worker/QA sessions
  (`dcg`/scanner, e.g. `invalid-redirect` on `node -e`, and some combined PowerShell lines).
  QA agents adapted with small script files; this is unrelated to Crew.
- **OpenCode Desktop renders its own quota popover and chat token counter** (visible in some
  screenshots). Those are host UI outside the Crew panel and are not part of Crew's snapshot,
  panel, feed or timeline (item 14).
- **`opencode-desktop --plugin-index` prints nothing** on Windows (R7).

---

## Acceptance items (spec §14)

### 1. Five-second test — PASS (live)

**Requirement.** With a coordinator + three subagents — one working, one waiting on the
coordinator, one escalated in Needs you — a person looking at Overview can name the active
agents, what each is doing, and who is blocked (and on whom) without clicking. The worker
waiting on the coordinator is *not* in Needs you.

**Scenario driven live** (after T-1…T-3 had completed, so the panel also shows the full tree):

- `@long-worker` prompted to `crew_update` `"Writing the acceptance summary."` then run `Start-Sleep -Seconds 150` (working, presence headline + timer).
- `@review-t-2` prompted to `crew_update` `"Checking release notes."` then run `Start-Sleep -Seconds 120` (working).
- Form created on `@slow-check`: title **"Should the release include a changelog?"** (blocked on the coordinator, not on the human).
- Coordinator prompted to call `crew_escalate` with title **"Release the acceptance fixture?"**, detail **"Go/no-go for the acceptance fixture release"**, options `["Release","Hold"]` (Needs you).

**Observed** (`accept-16.png`; snapshot v785):

- **Needs you (1)** card at the top of Overview: `Release the acceptance fixture?` — `escalated by coordinator`, detail line, elapsed `0:46`, buttons `Release` / `Hold` / `Dismiss`. Only the coordinator's escalation is in Needs you; the worker waiting on the coordinator is absent from the card.
- Summary strip: `5 working · 0 done · 1 needs you`.
- Coordinator row: `⟳ 1 to decide` pill, `thinking 1:01` timer, presence `Thinking…` — shows the coordinator has a pending worker decision.
- `@slow-check` row: `◐ waiting on coordinator 7:25`, its last presence quote, and **"Asking the coordinator: Should the release include a changelog?"** — names the blocked worker and whom it waits on without expanding anything.
- Snapshot facts: `asks` = `question:form:frm_2ba75419a0012PHm93NB0PZEPs:@slow-check asks: Should the release include a changelog?`, `needs` = `escalation:Release the acceptance fixture?`, coordinator `pending=1`, `@slow-check` state `blocked`, `waitingOn` `coordinator`.

**Notes.** T-2/T-3 work was already done, so the tree has 13 agents across three tasks;
the top of the tree still carries the active signal. Two old rows (`@say-hello-crew`,
`@review-t-1`) still show `thinking` but their timers are frozen — they are leftovers from
the pre-fix observer freeze described under [Defects found and fixed](#defects-found-and-fixed)
whose final status events were lost before the fix; they are not seen for sessions observed
after the fix. They are deleted with the rest of the temporary sessions at cleanup.

### 2. Inline actions — PASS (live for Needs-you buttons; automated for Allow once / Open)

**Requirement.** Pressing `Allow once` on an escalated permission item lets the blocked
worker continue and removes the item within ~1 s; `Open` jumps to the agent's session tab.

**Observed live.**

- During the item-1 scenario, clicking **Hold** in the Needs-you card at `-686,269`
  removed the card within ~1.5 s: snapshot `needs` `1 → 0`, feed gained
  `escalation:Answered: Release the acceptance fixture? → Hold`, and the coordinator's
  blocked `crew_escalate` tool returned `The escalation answer was Hold.`
  Earlier the **Release** button on the same escalation answered `Yes`/`Release` and
  unblocked the coordinator the same way (`accept-10.png` → click `-735,265` → `needs` 0,
  feed `escalation:Answered: Confirm fixture deploy? → Ship`).
- **Open chat ↗** is the drawer's jump-to-session button (`gui/view/DetailDrawer.ts` →
  `Tabs.Open({ sessionId })`); the panel's Needs-you `Open` for permission items does the
  same. The jump itself was not re-clicked in this pass; the action wiring is covered by
  GUI tests (`test/gui/actions.test.ts` / `drawerModel`/`init.ts` action dispatch).

**Automated coverage.** `act allow_once replies once and resolves it as allow`;
`act allow_once on the coordinator's own permission replies once and clears the Need`;
`act deny on an escalated worker permission rejects the request and resolves the escalation
as deny`; GUI action tests for the Needs-you Allow once / Deny buttons.

**Why not live.** This host auto-answers `permission.asked` within milliseconds (see
[Host limits](#host-limits-observed-during-the-run)), so no pending permission survived long
enough to be clicked. Worker questions and coordinator escalations (the paths a human
actually sees) were answered live via panel buttons.

### 3. In-place detail — PASS (live)

**Requirement.** Clicking an agent opens the drawer, the tree above remains mounted with every
row visible (compressed); clicking the same agent again restores the full tree height.

**Observed.**

- Clicking `@slow-check` at `-478,432` opened its detail drawer at the bottom of Overview
  while the full agent tree stayed rendered above it, compressed (`accept-12.png`): selected
  row highlighted, tree rows, pipeline strip and the drawer (`@slow-check`, role, branch
  `crew/T-2-slow-check`, task `T-2`, attempt `1`, buttons `Open chat ↗` / `Stop` / `Copy id` /
  `Copy worktree path`, presence quote and per-agent activity).
- Clicking the same row again (`-478,432`) closed the drawer and the tree returned to full
  height (`accept-13.png`; tree rows restored, drawer gone).

### 4. Hierarchy — PASS (live + automated for grandchildren)

**Requirement.** A native subagent spawned by the `task` tool appears under the coordinator
with its own activity line, and its children appear under it.

**Observed live.** A fresh plain session (`ses_d458dadf2ffeO85a4wJZW6KINn`, "Native hierarchy
probe (temp)") in the fixture repo was prompted to spawn one `task` subagent. The same
REST snapshot RPC used by the panel returned (untruncated, `snapjson.mjs`):

| Agent | `role` | `parentID` | `name` | `state` | `activity` / `report` |
|---|---|---|---|---|---|
| `ses_d458dadf…` | `coordinator` | itself | `coordinator` | `done` | report `banana` |
| `ses_d458d8f1…` | `subagent` | `ses_d458dadf…` (coordinator) | `@general` | `idle` | `Finished: banana`, report `banana` |

The context of the probe session shows the real flow: the coordinator called `task`, got the
`<background-result kind="subagent" …>banana</background-result>` wake, and answered
`banana`. The native subagent is a child of the coordinator (`parentID`), marked
`crew: false`, with its own activity line from the `session.execution.*` events.

**Automated coverage.** `buildTree is pre-order with depth and children sorted by startedAt
then name` (grandchildren depth, orphan/cycle handling); `native subagents and crew workers
coexist with the right parent, role and crew flag`; `a native subagent's permission ask still
goes to the coordinator, never Needs you`. Live one-level hierarchy test only; grandchild
nesting was not spawned live.

### 5. Workflow gate — PASS (live + automated)

**Requirement.** `crew_merge` refuses a task whose review is pending or failed and succeeds only
after the reviewer called `crew_verdict{pass}` with a clean checkout. A reviewer that ends
without calling `crew_verdict` never produces a pass.

**Observed live.**

- **Review gate.** After T-2's worker reported done without committing anything visible to
  main, the coordinator called `crew_review`; the tool refused with
  `crew_review was refused for T-2: the branch has no commits beyond main, so the worker was
  asked to commit and finish.` (coordinator transcript, `accept-12.png`). After the worker
  committed, re-issued `crew_review` created reviewer `@review-t-2`; only after its
  `crew_verdict` pass did the coordinator's `crew_merge` merge T-2 into main as `56ff335`
  and start QA. Same sequence for T-1 and T-3 (attempts 1 and 2).
- **Verdict identity gate.** Prompting the coordinator itself to call
  `crew_verdict({ taskID: "T-1", verdict: "pass", notes: "gate probe" })` was refused:
  `crew_verdict refused: session ses_d459f6b3bffeS1I4oqhTYEX2Hr is not the current reviewer or
  QA session for T-1; only the task's assigned reviewer or QA agent can record its verdict.`
- **Task retry gate.** `crew_retry({ taskID: "T-2" })` on a `done` task was refused:
  `T-2 is done and cannot be retried: done and abandoned tasks are terminal, so nothing changed.`
- **Merge gate.** T-1/T-2/T-3 merges happened only from `review_passed` with clean worktrees;
  a repeated `crew_merge` on T-1 returned `cannot merge T-1: already merged/done — QA passed.`
  (no new commit; see item 9).

**Automated coverage.** `crew_merge refuses non-review_passed tasks, unknown tasks and
non-coordinator callers without touching git`; `crew_merge refuses when the task worktree or
main checkout is dirty or on the wrong branch`; `beginReview and recordVerdict run the review
round state machine`; `a reviewer session that ends without a verdict fails the task and wakes
the coordinator`; `crew_verdict refuses wrong sessions, unknown tasks and bad input, and
ignores a second verdict`; `crew_review asks the worker to commit when the worktree is dirty or
has no commits`. A live "review pending `crew_merge` refusal" was not needed because the
coordinator drove merges only after review pass; the locked pipeline chip in `accept-12.png`
shows `T-2 🔒` in Review before the pass.

### 5b. Verdict and retry — PASS (live + automated)

**Requirement.** A QA command exiting non-zero leaves the task `failed` and wakes the
coordinator with the output tail (no Needs-you item unless escalated); `crew_retry` starts
attempt 2 in a fresh worktree; a `crew_verdict` call from a session that is not the task's
reviewer/QA is refused. With `commands: []` the QA stage is labelled agent-only.

**Observed live (T-3 "Gate check").**

1. Coordinator dispatched T-3 (attempt 1, worker `ses_d458defd2ffenyfZPZpmXVz3B0`, branch
   `crew/T-3-gate-check`). Worker committed `t3.txt` (`fa175d7`) and deliberately left
   `gate.txt` out. Reviewer `@review-t-3` (`ses_d458d5c39ffeTVtZkYzpxQO8bu`) passed.
   Coordinator merged T-3 as `2634174`; the plugin ran `npm test` (exit 0) and
   `node qa-gate.mjs` (exit 1).
2. Snapshot immediately after: T-3 `stage: "failed"`, `failure: "QA command failed: node
   qa-gate.mjs (exit 1)\ngate.txt is missing: QA gate not ready"`, `attempt: 1`,
   `qaInfo.status: "failed"`, `qaInfo.commands: ["npm test:0","node qa-gate.mjs:1"]`,
   **no QA session created**; `needs: []` (no Needs-you item); feed
   `gate:QA failed for T-3: node qa-gate.mjs exited 1` (`accept-14.png`). The coordinator was
   woken with the synthetic message `Crew: QA command node qa-gate.mjs failed (exit 1) for
   T-3. Output tail: gate.txt is missing: QA gate not ready. Call crew_retry with guidance…`.
3. Coordinator called `crew_retry({ taskID: "T-3", notes: "QA failed because gate.txt is
   missing. In this attempt, create gate.txt containing exactly ready and commit it." })`.
   Snapshot: T-3 `stage: "building"`, `attempt: 2`, new worker session
   `ses_d458cae8bffeTPMJOcPkL34j4m`, same branch name re-created in a **fresh worktree**
   (attempt-1 worker/reviewer/QA session ids replaced).
4. Attempt 2 worker created `gate.txt` (`ready`), committed `7873046`; reviewer
   `ses_d458c5600ffe0pZm8nnGO1DLYz` passed; merge `afaa2e6`; QA commands `npm test` exit 0 and
   `node qa-gate.mjs` exit 0; QA session `ses_d458c0b72ffeSVIOmQB0UtHuOu` recorded verdict
   **pass** with checks `C:/Users/tinaabishegan/AppData/Local/Temp/opencode/crew-qa-T-3/qa-evidence.txt`,
   `…/acceptance-repo/t3.txt`, `…/acceptance-repo/gate.txt`,
   `command: npm test — PASS (exit 0)`, `command: node qa-gate.mjs — gate ready (exit 0)`.
   Final snapshot: `stage: "done"`, `attempt: 2`, `review: "pass"`,
   `qaInfo.status: "passed"`, `agentVerdict: "pass"`, `agentOnly: false`.
- Verdict-identity refusal observed live (see item 5).
- Prior attempt kept: T-3's attempt 1 failure remains in `attempts` in the snapshot/persisted state (verified in engine tests; the live snapshot keeps `attempt: 2` and a fresh worker).

**Automated coverage.** `a failing QA command fails the task, skips the QA agent and wakes the
coordinator with the output tail`; `configured QA commands run sequentially in the merged
checkout and the QA agent starts with results and browser disabled when configured`;
`crew_retry on a failed QA task starts attempt 2 with a fresh worktree and worker session,
putting the failure tail and notes in the brief`; `crew_retry on done, abandoned or healthy
active tasks is a no-op`; `merge happy path with no QA commands merges, removes the worktree,
starts an agent-only QA session and QA pass marks the task done`. The `commands: []`
**agent-only** label was verified in automated tests only (the live fixture used commands).

### 5c. Escalation ladder — PASS (live + automated)

**Requirement.** A worker `permission.asked` outside its worktree policy does not create a
Needs-you item — it wakes the coordinator, shows `◯ waiting on coordinator` and `⟳ 1 to
decide` on the coordinator; `crew_decide` resolves it and the worker continues. A worker
question (form) is answered by the coordinator with `crew_decide({formID…})`. `crew_escalate`
from the coordinator creates a Needs-you item and blocks until the answer is given in the
panel, then returns it to the coordinator.

**Observed live.**

- **Worker question → coordinator, not Needs you.** Form `frm_2ba75419a0012PHm93NB0PZEPs`
  ("Should the release include a changelog?") created on `@slow-check` during the item-1
  scenario: snapshot `asks` = `question:form:…:@slow-check asks: …`, `needs` stayed only the
  coordinator's escalation, `@slow-check` state `blocked` / `waitingOn: coordinator`,
  coordinator `pending=1` and the panel showed `⟳ 1 to decide` on the coordinator row and
  `◐ waiting on coordinator` on `@slow-check` (`accept-16.png`).
- **Coordinator answers with `crew_decide`.** Prompted the coordinator to call
  `crew_decide({ formID: "frm_2ba75419a0012PHm93NB0PZEPs", decision: "answer", answer: { include: "yes" } })`:
  tool completed, snapshot `asks` `1 → 0`, feed/report `Answered … with { "include": "yes" };
  the worker continues.` Earlier the coordinator also answered `frm_2ba746c40001WeBTL89kA4ypGW`
  ("Which branch should the release cut from?") itself with `crew_decide` → `{ "branch": "main" }`.
- **Worker permission asks route to the coordinator.** Worker prompts that reached outside
  the allow-list generated `per_…` permission requests; the host auto-answered them within
  milliseconds, and the coordinator received the `Crew: @… asks permission to run …` wake and
  reported `Noted — request per_… was already answered and the worker continues; no action
  taken.` No permission ask ever appeared in Needs you.
- **Coordinator `crew_escalate` blocks and returns the human answer.** `crew_escalate({ title:
  "Release the acceptance fixture?", detail: "Go/no-go for the acceptance fixture release",
  options: ["Release","Hold"] })` created the Needs-you card; the tool call stayed running
  (`crew_escalate[running]` in the coordinator context) until **Hold** was clicked in the
  panel; then the coordinator's next line was `The escalation answer was **Hold**.`
  (`accept-16.png`, snapshot `needs: 0` after click, feed `escalation:Answered: … → Hold`).
  An earlier identical escalation answered **Release** via the panel returned `Yes`.
- A worker form created on `@review-t-1` (`frm_2ba746c4…`) was answered by the coordinator
  with `crew_decide` (`branch: main`) — another live form → coordinator answer round-trip.

**Automated coverage.** `worker permission.asked becomes a pending ask, blocks the worker on
the coordinator and wakes the coordinator once`; `crew_decide allow replies once, settles the
ask and the worker returns to thinking`; `crew_decide for a worker's form replies with the
answer object and settles the ask`; `crew_escalate with options blocks until act
answer_escalation resolves it`; `escalating a worker requestID creates a permission Need; act
allow_once replies once and resolves it as allow`; `aborting crew_escalate via signal removes
the Need and settles the call`. The coordinator-first permission path was observed live only
with the host's auto-reply (see [Host limits](#host-limits-observed-during-the-run)); the
human-clicked **Allow once** variant is automated.

### 6. Worktree isolation — PASS (live for separate worktrees/branches; automated for parallel same-file/conflict)

**Requirement.** Two developer tasks in parallel edit the same file on separate branches
without touching the main checkout; both merge cleanly or report a conflict.

**Observed live.** Three developer tasks ran on their own worktrees and branches
(`crew/T-1-say-hello-crew`, `crew/T-2-slow-check`, `crew/T-3-gate-check`) while the main
checkout stayed clean; each worktree was removed after its merge and the branch kept (git
history shows the merge commits; fixture `git status` clean at the end). T-1's worker
changed `feature.txt` only inside its worktree; WIP was committed there (`a3a9fac`) and
merged by `crew_merge` (`ed82dbd`).

**Automated coverage.** `developer dispatch creates a worktree, branch and worker session`;
`overlapping files are refused naming the conflicting task`; `crew_merge refuses when the task
worktree or main checkout is dirty or on the wrong branch`; `a merge conflict aborts the
merge, fails the task with the conflicted files and starts no QA`; `squash strategy runs merge
--squash and commits the squashed change before QA`. Two *simultaneous* developer tasks
editing the same file were not run in this live pass (the live coordinator serialised its
tasks); the conflict path is proven by the merge-conflict test and the overlap refusal.

### 7. Plain language and presence — PASS (live + automated for tool timer)

**Requirement.** `crew_update` from a worker updates its headline and adds a Feed entry
within ~1 s; a multi-minute tool run shows the tool with an elapsed timer and produces no
warning or nag; no prompt or doc asks any agent to report on a timer; no raw JSON or tool ids
appear in tree, feed, or timeline labels.

**Observed live.**

- Worker `crew_update` calls appeared in the snapshot and panel within the same refresh
  (< 1 s; snapshot version bumped and feed gained `update:…`):
  - `@long-worker`: `"Running a long baseline check."`, later `"Writing the acceptance summary."`
  - `@slow-check`: `"Starting slow check: sleeping 90s in worktree root."`
  - `@review-t-2`: `"Checking release notes."`
  - `@qa-t-3`: `"Verified merged t3.txt and gate.txt; both QA commands pass on main. Submitting verdict."`
- Long shell runs: `@long-worker` ran `Start-Sleep -Seconds 120`, `@slow-check` 90 s,
  `@review-t-2` 120 s, `@long-worker` 150 s. The panel showed the agent as `thinking` with a
  running elapsed timer (`accept-15.png`: coordinator `thinking 0:19`, `accept-16.png`:
  `thinking 1:01`), the snapshot kept its presence quote and stayed in state `thinking` for
  the whole run, and no warning, nag, or synthetic "please report" message was sent to the
  worker. After the tool returned the worker finished and its state moved to `idle`.
- Plain-language labels: panel-generated Feed lines read like `QA failed for T-3:
  node qa-gate.mjs exited 1`, `Review passed for T-3 (round 1)`, `Merged T-3 into main
  (2634174)`, `QA passed for T-3`; tree rows show sentences such as `Committed empty commit
  63580d5 …`, `Asking the coordinator: Should the release include a changelog?`. No raw JSON
  or tool ids appear in those labels. (Some coordinator *report* text quoted host-generated
  `per_…` request ids while noting auto-answered permissions; that is agent-written message
  text, not a panel label.)
- No prompt or doc asks any agent to report on a timer: `crew_update` is described as
  milestone-only in every role prompt, the `/ship` prompt and the bundled skills.

**Automated coverage.** `a tool that runs for ten silent minutes stays 'tool' with its start
time and no nag`; `a worker silent inside a long tool stays 'tool' and is not blocked or
stalled either`; `presence: headline, identical notes ignored, update feed entry, clamped`;
`crew_update rejects empty and over-140-character notes`; `crew_update from a worker sets
presence, adds one feed update and persists/publishes`. The separate `tool` timer with the
tool name was proven by the state tests; in the live screenshots the visible running timer is
the session/thinking timer while the long tool ran silently.

### 8. Quiet when unused — PASS (live)

**Requirement.** A normal session without subagents shows the coordinator card and nothing
else; no `crew.json` file is required; no repo files are created.

**Observed live.** A fresh session in `D:\workbase\plugin` (which has **no** `.opencode/crew.json`)
was created via `POST /api/session` (`ses_d45898805ffeFfoMSpX6WYvDb5`, title `.quiet probe
(temp)`). Snapshot: `agents 1`, `tasks 0`, `asks 0`, `needs 0`, `persistError -`; the only
agent is `coordinator[coordinator/idle pending=0 task=]`; feed empty. The working tree of
the plugin repo showed only the intended source/doc changes from this task — no files created
by Crew. A second session used for the native-subagent probe also needed no config.

### 9. Resilience — PASS (live restart + repeated merge; automated for stalled/replay/pending escalation)

**Requirement.** Restarting the desktop app mid-task shows the same tasks and agent states,
re-attaches a worker whose session still exists, and keeps a pending escalation in Needs you;
a deleted worker session leaves the task `stalled` with Retry/Abandon and wakes the
coordinator; a replayed event id changes nothing; a repeated `crew_merge` returns the current
state instead of merging twice.

**Observed live.**

- **Restart.** The background `opencode-cli` service was stopped mid-session (after T-1 was
  done; this is the same service that backs the running harness) and restarted at 10:11. The first snapshot of the
  same coordinator session after restart returned `root ses_d459f6b3bffeS1I4oqhTYEX2Hr v 6
  agents 5 tasks 1 asks 0 needs 0 persistError -` with T-1 still `done`, worker/reviewer/QA
  session ids, branch `crew/T-1-say-hello-crew`, merge `ed82dbd` and QA verdict/checks intact,
  and the agent names still resolved — state was rebuilt from persisted storage and live
  sessions. (Event version counter restarts at low numbers after a fresh process, as
  expected; the panel re-renders from the snapshot.)
- **Repeated merge.** Prompting the coordinator to call `crew_merge({ taskID: "T-1" })` again
  returned `cannot merge T-1: already merged/done — QA passed.`; `git log` was unchanged
  (still `afaa2e6` on top; no duplicate merge).
- **Live process after fix.** Following the observer fix (commit `3c78673`) the same plugin
  ran for the rest of the pass while the host created and disposed per-location plugin
  instances repeatedly; the snapshot kept advancing (`v 6` → `v 832`) across worker prompts,
  forms, escalations, merges, QA verdicts and native-subagent events, and panel frames showed
  current versions each time.

**Automated coverage.**

- `hydrate stalls active tasks whose session or worktree is missing and wakes the coordinator
  once with the full list`; `hydrate leaves healthy active tasks, researchers and terminal
  tasks untouched`; `crew_retry works for a stalled task with a missing worker session`.
- `hydrate rebuilds Needs you, pending asks and the report from live permissions, forms and
  messages` — pending escalation survival is reconstructed at hydration; a restart *with a
  pending escalation* was not repeated live.
- `a replayed event id changes nothing and adds no duplicate feed entries or agents`; `the
  observer resubscribes when the host event stream closes and keeps reducing later events`;
  `one failing event is logged and does not kill the observer`.
- `a failing storage write keeps in-memory state, surfaces persistError in the snapshot and
  leaves the stored record at its previous state; the next successful persist clears it`;
  `the observer retries a failed persist after storage recovers, clears persistError and
  publishes the recovery`.
- Deleted worker → `stalled` with Retry/Abandon in the drawer: covered by the hydrate/reconcile
  tests and `drawerModel adds retry/abandon for a failed or stalled crew task only`; not
  re-run live in this pass (the live pass kept its workers).

### 10. Panel width — PASS (live at default; layout range automated)

**Requirement.** At `props.width` 340–420 px the layout stays readable with no clipped primary
controls.

**Observed.** The Crew panel is registered with `width: 380` in `gui/init.ts` (`AddPanel({
id: "mission", title: "Crew", width: 380 })`, inside the 340–420 px range) and rendered at
that width throughout the live pass (`accept-2.png` … `accept-17.png`). The header (title,
Live dot, `…` menu, `vN`), tabs, Needs-you card with its buttons, summary strip, filter chips
(wrapping), search field, agent rows (presence and activity wrap/clamp) and the five-column
pipeline strip were all fully visible with no clipped primary controls at that width, and in
the real window with Windows display scaling applied.

**Automated coverage.** Selector/layout tests cover row wrapping and truncation
(`oneLine`, feed caps, timeline layout); no live resizing below 380 px was performed in this
pass.

### 11. Models — PASS (live + automated)

**Requirement.** `crew_model({ role: "all", model: "X" })` in chat makes the next dispatch use
X (shown in the drawer and `crew_status`); an invalid model returns an error listing matches;
a `crew.json` `model` / `roles.*.model` applies without chat; the panel Models popover changes
it for the session.

**Observed live.**

- Invalid model: coordinator called `crew_model({ role: "developer", model:
  "not/a-real-model-xyz" })` → `unknown model "not/a-real-model-xyz": not in the model catalog
  (61 models).` (no close matches exist for that string). A malformed `deepseek-v4.1-flas`
  (no provider) → `invalid model "deepseek-v4.1-flas": expected "providerID/modelID"`.
- Valid override: `crew_model({ role: "developer", model: "opencode-go/kimi-k3.2-flash" })` →
  `Model override set for developer: opencode-go/kimi-k3.2-flash`.
- `crew_status` afterwards printed the Models table live:

  ```text
  Models:
  - researcher: coordinator's model (inherited)
  - developer: opencode-go/kimi-k3.2-flash (from session)
  - reviewer: coordinator's model (inherited)
  - qa: coordinator's model (inherited)
  ```

- Panel Models card: the `…` menu opened the **MODELS** card over Overview (`accept-17.png`)
  showing each role as a select with its current effective value and source; `developer`
  showed `opencode-go/kimi-k3.2-flash` with **from session** on the right; the others showed
  `inherit (project / coordinator model)` with `inherited`. The chat transcript beside it
  shows the same `crew_model` calls and `crew_status` output.
- `crew.json` `model` / `roles.*.model` without chat and the panel select actually changing a
  model are covered by automated tests (the live fixture's `crew.json` set commands/browser
  only); the session override's effect from the next dispatch is tested with fake deps
  (`a project-configured developer model is used when there is no session override`,
  `crew_model all sets a session override … survives a fresh hydrate`).

**Automated coverage.** `validateModel rejects unknown ids and lists close matches`;
`validateModel: matches are capped at 5 and ranked`; `crew_model unknown model fails with close
matches and leaves overrides unchanged`; `crew_model inherit clears one role and falls back
to project or coordinator`; `effectiveModels follows precedence: session > role model >
top-level model > coordinator`; `RPC act set_model validates payload and applies the override
through the engine`.

### 12. Skills — PASS (live smoke check + automated)

**Requirement.** Each role session loads its `crew-*` skill (its `skill` permission allows it;
smoke check in `crew_status` shows all registered); a missing skill file logs a warning and
the role prompt still carries the core rules.

**Observed live.** `crew_status` (run twice in the live coordinator) ended with:

```text
skill: crew-orchestrate ok, crew-research ok, crew-develop ok, crew-review ok, crew-qa-e2e ok
```

All five bundled `skills/<id>/SKILL.md` files were registered through the host skill transform
and reported `ok`; the role sessions were created as the hidden agents (`crew-developer`,
`crew-reviewer`, `crew-researcher`, `crew-qa`) whose permissions include `skill crew-*` allow.
Missing-file behaviour was not triggered live; it is covered automatically.

**Automated coverage.** `loadBundledSkills reads all five bundled SKILL.md files with parsed
frontmatter`; `every bundled SKILL.md keeps name + description frontmatter and stays
advertised`; per-skill content tests (`crew-develop teaches worktree etiquette…`,
`crew-qa-e2e teaches two-layer testing…`, etc.); `skillSmokeCheck reports every registered
skill as ok, or names the missing ones`; `loadBundledSkills on an empty directory reports all
five ids missing`; `registerSkills adds every loaded skill through ctx.skill.transform and
reports missing ids`; `roleAgentDefs returns four hidden subagent definitions with role
prompts`; `developer permissions allow edits only inside the worktree…` / `researcher,
reviewer and QA never edit; QA browser allow follows roles.qa.browser`.

### 13. QA with browser — PASS (live + automated for `browser: false`)

**Requirement.** On a web project the QA agent drives the app in a browser (in-app browser /
Playwright), captures evidence, and passes evidence paths in `checks` with its verdict;
`roles.qa.browser: false` turns the browser allowance off.

**Observed live (T-1).** The fixture's `.opencode/crew.json` had `"browser": true`; `crew_merge`
created QA session `@qa-t-1` (`ses_d459e0705ffezTYz9pKcu1fg42`) with session-scoped browser
allow. The QA agent drove the static page in **Playwright Chromium** and captured:

- `C:\Users\tinaabishegan\AppData\Local\Temp\opencode\crew-qa-T-1\page-wide.png` — 1280×720
  screenshot showing `h1 'Crew Fixture'` and status `ready`;
- `…\page-narrow.png` — 375×667 mobile-width screenshot with the same checks;
- `…\result.json` and the script `…\qa-e2e.mjs`.

Its `crew_verdict` pass listed evidence in `checks` (two command results, file bytes of
`feature.txt`, `git diff` name-only, both screenshots, `result.json`, the script). Snapshot
T-1 QA: `agentOnly: false`, `commands: ["npm test:0", "npm run qa:0"]`, `agentVerdict: "pass"`,
`status: "passed"`.

T-3's QA agent likewise submitted checks with evidence paths and command results (see 5b);
its checks also proved the merged checkout (`t3.txt`, `gate.txt`, two QA commands).

**Automated coverage.** `configured QA commands run sequentially in the merged checkout and
the QA agent starts with results and browser disabled when configured` (passes
`roles.qa.browser: false` to session permissions and asserts the browser allow is absent);
`researcher, reviewer and QA never edit; QA browser allow follows roles.qa.browser` (agent
definitions); `a QA pass verdict is forced to fail when a plugin-run command did not exit 0`;
`a QA fail verdict fails the task and wakes the coordinator with the notes and evidence`;
`a QA session that ends without a verdict fails the task and wakes the coordinator`;
`crew_qa-e2e` skill tests (Playwright rules, never weaken tests). `browser: false` was not
run live in this pass.

### 14. No token/cost anywhere — PASS (live + automated)

**Requirement.** No token counts, cost figures, or usage charts in snapshot, panel, feed, or
timeline.

**Observed live.**

- `snapjson.mjs` dumped the full live snapshot (all agents, tasks, asks, needs, feed, models,
  availableModels) and `Select-String -Pattern '"(token|cost|usage|price)' -CaseSensitive:$false`
  returned **no matches** — no such fields exist in the snapshot.
- Panel screenshots (`accept-2.png` … `accept-17.png`) show no token counts, cost figures or
  usage charts in the Crew panel: Overview rows show role/model/elapsed, Feed lines are
  plain-language events, and the Models card shows model ids/sources only. (The OpenCode
  Desktop chat header's context size and the host's **Quota** popover visible in some frames
  belong to the host application, not to Crew.)
- `crew_status` and `crew_model` output contain model/source lines only.

**Automated coverage.** `drawerModel never exposes token or cost keys`; `feed entries never
carry token or cost fields into the filtered view`; `scripted sequence: tool activity, worker
ask, coordinator need, usage ignored` (state ignores `session.usage.*` events). A source grep
for `token|cost|usage` in `src/` and `gui/` returns only: comments saying no such fields exist
(`gui/theme.ts` "semantic tokens" is a design-token term; `src/crew/deps.ts`,
`src/crew/prompts.ts`, `src/crew/types.ts`, `src/crew/state.ts` comments), the Levenshtein
helper `tokens()` / local `cost` variable in `src/crew/models.ts` (string tokens for model-id
typo matching), and the `session.usage.*` ignore comment in `state.ts`. No runtime
token/cost/usage data is collected, stored, rendered or sent.

---

## Defects found and fixed

Both defects were found during this acceptance pass, fixed test-first, and committed in
`3c78673 add crew_status and keep event observation alive across host reloads`.

1. **`crew_status` was specified (§8.3) but never registered.** The coordinator now has an
   11th tool, `crew_status({ taskID? })`: a read-only compact text snapshot (tasks with stage,
   health, attempt, worker state, review, merge, QA and failure tail; active agents; worker
   asks waiting on the coordinator; Needs you; effective models; bundled-skill smoke check),
   capped at 40 lines with per-section elision and a "State not saved" notice when the last
   persist failed. `src/index.ts` feeds it live skill registration state. Tested in
   `test/crew/status.test.ts` (7 assertions/tests including the 33-task line budget, unknown
   task id, non-coordinator refusal and skill smoke check) and verified live above.
2. **Observer went silent after a task finished mid-run.** The snapshot froze at v402 after
   T-1 completed; later forms, asks and `crew_status` calls produced no updates. Cause: the
   host disposes and re-creates per-location plugin instances during normal operation, and
   the hub tore itself down (stopping its event subscription and deleting the shared hub)
   when its refcount reached zero while the Desktop RPC still pointed at the old hub; the
   observer also died for good if one event threw or the host event stream closed.
   Fix in `src/crew/observe.ts` and `src/index.ts`: the hub is kept for the life of the
   server process; the observer reopens its subscription after a short delay
   (`ObserveOptions.resubscribeMs`, default 1000 ms) when the host stream ends; a malformed
   event is logged (`observer event handling failed for <type>: …`) and dropped instead of
   killing observation; handler exceptions are caught. Tests added in
   `test/crew/idempotency.test.ts`: `the observer resubscribes when the host event stream
   closes and keeps reducing later events`, `one failing event is logged and does not kill
   the observer`. Verified live after reload: event versions advanced continuously for the
   rest of the pass (v6 → v832) and the panel showed current state in every screenshot.

## Final checks

| Check | Result |
|---|---|
| `node .superpowers/sdd/2026-12-27-crew/check.mjs` | `npm test`: **251 tests, 251 pass, 0 fail**; `npm run typecheck` (`tsc --noEmit` for `src/` and `gui/`): clean; final line `check ok: npm test + npm run typecheck` |
| `opencode-desktop --plugin-index` | exit 0, no stdout/stderr on Windows (R7) |
| Token/cost grep in `src/` and `gui/` | only comments, the Levenshtein `tokens()` helper / local `cost` variable in `models.ts`, and the `session.usage.*` ignore comment (see item 14) |
| Snapshot token/cost/usage keys | none |
| Working tree | clean after the acceptance commit(s); acceptance scaffolding lives under `.superpowers/sdd/2026-12-27-crew/` (not tracked) |
| Global config | plugin added for the run; restored with `plugin-off.mjs` |
| Temp sessions | created sessions deleted via `DELETE /api/session/:id` after the run |
| Leftovers | fixture repo keeps its task branches by design; earlier task runs' worktrees under `C:\Users\tinaabishegan\.local\share\opencode\worktree\` and branches from Tasks 16–17 remain and were not force-deleted |

## Deviations from the design spec (summary)

The live-host deviations R1–R8 are recorded in `README.md` and `docs/spike-findings.md`:
process-wide hub on `globalThis` (R1); tools declare `namespace: "crew", codemode: false` (R2);
V2 permission action names (R3); QA browser permission enforced session-scoped (R4); QA browser
surface is Playwright via shell (R5); worktree removal best-effort on Windows (R6); Windows
GUI `--plugin-index` has no stdout so live GUI verification uses the real window, snapshot RPC
and screenshots (R7); `skill.list()` returns `{ location, data }` (R8).

## Addendum — 2026-12-28: Bough panel redesign

The real Overview GUI (`gui/view/*`, `gui/init.ts`) was replaced with the **F — Bough** board
(`docs/ui-concepts/more.html`): 960 pt wide panel (`AddPanel({ width: 960, wide: true })`), a
58 pt header (title, live dot, underline tabs, search and models buttons), a 308 pt left rail
(warm Needs-you card with no timers, Tasks rows with five gate ticks, compact inspector pinned
at the bottom) beside the Bough tree (coordinator hub with pending-decisions badge, curved
branches into two spines, state-coloured/radius beads, nested sub-branches, canvas halos and a
`−` / `+N` collapse chip). Pure logic and geometry live in `gui/lib/bough.ts`; the tree canvas in
`gui/view/BoughTree.ts`, the rail sections in `gui/view/Rail.ts`, the decision card in
`gui/view/NeedsYou.ts`, and the panel root in `gui/view/Overview.ts`. `gui/view/AgentTree.ts`
was removed.

**Automated.** `npm test`: **270 pass, 0 fail** (including 19 Bough tests in
`test/gui/bough.test.ts`: rail/tree widths, tones and radii, node wording and blocked-prefix
stripping, descendant counts, column split / nesting / filtering / collapse, mockup-exact
geometry, branches/spines/sub-branches/halos, empty-tree no-dangling-trunk, short-pane
compression, task progress for every stage and failure, pending-decision label);
`npm run typecheck` (root + gui): clean.

**Live pass (real OpenCode Desktop window, real plugin tab, plugin reloaded from source).**
The Crew tab was opened in the right side region (`Toggle review` / panel picker / titlebar
pill). At 100% zoom the host gave a 1038 × 913 pane (rail 308, tree 730, body 855 after the
58 pt header); the persisted acceptance-run snapshot (13 agents: 10 idle + 3 failed; 3 done
tasks; 0 needs) rendered all six rows and all 13 beads inside the viewport. Exercised live:

- node click → selection halo drawn in canvas + compact inspector in the rail (name,
  `role · State`, what line, Open chat, Stop, details toggle);
- inspector details toggle → full DetailDrawer replaces the tree in the right pane; the X and
  Escape both return to the tree with the selection kept;
- Escape chain: details → selection → search/filter; `ArrowDown` selected the hub and showed
  its halo + inspector; `n`/`N` need cycling kept working;
- `/` and the header search button open the search/filter strip; typing `review` + Enter
  filtered the tree to the four matching agents (two per side, spaced at max gap, hub kept at
  the crown); the `Needs you` filter with no matches showed only the hub and the calm empty
  message; Esc and the × clear the strip;
- hub collapse chip toggled the tree to the hub alone with a `+12` chip and back;
- the header `…` button toggled the Models card in the rail (neutral `from session` label);
- Timeline and Feed tabs rendered at the wide panel size; Overview restored afterwards.

**Synthetic fixture pass (temporary, not committed).** To visually verify states the persisted
snapshot no longer holds, a throwaway snapshot (9 agents: blocked-on-coordinator, blocked-on-
user, two thinking/tool workers, done, idle, and a level-1 child; 3 needs — escalation,
permission, config; 4 tasks — done, building, review_passed, failed(QA); 1 pending ask) was
served for the fixture session through a temporary override that was removed before this
commit. Verified on screen: the warm decision card with its three block kinds (diamond,
title, agentName, detail, primary/quiet/plain buttons, dismiss `×` only for the escalation),
`Crew (3)` tab count, hub badge `◆ 1 decision waiting`, brass blocked beads with dot ring and
stripped question / approval lines, steel working beads with dot ring and activity line,
sage done beads with check badge, dim idle beads, curved sub-branch to the nested child, task
ticks in done / active / ready / failed colours and glyphs, and the inspector showing the
stripped what line.

**Bugs found and fixed during live verification.**

- The working-bead pulse used `loop: "blink:3.4s:0.1"`; the host parser rejected `"3.4s"`
  (`is not a number`) and the panel hit the render error boundary the moment any agent was
  working/tool. Fixed to `loop: "blink:3.4:0.1"`.
- The trunk was drawn even with no visible branches (hub collapsed or empty filter result),
  leaving a dangling stem. Now only drawn when a spine has beads; covered by a test.
- The search strip reserved 41 pt in the tree geometry but renders 55 pt; corrected so the
  canvas fits the viewport with the strip open.
- Blocked detail lines did not strip the engine's `Waiting on coordinator:` / `Asking you:`
  prefixes; extended the prefix list and added tests. The inspector's what line now uses the
  stripped detail.
- Active filter chips and the Models `from session` label used the host teal accent; moved to
  BOUGH graphite (`selectedHalo` outline, neutral text) so brass/sage/steel stay meaningful.
- The active tab's host `selected` fill was replaced by the underline-only mockup treatment
  (the accessible label carries `, selected`).

**Known limits of this pass.** No need or blocked agent was produced live in this pass (the
persisted snapshot is historical); those visuals were checked with the synthetic fixture
above and by unit tests, not by a new live `/ship` run. The panel geometry at widths narrower
than the 1038 px pane was not exercised live (covered by layout tests: 308 pt rail ≥ 860,
proportional rail below; tree 652 at the 960 spec; short panes compress then scroll).

### 2026-12-28: Release 1.0.0 and GitHub install

Crew is packaged as `opencode-crew@1.0.0` (`package.json` and `gui/plugin.toml`), with MIT
`LICENSE`, repository/homepage/bugs metadata and `@opencode/plugin: ^2.6.7`. The README install
section now documents the package install, and a `Publishing a release` section records the npm
steps. `npm test` + `npm run typecheck` pass (270 tests, 0 failures); `npm pack --dry-run`
lists 50 files (144 kB tarball: `src/`, `skills/`, `gui/`, LICENSE, README).

The source is public at `https://github.com/tinaabishegan/opencode-crew` (commit `4a41d27`,
`main`). The npm registry password/login was not available in this pass, so the package was not
published to npm (the name `opencode-crew` is unclaimed there). Instead the global
`~/.config/opencode/opencode.json` entry was switched from the local checkout path to
`github:tinaabishegan/opencode-crew#main` via `opencode plugin add`.

**Verified live.** `opencode plugin list` shows one `crew` entry, source
`github:tinaabishegan/opencode-crew#main` at `4a41d27` (no local duplicate). The running host
service reports `crew` active from package target `github:tinaabishegan/opencode-crew#main`,
version `4a41d27`, with `server`, `rpc` and `gui` features, and `/api/plugin/gui?id=crew`
resolves its GUI manifest to the npm cache copy (`...\node_modules\opencode-crew\gui\plugin.toml`,
version `1.0.0`). The real Desktop window reloaded the Bough panel from that package copy with
no consent dialog left open: Overview header, rail and tree rendered with the coordinator node.

### 2026-12-28: Release 1.1.0 — deep skills, DevOps role, swarm support

Crew is packaged as `opencode-crew@1.1.0` (`package.json`, `package-lock.json` root and
`packages[""]`, `gui/plugin.toml`).

**DevOps role.** A fifth hidden agent `crew-devops` (`mode: "subagent"`, colour `#f59e0b`,
`server` icon) handles CI/CD workflows, Docker/Compose, Kubernetes/Helm, Terraform/OpenTofu,
release/deployment configs and observability. Config adds `roles.devops: { agent:
"crew-devops", model: null, maxParallel: 2 }`. DevOps workers get their own branch and
worktree and flow through the unchanged review -> merge -> QA gates. `crew_dispatch` enforces
`roles.developer.maxParallel` for developers and `roles.devops.maxParallel` for devops
independently, and file-claim overlap is checked across both worktree roles. `crew_retry`
preserves the role/agent/model on a fresh worktree. Permissions add a devops local-validation
allow-list (`docker build`, `docker compose config`/`build`, `actionlint`, `shellcheck`,
`hadolint`, `yamllint`, `terraform fmt -check`/`validate`, `tofu validate`, `helm
lint`/`template`, `kubectl --dry-run=client`, read-only `gh ... view|list`); deploy/apply/
remote/install commands stay `ask`; `git push` stays denied. The GUI model picker and role
badges include `devops` (pure `gui/lib/roles.ts` mapping, delegated from `gui/theme.ts`).

**Swarm support.** Developer and devops permission sets use `subagent * deny` followed by
allows for the built-in `explore` and `general` subagents (last match wins). Researchers,
reviewers and QA keep subagent denied. `docs/spike-findings.md` R10 records the live probe:
a custom `mode: "subagent"` agent spawned `explore` and `general` through the native subagent
tool, with `experimental.subagent_depth` default 2 allowing one nested level.

**Seven deep skills.** `crew-orchestrate`, `crew-verify` (new shared verification playbook),
`crew-research`, `crew-develop`, `crew-devops` (new), `crew-review`, `crew-qa-e2e`. Each
`SKILL.md` is a focused playbook with frontmatter descriptions starting "Use when", and heavy
detail lives in linked `references/*.md` loaded on demand. Content covers the verification
pyramid and gate discovery, lint rules without suppression, type checks, test authoring and
integrity auditing, Playwright/browser QA, layered review with severity, CI/CD and
container/infrastructure validation, pipeline supply-chain security, coordinator briefs and
escalation/retry tables, swarm protocol (Frame -> Fan-out -> Aggregate -> Report), and
read-only research with git archaeology. `test/crew/skills.test.ts` pins the seven ids in
order, "Use when" descriptions, required coverage terms, linked reference existence/links,
per-skill minimum sizes, no duplicated sentences, and the smoke check. Baseline and
post-write pressure probes are recorded in `docs/skills-evals/2026-12-28-baseline.md` and
`2026-12-28-post.md`.

**Verification.** `npm test` passes (283 tests, 0 failures) and `npm run typecheck` is clean.
Committed as `5edb1e6 add deep skill playbooks, devops role and swarm support` on `main`
(pushed to GitHub; includes the earlier `5bac363` devops engine/config/permissions and
`c66e5c9` panel/model-picker commits).

**Verified live.** `opencode plugin list` shows `crew` from
`github:tinaabishegan/opencode-crew#main` (the CLI listing shows `5edb1e6`; the feature
commit is `5edb1e6` and the final docs/eval commit is `53b7efe`). After `opencode plugin
update 'github:tinaabishegan/opencode-crew#main'`, the running host service (`/api/plugin`)
reports `crew` active from package target `github:tinaabishegan/opencode-crew#main` at
version `53b7efe4af87bea80e9b5dbf600f7abd4ec1a9e6` with `server`, `rpc` and `gui` features;
`/api/plugin/gui?id=crew` resolves its manifest to the cache copy
`...\node_modules\opencode-crew\gui\plugin.toml` (version `1.1.0`), whose skills directory
contains all seven skill folders. The host's live skill catalog reloaded with the new
descriptions (including `crew-verify` and `crew-devops`). A fresh `/ship` run with a live
DevOps task was not part of this pass; role routing, permissions and gates are covered by the
283 tests.

**Still open.** npm publish of `opencode-crew` remains blocked on npm login/account; GitHub is
the working distribution path.

### 2026-12-28: Release 1.2.0 — visible Crew primary agent

Crew is packaged as `opencode-crew@1.2.0` (`package.json`, `package-lock.json` root and
`packages[""]`, `gui/plugin.toml`).

**What it adds.** A sixth registered agent, `crew` (name **Crew**), is a visible primary agent
in the agent picker alongside Build and Plan. Selecting it and typing a normal request runs the
Crew coordinator workflow without `/ship`; pure questions may be answered directly. Its system
prompt starts with `You are the Crew coordinator.`, loads `@crew-orchestrate` and
`@crew-verify`, and carries the same numbered loop as `/ship` (shared helper keeps them in
sync). Its permissions are a `* ask` base with allows for `crew_update`, `crew_model`,
`crew_decide`, `crew_escalate`, `crew_dispatch`, `crew_status`, `crew_review`, `crew_merge`,
`crew_retry`, `crew_abandon`, `skill crew-*`, read/glob/grep, webfetch/websearch, `question`
and read-only git shell commands; then denies for edit (`**`), `git push`/`git push *` and
subagents (`*`). The coordinator therefore cannot edit files or spawn raw subagents; all work
goes through Crew workers. Ownership detection recognises role agents (hidden + `@crew-`) and
the coordinator (`COORDINATOR_MARKER` prefix), so a user-defined agent with id `crew` is
preserved while a Crew-owned one refreshes on reload. `/ship` is unchanged.

**Verification.** `npm test` passes (286 tests, 0 failures) and `npm run typecheck` is clean.
Added tests cover the coordinator prompt (marker, skills, full loop, direct-answer and no-edit
rules), `coordinatorAgentDef()` shape and permissions, registration alongside the five hidden
roles, preserving a user-defined `crew` agent, and refreshing a Crew-owned coordinator. Spec
and plan: `docs/superpowers/specs/2026-12-28-crew-agent-design.md`,
`docs/superpowers/plans/2026-12-28-crew-agent.md`. Committed as
`60092f8 add visible Crew primary agent for coordinator workflow` on `main`.

**Verified live.** After `opencode plugin update 'github:tinaabishegan/opencode-crew#main'`,
the running host reports `crew` active from `github:tinaabishegan/opencode-crew#main` at
`60092f878d33b35804cdd7e29da1097499b6f023` with server, rpc and gui features; the GUI manifest
resolves to the cache copy with `plugin.toml` version `1.2.0`. The host agent list (`/api/agent`)
contains 13 agents including `crew`: name `Crew`, mode `primary`, hidden `false`, colour
`#06b6d4`, the coordinator system prompt, all ten coordinator `crew_*` tool allows, and the
expected denies (`edit **`, `shell git push`, `shell git push *`, `subagent *`, plus the host's
trailing `browser *` and `skill browser` rules). The other five hidden Crew roles remain
registered. A live session using the Crew agent to run a full task was not part of this pass;
the prompt and permissions are verified by the live agent list and the tests.

### 2026-12-28: Release 1.2.1 — fix Crew coordinator stopping before dispatch

Crew is packaged as `opencode-crew@1.2.1`.

**Incident.** In session `ses_d4815c8c4ffdRO9s3FrvaEcaVr` (agent `crew`, repo
`D:\workbase\saas\people-ops-recruiting`) the coordinator moved the session to the repo, read
`.git/info/exclude`, then repeatedly ended turns with no visible output; the host sent "Your
previous response had no visible output" nudges and the assistant only produced text such as
"I'm continuing now — creating the Crew config…" without dispatching.

**Root cause.** The Crew agent's permissions denied all edits (`edit ** deny`) with no allowed
paths, so the live prompt tool list (from `/api/experimental/session/<id>/context/usage`) had
20 tools including `crew_*`, `read`, `shell`, `execute` but **no `edit` or `write` tool**.
The coordinator reasoning in the session (`msg_2bb214dc…`, `msg_2bb22820…`) planned to create
`.opencode/crew.json` and append `.opencode/` to `.git/info/exclude` using `write`/`edit`;
those responses came back `finish=stop` with empty content (output 250) and looped through the
synthetic nudges. The read-only agent could not perform the config edit it needed for Crew
setup.

**Fix.** `coordinatorAgentDef(coordinatorRoot)` now adds two edit allows after the generic
`edit ** deny` (last match wins): `<root>/.opencode/**` and `<root>/.git/info/exclude`.
`registerRoles` passes `ctx.location.directory` as `coordinatorRoot`; source and all other
project paths stay denied, and the coordinator prompt and `crew-orchestrate` skill now state
that only `.opencode/crew.json` and `.git/info/exclude` may be edited directly. Once any edit
path is allowed, the host exposes `edit`/`write` (and denied paths return permission errors
instead of the model trying to call a missing tool). Tests pin the config-only allows, the
deny-before-allow ordering, and that `D:/repo/src/**` stays denied.

**Verification.** `npm test` passes (286 tests, 0 failures) and `npm run typecheck` is clean.
After `opencode plugin update 'github:tinaabishegan/opencode-crew#main'`, live checks:
`/api/agent?location[directory]=D:\workbase\saas\people-ops-recruiting` shows `crew` with edit
rules `deny **; allow D:/workbase/saas/people-ops-recruiting/.opencode/**; allow
D:/workbase/saas/people-ops-recruiting/.git/info/exclude`, and the existing session's live
prompt tool list now includes `edit` and `write` alongside the `crew_*` tools. Committed as
`ef11ed5 allow Crew coordinator to edit its own config so write tools stay available`.
Existing long-running sessions may still carry the earlier repeated nudge history; a fresh
message (or new session) now has the tools the coordinator was asking for.

### 2026-12-28: Release 1.3.0 - task plan panel, quieter updates and richer agent tree

Crew is packaged as `opencode-crew@1.3.0`.

**Review of live session `ses_d4815c8c4ffdRO9s3FrvaEcaVr`.** The session finished
12/12 tasks, yet the panel hid the story:

- the rail's Tasks list showed only a truncated title and five gate ticks — no
  plan heading, no queued/future tasks, no progress percent and no status detail;
- every worker, reviewer and QA node was labelled with its session slug
  (`@stage-0-task-1-scaffold-app-env`, `@review-t-1`, `@qa-t-1`) and said nothing
  about its goal or progress;
- the 200-entry feed was mostly noise: 103 `status` lines (`started working`,
  `Finished working`), 62 `report` snippets and 13 `update`s, with 148 entries
  from the coordinator alone (mostly chat narration after permissions and small
  steps);
- finished agents could carry a stale `presence` note (T-9 reviewer, T-5 QA) and
  report excerpts could start mid-word (`Finished: ects install with…`,
  `Finished: n worktree…`);
- old attempts (T-4 worker/reviewer twice, T-10 reviewer twice) stay in the
  agent tree as historical sessions.

**Server changes.** `TaskStage` gained `queued`. New `crew_plan({ heading, tasks })`
stores a one-sentence `planHeading` and creates queued tasks (title, brief,
role, files); calling it again replaces only still-queued tasks and numbering
continues after the highest id. `crew_dispatch({ taskID })` starts a planned task
with its stored title/brief/role/files (unplanned `title` + `brief` still works).
The coordinator prompt/skill plan first with `crew_plan` and narrate only at real
milestones; the presence rule and all role skills now ask for `crew_update` only
when the picture meaningfully changes. The reducer no longer feeds automatic
execution start/finish status lines or coordinator narration reports (worker
reports, dispatch, gates, presence updates and failures remain); report
buffers and hydrated reports trim at a word boundary (`tailReportText`).
Dispatch/QA feed lines are shorter and name tasks by id + title. The coordinator
agent's allow list includes `crew_plan`, and tool activity describes it.

**Panel changes.** The rail's task panel now leads with the heading sentence,
the live milestone headline (`T-4 review round 1 started.`), an overall progress
bar with done/total and percent, then vertical checklist rows: check / spinner /
hollow circle / failure icon, wrapped title, percent and mini bar, status text
(`queued`, `building`, `review running (round 1)`, `review passed — ready to
merge`, `QA running`, `done + QA passed`, `failed`, `stalled`) and a secondary
line with active-agent activity, stall/failure reason or merge commit. Agent
labels use role names + task ids (`reviewer · T-4`) in the tree, inspector,
drawer, feed, timeline and Needs you cards (raw slugs are replaced in need
titles). Each tree node shows role + task, goal (task title), now (fresh
presence, tool activity, final report or task stage) and a mini progress bar +
percent; the coordinator hub shows the plan heading, its activity and overall
progress. Working beads pulse with an orbiting dot, blocked badges pulse and
the plan live dot blinks; all loops respect reduced motion. Label space was
widened by moving the spines inward (edge 13% clamped 46-96) and spacing
128-172. Geometry, label, progress, headline and running-state helpers are pure
and covered by Node tests.

**Verification.** `npm test` passes (303 tests, 0 failures) and `npm run
typecheck` is clean. New tests cover `crew_plan`, planned dispatch, replanning,
abandoning queued tasks, report trimming, role labels, task percents/statuses/
details, headlines, summaries and agent goal/doing/progress on finished,
stale-presence and legacy truncated data. The new GUI helpers were also run
against the live snapshot JSON: 12 tasks summarized as `All 12 tasks done.` with
`done + QA passed` and `merged <sha>` details, role-labelled nodes and readable
fallback for old mid-word reports. Desktop GUI reload was not restarted in this
pass; the panel is verified by typecheck, unit tests and snapshot-level helper
output.

### 2026-12-28: Release 1.4.0 - chronological Overview with time and overall progress

Crew is packaged as `opencode-crew@1.4.0`.

**Why.** On the finished 12-task session the Overview tree still grouped every
worker, reviewer and QA session by role onto two curved spines, so all 37
agents appeared at once with no order or elapsed time: it read as a static org
chart rather than a story of 12 tasks that ran one after another in phases.

**Panel changes.** The Overview's tree pane is now a chronological timeline
(`gui/view/Chronology.ts`, pure model in `gui/lib/chronology.ts`). Tasks are
chapters ordered by when they were planned and ran (`time.createdAt`, then
T-number), stacked top to bottom. Each chapter is one task: its id, title,
status, start clock and duration; beneath it, its lifecycle phases lay out left
to right - worker (developer/devops/researcher) -> reviewer -> QA - each as a
role-coloured card with the agent's live line, state glyph, helper count and
click-to-inspect. A left progress spine carries one bead per task (percent and
start clock, done/active/queued/failed tone), with a fill and playhead tied to
overall plan progress, so vertical position is time and spine height is
progress. The sticky header shows the coordinator hub, plan heading, live
headline, done/total and percent, plus a start clock -> overall progress bar ->
end clock timeline with total span and duration. Nodes from the original
Bough tree remain available in the codebase, but the Overview now presents
time as the third dimension. The idle-agent `now` line fix (`8d18f02`) is
included.

**Server changes.** Hydration now carries each session's `time.created` /
`time.updated` into the agent's `time.createdAt` / `time.updatedAt`, and live
`session.created` events record creation time from either top-level fields or
the nested `time` block, so the timeline can order agents by when they
actually started.

**Verification.** `npm test` passes (312 tests, 0 failures) and `npm run
typecheck` is clean. New tests cover chronological task ordering, chapter
phase mapping and states, phase agent selection, timeline span, layout
geometry, duration/clock formatting, and agent creation-time hydration and
live-event capture. The live host loads the new plugin and the legacy session
snapshot exposes creation timestamps for all 37 agents and 12 tasks.

### 2026-12-28: Release 1.5.0 - bead-string timeline for a selected agent

Crew is packaged as `opencode-crew@1.5.0`.

**Why.** Clicking a phase card (for example the developer in a chapter) only
showed its current status and the raw feed. The reader asked for a timeline
summary of what that agent actually did, drawn as a string of beads.

**Step derivation.** New pure module `src/crew/steps.ts` turns an agent
session's messages into compact `AgentStep` beads: adjacent reads, edits and
searches fold into one bead with a file/pattern list; each shell command, web
lookup, delegation, presence update and the final report sentence get their
own bead; failures are flagged. Long sessions keep the first five and last
eight beads with a middle `+N more steps` bead. A new `crew.steps` RPC returns
these steps for any agent session (live or hydrated from history), with the
root runtime closing over `deps.sessions.messages`.

**Panel.** `gui/lib/beads.ts` wraps steps with a start bead (`developer started
· T-2`) and an end bead (`Finished` / `Failed`, left open while working),
clocks and `+m ss` offsets, and a summary (`6 steps · 5m 37s`). `gui/view/Beads.ts`
draws the cord, beads and labels vertically for the rail inspector and full
detail drawer, and horizontally as a strip inside the selected Overview chapter
(click a phase card and that chapter expands with the agent's bead timeline).
The rail inspector shows the first five beads; Details shows the full strand.
The GUI fetches `crew.steps` when an agent is selected and refreshes active
agents as their snapshot stamp moves, throttled to 1.5 s.

**Verification.** `npm test` passes (321 tests, 0 failures) and `npm run
typecheck` is clean. New tests cover step classification/grouping/compaction,
failed tools, missing steps, bead start/end/offset/summary math, chapter layout
expansion, and `roots.steps` from messages. The live host returns beads for
the T-2 developer of the legacy session through the new RPC.

### 2026-12-28: Release 1.6.0 - narrative bead timeline for a selected agent

Crew is packaged as `opencode-crew@1.6.0`.

**Why.** The 1.5.0 timeline showed raw tool steps (file paths, shell commands,
`+N more steps` placeholders), which read like a debug log rather than a human
summary. The reader asked for short commentary in the style of Claude Code /
Codex reasoning: what the agent was trying to do, as beads along a string.

**Narrative derivation.** `MessageRecord` now captures assistant `reasoning`
parts from `session.context` alongside text and tools. `src/crew/steps.ts`
turns each session into at most ten commentary beats: leading inspection is
summarized once (`Reviewed the plan and project setup`), reasoning supplies
clean thought lines for inspection and verification moments, file edits
collapse into semantic groups (`Wrote tests`, `Updated the database code,
auth helpers and migrations`), fixes after a failed test merge into one edit
beat and all later verifications merge into one closing milestone (`Verified
tests, typecheck and build`), and human `crew_update` notes are cleaned of
branches/commit hashes and packed into full clauses without dangling
ellipses. Raw commands, paths, failed probes and meta tools never reach a
label; reasoning is kept only as hover detail on thought beats. Long sessions
are thinned by keeping notes, verification and edits first — there is no
`+N more steps` pseudo-bead.

**Panel.** The horizontal strip was replaced with a full-width vertical
bead strand inside the expanded Overview chapter, so every moment is readable
in place; its row height is computed from the strand length. The rail
inspector and Details drawer render the same strand with every moment shown
(no folding), a clock per bead, and `N moments · duration` summary. The start
and end beads remain, and an empty run says `No narration recorded for this
run yet.`

**Verification.** `npm test` passes (324 tests, 0 failures) and `npm run
typecheck` is clean. Tests cover reasoning extraction from session context,
narrative labels with no raw commands/paths/ellipses, noisy-thought fallback,
edit/verify merging, note clause packing, long-session thinning without an
overflow placeholder, timeline math with `moments`, chapter layout reserve,
and `roots.steps` on narrative messages. Live verification calls the new
`crew.steps` RPC on the T-2 developer, reviewer and QA of the legacy session
to confirm reasoning commentary is returned by the running host.

### 2026-12-28: Release 1.7.0 - bold full-color Overview board and text audit

Crew is packaged as `opencode-crew@1.7.0`.

**Problem.** A text audit of the Overview board found repeated wording and
thin grey outlined cards everywhere: the task rail repeated the chapter title,
T-id, status, percent and merge hash; done rows stamped `done + QA passed`,
`merged <hash>` and `work complete / review passed / QA passed` over and
over; the seed header repeated `All 12 tasks done.` beside a `100% 12/12`
block; the panel bar repeated the session title; and every surface used the
same graphite outline.

**Redesign.** `gui/lib/palette.ts` now carries a saturated board palette and
pure helpers (`roleBlockFill`, `roleAccent`, `stateAccent`) exposed through
`gui/theme.ts`. Each chapter draws worker, reviewer and QA as solid role-color
cards with white icons, check stamps and connectors; active and failed cards
show the live line, done cards keep only their role, icon and check. The
chapter header keeps the id, title, duration and a colored status pill only
while a task is not done; gutter beads carry the state color, start clock and
percent only below 100. The header progress block is a solid state block, the
overall timeline is a segmented state bar, the duplicate `All N tasks done.`
line is dropped once the plan is complete, and the panel bar is a compact Crew
brand with the title living in the board hero. Task rail cards use tinted solid
surfaces and badges by state, display titles stripped of the plan's
`Stage 0 Task N:` prefix, and show QA and merge only as glyphs plus the short
hash on hover. Inspector, expanded bead strand, Details drawer and Models card
all share the same board palette, bright role accents and normal-case section
labels; the warm `Needs you` decision card stays gold.

**Verification.** `npm test` passes (327 tests, 0 failures) and `npm run
typecheck` is clean. New tests cover display titles without plan prefixes,
distinct full-color role blocks and bright accents, and high-contrast state
inks. Live verification restarts the host service and Desktop plugin cache,
then calls the RPC and opens the Overview board.
