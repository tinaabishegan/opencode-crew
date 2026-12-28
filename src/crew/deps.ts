import { spawn } from "node:child_process"
import { readFile as fsReadFile } from "node:fs/promises"
import type { Plugin } from "@opencode/plugin"
import type { CrewEvent, ModelRef } from "./types.ts"

/**
 * CrewDeps is the single seam between Crew's pure logic and the host OpenCode
 * server. `fromContext` adapts the real plugin `Context`; tests use fakes.
 * No cost or token fields exist on any of these records.
 */

export type SessionModel = ModelRef

export interface SessionRecord {
  id: string
  parentID?: string
  title?: string
  agent?: string
  model?: SessionModel
  metadata?: Record<string, unknown>
  directory?: string
  projectID?: string
  outcome?: "succeeded" | "failed" | "interrupted"
  time?: { created?: number; updated?: number; busy?: number; idle?: number }
  permissions?: PermissionRule[]
}

export type PermissionRule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export interface SessionCreateInput {
  title: string
  agent: string
  model?: SessionModel | null
  location?: { directory: string }
  metadata?: Record<string, unknown>
  permissions?: PermissionRule[]
}

export interface MessageRecord {
  id: string
  role: "user" | "assistant" | "synthetic"
  at?: number
  text?: string
  agent?: string
  model?: ModelRef
  /** Reasoning/thinking summaries attached to the assistant message, in order. */
  reasoning?: string[]
  tools?: Array<{ callID: string; name: string; input?: unknown; status?: string }>
}

export interface FormFieldRecord {
  key: string
  title?: string
  type?: string
  required?: boolean
  options?: string[]
  [key: string]: unknown
}

export interface FormRecord {
  id: string
  sessionID: string
  title: string
  fields: FormFieldRecord[]
  metadata?: Record<string, unknown>
}

export interface FormCreateInput {
  sessionID: string
  title: string
  fields?: FormFieldRecord[]
  metadata?: Record<string, unknown>
}

export interface FormReplyInput {
  sessionID: string
  formID: string
  answer: Record<string, unknown>
}

export interface PermissionRecord {
  id: string
  sessionID: string
  action: string
  resources: string[]
  save?: string[]
  message?: string
  metadata?: Record<string, unknown>
}

export type PermissionDecision = "once" | "always" | "reject"

export interface WorktreeRecord {
  directory: string
  strategy?: string
}

export interface ProcessResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface CrewDeps {
  now(): number
  /** Directory of the plugin instance this deps object belongs to. */
  directory: string
  projectID: string | null
  events: {
    subscribe(types: string[], signal: AbortSignal): AsyncIterable<CrewEvent>
  }
  sessions: {
    create(input: SessionCreateInput): Promise<SessionRecord>
    get(sessionID: string): Promise<SessionRecord | null>
    list(opts?: { directory?: string; parentID?: string }): Promise<SessionRecord[]>
    prompt(sessionID: string, text: string): Promise<void>
    synthetic(sessionID: string, text: string, description?: string): Promise<void>
    interrupt(sessionID: string): Promise<void>
    messages(sessionID: string): Promise<MessageRecord[]>
    forms: {
      list(sessionID: string): Promise<FormRecord[]>
      create(input: FormCreateInput): Promise<FormRecord>
      reply(input: FormReplyInput): Promise<void>
    }
  }
  permissions: {
    list(sessionID: string): Promise<PermissionRecord[]>
    reply(sessionID: string, requestID: string, decision: PermissionDecision, message?: string): Promise<void>
  }
  worktrees: {
    create(input: { projectID: string; name?: string }): Promise<WorktreeRecord>
    remove(input: { projectID: string; directory: string; force?: boolean }): Promise<void>
    list(projectID: string): Promise<WorktreeRecord[]>
  }
  git(args: string[], cwd: string): Promise<ProcessResult>
  /** Run a command through the platform shell; output is stdout + stderr. */
  shell(command: string, cwd: string): Promise<{ code: number | null; output: string }>
  models(): Promise<ModelRef[]>
  /** Read a UTF-8 file; null when it does not exist. */
  readFile(path: string): Promise<string | null>
  storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    remove?(key: string): Promise<void>
  }
  /** Emit an RPC event (`changed` / `needs`). Wired by the hub in index.ts. */
  publish(event: string, data?: Record<string, unknown>): Promise<void>
  log: { info(message: string): void; warn(message: string): void }
}

