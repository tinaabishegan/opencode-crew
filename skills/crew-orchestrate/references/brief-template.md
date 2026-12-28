# Brief template and worked examples

The brief is the worker's only context besides its skill and the repo. A good
brief is short, concrete and testable; a vague brief produces a vague diff and
a long review loop.

## Template

```text
Outcome: <one or two sentences on what must be true when done>
Why / context: <the problem, the failing behavior, links to files and lines>
Scope:
- Files you own (also pass as `files` to crew_dispatch): <paths>
- Do not touch: <paths/areas; if you need one, stop and ask>
Constraints: <compat, style, API shape, performance, security, no new deps>
Verification plan (done means):
- <lint/type/test command> passes; add/update tests for <cases>
- <behaviour check> (e.g. Playwright flow / CLI invocation / docker build)
- <what evidence to report>
Known facts: <error output, reproduction steps, earlier attempt failure, related tasks>
Swarm (optional): <"You may swarm explore/general for X and Y; parent owns edits" or omit>
```

Add for specific roles:

- **developer**: the user-visible behavior, test expectations, any migration/
  compatibility note.
- **devops**: the existing pipeline/container files, the failure log, local
  validation commands allowed, the explicit "do not deploy/push" reminder,
  rollback expectation, and which secrets/env vars a human must add (names
  only).
- **researcher**: the exact questions to answer, which areas to inspect, the
  output shape (answer first, findings with `path:line`, confidence, open
  questions), and that no edits are allowed.

## Examples

### Good developer brief

```text
Outcome: retrying a failed webhook delivery uses exponential backoff with jitter and never exceeds 5 attempts.
Why: deliveries currently retry every 100ms forever; see src/webhooks/deliver.ts:84 and the incident notes in docs/incidents/2026-12-webhook-storm.md.
Scope:
- Own: src/webhooks/deliver.ts, test/webhooks/deliver.test.ts
- Do not touch: src/webhooks/receiver.ts, package.json
Constraints: no new dependencies; existing public signature of deliverWebhook stays unchanged.
Verification plan:
- `npm run lint`, `npm run typecheck`, `npm test` pass
- New tests: 1st retry ~200ms with jitter bounds, 5th attempt gives up, permanent failure is not retried, fake timers only (no real sleeps)
- Run the tests and report the command output.
Known facts: existing tests mock the HTTP client in test/webhooks/helpers.ts.
```

### Bad developer brief

```text
Fix the webhook retry bug and make tests pass. CI is red, hurry.
```

Problems: no reproduction, no file pointers, no success criteria, no scope,
and the "hurry" pressure invites shortcuts.

### Good DevOps brief

```text
Outcome: the PR workflow runs lint, typecheck and tests on Node 22, uses least-privilege permissions and pinned actions, and no longer fails at the test step.
Why: main runs fail at `npm test` because CI uses Node 20 while the lockfile requires 22; see .github/workflows/ci.yml and the latest failed run.
Scope:
- Own: .github/workflows/ci.yml, Dockerfile (only the node base image tag)
- Do not touch: package.json, src/**
Constraints: keep job names stable; no deploy jobs; validate locally.
Verification plan:
- `actionlint .github/workflows/ci.yml` exit 0
- `docker build -t app:test .` exit 0
- Report the exact commands and results; do not push or run the workflow.
Known facts: the repo uses npm ci; base image should be node:22.12.0-bookworm-slim.
```

### Good researcher brief

```text
Outcome: we know every place that persists or reads the Crew root record and the exact schema version, so we can scope a migration task safely.
Questions:
1. Which source files write/read the persisted root record?
2. What schema version is stored and how is an unknown version handled?
3. Which tests pin that behavior, and is there any migration code?
Scope: read-only in the main checkout; start at src/crew/roots.ts and src/crew/deps.ts.
Output: answer first; findings with path:line citations; confidence (high/medium/low); open questions.
```

## Common brief mistakes

| Mistake | Fix |
|---|---|
| No verification plan ("make it work") | Name the commands and observable behavior that define done. |
| Multiple independent outcomes in one task | Split into separate tasks with disjoint file claims. |
| File claim missing or too broad | List the exact files; broad directories block other work. |
| Hidden decisions ("use whatever seems right") | State the constraints; if a product choice is open, escalate before dispatch. |
| Asking for "all tests" without naming the new cases | List happy path, boundary and failure cases expected. |
| Pasting the whole issue log | Include the relevant error lines and a file pointer; link the rest. |
| Asking a worker to skip gates or "temporarily disable" a rule | Never. If the gate is wrong, make that a separate, explicit task. |
| Sending CI/Docker/infra work to a developer because it is "just config" | Use the devops role. |
| Telling a worker to "use lots of subagents" on a tiny fix | Swarm only for genuinely independent work lanes; see swarm rules. |

## Retry notes

`crew_retry({ taskID, notes })` appends your notes to the brief together with
the failure detail. Write them as a correction the worker can act on:

```text
The previous attempt failed QA because the empty-state screenshot was never
taken and the list still showed the loading spinner after the API returned [].
Fix the empty branch in src/pages/Notes.tsx and add the empty-state check to
test/notes.test.ts before committing; do not touch the pagination code.
```

Avoid "try again", "fix the tests" or pasting the full log without pointing at
the cause.
