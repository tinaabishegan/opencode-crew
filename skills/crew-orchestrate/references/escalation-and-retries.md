# Escalation, retries and recovery

How the coordinator handles worker needs, failures and conflicts without
becoming a bottleneck or a rubber stamp.

## 1. Decide or escalate (the ladder)

Every worker permission ask or question reaches the coordinator first.

| Situation | Action |
|---|---|
| Routine allow: running the repo's tests/lint/typecheck/build, Playwright for QA, reading files inside the workspace, a command the brief clearly implies | `crew_decide({ requestID, decision: "allow" })` |
| Routine deny: `git push`, deploy/apply/remote commands from a worktree task, installs or network access not in the brief, editing outside the claim, weakening a gate | `crew_decide({ requestID, decision: "deny", message: "<safe alternative>" })` |
| Answerable from the brief/repo/project conventions | `crew_decide({ formID, decision: "answer", answer: {...} })` with a specific answer and rationale |
| Product/UX choice, breaking API change, schema/data migration, deleting user data, adding a dependency or service, changing auth/security posture, disabling a quality/security gate | `crew_escalate({ title, detail, requestID?, formID?, options? })` |
| Risk to production: any deploy, rollout, production access, secret rotation, destructive remote command | Escalate; recommend the safe default (usually: stay local, open a follow-up) |
| A question you genuinely cannot answer from available context | Escalate with the question and why it matters |

Escalation etiquette:

- Title is one line the human can decide from; detail gives context, the
  options, the trade-offs and your recommendation.
- Provide `options` (short strings) when it is a choice; the human can still
  answer free-form.
- Escalating a worker's ask keeps that ask pending so the human's answer
  settles it. First answer wins; you may still `crew_decide` if you get there
  first.
- Never escalate routine chatter, every failure, or every permission prompt;
  the "Needs you" list is for genuine human decisions.
- If you escalated and the human has not replied yet, continue independent
  work — do not spin.

## 2. Retry or abandon

| Failure / state | Try retry first? | Guidance to include | Abandon when |
|---|---|---|---|
| Worker stalled/crashed without a result | Yes, once | Restate scope, ask for a quick status first if context may be lost | Repeated crashes, environment broken |
| Worker finished without committing / dirty worktree | Usually not a true failure; `crew_review` asks the worker to commit | — | — |
| Review failed at max rounds (missing requirement, weak tests, wrong approach) | Yes if the task is clear and bounded | Point at each unresolved blocker, name files and expected tests, tell the worker to run the gates | Design is wrong, brief was ambiguous, repeated same finding → re-scope into smaller tasks or escalate |
| Review found weakened tests / suppressed lint | Yes, with firm guidance | Restore assertions, remove suppressions, fix the cause; no test weakening | Worker refuses or repeats the same shortcut |
| QA failed on a real behavior bug | Yes | Exact failing check, expected vs observed, reproduction/evidence path | Repeated environment failures, requirement needs a product decision |
| QA failed because a configured command failed | Yes | Paste the failing test/rule and the likely area; tell them to run the command locally | Failure is proven pre-existing/out of scope → escalate or abandon with note |
| QA failed because a critical flow cannot be verified (no local account/server) | Maybe | Ask for a local fixture/seed or a documented manual alternative; if none, escalate | Verification is impossible in this repo without a product/test-infra change → abandon or create that task separately |
| Merge conflict | Yes (fresh worktree from current target) | Name conflicted files, tell the worker to merge/rebase the target branch and resolve, keep the change minimal | Conflicting tasks both need the same file → abandon one and re-sequence |
| Model unavailable / config invalid | No | Fix `crew_model` or `.opencode/crew.json` and re-dispatch | — |
| Task is no longer needed / out of scope | No | — | `crew_abandon({ taskID, reason })` |

Notes on retry:

- `crew_retry` starts a fresh attempt (new worktree, branch, session) with the
  original brief + prior failure detail + your notes. It is only valid for
  `failed` or `stalled` tasks; done/abandoned are terminal and active tasks
  are refused.
- Every attempt is counted; repeated blind retries waste time and budget. If
  two retries with guidance fail the same way, stop: abandon and re-scope,
  escalate, or dispatch a researcher to find the missing fact.
- You may edit `roles.qa.commands` in `.opencode/crew.json` only as an explicit
  project change (usually a separate task), never as a way to make QA pass.

## 3. Handling worker questions

- Answer with a concrete value, not "your call", when the brief already
  implies the answer.
- If multiple workers ask the same thing, answer once and consider adding it
  to the project instructions or brief template (build the lever).
- If a worker questions scope, decide: expand the brief/claim via a new task
  if it is truly needed, or tell them to report the gap and keep scope. Never
  authorize editing outside the claim in place.
- If a worker reports a pre-existing failure, decide whether it blocks the
  task's verification; if not, note it for the final report rather than
  forcing an unrelated fix.

## 4. Merge and gate refusals

Read the refusal text; it names the precondition that failed (stage not
`review_passed`, dirty worktree, dirty or wrong-branch main checkout, missing
project). Fix the actual cause:

- Wrong stage → wait for review or call `crew_review` (workers don't get
  merged before a passing verdict).
- Dirty worktree/no commits → let the worker commit; re-review.
- Dirty main checkout/other branch → that is the human's working tree; ask
  the human via escalation if it must be cleaned/stashed, never touch it.
- Merge conflict → the task fails with conflicted files; retry with guidance.

## 5. Final report checklist

- [ ] Task IDs, titles, roles and final stages.
- [ ] Commits landed and branches merged (or abandoned with reason).
- [ ] Review rounds and QA verdicts, with the commands/evidence that justify
      each pass.
- [ ] What remains open: failed/abandoned tasks, unverified requirements,
      human follow-ups (secrets, deploy approval, environment config).
- [ ] Levers added (new checks, rules or config) and their task IDs.
- [ ] No claim of "done" for anything still in `building`, `reviewing`,
      `failed` or `stalled`.
