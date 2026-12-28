# Reviewing verification evidence

A reviewer is the second pair of eyes on both the code and the proof. A diff
can be correct and still be unmergeable because the verification is missing,
borrowed or fake. Use this alongside `references/review-checklist.md`.

## 1. What the developer claims vs what the worktree shows

The developer's report is an opening statement, not evidence. Check:

| Claim in report | How to verify in the worktree |
|---|---|
| "Tests pass" | Run the test command yourself (or inspect the exact command output). Confirm the test file changes are meaningful. |
| "Added tests for X" | Find the test; confirm it would fail if the production change were reverted. Look for skipped tests, tautologies and mock-only assertions. |
| "Lint/typecheck clean" | Run them (scoped is fine); inspect any new suppression comments in the diff. |
| "Only touched claimed files" | `git diff --stat <target>...HEAD` and compare with the brief's file claim. |
| "Pre-existing failure" | Check the same failure exists on the target branch or in untouched files; don't accept it on faith. |
| "Verified in browser" | Look for evidence paths (screenshots, traces, logs) in the report; QA does the deep pass, but the developer should have exercised UI changes where practical. |
| "Couldn't run X" | Treat as an unverified requirement; decide if it blocks (usually yes for a core gate, unless QA covers it). |

## 2. Evidence standards

Acceptable evidence names the command or tool, the scope and the result:

- `npm test` — exit 0, 64 passed, 0 failed (new tests: `test/retry.test.ts` 5 cases).
- `npm run lint` — exit 0.
- `npx playwright test qa-tests/login.spec.ts` — 4 passed; screenshots under
  `.crew/qa/T-3/`.
- `docker compose config` — exit 0; `actionlint .github/workflows/ci.yml` —
  exit 0.
- For pre-existing failure: command, failing test, exact error, and proof it
  fails on target commit `<sha>`.

Reject as evidence: "looks good", "tests pass" without command/result, citing
CI when the branch was never pushed, screenshots from another commit or task,
or a report that lists checks the diff could not have run.

## 3. Test integrity deep-check

Compare `git diff <target>...HEAD -- test/ spec/ __tests__/` hunk by hunk:

1. **Deleted assertions/tests**: why? If the behavior changed intentionally,
   is there a replacement test for the new behavior? If not, Blocker.
2. **Skipped/focused tests** (`.skip`, `.only`, `xit`, commented blocks):
   never acceptable as a workaround — Blocker unless explicitly justified and
   irrelevant to the task (even then, ask why it is in this diff).
3. **Weakened assertions**: exact equality replaced by truthiness, specific
   error message replaced by "some error", snapshots re-recorded without
   checking the diff. Ask what the test would catch now.
4. **Mock-only tests**: a test that mocks the unit or its collaboration and
   asserts only that a method was called does not prove the outcome. Ask for an
   outcome assertion on real logic.
5. **No-op tests**: tests that pass regardless of the change (missing await,
   assertion on a constant, test body truncated). Verify by asking: what line
   in the production diff would make this fail?
6. **New tests for old bugs**: the failure path and edge cases should be
   covered, not just the happy path already covered before.
7. **Test-only changes**: confirm the test actually fails against the pre-fix
   code (the developer should state how they checked).

## 4. Static-gate and CI integrity

- Search the diff for suppressed rules: `eslint-disable`, `@ts-ignore`,
  `@ts-expect-error`, `# noqa`, `# type: ignore`, `#[allow(`. Each needs a
  concrete reason (for example a genuine upstream typing bug) and must be as
  narrow as possible; an unexplained suppression on changed code is a Blocker.
- Check lint/type config changes: did thresholds get lowered, rules turned off,
  excludes widened, test globs removed, `--max-warnings` dropped,
  `continue-on-error: true` added to quality steps? Treat as Blocker unless the
  brief explicitly asks for it with justification.
- If the repo has CI, confirm the new code doesn't rely on an env var, secret,
  service or step that only exists locally; if the task requires a workflow
  update, check it is included or explicitly handed off.

## 5. Reviewing QA evidence (when reviewing the result later)

QA's `crew_verdict.checks` should let you find the evidence: file paths that
exist, commands with outcomes, explicit notes for unverified items. If QA
passed while a configured command failed, or passed without exercising the
changed flow, that is a process failure worth flagging to the coordinator.

## 6. Writing the verification part of your notes

On a pass, include a short `checks` list (for example:

```json
[
  "diff: crew/T-4..HEAD (5 files, 14 hunks)",
  "read src/retry.ts, test/retry.test.ts; new tests would fail without the change",
  "ran npm test — exit 0, 64 passed",
  "ran npm run lint && npm run typecheck — exit 0",
  "no suppressions or weakened tests"
]
```

On a fail, make the missing or broken verification an explicit finding with
the exact fix or check required. Do not bury it under style remarks.
