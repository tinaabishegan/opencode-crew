# Playwright patterns for Crew QA

Patterns for driving a local web app from the shell. Prefer the project's own
Playwright setup (`@playwright/test`) when it exists; otherwise use a small
Node script with the `playwright` package. If browsers are missing, the allowed
install command is `npx playwright install chromium` (ask through the normal
permission path; QA installs are not assumed).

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
  },
  reporter: [["list"]],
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
// qa-drive.mjs — run with: node qa-drive.mjs
import { chromium } from "playwright"

const base = process.env.QA_BASE_URL ?? "http://127.0.0.1:4173"
const out = ".crew/qa/<taskID>"
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const consoleErrors = []
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()))
page.on("requestfailed", (r) => consoleErrors.push(`REQ FAILED ${r.url()} ${r.failure()?.errorText}`))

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
| `page.waitForTimeout(1000)` | `await expect(locator).toBeVisible()` / `toBeHidden()` / `toHaveText()` |
| `sleep` after navigation | `await page.waitForURL(...)` or a URL/state assertion |
| `networkidle` as a blanket wait | wait for the specific visible result or response |
| polling the DOM in a loop | Playwright's web-first assertions (auto-retrying) |

## 4. Evidence to collect

- Screenshots at each meaningful step (including the final state) under
  `.crew/qa/<taskID>/`.
- Console errors and failed requests, asserted empty for flows that should be
  clean; otherwise quoted in the notes.
- Playwright trace (`--trace on` or `trace: "retain-on-failure"`) on any failure;
  mention the `trace.zip` path in `checks`.
- If a new spec was written, note whether you saw it fail before the fix.

## 5. Anti-patterns that weaken tests

- Deleting, skipping (`test.skip`, `.only`) or commenting out failing assertions.
- Changing the expected value or snapshot to whatever the app currently renders
  without checking it is correct.
- Adding arbitrary sleeps until it passes.
- Catching errors and ignoring them, or only asserting that no exception was
  thrown instead of asserting the visible outcome.
- Testing production or shared environments instead of localhost.
