import { test } from "node:test"
import assert from "node:assert/strict"
import {
  activeDeveloperTasks,
  activeDevopsTasks,
  failTask,
  findTask,
  isTerminal,
  newTask,
  nextTaskID,
  overlappingTask,
  retryTask,
} from "../../src/crew/tasks.ts"
import { currentBranch, isClean, removeTaskWorktree, slugify } from "../../src/crew/worktrees.ts"
import { createFakeDeps } from "../fakes/deps.ts"
import type { CrewTask, TaskStage } from "../../src/crew/types.ts"

function task(over: Partial<CrewTask> & { id: string }): CrewTask {
  return {
    rootID: "r",
    title: "task",
    brief: "do it",
    files: [],
    stage: "building",
    health: "ok",
    attempt: 1,
    attempts: [],
    time: { createdAt: 1, updatedAt: 1 },
    ...over,
  }
}

test("newTask fills the task defaults and copies the files claim", () => {
  const files = ["src/a.ts"]
  const t = newTask({ id: "T-1", rootID: "r", title: "Add tests", brief: "Write them", files, now: 500 })
  assert.equal(t.id, "T-1")
  assert.equal(t.rootID, "r")
  assert.equal(t.title, "Add tests")
  assert.equal(t.brief, "Write them")
  assert.deepEqual(t.files, ["src/a.ts"])
  assert.notEqual(t.files, files, "files array is copied")
  assert.equal(t.stage, "building")
  assert.equal(t.health, "ok")
  assert.equal(t.attempt, 1)
  assert.deepEqual(t.attempts, [])
  assert.deepEqual(t.time, { createdAt: 500, updatedAt: 500 })
  assert.equal(t.workerSessionID, undefined)
  assert.equal(t.worktree, undefined)
})

test("nextTaskID takes max existing numeric id + 1, ignoring non-numeric ids", () => {
  assert.equal(nextTaskID([]), "T-1")
  assert.equal(nextTaskID([task({ id: "T-1" }), task({ id: "T-7" }), task({ id: "hotfix" })]), "T-8")
  assert.equal(nextTaskID([task({ id: "T-02" }), task({ id: "T-10" })]), "T-11")
})

test("activeDeveloperTasks keeps only active developer stages", () => {
  const tasks = [
    task({ id: "T-1", stage: "building" }),
    task({ id: "T-2", stage: "reviewing" }),
    task({ id: "T-3", stage: "review_passed" }),
    task({ id: "T-4", stage: "merging" }),
    task({ id: "T-5", stage: "qa_running" }),
    task({ id: "T-6", stage: "done" }),
    task({ id: "T-7", stage: "failed" }),
    task({ id: "T-8", stage: "abandoned" }),
    task({ id: "T-9", stage: "building", role: "researcher" }),
    task({ id: "T-10", stage: "building", role: "devops" }),
  ]
  assert.deepEqual(
    activeDeveloperTasks(tasks).map((t) => t.id),
    ["T-1", "T-2", "T-3", "T-4", "T-5"],
  )
  assert.deepEqual(
    activeDevopsTasks(tasks).map((t) => t.id),
    ["T-10"],
  )
  // active stages only for devops
  const opsDone = task({ id: "T-11", stage: "done", role: "devops" })
  const opsFailed = task({ id: "T-12", stage: "failed", role: "devops" })
  assert.deepEqual(activeDevopsTasks([opsDone, opsFailed]), [])
})

test("overlappingTask includes active devops tasks in the conflict check", () => {
  const ops = task({ id: "T-1", files: ["Dockerfile"], stage: "building", role: "devops" })
  const hit = overlappingTask([ops], ["Dockerfile"])
  assert.equal(hit?.id, "T-1")
  assert.equal(overlappingTask([ops], ["src/a.ts"]), undefined)
})

test("overlappingTask: empty files never conflict; exact intersection conflicts", () => {
  const t1 = task({ id: "T-1", files: ["src/a.ts", "src/b.ts"], stage: "building" })
  assert.equal(overlappingTask([t1], []), undefined)
  assert.equal(overlappingTask([t1], ["src/c.ts"]), undefined)
  // substring-like paths are not an intersection (exact file paths only)
  assert.equal(overlappingTask([t1], ["src/a.tsx"]), undefined)
  const hit = overlappingTask([t1], ["src/c.ts", "src/b.ts"])
  assert.equal(hit?.id, "T-1")
  // paths compare in normalized slash form
  assert.equal(overlappingTask([t1], ["src\\b.ts"])?.id, "T-1")
})

test("overlappingTask ignores terminal, abandoned and researcher tasks, plus exceptID", () => {
  const done = task({ id: "T-1", files: ["src/a.ts"], stage: "done" })
  const failed = task({ id: "T-2", files: ["src/a.ts"], stage: "failed" })
  const abandoned = task({ id: "T-3", files: ["src/a.ts"], stage: "abandoned" })
  const research = task({ id: "T-4", files: ["src/a.ts"], stage: "building", role: "researcher" })
  const active = task({ id: "T-5", files: ["src/a.ts"], stage: "reviewing" })
  assert.equal(overlappingTask([done, failed, abandoned, research], ["src/a.ts"]), undefined)
  assert.equal(overlappingTask([active], ["src/a.ts"], "T-5"), undefined, "exceptID skips itself")
  assert.equal(overlappingTask([active], ["src/a.ts"])?.id, "T-5")
})

test("findTask returns the matching task or undefined", () => {
  const t1 = task({ id: "T-1" })
  assert.equal(findTask([t1], "T-1"), t1)
  assert.equal(findTask([t1], "T-9"), undefined)
})

