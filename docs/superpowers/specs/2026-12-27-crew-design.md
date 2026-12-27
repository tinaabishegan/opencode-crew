# Crew — Mission Control for OpenCode agents (design)

Date: 2026-12-27
Status: approved by human with feedback (this revision); build plan next
Home: `D:\workbase\plugin` (package `opencode-crew`, plugin id `crew`)

## 1. Intent

You talk to one OpenCode agent (the coordinator). It delegates to subagents. Today the only
way to know what those subagents are doing is to read interleaved traces.

Crew gives you two things:

1. **The five-second answer.** A live desktop panel — **Mission Control** — that always
   shows, in plain words: which agents are active, what each is doing right now, and which
   are **blocked** (waiting on the coordinator or escalated to you). "Five seconds" is a
   property of the *panel* — how fast a human gets the picture — never a reporting cadence
   imposed on agents. Clicking an agent opens its detail without hiding the rest of the
   picture.
2. **A repeatable way to run multi-agent work** — the **Crew workflow**. Roles (researcher,
   developer, reviewer, QA) are real OpenCode agents with their own skills. Each developer
   works in its own git worktree. A reviewer must pass a task before it can be merged;
   merge is a gated step; QA (with browser / end-to-end testing) runs on the merged result.
   The workflow is configured per project, and models are selectable per role from chat.

**Who answers an agent's needs:** a subagent asks the **coordinator** first; the
coordinator answers, or escalates to you when it really needs a human decision. Only
escalations, the coordinator's own blockers, and config errors land in **Needs you**.

The panel works with *any* subagents OpenCode creates (native `task` subagents too). The
workflow is opt-in, started with `/ship <task>` or by asking the coordinator to use Crew tools.

## 2. Goals

- **G1** In one glance (≤ 5 s) the panel answers: who is active, what each is doing, who
  is blocked (and on whom). "Needs you" is always pinned at the top and never hidden
  behind a tab. Agents are never asked to report on a timer.
- **G2** The panel is a hierarchy: coordinator (the session you are in) at the top, its
  subagents under it, their subagents under them. Native subagents and Crew-dispatched
  workers both appear.
