import { test } from "node:test"
import assert from "node:assert/strict"
import { describeTool, firstSentence, oneLine, shortPath } from "../../src/crew/describe.ts"

const cases: Array<[string, unknown, string]> = [
  ["read", { path: "src/auth/session.ts" }, "Reading src/auth/session.ts"],
  ["read_file", { path: "docs/a.md" }, "Reading docs/a.md"],
  ["edit", { path: "src/auth/session.ts" }, "Editing src/auth/session.ts"],
  ["write", { filePath: "src/new.ts" }, "Editing src/new.ts"],
  ["bash", { command: "pytest -q tests/auth" }, "Running pytest -q tests/auth"],
  ["shell", { command: "npm test" }, "Running npm test"],
  ["grep", { pattern: "retry" }, 'Searching for "retry"'],
  ["glob", { pattern: "**/*.ts" }, 'Searching for "**/*.ts"'],
  ["webfetch", { url: "https://docs.example.com/x" }, "Looking up docs.example.com"],
  ["websearch", { query: "playwright trace" }, "Looking up playwright trace"],
  ["task", { description: "explore auth", subagent_type: "explore" }, "Delegated to @explore"],
  ["todowrite", { todos: [{ status: "completed" }, { status: "pending" }, { status: "pending" }] }, "Updating the plan (1/3 done)"],
  ["crew_dispatch", { title: "retry fix" }, "Dispatched a worker for retry fix"],
  ["mcp_fetch_page", { url: "x" }, "mcp_fetch_page …"],
]
for (const [tool, input, expected] of cases) test(`describeTool ${tool}`, () => assert.equal(describeTool(tool, input), expected))

test("progress message wins and is clamped to one line", () => {
  assert.equal(describeTool("bash", { command: "x" }, "  running   12 tests \n ok "), "running 12 tests ok")
})

test("blank progress message is ignored", () => {
  assert.equal(describeTool("bash", { command: "npm test" }, "   \n "), "Running npm test")
})

test("oneLine ellipsizes at max", () => assert.equal(oneLine("a".repeat(200)).length, 140))

test("oneLine collapses whitespace and honors a custom max", () => {
  assert.equal(oneLine("  a \n\t b   c "), "a b c")
  assert.equal(oneLine("abcdefghij", 5).length, 5)
  assert.equal(oneLine("abc", 5), "abc")
  assert.equal(oneLine("a".repeat(140)).length, 140)
  assert.equal(oneLine(""), "")
})

test("invalid or missing input falls back to the tool name", () => {
  assert.equal(describeTool("read", null), "read …")
  assert.equal(describeTool("read", {}), "read …")
  assert.equal(describeTool("read", { path: 42 }), "read …")
  assert.equal(describeTool("bash", {}), "Running a command")
  assert.equal(describeTool("shell", { command: "  " }), "Running a command")
  assert.equal(describeTool("webfetch", {}), "webfetch …")
  assert.equal(describeTool("grep", {}), "grep …")
  assert.equal(describeTool("task", {}), "task …")
  assert.equal(describeTool("todowrite", {}), "Updating the plan")
  assert.equal(describeTool("crew_dispatch", {}), "Dispatched a worker")
})

test("describeTool maps the V2 extras and clamps long lines", () => {
  assert.equal(describeTool("execute", {}), "Running code")
  assert.equal(describeTool("question", { question: "Which env?" }), "Asking a question")
  assert.equal(describeTool("shell", { command: "echo " + "x".repeat(300) }).length, "Running ".length + 140)
  assert.equal(describeTool("webfetch", { url: "not a url" }), "Looking up not a url")
  assert.equal(describeTool("write", { path: "a/b.txt" }), "Editing a/b.txt")
  assert.equal(describeTool("edit", { filePath: "c\\d.ts" }), "Editing c\\d.ts")
  assert.equal(describeTool("search", { pattern: "foo" }), 'Searching for "foo"')
  assert.equal(describeTool("websearch", { query: "a\nb" }), "Looking up a b")
})

test("todowrite counts completed items and tolerates junk", () => {
  assert.equal(describeTool("todowrite", { todos: [{ status: "completed" }, { status: "completed" }] }), "Updating the plan (2/2 done)")
  assert.equal(describeTool("todowrite", { todos: "nope" }), "Updating the plan")
  assert.equal(describeTool("todowrite", { todos: [null, { status: "pending" }] }), "Updating the plan (0/2 done)")
})

test("crew_dispatch with taskID names it", () => {
  assert.equal(describeTool("crew_dispatch", { title: "retry fix", taskID: "T-3" }), "Dispatched a worker (T-3) for retry fix")
  assert.equal(describeTool("crew_dispatch", { title: "retry fix", taskID: "T-3", label: "api-tests" }), "Dispatched @api-tests (T-3) for retry fix")
})

test("crew_plan summarises the heading and task count", () => {
  assert.equal(describeTool("crew_plan", { heading: "I'll fix auth", tasks: [{}, {}] }), "Planning 2 tasks: I'll fix auth")
  assert.equal(describeTool("crew_plan", { tasks: [{}] }), "Planning 1 task")
  assert.equal(describeTool("crew_plan", { heading: "I'll fix auth" }), "Planning: I'll fix auth")
  assert.equal(describeTool("crew_plan", {}), "Planning the work")
})

test("firstSentence", () => {
  assert.equal(firstSentence("Fixed the retry. Also added tests."), "Fixed the retry.")
  assert.equal(firstSentence("  Is it   fixed?  Yes!"), "Is it fixed?")
  assert.equal(firstSentence("No terminator here"), "No terminator here")
  assert.equal(firstSentence(""), "")
  assert.equal(firstSentence("first line\nsecond line"), "first line second line")
})

test("shortPath keeps the last two segments with forward slashes", () => {
  assert.equal(shortPath("C:\\proj\\src\\auth\\session.ts"), "auth/session.ts")
  assert.equal(shortPath("/home/me/proj/src/app.ts"), "src/app.ts")
  assert.equal(shortPath("src/app.ts"), "src/app.ts")
  assert.equal(shortPath("app.ts"), "app.ts")
  assert.equal(shortPath("a/b/"), "a/b")
  assert.equal(shortPath(""), "")
})