// ---------------------------------------------------------------------------
// fromContext: adapt the real plugin Context
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)

/** Host list APIs return either an array or `{ data: [...] }`; normalize both. */
function asArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  return isObj(raw) && Array.isArray(raw.data) ? raw.data : []
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function toModelRef(v: unknown): ModelRef | undefined {
  if (!isObj(v)) return undefined
  const providerID = str(v.providerID)
  const id = str(v.id) ?? str(v.modelID)
  if (!providerID || !id) return undefined
  return { providerID, id }
}

function mapSession(info: unknown): SessionRecord {
  const o = isObj(info) ? info : {}
  const id = str(o.id) ?? str(o.sessionID) ?? ""
  const rec: SessionRecord = { id }
  const parentID = str(o.parentID)
  if (parentID) rec.parentID = parentID
  const title = str(o.title)
  if (title) rec.title = title
  const agent = str(o.agent)
  if (agent) rec.agent = agent
  const model = toModelRef(o.model)
  if (model) rec.model = model
  if (isObj(o.metadata)) rec.metadata = o.metadata
  const loc = isObj(o.location) ? o.location : null
  const directory = str(loc?.directory) ?? str(o.directory)
  if (directory) rec.directory = directory
  const projectID = str(o.projectID)
  if (projectID) rec.projectID = projectID
  if (o.outcome === "succeeded" || o.outcome === "failed" || o.outcome === "interrupted") rec.outcome = o.outcome
  if (isObj(o.time)) {
    const t: NonNullable<SessionRecord["time"]> = {}
    for (const k of ["created", "updated", "busy", "idle"] as const) {
      const val = o.time[k]
      if (typeof val === "number") t[k] = val
    }
    rec.time = t
  }
  if (Array.isArray(o.permissions)) {
    const rules: PermissionRule[] = []
    for (const r of o.permissions) {
      if (isObj(r) && typeof r.action === "string" && typeof r.resource === "string" && (r.effect === "allow" || r.effect === "deny" || r.effect === "ask")) {
        rules.push({ action: r.action, resource: r.resource, effect: r.effect })
      }
    }
    rec.permissions = rules
  }
  return rec
}

function mapForm(info: unknown): FormRecord {
  const o = isObj(info) ? info : {}
  const fields: FormFieldRecord[] = []
  if (Array.isArray(o.fields)) {
    for (const f of o.fields) {
      if (!isObj(f)) continue
      const key = str(f.key) ?? str(f.name) ?? "answer"
      const rec: FormFieldRecord = { key, ...f }
      fields.push(rec)
    }
  }
  const rec: FormRecord = { id: str(o.id) ?? "", sessionID: str(o.sessionID) ?? "", title: str(o.title) ?? "Question", fields }
  if (isObj(o.metadata)) rec.metadata = o.metadata
  return rec
}

function mapPermission(p: unknown): PermissionRecord {
  const o = isObj(p) ? p : {}
  const rec: PermissionRecord = {
    id: str(o.id) ?? "",
    sessionID: str(o.sessionID) ?? "",
    action: str(o.action) ?? "tool",
    resources: Array.isArray(o.resources) ? o.resources.filter((r): r is string => typeof r === "string") : [],
  }
  if (Array.isArray(o.save)) rec.save = o.save.filter((s): s is string => typeof s === "string")
  const message = str(o.message)
  if (message) rec.message = message
  if (isObj(o.metadata)) rec.metadata = o.metadata
  return rec
}

function timeOf(m: Obj): number | undefined {
  const t = isObj(m.time) ? m.time : null
  return typeof t?.created === "number" ? t.created : undefined
}

