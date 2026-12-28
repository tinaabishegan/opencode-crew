# Pipeline and supply-chain security checklist

A CI/CD change is a security change: workflows run code with repository tokens,
cloud credentials and secrets. Use this checklist when authoring or reviewing
pipeline changes (GitHub Actions examples; port the concepts to other systems).

## 1. Untrusted input and script injection

Never place attacker-controlled data directly inside `run:` via `${{ }}`
expansion. Event fields such as PR titles, branch names, issue bodies, commit
messages, author names and `github.head_ref` can contain shell
metacharacters. GitHub expands expressions before the shell sees the script.

Unsafe:

```yaml
- run: echo "Building ${{ github.event.pull_request.title }}"
- run: git checkout ${{ github.head_ref }}
```

Safe — pass through an environment variable, then quote it:

```yaml
- env:
    PR_TITLE: ${{ github.event.pull_request.title }}
    HEAD_REF: ${{ github.head_ref }}
  run: |
    echo "Building $PR_TITLE"
    git checkout -- "$HEAD_REF"
```

Also check:

- Expressions inside `actions/github-script` use `github.context`, not string
  interpolation; inside composite actions watch `inputs.*` in `run:`.
- Do not use `eval`, unquoted variables or `--body "$(cat ...)"` with untrusted
  content.
- PR code itself is untrusted: do not run it in a job with secrets or
  write-scoped tokens.

## 2. Trigger hazards

- **`pull_request_target`** runs in the base-repo context with secrets and a
  write token even for fork PRs. If PR code is checked out, treat it as
  untrusted; do not run build/test scripts from the PR unless the job has no
  secrets and read-only permissions. Prefer plain `pull_request` plus a
  separate privileged workflow when a label/approval is needed.
- **`issue_comment` / `issues` / `workflow_run`** triggers can be influenced by
  untrusted users; restrict who can trigger privileged jobs (`if:
  github.event.comment.author_association == 'MEMBER'` etc.) and never execute
  code from comment text.
- **`workflow_dispatch` inputs** are user-supplied; validate/enumerate them,
  and do not interpolate them raw into `run:`.
- **Scheduled workflows** run on the default branch with default-branch
  secrets; ensure they cannot be influenced by unreviewed code.
- **`pull_request` from forks** receives no repository secrets, but may get a
  read token; never downgrade to `pull_request_target` just to access secrets.

## 3. Least-privilege tokens and permissions

```yaml
permissions:
  contents: read
```

- Set top-level `permissions:` to the minimum (often `contents: read`) and
  grant per-job scopes only where needed (`pull-requests: write` for a comment
  bot, `id-token: write` for OIDC, `packages: write` only for publish jobs).
- Avoid `permissions: write-all` and default write tokens (repo settings may
  differ across forks/orgs; be explicit).
- Do not pass `GITHUB_TOKEN` to third-party steps, scripts or artifacts
  unnecessarily. Do not persist credentials in checkout unless needed
  (`persist-credentials: false`).
- Prefer short-lived OIDC federation to cloud providers over long-lived cloud
  keys in secrets. Scope trust policies by repo, branch, environment and
  workflow.
- On GitLab: protected branches/environments, masked/protected variables,
  `CI_JOB_TOKEN` scope. On Jenkins: credentials binding, no secrets in
  `sh` interpolation.

## 4. Action and dependency supply chain

- **Pin third-party actions to a full 40-character commit SHA**, with a
  version comment: `actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2`.
  Tags are mutable; `@v4` is not a pin.
- First-party `actions/*` may be pinned by SHA too in high-assurance repos.
  Avoid `uses: owner/repo@main`.
- Do not run unvetted actions with secrets or write tokens.
- Lockfile must be committed and installs must be frozen; avoid unpinned
  `curl | bash` installs. If a tool is downloaded, pin a version and verify a
  checksum when practical.
- Container base images pinned by tag/digest; build from trusted registries;
  verify provenance/SBOM where the project already does.
- Be cautious with caches: do not share a cache between trusted and untrusted
  workflows, and never cache directories that hold credentials or tokens.
- Artifacts are data, not trusted code: validate them before executing;
  upload/download artifacts with minimal retention and no secrets.

## 5. Secrets

- Reference repository/organization/environment secrets by name only; never
  echo them, print `env`, dump configs, or upload them as artifacts.
- Do not use secrets in workflows triggered by forks; require maintainer
  approval for workflows touching secrets.
- Pass secrets via `env:` for the single step that needs them; mask derived
  values where possible.
- Never commit `.env`, keys, tokens, certificates, kubeconfig, Terraform state
  or service-account JSON. Secret scanning and pre-commit hooks should catch
  them; if you find a leaked secret, do not delete it silently — report it so
  it can be rotated.
- Build args and image layers are not secret storage. Use runtime env or
  secret mounts.
- Use environment protection rules / required reviewers for production
  deploys; a deploy job should need an explicit environment approval.

## 6. Artifacts, logs and runners

- Logs may be read by anyone with repo access: keep them free of tokens,
  emails or customer data.
- Do not use self-hosted runners for public-repo PRs unless the runner is
  ephemeral and isolated; otherwise fork PRs can mine secrets or persist
  state.
- Restrict artifact downloads in `workflow_run` consumers: treat PR artifacts
  as untrusted input and never execute them with secrets or write tokens.
- Don't let later jobs trust earlier jobs' output blindly: validate generated
  JSON/YAML before using it.

## 7. Review checklist for a pipeline diff

- [ ] New triggers are necessary and cannot be abused by untrusted users.
- [ ] `permissions:` is minimal at workflow and job level.
- [ ] Every new action/image is pinned (SHA for actions, version/digest for
      images).
- [ ] No `${{ }}` untrusted input inside `run:`; env vars are quoted.
- [ ] Secrets are referenced, not printed; no secret in artifacts/logs/build
      args.
- [ ] Fork PRs cannot reach secrets or write tokens.
- [ ] Caches/artifacts cannot cross trust boundaries.
- [ ] Deploy steps require an environment/approval and are traceable to a
      commit; rollback path is written down.
- [ ] New tooling is installed deterministically with a lockfile or pinned
      version.
- [ ] `actionlint` / `shellcheck` clean; parse error-free.

## 8. Reporting

In your report, list the security-relevant decisions you made: permission
scopes, pinned action versions, triggers, secret/env changes, and any follow-up
for a human (for example "add secret `DEPLOY_KEY` to the `production`
environment", "enable required reviewers on `production`"). If a requested
change would weaken security (for example "disable the approval gate"),
implement the safe alternative or stop and escalate to the coordinator.
