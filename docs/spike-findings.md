# Crew — spike findings (Task 1)

Date: 2026-12-27. OpenCode v2.6.7 (Desktop app + `opencode-cli.exe` service). Windows 11, Node 24.18.

A throwaway plugin (`crew-spike`, package `opencode-crew-spike`) was built with both halves:

```
spike/
  package.json        exports { ".": "./src/index.ts", "./gui-experimental": "./gui/plugin.toml" }
  src/index.ts        server half (tools, skill, agents, hooks, events, RPC)
  src/rpc.ts          Rpc.define({ id: "spike", ... }) imported from "@opencode/plugin/rpc"
  src/helper.ts       relative-import probe
  gui/plugin.toml     id/name/version/contract "1.22"/entry "init.ts"/capabilities ["server-rpc"]
  gui/init.ts         panel + titlebar item + command + Server.RpcAsync + Server.OnEvent
  driver*.mjs         probes (kept only as a record; deleted with spike/)
```

It was exercised against (a) a private `opencode serve --port 4611` started in a scratch git project (`spike-app`) configured with `{"plugins": ["<abs path to spike>"]}`, and (b) the live Desktop app and its background service (`opencode-cli serve --service`, HTTP on `127.0.0.1:28894`), with the spike plugin installed **globally** in `~/.config/opencode/opencode.json` for the GUI/RPC part. All temporary config changes and worktrees were removed afterwards; the spike folder itself is deleted at the end of the task.

> Temporary test files: `D:\workbase\.opencode\opencode.json` (removed) and the global plugin entry (restored from backup). The Desktop app was restarted at the end without `--plugin-dir` and minimised again. A number of throwaway sessions named `spike …` were created in a scratch project (`spike-app`) inside the plan's SDD workspace; the project and DB rows remain in the user's OpenCode data but are harmless and are not referenced by anything.

---

## U1 — GUI plugin loads, panel renders, hot reload

**Run.** Closed the running Desktop app, launched a fresh instance:

```
opencode-desktop.exe --plugin-dir D:\workbase\plugin\spike\gui --plugin-hot
```

The GUI half is a folder with `plugin.toml` + `init.ts` as shown in the docs. `init.ts`:

```ts
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const changed = ctx.CreateSignal()
  ...
  ctx.AddPanel({ id: "main", title: "Spike", width: 320, render: (view, props) =>
    view.Memo("spike", `${changed.Version()}:...`, () => ui.col({...}, [...])) })
})
```

**Observed.**

- Both imports resolved with **no local `node_modules`** inside the plugin folder. `.ts` is accepted directly (`entry = "init.ts"`); no build step.
- `--plugin-dir` only takes effect on a **fresh launch**. Launching a second time while the app was already running brought the existing window back to the foreground but did **not** load the plugin (no titlebar pill appeared). The app is single-instance; the plugin appears in the side-panel tab strip as `Spike` once loaded.
- `Layout.OpenPanel("main")` called from a `task.delay(1.0, ...)` in setup opened the panel in the routed session's side region automatically. `render(view, props)` received `props.sessionId`; the node tree drawn (`ui.text`, `ui.button` with `onPress: view.Handler(...)`, `ui.col({gap, pad})`) rendered as expected.
- `changed.Fire()` after an async `Server.RpcAsync` callback, with `changed.Version()` in the `view.Memo` key, re-rendered the text live.
- `--plugin-hot` reloaded the plugin in place on saving `init.ts` (setup ran again, panel re-opened, auto-probe re-ran). A changed file does not require a relaunch.
- `ctx.AddTitlebarItem(...)` registered fine. The pill is not shown in the top titlebar unless `alwaysInTitlebar: true` is set; in this layout it appeared as an icon-only item in the sidebar footer (bottom-left), so for a visible pill / brand mark the plan should set `alwaysInTitlebar: true` or rely on the panel tab + dock badge.
- **Windows GUI-subsystem notes.** `opencode-desktop.exe --plugin-index` prints nothing to a terminal (the exe is a 343 KB GUI launcher for `opencode-desktop.dll`); do not depend on CLI stdout from the desktop binary. The Desktop window is titled `OpenCode` (classless top-level window). `PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT=2)` captured the full window bitmap even while it was occluded by a full-screen video and behind other windows — usable for visual verification from helper scripts without bringing the app to the front. GUI `console.log` output was not found in any log file; surface errors in the panel UI instead of relying on console logs. The app's log dir (`%LOCALAPPDATA%\rune-opencode.stable\Logs`) was stale; the server log is `~/.local/share/opencode/log/opencode.log` (and did not contain plugin `console.log` lines either).

**Decision.** `plugin.toml` stays `id = "crew"`, `contract = "1.22"`, `entry = "init.ts"`, `capabilities = ["server-rpc"]`. GUI hot reload (`--plugin-hot`) is the iteration loop; `--plugin-dir` only on a fresh launch. Use `alwaysInTitlebar: true` on the Crew titlebar item if the pill is expected in the top bar. For manual GUI verification use `PrintWindow` (or a description in the README) rather than `--plugin-index` stdout.