- **G3** Every agent has a plain-language activity line that updates as it works
  ("Running `pytest -q tests/auth`", "Reading `src/auth/session.ts`", "Waiting for the
  coordinator's approval to run `git push`", "Review passed — ready to merge"). No raw
  JSON, no tool ids. Automatic from events; agents add a short **presence line** at
  milestones when they can (`crew_update`), never on a schedule.
- **G4** Blocked work is actionable: permissions escalated to the human can be
  allowed/denied inline; everything else has an "Open" jump to the agent's chat.
- **G5** Selecting an agent expands its details **in place**: the tree stays visible
  (compressed), the detail drawer opens, clicking the same agent again (or Esc) closes it.
  Selecting never collapses ancestors or siblings.
- **G6** Crew workflow: roles as OpenCode agents, one worktree per developer task,
  review-before-merge enforced by a tool-level gate, merge performed by the plugin, QA
  after merge. Per-project config in `.opencode/crew.json` with sane defaults.
- **G7** The coordinator learns about worker results, questions and failures automatically
  (wake-up message) and the panel reflects the same state at the same time.
- **G8** Rich but quiet visual design: it uses the app's theme tokens, reads well at
  ~360 px, and costs nothing when nothing is happening.
- **G9** **Escalation ladder**: worker → coordinator → human. Subagents are as autonomous
  as possible; the coordinator is the router; the human sees only what truly needs them.
- **G10** **Role skills**: each role ships a bundled `SKILL.md` (research, develop, review,
  QA/E2E with browser use and Playwright) and loads it for its work.
- **G11** **Models per role**, settable in `.opencode/crew.json` or by saying so in chat
  (e.g. "run every crew agent on provider/model"); visible in the panel.
- **G12** **Recoverable**: every failure has a defined, automatic or one-step recovery;
  state survives app restarts and plugin reloads; nothing requires starting over.
- **G13** No token or cost tracking, budgets, or token-saving constraints anywhere.

## 3. Non-goals (v1)

- No TUI panel. The server part is UI-agnostic so a TUI view can be added later.
- No shared message board between workers (OpenCode has none; workers report to the
  coordinator, and the panel shows each worker's own stream).
- No automatic task decomposition by the plugin. The coordinator plans; the plugin
  provides roles, worktrees, gates, and the picture.
- No token/cost tracking, budgets, or usage charts.
- No editor for agent prompts or permission rules beyond `crew.json` fields (models,
  commands, limits, instructions).
- No cross-project fleet view: the panel scopes to the crew root of the session it is
  opened in. (The server state is keyed per root session, so a fleet view is a later UI
  over the same data.)
- No graph/replay view like Antigravity's mention graph. The live **Timeline** tab is the
  second visualization; replay is later if wanted.

## 4. Anti-goals (fail conditions)

- The panel becomes another trace log (walls of raw tool payloads, streamed tokens).
- An agent is asked to post status on a timer, or is penalized for a long silent stretch.
- A worker's permission ask or question lands on the human before the coordinator has had
  the chance to answer it.
- Clicking an agent navigates away or collapses the tree so you lose the overview.
- A blocked agent is not visible without scrolling or switching tabs.
- The workflow gate can be bypassed by calling `crew_merge` before review passed.
- The plugin interferes with normal sessions that do not use Crew: no extra prompts, no
  changed permissions, no stray files in the repo.
- Worker outputs land in the main checkout unreviewed.
- A failure (crash, conflict, QA red, restart) leaves a task stuck with no way forward.

## 5. What exists today (grounding facts)

Checked against OpenCode v2.6.7 docs, the desktop plugin API reference (contract 1.23) and
the server OpenAPI schema on 2026-12-27.

**OpenCode plugin parts** (`@opencode/plugin` 2.x):

- **Server part** (`./`): runs in the OpenCode server. Registers agents/commands/tools via
  transforms (`ctx.agent.transform`, `ctx.command.transform`, `ctx.tool.transform` with a
  tool `namespace`), subscribes to events (`ctx.event.subscribe({ types, signal })`),
  creates sessions (`ctx.session.create`), sends prompts and synthetic messages
  (`ctx.session.prompt`, `ctx.session.synthetic`), replies to permissions
  (`ctx.permission.reply({ sessionID, requestID, decision: "once" | "always" | "reject" })`),
  creates/answers **forms** (`ctx.session.form.create/list/reply/cancel`) — the structured
  "ask the user" mechanism — registers **skills** (`ctx.skill.transform` with
  `{ id, name, description, path, content }`), hooks tool execution
  (`ctx.tool.hook("execute.before" | "execute.after")`), persists JSON (`ctx.storage`), and
  exposes typed **RPC** (`Rpc.define`, `ctx.rpc.register`) whose events are published on the
  server event stream as `rpc.<id>.<event>`.
- **Skills in OpenCode V2**: a skill is a `SKILL.md` (frontmatter `name`, `description`,
  optional `metadata.opencode/autoinvoke`). At each step the model is shown permitted
  skills (id + name + description) and loads one with the `skill` tool by exact id;
  mentioning `@skill-id` in a prompt loads it too. Permissions: action `skill`, resource =
  skill id (`allow` advertises and loads it; `deny` hides it), set per agent under
  `agents.<id>.permissions`. Skill ids are path-derived; plugin-registered skills take an
  id in `skill.transform`. Discovered sources include `~/.config/opencode/skills`,
  `.opencode/skills/<id>/SKILL.md`, and `skills` entries in `opencode.json`.
- **Desktop GUI part** (`./gui-experimental` → `gui/plugin.toml`, `contract = "1.22"`):
  `AddPanel` adds a tab in a session's side region (`render(view, props)`; `props.sessionId`,
  `props.width`, `props.height`, `props.active`, `props.directory`); `AddCommand` (palette,
  keybind, slash); `AddTitlebarItem`; `AddSlot`; `ui.*` nodes including `ui.tree`,
  `ui.canvas` (GPU 2D shapes, ≤ 2048 ops), `ui.splitPane`, `ui.chart` (line/bar/sparkline),
  `ui.progressBar`, `ui.progressCircle`, `ui.tabs`, `ui.badge`, `ui.pill`, `ui.collapsible`,
  `ui.virtualList`, `ui.table`, `ui.tooltip`; services `Layout` (`OpenPanel`, `TogglePanel`,
  `ResizeSide`, `Focus`), `Tabs.Open`, `Sessions`, `Server.RpcAsync` (needs capability
  `server-rpc`), `Server.OnEvent(prefix)`, `Store.Value/SessionValue`, `Notifications`,
  `Toast`, `Dialog`, `Theme`. Render callbacks are synchronous; async work uses
  `task.spawn` + a signal fired on change, and every frame is wrapped in `view.Memo`.
- The installed desktop app is at `C:\Users\tinaabishegan\AppData\Local\Programs\ai.opencode.desktop`;
  `opencode-desktop --plugin-dir <folder>` runs a local plugin for one launch, and
  `--plugin-index` prints loaded plugins.

**Sessions and subagents**:

- A native subagent is a child session with `parentID`. Child sessions are always created at
  the parent's location, and when a child finishes it posts its last reply to the parent as
  a `<background-result kind="subagent">` message and wakes the parent.
- `session.create` accepts `{ parentID, agent, model, title, metadata, permissions }` **or**
  `{ location: { directory }, agent, model, title, metadata }` — the second form can create a
  session in any directory. `location` is ignored when `parentID` is set.
- **Consequence:** a worker placed in its own worktree cannot be a `parentID` child. Crew
  workers are created with `location` pointing at the worktree and linked by session
  `metadata.crew = { rootID, taskID, role, parentID }`. The panel builds the tree from
  `parentID` ∪ `metadata.crew.parentID`.
- Worktree API: `GET/POST/DELETE /api/worktree` (`Worktree.CreateInput { projectID, from?, branch?, directory?, name? }`).
- `Session.Info` carries `parentID, agent, model, cost, tokens, outcome, time{created,updated,busy,idle}, title, metadata, location`.

**Events useful to the panel** (all carry `data.sessionID` except noted):

| Event | Payload highlights |
|---|---|
| `session.created` | sessionID, parentID?, agent, model, title |
| `session.execution.started / succeeded / failed / interrupted` | sessionID, outcome |
| `session.step.started / ended` | assistantMessageID, agent, model, finish, cost, tokens |
| `session.tool.called` | assistantMessageID, tool call id, `input` |
| `session.tool.progress` | tool call id, `metadata` |
| `session.tool.success / failed` | tool call id, content, error |
| `session.text.started/delta/ended`, `session.reasoning.*` | assistantMessageID, ordinal (for "thinking" / "writing") |
| `session.usage.updated` | cost, tokens |
| `permission.asked` | id, sessionID, action, resources, source, message |
| `permission.replied` | request id, decision |
| `form.created / replied / cancelled` | form id, sessionID |
| `session.archived / deleted / renamed` | sessionID |

Message records (`GET /api/session/{id}/message`) give tool **names** (`Session.Message.Assistant.Tool.name`)
and the latest assistant text; `session.tool.called` does not carry the tool name directly.
The `tool.execute.before/after` hooks also see the tool name; the builder verifies which
combination reliably maps a running tool call to its name and call id.

## 6. Approaches considered

| | A. Mirror | **B. Crew (chosen)** | C. Flight control |
|---|---|---|---|
| Panel | same | same | same |
| Roles as agents | – | plugin-registered agents | plugin-registered agents |
| Worktree per developer | – | plugin tool creates worktree + session | plugin creates per stage |
| Pipeline driver | none | coordinator calls gated tools | plugin state machine runs stages |
| Review → merge → QA gate | – | tool-level gate + plugin-run merge + QA agent | hard engine gates |
| Risk | does not organize work | coordinator can idle between steps | rigid, big build |

**B was chosen** because the coordinator stays in charge of planning (flexible when a task
does not fit the template) while the plugin owns everything prompts are bad at: worktree
isolation, blocked detection, the review→merge gate, and the live picture. The gate logic
is isolated in one module so option C can be layered on later.

## 7. Product design

### 7.1 Surfaces

| Surface | What | Opens via |
|---|---|---|
| Panel `crew.mission` ("Crew") | Tab in the session side region; default width ~380 px; `wide` false; mobile view "Crew" as a switcher tab | command `crew.mission`, titlebar pill, launcher card in the + panel menu |
| Titlebar pill | `● 3 ⚠ 1` — working count, needs-you count (amber when > 0), pulsing dot while any agent works | `AddTitlebarItem`, opens/toggles the panel |
| Command | `crew.mission`: "Crew: Toggle Mission Control", palette + bind `mod+alt+m`, `requiresSession: true` | palette / keybind |
| Notifications | When a new "needs you" item appears while the window is unfocused: one desktop notification via `Notifications.Notify` (coalesced, max one per 15 s). Toasts for stage changes (review passed, merged, QA passed/failed) while the panel is closed | automatic |

The panel always shows the crew tree of the **root session** of `props.sessionId` (walk
`parentID` / `metadata.crew.rootID` to the top). The panel tab title shows `Crew` plus the
needs-you count when > 0 (`tabTitle`).

### 7.2 Panel layout (Overview tab, wide)

```text
┌ Crew ─────────────────────────────────────────────── ● Live ┐
│ auth refactor          [ Overview ] Timeline   Feed          │
├ ⚠ NEEDS YOU (1) ─── escalated by coordinator ───────────────┤
│ 🔒 coordinator asks: allow @api-tests to run `npm install`? │
│    0:12                         [Allow once] [Deny] [Open]   │
├ 3 working · 1 done · 1 needs you ────────────────────────────┤
│                                                              │
│ ◆ coordinator  build · deepseek-v4.1-flash  ⟳ 1 to decide    │
│ │   "Splitting the fix: tests, session, docs"      thinking  │
│ ├─● @api-tests   developer  ● working           0:42  ▸      │
│ │    "Root cause found; fixing session retry"                │
│ │    Running pytest -q tests/auth (12s)                      │
│ ├─● @docs        developer  ○ done              1:20  ▸      │
│ │    "Wrote docs/auth.md; ready for review"                  │
│ └─● @reviewer    reviewer   ◐ waiting on coordinator  0:05 ▸ │
│      Wants to read .env.local — waiting 0:05                 │
│                                                              │
├ PIPELINE ────────────────────────────────────────────────────┤
│  Plan    Build        Review     Merge      QA               │
│  ✓       [T-3 ●]     [T-2 🔒]   (locked)    —                │
│          [T-4 ●]                                             │
├ ▸ @api-tests ── developer · pytest running ──────── [×] ────┤
│  since 0:42 · crew/T-3-retry        [Open chat ↗] [Stop]     │
│  ┄┄ activity ┄┄                                               │
│   0:41  Root cause found; fixing session retry      (update) │
│   0:38  Editing tests/auth/test_retry.py                     │
│   0:36  Ran `git status` — clean                             │
│   ...                                                        │
│  files: tests/auth/test_retry.py · src/auth/session.ts       │
│  tools/min ▁▂▅▇▅▃▂ (sparkline)                               │
└──────────────────────────────────────────────────────────────┘
```

Rules:

- **Needs you** is its own pinned section above the tree (not a tab). Hidden when empty.
  It holds only what truly reaches the human (section 8.8): items the coordinator
  escalated (a worker permission/question it could not settle, or a decision it asks you
  to make), the coordinator's own pending permission/question, and config errors. Each
  item: icon, agent badge, plain sentence, elapsed, action buttons. Escalated permission
  and coordinator permission items show `Allow once` / `Deny` / `Open`; questions show
  `Open` (or inline choice buttons when the escalation carries options); config errors
  show `Open file`. After an inline action the item disappears immediately (optimistic)
  and the real event confirms.
- **Summary bar**: working / done / needs-you counts (no cost, no tokens).
- **Agent tree**: coordinator card first, then children indented under connector rails
  drawn with `ui.canvas` (lines) or an indent + glyph column; each row is a card with:
  status dot (pulsing ring while working), role badge (colour), name, model short, activity
  line (one line, ellipsized, tooltip has full text), elapsed timer, expand affordance `▸`
  when children exist, child count when collapsed. When an agent has a **presence line**
  (`crew_update`), it is shown as a quoted first line above the automatic activity line
  (`"Root cause found; fixing session retry"`). The coordinator card shows a `⟳ N to
  decide` pill when worker asks are waiting on it. A worker waiting on the coordinator
  shows `◐ waiting on coordinator`; a worker waiting on the human shows `⚠ needs you`.
  Nesting deeper than 4 levels is flattened into a `+N deeper` row that expands on click.
  Collapse state is per node.
- **Pipeline strip**: five columns `Plan · Build · Review · Merge · QA`; each column shows
  task chips (`T-3 ●`). Lock icon on Merge until the task's review verdict is `pass`.
  A stalled task chip shows `⚠` with the reason in the tooltip; a failed one is red.
  Clicking a chip selects that task's worker and opens the detail drawer. When there are
  no crew tasks: one muted line "No crew tasks yet — run /ship <task>".
- **Detail drawer**: opens under the tree in a `ui.splitPane` (vertical, resizable, height
  remembered per session, default 45%). **The tree stays mounted above it and shrinks to
  the remaining height — it is never collapsed or replaced.** Selecting another agent
  swaps the drawer content; clicking the selected agent again, or Esc, or `×` closes it
  and the tree gets the full height back. Contents: header (name, role, model, state,
  elapsed, worktree branch, task id, attempt number), actions (`Open chat ↗` via
  `Tabs.Open`, `Stop` → interrupt via RPC, `Copy id`, `Copy worktree path`; for a failed or
  stalled crew task also `Retry` and `Abandon`), plain-language activity list (last 20
  entries, newest first, each with a timestamp; presence updates marked `(update)`),
  latest report excerpt (last assistant text, ≤ 300 chars, click to expand), files touched
  chips, and a `ui.chart` sparkline of tool calls per minute for this agent. No token or
  cost figures.

### 7.3 Tabs

- **Overview** — everything in 7.2.
- **Timeline** — one swimlane per agent (coordinator first), time runs left → right from
  crew start (first activity of the root session) to now. Bars: thinking (muted), tool
  (role colour), blocked (amber), idle gap. A "now" line. Drawn with `ui.canvas`; pointer
  hover shows a tooltip (agent, tool, duration); clicking a bar selects that agent and
  switches to Overview with the drawer open on it. Auto-fits width to the panel; keeps the
  newest 30 minutes when longer.
- **Feed** — reverse-chronological plain-language entries, newest at top, auto-follow
  toggle; filter chips by agent and kind (status / tool / update / report / gate /
  escalation). Clicking an entry selects its agent. Shows the latest 200 entries.

### 7.4 Plain-language activity

One rule-based function `describeActivity(tool, input, metadata)` with a table for common
tools and graceful fallbacks. No model calls. Examples:

| Signal | Activity line |
|---|---|
| step/thinking, no tool yet | `Thinking…` |
| text streaming | `Writing reply…` |
| `read` / `read_file` {path} | `Reading src/auth/session.ts` |
| `edit` / `write` {path} | `Editing src/auth/session.ts` |
| `bash` / `shell` {command} | `Running pytest -q tests/auth` |
| `grep`/`glob`/`search` | `Searching for "retry"` |
| `webfetch`/`websearch` {url/query} | `Looking up docs.example.com` |
| `task`/subagent spawn | `Delegated to @explore` |
| `todowrite` | `Updating the plan (2/5 done)` |
| `crew_dispatch` | `Dispatched @api-tests (T-3)` |
| `session.tool.progress` metadata has a message | use that message |
| other tool | `<Tool name> …` |
| `session.retry.scheduled` | `Retrying (attempt n)…` |
| execution succeeded, worker | `Finished: <first sentence of last reply>` |
| execution failed | `Failed: <error message, trimmed>` |
| permission pending (worker) | `Waiting for the coordinator's approval to <action>` |
| permission pending (coordinator) | `Waiting for your approval to <action> <resources>` |
| form pending (worker) | `Asking the coordinator: <form title>` |
| form pending (coordinator) | `Asking you: <form title>` |

The same text feeds the tree row, the detail activity list, the Feed tab and the Timeline
tooltip. Activity entries are capped (last 200 per root, last 20 per agent in the drawer).

**Agent-written presence lines (`crew_update`).** Events tell the panel *what an agent is
doing mechanically*; a presence line tells it *what the agent means by it*. Any crew
session may call `crew_update({ note })` with one short plain sentence (≤ 140 chars). The
line becomes the agent's headline (the quoted line on its row and at the top of its
drawer) and a Feed entry of kind `update`.

