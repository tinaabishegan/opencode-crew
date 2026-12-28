# Crew panel UX overhaul — implementation plan

**Goal:** ship Crew `1.3.0` with planned/queued tasks, the task progress panel,
quieter feed/presence, role-based labels, rich agent nodes and animations.

1. **Server model + plan tool**
   - `TaskStage` + `queued`; `CrewSnapshot.planHeading`; persist/restore heading.
   - `newPlannedTask`; `canMerge` queued message.
   - `engine.plan` (`crew_plan`), `dispatch({ taskID })` starts a queued task,
     validates title/brief only for unplanned dispatch, feed text by role/task.
   - `tools.ts`: add `plan`, relax dispatch schema, tighten update description.
   - `prompts.ts`: `crew_plan` step, milsestone-only presence, sparse narration.
   - Skills: update presence wording in orchestrate/develop/devops/research and
     plan step in orchestrate.
2. **Quieter feed**
   - Stop pushing start/finish status entries; skip coordinator report entries;
     keep worker reports, dispatch, gates, presence updates, failures.
   - Keep `activity` readable (no mid-word first-sentence excerpt when presence
     exists; trim report buffer at a word boundary).
3. **Server tests**
   - Update state/feed/runtime/dispatch/tool-list expectations.
   - New `test/crew/plan.test.ts`: plan → queued snapshot + heading; dispatch by
     taskID; replan replaces queued only; dispatch refuses done/unknown; status
     lists queued; abandon queued; persistence round-trip; report cleaning.
4. **GUI pure helpers**
   - `gui/lib/plan.ts`: `taskPlanView`, `planSummary`, `agentLabel`,
     `agentGoal`, `agentDoing`, `agentProgress`, `feedAgentLabel`; tests in
     `test/gui/plan.test.ts`.
   - `gui/lib/bough.ts`: queued ticks/state, label width geometry; tests updated.
   - `gui/lib/roles.ts`: lowercase `qa`; tests updated.
   - `selectors.ts` drawer title uses role label + task id (test updated).
5. **GUI views**
   - `Rail.ts`: task plan header + headline + overall bar + checklist rows with
     icons, wrapping title, percent, per-task bar, status/detail.
   - `BoughTree.ts`: role+task line, goal, now, mini progress in each label;
     orbiting ring/pulse animations; hub goal/now/overall progress; wider edge.
   - `Overview.ts`: memo versions include planHeading/tasks/agent summaries.
   - `Feed.ts`, `Timeline.ts`, `DetailDrawer.ts`, `NeedsYou.ts`: role labels.
6. **Verify + docs**
   - `npm test`, `npm run typecheck`; bump version 1.3.0; README + acceptance
     notes; live snapshot check if host reload is safe; commit.
