# Swarm playbook (developer and DevOps)

Crew implementation roles can spawn two built-in OpenCode subagents from their
own session:

- **`explore`** — fast, read-only search and code reading. It cannot spawn
  further subagents. Best for "where/how is X implemented", finding usages,
  summarising a module, checking conventions.
- **`general`** — general multi-step agent for a self-contained investigation,
  test-matrix check, or an independent slice of work you explicitly scope.
  It can spawn up to the host depth limit, so instruct it not to spawn further
  agents.

Host requirement: `experimental.subagent_depth` defaults to `2` (parent
developer → child helper; the helper cannot spawn more). If a spawn fails or
the `subagent` tool is unavailable, do the work yourself and mention it in
your report — do not work around permissions.

## When to swarm

Swarm only when it makes the result better or faster, not by default:

- Two or more independent areas of the codebase must be inspected before one
  decision (for example "find every caller of the retry client", "compare the
  auth flow in the API and the web app", "map existing CI conventions across
  three workflow files").
- A task has independent, non-overlapping slices (for example updating four
  unrelated fixtures or reading several docs/specs in parallel) and you can
  name the exact file boundary for each child.
- A broad search or log/test-matrix sweep would flood your context window,
  and a child can return a compact answer with citations.
- A DevOps task needs parallel research across pipeline files, action
  documentation, container configs or version matrices.

Do **not** swarm for a single focused edit, a small bug fix, tightly coupled
steps where each depends on the previous result, or anything where you cannot
say what the child must return. Swarming adds hand-off overhead and can
duplicate work.

## The protocol: Frame → Fan-out → Aggregate → Report

### 1. Frame

Before spawning anything, write down (mentally or in a `crew_update`):

- the one question or slice you are delegating;
- what you already know and what is out of scope;
- the exact files/area the child may read (stay inside your worktree);
- the output shape you need (for example: "list of `path:line` citations and
  a 5-line summary; no edits").

If you cannot state all four, do the work yourself.

### 2. Fan-out

Spawn at most **three** children at a time. Use one call per child, give each a
self-contained prompt (children do not see your conversation or the task
brief), and keep their scopes disjoint so they don't race on the same files.

Prompt template:

```text
You are helping on Crew task <T-n> in worktree <dir> (branch <branch>).
Goal: <one question/slice>.
Context you need: <facts from the brief, no secrets>.
Read only: <paths/area>. Do not read outside <dir>. Do not edit any files,
commit, run git push, deploy, or spawn further subagents.
Return: <exact shape — citations path:line, concise findings, commands run,
uncertainties>. Do not include secrets or long file dumps.
```

Use `explore` for read-only searches; use `general` when the child needs a
short multi-step investigation or an explicitly isolated coding slice. For
coding slices, give the child only files inside your task's file claim and
tell it to leave changes uncommitted for you to review; never let children
commit or push. If your role permissions or the host refuse a child's edit,
do the edit yourself.

### 3. Aggregate

Wait for all children. Then, before using anything:

- **Verify claims** that matter: open the cited `path:line`, re-run the
  command, or run the relevant tests yourself. A confident child can be wrong.
- **Reconcile conflicts**: if two children disagree, inspect the source or run
  the check that settles it. Do not average answers.
- **Check the boundary**: confirm no child edited files outside your claim or
  left the worktree dirty (`git status`). If a child touched files
  unexpectedly, inspect the diff and revert anything outside the task scope
  (you own the worktree).
- **Fold the result in** yourself: apply edits, run the gates, commit on your
  branch.

### 4. Report

In your final report, briefly note any swarm use: how many children, what each
was asked, and what you verified. The reviewer reads your diff; the
coordinator reads your report. Do not paste child transcripts.

## Concrete examples

**Good — parallel exploration**

> Frame: find where retry backoff is configured and how tests fake time.
> Fan-out: child A (`explore`) searches for retry/backoff config and returns
> `path:line` references; child B (`explore`) maps the test helpers for fake
> timers and existing backoff tests. Both read-only, disjoint areas.
> Aggregate: parent reads the cited files, decides the change, implements and
> tests it.

**Good — DevOps research**

> Frame: does the repo have three workflows with inconsistent Node versions?
> Fan-out: one `explore` child lists workflow files with Node versions and
> triggers; another reads `.nvmrc`/`engines` and Dockerfile base images; both
> return a small table with citations. Parent verifies and edits the workflow
> files itself.

**Bad — default swarm**

> "Implement this 20-line bug fix with three subagents." Overhead, risk of
> conflicting edits, and the parent can do it directly.

**Bad — out-of-bounds delegation**

> Telling a child to run the deploy, push a branch, or edit files outside the
> task's claim. Never. Children inherit a narrow slice of your trust; the
> worktree owner is you.

## Guardrail checklist

- [ ] A concrete Frame exists; the child prompt is self-contained.
- [ ] At most three children; scopes are disjoint.
- [ ] No child is asked to commit, push, deploy, run remote/destructive
      commands, read outside the worktree, or spawn further swarms.
- [ ] Child answers with citations/evidence, and the parent verifies what
      matters.
- [ ] `git status` and `git diff` reviewed after children finish; all final
      edits, gates and the commit are the parent's.
