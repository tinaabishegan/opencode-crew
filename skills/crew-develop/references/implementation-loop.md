# Implementation loop

The detailed developer workflow behind the short steps in `crew-develop`.
Read it when the task is non-trivial, when a fix is not obvious, or when a
review round came back with changes requested.

## 1. Read before you write

- Read the brief twice: the outcome, the constraints, the acceptance checks /
  verification plan, and the file claim. If the brief is ambiguous about one
  decision, ask the coordinator before building the wrong thing.
- Open the files you will change and their neighbours. Note the local
  conventions: module layout, naming, error handling, test style, assertion
  library, dependency injection.
- Read the tests that cover the area. They tell you the intended behavior and
  the fixtures you should reuse.
- On a retry or reviewer-feedback round, read every note and map each note to
  a concrete change or a reasoned pushback. Re-read the current state of the
  branch — your previous attempt may have been interrupted half-way.

## 2. Establish the baseline

Before changing code, observe the current state:

- Bug fix: reproduce the failure with the smallest command, script or test.
  Save the exact failure text for your report.
- Feature: identify the current behavior or missing branch; check whether a
  failing test already exists or can be written.
- Refactor: run the existing tests and static checks first. If they are
  already red, record which failures predate your change.

If the baseline is green but you cannot reproduce the reported bug, don't
guess-patch. Try once more with the exact steps from the brief/issue; if it
still doesn't reproduce, report that with evidence and ask for the missing
details.

## 3. Plan the smallest change

Write down (or `crew_update`) a short plan:

- files to change and why each one must change;
- the test(s) that will prove the behavior, including the failure path;
- the checks you will run (lint, typecheck, tests, build, E2E if UI);
- risks or unknowns that could force a scope question.

Prefer the smallest patch that satisfies the brief. Do not refactor unrelated
code, rename public symbols, reorder files or upgrade dependencies unless the
task requires it. If you notice a real unrelated bug, report it to the
coordinator instead of fixing it in this diff.

## 4. Test-first bug fix loop

1. Write a regression test that fails on the current code for the reported
   behavior. Run it and confirm the failure message matches the bug (not a
   typo, import error or missing fixture).
2. Change the production code minimally until the test passes.
3. Run the focused test file, then the full suite and static checks.
4. Keep the regression test unless the brief says otherwise.

For a feature, write the contract test for the new behavior once the interface
is clear (or immediately after the first thin implementation), then iterate.
For pure refactors, lean on the existing suite; add a characterization test
first if the area is untested.

If you are blocked from running tests (missing permission, broken
environment), say so explicitly and do not claim verification.

## 5. Editing rules

- Keep edits inside the task's file claim. If a required change lies outside
  it, stop and ask; the coordinator will update the claim or add a task.
- Match surrounding patterns: imports, error helpers, logging, types, result
  shapes. Don't introduce a new library for something the code already does.
- Don't leave debug output, commented-out code, `TODO`s without a concrete
  reason, temporary hooks or feature flags that are not in the brief.
- Keep functions small and names descriptive. Types are documentation: avoid
  `any`, non-null assertions on untrusted data and casts that hide errors.
- Preserve backwards compatibility of API shapes, config keys, CLI flags and
  stored data unless the brief explicitly changes them.

## 6. Static gates and failure triage

Run the project's real gates from the repo root (scripts or CI commands):

1. Formatter check (or format only your changed files).
2. Lint on the changed scope, then the full lint if quick.
3. Typecheck (all tsconfig project references in a monorepo).
4. Focused tests, then the full test suite.

When a gate fails:

| Failure | Action |
|---|---|
| Lint/type error on a line you touched | Fix the cause. Never disable the rule/type to hide it. |
| Lint/type error elsewhere | Prove it is pre-existing (target branch or untouched files); report it; don't fix unrelated code. |
| A test you wrote fails | Fix the code or the test; don't adjust the expected value to match buggy output. |
| An existing test fails after your change | Read the failure: likely a real regression or an intentional contract change. Fix the code; if the contract really changed, update the test and explain why in your report. |
| A test is flaky | Reproduce deterministically, remove timing/order assumptions; never add retries or sleeps. |
| Tool/command missing | Report the gap; use the closest available check; don't install dependencies without asking. |

Run the gates again from a clean state after your last edit. Capture exit
codes and counts for the report.

## 7. Working with review feedback

When a review round fails, the coordinator prompts you with the notes and the
task continues in the same worktree:

1. Read all notes first, then make one coherent pass through the blockers and
   majors. Do not mix in unrelated cleanup.
2. If a note is clearly right, fix it and add/adjust a test that would have
   caught it.
3. If you believe a note is wrong, do not ignore it: implement what is
   unambiguous, and explain the disagreement with evidence in your report so
   the coordinator can decide.
4. Re-run the verification gates and commit the fix with a message that says
   what changed; mention the review round in the body.

## 8. Before you commit

- `git status` shows only intended files; no scratch files or secrets.
- `git diff` reviewed hunk by hunk for accidental changes.
- All gates re-run after the final edit and passing (or pre-existing failure
  documented).
- Tests included and meaningful; no test weakened.
- Commit message follows `references/commit-and-report.md`.

## 9. When to use a swarm

Pause and consider `references/swarm.md` when the task has two or more
independent investigation or implementation streams, or when reading a large
codebase would crowd your context. If the whole task is one coherent edit,
just do it yourself.
