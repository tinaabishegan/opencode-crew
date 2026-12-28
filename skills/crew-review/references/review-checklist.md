# Review checklist

Walk the list once against the diff. It is fine to skip items that clearly do
not apply (for example security when the diff is a README edit) — say so in one
line in your notes rather than silently skipping.

## 1. Brief and scope

- The diff implements every requirement in the brief, and nothing beyond it.
- File claims are respected; files outside the claim are untouched.
- Public behaviour that callers rely on is unchanged, or the change is called
  out in the brief.

## 2. Correctness and edge cases

- Conditions are the right way round; empty and missing inputs are handled.
- Error paths return or throw the right thing; failures are not swallowed.
- Async work: ordering, cleanup, cancellation, repeated triggers, re-entrancy.
- Idempotency: what happens when the same action arrives twice or out of order?
- Off-by-one, inclusive/exclusive bounds, units (ms vs s), time zones.
- Strings: encoding, trimming, normalisation, empty values, very long input.
- Backwards compatibility of stored data, config, APIs, CLI flags.

## 3. Security (OWASP-style pass)

- Injection: shell arguments, file paths, SQL/NoSQL, HTML/template output.
- Auth: is the caller allowed to do this? Is authority checked server-side?
- Secrets: nothing sensitive added, logged, or echoed in errors.
- Paths: joins stay inside the expected root; user input cannot escape.
- Deserialisation and dynamic execution: no unsafe eval/parse of untrusted data.
- Network: new endpoints or outbound calls validate destinations and timeouts.

## 4. Performance

- No N+1 queries or requests inside loops on hot paths.
- Collections are bounded or streamed when they can grow with input.
- Caches have invalidation; timers and listeners are cleaned up.

## 5. Tests

- New behaviour has at least one test that fails without the change.
- The failure path is tested, not only the happy path.
- Existing tests were not deleted, skipped, loosened, or replaced with weaker
  assertions / new snapshots to get green. Compare test diffs carefully.
- Tests are deterministic (no real clock, network, temp paths leaking between
  tests) and actually assert the outcome described by their name.

## 6. Style and maintainability

- Names say what things are or do; no abbreviations that do not already exist.
- Matches neighbouring structure, file layout, imports, error handling.
- No dead code, commented-out blocks, TODOs without an owner, debug prints.

## Finding and note examples

Good blocking note:

```text
[fail] src/crew/tasks.ts:212 — `crew_retry` accepts the `failed` stage but not
`stalled`, so a task stalled by the reconcile path can never be retried. Allow
both stages and add a test for a stalled task.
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
