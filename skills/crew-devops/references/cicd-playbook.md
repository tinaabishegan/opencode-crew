# CI/CD playbook

Practical, provider-neutral guidance for designing, fixing and validating
pipelines. Examples use GitHub Actions because it is the most common; the
questions apply equally to GitLab CI, CircleCI, Buildkite, Jenkins and Azure
Pipelines.

## 1. Before changing a pipeline

1. Read the whole workflow file, not just the failing step. Note triggers
   (`on:`), job graph, `needs:`, environment, secrets, permissions, runner OS
   and matrix.
2. Get the actual failure evidence: run ID, job name, failing step and the
   relevant log lines. If the brief lacks it and you can read it, use allowed
   read-only `gh run view <id> --log-failed` (or the provider's equivalent).
3. Reproduce the failing command locally in the same working directory and
   with the same tool versions where possible. Many "CI-only" failures are
   environment differences: Node/Python version, missing lockfile update, case
   sensitivity, `TZ`, line endings, missing env var, or a step order issue.
4. Check whether the repo has a Makefile / npm scripts that CI is supposed to
   call. Prefer fixing the script over duplicating logic in YAML.

## 2. Workflow anatomy checklist

- **Triggers:** correct events and branches; PRs and pushes to the default
  branch; avoid running expensive jobs twice for the same commit
  (`concurrency` with `cancel-in-progress: true` on non-release workflows).
- **Job graph:** independent jobs run in parallel; dependent jobs use `needs:`;
  a failed step fails the job unless intentionally handled (`if: always()` only
  for cleanup/reporting).
- **Runner and versions:** pin tool versions (`actions/setup-node` with the
  project's Node version, `actions/setup-python`, Go toolchain, Rust
  toolchain). Prefer matching the repo's `.nvmrc`/`engines`/lockfile.
- **Dependencies:** deterministic installs (`npm ci`, `pnpm install
  --frozen-lockfile`, `yarn --immutable`, `pip install --require-hashes` or a
  lockfile-aware tool, `go mod download`, `cargo fetch --locked`). Cache only
  what is safe and keyed on lockfile hash.
- **Steps:** explicit `shell`, `working-directory`, `timeout-minutes`; no
  interactive prompts; no global `continue-on-error: true` on quality gates.
- **Quality gates:** lint, typecheck, tests, build, and package/image checks
  where relevant. A check that is not enforced by the pipeline is not a gate.
- **Artifacts:** upload test reports/coverage/binaries with a retention period;
  never upload secrets or `.env` files; download with minimal permissions.
- **Environments/releases:** use protected environments/approval rules for
  deploys; tag images with the commit SHA (and version), not only `latest`;
  make releases idempotent and traceable to a commit.
- **Timeouts and concurrency:** cap job duration; serialise deploys with a
  concurrency group; never cancel a deploy halfway unless rollback is automatic.
- **Failure UX:** name steps clearly; fail with an actionable message; keep
  logs free of tokens (mask/unset).

## 3. Security is part of the pipeline change

Minimum for any workflow you touch (full checklist in
`pipeline-security.md`):

```yaml
permissions:
  contents: read
```

- Set top-level least-privilege `permissions:` and elevate per job only when
  required.
- Pin third-party actions to a full commit SHA with a version comment:
  `uses: actions/checkout@<40-char-sha> # v4.2.2`.
- Never interpolate untrusted input into `run:` through `${{ }}`; pass it via
  `env:` instead. Avoid `pull_request_target` with checkout of PR code.
- Do not echo `secrets.*` or write them into artifacts.
- Do not use secrets in workflows triggered by forks (untrusted PR code).
- Prefer GitHub OIDC/cloud workload identity over long-lived cloud keys.

## 4. Caching and reproducibility

- Cache keys must include the lockfile hash and OS/toolchain version; cache
  restore keys are a fallback, not a correctness mechanism.
- Never cache `node_modules`/`.venv` across different tool versions or
  operating systems. Never cache paths with secrets.
- Docker layer cache is safe only with BuildKit inline/cache-to registry and
  pinned contexts; cache poisoning is a real supply-chain risk.
- Pin base images and toolchains; floating `latest` makes CI and production
  drift silently.
- Builds must succeed from a clean checkout with no untracked files. If they
  need generated files, generate them in a step and make that step visible.

## 5. Debugging a failing pipeline

Work in this order: syntax → triggers → dependencies/setup → command →
environment → resources.

| Symptom | Likely causes | Checks |
|---|---|---|
| Job never starts / wrong branch | `on:` filter, path filter, branch name, workflow disabled | event payload, default branch, `gh workflow list` / `gh run list` |
| "command not found" | setup step missing, wrong working directory, shell difference | versions, `working-directory`, `shell:` |
| Works locally, fails in CI | lockfile drift, OS/path case, missing env, clock/TZ, network | run exact command with `CI=true`, same Node/Python version |
| Cache always misses / stale | wrong key, restore-keys order, lockfile not copied | hashFiles inputs, path |
| Timeout / OOM | unbounded parallelism, heavy build, leaking server | split jobs, limit workers, `timeout-minutes` |
| Intermittent failure | flaky test, race, unpinned dependency, rate limit | isolate, add diagnostics, do not add retries as a fix |
| Docker build fails only in CI | `.dockerignore` missing, wrong build context, auth to registry | build locally from clean clone; `docker build --progress=plain` |

## 6. When CI is the product: validation tools

| File type | Local validation |
|---|---|
| GitHub Actions workflow | `actionlint` (add `-shellcheck=` only if shellcheck is unavailable), YAML parse |
| Shell scripts in CI | `shellcheck script.sh`, `shfmt -d script.sh` |
| Dockerfile | `docker build -t test-image:<sha> .`, `hadolint Dockerfile` |
| Compose | `docker compose config`, `docker compose build` |
| Kubernetes manifests | `kubectl apply --dry-run=client -f k8s/`, `kubeconform` if present |
| Terraform/OpenTofu | `terraform fmt -check -recursive`, `terraform validate` |
| Helm | `helm lint chart/`, `helm template release chart/` |
| Generic YAML | `yamllint .` (respect repo config) |
| Makefile/scripts | `make -n <target>` dry-run, then the target itself if local-only |

`actionlint` and `shellcheck` are not always installed. If missing, say they
were unavailable rather than claiming they ran; do not auto-install without the
coordinator's approval.

## 7. Testing a pipeline change without remote runs

- Run every shell command the workflow runs, locally, in order.
- Parse/validate the workflow with `actionlint` (catches expression typos,
  shellcheck findings, invalid runner labels and many permission mistakes).
- For matrix changes, spot-check the oldest and newest versions the project
  supports.
- For release/deploy job changes, do a tabletop test: list the exact sequence,
  required secrets/permissions, idempotency, failure handling and rollback.
  State clearly that the deploy itself was not executed.

## 8. Release engineering and rollback

Any deploy or release change needs a rollback story before it needs a deploy:

- Versioned artifacts/images by commit SHA; previous version remains available.
- Backward-compatible database migrations (expand/contract) or an explicit
  backup/restore step; never a destructive migration in the same release as
  app code that still needs the old column.
- Blue/green, canary or rolling strategy stated where relevant; health checks
  and readiness probes configured; `maxUnavailable`/`maxSurge` sane.
- Clear observability: what logs/metrics/alerts show success or failure, and
  who gets alerted.
- No secrets in repo or logs; secret rotation path documented by name only.

## 9. Report template for pipeline changes

```text
Changed: .github/workflows/ci.yml — <what and why>; Dockerfile — <what and why>
Validation:
- actionlint .github/workflows/ci.yml — exit 0
- shellcheck scripts/ci/*.sh — exit 0
- docker build -t app:<sha> . — exit 0 (clean context, <base image>)
- docker compose config — exit 0
Not run: CI run itself (requires push/remote; a human or a later approved step must trigger it)
Rollback: revert commit <sha> or re-tag previous image <tag>; no data migration involved
Follow-ups for human: add repository secret <NAME>; enable environment protection for `production`
```
