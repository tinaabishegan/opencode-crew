import { test } from "node:test"
import assert from "node:assert/strict"
import { stepsFromMessages } from "../../src/crew/steps.ts"
import { toMessageRecord, type MessageRecord } from "../../src/crew/deps.ts"

function assistant(at: number, over: Partial<MessageRecord> = {}): MessageRecord {
  return { id: `m-${at}`, role: "assistant", at, ...over }
}

test("toMessageRecord captures reasoning, text and tool parts from session context", () => {
  const record = toMessageRecord(
    {
      id: "m1",
      type: "assistant",
      time: { created: 42 },
      content: [
        { type: "reasoning", text: "Let me read the plan first." },
        { type: "text", text: "Done." },
        { type: "tool", id: "c1", name: "read", state: { status: "completed", input: { path: "plan.md" } } },
      ],
    },
    0,
  )
  assert.ok(record)
  assert.equal(record!.role, "assistant")
  assert.equal(record!.at, 42)
  assert.deepEqual(record!.reasoning, ["Let me read the plan first."])
  assert.equal(record!.text, "Done.")
  assert.equal(record!.tools?.length, 1)
  assert.equal(record!.tools?.[0].input instanceof Object, true)
})

test("stepsFromMessages narrates a session with reasoning and semantic actions, not raw commands or paths", () => {
  const messages: MessageRecord[] = [
    { id: "u1", role: "user", at: 10, text: "Implement task 2" },
    assistant(100, {
      reasoning: ["Let me read the plan and inspect the repo."],
      tools: [
        { callID: "c1", name: "read", input: { path: "/repo/docs/plan.md" }, status: "completed" },
        { callID: "c2", name: "read", input: { path: "/repo/src/db/schema.ts" }, status: "completed" },
      ],
    }),
    assistant(200, {
      reasoning: ["Now write the failing tests first."],
      tools: [
        { callID: "c3", name: "write", input: { path: "/repo/tests/tenant.test.ts" }, status: "completed" },
        { callID: "c4", name: "todowrite", input: { todos: [] }, status: "completed" },
      ],
    }),
    assistant(300, {
      reasoning: ["Run the tests to see them fail."],
      tools: [{ callID: "c5", name: "bash", input: { command: "pnpm vitest run tests/tenant.test.ts" }, status: "completed" }],
    }),
    assistant(400, {
      reasoning: ["Now implement the tenant schema and helper."],
      tools: [
        { callID: "c6", name: "write", input: { path: "/repo/src/db/schema.ts" }, status: "completed" },
        { callID: "c7", name: "write", input: { path: "/repo/src/lib/tenant.ts" }, status: "completed" },
        { callID: "c8", name: "write", input: { path: "/repo/drizzle/0001_tenants.sql" }, status: "completed" },
      ],
    }),
    assistant(500, {
      reasoning: ["Run tests and typecheck now."],
      tools: [{ callID: "c9", name: "bash", input: { command: "pnpm test && pnpm typecheck" }, status: "completed" }],
    }),
    assistant(600, {
      tools: [
        {
          callID: "c10",
          name: "crew_update",
          input: { note: "T-2 done: schema and helpers committed on crew/T-2-stage-0-task-2-tenants; all tests pass." },
          status: "completed",
        },
      ],
      text: "Implemented tenant isolation.",
    }),
  ]
  const steps = stepsFromMessages(messages)
  assert.deepEqual(
    steps.map((s) => s.kind),
    ["read", "edit", "thought", "edit", "thought", "note"],
  )
  assert.equal(steps[0].label, "Reviewed the plan and project setup")
  assert.equal(steps[1].label, "Wrote tests")
  assert.equal(steps[3].label, "Wrote database code, library helpers and migrations")
  assert.equal(steps[5].label, "T-2 done: schema and helpers committed; all tests pass")
  for (const step of steps) {
    assert.doesNotMatch(step.label, /pnpm|vitest|src\/|tests\/|drizzle\/|crew\/|`/, `raw detail leaked into "${step.label}"`)
    assert.doesNotMatch(step.label, /…$/, `narrative label should not dangle with an ellipsis: "${step.label}"`)
  }
  assert.equal(steps[1].at, 200)
  assert.match(steps[1].detail ?? "", /write the failing tests/i)
})

test("stepsFromMessages condenses repeated edits and verification after the first fix", () => {
  const messages: MessageRecord[] = [
    assistant(100, {
      tools: [{ callID: "c1", name: "write", input: { path: "/repo/package.json" }, status: "completed" }],
    }),
    assistant(110, {
      tools: [{ callID: "c2", name: "bash", input: { command: "pnpm install" }, status: "completed" }],
    }),
    assistant(120, {
      tools: [{ callID: "c3", name: "edit", input: { path: "/repo/package.json" }, status: "completed" }],
    }),
    assistant(130, {
      tools: [{ callID: "c4", name: "bash", input: { command: "pnpm vitest run" }, status: "completed" }],
    }),
    assistant(140, {
      tools: [{ callID: "c5", name: "write", input: { path: "/repo/src/app.ts" }, status: "completed" }],
    }),
    assistant(150, {
      tools: [
        { callID: "c6", name: "bash", input: { command: "pnpm test" }, status: "completed" },
        { callID: "c7", name: "bash", input: { command: "pnpm typecheck" }, status: "completed" },
      ],
    }),
    assistant(160, {
      tools: [{ callID: "c8", name: "edit", input: { path: "/repo/.gitignore" }, status: "completed" }],
    }),
    assistant(170, {
      tools: [{ callID: "c9", name: "bash", input: { command: "pnpm build" }, status: "completed" }],
    }),
  ]
  const steps = stepsFromMessages(messages)
  assert.deepEqual(
    steps.map((s) => s.label),
    [
      "Updated project config",
      "Installed dependencies",
      "Ran tests",
      "Updated source files and project config",
      "Verified tests, typecheck and build",
    ],
  )
  assert.equal(steps.filter((s) => s.label === "Installed dependencies").length, 1)
})

test("stepsFromMessages skips blocked probes and meta tools, and tolerates text-only sessions", () => {
  const steps = stepsFromMessages([
    assistant(50, {
      tools: [
        { callID: "c1", name: "bash", input: { command: "pnpm typecheck" }, status: "error" },
        { callID: "c2", name: "skill", input: {}, status: "completed" },
        { callID: "c3", name: "grep", input: { pattern: "withTenant" }, status: "completed" },
      ],
    }),
  ])
  assert.equal(steps.length, 1)
  assert.equal(steps[0].label, "Inspected the project")
  assert.equal(steps[0].error, undefined)

  assert.deepEqual(stepsFromMessages([]), [])
  assert.deepEqual(stepsFromMessages([{ id: "u1", role: "user", text: "hi" }]), [])
  assert.deepEqual(
    stepsFromMessages([assistant(10, { text: "All done." })]).map((s) => [s.kind, s.label]),
    [["report", "Reported: All done"]],
  )
})

test("stepsFromMessages caps long sessions with commentary beats, never a '+N more steps' placeholder", () => {
  const messages: MessageRecord[] = []
  for (let i = 0; i < 16; i++) {
    const at = 1_000 + i * 120_000
    messages.push(
      assistant(at, {
        tools: [{ callID: `w${i}`, name: "bash", input: { command: `pnpm test -- step ${i}` }, status: "completed" }],
      }),
    )
    if (i === 0) {
      messages.push(
        assistant(at + 1000, {
          tools: [{ callID: "n0", name: "crew_update", input: { note: "Starting the long verification run." }, status: "completed" }],
        }),
      )
    }
  }
  messages.push(
    assistant(2_000_000, {
      tools: [{ callID: "nend", name: "crew_update", input: { note: "All checks done and committed." }, status: "completed" }],
    }),
  )
  const steps = stepsFromMessages(messages)
  assert.ok(steps.length <= 10)
  assert.ok(steps.length > 2)
  assert.equal(steps[0].label, "Ran tests")
  assert.equal(steps.some((s) => s.label === "Starting the long verification run"), true)
  assert.equal(steps.at(-1)?.label, "All checks done and committed")
  assert.equal(steps.some((s) => /more step/i.test(s.label)), false)
})

test("stepsFromMessages uses clean intent reasoning for verification and falls back on noisy thoughts", () => {
  const clean = stepsFromMessages([
    assistant(100, {
      reasoning: ["Now run the tests to see them fail."],
      tools: [{ callID: "c1", name: "bash", input: { command: "pnpm test" }, status: "completed" }],
    }),
  ])
  assert.deepEqual(
    clean.map((s) => [s.kind, s.label]),
    [["thought", "Run the tests to see them fail"]],
  )
  const noisy = stepsFromMessages([
    assistant(200, {
      reasoning: ["Ugh. Better write temp file. Let me try with literal paths. Audit.test.ts is not required by the brief."],
      tools: [{ callID: "c2", name: "bash", input: { command: "pnpm test" }, status: "completed" }],
    }),
  ])
  assert.deepEqual(
    noisy.map((s) => [s.kind, s.label]),
    [["shell", "Ran tests"]],
  )
})

test("stepsFromMessages cleans long crew_update notes into packed clauses without ellipses", () => {
  const steps = stepsFromMessages([
    assistant(100, {
      tools: [
        {
          callID: "c1",
          name: "crew_update",
          input: {
            note: "Starting QA for T-2: loading playbooks, then auditing the merged schema, RLS policies, auth role and tests before recording a verdict.",
          },
          status: "completed",
        },
      ],
    }),
  ])
  assert.equal(steps.length, 1)
  assert.equal(steps[0].kind, "note")
  assert.ok(steps[0].label.length <= 82)
  assert.match(steps[0].label, /^Starting QA for T-2/)
  assert.equal(steps[0].label.includes("…"), false)
  assert.match(steps[0].detail ?? "", /auditing the merged schema/)
})
