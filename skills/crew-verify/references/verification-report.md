# Verification reports and evidence

A verification report lets the coordinator, reviewer or user decide whether a
change is done without re-running everything themselves. It states what was
checked, how, and what happened — including what could not be checked.

## What counts as evidence

| Evidence | Good form | Not evidence |
|---|---|---|
| Command result | command, exit code, counts (`npm test` — exit 0, 64 passed, 0 failed) | "tests pass" |
| Failure | exact failing test/rule, `file:line`, first relevant error line, whether it predates the change | "some tests fail" |
| Browser/E2E | screenshot path, trace path, console/network findings, URL and step sequence | "checked the UI" |
| Manual check | step, expected vs observed, viewport/environment if relevant | "looks right" |
| Code reading | `path:line` citation | "searched the code" |
| Pre-existing issue | same command fails on target commit + proof | "was already broken" |
| Unverified item | explicit "not run / blocked because …" | silence |

Never invent a command result or line number. If you did not run it, say so.

## Feature map (requirement → check → result)

For a task with more than one requirement, map each one before you claim done.
It exposes gaps early and gives the reviewer a checklist.

| Requirement (from brief) | Check | Result |
|---|---|---|
| Reject expired tokens | `test/auth.test.ts` › rejects an expired token | pass |
| Keep old tokens valid until expiry | `test/auth.test.ts` › accepts a token expiring in 5s | pass |
| Clear error shown on the login form | Playwright `qa-tests/login.spec.ts` + `artifacts/qa/T-4/expired.png` | pass |
| No console errors | Playwright console listener | pass (0 errors) |
| Lint and types clean | `npm run lint`; `npm run typecheck` | exit 0 |

If a requirement has no check, either add one or mark it explicitly as
unverified and explain why. "Unverified" is honest and reviewable; a silent gap
is not.

## Pyramid report template

Use this shape in the worker's final report, the reviewer's verdict notes and
the QA verdict notes (trimmed to the layers that apply):

```text
Verification
- Static: lint `npm run lint` exit 0; types `npm run typecheck` exit 0; format check exit 0
- Unit/integration: `npm test` exit 0 — 64 passed, 0 failed (new: 5 tests)
- E2E/browser: `npx playwright test qa-tests/login.spec.ts` exit 0 — 2 passed;
  screenshots .crew/qa/T-4/login-ok.png, login-error.png; trace on failure only;
  console errors 0, failed requests 0
- Manual/ops: `docker compose config` exit 0; `actionlint` exit 0
- Pre-existing / not verified: <item, why, what evidence exists>
- Suppressions/weakened tests: none
```

## Pass and fail rules

A pass requires all of:

1. Every applicable deterministic gate ran and exited clean (or the failing
   part is proven pre-existing and out of scope; report it).
2. Every requirement in the brief maps to a passing check or an explicitly
   accepted manual check.
3. The checks actually exercise the change — no weakened assertions, no
   skipped tests, no mocked-out unit under test.
4. Evidence paths/commands are recorded so someone else can reproduce them.

Fail when any check fails because of the change, a critical requirement is
unverified, the worktree/checkout is not in the state claimed, or evidence is
missing for a claim. When failing, give the command or step, the observed
failure, the expected result, and where it reproduced.

## Anti-patterns

- **Green by omission:** listing only the checks that passed and omitting a
  failed lint, a skipped test or an unavailable browser.
- **Borrowed evidence:** citing CI or the developer's report as your own
  verification without running or inspecting it.
- **Stale evidence:** screenshots or test output from before the latest commit.
  Re-run against the exact commit being verified.
- **Fake precision:** quoting a line number or count you did not observe.
- **Scope drift:** fixing code while verifying (QA and reviewer are read-only);
  report the failure instead.

## Build the lever

If verification keeps missing the same class of bug, add the check to the
repo's automated gates (a test, lint rule, schema check, CI step) and note it
in your report. The goal is that the next change cannot repeat the miss
silently.