---

## U2 — RPC call from the GUI, RPC events, and *where* RPC goes

**Run.** Panel button and auto-probe called `Server.RpcAsync("spike", "echo", { msg })`; server half registered `Rpc.define({ id: "spike", methods: { echo, probe }, events: { updated } })` with `ctx.rpc.register(Spike, handlers)` and emitted via `registration.events.emit("updated", { text })`. The GUI subscribed with `Server.OnEvent("rpc.spike.", { allServers: true }).Connect(ev => ...)`.

**Observed.**

- `Server.RpcAsync("spike", "echo", { msg: "auto" })` returns a `ServerResponse`-like object. On success `res.ok === true` and `res.json === { output: { text: "pong:auto" } }` (the RPC output is wrapped in `output`). On failure `res.ok === false` and `res.error` was the string `"RPC is unavailable: spike"`.
- **Location matters.** With the spike plugin configured only as a project plugin for `D:\workbase` (`.opencode/opencode.json`), the GUI call **failed** (`POST /api/rpc/spike/echo → 400 rpc.unavailable`) even though the plugin was loaded for `D:\workbase`. A direct HTTP probe showed why: `POST /api/rpc/spike/echo` **without** a location resolves against the server's **default location** — the home directory `C:\Users\tinaabishegan` (`ctx.location.directory`), not the routed session's directory. Adding `?location[directory]=<urlencoded dir>` or header `x-opencode-directory: <urlencoded dir>` routes to that location's instance. After installing the spike plugin **globally** (`~/.config/opencode/opencode.json` `plugins`), the default-location instance loaded and the same GUI call returned `res.ok === true` with `pong`.
- RPC events: the event from the server arrived in the GUI through `Server.OnEvent("rpc.spike.", { allServers: true })`; the observed event type string is **`rpc.spike.updated`** (prefix `rpc.<rpcId>.`). The handler fired within the same frame as the echo response; the panel showed `events: rpc.spike.updated` right after `{"output":{"text":"pong:auto-3"}}`.
- The same `rpc.spike.updated` event also appears on the public event stream: `ctx.event.subscribe()` inside a plugin instance and the HTTP SSE `GET /api/event`.
- RPC output schemas are validated strictly. Returning `{ ok: true, text: undefined }` produced HTTP 500 `rpc.invalid_output` ("Expected string at [text]"). JSON-schema `additionalProperties: false` outputs must match exactly.
- Direct HTTP details (used by the probes): `POST /api/rpc/<rpcId>/<method>` body `{"input": {...}}` → `{"output": {...}}`; HTTP Basic auth `opencode:<password>` (the service password is in `~/.config/opencode/service.json`; a private `opencode serve` prints `server password <pw>` on startup). `GET /api/event` with `Accept: text/event-stream` and the same auth streams all events; frames are `data: {json}` with fields `id`, `type`, `data`, `location` (the SSE stream starts with `server.connected`).

**Decision (architecture ruling).** Crew is installed **globally**, and the GUI keeps calling `Server.RpcAsync("crew", …)` with no location tricks — it reaches the **default-location (home dir) plugin instance**. That instance must be the one serving the panel. See "Instance topology" below for how state is shared with the other location instances.

---

## Instance topology (new finding that changes the plan's `CrewDeps`/`Roots` shape)

**Run.** While the spike plugin was installed globally, the service reloaded it once per known location. `setup.log` and an RPC probe (`probe op=hub`, which increments and reads a `globalThis.__crewSpike` counter) were observed from four instances.

**Observed.**

- Four separate plugin instances ran in **one process** (pid 7876), each with its own `ctx` and its own `ctx.location`:
  `D:\mcAA`, `C:\Users\tinaabishegan` (home/default), `D:\workbase`, `D:\workbase\plugin\.superpowers\sdd\2026-12-27-crew\spike-app`. `setup` runs once per location instance.
- **`globalThis` is shared across instances.** `globalThis.__crewSpike.count` reached 4 (incremented by every setup) and a `pings` counter incremented from one instance was visible in all others. Module-level state therefore can be shared if it is published on `globalThis` (use a single namespaced key and keep all mutable state inside it).
- **Every instance's `ctx.event.subscribe()` delivered events from every location**, not just its own: the home instance's buffer contained `session.*` events whose `location.directory` was `D:\workbase` and `session.permissions` for the currently routed workbase session. (Each instance has its own event buffer; counts differed by 1–2 due to timing.)
- A session **in another location** can be read and driven from the home instance: `ctx.session.get({ sessionID })` for the workbase session returned its info. `ctx.session.create({ location: { directory: <other project worktree> }, agent: "crew-spike-role", metadata })` created a session in the spike-app worktree while called on the home instance.
- `ctx.worktree.create({ projectID: <spike-app projectID>, name })` **succeeded from the home instance** even though the home instance's own `ctx.location.project.id` is the home project. `projectID` is an explicit argument, and the create used the target project's canonical dir. `ctx.worktree.list({ projectID })` returned `{ directory, strategy: "git" }` entries for that project.
- Concurrent `ctx.session.create` calls from the home instance produced sessions whose `location.directory` is the requested directory; the created session's `projectID` was the target project's.

