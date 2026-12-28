/**
 * Plain-language descriptions of what an agent is doing — rule based, no model
 * calls (spec §7.4). The same text feeds the tree row, drawer, feed and
 * timeline tooltips.
 */

type Obj = Record<string, unknown>

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function str(v: unknown): string | null {
  if (typeof v !== "string") return null
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** Collapse whitespace to single spaces, trim, and ellipsize to `max` chars. */
export function oneLine(text: string, max = 140): string {
  const collapsed = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (max <= 0) return ""
  if (collapsed.length <= max) return collapsed
  return collapsed.slice(0, Math.max(0, max - 1)) + "…"
}

/** First sentence of a reply (terminator `.`, `!` or `?` followed by space/end), else the whole line. */
export function firstSentence(text: string): string {
  const s = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (!s) return ""
  const match = /^(.*?[.!?])(?:\s|$)/.exec(s)
  return match ? match[1] : s
}

/** Last two path segments, always with forward slashes. */
export function shortPath(path: string): string {
  const parts = String(path ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p.length > 0)
  if (parts.length === 0) return ""
  return parts.slice(-2).join("/")
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url
  } catch {
    return url
  }
}

/**
 * Describe a tool call for the panel. A progress message from the tool (when
 * present and non-blank) wins over everything and is clamped to one line.
 */
export function describeTool(tool: string, input: unknown, progressMessage?: string): string {
  if (typeof progressMessage === "string" && progressMessage.trim().length > 0) {
    return oneLine(progressMessage)
  }
  const name = typeof tool === "string" ? tool.trim() : ""
  const lower = name.toLowerCase()
  if (!isObj(input)) return `${oneLine(name || "tool")} …`

  switch (lower) {
    case "read":
    case "read_file": {
      const path = str(input.path) ?? str(input.filePath) ?? str(input.file)
      return path ? `Reading ${oneLine(path)}` : `${name} …`
    }
    case "edit":
    case "write": {
      const path = str(input.path) ?? str(input.filePath) ?? str(input.file)
      return path ? `Editing ${oneLine(path)}` : `${name} …`
    }
    case "bash":
    case "shell": {
      const command = str(input.command)
      return command ? `Running ${oneLine(command)}` : "Running a command"
    }
    case "grep":
    case "glob":
    case "search": {
      const pattern = str(input.pattern) ?? str(input.query)
      return pattern ? `Searching for "${oneLine(pattern)}"` : `${name} …`
    }
    case "webfetch": {
      const url = str(input.url)
      return url ? `Looking up ${oneLine(hostOf(url))}` : `${name} …`
    }
    case "websearch": {
      const query = str(input.query)
      return query ? `Looking up ${oneLine(query)}` : `${name} …`
    }
    case "task": {
      const subagent = str(input.subagent_type) ?? str(input.subagent)
      if (subagent) return `Delegated to @${oneLine(subagent)}`
      if (str(input.description)) return "Delegated to a subagent"
      return `${name} …`
    }
    case "todowrite": {
      if (!Array.isArray(input.todos) || input.todos.length === 0) return "Updating the plan"
      const done = input.todos.filter((t) => isObj(t) && t.status === "completed").length
      return `Updating the plan (${done}/${input.todos.length} done)`
    }
    case "crew_plan": {
      const heading = str(input.heading)
      const n = Array.isArray(input.tasks) ? input.tasks.length : 0
      if (n > 0 && heading) return `Planning ${n} task${n === 1 ? "" : "s"}: ${oneLine(heading)}`
      if (n > 0) return `Planning ${n} task${n === 1 ? "" : "s"}`
      return heading ? `Planning: ${oneLine(heading)}` : "Planning the work"
    }
    case "crew_dispatch": {
      const title = str(input.title)
      const taskID = str(input.taskID)
      const label = str(input.label)
      const who = label ? `@${oneLine(label)}` : "a worker"
      if (!title && !taskID) return "Dispatched a worker"
      if (taskID && title) return `Dispatched ${who} (${oneLine(taskID)}) for ${oneLine(title)}`
      if (taskID) return `Dispatched ${who} (${oneLine(taskID)})`
      if (!title) return "Dispatched a worker"
      return `Dispatched ${who} for ${oneLine(title)}`
    }
    case "execute":
      return "Running code"
    case "question":
      return "Asking a question"
    default:
      return `${oneLine(name || "tool")} …`
  }
}
