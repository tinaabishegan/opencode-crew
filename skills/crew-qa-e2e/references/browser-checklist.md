# Browser check checklist

Use this pass alongside (or when Playwright is not practical for) the browser
checks. Record what you checked and the evidence path for each item.

## Before testing

- [ ] App is running locally (fresh build of the merged checkout) and the URL is
      a local/test address, never production.
- [ ] You know which flow the task changed and what "working" looks like.
- [ ] Console and network capture are on (listeners or DevTools), so errors are
      attributed to the right step.
- [ ] Test data is disposable and cleaned up afterwards.

## The changed flow

- [ ] Happy path: every step completes and the end state is visible to the user.
- [ ] Validation: empty, missing and invalid input shows a clear message and
      does not corrupt state.
- [ ] Error state: a failing request or action shows feedback, not a silent
      failure or a stuck spinner.
- [ ] Refresh / reopen: the result persists (or is gone) as the brief says.
- [ ] Back / cancel / double-click: does not leave duplicate or broken state.
- [ ] Empty state: what a new or empty account sees.

## Console, network and logs

- [ ] No new console errors or unhandled rejections during the flow.
- [ ] No failed requests (4xx/5xx) that are not expected and handled.
- [ ] Server log shows no stack traces or errors caused by the flow.

## Accessibility and input basics

- [ ] Every new control is reachable by keyboard, in a sensible order, and
      activates with Enter/Space.
- [ ] Inputs have labels; icons and images have names or are decorative.
- [ ] Focus is visible and moves sensibly when dialogs or panels open/close.
- [ ] No obvious colour-only state signals; text is readable at default zoom.
- [ ] Works at a narrow (mobile-like) and a wide viewport without clipping or
      overlapping controls.

## Evidence

- [ ] Screenshot of the final state (and of each failure, if any) under
      `.crew/qa/<taskID>/`.
- [ ] Console/network notes copied into the verdict notes or `checks`.
- [ ] Verdict call (`crew_verdict`) made with `pass`/`fail`, notes and the
      evidence paths in `checks`.
