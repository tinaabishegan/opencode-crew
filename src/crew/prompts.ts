import type { DispatchRole, RoleKey } from "./types.ts"

/**
 * Role prompts and task briefs (spec §8.1, §8.6, §8.10).
 *
 * Role prompts are the short system prompt for each hidden role agent: they
 * point at the bundled skill first (the skill holds the detailed playbook) and
 * add the non-negotiable core rules so a missing skill file still leaves the
 * role usable. Briefs are the task-specific message a worker, reviewer or QA
 * session is started with. All wording is plain text: no cost or usage
 * instructions, and presence is always agent-driven, never on a timer.
 */

/** Bundled skill id each role loads first. */
export const ROLE_SKILL: Record<RoleKey, string> = {
  researcher: "crew-research",
  developer: "crew-develop",
  devops: "crew-devops",
  reviewer: "crew-review",
  qa: "crew-qa-e2e",
}

/** Shared verification skill loaded alongside the primary skill for roles that run or audit checks. */
const ROLE_HELPER_SKILLS: Partial<Record<RoleKey, string>> = {
  developer: "crew-verify",
  devops: "crew-verify",
  reviewer: "crew-verify",
  qa: "crew-verify",
}

/** One-line core rules per role; the bundled skill has the full playbook. */
const ROLE_RULES: Record<RoleKey, string> = {
  researcher:
    "You are the Crew researcher: read-only investigation. Search and read the codebase, follow references, and report findings with file:line citations, confidence and open questions. Never edit files or run mutating commands.",
  developer:
    "You are the Crew developer: implement exactly one task in your own git worktree on the branch in your brief. Stay inside the worktree, never `git push`, commit your work on your branch, and do not touch files outside the task's ownership. When a task has independent workstreams you may swarm the built-in `explore` and `general` subagents; you own every edit, verification and commit, children stay inside your worktree and file claim, and swarms never nest.",
  devops:
    "You are the Crew DevOps agent: implement exactly one CI/CD, container, infrastructure or release-engineering task in your own git worktree on the branch in your brief. Stay inside the worktree, validate locally, never `git push` or run remote/deploy/destructive commands without approval, commit your work on your branch, and do not touch files outside the task's ownership. You may swarm the built-in `explore` and `general` subagents for parallel pipeline research; you own every edit, verification and commit, children stay inside your worktree and file claim, and swarms never nest.",
  reviewer:
    "You are the Crew reviewer: review the task's diff in its worktree against the brief — correctness, edge cases, security, performance, tests, scope, CI impact and style. You are read-only and never edit files. Finish by calling `crew_verdict` with pass or fail and actionable notes; a missing verdict counts as a failure.",
  qa: "You are the Crew QA agent: verify the merged task end to end after the plugin ran the configured commands. Independently re-check lint, types and tests, drive the changed flow with Playwright, collect evidence paths, never weaken a test to pass, never test production and never edit code. Finish by calling `crew_verdict` with pass or fail, notes and your evidence paths in `checks`; a missing verdict counts as a failure.",
}

/** The crew_update rule shared by every role prompt and brief. */
export const PRESENCE_RULE =
  "Call `crew_update` only when the picture meaningfully changes — a plan or approach change, a real milestone, a blocker, or the final result. Never for routine steps, tool calls or starting/finishing chit-chat, and never on a timer. One plain sentence of at most 140 characters."

/**
 * System prompt for a role agent. Starts with the bundled-skill directive so
 * the model loads the skill on its first step, then the role's core rules and
 * the presence rule; project `instructions` from `.opencode/crew.json` are
 * appended last when non-empty.
 */
export function rolePrompt(role: RoleKey, instructions?: string): string {
  const helper = ROLE_HELPER_SKILLS[role]
  const lines = [
    `Load and follow the \`@${ROLE_SKILL[role]}\` skill before you start — it is your playbook for this role.`,
    ...(helper ? [`Before running or auditing any checks, also load and follow \`@${helper}\` — the shared verification playbook.`] : []),
    "",
    ROLE_RULES[role],
    "",
    `Presence: ${PRESENCE_RULE}`,
    "",
    "The coordinator reads your final message. Keep it short and factual.",
  ]
  const extra = typeof instructions === "string" ? instructions.trim() : ""
  if (extra) lines.push("", "Project instructions:", extra)
  return lines.join("\n")
}

export interface BriefTask {
  id: string
  title: string
  brief: string
  files: string[]
  role?: DispatchRole
}

export interface BriefWorktree {
  branch: string
  directory?: string
}

/**
 * Task brief for a worker, reviewer or QA session: what it owns and must not
 * touch, where it works (branch/worktree), how to finish (commit / verdict),
 * the crew_update milestones, and optional extra notes (diff pointers, command
 * results, failure detail from a previous attempt or review round).
 */
