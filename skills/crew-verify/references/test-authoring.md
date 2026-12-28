# Test authoring and test integrity

Tests are executable claims about behavior. A test that passes when the feature
is broken is worse than no test: it manufactures confidence. Write tests that
would fail for the bug you are fixing or the behavior you are adding.

## 1. Test behavior, not implementation

Assert what a caller or user observes: return values, thrown errors, persisted
state, rendered text, HTTP status/body, emitted events, side effects at the
boundary. Avoid asserting private method calls, internal data structures or
call order that a refactor may legitimately change.

- Good: `expect(await applyDiscount(100, 10)).toBe(90)` plus boundary cases.
- Weak: mock `calculateDiscount`, assert it was called once — this passes even
  if the math returns the wrong number.
- Good: click "Save", assert the visible confirmation and the persisted record
  after reload.
- Weak: assert a `save()` spy was called without checking the outcome.

Mocks belong at process/IO boundaries (network, clock, filesystem, external
services). Prefer real implementations for pure logic and in-memory fakes for
storage. If you mock the unit under test, you are asserting your mock.

## 2. TDD for bug fixes and changes

For a bug fix:

1. **Reproduce first.** Turn the reported failure into a failing test (or a
   minimal script) against the current code. Capture the exact failure output.
2. Run it and confirm it fails for the right reason (not a typo or import
   error).
3. Make the smallest code change that makes it pass.
4. Re-run the focused test, then the full suite and static checks.
5. Keep the regression test in the change unless the task explicitly forbids
   it.

For a feature: write the contract test for the new behavior first when the
interface is clear, then implement. If the brief is exploratory, implement a
thin slice and immediately pin it with a test before moving on.

If you cannot make a failing test first (for example UI-only styling), state
why and describe the manual/Playwright check you used instead.

## 3. Designing the cases

For each new or changed behavior cover:

| Case | Example |
|---|---|
| Happy path | valid input returns the expected result |
| Boundaries | empty, one, max length, zero, negative, off-by-one |
| Invalid input | missing field, wrong type, malformed JSON |
| Failure path | dependency rejects, timeout, permission denied, non-2xx |
| State transitions | repeated action is idempotent; cancel leaves no partial state |
| Concurrency/order | double click, out-of-order responses, stale cache |
| Compatibility | old persisted shape/config/CLI flag still works or fails clearly |

A new branch without a test for the branch not taken is a common review
finding. If the brief lists acceptance criteria, map each criterion to at least
one test or check.

## 4. Shape and naming

Use Arrange–Act–Assert, one behavior per test, and a name that states the
behavior (`rejects an expired token with 401`, not `works` or `test 2`). Prefer
a few meaningful assertions over snapshot blobs. For table-driven tests, give
each case a descriptive name so a failure names the case.

```ts
test("rejects a token rotated before the request started", async () => {
  const store = fakeStore({ token: "old", rotatedAt: 100 })
  const res = await handler(store, { at: 150 })
  assert.equal(res.status, 401)
  assert.match(res.body.error, /token rotated/i)
})
```

Test code is code: no dead helpers, no sleeps, no order dependence, no shared
mutable state leaking between tests. Control time and randomness explicitly
(inject a clock, fake timers, seeded RNG).

## 5. Flaky tests

A flaky test is a defect in the test or in the code. Never "fix" it with a
retry, a longer sleep or a skip.

1. Reproduce it alone and in the full suite; run it repeatedly.
2. Look for real order dependence, timing assumptions, real network/clock use,
   unawaited promises, shared temp paths or animation waits.
3. Replace fixed sleeps with waiting on the real condition (web-first
   assertions, `waitFor`, polling with a deadline).
4. If the flake revealed a product race, fix the product and keep a
   deterministic regression test.

Only a reproduced infrastructure outage (not a code path) can justify an
environment note — not a code change.

## 6. Coverage and test-only changes

Coverage is a map of what ran, not proof of correctness: 100% coverage with
assertion-free tests proves nothing. Use coverage to find unexercised changed
branches, not as a target to game. When the whole task is a test-only change,
prove the test can fail: temporarily break the code under test (or run against
the pre-fix branch), observe the new test fail, then restore. Report that
observation.

## 7. Forbidden moves

- Deleting, skipping (`test.skip`, `it.skip`, `xit`, `pytest.mark.skip`),
  focusing (`.only`) or commenting out existing assertions or tests to get
  green.
- Replacing real assertions with tautologies (`expect(true).toBe(true)`),
  re-recording snapshots blindly, loosening equality to "is defined", or
  changing expected values to match the current buggy output.
- Catching and ignoring errors in tests, or asserting only that no exception
  was thrown instead of asserting the outcome.
- Adding `test.retry`, `--retries`, `--passWithNoTests`, or retry loops to mask
  a failure.
- Making tests depend on execution order or on another test's data.
- Testing against production or shared environments; use local/test fixtures.

If a test itself is wrong, fix it for a stated reason and explain the change
in your report. A reviewer will compare test diffs as carefully as source
diffs.

## 8. Quick checklist before committing

- [ ] New/changed behavior has a test that fails without the change.
- [ ] The failure path has a test, not just the happy path.
- [ ] No existing test was deleted, skipped, loosened or refactored into a
      tautology.
- [ ] Tests are deterministic and pass in isolation and in the full suite.
- [ ] Test names describe the behavior and failures are diagnosable.
- [ ] Test-only changes were proven able to fail.
