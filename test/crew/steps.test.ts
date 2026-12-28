import { test } from "node:test"
import assert from "node:assert/strict"
import { stepsFromMessages } from "../../src/crew/steps.ts"
import type { MessageRecord } from "../../src/crew/deps.ts"

function assistant(at: number, over: Partial<MessageRecord> = {}): MessageRecord {
  return { id: `m-${at}`, role: "assistant", at, ...over }
}

test("stepsFromMessages groups adjacent reads, edits and searches into compact beads", () => {
  const messages: MessageRecord[] = [
    { id: "u1", role: "user", at: 10, text: "Implement task 2" },
    assistant(100, {
      tools: [
        { callID: "c1", name: "read", input: { path: "/repo/drizzle/0001_rls.sql" }, status: "completed" },
        { callID: "c2", name: "read", input: { path: "/repo/src/db/schema.ts" }, status: "completed" },
        { callID: "c3", name: "edit", input: { path: "/repo/src/db/schema.ts" }, status: "completed" },
        { callID: "c4", name: "write", input: { path: "/repo/src/db/migrate.ts" }, status: "completed" },
        { callID: "c5", name: "todowrite", input: { todos: [] }, status: "completed" },
      ],
    }),
    assistant(200, {
      tools: [{ callID: "c6", name: "bash", input: { command: "pnpm test" }, status: "completed" }],
    }),
    assistant(300, {
      tools: [{ callID: "c7", name: "crew_update", input: { text: "Runner and schema pushed" }, status: "completed" }],
      text: "Implemented tenant isolation.\nTests are green.",
    }),
  ]
  const steps = stepsFromMessages(messages)
  assert.deepEqual(
    steps.map((s) => [s.kind, s.label]),
    [
      ["read", "Read 2 files"],
      ["edit", "Edited 2 files"],
      ["shell", "Ran pnpm test"],
      ["note", "Update: Runner and schema pushed"],
      ["report", "Reported: Implemented tenant isolation."],
    ],
  )
  assert.equal(steps[0].detail, "/repo/drizzle/0001_rls.sql · /repo/src/db/schema.ts")
  assert.equal(steps[0].count, 2)
  assert.equal(steps[0].at, 100)
  assert.equal(steps[1].detail, "/repo/src/db/schema.ts · /repo/src/db/migrate.ts")
  assert.equal(steps[2].detail, "pnpm test")
  assert.equal(steps[4].at, 300)
})

test("stepsFromMessages marks failed commands and skips meta tools", () => {
  const steps = stepsFromMessages([
    assistant(50, {
      tools: [
        { callID: "c1", name: "bash", input: { command: "pnpm typecheck" }, status: "error" },
        { callID: "c2", name: "skill", input: {}, status: "completed" },
        { callID: "c3", name: "grep", input: { pattern: "withTenant" }, status: "completed" },
      ],
    }),
  ])
  assert.equal(steps.length, 2)
  assert.equal(steps[0].kind, "shell")
  assert.equal(steps[0].error, true)
  assert.equal(steps[1].kind, "search")
  assert.equal(steps[1].label, "Searched withTenant")
})

test("stepsFromMessages compacts long sessions by keeping head and tail with a middle count", () => {
  const tools = Array.from({ length: 30 }, (_, i) => ({
    callID: `c${i}`,
    name: "bash",
    input: { command: `step ${i}` },
    status: "completed",
  }))
  const steps = stepsFromMessages([assistant(100, { tools })])
  assert.equal(steps.length, 14)
  const overflow = steps[5]
  assert.equal(overflow.kind, "note")
  assert.equal(overflow.label, "… 17 more shell steps")
  assert.equal(overflow.count, 17)
  assert.equal(steps[0].label, "Ran step 0")
  assert.equal(steps[13].label, "Ran step 29")
})

test("stepsFromMessages returns no beads for empty or text-only sessions", () => {
  assert.deepEqual(stepsFromMessages([]), [])
  assert.deepEqual(stepsFromMessages([{ id: "u1", role: "user", text: "hi" }]), [])
})
