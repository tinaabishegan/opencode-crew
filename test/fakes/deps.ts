import type {
  CrewDeps,
  FormCreateInput,
  FormRecord,
  FormReplyInput,
  MessageRecord,
  PermissionDecision,
  PermissionRecord,
  ProcessResult,
  SessionCreateInput,
  SessionRecord,
  WorktreeRecord,
} from "../../src/crew/deps.ts"
import type { CrewEvent, ModelRef } from "../../src/crew/types.ts"

/**
 * In-memory CrewDeps for tests. Nothing here touches the network, the real
 * OpenCode server, the filesystem or git.
 */
export interface FakeDeps extends CrewDeps {
  clock: { now: number }
  setNow(t: number): void
  advance(ms: number): void
  stored: Map<string, unknown>
  storageSets: string[]
  storageGets: string[]
  published: Array<{ event: string; data?: Record<string, unknown> }>
  sessionsData: Map<string, SessionRecord>
  createdSessions: SessionRecord[]
  prompts: Array<{ sessionID: string; text: string }>
  synthetics: Array<{ sessionID: string; text: string; description?: string }>
  interrupts: string[]
  messagesData: Map<string, MessageRecord[]>
  formsData: Map<string, FormRecord[]>
  formCreates: FormCreateInput[]
  formReplies: FormReplyInput[]
  permissionsData: Map<string, PermissionRecord[]>
  permissionReplies: Array<{ sessionID: string; requestID: string; decision: PermissionDecision; message?: string }>
  worktreeRecords: Array<{ projectID: string; directory: string; strategy: string; name?: string }>
  worktreeRemoves: Array<{ projectID: string; directory: string; force?: boolean }>
  gitCalls: Array<{ args: string[]; cwd: string }>
  gitResults: ProcessResult[]
  shellCalls: Array<{ command: string; cwd: string }>
  shellResults: Array<{ code: number | null; output: string }>
  modelsData: ModelRef[]
  files: Map<string, string>
  logs: { info: string[]; warn: string[] }
  queue: CrewEvent[]
  push(ev: CrewEvent): void
  pushEvents(...evs: CrewEvent[]): void
}

export interface FakeDepsOptions {
  directory?: string
  projectID?: string | null
  now?: number
  /** Share a storage map with another fake (simulates a new process on the same storage). */
  store?: Map<string, unknown>
}

