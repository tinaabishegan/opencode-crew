# Review checklist

Walk the list once against the diff. It is fine to skip items that clearly do
not apply (for example security when the diff is a README edit) — say so in one
line in your notes rather than silently skipping. For every item, ask "what
would fail for a user or the next maintainer, and where?"

## 1. Brief and scope

- The diff implements every requirement in the brief, and nothing beyond it.
- The brief's verification plan is satisfied: each requirement has a check or
  an explicit manual verification.
- File claims are respected; files outside the claim are untouched.
- Public behavior that callers rely on is unchanged, or the change is called
  out in the brief.
- No unrelated refactors, renames, formatting churn or dependency upgrades
  mixed into the diff. No generated files edited by hand.
- Commits on the branch are coherent and messages explain why (no AI
  attribution trailers, no "fix stuff").

## 2. Correctness and edge cases

- Conditions are the right way round; empty and missing inputs are handled.
- Error paths return or throw the right thing; failures are not swallowed;
  user-facing errors are actionable and do not leak internals.
- Async work: ordering, cleanup, cancellation, repeated triggers, re-entrancy,
  unawaited promises, abort/signal handling.
- Idempotency: what happens when the same action arrives twice or out of order?
- Off-by-one, inclusive/exclusive bounds, units (ms vs s), time zones, clock
  skew, locale.
- Strings: encoding, trimming, normalization, empty values, very long input,
  special characters/emoji.
- Collections: empty, one, many, pagination boundaries, unbounded growth.
- Backwards compatibility of stored data, config, APIs, CLI flags; migration
  path if a persisted shape changed.

## 3. Security (OWASP-style pass)

- Injection: shell arguments (`exec`/`spawn` with shell, string-built
  commands), file paths, SQL/NoSQL, HTML/template output, `eval`/dynamic
  import.
- Auth: is the caller allowed to do this? Is authority checked server-side, not
  only hidden in the UI? Any privilege-escalation path or confused deputy?
- Secrets: nothing sensitive added, logged, echoed in errors, placed in
  artifacts, build args or URLs; new secret names documented, not values.
- Paths: joins stay inside the expected root; user input cannot escape via
  `..`, absolute paths, symlinks or drive letters.
- Deserialization and dynamic execution: no unsafe parse/eval of untrusted
  data; validate at boundaries.
- Network: new endpoints or outbound calls validate destinations, enforce
  timeouts, avoid SSRF, use TLS; redirects don't leak credentials.
- Dependencies: new packages are justified, pinned by lockfile, and not
  typosquats; no install scripts from untrusted sources.

## 4. Performance and resources

- No N+1 queries or requests inside loops on hot paths.
- Collections are bounded or streamed when they can grow with input.
- Caches have invalidation and correct keys; timers, listeners, handles and
  subscriptions are cleaned up.
- Algorithmic complexity fits the expected input size; no blocking work on
  the main/UI thread or request path where avoidable.
- Resource limits (timeouts, retries with backoff, concurrency caps) are
  present where the change introduces network or long-running work.

## 5. Tests and test integrity (compare test diffs carefully)

- New behavior has at least one test that would fail without the change.
- The failure path is tested, not only the happy path; boundaries and
  invalid input are covered where relevant.
- New tests assert observable behavior/outcomes, not merely that a mocked
  collaborator was called or that something is defined.
- **No tests deleted, skipped (`skip`, `.only`, `xit`), commented out, or
  weakened** (loosened matchers, `expect(true).toBe(true)`, re-recorded
  snapshots without review, retries/sleeps added to make it pass).
- Existing tests were not changed to agree with buggy behavior; any changed
  expectation is explained and justified.
- Tests are deterministic (no real clock/network leaks, temp paths isolated)
  and actually assert the outcome described by their name.
- Test-only changes prove the test can fail (developer states how; you may
  spot-check by reverting the code mentally or in a scratch copy).
- Test names are descriptive and failures are diagnosable.

## 6. Static checks and build health

- The project's real lint and typecheck commands are clean for the change
  (run them if practical). New warnings treated as errors are not acceptable.
- No new suppressions without a concrete, narrow reason: `eslint-disable`,
  `@ts-ignore`/`@ts-expect-error`, `# noqa`, `# type: ignore`,
  `#[allow(...)]`, `as any`, non-null assertions on untrusted values.
- Type signatures are honest (no casts hiding errors, no `any` leaking through
  public APIs, no loosened compiler flags).
- Generated code, lockfiles and snapshots are updated by the proper tool and
  consistent with the source change.
- The diff does not weaken CI gates (no `continue-on-error` on quality steps,
  no `--passWithNoTests`, no removed checks).

## 7. Style and maintainability

- Names say what things are or do; no abbreviations that do not already exist.
- Matches neighbouring structure, file layout, imports, error handling.
- No dead code, commented-out blocks, TODOs without an owner, debug prints.
- Functions/files stay within the module's boundaries; new cross-module
  imports respect the architecture.

## 8. CI/CD, containers and infrastructure (when the diff touches them)

- Workflow triggers match intent; no unsafe `pull_request_target` or
  secret exposure to fork PRs.
- `permissions:` least-privilege; third-party actions pinned to full commit
  SHAs (not tags/branches); no `owner/repo@main`.
- No `${{ }}` expansion of untrusted event data inside `run:`; env vars are
  quoted.
- Secrets referenced by name only; no secrets in logs, artifacts, build args,
  image layers or committed files.
- Caches/artifacts cannot cross trust boundaries; self-hosted runners not
  exposed to untrusted PRs.
- Deploy steps require environment approval; images/artifacts tagged by commit
  SHA/version; rollback path stated.
- Dockerfile: pinned base, deterministic installs, non-root user, minimal
  runtime image, no secrets in layers, `.dockerignore` present.
- IaC: `fmt`/`validate` clean; no destructive apply/migration without rollback
  and backup; expected plan described. Kubernetes: resource limits, probes,
  non-root security context, immutable image tags.
- Local validation was run where possible (`actionlint`, `docker build`,
  `docker compose config`, `terraform validate`, `helm template`, shellcheck);
  commands that require remote/deploy are explicitly marked not run.

## 9. Verification evidence audit

Use `references/verification-review.md` to check the developer's report:
commands and results match the actual diff, evidence paths exist, no claimed
check is unverifiable, and pre-existing failures are proven rather than
asserted. Report evidence gaps as Major when they leave a requirement
unverified.

## Finding and note examples

Good blocking note:

```text
[fail] src/crew/tasks.ts:212 — `crew_retry` accepts the `failed` stage but not
`stalled`, so a task stalled by the reconcile path can never be retried. Allow
both stages and add a test for a stalled task.
```

Good test-integrity blocker:

```text
[blocker] test/pricing.test.ts:44 — the diff replaces three `applyDiscount`
assertions with `expect(true).toBe(true)` and skips the failing rounding test
with `test.skip`. This hides a real regression; restore the assertions, remove
the skip and fix src/pricing.ts:88 if the math is wrong.
```

Good non-blocking note on a pass:

```text
[minor, non-blocking] src/crew/state.ts:88 — the feed cap is applied before
dedupe; harmless today because ids are unique, but capping after dedupe is
cheaper under replay. No change needed for this task.
```

Bad notes (do not write these):

- "Looks good to me" with no verdict call — a missing verdict counts as failure.
- "Fix the naming and maybe the date bug." — which name, which bug, where?
- A list of ten style preferences as blockers on a correct diff.
- Accepting "all tests green" when the diff shows skipped/weakened tests or CI
  was changed to ignore failures.
