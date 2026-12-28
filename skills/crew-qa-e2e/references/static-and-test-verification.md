# QA layer: independent static checks and test-integrity audit

QA is not "the plugin's test command exited 0, so pass." A green command can
mean the tests were weakened, the lint gate was skipped, or the tests never
covered the changed path. Verify the verification itself.

## 1. Re-run the repo's real gates

Read `package.json` scripts and CI workflow (`.github/workflows/*.yml`,
`.gitlab-ci.yml`, `Makefile`), then run the gates that cover the merged change
in the merged checkout:

```sh
# examples — use the repo's actual scripts
npm run lint
npm run typecheck
npm test
npm run build            # if the task touches build inputs/packaging
npx prettier --check <changed files>
```

- Prefer the exact CI command and working directory; check the version matrix
  if the change touches tooling.
- If `roles.qa.commands` ran only `npm test`, independently run lint and
  typecheck (or note explicitly why a gate does not exist).
- If a gate is unavailable (missing tool, denied permission), say so in notes;
  do not silently drop it from the evidence.
- Focused checks first (the changed package/test file), then the full gate if
  time allows. Capture exit codes and pass/fail counts.
- If lint/type errors exist only on untouched legacy files, verify against the
  merge parent (`git show <merge-commit>^:path` or a temp worktree) to prove
  pre-existing; report it as a non-blocking note with evidence. Errors on
  changed lines or new files are failures.

## 2. Audit the test diff

Get the task's merged diff and read the test changes as carefully as the
source changes:

```sh
git log --oneline -5
git show --stat <merge-commit>
git diff <merge-commit>^1 <merge-commit> -- ':(glob)**/*test*' ':(glob)**/*spec*' ':(glob)**/__tests__/**'
```

Look for these failure signals:

| Signal | Why it matters |
|---|---|
| Deleted or commented-out tests/assertions | Coverage silently removed |
| `test.skip` / `it.skip` / `xit` / `.only` / `describe.skip` | A failing path is hidden or focused |
| `expect(true).toBe(true)`, `assert true`, empty test bodies | Tautology that cannot fail |
| Expectations loosened (`toEqual` → `toBeTruthy`, exact string → regex too broad, snapshot added/updated without review) | Test passes for wrong output |
| Mocking the unit under test, asserting only "was called" | Verifies wiring, not behavior |
| `--passWithNoTests`, `--retries`, retry loops, sleeps to pass | Masks failures/flakes |
| Skipped lint/type gates, `continue-on-error: true` on quality steps, new `eslint-disable`/`@ts-ignore`/`# noqa`/`#[allow]` without rationale | The gate was weakened |
| Test expectations changed to match new buggy behavior | The bug is now enshrined |
| New tests that cannot fail on the old code (assert only existence/type) | No regression protection |

Also check the **source diff** for hidden shortcuts: `eslint-disable`,
`@ts-ignore`/`@ts-expect-error` without a demonstrated compiler error,
`any`/casts that bypass types, feature flags enabled/disabled to hide the
change, `process.env` checks that branch around the new behavior in tests,
and CI config changes that lower standards.

For any suspicious change, compare against the merge parent:

```sh
git show <merge-commit>^1:path/to/test.ts | head -n 80
git diff <merge-commit>^1 <merge-commit> -- src/changed.ts
```

Decide: was the changed test wrong before (and fixed for a stated reason), or
was it weakened to pass? Only the first can be acceptable; note the second in
`notes` and fail.

## 3. Prove the key tests can fail

For the main regression test or a new focused test:

- If time and the environment allow, create a temporary worktree at the merge
  parent (`git worktree add --detach /tmp/qa-parent <merge-commit>^1`) — or a
  temp copy — and run the new test against the old code where practical; it
  should fail. Do not modify the merged checkout. Remove the temp worktree
  afterwards (`git worktree remove`).
- If a pre-fix run is impractical (for example missing fixtures, database
  setup), read the new test and map each assertion to the exact changed lines
  in `git diff <merge-commit>^1 <merge-commit>`. If the assertions would pass
  with the old code, the test is not proving the change.

State in `notes`/`checks` which approach you used.

## 4. Map requirements to checks

Take the task brief/requirements from your prompt and build a quick table:

| Requirement | Static/test check | E2E check | Evidence |
|---|---|---|---|
| e.g. "rejects expired tokens" | `test/auth.test.ts` › expired token | login flow with expired token | `.crew/qa/T-3/expired.png` |

If a requirement has no check at all, that is a gap: add a focused QA check
where feasible; otherwise fail with "requirement X unverified". If the table
is empty because the brief is vague, verify the changed behavior from the
diff and say what you inferred.

## 5. Report

In `notes`, summarise:

- plugin-run commands and their outcomes;
- which gates you independently ran and their results (lint, typecheck, tests,
  build, format), including pre-existing failures with evidence;
- the test-integrity audit conclusion (e.g. "test diff reviewed: no skipped,
  deleted or weakened assertions; new tests assert return values and edge
  cases");
- anything unverified and why.

In `checks`, include the commands with results, the diff range inspected, key
changed file paths, and evidence artifact paths. Do not list a check you did
not actually run.
