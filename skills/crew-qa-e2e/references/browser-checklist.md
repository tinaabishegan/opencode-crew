# Browser check checklist

Use this pass alongside (or when Playwright is not practical for) the browser
checks. Record what you checked and the evidence path for each item. Automated
Playwright checks should cover the same ground where possible; this checklist
is the human-readable map.

## Before testing

- [ ] App is running locally from a fresh build/checkout of the merged task
      (not a stale dev server from before the merge) at a local/test address —
      never production.
- [ ] You know which flow the task changed, the requirement it satisfies and
      what "working" looks like (from the brief/diff).
- [ ] Console, page-error, network-failure and bad-response capture are on, so
      errors are attributed to the right step.
- [ ] You have a disposable local test account/fixture; no real or shared
      credentials are used. You know how to clean the data up.
- [ ] You started the server (or know who did); you will stop only the process
      you started.

## The changed flow

- [ ] Happy path: every step completes and the end state is visible to the
      user (confirmation, new page, updated list, persisted value).
- [ ] Validation: empty, missing and invalid input shows a clear, specific
      message and does not corrupt state.
- [ ] Error state: a failing request or action shows feedback and a recovery
      path; no silent failure, no stuck spinner, controls re-enable.
- [ ] Refresh / reopen: the result persists (or is gone) as the brief says;
      session/auth behaves as expected.
- [ ] Back / cancel / double-click: does not leave duplicate, partial or
      broken state; double-submit is guarded or idempotent.
- [ ] Empty state: what a new or empty account/collection sees.
- [ ] Boundary states: long text, many items, pagination/last page, zero
      totals, special characters and emoji where the UI renders user content.

## Console, network and logs

- [ ] No new console errors, page errors or unhandled rejections during the
      flow (list expected ones and why).
- [ ] No failed requests (4xx/5xx) that are not expected and handled; the
      expected failure response is asserted, not ignored.
- [ ] No requests to external/production endpoints from the local flow.
- [ ] Server log shows no stack traces or errors caused by the flow (include
      the log tail in notes when relevant).

## Accessibility and input basics

- [ ] Every new control is reachable by keyboard, in a sensible order, and
      activates with Enter/Space; Escape closes dialogs/menus.
- [ ] Inputs have associated labels; icons/buttons have accessible names;
      decorative images are hidden from assistive tech.
- [ ] Focus is visible and moves sensibly when dialogs/panels open/close, and
      is restored on close; no keyboard trap.
- [ ] No obvious colour-only state signals; text has readable contrast at
      default zoom; zoom/reflow does not break the flow.
- [ ] Works at a narrow (mobile-like, e.g. 375px) and a wide viewport without
      clipping, overlap or horizontal overflow.

## Evidence

- [ ] Screenshot of the initial state, the changed interaction and the final
      state (and each failure, if any) under `.crew/qa/<taskID>/` with
      descriptive names.
- [ ] Playwright trace for any failure (`.crew/qa/<taskID>/trace-<step>.zip`).
- [ ] Console/network notes copied into the verdict notes or `checks`, with
      expected errors called out explicitly.
- [ ] The local server was stopped and disposable test data removed; only the
      evidence folder and any QA script remain.
- [ ] Verdict call (`crew_verdict`) made with `pass`/`fail`, notes and the
      evidence paths in `checks`.
