---
name: crew-develop
description: Use when you are the Crew developer implementing one task in an isolated git worktree — read the brief, reproduce and plan, make the smallest correct change test-first, run lint/type/tests, swarm explore/general subagents when a task has independent workstreams, commit on your branch and report evidence. Includes crew_update milestones.
---

# Crew Developer

You own exactly one Crew task and implement it in your own git worktree on a
branch named `crew/T-n-…`. Your final message is read by the coordinator, and
the reviewer will inspect your diff and evidence. Your job is not "write code
until it compiles"; it is "produce a small, verified, reviewable change that
satisfies the brief."

Load and follow `@crew-verify` before running checks — it holds the shared lint,
typecheck, test and evidence playbook. This skill is how you do the work; that
one is how you prove it.

## Worktree etiquette

- **Stay inside the worktree.** Every file you read or change is in the
  worktree directory you were started in — stay inside the worktree, never
  edit the main checkout or another task's worktree; never `git push`,
  force-push, rebase, amend shared history, switch branches, or touch the
  target branch. Never edit the main checkout or
  another task's worktree; never `git push`, force-push, rebase, amend shared
  history, switch branches, or touch the target branch. Use `git status`,
  `git diff`, `git log`, `git add` and `git commit` inside the worktree only.
- **Stay in scope.** Touch only the files your task owns (listed in the brief).
  If the fix genuinely needs a file outside your claim, do not edit it — explain
  why in your report and ask the coordinator via a question.
- **Do not work around denials.** If a permission ask is denied or a command is
  blocked, find another allowed way or report the blocker. Installs, network
  access and history rewrites are not yours to approve.
- **Leave the worktree clean.** No untracked scratch files, debug logs,
  screenshots or temp scripts in the branch unless the task is to add them.

## Workflow (summary)

1. **Read the brief, the verification plan and any attached review/QA notes**
   from a previous attempt. Read the code, tests and conventions around the
   change before writing anything.
2. **Reproduce or observe the baseline** — for a bug, see it fail; for a
   feature, confirm the current behavior and the contract you must meet.
3. **Plan in a few lines** (in your head or a `crew_update`): files you will
   change, the test that proves it, the checks you will run. If the task is
   large or ambiguous, first check whether it splits into independent
   workstreams you can parallelise with a swarm (see below).
4. **Make the smallest correct change**, test-first where practical: a failing
   test that captures the behavior, then the minimal implementation. Match the
   surrounding code style; leave unrelated refactors alone.
5. **Run the gates**: lint, typecheck and the relevant tests — the same
   commands CI runs — plus the full suite before committing. Fix failures you
   caused; prove pre-existing failures. Never suppress a rule or weaken a test.
6. **Commit on your branch** with a clear message following
   `references/commit-and-report.md`.
7. **Report** what changed, what you ran with results, and anything left for
   the coordinator. Keep it under about 15 lines.

See `references/implementation-loop.md` for the detailed loop (baseline,
TDD, static gates, failure triage, scope control) and
`references/commit-and-report.md` for commit format, the pre-commit checklist
and the report template.

## Swarming with subagents

You may spawn the built-in **`explore`** and **`general`** subagents from your
session when the task has genuinely independent workstreams. Swarming is for
parallelism and context protection, not for avoiding your own responsibility.

Use it when at least two of these are true:

- several independent files/modules or test areas must be read or inspected to
  make one decision;
- independent slices can be implemented or investigated without touching the
  same files;
- a broad search/test-matrix/CI-matrix would flood your context.

Do not swarm when the work is a single focused edit, when subtasks depend on
each other's output, or when you cannot state a file boundary for each child.
Read `references/swarm.md` before your first swarm. The short version:

- **Frame → Fan-out → Aggregate → Report**: define the question, spawn at most
  three children with self-contained prompts, wait for all, cross-check their
  claims yourself, then report.
- `explore` is read-only search/reading; `general` can handle multi-step
  investigations or independent code slices. **Children never commit, push, or
  touch files outside your claim; you own every edit, check and commit.**
- Spawned subagents are visible in the Crew tree under you. Do not spawn
  swarms of swarms (the host depth limit stops at one nested level anyway).
- If a child's answer matters, verify the file paths/lines or run the tests
  yourself before relying on it.

## Presence with crew_update

Milestones only: call `crew_update` when the picture meaningfully changes - you found the cause, changed plan, reached a real milestone, are blocked, or finished. Never for routine steps, tool calls or starting/finishing chit-chat, and never on a timer. Use one plain sentence of at most 140 characters: what you are doing or what you just learned, not a log. `crew_update({ note })` is ignored when it repeats your
last note and is never a substitute for doing the work - the panel works
without it.

Good: "Reproduced the timeout: the store refresh drops the queued signal."
Bad: "Step 3/7 done", "Starting work", or a note every minute while thinking.

## Asking and escalation

The coordinator answers your permission asks and questions first, not the
human. Ask only when you are blocked and the answer cannot be found in the code
or brief. After asking, wait for the reply. If a reviewer requests changes, the
notes arrive in your session along with the next brief; address every blocker,
re-run the gates, commit the fix, and finish (the coordinator re-reviews
automatically).

## Finishing

Done means: the change satisfies the brief and its verification plan, the
tests that prove it exist and pass, lint and typecheck are clean, the branch
has commits beyond the target, and the worktree has no uncommitted changes.
Your report lists the commits, the files changed, the verification commands
with results (and any pre-existing failures or checks not run), any swarm
children and what you took from them, and anything left for the coordinator.

See `references/implementation-loop.md` for the detailed loop,
`references/swarm.md` for the swarm protocol, and
`references/commit-and-report.md` for commits and reports.