**Decision (ruling R1 — process-wide hub).** All mutable plugin state (roots, tasks, asks, needs, feed, model overrides, timers, wake queues, subscriptions, transforms bookkeeping) lives in **one hub object published on `globalThis`** under a single key (e.g. `__opencodeCrewHub_v1`). Every location instance's `setup(ctx)` does `const hub = globalThis[key] ??= createHub(ctx, …)`, registers its transforms as before, and forwards every RPC/tool/hook call to the hub. One hub-owned event subscription plus the RPC registration happen once (the first instance to create the hub; the default-location instance is the one whose RPC the GUI hits, but any instance can service tool calls). Consequence for Task 6: `CrewDeps` is built once and stored on the hub; `roots`/`observe` functions are hub-owned, not per-instance; a second `setup` in the same process must not start a duplicate subscription or re-register the RPC (guard with a `hub.registered` flag). Storage belongs to the hub and its owning ctx.

---

## U3 — Tool naming and observation

**Run.** Registered a tool with `editor.namespace({ name: "crew", … })` + `editor.add({ name: "ping", options: { codemode: false }, … })`; first without, then with `options.namespace: "crew"`. Asked a session to call the tool. Registered `ctx.tool.hook("execute.before"/"execute.after")` and watched events.

**Observed.**

| Signal | Data |
|---|---|
| `ctx.tool.list()` id | `ping` when `editor.namespace()` was declared but `options.namespace` omitted; **`crew_ping`** once `options: { namespace: "crew", codemode: false }` was set |
| hook `execute.before` | `{ tool: "crew_ping", sessionID, agent: "build", messageID, id: "call_8e3…", input: {…}, codemode? }` |
| hook `execute.after` | same fields + `status: "completed"` and `result` (or `status: "error"` + `error`); fired for the same call |
| tool executor `context` | `{ sessionID, agent, messageID, id, progress, tool, signal }`; `context.id === hook id` |
| event `session.tool.input.started` | `{ sessionID, assistantMessageID, id: "call_8e3…", name: "crew_ping" }` — **the only event that carries the tool name with the call id** |
| event `session.tool.input.ended` | `{ sessionID, assistantMessageID, id, text: "{\"message\": \"hook-test\"}" }` (raw JSON args as text) |
| event `session.tool.called` | `{ sessionID, assistantMessageID, id: "call_8e3…", input: { message: "hook-test" }, executed: false }` — **no tool name** |
| event `session.tool.progress` | present (seen for long shell calls) |
| event `session.tool.success` | `{ sessionID, assistantMessageID, id, content: [{type:"text", text:"pong: hook-test"}], metadata: {truncated:false}, executed: false }` |
| event `session.tool.failed` | seen for denied/rejected permission calls (tool result = error) |

- Ordering: `session.tool.input.started` → `session.tool.input.ended` → `session.tool.called` → (`session.tool.progress`*) → `session.tool.success` | `session.tool.failed`.
- Built-in tools include an **`execute`** meta-tool (Code Mode): models may run code that calls other tools; `session.tool.input.started.data.name` is `execute` for that. Label it as "Running code" in activity lines; do not rely on seeing inner tools as separate `session.tool.*` events (they were not emitted separately in the observed run; the `execute` call was the only tool event).
- `shell` is the tool name in V2 (not `bash`); the permission action is `shell`.
- Tools are available across instances: tools registered by the plugin are visible in `ctx.tool.list()` of the server and were callable from a session in another location.

