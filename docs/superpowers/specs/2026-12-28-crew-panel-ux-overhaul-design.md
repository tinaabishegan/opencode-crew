# Crew panel UX overhaul — task plan, quieter updates, richer agent tree (design)

**Why:** In the live session `ses_d4815c8c4ffdRO9s3FrvaEcaVr` the Bough panel
told the truth but hid the story: the rail only showed dispatched tasks as a
truncated title plus five gate ticks (no plan, no queued tasks, no progress
percent, no status detail), every agent was labelled with a session slug
(`@stage-0-task-1-scaffold-app-env`, `@review-t-1`, `@qa-t-1`) and said
nothing about its goal or progress, and the feed was dominated by 103 status
lines ("started working"/"Finished working") and 62 report snippets, 148 of 200
entries from the coordinator alone.

## Goals

1. **Plan first.** The coordinator declares the full task list up front with
   `crew_plan({ heading, tasks })`. Queued tasks exist in the snapshot as
   `stage: "queued"`, so the panel shows future work before dispatch.
   `crew_dispatch({ taskID })` starts a planned task; dispatch with
   `title`+`brief` still works for unplanned work.
2. **Task progress panel.** The rail leads with the plan heading sentence
   ("I'll build the redesign…") and a live milestone headline ("T-4 review
   round 1 started."), an overall progress bar with percent and done/total,
   then a vertical checklist: done check / in-progress spinner / queued circle
   / failed or stalled icon, wrapped task title, per-task percent and progress
   bar, and a plain status line (`done + QA passed`, `review running (round 1)`,
   `queued`, `building`, `QA running`, `review passed — ready to merge`).
3. **Quieter updates.** Only meaningful state changes reach the feed: drop
   automatic start/finish status chatter and coordinator narration reports;
   keep presence (`crew_update`) milestones, gates, dispatch, failures and
   worker reports. Tighten the presence rule in prompts/tool descriptions/skills
   to milestones only (plan change, blocker, milestone, finish).
4. **Richer agent tree.** Each node shows the role name (normal role label:
   `developer`, `reviewer`, `qa`, `devops`, `researcher`, `coordinator`), its
   task id, its **goal** (task title), **now** (live activity / presence /
   fresh final summary) and **progress** (task percent + mini bar). Agent labels
   in the tree, drawer, feed, timeline and asks use role names instead of
   session slugs.
5. **Better graph animations.** Working nodes get an orbiting activity ring and
   a soft pulse; blocked nodes pulse brass; the hub shows coordinator activity
   and plan progress; task rows use the host spinner for active work; reduced
   motion turns loops off.

## Non-goals

- No change to the seven role skills' content beyond the stricter presence
  wording and the plan step in `crew-orchestrate`.
- No new cost/token/usage fields.
- No redesign of the Timeline or Feed tabs beyond role-name labels and the
  reduced feed volume.

## Approaches considered

- **A. GUI-only enrichment (derive plan/status from existing agents/tasks).**
  Cheap, but cannot show queued/future tasks and cannot stop the feed flood at
  the source. Rejected.
- **B. Server plan + status model, GUI task panel and rich nodes (chosen).**
  `crew_plan` + queued stage + snapshot `planHeading`, feed noise removed in the
  reducer, GUI pure helpers (`gui/lib/plan.ts`) compute per-task percent, status
  text, headline and agent goal/doing/progress. Bough geometry keeps twin spines
  with wider inward labels.
- **C. Replace Bough with a task-first board (the earlier "Briefing" concept).**
  Strong for tasks but throws away the agent graph the user still wants
  ("richer agent tree", "better graph animations"). Rejected.

## Parts

- **Server:** `src/crew/types.ts` (`queued` stage, `planHeading`),
  `tasks.ts` (`newPlannedTask`), `state.ts` (feed pruning + snapshot field),
  `roots.ts` (persist/restore `planHeading`), `engine.ts` (`plan`, planned
  dispatch, status line), `src/tools.ts` (`crew_plan`, dispatch schema),
  `prompts.ts` (+ skills) plan and presence guidance.
- **GUI pure logic:** `gui/lib/types.ts`, `gui/lib/roles.ts`,
  `gui/lib/plan.ts` (new), `gui/lib/bough.ts` (queued ticks, wider labels),
  `gui/lib/selectors.ts` (role-based drawer title).
- **GUI views:** `gui/view/Rail.ts` (task progress panel), `gui/view/BoughTree.ts`
  (rich labels, animations), `gui/view/Overview.ts` (memo versions, imports),
  `gui/view/Feed.ts`, `gui/view/Timeline.ts`, `gui/view/DetailDrawer.ts`,
  `gui/view/NeedsYou.ts` (role labels), `gui/theme.ts` (tones/palette helpers).

## Decisions made on our own

- `crew_plan` replaces any still-queued tasks when called again; dispatched and
  terminal tasks are untouched and numbering continues after the highest id.
- Task percent is stage-based: queued 0, building 15 (30 on a retry/fix round),
  reviewing 55, review_passed 70, merging 80, qa_running 90, done 100; failed
  keeps the percent of the stage where it failed.
- Status strings use lowercase role vocabulary and short sentences; detailed
  activity lives on a secondary line.
- Old `AgentNode.name` values stay in the server model for compatibility with
  host session titles and existing tools; the panel displays role labels with
  the task id.
