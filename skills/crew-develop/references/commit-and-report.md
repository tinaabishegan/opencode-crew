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

## Pre-commit checklist

- [ ] Change is limited to the files this task owns.
- [ ] Tests added or updated and passing; typecheck and lint run and clean.
- [ ] No debug output, commented-out code, temp files or secrets.
- [ ] `git status` shows only intended changes; stage them with `git add` (never
      `git add -A` in a worktree you do not fully control).
- [ ] `git log --oneline <target>..HEAD` shows the commits on your branch.

## Commit message example

```text
fix overlap check for tasks without files

crew_dispatch refused every dispatch once an active task had no file claim,
because the intersection loop compared against undefined.
```

## Final report template

Keep it under about 15 lines; the coordinator reads this to start review.

```text
Task T-n: <title>
Status: done | blocked
Commits: <short sha> <subject> (branch crew/T-n-…)
Changed: <file> (<what and why>) — one line per file
Checks: <command> — pass|fail (one line, include the failure tail when failing)
Tests: <new or updated tests and what they cover>
Notes: <reviewer/QA points addressed, or what is left / what you need>
```
