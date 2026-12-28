# Bough Mission Control panel — implementation plan

**Goal:** Replace the card-list Mission Control Overview with the Bough board
(design reference: `docs/ui-concepts/more.html`, board F): a warm decision + tasks
+ inspector rail on the left of a top-down "bough" tree whose coordinator hub
splits by curved branches into two spines of agent beads. Panel target width is
960 pt (~50% of a 1920 display), responsive to `props.width` / `props.height`.

**Constraints that stay true**

- Minimal text: role/state are icons + colour; no role chips, model chips, task-id
  chips, filter chips, or search field visible by default.
- Calm charcoal/graphite, hairlines, no glow. Brass only for human decisions and
  blocked branches (plus ready-to-merge task ticks, as in the mockup). Sage for done,
  steel for working, danger for failed.
- Timers/commits/details live in the on-click inspector / full detail view, not in
  the default tree or card.
- Every existing capability keeps working: inline needs actions (allow/deny/answer/
  dismiss), search + filter, collapse, keyboard nav (`Esc`, arrows, `Enter`, `n`/`N`,
  `/`), Models card, Timeline and Feed tabs, full agent detail (feed, files, report,
  sparkline, retry/abandon, copy, stop, open chat), loading/error/empty states,
  online persist and error banners.

## Tasks

### Task 1 — Pure Bough logic (`gui/lib/bough.ts`) + tests (`test/gui/bough.test.ts`)

TDD: write tests first, watch them fail, then implement.

- Geometry constants: `BOUGH_RAIL_WIDTH = 308`, `BOUGH_HEADER_HEIGHT = 58`,
  `railWidth(panelW)`, `treeWidth(panelW)`.
- `boughColumns(snap, rows, collapsed)` → `{ hub, left, right, total }`:
  hub is the coordinator/root agent (kept even when filtered out); visible
  non-hub rows alternate left/right at top level; descendants inherit their
  visible ancestor's side and `level` = number of visible non-hub ancestors;
  collapsed + descendant counts carried for the expand/collapse chip.
- `agentTone(state, waitingOn)` → `blocked | working | done | failed | idle`;
  `nodeRadius(tone)` → 26/24/21/22/19.
- `nodeLines(agent)` → `{ wait?, detail?, sub? }` keeping only the sublines the
  mockup allows: blocked → "Waiting on coordinator" / "Needs you" + the
  stripped question/approval; working → activity line; done/idle → none.
- `boughLayout(input)` → pure geometry: hub (x, y, r), forkY, left/right spine x,
  node placements (x, y, r, level), content height (grows when nodes exceed the
  viewport), trunk / branch / spine / sub-branch SVG path strings, branch tone,
  selected halo list.
- `taskProgress(task)` → five tick states (plan, build, review, merge, qa) and a
  row state (`done | active | ready | failed | stalled`) from `CrewTask`.
- `pendingDecisionsLabel(n)`, `hiddenDescendantCount(agents, id)`.

### Task 2 — Palette + small view pieces

- `gui/theme.ts`: add `BOUGH` palette constants (brass / sage / steel / hairlines /
  disc fills from the mockup) and `roleIcon(role)`; keep semantic tokens for
  surfaces and body text.
- `gui/view/NeedsYou.ts`: rewrite as the warm rail card. One block per need: brass
  diamond + title + dismiss `×` (only when dismissable) + detail line (truncated)
  + actions (permission: Allow once / Deny; question/escalation: options or Open;
  config: Open file). No elapsed timers in the card.
- `gui/view/Rail.ts`: tasks list (title + state icon + 5 tick bars, clickable to
  the task's worker) + compact inspector (name, `role · state`, what line,
  Open chat / Stop / full-details toggle). Inspector hidden when nothing selected.

### Task 3 — Bough tree view (`gui/view/BoughTree.ts`)

- `ui.canvas` draws trunk, curved branches (tone = blocked > working > neutral),
  spines, indented sub-branches, selected halos. Overlay boxes pinned at geometry
  positions render discs (role icon + state badge / working ring), hub disc,
  pending-decision badge, name and allowed sublines, and the collapse `−` / `+N`
  chip for nodes with children. Labels face inward; right labels right-align.
- Empty / no-match text sits in the tree area; no agent shows under the hub.

### Task 4 — Overview rework (`gui/view/Overview.ts`, `gui/init.ts`)

- `gui/init.ts`: `AddPanel` width 960 + `wide: true`; runtime `searchOpen` and
  `detailsOpen` per panel state; reset `detailsOpen` on tab change / closed
  selection; pass props to `renderOverview`.
- Header (58 px): brand mark, session title, live dot, custom underline tabs
  (Overview / Timeline / Feed), search icon, models icon.
- Search strip appears below the header only when search is open or a
  query/filter is active: filter chips + search field + close.
- Overview body: rail (308 px, hairline right edge) + tree wrapper. Details toggle
  swaps the tree area for the full `renderDetailDrawer`; the rail inspector stays
  so the compact view returns on close. Models card shows at the top of the rail
  when toggled. Timeline/Feed keep rendering full width.
- Keyboard: `Esc` closes details, then selection, then clears search/filter, then
  closes search; arrows/Enter/n/N// unchanged. Delete unused `AgentTree.ts`.

### Task 5 — Verify, document, commit

- `npm test`, `npm run typecheck`; add tests for every new pure helper.
- Live check in OpenCode Desktop (restart so the new panel width + views load):
  screenshot Bough with seeded crew state, exercise node select, inspector,
  details overlay, needs card action, search strip, Models card, Timeline/Feed,
  collapse, keyboard. Fix visual issues.
- Update `docs/acceptance.md` / README notes for the Bough panel, commit.