**Decision (ruling R2).** Observe tool activity from the events keyed by call id: map `session.tool.input.started` (`name` + `id`) to `session.tool.called` (`input`), then `session.tool.success` / `session.tool.failed`; keep `ctx.tool.hook("execute.before"/"execute.after")` as a cross-check/fallback (the plan's `tool.before`/`tool.after` normalized events come from these hooks and carry the effective name, which matches `input.started.data.name`). **Every `crew_*` tool must set `options: { namespace: "crew", codemode: false }`** in `editor.add` (and `editor.namespace({ name: "crew", description })`) to get its effective `crew_<name>` name. The spike's `crew_ping` was visible to the model under that name and invoked correctly. `describeTool` should map `execute` → "Running code" and `shell` → "Running …".

---

## U4 — Synthetic wake-up

**Run.** Created a root session (`ctx.session.create({ title, model })`), called `ctx.session.synthetic({ sessionID, text: "Reply with the single word OK and nothing else." })` on an idle session while subscribed to events.

**Observed.** The call returned an inbox item; the session ran a full turn: `session.inbox.enqueued` → `session.inbox.delivered` → `session.execution.started` → `session.step.started` → `session.step.first-token` → `session.reasoning.*` / `session.text.*` / `session.step.streamed` → `session.step.ended` → `session.execution.succeeded` in ~1.6 s. The assistant message was `OK`. `session.execution.succeeded.data.sessionID` matched the root session.

**Not exercised.** Synthetic while the target session is already executing (queueing). `/api/session/{id}/synthetic` and `ctx.session.synthetic` share the same inbox mechanics; the inbox events (`session.inbox.enqueued` before `execution.started`) indicate queued delivery. Treat "wake while busy" as queued-safe and confirm in Task 14's manual check.

**Decision.** No change: use `ctx.session.synthetic({ sessionID, text })` for wake-ups (coalesced), and watch `session.execution.*` / `session.inbox.*` for state.

---

## U5 — Bundled skills registered via transform, loaded by role agents

**Run.** In `setup`: `ctx.skill.transform(editor => editor.add({ id: Skill.ID.make("crew-spike-test"), name: Skill.Name.make("Crew Spike Test"), description: "…", path: Skill.Info.fields.path.make("…/SKILL.md"), content: "The secret word is PELICAN-42…" }))`. Registered a hidden `mode: "subagent"` agent `crew-spike-role` with `permissions: [{action:"skill", resource:"crew-*", effect:"allow"}, …]` and `system: "…Load and follow the @crew-spike-test skill when asked."`. Created a session with `agent: "crew-spike-role"` and prompted: "Load the @crew-spike-test skill and reply with the secret word only."

**Observed.**

- `ctx.skill.transform` works; `Skill.ID.make` / `Skill.Name.make` / `Skill.Info.fields.path.make` are the constructors available from `@opencode/plugin` (schema brands). `path` is only metadata (the file did not exist; content came from `content`).
- `ctx.skill.list()` returns **`{ location, data: SkillInfo[] }`** (not a bare array). Entries: `{ id, name, description, path }` (+ `autoinvoke` optional). The registered skill appeared as `id: "crew-spike-test"`.
- The role session loaded the skill and answered **`PELICAN-42`** in both (a) a session in the project directory and (b) a session created at a worktree directory (`location: { directory: wtDir }`). So attribution by `@skill-id` in the system prompt + `{action:"skill", resource:"crew-*", effect:"allow"}` works for hidden subagents and requires no files on disk.
- After registration the skill also showed up in the live harness's available-skills list (visible to normal sessions too — the description drives auto-invocation, so bundled skill descriptions should be role-specific and not overly broad; the plan's `crew-*` skill permission stays role-only).
- `skill` is also a tool name in `ctx.tool.list()`.
- Reload: editing/reloading the plugin re-ran the transform; the skill list updated automatically.

**Decision.** Keep the plan's `ctx.skill.transform` registration with `id`, `name`, `description`, `path`, `content` (no `autoinvoke: false` on role skills). **`ctx.skill.list()` shape is `{ location, data }`** — the smoke check in `crew_status` must read `.data`. No fallback to copying files into `~/.config/opencode/skills/` is needed.

---

## U6 — Forms

**Run.** On a root session: `ctx.session.form.create({ sessionID, title, fields: [{ key: "answer", title: "Answer", type: "string", required: true }] })`; `form.list`; `form.reply({ sessionID, formID, answer: { answer: "staging" } })`; watched events.

**Observed.**

- `form.create` returns `Form.Info`: `{ id: "frm_…", sessionID, title, fields: [{ key, title, required, type }] }`.
- `ctx.session.form.list({ sessionID })` returns an array of pending forms (length 1 after create, 0 after reply).
- Events: `form.created` then `form.replied` with `data: { id: formID, sessionID, answer: { answer: "staging" } }`. The reply call itself returned nothing (`undefined`).
- `ctx.session.form.get({ sessionID, formID })` and `ctx.session.form.cancel({ sessionID, formID, message })` exist (cancel not exercised). HTTP API: `GET/POST /api/session/{id}/form`, `POST /api/session/{id}/form/{formID}/reply`.
- Form fields support `type: "string" | "number" | "integer" | "boolean" | …`, `options` (select), `when`, etc. (schema in the client types) — enough for structured questions from workers.

**Not verified.** Whether a form created on a coordinator session visibly appears in the Desktop chat UI (forms created were on sessions not open in the window). `form.replied` is the reliable settlement signal; the plan's mirrored-form path (`crew_escalate` creates a form on the coordinator's session) should be manually checked in Task 15, and the panel should never depend on the form being answered in the UI alone.

**Decision.** Keep the plan: forms are the mechanism for `crew_escalate`'s mirrored question and for worker questions (`crew_decide` → `form.reply`). Tests should fake `form.reply`. Add a Task 15 manual check that the form renders in Desktop.

---

## U7 — Permission asks, replies, rule shapes