- **When to call it** (written into every role prompt and the developer/reviewer/QA
  briefs): when you start a task; when you find the cause or change your plan; at a
  meaningful milestone; when you are blocked and on what; when you finish. That's it —
  **never on a timer, never per tool call**.
- **Long stretches are fine.** If an agent is inside one long tool call, the panel shows
  that tool and an elapsed timer (`Running pytest -q tests/auth · 4m 12s`) and nothing
  nags it. There is no heartbeat, no idle warning, and no penalty for silence.
- **No cooperation required.** State, activity lines, timers, blocks and Needs items all
  work without any `crew_update` call; presence lines only add meaning. Missing or repeated
  lines are harmless (identical consecutive notes are ignored).
- The coordinator's own headline is its latest `crew_update`, else its latest assistant
  text snippet, else its derived activity.

### 7.5 States

| State | Meaning | Look |
|---|---|---|
| `idle` | session exists, no run, nothing pending | hollow dot, muted |
| `thinking` | execution running, no tool active | pulsing accent dot + shimmer line |
| `tool` | a tool call is running | pulsing role-colour dot, activity line |
| `blocked` | pending permission or form on this session | amber lock, row highlighted; subtext says who it waits on: `◐ waiting on coordinator` or `⚠ needs you`. Only coordinator or escalated blocks enter Needs you |
| `waiting` | queued/dependent (e.g. a task whose review is pending, QA queued) | half-filled dot, muted |
| `done` | last run succeeded and nothing pending | green check |
| `failed` | last run failed (until retried/acknowledged) | red cross |

Transitions come only from events (or snapshot recovery), never from timers. A worker
blocked on the coordinator is **not** a Needs-you item; the coordinator row carries the
`⟳ N to decide` pill instead.

### 7.6 Quality-of-life list

