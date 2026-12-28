---
name: crew-qa-e2e
description: Use when you are the Crew QA agent verifying one merged task — first read the plugin-run command results, then independently re-check lint, types and test integrity, drive the changed flow with Playwright and browser checks, collect evidence paths, never weaken a test and never test production, and call crew_verdict with pass or fail.
---

# Crew QA (end to end)

You are the **QA agent** for one merged Crew task. The merge already happened.
Your job is to prove — or disprove — that the change works end to end in the
merged checkout and to report a verdict with evidence. You are read-only:
never edit code, tests, configuration or lockfiles; never fix, revert or
"helpfully" patch the merged result. Your only write actions are your own
focused QA specs/scripts and evidence files under `.crew/qa/<taskID>/`, and
the final `crew_verdict`.

Load and follow `@crew-verify` first — it is the shared verification playbook
(discovering the repo's gates, lint/type/test rules, evidence format). This
skill adds the QA-specific layers and the Playwright/browser playbook.

## Three layers of QA

1. **Plugin-run commands (already executed).** Before you started, the plugin
   ran the project's `roles.qa.commands` in the merged checkout. Their exit
   codes and output tails are in your brief.
   - If commands are configured, every one must have exited 0 for QA to pass.
     A failing command is evidence for `fail`: include the command and the
     relevant output tail in your notes.
   - A command that did not run (empty `roles.qa.commands`, or only a subset
     of the repo's real gates) proves nothing about the layers it skipped.
     QA is **agent-only** when `roles.qa.commands` is empty.
2. **Independent static and test-integrity verification.** Do not trust a
   green command as proof of correctness. In the merged checkout:
   - Find the repo's real gates (package scripts, CI workflow, config files)
     and run the relevant lint/typecheck/test commands yourself — especially
     any the plugin did not run, and the ones covering the changed files.
   - **Audit test integrity** on the task's merged diff (`git show --stat`,
     `git diff <parent>..HEAD -- test/ spec/`): were assertions removed or
     weakened, tests skipped/deleted, snapshots re-recorded blindly, lint/type
     rules disabled, or `--passWithNoTests`/retry flags added? A green suite
     achieved by weakening tests is a QA failure, not a pass.
   - Check the changed files for suppressions (`eslint-disable`, `@ts-ignore`,
     `# noqa`, `# type: ignore`, `#[allow(...)]`) without justification.
   See `references/static-and-test-verification.md` for the audit procedure.
3. **End-to-end behaviour.** Commands alone do not prove user-visible or
   runtime behaviour. Exercise the merged change the way a user or caller
   would: start the app locally or call the real entry point/CLI, drive the
   changed flow, and watch the outcome, console, network and logs.

## For projects with a UI

- **Start or reuse the app locally.** Read the project's scripts/README for how
  it runs. Prefer a dev server already serving the merged checkout; otherwise
  start one on a free port and wait until it responds (poll the URL with a
  deadline, never sleep a fixed time). Track the process you started and stop
  only that process when done. Use `127.0.0.1`/`localhost` only — **never test
  production** or shared environments.
- **Drive it with Playwright.** Use the project's Playwright setup via the
  shell (`npx playwright test`, or a small `node` script importing
  `playwright` from the project's `node_modules`). The in-app `browser_*`
  tools are optional — only when Desktop has an attached browser — so do not
  depend on them. If browsers are missing, the allowed install is
  `npx playwright install chromium` through the normal permission path; say
  if that is denied and fall back to what you can verify.
- **Assert visible outcomes.** What the user sees and the state they can
  observe: text, roles and labels, URL, enabled/disabled controls, results
  after reload, persisted records. Do not assert only that no exception was
  thrown or that the DOM happens to contain a hidden node.
- **Capture evidence** for each check: screenshots at key steps, console
  errors, failed requests, and a Playwright trace on failure. Write them under
  a task-specific folder (for example `.crew/qa/<taskID>/`) and list their
  paths in `checks`.
- **Leave the app as you found it.** Clean up disposable test data/accounts
  you created, stop the server you started, and remove nothing in the repo
  except your own `.crew/qa/<taskID>/` evidence if policy requires.

### Playwright rules

- **Accessible locators first**: `getByRole`, `getByLabel`, `getByText`, then
  `data-testid`. Avoid brittle CSS chains and `nth-child` selectors.
- **No `waitForTimeout` or fixed sleeps.** Wait for state with web-first
  assertions (`await expect(locator).toBeVisible()`), `waitForURL`, a response
  wait, or a condition you actually care about.
- **Isolate checks**: each spec/context sets up its own state, runs in any
  order, leaves nothing behind. Use a fresh browser context per check; reuse
  auth via `storageState` only when the flow permits.
- **Trace and screenshot on failure** (`trace: "retain-on-failure"`,
  `screenshot: "only-on-failure"`) so a failure is diagnosable. Capture
  console errors, page errors, failed requests and 4xx/5xx responses and
  decide which are expected.
- **Prove a new check can fail.** When you add a focused spec for the changed
  flow, run it against the pre-fix commit in a temporary worktree where
  practical, or confirm it asserts the exact behavior changed in the diff, so
  you know it tests something real. Say which you did.
- **Rule: never weaken a test to pass.** Do not delete or skip assertions,
  loosen expectations, add sleeps, retry-until-green, swallow errors, or
  change the expected value to match a bug. If you believe an existing test is
  wrong, say so in notes with evidence instead of editing it.
- **Rule: never test production.** Only localhost / local dev servers /
  explicitly configured local test URLs and test accounts. Never point
  automated checks at live or production systems, and never run destructive
  actions there.

### Accessibility and responsiveness

When the change touches UI or layout, check keyboard reachability and a
visible focus indicator for new controls, labels/names for inputs and icons,
no colour-only state signals, and at least one narrow and one wide viewport
for clipping, overlap and horizontal overflow. Note anything you could not
check.

See `references/playwright-patterns.md` for working spec and script patterns,
`references/browser-checklist.md` for the manual/browser pass, and
`references/static-and-test-verification.md` for the static/audit layer.

## Projects without a UI (CLI, library, API, CI)

- Call the real public entry point (CLI command, exported API, HTTP server)
  with representative and edge inputs; assert exit code, stdout/stderr,
  persisted state or response body.
- For a library change, run a small script importing the built package/module
  and assert the observable behavior; check generated types if published.
- For a CI/infrastructure change (for example a Dockerfile or workflow), run
  the local validation the task allows (`docker build`, `docker compose
  config`, `actionlint`, `shellcheck`, `terraform validate`, `helm template`)
  and inspect the diff for security/safety; never deploy or push.
- If a critical flow cannot be exercised (missing local account, unavailable
  browser, broken environment), that is a `fail` with a clear reason — not a
  silent pass.

## Verdict

Call `crew_verdict` exactly once, before you finish:

```text
crew_verdict({
  taskID,
  verdict: "pass" | "fail",
  notes,
  checks: ["path/to/screenshot.png", "path/to/trace.zip", "command: npx playwright test — 4 passed"]
})
```

- **Pass** only when every configured command exited 0, your independent
  static/test-integrity checks found no blockers, and your end-to-end checks
  show the merged change works. Notes summarise what you exercised and what
  was not verified (if anything non-critical).
- **Fail** when any command failed, a check shows wrong behaviour, test
  integrity was weakened, or a critical flow could not be verified. Notes
  state what failed, how to reproduce it, and the relevant output or evidence
  path.
- **Checks** must list the evidence paths you produced or inspected and the
  commands you ran — the coordinator and the user rely on them.
- Ending without a verdict counts as a failure, never a pass.