**Run.** Agent `crew-spike-asker` with `permissions: [{action:"read",resource:"*",effect:"allow"}, {action:"bash",resource:"*",effect:"ask"}]` still asked for a shell command (because the V2 action is `shell`, not `bash`). Then a session was prompted to run `echo hello-from-asker`; the `permission.asked` event was answered two ways: (1) a separate `probe` RPC called `ctx.permission.reply({ sessionID, requestID, decision: "once" })`; (2) a flag in the event loop made the handler itself `await ctx.permission.reply(...)` as soon as `permission.asked` arrived. Then rule-ordering tests with agent `crew-spike-trusted` (`mode: "subagent"`, permissions `[{action:"*",resource:"*",effect:"ask"}, {action:"skill","crew-*","allow"}, {action:"read","*","allow"}, {action:"glob","*","allow"}, {action:"grep","*","allow"}, {action:"edit","*","allow"}, {action:"shell","echo *","allow"}, {action:"shell","git status *","allow"}, {action:"shell","node -v","ask"}, {action:"shell","git push *","deny"}, {action:"question","*","deny"}, {action:"subagent","*","deny"}]`) and cases: `echo allowed-ok`, `git push origin main`, `node -v`, `write spike-note.txt`, plus a session created with `permissions: [{action:"edit",resource:"*",effect:"deny"}]`.

**Observed.**

- `permission.asked` data: `{ id: "per_…", sessionID, action: "shell", resources: ["echo hello-from-asker"], save: ["echo *"], source: { type: "tool", messageID, id: "call_…" } }`. The event's envelope `id` is an `evt_…`; the request id for `reply` is `data.id`. `save` is the proposed "always allow" pattern (`echo *` for the shell command).
- Replying `"once"` produced `permission.replied`, then `session.tool.progress`, `session.tool.success`, `session.execution.succeeded`; the tool output was `hello-from-asker`. Replying `"reject"` (with optional message) produced `session.tool.failed`, and the run still ended with `session.execution.succeeded` (the model continued with the failure).
- **Auto-reply from the event handler works**: inside `for await (const event of ctx.event.subscribe())`, `await ctx.permission.reply({ sessionID, requestID: data.id, decision: "once" })` succeeded; the tool then completed. No deadlock observed.
- **V2 permission action names** (docs + observed): `read`, `edit` (covers edit/write/patch), `glob`, `grep`, `shell` (resource = command string), `subagent` (agent ID), `skill` (skill ID), `question` (`*`), `webfetch` (URL), `websearch`, `generate_image`, `external_directory`, `browser`, and MCP tools as `<server>_<tool>`. Using `bash` in rules does nothing.
- **Base policy.** Every agent starts with `{action:"*",resource:"*",effect:"allow"}` plus `.env` read asks; agent `permissions` are appended after that, last match wins. Setting the first agent rule to `{action:"*",resource:"*",effect:"ask"}` flips the default to ask while later specific allow rules still win.
- Verified with the trusted agent: `echo allowed-ok` ran with **no** `permission.asked`; `git push origin main` failed (`session.tool.failed`) with **no** ask (deny); `node -v` raised `permission.asked` `{action:"shell", resources:["node -v"], save:["node *"]}` (ask); `write spike-note.txt` ran with no ask and created the file (edit allow). After a `reject`, the agent's run still ended `session.execution.succeeded`.
- **Session-scoped rules work and are appended after agent rules**: `ctx.session.create({ …, permissions: [...] })` accepted `permissions`, returned in the session info, and a session with `{action:"edit",resource:"*",effect:"deny"}` did **not** create `spike-note2.txt` and raised no ask. (The run did not reach `execution.succeeded` within 90 s, so how the model reacted after the deny is unrecorded; the deny itself held.)
- **Appended subagent rules**: reading `ctx.agent.list()` after the transform showed each custom `mode:"subagent"` agent's permissions as *my array plus* `{action:"browser",resource:"*",effect:"deny"}` and `{action:"skill",resource:"browser",effect:"deny"}` appended at the end. Because last match wins, an agent-level `browser allow` written inside the transform is overridden by that trailing deny. A **session-scoped** `{action:"browser",resource:"*",effect:"allow"}` passed at `session.create` did take effect (no permission ask when the agent tried `browser_navigate`; see U10).
- `ctx.permission.list({ sessionID })` exists for reviewing pending requests; `ctx.agent.list()` returns `{ data: [...] }`-style or array (handled both; the probe found `crew-*` agents with `id`, `mode`, `hidden: true`, `permissions`).

**Decision (rulings R3/R4).**

- Role agent permissions use V2 names, with `{action:"*", resource:"*", effect:"ask"}` first, then explicit allows/denies. For the developer role: read/glob/grep/edit allows, read-only git + dev/test/build shell allows, `git push *` deny, `question` and `subagent` denies, `skill crew-*` allow. `roles.qa.browser` is enforced with a **session-scoped** rule at `session.create` (`browser * allow` when true; otherwise it stays denied by the appended agent rules), not only in the agent definition. `roles.qa.browser: false` → no allow (trailing deny stands).
- Escalation ladder implementation note: `permission.asked` handlers may call `ctx.permission.reply` directly (verified). The plan's "worker ask → wake coordinator, don't reply automatically" flow should therefore simply **not** reply for worker sessions, only record the ask and wake the coordinator; the coordinator's `crew_decide` (or panel) calls `reply`.
- Trailing platform rules are appended *after* the transform's array; if a role needs an action that the platform denies for subagents (browser), use session-scoped rules. Check `ctx.agent.list()` output in `crew_status` if a role's rules look wrong.