test("isTerminal is true only for done and abandoned", () => {
  const stages: TaskStage[] = ["building", "reviewing", "review_passed", "merging", "qa_running", "done", "failed", "abandoned"]
  for (const stage of stages) {
    assert.equal(isTerminal(task({ id: "T-1", stage })), stage === "done" || stage === "abandoned", stage)
  }
})

test("failTask sets stage failed, records the failure and bumps updatedAt", () => {
  const t = task({ id: "T-1", stage: "qa_running", time: { createdAt: 10, updatedAt: 10 } })
  failTask(t, "QA failed: button missing", 99)
  assert.equal(t.stage, "failed")
  assert.equal(t.failure, "QA failed: button missing")
  assert.equal(t.time.updatedAt, 99)
  assert.equal(t.time.createdAt, 10)
  assert.deepEqual(t.attempts, [], "failTask does not push history; retryTask does")
})

test("retryTask from failed moves to building attempt 2 and pushes the prior failure", () => {
  const t = task({
    id: "T-1",
    stage: "failed",
    health: "stalled",
    stalledReason: "worker failed",
    failure: "Review still failing after 2 rounds",
    attempt: 1,
    review: { verdict: "fail", notes: "bad", round: 2 },
    merge: { commit: "abc" },
    qa: { status: "failed", commands: [], notes: "nope" },
    time: { createdAt: 1, updatedAt: 5 },
  })
  const changed = retryTask(t, 42)
  assert.equal(changed, true)
  assert.equal(t.stage, "building")
  assert.equal(t.health, "ok")
  assert.equal(t.attempt, 2)
  assert.equal(t.review, undefined)
  assert.equal(t.merge, undefined)
  assert.equal(t.qa, undefined)
  assert.equal(t.failure, undefined)
  assert.equal(t.stalledReason, undefined)
  assert.equal(t.time.updatedAt, 42)
  assert.deepEqual(t.attempts, [{ attempt: 1, failure: "Review still failing after 2 rounds", at: 42 }])
})

test("retryTask works for a stalled active task and records its stalled reason", () => {
  const t = task({ id: "T-1", stage: "building", health: "stalled", stalledReason: "worker session missing", attempt: 2 })
  assert.equal(retryTask(t, 50), true)
  assert.equal(t.stage, "building")
  assert.equal(t.health, "ok")
  assert.equal(t.attempt, 3)
  assert.equal(t.stalledReason, undefined)
  assert.deepEqual(t.attempts, [{ attempt: 2, failure: "worker session missing", at: 50 }])
})

test("retryTask on done, abandoned or a healthy active task is a no-op", () => {
  for (const t of [
    task({ id: "T-1", stage: "done" }),
    task({ id: "T-2", stage: "abandoned" }),
    task({ id: "T-3", stage: "building", health: "ok" }),
    task({ id: "T-4", stage: "reviewing", health: "ok" }),
  ]) {
    const before = JSON.stringify(t)
    assert.equal(retryTask(t, 99), false, t.id)
    assert.equal(JSON.stringify(t), before, `${t.id} unchanged`)
  }
})

test("slugify lowercases, replaces non-alphanumerics and caps at 32 characters", () => {
  assert.equal(slugify("Add API tests!"), "add-api-tests")
  assert.equal(slugify("  Hello,   World  "), "hello-world")
  assert.equal(slugify("a".repeat(60)).length, 32)
  assert.equal(slugify("a".repeat(60)), "a".repeat(32))
  assert.equal(slugify("!!!"), "task")
  assert.equal(slugify(""), "task")
  // no trailing dash after truncation
  const long = slugify("fix authentication session retry backoff logic")
  assert.ok(long.length <= 32)
  assert.equal(long.endsWith("-"), false)
})

test("worktree helpers shell out to git and remove via the worktree API", async () => {
  const deps = createFakeDeps({ directory: "D:/proj" })
  deps.gitResults.push({ code: 0, stdout: "feature/x\n", stderr: "" })
  assert.equal(await currentBranch(deps, "D:/proj"), "feature/x")
  assert.deepEqual(deps.gitCalls[0], { args: ["rev-parse", "--abbrev-ref", "HEAD"], cwd: "D:/proj" })

  deps.gitResults.push({ code: 128, stdout: "", stderr: "not a git repository" })
  assert.equal(await currentBranch(deps, "D:/nope"), null)

  deps.gitResults.push({ code: 0, stdout: " M src/a.ts\n", stderr: "" })
  assert.equal(await isClean(deps, "D:/proj"), false)
  deps.gitResults.push({ code: 0, stdout: "\n", stderr: "" })
  assert.equal(await isClean(deps, "D:/proj"), true)
  deps.gitResults.push({ code: 1, stdout: "", stderr: "boom" })
  assert.equal(await isClean(deps, "D:/nope"), false, "a failed status check is not clean")

  deps.worktreeRecords.push({ projectID: "proj_1", directory: "C:/wt/a", strategy: "git", name: "a" })
  await removeTaskWorktree(deps, { name: "a", branch: "crew/T-1-a", directory: "C:/wt/a", target: "main" }, "proj_1")
  assert.deepEqual(deps.worktreeRemoves, [{ projectID: "proj_1", directory: "C:/wt/a", force: true }])
  assert.equal(deps.worktreeRecords.length, 0)

  // best-effort: a removal error is logged, not thrown
  deps.worktrees.remove = async () => {
    throw new Error("Permission denied")
  }
  await removeTaskWorktree(deps, { name: "b", branch: "crew/T-2-b", directory: "C:/wt/b", target: "main" }, "proj_1")
  assert.ok(deps.logs.warn.some((w) => w.includes("Permission denied")))
})