1. Click agent → detail drawer opens in place; click again / Esc / `×` closes. Tree never collapses.
2. `ui.splitPane` divider: user can drag the drawer height; remembered per session in `Store.SessionValue`.
3. Keyboard (when panel focused): `↑`/`↓` move selection through visible rows, `Enter` toggle drawer, `Esc` close drawer then clear search/filter, `n` / `N` next/previous needs-you item (opens it), `/` focus search.
4. Filter chips on the tree: `All · Working · Needs you · Done`; role badges are clickable to filter by role; search box matches name, role, task title, worktree branch.
5. Follow toggle on Feed (default on until the user scrolls); "new activity" dot on a collapsed agent's row.
6. Titlebar pill count + panel tab badge (`tabTitle`) + dock badge via `App.SetBadge(needsCount)` when > 0.
7. Toasts for gate transitions: review passed, merged, QA passed/failed, worker failed.
8. Empty states: (a) only coordinator, no subagents → coordinator card + "Subagents appear here as they are created"; (b) crew not used → pipeline strip shows the one-line hint.
9. Persistence per session (`Store.SessionValue`): active tab, selected agent, drawer open + height, filters, collapsed nodes, follow flag.
10. Timers tick once a second only while `props.active` is true; memoized subtrees mean idle frames run no JS.
11. Copy session id / copy worktree path buttons; `Open chat ↗` opens the agent's session tab (`Tabs.Open`) without losing the panel (the panel is per session; users can return).
12. Reduced motion respected (`view.reducedMotion`: no pulse/shimmer, static dots).
13. **Models popover** (header `⋯` → Models): lists researcher / developer / reviewer / QA with effective model and where it came from (`session` / `project` / `default` / `coordinator`). Each row is a `ui.select` over `Models.List()` plus `Inherit`; picking one calls RPC `act` `set_model` for this session. Same overrides the coordinator can set from chat with `crew_model`.
14. `Retry` and `Abandon` buttons on the drawer of a failed or stalled crew task (calls RPC `act` `retry` / `abandon` after a confirm dialog).
15. Needs-you items from an escalation carry the escalation's own action buttons (choices if the coordinator gave options, otherwise `Open`); answering them resolves the waiting `crew_escalate` tool call for the coordinator.
16. Titlebar pill label and tab label reflect only the human-facing needs count (escalations + coordinator's own blocks), never worker blocks that wait on the coordinator.

## 8. Crew workflow

### 8.1 Roles

Registered by the server part with `ctx.agent.transform` (created if absent; existing
user-defined agents with the same ids are preserved). All four are registered `hidden: true`
so they do not clutter the agent picker in every project; they are still usable as a
session's agent by id (section 9.1).

| Role | Agent id | Mode | Purpose | Where it runs | Default skills |
|---|---|---|---|---|---|
| Coordinator | user's current agent (e.g. `build`) | primary | plan, dispatch, call gates, answer workers, escalate to human, report | main checkout | `crew-orchestrate` (via `/ship`) |
| Researcher | `crew-researcher` | subagent | read-only investigation, returns findings | main checkout | `crew-research` |
| Developer | `crew-developer` | subagent | implement one task, commit on its branch | its own worktree | `crew-develop` |
| Reviewer | `crew-reviewer` | subagent | review the task diff, call `crew_verdict` | task worktree | `crew-review` |
| QA | `crew-qa` | subagent | end-to-end QA of the merged result: commands, browser checks, Playwright, call `crew_verdict` | main checkout after merge | `crew-qa-e2e` |

**Role permissions — worktree-scoped trust (chosen).** Normal sessions are never touched;
role agents get explicit rules only for their own sessions:

| Role | Auto-allowed | Denied outright | Falls through to `ask` → **coordinator first** (8.8) |
|---|---|---|---|
| Developer | File edits inside its task worktree; dev/test/build/check commands run in the worktree (project test/lint/typecheck/build commands, package scripts, and `git status/diff/log/add/commit/branch/checkout -b` inside the worktree) | Edits outside the worktree; `git push` | Everything else: installs, network, arbitrary shell, git history rewrites |
| Reviewer | Reads, read-only git commands, test/check commands in the task worktree | Edits | Everything else |
| QA | Reads; test/check/build commands in the merged checkout; starting the app's local dev server; **browser tools** (in-app browser / Playwright / browser MCP when configured) | Edits | Everything else (installs, network beyond localhost, arbitrary shell) |
| Researcher | Reads, search, fetch | Edits | Shell commands |

All four roles also get `{ action: "skill", resource: "crew-*", effect: "allow" }` so their
bundled skills load without asking. The exact rule shapes (`{ action, resource, effect }`
for edit and bash) are verified in the spike (section 13); if the installed build cannot
scope a rule to the worktree path, the nearest equivalent is used and any gap is listed.
Anything that resolves to `ask` goes to the **coordinator** first (it wakes the coordinator
and shows as `◯ waiting on coordinator`); the human sees it only if the coordinator
escalates it.

**Verdicts.** Reviewer and QA report through a tool, `crew_verdict` (section 8.3). A role
session that ends without a verdict is treated as a failure, never as a pass.

Each role's system prompt lives in `src/crew/prompts.ts` (defaults) and can be replaced
per project via `crew.json`. Every role prompt loads its bundled skill first (section 8.6)
and tells the agent when to call `crew_update`. A worker's brief is built by
`buildBrief(task, worktree)` and states: what it owns, what it must not touch, the branch,
"commit your work when done", and what "done" means. Workers are told their final message
is read by the coordinator and to keep it short and factual. A role's model is resolved
per section 8.7 (default: the coordinator's model).

### 8.2 Per-project config: `.opencode/crew.json`

Read from the root session's directory at the start of each crew operation; missing file ⇒
all defaults. Invalid file ⇒ defaults + a `Needs you` item "crew.json is invalid: …".
**No command is ever assumed:** `roles.qa.commands` defaults to `[]` (there is no implicit
`npm test`). With no commands configured, QA is decided by the QA agent's verdict alone and
the pipeline shows the QA column as "agent-only" (hover explains how to configure
commands). With commands configured, QA needs both: every command exits 0 **and** the QA
agent verdicts pass (section 8.3).

```jsonc
{
  "model": null,                 // default for every crew role: "providerID/modelID"; null = coordinator's model
  "roles": {
    "researcher": { "agent": "crew-researcher", "model": null, "instructions": "" },
    "developer":  { "agent": "crew-developer",  "model": null, "maxParallel": 4 },
    "reviewer":   { "agent": "crew-reviewer",   "model": null, "maxRounds": 2 },
    "qa":         { "agent": "crew-qa",         "model": null, "commands": [], "browser": true }
  },
  "merge": { "target": null, "strategy": "merge" },   // target null = branch checked out at dispatch
  "worktrees": { "branchPrefix": "crew/" }
}
```

`roles.qa.browser` (default `true`) allows the QA agent to use browser tooling; set `false`
for projects where browser QA makes no sense. `model` fields follow section 8.7.

### 8.3 Tools (namespace `crew`)

Effective names carry the namespace. **Coordinator tools:** `crew_dispatch`, `crew_status`,
`crew_review`, `crew_merge`, `crew_retry`, `crew_abandon`, `crew_decide`, `crew_escalate`,
`crew_model`. **Worker tools:** `crew_update` (any crew session), `crew_verdict` (reviewer
and QA only). Names are plain verbs so the coordinator can pick them from the description
without reading docs.

| Tool | Who calls it | Input | Behaviour |
|---|---|---|---|
| `crew_dispatch` | coordinator | `{ title, brief, role?="developer", files? }` | Creates task `T-n`. **developer** (default): refuses beyond `maxParallel` active developers; `files` is an advisory ownership list — dispatch refuses when it intersects the `files` of another active task (error names the conflicting task); creates worktree + branch `crew/T-n-<slug>` from the merge target; resolves the role's model (8.7); creates worker session at the worktree directory with the role agent and `metadata.crew = { rootID, taskID, role, parentID: rootID }`; prompts it with the brief. **researcher**: no worktree, read-only, runs in the root directory; not counted against `maxParallel`. Returns `{ taskID, sessionID, branch?, model }` immediately; stage → `building`. There is no opt-out from the worktree for developers. |
| `crew_status` | coordinator | `{ taskID? }` | Compact text snapshot: tasks (id, title, stage, health, worker state, review, merge, QA), active agents, pending asks, needs-you count, effective models. ≤ 40 lines. |
| `crew_review` | coordinator | `{ taskID, focus? }` | Refuses unless stage is `building` and the worker finished. If the worktree is dirty or has no commits beyond the target, the plugin sends the worker a short fix message ("commit your work on your branch, then finish") and returns `{ status: "waiting_for_worker" }` — the worker is then handled by the normal review flow below. Otherwise stage → `reviewing`; creates the reviewer session in the task worktree with the diff instructions; returns `{ status: "reviewing", reviewID }` immediately. |
| `crew_verdict` | reviewer, QA | `{ taskID, verdict: "pass" \| "fail", notes, checks? }` | Accepted **only** from the session currently assigned as that task's reviewer or QA (validated from the tool context's sessionID). Records the verdict and notes; first call wins. A reviewer `fail` means changes requested. |
| `crew_merge` | coordinator | `{ taskID }` | **Gate:** refuses unless stage is `review_passed`. Refuses if the worktree has uncommitted changes, or the main checkout is not on the target branch, or is dirty. Runs `git merge --no-ff <branch>` (or squash per config) in the main checkout. On conflict: `git merge --abort`, stage → `failed`, coordinator woken with the conflicted files. On success: records the commit, removes the worktree (branch kept), stage → `qa_running`, and starts QA automatically: the plugin runs `roles.qa.commands` in the merged checkout (capturing exit code and output tail), then dispatches the QA agent with the brief, the diff summary, the command results, and `@crew-qa-e2e`. Returns `{ merged: true, commit }`. |
| `crew_retry` | coordinator | `{ taskID, notes? }` | **The way out of `failed` or `stalled`** (worker failure, missing verdict, max review rounds, merge conflict, QA fail, lost session/worktree). Starts attempt `n+1`: fresh worktree and branch from the current target, a new worker session, brief = original brief + the failure detail (conflict files / QA output tail / review notes) + `notes`; review/QA/merge records reset (previous attempt kept in `task.attempts`). Stage → `building`, health → `ok`. `abandoned` and `done` cannot be retried. Also a button in the panel drawer. |
| `crew_abandon` | coordinator | `{ taskID, reason? }` | Terminal. Interrupts any worker/reviewer/QA session of the task, removes its worktree, stage → `abandoned`. Also a button in the panel drawer. |
| `crew_decide` | coordinator | `{ requestID? \| formID?, decision: "allow" \| "deny" \| "answer", answer?, message? }` | Settles a worker's pending ask the coordinator was woken about (8.8). Permission: calls `ctx.permission.reply({ sessionID, requestID, decision: decision === "allow" ? "once" : "reject", message })`. Question: calls `ctx.session.form.reply({ sessionID, formID, answer })`. Refuses if the ask is not pending or was already escalated. |
| `crew_escalate` | coordinator | `{ title, detail, requestID?, formID?, options?: string[] }` | Brings something to the human. Creates a Needs-you item and **blocks** this tool call until the human answers in the panel (choice buttons when `options` given, otherwise the human replies via a form created on the coordinator's session and mirrored in the panel). With `requestID`, a human `Allow once`/`Deny` settles both the item and the worker's permission request. Returns `{ answer }` (the chosen option, free text, or the permission decision). |
| `crew_model` | coordinator | `{ role?: "all" \| "researcher" \| "developer" \| "reviewer" \| "qa", model?: "<providerID>/<modelID>" \| "inherit" }` | Without arguments: returns the effective model per role and where it comes from. With arguments: sets a session-scoped override (persisted in the root's crew state) that applies from the next dispatch; an unknown model returns an error listing close matches from the catalog. |
| `crew_update` | any crew session | `{ note }` | Sets the agent's presence headline and appends a Feed `update` entry. One plain sentence ≤ 140 chars. Ignored if identical to the agent's current headline. Never required for the panel to work. |

**Review loop.** When the reviewer calls `crew_verdict{pass}` → stage `review_passed`;
the coordinator is woken ("Review passed for T-3: notes"). On `fail` → the notes are sent
to the developer session (same worktree), stage → `building`; when the worker finishes
again the plugin re-dispatches the reviewer automatically (no new `crew_review` call),
counting rounds. After `maxRounds` failed rounds → stage `failed` and the coordinator is
woken with the notes and the options (retry with guidance, or abandon). A reviewer session
ending without a verdict → `failed` ("reviewer finished without a verdict") + coordinator
woken.

**QA decision.** QA passes only when (a) every configured `roles.qa.commands` command
exits 0, and (b) the QA agent calls `crew_verdict{pass}`. With `commands: []`, only (b)
applies (UI shows "agent-only"). The QA agent is told the command results and is expected
to do more than read: for web projects it uses the browser tools (in-app browser /
Playwright / configured browser MCP) and Playwright specs to check the user-visible
behaviour, captures evidence (screenshots, console errors, failed requests) and puts the
evidence paths in `checks`. Any command failure, a `fail` verdict, or a QA session ending
without a verdict → stage `failed`, coordinator woken with the failing command's output
tail / QA notes. QA pass → stage `done`, coordinator woken. QA never edits; fixing is a
`crew_retry` (or a new task), never an edit to the main checkout by a worker.

**Failures are the coordinator's business first.** A failed task shows red on the pipeline
strip and in the Feed, and the coordinator is woken (8.9). It appears in **Needs you** only
if the coordinator escalates it with `crew_escalate`.

**Task stage machine**

```text
              crew_dispatch / crew_retry
 (new) ─────────────────────────────────────▶ building ──crew_review──▶ reviewing
                                                ▲   │                      │
                                                │   │ worker failed        │ verdict pass
                              fix prompt        │   ▼                      ▼
                              (round ≤ max) ────┘  failed ◀── max rounds / no verdict
                                                      ▲   │            review_passed
                                                      │   │                  │ crew_merge
                                                      │   │                  ▼
                                                      │   │              merging ──conflict──▶ failed
                                                      │   │                  │ ok (+ commands run)
                                                      │   │                  ▼
                                                      │   └── QA fail ──  qa_running ──pass──▶ done
                                                      └────── crew_retry ───────┘
   any non-terminal stage ──crew_abandon──▶ abandoned        (done / abandoned are terminal)
```

`Plan` is the coordinator's own work; the pipeline strip marks Plan ✓ as soon as a task
exists. Every transition is recorded in `task.attempts` for the drawer's history line.
Independently of stage, a task's `health` can be `stalled` (active stage, but its
worker/reviewer/QA session or worktree is missing, or its last run failed); `crew_retry`
clears it (section 8.9).

### 8.4 `/ship` command

Registered as a server command (`ctx.command.transform`, name `ship`). Running
`/ship <task>` prompts the current session: "Use the Crew workflow for: <task>. Plan it,
split it into non-overlapping tasks, dispatch developers with crew_dispatch (researchers
for read-only investigation), call crew_review when a worker reports done, call crew_merge
only after review passes (QA runs automatically after merge), use crew_retry on failed
tasks when a fix is worth trying, and report the result."
The prompt is a normal `ctx.session.prompt` call in that session. Tool descriptions also
say when to use each tool, so the coordinator can use Crew without `/ship`.

### 8.5 How results reach the coordinator and the panel

- Worker/reviewer/QA session finishes (success, failure, or interruption) → plugin receives
  the execution event → updates task/agent state → sends the coordinator a synthetic
  message (`ctx.session.synthetic`, concise plain text, e.g.
  `Crew: @api-tests finished T-3 (branch crew/T-3-retry). Call crew_review to start review.`
  or `Crew: @api-tests failed on T-3: <error>. Use crew_retry or crew_abandon.`) → coordinator
  wakes and continues. Native subagents keep their own built-in wake-up; the plugin only
  observes them. If the coordinator is mid-run, the message waits in its inbox and is
  delivered at the next step boundary — never lost.
- Worker questions and permission asks follow the same wake-up path (8.8).
- Every transition is persisted (`ctx.storage`, key `crew/root/<rootID>`) and published as
  a `crew.changed` RPC event so the GUI updates immediately.

### 8.6 Role skills (bundled `SKILL.md` files)

Each role owns a skill folder under `skills/` in the plugin, registered with
`ctx.skill.transform` and also written to disk (so supporting `references/` files can be
read). IDs are namespaced `crew-` to avoid collisions with the user's own skills.

| Skill id | Used by | Content (what the file tells the agent) | Supporting files |
|---|---|---|---|
| `crew-orchestrate` | coordinator (loaded by `/ship`) | How to plan a task, split into non-overlapping file claims, dispatch, sequence review → merge → QA, answer workers through `crew_decide`, when to `crew_escalate`, how to use `crew_retry`; "ask the coordinator-first ladder" reminders | — |
| `crew-research` | researcher | Investigation workflow: map the question, grep/glob/read, follow references, check tests and history, answer with file:line citations, state confidence and open questions, never edit | — |
| `crew-develop` | developer | Worktree etiquette (stay inside the worktree, never push, commit on the branch), read the brief, smallest correct change first, write/run tests, run lint/typecheck, failure-handling loop, commit message format, `crew_update` milestones, concise final report | `references/commit-and-report.md` |
| `crew-review` | reviewer | Review the diff against the brief: correctness, edge cases, security (OWASP-style check), performance, tests (and that tests weren't weakened), scope creep, style match with the codebase; severity table; blocking vs non-blocking; call `crew_verdict` with pass/fail + actionable notes | `references/review-checklist.md` |
| `crew-qa-e2e` | QA | Two-layer testing: the plugin already ran `roles.qa.commands` (results attached) — the QA agent verifies the merged behaviour end to end. For apps with a UI: start the app (or reuse the running one), drive it with the browser tool (in-app browser / Playwright MCP / headless Playwright), assert visible outcomes, capture screenshots, console errors and failed requests; write/run a focused Playwright spec for the changed flow when a suite exists or the flow is critical (accessibility-tree-first locators `getByRole`/`getByLabel`/`getByText`, no `waitForTimeout`, trace/screenshot on failure, never weaken a test to make it pass, prove a new test can fail, never test production); check keyboard/a11y basics and responsive widths when relevant; verdict via `crew_verdict` with evidence paths in `checks` | `references/playwright-patterns.md`, `references/browser-checklist.md` |

**Loading and hooks that must work** (verified in the spike and in acceptance checks):

- Role prompts and briefs mention `@crew-<role>` so the skill is loaded at the start of
  every worker session; role permission rules allow `skill` for `crew-*`; the skill's
  `description` is written so the model can also discover it mid-run.
- Skills stay advertised (default `autoinvoke`): no `opencode/autoinvoke: false`.
- Registration order: `skills/` files are the source of truth; `skills.ts` reads them at
  setup and registers content + absolute path. Missing file ⇒ plugin logs a warning and the
  role prompt still carries the core rules.
- A smoke check (`crew_status` includes a `skills:` line: `crew-qa-e2e ok, …`) confirms each
  registered skill is listed for its role's agent permissions.

Content sources (read for patterns, rewriting in our own words): Anthropic's
`webapp-testing` skill (Playwright for local web apps: verify behaviour, read console and
network logs, take screenshots), community Playwright E2E skills (hybrid browser-authoring
vs Playwright-Test-runner execution, accessibility-tree-first locators, no fixed sleeps,
trace on failure, never weaken a test), and Anthropic's `code-review` skill (review
dimensions: security, performance, correctness, maintainability; severity + verdict).

### 8.7 Models per role, and choosing them from chat

Resolution order for each role, highest first:

1. **Session override** — set by `crew_model` in chat or the panel Models popover; stored in
   the root's crew state; applies to dispatches after it is set (running sessions keep
   their model).
2. **Project `roles.<role>.model`** in `.opencode/crew.json`.
3. **Project top-level `model`** in `.opencode/crew.json` (applies to all crew roles).
4. **Coordinator's model** at dispatch time.

- Model format is `providerID/modelID` (e.g. `opencode-go/deepseek-v4.1-flash`), validated
  against the model catalog (`ctx.model.list()`); `"inherit"` clears an override. Unknown
  ids return an error listing close matches.
- **In chat:** "use `<model>` for all crew agents" / "put the reviewer on `<model>`" → the
  coordinator calls `crew_model({ role, model })`; `crew_model({})` shows the table. No
  restart, no config edit required.
- **In config:** the same by hand in `.opencode/crew.json` (section 8.2).
- **In the panel:** each agent row/drawer shows its model; the header `⋯` → Models popover
  lists the effective model per role and lets you change it for this session.
- `crew_status` includes the effective models line so the coordinator can report them.
- If the chosen model is unavailable when a worker starts, the dispatch fails with a clear
  error naming the model and the role; nothing is half-created.

### 8.8 Escalation ladder: worker → coordinator → human

Subagents are as autonomous as possible. A need goes to the coordinator first; the human
sees it only when the coordinator escalates or when the coordinator itself is blocked.

| Worker need | What the plugin does | Coordinator's options | Reaches the human? |
|---|---|---|---|
| **Permission** (`permission.asked` on a non-root session) | Does **not** add it to Needs you. Records it as a pending ask, sets the worker to `◯ waiting on coordinator`, sends the coordinator a synthetic message ("@api-tests asks permission to run `npm install` in T-3. `crew_decide(requestID, allow/deny)`, or `crew_escalate` if you can't decide.") | `crew_decide({ requestID, decision: "allow" \| "deny", message? })` → the plugin replies and the worker continues; or `crew_escalate({ requestID, title, detail })` | Only if escalated: Needs-you item with `Allow once` / `Deny` / `Open`; the human's answer resolves both the item and the worker's request, and `crew_escalate` returns it to the coordinator |
| **Question / form** (`form.created` on a non-root session) | Same: pending ask, worker `◯ waiting on coordinator`, coordinator woken with the question text and field list | `crew_decide({ formID, decision: "answer", answer })` → `ctx.session.form.reply`; or escalate | Only if escalated: Needs-you item with `Open` (jumps to the worker's session where the form lives) or inline options; `form.replied` clears it and wakes the coordinator with the answer |
| **Failure** (worker/reviewer/QA run failed, no verdict, conflict, QA red) | Coordinator woken with the cause and options (`crew_retry` / `crew_abandon`) | Retry, retry with notes, abandon, or escalate if a human decision is needed | Only if escalated |
| **Coordinator's own** permission ask or form | Already the user's session — normal OpenCode UI shows it; **also** a Needs-you item so the panel stays the one place to look | — | Yes (inherently yours) |
| **Coordinator's decision it can't make** — product choice, risky action, out-of-scope change | — | `crew_escalate({ title, detail, options? })` (blocks until answered) | Yes: Needs-you item; answer via choice buttons or the mirrored form in the coordinator chat; the tool call returns the answer |

Rules:

- Needs-you count (titlebar pill, tab label, dock badge) counts only the human-facing
  items above — escalations, the coordinator's own blockers, config errors.
- Escalating is cheap and reversible: an escalated ask stays pending; the coordinator can
  still `crew_decide` if the human has not answered yet (first answer wins, the other path
  is cancelled).
- Native subagents (not Crew workers) follow the same ladder: their `permission.asked` /
  `form.created` events go to the coordinator first.
- When the coordinator is idle, the wake-up message starts a turn (spike-verified). If a
  worker waits on the coordinator and the coordinator never answers (e.g. its run failed),
  the ask is visible on the coordinator card (`⟳ N to decide`) and the escalation option
  stays available.
- Nothing in this ladder changes the user's global permissions or other sessions.

### 8.9 Failure handling and recovery

| Failure | Detected by | Automatic response | Recovery (one step) |
|---|---|---|---|
| Worker/reviewer/QA run fails or is interrupted (provider error, tool crash, stop) | `session.execution.failed` / `interrupted` | Agent → `failed`; task keeps its stage but `health = stalled`; coordinator woken with the error; Feed entry; pipeline chip `⚠` | Coordinator (or you in the drawer): `crew_retry` (new attempt, same brief + failure detail) or `crew_abandon` |
| Provider rate limit / transient error | `session.retry.scheduled` | Activity shows `Retrying (attempt n)…`; no state change | Automatic |
| Reviewer/QA ends without `crew_verdict` | `session.execution.succeeded` on the role session | Treated as failure (never a pass); coordinator woken | `crew_retry` / `crew_abandon` |
| Worker finished but worktree dirty or has no commits | `crew_review` precondition | Plugin sends the worker a fix message and waits (`status: "waiting_for_worker"`); stage stays `building` | Automatic (worker commits and finishes; normal flow continues) |
| Max review rounds reached | round counter | Stage `failed`; coordinator woken with the notes | `crew_retry` with guidance, or `crew_abandon` |
| Merge conflict | `crew_merge` | `git merge --abort` (main checkout untouched); stage `failed`; coordinator woken with the conflicted files | `crew_retry` (fresh worktree from current target, conflict info in the brief) or `crew_abandon` |
| Main checkout dirty / wrong branch at merge | `crew_merge` precondition | Refuses, task unchanged | Coordinator or user lands the checkout, then `crew_merge` again (no retry needed) |
| QA command fails / QA `fail` / QA no verdict | plugin run / `crew_verdict` / exec end | Stage `failed`; coordinator woken with the command output tail / notes | `crew_retry` or `crew_abandon` |
| Worker session missing (deleted, or server restarted without it) | Startup reconcile and each snapshot: `ctx.session.get` | Task `stalled` ("worker session missing"); coordinator woken once with the list | `crew_retry` (new session, fresh worktree) or `crew_abandon` |
| Worktree missing on disk or branch gone | Startup reconcile: worktree list + `git rev-parse` | Task `stalled` ("worktree missing") | `crew_retry` or `crew_abandon` |
| Plugin reload / app restart mid-task | Plugin `setup` + first snapshot of a root | Hydrate from `ctx.storage`; re-subscribe; reconcile sessions, worktrees, branches, pending permissions/forms; rebuild needs; keep tracking sessions that are still running | Automatic; anything unrecoverable is `stalled` with a reason and the drawer shows Retry/Abandon |
| Server restarted while a worker was mid-run | Reconcile finds the session still exists (it is persisted) | Resume observation; activity line rebuilt from recent messages | Automatic |
| Coordinator run fails | `session.execution.failed` on the root | Panel shows coordinator `failed`; tasks unchanged; nothing is lost | Send any message to the coordinator ("continue") — `crew_status` gives it the current state; pending worker asks are listed there |
| Duplicate / replayed events after reconnect | Event `id` seen before (per-root LRU of 500 ids) | Ignored | Automatic |
| Invalid `.opencode/crew.json` | Config load (re-read per operation) | Defaults used; Needs-you item "crew.json is invalid: <error>" | Fix the file; item clears on next operation |
| Unknown model in `crew_model` / config | Catalog check | Error returned listing close matches; no session created | Pick a valid model |
| Storage write failure | `ctx.storage.set` throws | In-memory state kept; panel shows a "state not saved" banner; retried on the next transition | Automatic |

Idempotency and state: each root's persisted record carries `schemaVersion`; every task
transition is written before its RPC event is published; event handling is deduplicated by
event id; a repeated `crew_retry`, `crew_merge`, or `crew_verdict` on a task that has moved
past that step returns the current state instead of doing anything twice. Reconcile runs
on plugin start and when a root is first hydrated; it never creates worktrees or sessions
by itself — it only classifies and reports.

### 8.10 What the coordinator sees and does (the loop)

1. User runs `/ship <task>` (or asks for Crew). Coordinator loads `crew-orchestrate`,
   plans, splits into tasks with non-overlapping `files`, calls `crew_dispatch` per task.
2. Workers run in their worktrees; each loads `crew-develop` and posts presence lines at
   milestones; permission asks and questions come back to the coordinator, which answers
   with `crew_decide` or escalates with `crew_escalate`.
3. Worker finishes → coordinator woken → `crew_review`. Reviewer loads `crew-review`,
   calls `crew_verdict`. Fail → automatic fix loop; pass → coordinator woken.
4. Coordinator calls `crew_merge` (gate). The plugin merges, runs QA commands, dispatches
   QA (`crew-qa-e2e`, browser checks). QA pass → `done`, coordinator woken; QA fail →
   coordinator woken → `crew_retry` / `crew_abandon` / escalate.
5. Coordinator reports the result to the user. The panel has shown the same story live
   the whole time.

## 9. Architecture

### 9.1 Installation and loading

- **Global install.** Crew is added once to the user's global config
  (`~/.config/opencode/opencode.json` → `"plugins": [..., "D:/workbase/plugin"]` or the
  published package name later). One entry loads the server part, the desktop GUI part and
  the RPC contract. Development and testing use `opencode-desktop --plugin-dir D:\workbase\plugin`.
- **Why global:** developer/reviewer/QA sessions run in worktree directories, which are
  different locations. A global plugin is loaded for every location the server works in,
  so the `crew-*` role agents exist there too. Per-project installation would not cover
  worktrees that lack `.opencode/plugins`.
- **Hidden roles.** All `crew-*` agents are registered with `hidden: true`, so they never
  appear in the agent picker; sessions still name them by id.
- **Per-project config only.** `.opencode/crew.json` in each repo configures the workflow;
  nothing has to be installed in the repo. The file is optional.
- **Platform.** Windows first (the user's machine); code stays cross-platform: `node:path`,
  `spawn` with argument arrays for git, and QA commands run as the configured command
  string through the platform shell (`shell: true`). No POSIX-only assumptions.

```text
D:\workbase\plugin
├─ package.json            name opencode-crew, exports ".", "./rpc", "./gui-experimental"
├─ src/
│  ├─ index.ts             Plugin.define({ id: "crew", setup }) — wiring only
│  ├─ rpc.ts               Rpc.define id "crew": methods + events
│  ├─ crew/
│  │  ├─ state.ts          crew state per root, reducers, persistence, snapshot(), schemaVersion
│  │  ├─ observe.ts        event subscriptions + tool hooks → observations, event-id dedupe
│  │  ├─ describe.ts       plain-language activity rules
│  │  ├─ roles.ts          agent transform (hidden roles, permissions), prompts, briefs
│  │  ├─ skills.ts         register bundled skills from skills/, smoke-check listing
│  │  ├─ models.ts         model resolution order, catalog validation, overrides
│  │  ├─ config.ts         .opencode/crew.json load + validate + defaults
│  │  ├─ tasks.ts          task records, stage machine, dispatch/review/merge/qa/retry/abandon
│  │  ├─ asks.ts           worker permission/form asks → coordinator wake → crew_decide / escalate
│  │  ├─ escalate.ts       crew_escalate: Needs-you item + blocking wait + answer/form bridging
│  │  ├─ reconcile.ts      startup/hydrate reconcile: sessions, worktrees, branches, stalled detection
│  │  ├─ worktrees.ts      worktree create/remove via API + git merge/status helpers
│  │  └─ messages.ts       synthetic wake-up texts
├─ skills/
│  ├─ crew-orchestrate/SKILL.md
│  ├─ crew-research/SKILL.md
│  ├─ crew-develop/SKILL.md      + references/commit-and-report.md
│  ├─ crew-review/SKILL.md       + references/review-checklist.md
│  └─ crew-qa-e2e/SKILL.md       + references/playwright-patterns.md, browser-checklist.md
├─ gui/
│  ├─ plugin.toml          id "crew", contract "1.22", entry init.ts, capabilities ["server-rpc"]
│  ├─ init.ts              AddPanel, AddCommand, AddTitlebarItem, notifications wiring
│  ├─ model.ts             snapshot store, RPC calls, event subscription, derived selectors
│  ├─ theme.ts             role colours / state tokens mapping to semantic tokens
│  └─ view/                Panel, NeedsYou, AgentTree, Pipeline, DetailDrawer, Timeline, Feed, ModelsPopover, atoms
└─ docs/superpowers/specs/  this document, and later the build plan
```

**Single source of truth.** The server part owns crew state per root session and publishes
it. The GUI keeps the latest snapshot per root, applies `crew.changed` pushes, and calls
`Server.RpcAsync("crew", "snapshot", { sessionID })` on mount/focus. No business logic in
the GUI beyond selection, filters, tabs and layout.

**RPC contract (`src/rpc.ts`, id `crew`)**

| Method | Input | Output |
|---|---|---|
| `snapshot` | `{ sessionID }` (any session in the crew) | `CrewSnapshot` (section 10) |
| `act` | `{ sessionID, action: "allow_once" \| "deny" \| "interrupt" \| "abandon" \| "retry" \| "set_model" \| "answer_escalation" \| "dismiss", targetID?, payload? }` — `payload` carries `{ role, model }` for `set_model` and `{ answer }` for `answer_escalation` | `{ ok, error? }` |
| `timeline` | `{ sessionID }` | `AgentSegment[]` (work/tool/blocked segments for the Timeline tab, last 30 min) |
| events | `changed` `{ rootID, version }`, `needs` `{ rootID, count }` | published as `rpc.crew.changed` / `rpc.crew.needs` |

The GUI subscribes with `Server.OnEvent("rpc.crew.")` and refetches `snapshot` when
`changed` arrives for the root it shows (coalesced to at most ~4/s). If RPC events are not
delivered to `Server.OnEvent` in the installed build, the fallback is to refetch the
snapshot on `session.*` public events, debounced 250 ms; the builder verifies this in the
first spike.

**Observation pipeline (server part)**

- One `ctx.event.subscribe` loop for the session/tool/permission/form events listed in
  section 5 (usage/cost events are ignored), plus `ctx.tool.hook("execute.before"/"execute.after")`
  to map running tool calls to tool names where the event payload lacks them. Events are
  deduplicated by event id.
- Session registry: every observed session is matched to its root by following
  `parentID`/`metadata.crew.rootID`. Sessions that belong to no crew run still get a state
  entry (so native subagents of a normal session appear), marked with `crew: false`.
- **Ask routing (8.8):** `permission.asked` / `form.created` on a non-root session create
  a pending ask + wake the coordinator; on the root they create a Needs-you item. Replies
  (`permission.replied`, `form.replied`, `crew_decide`, panel `act`) settle the ask and
  clear every mirror of it.
- **Escalations (8.8):** `crew_escalate` registers a Needs-you item and a deferred answer;
  the panel's action, the mirrored coordinator form reply, or a worker permission/form
  reply resolves it and returns the answer to the waiting tool call.
- On first sight of a root (panel snapshot request or a session event), the server
  backfills from existing data: `ctx.session.list`/`get` for the family, recent messages
  for last activity, `ctx.permission.list({ sessionID })` and `ctx.session.form.list({ sessionID })`
  for pending items, worktree list + branches for reconcile. This makes a reopened app
  show the right picture immediately.
- Skills are registered once at setup (`ctx.skill.transform`); roles' `skill` permission
  allows `crew-*`; `crew_status` reports the smoke check.
- State is bounded: 200 feed entries per root, 30 min timeline, 50 roots in memory
  (LRU). Persisted tasks are pruned to the last 30 days.

**Desktop GUI notes**

- `PanelSpec`: `id: "mission"`, `title: "Crew"`, `icon`, `order`, `width: 380`, `mobile: { title: "Crew", order…, kind: "tab" }`, `tabTitle` returning `Crew` or `Crew (n)` when needs-you > 0, `render`.
- Panel render reads reactive stores and wraps each section in `view.Memo` with a version
  string built from the state version (tree, needs, pipeline separately so a feed tick
  does not redraw the tree). Timers use a 1 s signal only while `props.active`.
- `AddTitlebarItem`: `{ id: "crew-pill", show: () => ({ icon, label }), run: toggle }` where
  the label is `● 3 ⚠ 1` (working, human-facing needs) or `Crew` when idle; hidden when
  the routed session has no crew activity and no needs.
- Clicking an agent row sets `selectedId`; the drawer renders inside the same panel
  below the tree in a vertical `ui.splitPane`. The tree subtree keeps its own key and memo
  version so opening the drawer does not collapse it.
- Models popover and the drawer's `Retry` / `Abandon` buttons call `Server.RpcAsync("crew", "act", …)`
  (`set_model`, `retry`, `abandon`); `Allow once` / `Deny` and escalation answers use
  `act` too, so the GUI needs only the `server-rpc` capability.
- Accessibility: rows are focusable buttons with accessible names ("@api-tests, developer,
  working, running pytest"); status is text (not colour only); the titlebar pill announces
  needs-you count changes with `App.Announce`.

## 10. Data model

```ts
type Role = "coordinator" | "researcher" | "developer" | "reviewer" | "qa" | "subagent"
type AgentState = "idle" | "thinking" | "tool" | "blocked" | "waiting" | "done" | "failed"

interface AgentNode {
  sessionID: string
  parentID: string            // parent session (real parentID or metadata.crew.parentID); root = rootID
  rootID: string
  crew: boolean               // true = part of a Crew workflow (metadata.crew present)
  role: Role
  name: string                // "@api-tests" or "coordinator"
  label?: string
  agent: string
  model?: { providerID: string; id: string }
  state: AgentState
  activity: string            // automatic plain-language line derived from events
  presence?: { text: string; at: number }   // last agent-written crew_update line
  waitingOn?: "coordinator" | "user"        // set while blocked on a permission or form
  pendingAsks?: number        // on the coordinator node: worker asks awaiting its decision
  tool?: { name: string; since: number; status: "running" | "ok" | "error" }
  taskID?: string
  worktree?: { name: string; branch: string; directory: string }
  time: { startedAt?: number; updatedAt: number; endedAt?: number }
  report?: string             // last assistant text excerpt
  files: string[]             // touched paths (from edit/write tool inputs), capped 20
}

interface CrewTask {
  id: string                  // "T-3"
  rootID: string
  title: string
  brief: string
  files: string[]             // advisory ownership list from crew_dispatch
  stage: "building" | "reviewing" | "review_passed" | "merging" | "qa_running" | "done" | "failed" | "abandoned"
  health: "ok" | "stalled"
  stalledReason?: string      // "worker session missing" | "worktree missing" | "worker failed"
  attempt: number             // 1, 2, ... (crew_retry starts a new attempt)
  workerSessionID?: string
  reviewerSessionID?: string
  qaSessionID?: string
  model?: { providerID: string; id: string }        // model used for this attempt's worker
  worktree?: { name: string; branch: string; directory: string; target: string }
  review?: { verdict: "pending" | "pass" | "fail"; notes: string; round: number }
  merge?: { commit?: string; notes?: string }
  qa?: {
    status: "pending" | "running" | "passed" | "failed"
    commands: { command: string; exitCode: number | null; outputTail: string }[]  // run by the plugin
    agentVerdict?: "pass" | "fail"
    checks?: string[]         // evidence paths / checks reported by the QA agent
    notes: string
  }
  failure?: string            // reason the current attempt failed
  attempts: { attempt: number; failure: string; at: number }[]   // history of failed attempts
  time: { createdAt: number; updatedAt: number }
}

// A worker's pending need. Answered by the coordinator first; escalated to the human only if
// the coordinator calls crew_escalate.
interface PendingAsk {
  id: string                  // "perm:<requestID>" | "form:<formID>"
  kind: "permission" | "question"
  rootID: string
  sessionID: string           // the worker session that is waiting
  agentName: string
  taskID?: string
  title: string               // "@api-tests asks permission to run npm install"
  detail?: string             // resources / form field list
  requestID?: string
  formID?: string
  escalated: boolean
  createdAt: number
}

// A human-facing item. Only these enter "Needs you".
interface Need {
  id: string
  kind: "escalation" | "permission" | "question" | "config"
  rootID: string
  sessionID: string           // where the human answers / opens
  agentName: string
  title: string
  detail?: string
  requestID?: string          // for Allow once / Deny buttons
  askID?: string              // links back to the PendingAsk
  options?: string[]          // choice buttons for an escalation
  escalationID?: string       // matches the waiting crew_escalate call
  createdAt: number
}

interface FeedEntry {
  id: string; at: number; sessionID?: string; agentName: string; role: Role
  kind: "status" | "tool" | "update" | "report" | "gate" | "escalation"
  text: string
}

interface RoleModel {
  model: string | null        // "providerID/modelID" or null (= coordinator's model)
  source: "session" | "project" | "default" | "coordinator"
}

interface CrewSnapshot {
  rootID: string
  title: string
  directory: string
  version: number
  generatedAt: number
  agents: AgentNode[]         // flat; tree = group by parentID
  tasks: CrewTask[]
  asks: PendingAsk[]          // waiting on the coordinator (not escalated)
  needs: Need[]               // human-facing only
  feed: FeedEntry[]           // newest first, max 200
  models: Record<"researcher" | "developer" | "reviewer" | "qa", RoleModel>
  totals: { working: number; waiting: number; blocked: number; done: number; failed: number }
}
```

There are no token, cost, or usage fields anywhere in the model (non-goal G13).

## 11. Event → state mapping

| Event | State change |
|---|---|
| `session.created` | register node (root if no parent & no crew metadata); link parent |
| `session.execution.started` | state `thinking`; `startedAt`; feed "started working" |
| `session.step.started` | state `thinking`; update agent/model if present |
| `session.step.ended` | close thinking segment (finish reason only; cost/tokens ignored) |
| `session.tool.called` | resolve tool name (hook or message record); state `tool`; activity line; start segment; record edited/written path in `files` |
| `session.tool.progress` | update activity from metadata message when present |
| `session.tool.success` | close segment; clear `tool` (state stays `thinking` until next event or execution end) |
| `session.tool.failed` | close segment; feed note with trimmed error |
| `session.text.started` / `delta` / `ended` | activity `Writing reply…`; keep rolling excerpt for `report` |
| `session.reasoning.started` | activity `Thinking…` |
| `session.retry.scheduled` | activity `Retrying (attempt n)…`; no state change |
| `session.execution.succeeded` | state `done` if crew root run otherwise `idle`; worker → task handler (8.3); role session without verdict → failure path (8.9) |
| `session.execution.failed` | state `failed`; crew worker → task `health = stalled`, coordinator woken (8.9); root → coordinator count unchanged, no Need unless the coordinator escalates |
| `session.execution.interrupted` | state `idle`; crew worker → `stalled`; feed "stopped" |
| `permission.asked` | **root session:** add `Need{kind:"permission"}` (waiting on you). **non-root session:** create `PendingAsk{kind:"permission"}`, worker `blocked` + `waitingOn: "coordinator"` (or `"user"` once escalated), wake coordinator; never directly a Need |
| `permission.replied` | settle the matching ask: remove PendingAsk and any linked Need/escalation; worker state recomputed |
| `form.created` | **root session:** add `Need{kind:"question"}`. **non-root:** `PendingAsk{kind:"question"}` + wake coordinator; never directly a Need |
| `form.replied` / `form.cancelled` | settle the matching ask / Need / escalation with the answer; wake coordinator when it was waiting on a worker's form |
| `session.renamed` | root title / agent title |
| `session.archived` / `session.deleted` | remove from active set; a crew worker's session disappearing → task `stalled` |
| `session.usage.updated` | ignored (no token/cost tracking) |
| tool `crew_update` | set agent `presence`; append Feed `update` entry |

Every change bumps the root's `version` and emits both `rpc.crew.changed` and (when the
human-facing needs count changed) `rpc.crew.needs`.

## 12. Persistence and recovery

- Persisted per root (`ctx.storage` key `crew/root/<rootID>`, `schemaVersion: 1`): tasks
  (stage, health, attempts, review/QA/merge records, worktree info, session ids, model
  used), session-scoped model overrides, and the last reconcile summary. Not persisted:
  feed, activity lines, presence lines (rebuilt where possible from messages), timeline
  segments, pending asks and needs (rebuilt from live sources: `ctx.permission.list`,
  `ctx.session.form.list`, reconcile).
- Writes happen before the matching RPC event is published; a transition is never
  half-applied in memory only.
- On plugin load: subscribe first, then lazily hydrate a root on first request or event.
  Hydration = read stored tasks + the session family (`ctx.session.list/get`) + pending
  permissions/forms + recent messages per session (current activity, report) + worktree
  and branch existence, then **reconcile** (8.9): mark `stalled` with a reason where
  needed, rebuild the coordinator's pending-ask list, and wake the coordinator once with a
  one-line summary if any task is stalled.
- Restart mid-task: a worker session that still exists is re-attached and tracked;
  anything missing becomes `stalled` with Retry / Abandon in the drawer; nothing is lost
  and nothing needs starting over. The full failure → detection → recovery table is 8.9.
- Records are pruned after 30 days without activity.

## 13. Constraints, risks, and what to verify first

| Risk | Mitigation / verification |
|---|---|
| Desktop GUI API is experimental (contract 1.22/1.23) | Target `contract = "1.22"`. First spike: load a hello panel with `opencode-desktop --plugin-dir`, confirm the panel renders and `Server.RpcAsync` works against the installed app |
| RPC events may not reach `Server.OnEvent` | Verify in the spike; fallback to debounced snapshot refetch on public session events |
| `session.tool.called` has no tool name | Verify tool-hook payload (`execute.before` fields) or map via message records; cache by (sessionID, assistantMessageID, callID) |
| Synthetic message might not wake an idle coordinator | Verify in the spike with a test session; fallback: `ctx.session.prompt` with metadata, or document that the coordinator is woken by inbox delivery |
| Worktree names/dirs from the API may differ from `name` | Use the `directory` returned by the worktree API everywhere; never construct paths |
| `crew.json` read from project directories | Server part reads the file from the root session's directory (fs or fs API); sample it per operation so edits apply without restart |
| Git operations on the user's checkout | Merge refuses unless main checkout is clean and on the target branch; conflict → `git merge --abort`; worktree removal only after a successful merge or explicit abandon |
| Panel refresh cost | Separate memo versions per section; 1 s tick only while active; coalesce RPC refetches to ≤ 4/s |
| Plugin reload loses in-memory state | Persisted tasks + lazy hydration (section 12) |
| Hidden role agents at worktree locations | Verify in the spike: global plugin registers `crew-*` (hidden) and `session.create({ location: worktreeDir, agent: "crew-developer" })` resolves it. Fallback: send the role's prompt in the worker's brief and use the default `build` agent with worktree-scoped edit rules |
| Tool context identity for `crew_verdict` | Verify tool `context` carries `sessionID`; the verdict is accepted only when it matches the task's current reviewer/QA session |
| Permission rule schema for role agents | Verify `{ action, resource, effect }` matching for edit and shell rules in the installed build before relying on worktree-scoped allows; fall back to the chosen posture's nearest equivalent and list any gap |
| QA command execution on Windows | `cmd /c` via `shell: true`; commands are user-authored strings; output tail trimmed to last ~40 lines per command |
| Skills registered by the plugin are listed and loadable for the role agents | Verify in the spike: `ctx.skill.transform` add → `skill` tool lists the `crew-*` id for the role agent; mention `@crew-qa-e2e` in a prompt loads it. If plugin-registered skills are not listed per-location, copy the skill folders into `~/.config/opencode/skills/` via `skills.ts` (documented step, verified) |
| QA browser tooling | Verify which browser surface the QA agent can drive in the installed build (in-app browser tool / Playwright MCP configured by the user / `npx playwright` + bundled browser). The QA skill and prompt adapt to whichever is present; `roles.qa.commands` can carry `npx playwright test …` when the project has a suite |
| `crew_escalate` blocking + panel answer bridging | Verify `ctx.session.form.create` shows in the coordinator chat to the user, and that settling it (`session.form.reply` from panel RPC, or the user's reply) resolves the waiting tool call; timeout-free wait with cancel on interrupt |
| Auto-answering worker permissions from the plugin | Verify `ctx.permission.reply` from the event handler works while the request is pending and does not race the native prompt; if the native prompt remains visible in the worker's tab, it is harmless (the coordinator's reply resolves it) |
| Model catalog validation | Verify `ctx.model.list()` entries expose `providerID`/`id` to build and check `provider/near-id` strings; `ctx.session.create({ model })` accepts the same shape |
| Synthetic wake-up in bursts | Several worker completions/asks within a second should be coalesced into one coordinator message per root (e.g. "3 updates: …") to avoid a wake-up storm |

## 14. Acceptance checks

1. **Five-second test**: with a coordinator + three subagents — one working, one waiting on
   the coordinator, one escalated in Needs you — a person looking at the Overview tab can
   name the active agents, what each is doing, and who is blocked (and on whom) without
   clicking anything. The worker waiting on the coordinator is *not* in Needs you.
2. **Inline actions**: pressing `Allow once` on an escalated permission item lets the
   blocked worker continue and removes the item within ~1 s; `Open` jumps to the agent's
   session tab.
3. **In-place detail**: clicking an agent opens the drawer, the tree above remains mounted
   with every row visible (compressed); clicking the same agent again restores the full
   tree height.
4. **Hierarchy**: a native subagent spawned by the `task` tool appears under the
   coordinator with its own activity line, and its children appear under it.
5. **Workflow gate**: `crew_merge` returns a refusal for a task whose review is pending or
   failed, and succeeds only after the reviewer called `crew_verdict{pass}` with a clean
   checkout. A reviewer that ends without calling `crew_verdict` never produces a pass.
5b. **Verdict and retry**: a QA command exiting non-zero leaves the task `failed` and wakes
   the coordinator with the output tail (no Needs-you item unless escalated); `crew_retry`
   starts attempt 2 in a fresh worktree; a `crew_verdict` call from a session that is not
   the task's reviewer/QA is refused. With `commands: []` the QA stage is labelled
   agent-only.
5c. **Escalation ladder**: a worker `permission.asked` outside its worktree policy does not
   create a Needs-you item — it wakes the coordinator, shows `◯ waiting on coordinator` and
   `⟳ 1 to decide` on the coordinator; `crew_decide` resolves it and the worker continues.
   A worker question (form) is answered by the coordinator with `crew_decide({formID…})`.
   `crew_escalate` from the coordinator creates a Needs-you item and blocks until the
   answer is given in the panel, then returns it to the coordinator.
6. **Worktree isolation**: two developer tasks in parallel edit the same file on separate
   branches without touching the main checkout; both merge cleanly or report a conflict.
7. **Plain language and presence**: `crew_update` from a worker updates its headline and
   adds a Feed entry within ~1 s; a multi-minute tool run shows the tool with an elapsed
   timer and produces no warning or nag; no prompt or doc asks any agent to report on a
   timer; no raw JSON or tool ids appear in tree, feed, or timeline labels.
8. **Quiet when unused**: a normal session without subagents shows the coordinator card
   and nothing else; no `crew.json` file is required; no repo files are created.
9. **Resilience**: restarting the desktop app mid-task shows the same tasks and agent
   states, re-attaches a worker whose session still exists, and keeps a pending
   escalation in Needs you; a deleted worker session leaves the task `stalled` with
   Retry/Abandon and wakes the coordinator; a replayed event id changes nothing; a repeated
   `crew_merge` returns the current state instead of merging twice.
10. **Panel width**: at `props.width` 340–420 px the layout stays readable with no clipped
    primary controls.
11. **Models**: `crew_model({ role: "all", model: "X" })` in chat makes the next dispatch
    use X (shown in the drawer and `crew_status`); an invalid model returns an error
    listing matches; a `crew.json` `model` / `roles.*.model` applies without chat; the
    panel Models popover changes it for the session.
12. **Skills**: each role session loads its `crew-*` skill (its `skill` permission allows
    it; smoke check in `crew_status` shows all registered); a missing skill file logs a
    warning and the role prompt still carries the core rules.
13. **QA with browser**: on a web project the QA agent drives the app in a browser
    (in-app browser / Playwright), captures evidence, and passes evidence paths in
    `checks` with its verdict; `roles.qa.browser: false` turns the browser allowance off.
14. **No token/cost anywhere**: no token counts, cost figures, or usage charts in snapshot,
    panel, feed, or timeline.

## 15. Suggested build order (for the plan)

1. **Spike** — verify every unknown in section 13 in a throwaway desktop plugin (panel load, RPC events, tool-name hook, synthetic wake, plugin skills listing/loading, form bridging, permission reply from handler, QA browser tooling, model catalog).
2. **Server state + observation** — event loop with dedupe, session registry, activity lines, presence, snapshot RPC.
3. **Panel v1** — Overview: Needs you (coordinator's own blockers), tree, summary, detail drawer, live updates.
4. **Quality of life** — Timeline and Feed tabs, keyboard, filters, per-session persistence, titlebar pill, notifications, Models popover.
5. **Roles, skills, config, models** — hidden role agents + permissions, prompts, bundled skills + registration smoke check, `.opencode/crew.json`, `/ship`, `crew_model`, `crew_update`.
6. **Escalation ladder** — worker ask routing, coordinator wake-ups, `crew_decide`, `crew_escalate`, Needs-you escalations, form bridging.
7. **Workflow tools** — `crew_dispatch`/worktrees (`files` overlap refusal), `crew_verdict`, review loop, gated merge, plugin-run QA commands + QA agent with browser/E2E, `crew_retry`, `crew_abandon`.
8. **Recovery** — reconcile on start/hydrate, `stalled` detection, idempotency, storage failure handling, drawer Retry/Abandon.
9. **Hardening and docs** — README (install, config, models, skills, troubleshooting), full acceptance pass.

## 16. Calls made in this document (check these)

- **Names**: package `opencode-crew`, id `crew`, panel "Crew" (`crew.mission`, default keybind `mod+alt+m`), `/ship` command, tools `crew_*`.
- **Panel scope**: one coordinator's tree per session; no cross-project fleet view.
- **No message board**: OpenCode has none; per-agent activity streams + Feed tab replace it.
- **"Five-second" is about the panel, not agent reporting**: activity lines/timers/blocks are
  derived from events automatically; agents may add presence lines with `crew_update` at
  milestones (start, plan change, milestone, blocked, done) and never on a timer. Long
  tools just show an elapsed timer.
- **Escalation ladder (worker → coordinator → human)** (human feedback): worker permissions
  and questions go to the coordinator first; Needs you holds only escalations, the
  coordinator's own blockers, and config errors. `crew_decide` settles worker asks;
  `crew_escalate` blocks until the human answers in the panel (or mirrored form) and
  returns the answer.
- **Failures go to the coordinator first**, not straight to Needs you; `stalled` is a task
  health flag, not a terminal stage.
- **Verdicts are tool calls** (`crew_verdict`), accepted only from the task's reviewer/QA
  session; no verdict = fail.
- **QA is two-part**: plugin runs `roles.qa.commands` (exit codes) and the QA agent must
  also pass; `commands: []` default (no implicit `npm test`), shown as "agent-only".
- **QA is equipped for computer/browser use and E2E**: bundled `crew-qa-e2e` skill,
  browser tools allowed (`roles.qa.browser: true` default), Playwright specs, evidence in
  `checks`.
- **Bundled role skills** (human feedback): `crew-orchestrate`, `crew-research`,
  `crew-develop`, `crew-review`, `crew-qa-e2e`; registered via `ctx.skill.transform`,
  loaded by `@mention` in role prompts/briefs, allowed by `skill` permission for `crew-*`,
  smoke-checked in `crew_status`.
- **Models per role** (human feedback): precedence session override > `roles.<role>.model`
  > top-level `model` > coordinator's model. `crew_model` tool for chat ("use X for all
  crew agents"), panel Models popover, validated against the catalog, applies next
  dispatch.
- **No token or cost tracking anywhere** (human feedback).
- **Recovery** (human feedback): persisted per-root state with schema version, write
  before publish, event-id dedupe, startup/hydration reconcile, `stalled` tasks with
  Retry/Abandon, explicit failure table (8.9); nothing requires starting over.
- **`crew_retry` is the way out of `failed`/`stalled`**; `crew_qa` as a standalone tool is
  dropped. `done` / `abandoned` are terminal.
- **`crew_dispatch.files` is an ownership claim** (overlap refused); no `worktree?` input
  (developers always get a worktree, researchers never).
- **Global install, hidden role agents**, per-project config only in `.opencode/crew.json`.
- **Role permission posture: worktree-scoped trust** (human chose option A; then said go
  with my pick): unattended inside the worktree boundary (edits in the task worktree,
  dev/test/build/check commands, read-only git); anything outside falls to `ask`, which
  now routes to the coordinator first, human only if escalated.
- **Windows first, cross-platform by construction.**
- **TUI view out of scope for v1.**
