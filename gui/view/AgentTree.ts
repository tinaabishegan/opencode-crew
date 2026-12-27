import ui from "@opencode/ui"
import type { AgentNode, CrewSnapshot } from "../lib/types.ts"
import { filterAgents, formatElapsed, stateLabel, visibleRows, type AgentFilter, type TreeRow } from "../lib/selectors.ts"
import { modelShort, roleColor, roleLabel, stateColor, stateGlyph, tooltipText } from "../theme.ts"

/**
 * The live agent tree: coordinator first, children indented under connector
 * glyphs. Rows never disappear when the drawer opens; collapse is per node and
 * nesting deeper than four levels folds into a "+N deeper" row.
 */

export interface AgentTreeProps {
  snap: CrewSnapshot
  now: number
  collapsed: string[]
  selectedId: string | null
  filter: AgentFilter
  query: string
  reducedMotion?: boolean
  onSelect(sessionID: string): void
  onToggleCollapse(sessionID: string): void
}

const MAX_DEPTH = 4
/** Key prefix stored in the collapsed list that flips to "deep rows expanded" for that depth-4 owner. */
export const DEEPER_KEY_PREFIX = "__deeper__:"

interface DeeperRow {
  kind: "deeper"
  ownerSessionID: string
  ownerName: string
  count: number
}

type DisplayRow = { kind: "row"; row: TreeRow } | DeeperRow

function rowElapsed(agent: AgentNode, now: number): string | null {
  const start = agent.time?.startedAt
  if (typeof start !== "number") return null
  if (agent.state === "idle") return null
  const end = agent.state === "done" || agent.state === "failed" ? (agent.time.endedAt ?? agent.time.updatedAt) : now
  return formatElapsed(Math.max(0, end - start))
}

function displayRows(rows: TreeRow[], collapsed: string[]): DisplayRow[] {
  const out: DisplayRow[] = []
  const stack: AgentNode[] = []
  let pending: DeeperRow | null = null
  const flushDeeper = () => {
    if (pending) {
      out.push(pending)
      pending = null
    }
  }
  for (const row of rows) {
    stack.length = row.depth
    if (row.depth > MAX_DEPTH) {
      const owner = stack[MAX_DEPTH] ?? stack[stack.length - 1] ?? null
      if (owner) {
        const expanded = collapsed.includes(DEEPER_KEY_PREFIX + owner.sessionID)
        if (!expanded) {
          if (pending && pending.ownerSessionID === owner.sessionID) pending.count += 1
          else {
            flushDeeper()
            pending = { kind: "deeper", ownerSessionID: owner.sessionID, ownerName: owner.name, count: 1 }
          }
          continue
        }
      }
    }
    flushDeeper()
    out.push({ kind: "row", row })
    stack[row.depth] = row.agent
    stack.length = row.depth + 1
  }
  flushDeeper()
  return out
}

