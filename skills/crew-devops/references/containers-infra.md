# Containers, Compose and infrastructure-as-code

Guidance for Dockerfiles, Compose files, Kubernetes manifests, Terraform/
OpenTofu, Helm, shell scripts and similar server configuration. Validate
locally; never apply to a real environment from a worktree task.

## 1. Dockerfile

### Correctness and reproducibility

- **Pin the base image.** Prefer an explicit version (`node:22.12.0-bookworm-slim`)
  or digest; avoid `latest`. Use `-slim`/`-alpine` only if the app's native
  dependencies work there; musl vs glibc breaks are common.
- **Pin dependencies from the lockfile.** Copy the lockfile and manifest before
  source so the dependency layer caches; install deterministically (`npm ci`,
  `pnpm install --frozen-lockfile`, `yarn --immutable`, `pip install --no-cache-dir
  -r requirements.txt` with pinned/hashed deps, `go mod download`, `cargo
  build --locked`).
- **Use multi-stage builds** for compiled languages and for assets. Keep
  compilers, dev dependencies and build tools out of the runtime image.
- **`.dockerignore`** must exclude `.git`, `node_modules`, build output,
  local env files, test artifacts and secrets. Without it the build context is
  huge and may leak files into the image.
- **Set `WORKDIR`** and copy explicit paths; avoid `COPY . .` before dependency
  install. Do not copy `.env` or credentials. Build args are visible in image
  history: never pass secrets as `ARG`.
- **Run as a non-root user** (`USER app`); create the user/group explicitly.
- **Do not bake secrets** into layers or `ENV`; use runtime env vars or secret
  mounts.
- **Use exec-form `CMD`/`ENTRYPOINT`** so PID 1 receives signals
  (`CMD ["node", "server.js"]`, not shell form). Add a `HEALTHCHECK` when the
  orchestrator does not provide one. Handle `SIGTERM` gracefully.
- **Label** the image with OCI labels (`org.opencontainers.image.revision`,
  `source`, `version`) where the project does so.
- **Reproducibility:** avoid `apt-get upgrade` without pinning, avoid commands
  that depend on build date or network state; clean package manager caches in
  the same `RUN` layer (`apt-get update && apt-get install -y --no-install-recommends ... && rm -rf /var/lib/apt/lists/*`).

Minimal multi-stage example:

```dockerfile
FROM node:22.12.0-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22.12.0-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

### Validation

```sh
docker build --progress=plain -t app:local .        # does it build from a clean context?
docker image inspect app:local --format '{{.Config.User}} {{json .Config.ExposedPorts}}'
docker run --rm app:local node -v                   # only with coordinator ask (runs container)
hadolint Dockerfile                                 # if installed
```

`docker build` is allowed locally. `docker run` is an `ask`: request it when
you need a smoke test inside the image, and explain what it runs. If Docker
is not available on the worker, say so; do not claim the build ran.

## 2. Compose

- `docker compose config` validates syntax, interpolation and merge; run it
  with the repo's env file (or a safe `.env.example` copy) and confirm no
  unresolved variables.
- Avoid `version:` (obsolete in Compose v2). Use `services:`, explicit
  `image:`/`build:`, named volumes, healthchecks, `depends_on` with
  `condition: service_healthy` where startup order matters.
- Do not publish database/queue ports to the host in shared environments; map
  only what developers need. Do not put real secrets in compose files; use
  environment variables or secret files referenced by name.
- For production-like compose changes, confirm resource limits, restart
  policies (local dev: usually none or `unless-stopped`), and log rotation.
- Validation: `docker compose config -q`, `docker compose build` (local,
  allowed); `docker compose up` is an `ask` because it starts long-running
  services.

## 3. Kubernetes manifests and Helm

- Pinned image tags (by SHA) and `imagePullPolicy` as appropriate; no `latest`
  in production manifests.
- Resource `requests`/`limits`, readiness and liveness probes, `securityContext`
  (`runAsNonRoot`, `readOnlyRootFilesystem` where possible, no
  `privileged: true`), PodDisruptionBudget for critical services, sane replica
  count and rollout strategy.
- Secrets are references to existing Secrets, never literal values in Git.
- Label/selector/namespace changes can orphan resources; check `kubectl
  diff`/server-side dry-run only through the coordinator (they talk to a
  cluster). Client-side validation is allowed: `kubectl apply --dry-run=client
  -f k8s/` (and `kubectl create --dry-run=client`).
- Helm: `helm lint chart/` and `helm template release chart/ -f values.yaml`
  render locally; inspect the rendered output for the changed fields. Do not
  run `helm upgrade/install` — that is a deploy.

## 4. Terraform / OpenTofu and other IaC

- Formatting: `terraform fmt -check -recursive` (use `tofu fmt -check` if the
  repo uses OpenTofu). Validation: `terraform validate` after
  `terraform init -backend=false` when providers are already cached — `init`
  reaches the network, so ask the coordinator before running it. Never run
  `terraform apply` or `destroy`; `terraform plan` is an `ask` because it reads
  remote state/providers.
- Changes to a managed resource must be accompanied by the migration/rollback
  reasoning: replacement vs in-place update, data loss risk, state moves
  (`moved` blocks), and what `terraform plan` should show. State the expected
  plan outcome in your report.
- Do not edit `.tfstate` or `.terraform.lock.hcl` by hand. Pin provider
  versions. Avoid hard-coded credentials and remote backends in new modules.
- Secrets: reference existing secret variables/vault data sources by name; do
  not add plaintext secrets to `.tfvars`.

## 5. Shell and automation scripts

- `set -euo pipefail` (or the shell's strict mode) at the top of every script.
- Quote variables (`"$var"`); prefer arrays over word-splitting strings; use
  `--` before user-supplied paths.
- `shellcheck` clean; `shfmt -d` if the repo formats shell.
- Scripts must be idempotent and safe to re-run: no unbounded `rm -rf` on
  computed paths, no global destructive commands, no `curl | sh` installs.
  Use `mktemp -d` with traps for temporary files.
- Validate scripts with `bash -n script.sh` plus shellcheck.

## 6. Server configuration and observability

- Config files: keep environment-specific values in env/secret references,
  not committed values. Provide `.env.example` with names and safe defaults
  when adding a new setting.
- Logging: structured, no secrets or personal data; log levels configurable.
- Metrics/alerts: if changing what is monitored, update dashboards/alerts in
  the same task and say what signal confirms the rollout is healthy.
- System services (systemd units, nginx, reverse proxies): check syntax with
  the tool's config test (for example `nginx -t` only against a local config
  file) and provide reload/rollback steps for a human.
- Timeouts/retries/backoff: bound retries, use jitter, never retry
  non-idempotent operations blindly. Health endpoints should reflect
  dependency readiness.

## 7. Local validation matrix (allowed vs ask vs deploy)

| Command | Level | Notes |
|---|---|---|
| `docker build -t x .` | allowed | Local build only |
| `docker compose config` / `build` | allowed | Validate / build images |
| `hadolint Dockerfile`, `shellcheck *`, `yamllint *` | allowed | Static checks |
| `kubectl apply --dry-run=client -f ...` | allowed | No cluster contact |
| `helm lint`, `helm template` | allowed | Local render only |
| `terraform fmt -check`, `terraform validate` | allowed | Local, no remote state |
| `docker compose up`, `docker run ...` | ask | Services/containers execute code |
| `terraform init` (downloads providers), `terraform plan` | ask | Network/remote state |
| `kubectl diff`, `kubectl get` against a cluster | ask | Cluster contact |
| `terraform apply`, `kubectl apply`, `helm upgrade`, `ssh`, `docker push` | deploy | Never from a worktree; human-approved change window |

Report unavailable tooling plainly: "docker not installed on this worker;
Dockerfile validated by review only" is honest; implying a build ran is not.