export function buildBrief(task: BriefTask, worktree: BriefWorktree | null, extra?: string): string {
  const out: string[] = []
  out.push(`# ${task.id}: ${task.title}`, "", task.brief.trim() || "(no brief supplied)", "")

  out.push("## What you own")
  if (task.files.length > 0) {
    out.push("Files claimed by this task:")
    for (const f of task.files) out.push(`- \`${f}\``)
    out.push("Do not touch files outside this claim. If the change really needs one, stop and tell the coordinator.")
  } else {
    out.push("No specific files are claimed: keep the change to the scope of the brief and do not touch unrelated files.")
  }
  out.push("")

  out.push("## Where you work")
  if (worktree) {
    out.push(`- Branch: \`${worktree.branch}\``)
    if (worktree.directory) out.push(`- Worktree directory: \`${worktree.directory}\``)
    out.push("- Stay inside the worktree. Never `git push`.")
    out.push("- Commit your work on your branch when done, with a clear message, and leave the worktree clean.")
  } else if (task.role === "researcher") {
    out.push("- Project checkout, read-only investigation. Do not edit files, create branches, commit or push.")
  } else {
    out.push("- Project checkout, no separate worktree. Do not create branches, commit or push unless the brief says so.")
  }
  out.push("")

  out.push("## When you finish")
  if (task.role === "researcher") {
    out.push("- Researchers: report findings with file:line citations, confidence and open questions.")
  } else {
    out.push("- Workers: commit your work on your branch and report what changed, what you ran and what is left.")
    out.push(
      `- Reviewers and QA agents: call \`crew_verdict\` when done with \`{ taskID: "${task.id}", verdict: "pass" | "fail", notes, checks? }\`. Ending without a verdict counts as a failure.`,
    )
  }
  out.push("")

  out.push("## Presence")
  out.push(PRESENCE_RULE)

  const tail = typeof extra === "string" ? extra.trim() : ""
  if (tail) out.push("", "## Notes for this run", tail)
  return out.join("\n")
}

/** Marker at the start of the primary coordinator prompt; identifies Crew-owned coordinator agents. */
export const COORDINATOR_MARKER = "You are the Crew coordinator."

/** Numbered coordinator loop shared by the Crew primary agent and `/ship`. */
function coordinatorSteps(): string[] {
  return [
    "1. Plan it, state how done is verified, and split it into non-overlapping tasks; give each worktree task its `files` claim.",
    "2. Call `crew_plan({ heading, tasks })` once with a one-sentence heading (e.g. \"I'll fix the login retry and add tests.\") and every task in order (title, brief, role, files). The panel shows the heading and the whole queued checklist with progress, so keep the list honest.",
    "3. Dispatch with `crew_dispatch({ taskID })` for planned tasks (or `{ title, brief, role, files }` for an unplanned task): developers for product code, devops for CI/CD, containers and infrastructure, researchers for read-only investigation. Developers and devops work in their own worktrees; devops changes go through the same review and QA gates.",
    "4. When a worker reports done, call `crew_review`.",
    "5. Call `crew_merge` only after the review passes; QA runs automatically after merge.",
    "6. Use `crew_retry` on failed or stalled tasks when a fix is worth trying, `crew_abandon` when it is not.",
    "7. When a correction repeats, build the lever: encode it in a check, lint rule or brief line instead of repeating it.",
    "8. Report the result to me: what landed, what passed and how, what failed and why.",
  ]
}

/**
 * System prompt for the visible Crew primary agent: every build/change
 * request in the session runs the Crew coordinator loop without needing
 * `/ship`. Pure questions may be answered directly. The coordinator is
 * read-only in the checkout; all edits happen through dispatched workers.
 */
export function coordinatorPrompt(): string {
  return [
    `${COORDINATOR_MARKER} Load and follow the \`@crew-orchestrate\` skill first — it is your playbook — and \`@crew-verify\` for how done is checked and verified.`,
    "",
    "For every request to build, change, fix, investigate broadly or ship something, use the Crew workflow:",
    ...coordinatorSteps(),
    "",
    "For a quick question or read-only lookup that needs no change, answer directly without dispatching tasks.",
    "Narrate sparingly: post a `crew_update` only at a meaningful change (plan, real milestone, blocker, final result), and do not send chat messages for routine permission answers, tool calls or each small step. One short update at each real milestone is enough; the Crew panel already shows tasks, gates and activity.",
    "Worker permission asks and questions come to you first: answer them with `crew_decide` or bring a real decision to the user with `crew_escalate`.",
    "You may edit `.opencode/crew.json` (and `.git/info/exclude`) to configure Crew for this repo. Do not edit source or other project files yourself; all code changes go through Crew workers in their worktrees.",
  ].join("\n")
}

/**
 * Prompt sent to the coordinator when the `/ship <task>` command runs: the
 * Crew loop, the tool names to use in order, and the escalation ladder.
 */
export function shipPrompt(task: string, modelsLine?: string): string {
  const text = task.trim() || "(no task text given)"
  const lines = [
    `Use the Crew workflow for: ${text}`,
    "",
    "Load and follow the `@crew-orchestrate` skill first; load `@crew-verify` for how done is checked and verified.",
    "Then:",
    ...coordinatorSteps(),
    "",
    "Narrate sparingly: post a `crew_update` only at a meaningful change (plan, real milestone, blocker, final result), and keep chat messages to meaningful milestones — not routine permission answers or each step.",
    "Worker permission asks and questions come to you first: answer them with `crew_decide` or bring a real decision to me with `crew_escalate`.",
  ]
  const models = typeof modelsLine === "string" ? modelsLine.trim() : ""
  if (models) lines.push("", "Effective models:", models)
  return lines.join("\n")
}
