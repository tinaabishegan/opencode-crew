import type { Role as CrewRole } from "./types.ts"

/**
 * Pure role vocabulary for the panel: labels, semantic colour tokens and
 * built-in icon names. Kept free of host ambient types so it is importable by
 * plain-Node tests; `gui/theme.ts` narrows these to the host `Color` / `IconName`
 * types.
 */

export const ROLE_LABELS: Record<CrewRole, string> = {
  coordinator: "coordinator",
  researcher: "researcher",
  developer: "developer",
  devops: "devops",
  reviewer: "reviewer",
  qa: "QA",
  subagent: "subagent",
}

export const ROLE_COLORS = {
  coordinator: "accent",
  researcher: "status-info",
  developer: "avatar-purple",
  devops: "avatar-orange",
  reviewer: "status-warning",
  qa: "status-success",
  subagent: "text-weak",
} as const satisfies Record<CrewRole, string>

export const ROLE_ICONS = {
  coordinator: "outline-worktree",
  researcher: "magnifying-glass",
  developer: "code",
  devops: "server",
  reviewer: "eye",
  qa: "shield",
  subagent: "branch",
} as const satisfies Record<CrewRole, string>
