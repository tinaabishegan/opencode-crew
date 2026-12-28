# Crew primary agent — design

Date: 2026-12-28
Status: approved (user asked for "a new type of agent like build and plan, that auto does this" and approved the design)

## Intent

Today Crew starts through `/ship <task>`: a command that sends the coordinator
prompt into whatever agent the session is using. Users who live in the agent
picker (Build / Plan) want a **Crew** agent they can select like those, where
typing a normal request automatically runs the Crew coordinator workflow — no
slash command required.

## Goals

- Register a visible, selectable primary agent named **Crew** (id `crew`) from
  the plugin, available in every location the plugin loads.
- Selecting Crew makes every build/change request run the Crew workflow:
  plan, state verification, dispatch developer/devops/researcher workers in
  worktrees, review → merge → QA, report. Quick read-only questions may be
  answered directly.
- The coordinator is read-only in the user's checkout: no direct edits, no
  direct subagent spawning (work goes through `crew_dispatch`), no `git push`.
  It keeps its `crew_*` tools, bundled skills, read/search/web tools,
  question/decision tools and read-only git shell commands.
- Keep `/ship` working unchanged for Build/Plan sessions and preserve an
  existing user-defined agent with id `crew`.

## Non-goals

- No change to the Crew panel, task gates, role agents, config schema or
  per-role model overrides.
- Not making `crew` the user's default agent automatically.

## Approaches considered

1. **Plugin-registered primary agent (chosen).** `ctx.agent.transform` can
   create an agent with `editor.update` when the id is new. One package stands
   alone, updates with Crew and carries permissions and prompt.
2. **Hand-written global Markdown agent** (`~/.config/opencode/agents/crew.md`).
   Works today but is user-maintained, not shipped, and drifts from Crew.
3. **Keep `/ship` only.** No picker entry; still requires typing a slash
   command every session.

## Design

- **`src/crew/prompts.ts`**: add `COORDINATOR_MARKER` ("You are the Crew
  coordinator.") and `coordinatorPrompt()` — the coordinator system prompt:
  load `@crew-orchestrate` and `@crew-verify`, run the same plan/dispatch/
  review/merge/retry/QA/report loop as `/ship`, answer pure questions
  directly, route worker asks through `crew_decide`/`crew_escalate`, never edit
  files. Share the numbered step lines with `shipPrompt` through a small
  helper so the two cannot drift.
- **`src/crew/roles.ts`**:
  - `COORDINATOR_AGENT_ID = "crew"`.
  - `coordinatorAgentDef()` returns `{ id: "crew", name: "Crew", description,
    hidden: false, mode: "primary", color: "#06b6d4", system:
    coordinatorPrompt(), permissions: coordinatorPermissions() }`.
  - Permissions: `* ask` base; allow `skill crew-*`, read/glob/grep,
    webfetch/websearch, question, all coordinator `crew_*` tools (`update`,
    `model`, `decide`, `escalate`, `dispatch`, `status`, `review`, `merge`,
    `retry`, `abandon`), read-only git shell commands; then deny edit (`**`),
    deny `git push`/`git push *`, deny subagents (`*`).
  - `registerRoles` registers the five hidden role agents plus the visible
    coordinator. Ownership detection treats a hidden agent whose prompt
    mentions `@crew-` **or** an agent whose system starts with
    `COORDINATOR_MARKER` as Crew-owned; any other user agent with the same id
    is left untouched. Crew-owned agents are refreshed on reload.
- **Docs**: README quick start offers both "select the Crew agent" and
  `/ship`; roles section documents six agents (five hidden roles + Crew);
  `crew-orchestrate` skill mentions being started as the Crew agent.
- **Version**: 1.2.0 in `package.json`, `package-lock.json` (root and
  `packages[""]`), `gui/plugin.toml`.

## Verification plan

- Unit tests in `test/crew/roles.test.ts`:
  - `coordinatorAgentDef` shape (id, name, primary, visible, colour), prompt
    (marker, `@crew-orchestrate`, `@crew-verify`, dispatch/review/merge/retry,
    devops, direct-answer rule, no-edit rule), permissions (base ask, all
    coordinator tools allowed, skill/read allowed, edit denied, subagent
    denied, git push denied, read-only git allowed).
  - `registerRoles` creates `crew` alongside the five hidden roles, preserves a
    user-defined `crew` agent, and refreshes a Crew-owned coordinator prompt.
- Full `npm test` + `npm run typecheck`.
- Live after push/update: host agent list contains `crew` with name "Crew",
    mode primary, hidden false; plugin active at the new commit; skills intact.