function renderRow(view: View, row: TreeRow, p: AgentTreeProps): UiNode {
  const a = row.agent
  const collapsedHere = p.collapsed.includes(a.sessionID)
  const selected = p.selectedId === a.sessionID
  const rc = roleColor(a.role)
  const sc = stateColor(a.state, a.waitingOn)
  const glyph = stateGlyph(a.state, a.waitingOn)
  const elapsed = rowElapsed(a, p.now)
  const stateText = stateLabel(a.state, a.waitingOn)
  const isCoordinator = a.role === "coordinator"
  const indent = Math.min(row.depth, MAX_DEPTH) * 12
  const blockedOnUser = a.state === "blocked" && a.waitingOn === "user"

  const mainClickable = ui.row(
    {
      key: `main-${a.sessionID}`,
      grow: 1,
      align: "center",
      gap: 6,
      cursor: "pointer",
      onPress: view.Handler(() => p.onSelect(a.sessionID)),
      role: "button",
      label: `${a.name}, ${roleLabel(a.role)}, ${stateText}`,
    },
    [
      ui.box({ pad: 2, px: 5, radius: 4, fill: "surface-2", shrink: true }, [
        ui.text(roleLabel(a.role), { size: 10, weight: "semibold", color: rc }),
      ]),
      ui.text(a.name, { size: 13, weight: "semibold", color: "text-strong", truncate: true, shrink: true }),
      ui.text(modelShort(a.model), { size: 10, color: "text-weaker", mono: true, truncate: true, shrink: true }),
      ui.spacer({ grow: 1 }),
      ...(isCoordinator && (a.pendingAsks ?? 0) > 0
        ? [
            ui.pill({
              key: `asks-${a.sessionID}`,
              text: `⟳ ${a.pendingAsks} to decide`,
              tone: "warning",
            }),
          ]
        : []),
      ui.row({ align: "center", gap: 3, shrink: true }, [
        ui.text(glyph, { size: 12, weight: "semibold", color: sc }),
        ui.text(stateText, {
          size: 11,
          color: blockedOnUser ? "status-warning" : sc,
          weight: blockedOnUser ? "semibold" : "regular",
          truncate: true,
        }),
      ]),
      ...(elapsed ? [ui.text(elapsed, { size: 11, color: "text-weak", mono: true, tabular: true })] : []),
      ...(selected
        ? [ui.text("▸", { size: 11, color: "accent", shrink: true, help: "Detail open" })]
        : []),
    ],
  )

  const header: UiNode = ui.row({ key: `hdr-${a.sessionID}`, align: "center", gap: 4 }, [
    mainClickable,
    ...(row.hasChildren
      ? [
          ui.box(
            {
              key: `toggle-${a.sessionID}`,
              pad: 2,
              px: 4,
              radius: 4,
              cursor: "pointer",
              hover: "surface-hover",
              onPress: view.Handler(() => p.onToggleCollapse(a.sessionID)),
              role: "button",
              label: collapsedHere ? "Expand children" : "Collapse children",
            },
            [ui.text(collapsedHere ? "▸" : "▾", { size: 12, color: "text-weak" })],
          ),
        ]
      : []),
    ...(selected
      ? [
          ui.box(
            {
              key: `close-${a.sessionID}`,
              pad: 2,
              px: 4,
              radius: 4,
              cursor: "pointer",
              hover: "surface-hover",
              onPress: view.Handler(() => p.onSelect(a.sessionID)),
              role: "button",
              label: "Close detail",
              help: "Close detail",
            },
            [ui.text("×", { size: 12, color: "text-weak" })],
          ),
        ]
      : []),
  ])

  const presence = a.presence?.text?.trim()
  const activityFull = a.activity || stateText

  return ui.box(
    {
      key: `row-${a.sessionID}`,
      pad: 7,
      pl: 7 + indent,
      radius: 8,
      gap: 3,
      fill: selected ? "surface-selected" : blockedOnUser ? "status-warning-bg" : "surface-1",
      border: selected ? "accent" : blockedOnUser ? "status-warning" : "border-weak",
      borderWidth: 1,
      hover: "surface-hover",
      role: "listitem",
      label: a.name,
    },
    [
      ui.row({ align: "start", gap: 6 }, [
        ui.text(row.depth === 0 ? "◆" : "├─", {
          mono: true,
          size: 11,
          color: rc,
          w: 20,
          shrink: true,
        }),
        ui.col({ key: `body-${a.sessionID}`, grow: 1, gap: 2 }, [
          header,
          ...(presence
            ? [
                ui.text(`"${presence}"`, {
                  size: 12,
                  color: "text-strong",
                  truncate: true,
                  help: presence,
                }),
              ]
            : []),
          ui.text(activityFull, {
            size: 11,
            color: blockedOnUser ? "status-warning" : a.state === "failed" ? "status-danger" : "text-weak",
            truncate: true,
            help: tooltipText(
              activityFull,
              a.tool?.name ? `tool: ${a.tool.name}` : undefined,
              a.worktree?.branch ? `branch: ${a.worktree.branch}` : undefined,
            ),
          }),
        ]),
      ]),
    ],
  )
}

function renderDeeper(view: View, d: DeeperRow, p: AgentTreeProps): UiNode {
  const expandedKey = DEEPER_KEY_PREFIX + d.ownerSessionID
  return ui.box(
    {
      key: `deeper-${d.ownerSessionID}`,
      pad: 5,
      pl: 7 + MAX_DEPTH * 12 + 26,
      radius: 6,
      cursor: "pointer",
      hover: "surface-hover",
      onPress: view.Handler(() => p.onToggleCollapse(expandedKey)),
      role: "button",
      label: `Show ${d.count} deeper agents under ${d.ownerName}`,
    },
    [
      ui.row({ align: "center", gap: 0 }, [
        ui.text(`+${d.count} deeper`, { size: 11, color: "text-weak", weight: "medium" }),
        ui.text(` · under ${d.ownerName}`, { size: 11, color: "text-weaker", truncate: true }),
      ]),
    ],
  )
}

export function renderAgentTree(view: View, p: AgentTreeProps): UiNode {
  const allRows = visibleRows(p.snap.agents, p.collapsed)
  const rows = filterAgents(allRows, p.filter, p.query, p.snap.tasks)
  const display = displayRows(rows, p.collapsed)
  const hasOthers = p.snap.agents.some((a) => a.sessionID !== p.snap.rootID)

  const children: Array<UiNode | null | false> = []
  children.push(
    ui.col({ key: "crew-tree-rows", gap: 5, role: "list", label: "Agent tree" }, display.map((d) =>
      d.kind === "row" ? renderRow(view, d.row, p) : renderDeeper(view, d, p),
    )),
  )
  if (rows.length === 0) {
    children.push(
      ui.text("No agents match this filter.", { size: 11, color: "text-weaker", pad: 4 }),
    )
  } else if (!hasOthers && p.filter === "all" && !p.query.trim()) {
    children.push(
      ui.text("Subagents appear here as they are created", {
        size: 11,
        color: "text-weaker",
        pad: 6,
        pl: 28,
      }),
    )
  }
  return ui.col({ key: "crew-tree", gap: 5 }, children)
}