export function toMessageRecord(m: unknown, index: number): MessageRecord | null {
  if (!isObj(m)) return null
  const type = str(m.type) ?? ""
  const id = str(m.id) ?? `msg_${index}`
  if (type === "user" || type === "synthetic") {
    const rec: MessageRecord = { id, role: type === "synthetic" ? "synthetic" : "user", text: typeof m.text === "string" ? m.text : "" }
    const at = timeOf(m)
    if (at !== undefined) rec.at = at
    return rec
  }
  if (type === "assistant") {
    const content = Array.isArray(m.content) ? m.content : []
    let text = ""
    const tools: NonNullable<MessageRecord["tools"]> = []
    const reasoning: string[] = []
    for (const part of content) {
      if (!isObj(part)) continue
      if (part.type === "text" && typeof part.text === "string") {
        text += part.text
      } else if ((part.type === "reasoning" || part.type === "thinking") && typeof part.text === "string") {
        if (part.text.trim().length > 0) reasoning.push(part.text)
      } else if (part.type === "tool" && typeof part.id === "string") {
        const state = isObj(part.state) ? part.state : null
        const tool: { callID: string; name: string; input?: unknown; status?: string } = {
          callID: part.id,
          name: str(part.name) ?? "tool",
        }
        if (state && "input" in state && state.input !== undefined) tool.input = state.input
        const status = str(state?.status)
        if (status) tool.status = status
        tools.push(tool)
      }
    }
    const rec: MessageRecord = { id, role: "assistant", text }
    if (reasoning.length > 0) rec.reasoning = reasoning
    if (tools.length > 0) rec.tools = tools
    const at = timeOf(m)
    if (at !== undefined) rec.at = at
    const agent = str(m.agent)
    if (agent) rec.agent = agent
    const model = toModelRef(m.model)
    if (model) rec.model = model
    return rec
  }
  return null
}

/** Turn a raw host event into the normalized CrewEvent shape the reducer expects. */
export function normalizeHostEvent(raw: unknown): CrewEvent | null {
  if (!isObj(raw)) return null
  const type = str(raw.type)
  if (!type) return null
  const rawData = isObj(raw.data) ? raw.data : {}
  let data: Obj = rawData
  if (type === "form.created" && isObj(rawData.form)) {
    const f = rawData.form
    data = {
      sessionID: str(f.sessionID) ?? str(rawData.sessionID),
      id: str(f.id) ?? str(rawData.id),
      title: str(f.title),
      fields: f.fields,
      metadata: f.metadata,
    }
  }
  const at = typeof raw.created === "number" ? raw.created : typeof raw.at === "number" ? raw.at : Date.now()
  const id = str(raw.id) ?? `${type}:${at}:${str(rawData.sessionID) ?? ""}`
  return { id, type, at, data }
}

function runProcess(command: string, args: string[], opts: { cwd: string; shell: boolean }): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (res: ProcessResult) => {
      if (settled) return
      settled = true
      resolve(res)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = opts.shell
        ? spawn(command, { cwd: opts.cwd, shell: true, windowsHide: true })
        : spawn(command, args, { cwd: opts.cwd, windowsHide: true })
    } catch (err) {
      finish({ code: 1, stdout: "", stderr: messageOf(err) })
      return
    }
    let stdout = ""
    let stderr = ""
    child.stdout?.on("data", (chunk: unknown) => {
      stdout += String(chunk)
    })
    child.stderr?.on("data", (chunk: unknown) => {
      stderr += String(chunk)
    })
    child.on("error", (err: Error) => finish({ code: 1, stdout, stderr: stderr || err.message }))
    child.on("close", (code: number | null) => finish({ code, stdout, stderr }))
  })
}

