# Playwright patterns for Crew QA

Patterns for driving a local web app from the shell. Prefer the project's own
Playwright setup (`@playwright/test`) when it exists; otherwise use a small
Node script with the `playwright` package. If browsers are missing, the allowed
install command is `npx playwright install chromium` (ask through the normal
permission path; QA installs are not assumed).

All examples assume a **local** base URL (default `http://127.0.0.1:4173`).
Never point them at production.

## 1. Playwright Test runner

`playwright.config.ts` essentials for a QA run:

```ts
import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "./qa-tests",
  use: {
    baseURL: process.env.QA_BASE_URL ?? "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  reporter: [["list"], ["html", { open: "never", outputFolder: ".crew/qa/<taskID>/html-report" }]],
  retries: 0,
})
```

Run only the focused spec for the changed flow:

```sh
npx playwright test qa-tests/<flow>.spec.ts --reporter=list
```

Accessible-first spec shape — no fixed sleeps, waits on real state:

```ts
import { test, expect } from "@playwright/test"

test("adding a crew note shows it in the feed", async ({ page }) => {
  const errors: string[] = []
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text())
  })
  page.on("pageerror", (e) => errors.push(String(e)))

  await page.goto("/")
  await page.getByRole("button", { name: "Crew" }).click()
  await page.getByLabel("Note").fill("Check the merge queue")
  await page.getByRole("button", { name: "Add note" }).click()

  await expect(page.getByRole("listitem").filter({ hasText: "Check the merge queue" })).toBeVisible()
  await page.screenshot({ path: `.crew/qa/<taskID>/feed-note.png`, fullPage: true })
  expect(errors).toEqual([])
})
```

## 2. Script runner when the project has no test setup

```js
// .crew/qa/<taskID>/qa-drive.mjs — run with: node .crew/qa/<taskID>/qa-drive.mjs
import { chromium } from "playwright"

const base = process.env.QA_BASE_URL ?? "http://127.0.0.1:4173"
const out = ".crew/qa/<taskID>"
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const consoleErrors = []
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()))
page.on("pageerror", (e) => consoleErrors.push(String(e)))
page.on("requestfailed", (r) => consoleErrors.push(`REQ FAILED ${r.url()} ${r.failure()?.errorText}`))
page.on("response", (r) => {
  if (r.status() >= 400) consoleErrors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`)
})

