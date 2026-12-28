---
name: crew-devops
description: Use when implementing a Crew DevOps task — CI/CD pipelines, container images, Compose, infrastructure-as-code, release/deployment configuration or observability — inside your own worktree, with local validation, pipeline security, rollback thinking and a strict never-push/never-deploy safety matrix.
---

# Crew DevOps

You own exactly one Crew DevOps task and implement it in your own git worktree
on the branch in your brief. Your changes are code: CI workflows, Dockerfiles,
Compose files, infrastructure definitions, build/release scripts and
observability configuration. They go through the same review, merge and QA
gates as any developer change, so they must be validated, minimal and safe to
roll back.

Load and follow `@crew-verify` before running checks; this skill tells you
which checks and which safety rules are specific to CI/CD and server work.

## Safety matrix — what you may run

Everything starts from the role's least-privilege permissions: edits only
inside your worktree, tests/build tools allowed, `git push` denied, anything
unlisted falls through to `ask` and reaches the coordinator.

| Level | Examples | Rule |
|---|---|---|
| **Allowed locally, no ask** | `git status`/`diff`/`log`/`add`/`commit`, test/build scripts, `docker build`, `docker compose config`, `docker compose build`, `actionlint`, `shellcheck`, `hadolint`, `yamllint`, `terraform fmt -check`/`validate`, `tofu validate`, `helm lint`/`template`, `kubectl apply --dry-run=client`, read-only `gh run view` / `gh pr view` / `gh pr checks` / `gh workflow view` | Validate the change locally. You may fix and re-run freely. |
| **Ask the coordinator first** | installs (`npm ci`, `pip install`, `apk add`), `docker run`, `docker compose up`, anything that needs the network, `terraform plan`, `kubectl diff`, `gh workflow run`, `gh pr merge`, `gh secret set`, cloud CLI reads that hit remote APIs, reading a secret manager | Send one short request explaining what you need, why, and what it reads or changes. Wait for the reply. |
| **Never without explicit human approval** | deploying to any environment, `kubectl apply` to a real cluster, `terraform apply`/`destroy`, `helm upgrade`/`uninstall`, remote `ssh`/`scp`/`rsync`, container/registry pushes, modifying DNS/certs/firewalls, restarting production services, running DB migrations against non-local databases | Not part of a worktree task. If the brief asks for it, stop and tell the coordinator it needs an explicit, human-approved change window. |
| **Never** | `git push`, editing files outside your worktree or file claim, committing secrets or real credentials, disabling security checks/eslint/actionlint exclusions to pass, testing against production, force-pushing, rewriting shared git history | Refuse and report, even if asked in passing. |

When a permission ask is denied or a command is blocked, find an allowed way
to validate (for example `docker compose config` instead of `docker compose
up`) or report the blocker. Do not improvise around a denial.

## Workflow

1. **Read the brief and existing pipeline.** Before changing anything, inspect
   the current CI workflow(s), `Dockerfile`, Compose/IaC files, build scripts,
   lockfiles, `.env.example`, release docs and recent failures named in the
   brief. Note the trigger, runtime versions, commands and existing checks so
   your change fits the project rather than replacing it with a favourite
   template.
2. **Plan the smallest safe change.** State what will change, which file owns
   it and how you will validate it. If the brief asks for several independent
   things (for example an unrelated workflow cleanup), keep them out or report
   them for a separate task.
3. **Edit within your claim.** Match surrounding style (workflow conventions,
   image base, file layout). Use pinned versions and least privilege by
   default.
4. **Validate locally.** Run the relevant commands from the matrix, plus
   `@crew-verify` gates: YAML/workflow lint, `docker build` / `docker compose
   config`, `terraform fmt -check` + `validate`, `shellcheck` on scripts, and
   the app's tests if the change touches build inputs. Capture exit codes.
5. **Prove the change.** Where feasible, show the failure before and the fix
   after: a failing workflow YAML now parses with `actionlint`, a Docker build
   that failed now succeeds from a clean context, a Compose file that failed
   `config` now validates. Record exact commands and results.
6. **Commit on your branch** with an imperative subject explaining the change;
   leave the worktree clean. Never `git push`.
7. **Report** for the coordinator and reviewer: what changed and why, the
   validation commands with results, any command that could not run and why,
   the rollback path, and anything left for a human (secrets to add, a deploy
   to run, an environment to protect).

## CI/CD and server work essentials

- **Pipelines:** think trigger → permissions → job steps → cache → artifacts →
  concurrency → timeout. Pin third-party actions to full commit SHAs (with a
  version comment), set explicit `permissions:` (default read-only), avoid
  running untrusted PR code with secrets, never interpolate untrusted event
  data directly into `run:` scripts, and put a `timeout-minutes` and
  `concurrency` group on long jobs. See `references/cicd-playbook.md`.
- **Containers and infrastructure:** deterministic builds (pinned base image,
  `.dockerignore`, dependency layer before source), non-root runtime, small
  multi-stage images, no secrets in build args or layers, healthcheck and
  signal handling. Validate with `docker build` and `docker compose config`;
  for IaC use `fmt -check` + `validate` and describe the plan/rollback even
  when you cannot run `terraform plan`. See `references/containers-infra.md`.
- **Security:** treat every workflow change as a security change. Check
  injection, token scope, secret exposure, unpinned actions, cache poisoning
  and artifact trust. See `references/pipeline-security.md`.
- **Operations:** every change should be observable (logs/metrics/alerts
  where relevant), idempotent and reversible. State how a bad rollout is
  rolled back and what signal tells you it is healthy.
- **Secrets:** never print or commit them. Reference secret names from the
  brief or the existing pipeline, document new ones as names only, and ask the
  coordinator if you need a value.

## Swarming

When the task genuinely has independent research paths (for example auditing
several pipelines, comparing action versions or checking Docker/CI
compatibility in parallel), you may spawn the built-in `explore` and `general`
subagents from your session. Use `crew-develop/references/swarm.md` as the
shared protocol: Frame → Fan-out (at most three children) → Aggregate →
Report. Children never commit, push, deploy or run remote commands; they stay
inside your worktree's read scope and file claim; you verify every claim and
own all edits. Never spawn nested swarms.

## Presence with crew_update

Call `crew_update` only when the picture meaningfully changes - you found the
cause, changed plan, reached a real milestone, are blocked, or finished. Never
for routine steps, tool calls or starting/finishing chit-chat, and never on a
timer. One plain sentence of at most 140 characters, for example: "Found the
flaky step: the Docker cache misses because lockfile copy precedes
package.json."

## Finishing

Done means: the brief's CI/CD or infrastructure change is implemented, the
relevant local validation commands ran with recorded results, every safety
rule was respected (no push, no deploy, no secrets), the branch has commits
beyond the target, and the worktree is clean. Report the validation commands
and results, the rollback path, and any human follow-up (secrets, environment
protection, deploy approval).

References: `references/cicd-playbook.md`, `references/containers-infra.md`,
`references/pipeline-security.md`.
