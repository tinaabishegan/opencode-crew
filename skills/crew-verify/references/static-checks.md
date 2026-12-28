# Static checks: lint, types, format and CI parity

Static checks are the cheapest evidence a change can have. They run in seconds,
fail deterministically, and catch whole classes of defects before a single test
runs. Treat every new lint or type error in your diff as a bug in your diff.

## 1. Find the gates

Read before running:

```sh
# Node / TypeScript
node -e "console.log(require('./package.json').scripts)"
# Monorepo package scripts: find each package.json (workspace or not)
ls packages/*/package.json package.json 2>/dev/null
# CI contract
ls .github/workflows 2>/dev/null && grep -rn "run:" .github/workflows
```

Look for a lockfile to pick the package manager and never mix it:
`package-lock.json` → npm, `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn,
`bun.lockb`/`bun.lock` → bun. Use the same one as CI.

Typical gate commands (use the repo's actual script names — these are
illustrations):

| Ecosystem | Lint | Types | Format check | Tests |
|---|---|---|---|---|
| Node/TS | `npm run lint` / `npx eslint .` / `npx biome check .` | `npm run typecheck` / `npx tsc --noEmit` | `npm run format:check` / `npx prettier --check .` | `npm test` / `npx vitest run` / `npx jest` |
| Python | `ruff check .` | `mypy .` / `pyright` | `ruff format --check .` | `pytest` |
| Go | `golangci-lint run` / `go vet ./...` | `go build ./...` | `gofmt -l .` | `go test ./...` |
| Rust | `cargo clippy --all-targets -- -D warnings` | `cargo check --all-targets` | `cargo fmt -- --check` | `cargo test` |
| Shell/CI | `shellcheck scripts/*.sh` | — | `shfmt -d` | `bats test/` |
| YAML/containers | `yamllint .`, `actionlint`, `hadolint Dockerfile` | — | — | `docker compose config` |

If a script exists, prefer `npm run <name>` over reconstructing flags by hand:
the script often carries flags CI relies on (`--max-warnings=0`,
`--passWithNoTests`, project references, `TZ=UTC`).

## 2. Run scoped first, then the full gate

For fast iteration run the touched scope, then the full check before commit:

```sh
# examples; adapt to the repo
npx eslint src/retry.ts test/retry.test.ts
npx tsc --noEmit -p tsconfig.json
npx vitest run test/retry.test.ts
# then the full gates
npm run lint && npm run typecheck && npm test
```

Do not commit while only the scoped check passes unless the full check is
impossible in this environment — and say which you ran. Warnings are not
green when the repo treats them as errors (`--max-warnings=0`, `-D warnings`).

## 3. Lint rules: fix the cause, never suppress

When lint fails on a line your change touched:

1. Read the rule name in the error (`no-explicit-any`, `no-floating-promises`,
   `react-hooks/exhaustive-deps`, `import/no-cycle`, `no-unused-vars`,
   `@typescript-eslint/consistent-type-imports`, `ruff` `E501`/`F401`/`B008`,
   `clippy::needless_return`, …).
2. Find its configuration and severity. If the rule is error-level in CI, it is
   a merge blocker. Look up the rule docs if the message is unclear.
3. Change the code so the rule is satisfied for the right reason:
   - `any` → a real type, `unknown` plus narrowing, a generic, or a boundary
     parse/conversion.
   - `no-floating-promises` → `await`, `void` with a comment only when truly
     fire-and-forget and intentional, or `.catch(...)` that handles failure.
   - unused variable/import → remove it; do not prefix with `_` unless the
     signature requires the placeholder and the rule allows it.
   - exhaustive-deps → fix the effect's dependencies or move the function
     inside/outside so the dependency list is honest; do not disable the rule.
   - import cycles/boundaries → move the shared piece to the correct layer.
4. Re-run the same lint command until it exits 0.

**Suppressions are not a fix.** Do not add `// eslint-disable-next-line`,
`// eslint-disable`, `/* eslint-disable */`, `@ts-ignore`, `@ts-expect-error`
without a demonstrated compiler error, `# noqa`, `# type: ignore`,
`#[allow(...)]`, or a rule downgraded to `warn`/`off` in config. If you
believe a suppression is genuinely required (for example a third-party typing
bug), then:

- make it the narrowest possible (one line, one rule, not a file or folder),
- include a comment explaining the concrete reason and an upstream link if
  any,
- call it out in your report and in the PR/commit notes so the reviewer can
  judge it.

A change that only edits lint/type config to silence a rule your code violated
is a review failure. A config change that tightens or fixes a genuinely wrong
rule across the repo is a separate, evidenced change.

## 4. Type checks

- Run the project's real typecheck, including every tsconfig/project reference
  in a monorepo (`tsc -b`, `tsc --noEmit -p tsconfig.json`, etc.).
- `catch (err)` is `unknown`: narrow with `err instanceof Error ? err.message :
  String(err)`, not `catch (err: any)`.
- Avoid new `as any`, double casts (`as unknown as T`), non-null `!` on values
  that can be null, and `@ts-ignore`. If a cast is needed at an IO boundary,
  validate the value at runtime and keep the cast local.
- Keep strict flags happy (`strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`): use guards, optional chaining and defaulting
  rather than asserting away the error.
- Exported signatures changed by the task must keep callers compiling; do not
  loosen a shared type to silence an error you introduced.
- Python: annotate public functions; mypy/pyright errors on your lines are
  yours. Rust: `unwrap()` in library code is not a type fix; handle the error.
  Go: `go vet` and staticcheck findings are gate failures.

## 5. Formatting and generated files

- Run the repo's formatter in **check** mode first; if you need to write, run
  it only on files you changed and inspect the diff (formatting churn outside
  your claim is scope creep).
- Never hand-edit generated files, lockfiles or snapshots to silence a check
  unless the task is to regenerate them; use the project's generator and commit
  its output.
- Do not delete `.eslintignore`/`ruff` exclusions or test exclusions to make a
  failure disappear.

## 6. Pre-existing failures and CI parity

- If a check fails on code you did not touch, verify on the target branch (or
  stash/checkout a clean worktree) before calling it pre-existing.
- Report: the exact command, the failing test/rule and `file:line`, and the
  evidence it fails without your diff. Do not mix it into a claim of green.
- If CI fails but local passes, compare tool versions, lockfile state, env
  vars, OS and paths (case sensitivity, line endings), and working directory.
  Run the CI command in the same package directory.
- A gate that is not configured is a gap, not a pass. Say "no lint script
  configured; ran `tsc --noEmit` and tests" rather than implying lint ran.

## 7. When to add a check (build the lever)

If a defect escaped because nothing enforced it, add the cheapest durable
check: a type, a lint rule, an import boundary, an assertion or a CI step.
Keep it narrow and explain it. Prefer a rule that fails with a fix message over
a prose reminder in a skill.

## Reporting template

```text
Static checks (run in <worktree/package>):
- Lint: `npm run lint` — exit 0 (0 errors, 0 warnings)
- Types: `npm run typecheck` — exit 0
- Format: `npx prettier --check src/retry.ts` — exit 0
- Pre-existing: `npm run lint` in packages/web fails at src/legacy.ts:12
  (also fails on target commit <sha>; untouched by this task)
- Suppressions added: none
```