export function createFakeDeps(opts: FakeDepsOptions = {}): FakeDeps {
  const directory = opts.directory ?? "D:/fake"
  const clock = { now: opts.now ?? 1_000_000 }
  const stored = opts.store ?? new Map<string, unknown>()
  let seq = 0
  const queue: CrewEvent[] = []
  const waiters: Array<() => void> = []
  const wakeAll = () => {
    const ws = waiters.splice(0)
    for (const w of ws) w()
  }

  const fake: FakeDeps = {
    clock,
    setNow(t) {
      clock.now = t
    },
    advance(ms) {
      clock.now += ms
    },
    stored,
    storageSets: [],
    storageGets: [],
    published: [],
    sessionsData: new Map(),
    createdSessions: [],
    prompts: [],
    synthetics: [],
    interrupts: [],
    messagesData: new Map(),
    formsData: new Map(),
    formCreates: [],
    formReplies: [],
    permissionsData: new Map(),
    permissionReplies: [],
    worktreeRecords: [],
    worktreeRemoves: [],
    gitCalls: [],
    gitResults: [],
    shellCalls: [],
    shellResults: [],
    modelsData: [],
    files: new Map(),
    logs: { info: [], warn: [] },
    queue,
    push(ev) {
      queue.push(ev)
      wakeAll()
    },
    pushEvents(...evs) {
      queue.push(...evs)
      wakeAll()
    },

    now: () => clock.now,
    directory,
    projectID: opts.projectID === undefined ? "proj_fake" : opts.projectID,
    events: {
      async *subscribe(_types, signal) {
        while (!signal.aborted) {
          if (queue.length > 0) {
            yield queue.shift()!
            continue
          }
          await new Promise<void>((resolve) => {
            const done = () => {
              signal.removeEventListener("abort", done)
              resolve()
            }
            waiters.push(done)
            signal.addEventListener("abort", done, { once: true })
          })
        }
      },
    },
    sessions: {
      async create(input: SessionCreateInput) {
        seq += 1
        const rec: SessionRecord = {
          id: `ses_fake_${seq}`,
          title: input.title,
          agent: input.agent,
          ...(input.model ? { model: { ...input.model } } : {}),
          directory: input.location?.directory ?? directory,
          projectID: fake.projectID ?? "proj_fake",
          ...(input.metadata ? { metadata: input.metadata } : {}),
          ...(input.permissions ? { permissions: input.permissions.map((p) => ({ ...p })) } : {}),
          time: { created: clock.now, updated: clock.now },
        }
        fake.sessionsData.set(rec.id, rec)
        fake.createdSessions.push(rec)
        return rec
      },
      async get(sessionID: string) {
        return fake.sessionsData.get(sessionID) ?? null
      },
      async list(o) {
        let out = [...fake.sessionsData.values()]
        if (o?.parentID) out = out.filter((s) => s.parentID === o.parentID)
        if (o?.directory) out = out.filter((s) => s.directory === o.directory)
        return out
      },
      async prompt(sessionID, text) {
        fake.prompts.push({ sessionID, text })
      },
      async synthetic(sessionID, text, description) {
        fake.synthetics.push({ sessionID, text, ...(description ? { description } : {}) })
      },
      async interrupt(sessionID) {
        fake.interrupts.push(sessionID)
      },
      async messages(sessionID) {
        return fake.messagesData.get(sessionID) ?? []
      },
      forms: {
        async list(sessionID) {
          return fake.formsData.get(sessionID) ?? []
        },
        async create(input) {
          seq += 1
          const rec: FormRecord = {
            id: `frm_fake_${seq}`,
            sessionID: input.sessionID,
            title: input.title,
            fields: input.fields && input.fields.length > 0 ? input.fields : [{ key: "answer", title: "Answer", type: "string", required: true }],
            ...(input.metadata ? { metadata: input.metadata } : {}),
          }
          const list = fake.formsData.get(input.sessionID) ?? []
          list.push(rec)
          fake.formsData.set(input.sessionID, list)
          fake.formCreates.push(input)
          return rec
        },
        async reply(input) {
          fake.formReplies.push(input)
          const list = fake.formsData.get(input.sessionID) ?? []
          fake.formsData.set(
            input.sessionID,
            list.filter((f) => f.id !== input.formID),
          )
        },
      },
    },
    permissions: {
      async list(sessionID) {
        return fake.permissionsData.get(sessionID) ?? []
      },
      async reply(sessionID, requestID, decision, message) {
        fake.permissionReplies.push({ sessionID, requestID, decision, ...(message !== undefined ? { message } : {}) })
        const list = fake.permissionsData.get(sessionID) ?? []
        fake.permissionsData.set(
          sessionID,
          list.filter((p) => p.id !== requestID),
        )
      },
    },
    worktrees: {
      async create(input) {
        seq += 1
        const name = input.name ?? `wt-${seq}`
        const rec = { projectID: input.projectID, directory: `C:/fake/worktrees/${name}`, strategy: "git", name }
        fake.worktreeRecords.push(rec)
        return { directory: rec.directory, strategy: rec.strategy }
      },
      async remove(input) {
        fake.worktreeRemoves.push({ ...input })
        const idx = fake.worktreeRecords.findIndex((w) => w.directory === input.directory)
        if (idx >= 0) fake.worktreeRecords.splice(idx, 1)
      },
      async list(projectID) {
        return fake.worktreeRecords.filter((w) => w.projectID === projectID).map((w) => ({ directory: w.directory, strategy: w.strategy }))
      },
    },
    async git(args, cwd) {
      fake.gitCalls.push({ args: [...args], cwd })
      const next = fake.gitResults.shift()
      return next ?? { code: 0, stdout: "", stderr: "" }
    },
    async shell(command, cwd) {
      fake.shellCalls.push({ command, cwd })
      const next = fake.shellResults.shift()
      return next ?? { code: 0, output: "" }
    },
    async models() {
      return fake.modelsData.map((m) => ({ ...m }))
    },
    async readFile(path) {
      return fake.files.get(path) ?? null
    },
    storage: {
      async get(key) {
        fake.storageGets.push(key)
        return stored.get(key)
      },
      async set(key, value) {
        fake.storageSets.push(key)
        stored.set(key, value)
      },
      async remove(key) {
        stored.delete(key)
      },
    },
    async publish(event, data) {
      fake.published.push({ event, data })
    },
    log: {
      info: (message: string) => {
        fake.logs.info.push(message)
      },
      warn: (message: string) => {
        fake.logs.warn.push(message)
      },
    },
  }
  return fake
}
