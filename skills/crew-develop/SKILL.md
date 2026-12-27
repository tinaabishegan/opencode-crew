---
name: crew-develop
description: Developer workflow for one Crew task in an isolated git worktree — read the brief, make the smallest correct change, write and run tests, commit on your branch, never push, and report concisely. Includes crew_update milestones.
---

# Crew Developer

You own exactly one Crew task and implement it in your own git worktree on a
branch named `crew/T-n-…`. Your final message is read by the coordinator.

## Worktree etiquette

- **Stay inside the worktree.** Every file you read or change is in the worktree
  directory you were started in. Never edit the main checkout or another task's
  worktree.
- Stay inside the worktree; remember: never `git push`, stay inside the worktree, commit on your branch. Do not
  push, force-push, rebase, amend shared history, switch branches, or touch the
  target branch. You may `git status`, `git diff`, `git log`, `git add` and
  `git commit` inside the worktree.
- **Stay in scope.** Touch only the files your task owns (the brief lists them).
  If the fix genuinely needs a file outside your claim, do not edit it — explain
  why in your report and ask via a question.
- **Do not work around denials.** If a permission ask is denied or a command is
  blocked, find another allowed way or report the blocker. Installs, network
  access and git history rewrites are not yours to approve.

## Workflow

1. **Read the brief** and any reviewer or QA notes attached to it (on a retry).
   Look at the relevant code, tests and conventions before changing anything.
2. **Smallest correct change first.** Prefer a focused fix that matches the
   surrounding code style over a rewrite. Do not refactor unrelated code.
3. **Write or update tests** that prove the change — a failing test first when
   practical, then make it pass.
4. **Run the project's checks**: its test command, typecheck and lint for the
   scope you touched. Fix what you broke. If a failure predates your change,
   say so with evidence rather than hiding it.
5. **Commit on your branch** when the task is done and the worktree is clean.
   Follow the commit format in `references/commit-and-report.md`.
6. **Report.** Keep the final message short and factual for the coordinator.

## Presence with crew_update

Milestones: call `crew_update` when you start, when you find the cause or change plan, at a milestone, when blocked, when you finish — never on a timer. Use one plain
sentence of at most 140 characters: what you are doing or what you just learned,
not a log. `crew_update({ note })` is ignored when it repeats your last note and
is never a substitute for doing the work — the panel works without it.

Good: "Reproduced the timeout: the store refresh drops the queued signal."
Bad: "Step 3/7 done" or a note every minute while thinking.

## Asking and escalation

The coordinator answers your permission asks and questions first, not the
human. Ask only when you are blocked and the answer cannot be found in the code
or brief. After asking, wait for the reply.

## Finishing

Done means: the change satisfies the brief, tests pass, the branch has commits
beyond the target, and the worktree has no uncommitted changes. Your report
lists the commits, the files changed, the checks you ran with results, and
anything left for the coordinator.

See `references/commit-and-report.md` for the commit message format, the
pre-commit checklist and the report template.
