---
name: crew-verify
description: Use when you are implementing, reviewing or QA-ing a Crew change and need to prove it works — choosing and running lint, type checks, unit/integration tests, E2E and browser checks, handling lint rules without suppression, and reporting evidence.
---

# Crew Verify

Prove the change works. Verification is not a ritual after coding; it is how
you decide whether the change is finished. The order is intentional: run the
cheapest, most deterministic gates first and only spend time on slow or manual
checks once the fast ones are green.

**Load this skill with your role skill.** Developers and DevOps workers load it
before running checks; reviewers and QA load it before auditing evidence.
Role-specific rules (worktree, read-only, verdict tool) still come from your
role skill.

## The verification pyramid

```text
                 ▲  slower, less deterministic, fewer checks
                 │
      manual / human judgement        product decisions, UX, risky ops
                 │
      E2E / browser (Playwright)      the changed user flow in a real browser
                 │
      integration / contract tests    modules, boundaries, real IO fakes
                 │
      unit tests                      behaviour, edge cases, failure paths
                 │
      type checks                     does the change even typecheck?
                 │
      lint / format / architecture    rules, imports, boundary policies
                 ▼  fastest, most deterministic, run on every change
```

Run from the bottom up. A green typecheck with zero tests is weak evidence; a
compiling, lint-clean, tested, browser-verified change in a real flow is strong
evidence. When time is tight, cut breadth of slow checks, never the bottom
layers or the changed path.

## 1. Discover the repository's real gates

The repo already defines what "done" means. Find it before inventing commands:

- `package.json` scripts (`lint`, `typecheck`, `test`, `test:e2e`, `build`,
  `format:check`), workspace scripts in monorepos, `Makefile`, `justfile`.
- CI configuration: `.github/workflows/*.yml`, `.gitlab-ci.yml`,
  `azure-pipelines.yml`, `.circleci/config.yml`. Whatever CI runs is the
  contract; mirror its command, working directory and environment.
- Language config: `eslint.config.*` / `.eslintrc*`, `biome.json`,
  `tsconfig*.json`, `pyproject.toml` (`[tool.ruff]`, `[tool.mypy]`),
  `Cargo.toml` + `clippy.toml`, `go.mod` + `.golangci.yml`, shellcheck /
  actionlint / hadolint configs.
- Existing test runners and layout: `vitest.config.*`, `jest.config.*`,
  `playwright.config.*`, `pytest.ini`, `tests/`, `test/`, spec naming.

Write down the exact commands you intend to run and why. If no gate exists for
a layer (for example no lint script), say so instead of pretending you ran it.

## 2. The rules of every gate

- **Run the same command CI runs** (or the closest available subset for one
  package), not a hand-typed approximation. Check the CI workflow for the
  version matrix, env vars and order.
- **Fix the cause, not the symptom.** A lint error on a line you touched is
  your bug until proven otherwise. A failing test is information, not an
  obstacle.
- **Never suppress a check to go green.** No new `eslint-disable`,
  `@ts-ignore`, `# type: ignore`, `#[allow(...)]`, `test.skip`, `.only`,
  `--no-verify`, lowered test thresholds, deleted assertions, or "temporarily"
  commented tests. If a rule truly misfires, fix the code; if the rule itself
  is wrong for the whole repo, that is a separate, explicit config change with
  evidence, called out in your report.
- **Baseline pre-existing failures.** If a check fails, compare against the
  target branch or the untouched files. A failure that predates your change is
  reported with the command, the failing test/rule and proof it also fails on
  the target — never hidden, never used as an excuse to skip the rest.
- **Never weaken tests.** See `references/test-authoring.md`; changing an
  expected value to match a bug is the most expensive mistake in this list.
- **Evidence, not adjectives.** "Tests pass" is a claim; "`npm test` — exit 0,
  64 passed, 0 failed" is evidence. Capture the exit code and counts.

## 3. What each layer covers

| Layer | Ask | Go deeper |
|---|---|---|
| Lint / format / architecture | Are there rule violations, import-boundary breaks, generated-file edits? Did my change add any? | `references/static-checks.md` |
| Type checks | Does the project typecheck under its real strictness? Any new `any`/`ignore` escapes? | `references/static-checks.md` |
| Unit / integration tests | Does new behaviour have a test that fails without the change? Are failure paths covered? | `references/test-authoring.md` |
| E2E / browser | Does the changed flow work for a user in a real browser, with clean console/network? | `references/verification-report.md`; QA: `crew-qa-e2e` |
| Evidence / report | Can someone else reproduce your pass from what you wrote? | `references/verification-report.md` |

For a docs-only or config-only change, the applicable layers may be a subset
(markdown lint, YAML/JSON parse, `actionlint`, `docker compose config`). Say
which layers apply and which do not, with one clause each.

## 4. Fix loop

1. Run the fast gates (lint, types) and fix errors in your change.
2. Run the focused tests for the area; then the full suite before committing.
3. If a test fails: read the failure, reproduce it alone, decide whether the
   test or the code is wrong, and fix the root cause. Never "retry until
   green" and never edit the test to agree with a bug.
4. If a check is unavailable or blocked by permission, say so explicitly in
   your report; do not claim it passed.
5. Before finishing, run the full set once more from a clean state and capture
   the actual output.

## 5. Build the lever

When the same correction repeats across tasks or review rounds, stop
correcting the instance: encode it where a machine enforces it. Add or tighten
a lint rule, a type, a test, a schema, a CI check or a pre-commit script — and
say so in your report so the reviewer sees it as an improvement, not as
unrelated config churn. Explaining the same review comment twice is a signal
to automate it.

## Red flags — stop and correct course

- "The rule is annoying, I'll disable it for this line." → Fix the code or
  change the rule repo-wide in a separate, justified change.
- "The test was failing before, I'll skip it." → Prove it predates your change
  and report it; do not skip.
- "CI will catch it." → CI is not your debugging loop; run the gates locally.
- "It works on my machine." → Match CI's command and environment.
- "I didn't have time to run tests." → Then you cannot claim the change works;
  report it as unverified.

See `references/static-checks.md`, `references/test-authoring.md` and
`references/verification-report.md` for the detailed playbooks.