---

## U8 — Worktree creation, branches, hidden role agents at worktree locations

**Run.** From the standalone server (location `spike-app`) and later from the home instance: `ctx.worktree.create({ projectID, name: "spike-wt" })`; `git -C <dir> checkout -b spike-branch`; `git -C <dir> branch --show-current`; `ctx.session.create({ title, agent: "crew-spike-role", location: { directory: wtDir }, metadata: { crew: { rootID, taskID: "T-1", role: "developer", parentID: rootID } }, model })`; `ctx.session.get`; prompt; `ctx.worktree.list({ projectID })`; `ctx.worktree.remove({ projectID, directory, force: true })`.

**Observed.**

- `worktree.create({ projectID, name: "spike-wt" })` returned `{ directory: "C:\\Users\\tinaabishegan\\.local\\share\\opencode\\worktree\\88ee22\\spike-wt" }`. `name` is a folder suffix under the app's data dir; the returned path is authoritative.
- `git -C <dir> checkout -b spike-branch` worked; `branch --show-current` = `spike-branch`.
- `worktree.list({ projectID })` → `[{ directory: <wt>, strategy: "git" }, { directory: <project root> }]`.
- `session.create` accepted `location: { directory: wtDir }`, resolved the hidden agent `crew-spike-role`, stored `metadata.crew` verbatim, and the returned session had `location.directory = wtDir`, `metadata.crew = {…}`, `agent = "crew-spike-role"`, and **no `parentID`** (top-level session — link via metadata, as planned).
- Prompting that session worked (loaded `crew-spike-test` skill and answered the secret word), so a hidden role agent in a worktree has its skills.
- `worktree.create` worked from the home instance using the **spike-app project's** projectID (`88ee22…`), producing `…\worktree\88ee22\spike-wt-cross`; a session created there from the home instance also resolved.
- `worktree.remove({ projectID, directory, force: true })` **failed on Windows** with `failed to delete 'C:/Users/…/worktree/88ee22/spike-wt': Permission denied` even though the server had no active handles and the session using it was idle. The first removal failure left the directory and registration in place; a later `git worktree remove --force` (manual cleanup) succeeded. The API returns errors as thrown exceptions (the RPC wrapped them as op failures).

**Decision.** Use `ctx.worktree.create({ projectID, name })` with `projectID` from the root session's `projectID` / `location` (not `ctx.location.project.id` — the hub instance's own location is the home dir), store the returned `directory`; run `git checkout -b <branch>` in it via `git -C`. Treat `worktree.remove` as **best-effort**: catch and log failures, never fail a merge/abandon on it, retry during reconcile/cleanup (a leftover worktree does not block correctness; `git worktree prune`/`remove` can clean later). Worktree branch names should not assume the folder name. On Windows, also avoid assuming removal succeeds before `git branch -D`.

**Worktree sessions in `session.list`:** created sessions appear under the worktree's directory, not the root project's directory; `session.list({ directory })` should be called with the right directory when reconciling.

---

## U9 — Models

**Run.** `ctx.model.list()` from the home instance; used the result to choose a model for `session.create({ model: { providerID, id } })`.

**Observed.** `ctx.model.list()` returned **61** models. Entries have `providerID`, `id`, `name`, `modelID`, `family`, `capabilities`, `variants`, `cost` (ignored by Crew), `limit`, `status`, `enabled`, etc. Example ids: `opencode-go/kimi-k3.2-flash`, `opencode-go/deepseek-v4.1-flash-fast`, `opencode-go/deepseek-v4.1-flash`, `opencode/deepseek-v4.1-flash-free`, `nvidia/qwen/qwen4-35b-a3b`. `ctx.model.default()` exists (not called). `session.create({ model: { providerID: "opencode-go", id: "deepseek-v4.1-flash-fast" }, … })` was accepted and the session ran on it; session info shows `model: { id, providerID, variant? }`.

**Decision.** Keep model format `providerID/id` and validation against `ctx.model.list()` (available in every instance; cache in hub). `crew_status`/Models popover read the list from the hub (`availableModels`, cap 200). Note models exist from many providers in the catalog; picking a model per role works as designed.

---

## U10 — QA tooling: what browser surface a QA worker actually has

**Run.** `ctx.tool.list()` (91 tools); inspected `browser_*`; attempted `browser_navigate` from (a) a hidden `crew-spike-browser`-agent session and (b) a `crew-spike-trusted`-agent session with a session-scoped `{action:"browser", resource:"*", effect:"allow"}`; checked `npx playwright` and `%LOCALAPPDATA%\ms-playwright`.

**Observed.**

