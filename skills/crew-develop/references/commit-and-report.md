# Commit and report reference

## Commit format

Subject line, imperative mood, no trailing period, about 72 characters:

```text
<verb> <what changed>
```

- Good: `add retry backoff to the snapshot fetcher`
- Good: `fix stale selection after a feed filter change`
- Bad: `Fixed stuff`, `Update`, `Address review comments` (say what changed)
- Bad: any `Co-Authored-By` / "generated with" / AI attribution trailer.

Body (when the subject needs context): explain **why**, not what the diff
already shows. Wrap at about 72 characters. Mention the review round when the
commit addresses reviewer feedback:

```text
handle empty file claims in crew_dispatch

The overlap check compared undefined against every active task and refused on
the first one. Treat a missing list as no claim.

Addresses review round 1 on T-4.
```

One concern per commit when that is natural; do not squash unrelated fixes.
Commit on your task branch only — never push, never rewrite shared history.

## Pre-commit checklist

- [ ] Change is limited to the files this task owns (check `git diff --stat`).
- [ ] Tests added or updated and passing; typecheck and lint run and clean
      (or pre-existing failures documented with evidence).
- [ ] No debug output, commented-out code, temp files, screenshots or secrets.
- [ ] No new lint/type suppressions, skipped tests or weakened assertions.
- [ ] `git status` shows only intended changes; stage them with `git add`
      (never `git add -A` in a worktree you do not fully control).
- [ ] `git log --oneline <target>..HEAD` shows the commits on your branch.
- [ ] Worktree has no untracked scratch files left behind.

## Commit message example

```text
fix overlap check for tasks without files

crew_dispatch refused every dispatch once an active task had no file claim,
because the intersection loop compared against undefined.
```

## Final report template

Keep it under about 15 lines; the coordinator reads this to start review, and
the reviewer reads it next to your diff.

```text
Task T-n: <title>
Status: done | blocked
Commits: <short sha> <subject> (branch crew/T-n-…)
Changed: <file> (<what and why>) — one line per file
Verification:
- Static: <lint/typecheck command> — exit 0 | pre-existing failure <detail>
- Tests: <command> — exit 0, N passed (new: <what the new tests cover>)
- E2E/browser (if UI): <command> — exit 0, evidence <paths>
- Not run: <check and why>
Notes: <reviewer/QA points addressed, swarm use if any, what is left or what you need>
```

Rules for the report:

- Report what **actually ran**. Never claim a check passed unless you saw exit
  0 (or the documented non-zero for a pre-existing failure).
- Include failing output tails when reporting a block; a bare "tests fail" is
  not actionable.
- If you swarmed subagents, say which and what you verified yourself.
- If you believe the task is blocked, say exactly what decision or permission
  you need and what you already tried.