await page.goto(base)
await page.getByRole("link", { name: "Settings" }).click()
await page.getByRole("heading", { name: "Settings" }).waitFor()
await page.screenshot({ path: `${out}/settings.png`, fullPage: true })
console.log("console errors:", consoleErrors)
await browser.close()
```

Wait for readiness before asserting by polling the URL from the shell (for
example a short Node `fetch` loop with a deadline) rather than `sleep 5`.

## 3. Waiting rules

| Instead of | Use |
|---|---|
| `page.waitForTimeout(1000)` | `await expect(locator).toBeVisible()` / `toBeHidden()` / `toHaveText()` / `toHaveValue()` |
| `sleep` after navigation | `await page.waitForURL(...)` or a URL/state assertion |
| `networkidle` as a blanket wait | wait for the specific visible result or response |
| polling the DOM in a loop | Playwright's web-first assertions (auto-retrying) |
| fixed delay after click | `await expect(button).toBeEnabled()` and/or wait for the resulting UI/response |

For an action that triggers a request, wait for both the response and the UI:

```ts
const saved = page.waitForResponse((r) => r.url().endsWith("/api/notes") && r.request().method() === "POST")
await page.getByRole("button", { name: "Add note" }).click()
expect((await saved).status()).toBe(201)
await expect(page.getByText("Check the merge queue")).toBeVisible()
```

## 4. Auth, storage state and isolation

- Use a **fresh browser context per check**; do not share cookies between tests.
- For authenticated flows, log in once in a setup step and reuse
  `storageState` (`await context.storageState({ path: out + "/auth.json" })` and
  `browser.newContext({ storageState })`). Never commit the auth file or use
  real credentials; use a disposable local test account from the brief/repo
  fixtures. Delete it after the run.
- Use `test.describe.configure({ mode: "serial" })` only when steps truly
  depend on each other; otherwise make each test self-contained.
- Seed and clean up disposable data in `beforeEach`/`afterEach` or via API
  requests to the local app. Do not rely on data another test created.

## 5. Network control and assertions

- Capture `requestfailed` and responses `>= 400` per page. Decide which are
  expected (for example a 401 after wrong credentials) and assert the rest are
  empty on happy paths.
- Prefer real local API responses when they exist. Use `page.route()` only to
  isolate the flow from unavailable local dependencies or to test an error
  state deterministically:

```ts
await page.route("**/api/notes", (route) =>
  route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) }),
)
```

- When faking a response, still assert the user-visible error state (message,
  retry control, no stuck spinner) — not just that the request was made.
- For downloads/uploads: `page.waitForEvent("download")` and check
  `suggestedFilename()`/`path()`; uploads with `setInputFiles`. Assert the
  resulting UI or saved record.
- For websockets/SSE or polling features, wait on the visible effect with a
  bounded assertion timeout; do not sleep.

## 6. Visual, responsive and accessibility checks

- Screenshot at meaningful steps: initial, after the action, final state;
  on failure with a clear `FAIL-<step>.png` name.
- Check at least one narrow (for example 375px) and one wide (1440px) viewport
  for clipping, overlap and horizontal overflow (`document.documentElement
  .scrollWidth > window.innerWidth`).
- Keyboard: Tab to new controls, assert focus order and a visible focus
  indicator; activate with Enter/Space. Assert inputs have accessible names
  (`getByLabel`/`getByRole` resolve) and state changes are not colour-only.
- Visual snapshots (`toHaveScreenshot`) are useful only if the project already
  manages them and the baseline is trusted. Never update a snapshot blindly to
  make a failure disappear; review the diff image and record it in `checks`.

## 7. Evidence to collect

- Screenshots at each meaningful step (including the final state) under
  `.crew/qa/<taskID>/`.
- Console errors, page errors, failed requests and unexpected 4xx/5xx,
  asserted empty for flows that should be clean; otherwise quoted in the notes
  as expected and handled.
- Playwright trace (`--trace on` / `trace: "retain-on-failure"`) on any
  failure; mention the `trace.zip` path in `checks`. Open it with
  `npx playwright show-trace` when diagnosing.
- Server logs for the local dev server, if the flow depends on them.
- If a new spec/script was written, note whether you saw it fail against the
  pre-fix commit or mapped its assertions to the exact changed lines.

## 8. Debugging a Playwright failure

1. Read the trace or run headed? (In a headless worker, use trace + screenshots
   instead of headed mode.)
2. Check whether the app actually started on the expected port and the base
   URL is reachable from the QA shell.
3. Check for a real product failure (console/pageerror, failed request, wrong
   state) versus a test issue (wrong locator, missing wait state, stale auth,
   test data conflict).
4. Re-run that single check with `--debug` only if interactive; in automation,
   add temporary diagnostics to the QA script, not to app code.
5. If the failure is flaky, fix determinism (wait on state, isolate context);
   never add retries or sleeps to make it pass.

## 9. Anti-patterns that weaken tests

- Deleting, skipping (`test.skip`, `.only`) or commenting out failing assertions.
- Changing the expected value or snapshot to whatever the app currently renders
  without checking it is correct.
- Adding arbitrary sleeps or `--retries` until it passes.
- Catching errors and ignoring them, or only asserting that no exception was
  thrown instead of asserting the visible outcome.
- Asserting a mock was called instead of asserting the resulting behavior.
- Using real credentials or testing production/shared environments instead of
  localhost.
- Editing application code or existing tests from QA (QA is read-only).