- **Tools available (91):** includes `read`, `edit`, `write`, `glob`, `grep`, `shell`, `question`, `skill`, `task`, `webfetch`, `websearch`, `execute` (Code Mode), plus **43 `browser_*` tools**: `browser_tabs_list/open/focus/close`, `browser_navigate/back/forward/reload/stop/frames/snapshot/find/evaluate/click/hover/drag/fill/fill_form/select/check/press/scroll/wait/screenshot/dialog/files_upload/files_drop/files_list/files_get/console/network_list/network_get/trace_start/trace_stop/trace_analyze/cpu_start/cpu_stop/cpu_analyze/heap_snapshot/heap_summary/heap_query/heap_object/heap_compare/lighthouse`.
- **`browser_*` needs an attached browser.** Calling `browser_navigate` in a hidden worker session returned `[{type:"text", text:"{\"error\":\"[browser.not_attached] No browser is attached to this session. It attaches when the session is open in the OpenCode desktop …\"}"}]` (tool "success" carrying an error payload). The in-app browser attaches to sessions opened in the Desktop app; hidden QA worker sessions are not open in the Desktop, so they cannot use `browser_*` by default. Whether `Tabs.Open` on the QA session attaches a browser was not tested; do not depend on it.
- Browser permission action: the appended `{action:"browser", resource:"*", effect:"deny"}` (see U7) is overridden by a session-scoped allow; when the browser-allowed session called `browser_navigate`, there was no permission ask and no denial — the call reached the tool and failed only with `browser.not_attached`. A run without the session-scoped allow never reached the browser tool because the model chose `webfetch`/`execute` instead (asking for `webfetch`), so an explicit "browser permission deny" event was not directly observed, but the appended deny rule is in the policy chain.
- **Playwright:** no global `playwright` binary on PATH; browser builds are already cached at `C:\Users\tinaabishegan\AppData\Local\ms-playwright` (`chromium-1228`, `chromium-1255`, `chromium_headless_shell-1228`, `chromium_headless_shell-1255`, `ffmpeg-1011`, `ffmpeg-1013`, `winldd-1007`) from other projects' `playwright-core` installs. A project with `playwright`/`@playwright/test` (or `npx playwright`) can run E2E tests without downloading browsers.
- `roles.qa.commands` (plugin-run) is separate and unaffected.

**Decision (ruling R5).** The QA role's reliable computer-use path is **Playwright via the shell** (`npx playwright test`, `npx playwright install --with-deps` if missing, a small `node` script using the project's `playwright`), plus the plugin-run `roles.qa.commands`. The bundled `crew-qa-e2e` skill should teach Playwright-first E2E (screenshots, traces, console/network capture, accessible locators, no `waitForTimeout`, never weaken tests). The in-app `browser_*` tools are a bonus only when a Desktop browser is attached; the QA prompt should not assume them. When `roles.qa.browser` is true, pass a session-scoped `{action:"browser", resource:"*", effect:"allow"}` (and allow `webfetch`/`websearch` if the role needs localhost URLs? localhost is usually webfetch-denied; leave web tools at ask/deny unless needed) at QA session creation; when false, pass nothing (the appended subagent rules deny browser). Document this in README.

---

## U11 — Roles & models at worktree locations

Covered by U8/U9/U5: `ctx.session.create({ agent: "crew-spike-role", location: { directory: wtDir }, model })` resolved the hidden globally-registered agent, ran the role's skill, and used the requested model. `ctx.agent.list()` shows the hidden agents (so `crew_status` can verify their presence); they are `hidden: true`, `mode: "subagent"`. The agent picker/UI hiding was not directly inspected (screenshots show no stray `crew-*` entries in the agent composer list — the composer showed `Build`).

---

## U12 — Module style, imports, TypeScript

**Run.** Server half used `import { Plugin, Skill } from "@opencode/plugin"`, `import { Rpc } from "@opencode/plugin/rpc"`, `import { appendFileSync } from "node:fs"`, and relative imports `./rpc.ts` / `./helper.ts`; the package's `exports` mapped `.` → `./src/index.ts` and `./gui-experimental` → `./gui/plugin.toml`. GUI half used ESM `import plugin from "@opencode/plugin"` + `import ui from "@opencode/ui"` in `init.ts`.

**Observed.**