/** Adapt the real plugin Context into CrewDeps. */
export function fromContext(ctx: Plugin.Context): CrewDeps {
  const log = {
    info: (message: string) => {
      try {
        console.log(`[crew] ${message}`)
      } catch {
        // ignore
      }
    },
    warn: (message: string) => {
      try {
        console.warn(`[crew] ${message}`)
      } catch {
        // ignore
      }
    },
  }

  // Hook events (tool.before / tool.after) are merged into the same async
  // stream as host events so the observer sees one ordered sequence.
  const local: CrewEvent[] = []
  let wake: (() => void) | null = null
  const pushLocal = (ev: CrewEvent) => {
    local.push(ev)
    const w = wake
    wake = null
    w?.()
  }

  const registerHook = (kind: "execute.before" | "execute.after") => {
    try {
      const promise = ctx.tool.hook(kind, (input: unknown) => {
        const i = isObj(input) ? input : {}
        const sessionID = str(i.sessionID)
        const callID = str(i.id)
        if (!sessionID || !callID) return
        if (kind === "execute.before") {
          pushLocal({
            id: `hook:before:${callID}`,
            type: "tool.before",
            at: Date.now(),
            data: { sessionID, callID, tool: str(i.tool) ?? "tool", input: i.input, agent: str(i.agent) },
          })
        } else {
          const status = i.status === "error" ? "error" : "completed"
          pushLocal({
            id: `hook:after:${callID}`,
            type: "tool.after",
            at: Date.now(),
            data: {
              sessionID,
              callID,
              tool: str(i.tool) ?? "tool",
              status,
              ...(status === "error" ? { error: i.error } : { result: i.result }),
            },
          })
        }
      })
      promise?.catch?.((err: unknown) => log.warn(`failed to register ${kind} hook: ${messageOf(err)}`))
    } catch (err) {
      log.warn(`failed to register ${kind} hook: ${messageOf(err)}`)
    }
  }
  registerHook("execute.before")
  registerHook("execute.after")

  const sessionIDArg = (sessionID: string) => ({ sessionID }) as never

  const deps: CrewDeps = {
    now: () => Date.now(),
    directory: ctx.location.directory,
    projectID: str((ctx.location as { project?: { id?: unknown } }).project?.id) ?? null,
    events: {
      subscribe(_types, signal) {
        return (async function* () {
          let remote: AsyncIterator<unknown> | null = null
          let pending: Promise<IteratorResult<unknown>> | null = null
          try {
            const iterable = ctx.event.subscribe({ signal } as never) as unknown as AsyncIterable<unknown>
            remote = iterable[Symbol.asyncIterator]()
          } catch (err) {
            log.warn(`event subscribe failed: ${messageOf(err)}`)
          }
          try {
            while (!signal.aborted) {
              if (local.length > 0) {
                yield local.shift()!
                continue
              }
              if (!remote) break
              if (!pending) {
                pending = remote.next().catch((err: unknown) => {
                  if (!signal.aborted) log.warn(`event stream error: ${messageOf(err)}`)
                  return { done: true, value: undefined } as IteratorResult<unknown>
                })
              }
              let onLocal: (() => void) | null = null
              const localWait = new Promise<"local">((resolve) => {
                onLocal = () => resolve("local")
                wake = onLocal
              })
              const abortWait = new Promise<"abort">((resolve) => {
                if (signal.aborted) resolve("abort")
                else signal.addEventListener("abort", () => resolve("abort"), { once: true })
              })
              const race = await Promise.race([
                pending.then((v) => ({ kind: "remote" as const, v })),
                localWait.then(() => ({ kind: "local" as const })),
                abortWait.then(() => ({ kind: "abort" as const })),
              ])
              wake = null
              if (race.kind === "abort") break
              if (race.kind === "local") continue
              pending = null
              if (race.v.done) break
              const ev = normalizeHostEvent(race.v.value)
              if (ev) yield ev
            }
          } finally {
            remote = null
            pending = null
          }
        })()
      },
    },
    sessions: {
      async create(input) {
        const info = await ctx.session.create({
          title: input.title,
          agent: input.agent,
          ...(input.model ? { model: { providerID: input.model.providerID, id: input.model.id } } : {}),
          ...(input.location ? { location: { directory: input.location.directory } } : {}),
          ...(input.metadata ? { metadata: input.metadata } : {}),
          ...(input.permissions ? { permissions: input.permissions } : {}),
        } as Parameters<typeof ctx.session.create>[0])
        return mapSession(info)
      },
      async get(sessionID) {
        try {
          const info = await ctx.session.get(sessionIDArg(sessionID))
          return mapSession(info)
        } catch {
          return null
        }
      },
      async list(opts) {
        try {
          const res = await ctx.session.list({
            ...(opts?.parentID ? { parentID: opts.parentID } : {}),
            ...(opts?.directory ? { directory: opts.directory } : {}),
            limit: 100,
          } as Parameters<typeof ctx.session.list>[0])
          const data = Array.isArray(res) ? res : isObj(res) && Array.isArray(res.data) ? res.data : []
          return data.map(mapSession)
        } catch (err) {
          log.warn(`session list failed: ${messageOf(err)}`)
          return []
        }
      },
      async prompt(sessionID, text) {
        await ctx.session.prompt({ sessionID, text })
      },
      async synthetic(sessionID, text, description) {
        await ctx.session.synthetic({ sessionID, text, ...(description ? { description } : {}) })
      },
      async interrupt(sessionID) {
        await ctx.session.interrupt({ sessionID, resume: false })
      },
      async messages(sessionID) {
        try {
          const res: unknown = await ctx.session.context(sessionIDArg(sessionID))
          const arr = asArray(res)
          const out: MessageRecord[] = []
          for (let i = 0; i < arr.length; i++) {
            const rec = toMessageRecord(arr[i], i)
            if (rec) out.push(rec)
          }
          return out
        } catch (err) {
          log.warn(`session context failed: ${messageOf(err)}`)
          return []
        }
      },
      forms: {
        async list(sessionID) {
          try {
            const res: unknown = await ctx.session.form.list({ sessionID })
            return asArray(res).map(mapForm)
          } catch (err) {
            log.warn(`form list failed: ${messageOf(err)}`)
            return []
          }
        },
        async create(input) {
          const fields = input.fields && input.fields.length > 0 ? input.fields : [{ key: "answer", title: "Answer", type: "string", required: true }]
          const info = await ctx.session.form.create({
            sessionID: input.sessionID,
            title: input.title,
            fields,
            ...(input.metadata ? { metadata: input.metadata } : {}),
          } as unknown as Parameters<typeof ctx.session.form.create>[0])
          return mapForm(info)
        },
        async reply(input) {
          await ctx.session.form.reply({ sessionID: input.sessionID, formID: input.formID, answer: input.answer } as Parameters<typeof ctx.session.form.reply>[0])
        },
      },
    },
    permissions: {
      async list(sessionID) {
        try {
          const res: unknown = await ctx.permission.list({ sessionID })
          return asArray(res).map(mapPermission)
        } catch (err) {
          log.warn(`permission list failed: ${messageOf(err)}`)
          return []
        }
      },
      async reply(sessionID, requestID, decision, message) {
        await ctx.permission.reply({ sessionID, requestID, decision, ...(message !== undefined ? { message } : {}) })
      },
    },
    worktrees: {
      async create(input) {
        const res = await ctx.worktree.create({ projectID: input.projectID, ...(input.name ? { name: input.name } : {}) })
        return { directory: res.directory, strategy: "git" }
      },
      async remove(input) {
        await ctx.worktree.remove({ projectID: input.projectID, directory: input.directory, force: input.force ?? true })
      },
      async list(projectID) {
        try {
          const res: unknown = await ctx.worktree.list({ projectID })
          return asArray(res)
            .filter(isObj)
            .map((w) => ({ directory: str(w.directory) ?? "", ...(str(w.strategy) ? { strategy: str(w.strategy) } : {}) }))
            .filter((w) => w.directory.length > 0)
        } catch (err) {
          log.warn(`worktree list failed: ${messageOf(err)}`)
          return []
        }
      },
    },
    async git(args, cwd) {
      return runProcess("git", args, { cwd, shell: false })
    },
    async shell(command, cwd) {
      const res = await runProcess(command, [], { cwd, shell: true })
      return { code: res.code, output: res.stdout + res.stderr }
    },
    async models() {
      try {
        const res: unknown = await ctx.model.list()
        const out: ModelRef[] = []
        for (const m of asArray(res)) {
          if (isObj(m) && typeof m.providerID === "string" && typeof m.id === "string") out.push({ providerID: m.providerID, id: m.id })
        }
        return out
      } catch (err) {
        log.warn(`model list failed: ${messageOf(err)}`)
        return []
      }
    },
    async readFile(path) {
      try {
        return await fsReadFile(path, "utf8")
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null
        throw err
      }
    },
    storage: {
      async get(key) {
        return (await ctx.storage.get(key)) as unknown
      },
      async set(key, value) {
        await ctx.storage.set(key, value as never)
      },
      async remove(key) {
        await ctx.storage.remove(key)
      },
    },
    // Wired by the hub once its RPC emitter exists.
    async publish() {},
    log,
  }
  return deps
}