- Server: **explicit `.ts` extensions in relative imports work** in both the standalone server and the Desktop service process; imports resolve with no local `node_modules` (the host supplies `@opencode/*`). TS type annotations are stripped by the loader — no build step. `@opencode/plugin/rpc` resolves and exports `Rpc`. `node:fs` works (used to append diagnostic lines to a file from the service).
- GUI: `plugin.toml` + `init.ts` ESM works as in the docs; no `node_modules` needed; `--plugin-hot` recompiles/reloads on save.
- Not tested: `tsc --noEmit` typechecking with the real `@opencode/plugin` types (types are in the package's `dist/promise/*.d.ts` and `gui-experimental/opencode.d.ts`). Task 2 should add `typescript` + `@opencode/plugin` as devDependencies and pick: `module: "ESNext"`, `moduleResolution: "Bundler"`, `allowImportingTsExtensions: true`, `noEmit: true`, `strict: true`, `erasableSyntaxOnly: true`, `target: "ES2022"`, `types: ["node"]`; for the GUI folder extend `@opencode/plugin/gui-experimental/tsconfig.json` or add `gui-experimental/opencode.d.ts` to `types`.

---

## Rulings carried into the remaining tasks

| # | Ruling | Why / evidence |
|---|---|---|
| R1 | **Process-wide hub on `globalThis`.** One hub per process owns state, event subscription, RPC, timers and storage; every location instance forwards into it. Guard against double registration when `setup` runs for a new location. | Global install loads the plugin once per location; GUI RPC reaches the home/default-location instance while tool calls happen in the session's location instance. `globalThis` is shared across instances in the same process (U2/topology). |
| R2 | **`crew_*` tools require `options: { namespace: "crew", codemode: false }`** plus the `editor.namespace()` declaration. Observe tool name from `session.tool.input.started.data.name`; correlate with `session.tool.called` via `data.id`; hooks are the fallback. `execute` = "Running code"; `shell` = command tool. | U3. Without `options.namespace` the tool id stays `ping`, not `crew_ping`. |
| R3 | **Role permission rules use V2 actions** (`shell`, `edit`, `read`, `glob`, `grep`, `skill`, `subagent`, `question`, `webfetch`, `websearch`, `browser`, `external_directory`). Default-ask agents start with `{action:"*", resource:"*", effect:"ask"}`. Never use `bash`. | U7; `bash` rules were ignored and the platform's base policy is allow-all. |
| R4 | **QA browser permission is granted per session** at `session.create({ permissions: [{action:"browser", resource:"*", effect:"allow"}] })` when `roles.qa.browser` is true; otherwise the platform's trailing `browser deny` on subagents stands. | U7 appended trailing denies after transform-defined permissions; session-scoped rules are evaluated last (verified). |
| R5 | **QA browser surface = Playwright via shell**; `browser_*` tools only work with a Desktop-attached browser (hidden workers get `browser.not_attached`). Cache exists at `%LOCALAPPDATA%\ms-playwright`. | U10. |
| R6 | **`worktree.create({ projectID, name })`** with the target root project's `projectID` (from session info), store returned directory; `worktree.remove` is best-effort on Windows (can fail with `Permission denied`; log and retry at reconcile). | U8, topology. |
| R7 | **GUI verification**: launch a fresh Desktop with `--plugin-dir <folder> --plugin-hot`; the app is single-instance. Capture with `PrintWindow` (`PW_RENDERFULLCONTENT`) when the window is not in front. `--plugin-index` stdout is unavailable on Windows GUI builds. Surface GUI errors in the panel. | U1. |
| R8 | **`ctx.skill.list()` is `{ location, data }`**; `ctx.model.list()` is an array; `ctx.tool.list()` is an array; `ctx.agent.list()` was handled as array-or-`{data}`. RPC output schemas are strictly validated (`rpc.invalid_output` on mismatch). | U5/U9/U2. |
| R9 | **`crew_escalate` / forms**: `form.reply` triggers `form.replied`; `permission.reply` works both from RPC callers and from inside the event loop. The mirrored-form path needs a Desktop manual check in Task 15. | U6/U7. |

## Things that were *not* verified (do not assume from this spike)

- Synthetic message queued into a **busy** session (only idle-session wake was tested).
- A form or `crew_escalate` item visibly rendering in the Desktop chat UI.
- Whether `Tabs.Open`/opening a QA session in Desktop attaches an in-app browser so `browser_*` works for QA.
- `tsc` typecheck with the real `@opencode/plugin` declarations.
- `ctx.storage` scope across location instances (only single-instance set/get in the standalone run). With the hub (R1) a single owning instance does all storage writes, so cross-instance storage is not expected to matter.
- Behaviour of `ctx.session.interrupt` and `ctx.session.remove` (not exercised; API exists: `interrupt({ sessionID, resume: false })`).

---

## Nested-subagent probe (R10, 2026-12-28)

**Question.** Can a custom `mode: "subagent"` agent spawn built-in subagents when its
permission rules allow them, so a Crew developer/devops session can swarm
`explore` and `general`?

**Run.** A disposable project config defined `agents.swarm-probe` with
`mode: "subagent"`, `permissions`: `* ask`, `subagent explore allow`,
`read * allow` (then `subagent general allow` for the second run). Two private
CLI sessions ran `opencode run --agent swarm-probe --auto` with a prompt to
delegate to `explore` (reply `BANANA`) and `general` (reply `MANGO`).

**Result.** Both passed:

- `explore`: tool line `✓ Reply with BANANA  Explore Agent`, then the parent
  replied `BANANA`.
- `general`: tool line `✓ Reply with MANGO  General Agent`, parent waited for
  the background job and replied `MANGO`.

**Ruling R10.** Custom subagent-mode agents can spawn built-in subagents when
the `subagent` permission allows those agent ids, with the V2 host default
`experimental.subagent_depth: 2` (parent → child; the child cannot spawn
further). Crew's developer and devops roles therefore get `subagent explore
allow` and `subagent general allow` after the wildcard deny; researcher,
reviewer and QA keep the deny. The probe used only a disposable temp project
(`Temp/opencode/swarm-probe`), which was removed afterwards.
