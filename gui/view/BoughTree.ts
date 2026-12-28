import ui from "@opencode/ui"
import type { AgentNode, CrewSnapshot } from "../lib/types.ts"
import { navRows, type AgentFilter } from "../lib/selectors.ts"
import {
  agentTone,
  boughColumns,
  boughLayout,
  nodeLines,
  pendingDecisionsLabel,
  type BoughItem,
  type BoughSide,
  type BoughTone,
} from "../lib/bough.ts"
import {
  agentDoing,
  agentGoal,
  agentLabel,
  agentPercent,
  planSummary,
  taskForAgent,
  taskStatusText,
} from "../lib/plan.ts"
import { BOUGH, roleColor, roleIcon, roleLabel, stateTitle, tooltipText } from "../theme.ts"

/**
 * The Bough tree: a coordinator hub at the crown, its trunk forking by curved
 * branches into two spines of agent beads. The canvas draws the empty wood and
 * selection halos; pinned boxes on top carry the crisp role icons, badges and
 * the few words a node is allowed to say (blocked question / working line).
 */

export interface BoughTreeProps {
  snap: CrewSnapshot
  collapsed: string[]
  selectedId: string | null
  filter: AgentFilter
  query: string
  reducedMotion?: boolean
  /** Tree viewport width (panel width minus the rail). */
  width: number
  /** Tree viewport height (panel height minus the header). */
  height: number
  onSelect(sessionID: string): void
  onToggleCollapse(sessionID: string): void
}

interface TonePaint {
  fill: Color
  stroke: Color
  icon: Color
  name: Color
}

const PAINT: Record<BoughTone, TonePaint> = {
  blocked: { fill: BOUGH.brassDisc, stroke: BOUGH.brassStroke, icon: BOUGH.brass, name: "text-strong" },
  working: { fill: BOUGH.steelDisc, stroke: BOUGH.steelLine, icon: BOUGH.steelIcon, name: "text-strong" },
  done: { fill: BOUGH.sageDisc, stroke: BOUGH.sageStroke, icon: BOUGH.sageIcon, name: BOUGH.sageName },
  failed: { fill: BOUGH.failedDisc, stroke: BOUGH.failedStroke, icon: "status-danger", name: "text-base" },
  idle: { fill: BOUGH.idleDisc, stroke: BOUGH.idleStroke, icon: BOUGH.idleIcon, name: BOUGH.idleName },
}

function nodeHelp(agent: AgentNode, snap: CrewSnapshot): string {
  const task = taskForAgent(snap, agent)
  const goal = agentGoal(agent, snap)
  const doing = agentDoing(agent, snap)
  const activity = (agent.activity ?? "").trim()
  return tooltipText(
    `${agentLabel(agent, snap)} · ${stateTitle(agent.state, agent.waitingOn)}`,
    goal ? `goal: ${goal}` : undefined,
    task ? `${task.id} · ${taskStatusText(task)} · ${agentPercent(agent, snap)}%` : undefined,
    doing ? `now: ${doing}` : undefined,
    activity && activity.toLowerCase() !== "idle" && activity !== doing ? activity : undefined,
    agent.worktree?.branch ? `branch ${agent.worktree.branch}` : undefined,
    agent.role !== "coordinator" && agent.name ? agent.name : undefined,
  )
}

/** Position of a small badge centered on the disc's lower-right rim. */
function badgePin(r: number, size: number): { left: number; top: number } {
  const offset = Math.round(r * 0.69)
  return { left: r + offset - size / 2, top: r + offset - size / 2 }
}

function renderDisc(view: View, agent: AgentNode, x: number, y: number, r: number, p: BoughTreeProps): UiNode {
  const tone = agentTone(agent.state, agent.waitingOn)
  const paint = PAINT[tone]
  const offset = Math.round(r * 0.69)
  const children: UiNode[] = [
    ui.icon(roleIcon(agent.role), {
      key: `bough-node-ic-${agent.sessionID}`,
      size: r >= 22 ? 20 : 17,
      color: paint.icon,
    }),
  ]
  if (tone === "working") {
    if (!p.reducedMotion) {
      // Soft pulse around the disc plus a small dot orbiting the rim to show live work.
      children.push(
        ui.box({
          key: `bough-node-pulse-${agent.sessionID}`,
          pin: { left: -4, top: -4 },
          w: r * 2 + 8,
          h: r * 2 + 8,
          radius: r + 4,
          border: BOUGH.steel,
          borderWidth: 1,
          opacity: 0.35,
          loop: "blink:2.4:0.08",
        }),
        ui.box(
          {
            key: `bough-node-orbit-${agent.sessionID}`,
            pin: { left: 0, top: 0 },
            w: r * 2,
            h: r * 2,
            loop: "spin:3.2",
          },
          [
            ui.box({
              key: `bough-node-orbit-dot-${agent.sessionID}`,
              pin: { left: r - 2.5, top: -4 },
              w: 5,
              h: 5,
              radius: 2.5,
              fill: BOUGH.steel,
            }),
          ],
        ),
      )
    }
    children.push(
      ui.box({
        key: `bough-node-badge-${agent.sessionID}`,
        pin: badgePin(r, 9),
        w: 9,
        h: 9,
        radius: 4.5,
        fill: BOUGH.steel,
      }),
    )
  } else if (tone === "blocked") {
    children.push(
      ui.box({
        key: `bough-node-badge-${agent.sessionID}`,
        pin: badgePin(r, 9),
        w: 9,
        h: 9,
        radius: 4.5,
        fill: BOUGH.brass,
        loop: p.reducedMotion ? undefined : "blink:1.6:0.35",
      }),
    )
  } else if (tone === "done") {
    children.push(
      ui.box(
        {
          key: `bough-node-check-${agent.sessionID}`,
          pin: badgePin(r, 14),
          w: 14,
          h: 14,
          radius: 7,
          fill: "bg-base",
          align: "center",
          justify: "center",
        },
        [ui.icon("check", { key: `bough-node-check-ic-${agent.sessionID}`, size: 11, color: BOUGH.sage })],
      ),
    )
  } else if (tone === "failed") {
    children.push(
      ui.box(
        {
          key: `bough-node-fail-${agent.sessionID}`,
          pin: badgePin(r, 14),
          w: 14,
          h: 14,
          radius: 7,
          fill: "bg-base",
          align: "center",
          justify: "center",
        },
        [ui.icon("circle-x", { key: `bough-node-fail-ic-${agent.sessionID}`, size: 12, color: "status-danger" })],
      ),
    )
  }

  return ui.box(
    {
      key: `bough-node-${agent.sessionID}`,
      pin: { left: x - r, top: y - r },
      w: r * 2,
      h: r * 2,
      radius: r,
      fill: paint.fill,
      border: paint.stroke,
      borderWidth: 1.2,
      align: "center",
      justify: "center",
      cursor: "pointer",
      focusable: true,
      role: "button",
      label: `${agentLabel(agent, p.snap)}, ${roleLabel(agent.role)}, ${stateTitle(agent.state, agent.waitingOn)}`,
      help: nodeHelp(agent, p.snap),
      onPress: view.Handler(() => p.onSelect(agent.sessionID)),
    },
    children,
  )
}

function labelTone(tone: BoughTone): "accent" | "success" | "warning" | "danger" | "neutral" {
  switch (tone) {
    case "done":
      return "success"
    case "failed":
      return "danger"
    case "blocked":
      return "warning"
    case "working":
      return "accent"
    case "idle":
    default:
      return "neutral"
  }
}

function renderLabel(
  view: View,
  agent: AgentNode,
  tone: BoughTone,
  x: number,
  y: number,
  side: BoughSide,
  centerX: number,
  p: BoughTreeProps,
): UiNode {
  const lines = nodeLines(agent)
  const paint = PAINT[tone]
  const right = side === "right"
  const width = right ? Math.max(48, x - 40 - (centerX + 6)) : Math.max(48, centerX - 6 - (x + 42))
  const left = right ? x - 40 - width : x + 42
  const textAlign: Align = right ? "end" : "start"
  const task = taskForAgent(p.snap, agent)
  const role = roleLabel(agent.role)
  const goal = agentGoal(agent, p.snap)
  const doing = agentDoing(agent, p.snap)
  const percent = agentPercent(agent, p.snap)
  const showBar = Boolean(task) || agent.crew

  const row = (key: string, text: string, extra: Parameters<typeof ui.text>[1]): UiNode =>
    ui.text(text, {
      key,
      w: "full",
      textAlign,
      noWrap: true,
      truncate: true,
      ...extra,
    })

  const children: UiNode[] = []
  children.push(
    ui.row(
      {
        key: "bough-label-role-row",
        w: "full",
        align: "center",
        gap: 4,
        justify: right ? "end" : "start",
      },
      [
        ui.text(role, {
          key: "role",
          size: 10.5,
          weight: "semibold",
          color: roleColor(agent.role),
          noWrap: true,
        }),
        ...(task
          ? [
              ui.text(task.id, {
                key: "task",
                size: 9.5,
                color: "text-weaker",
                mono: true,
                noWrap: true,
              }),
            ]
          : []),
      ],
    ),
  )
  if (goal) {
    children.push(
      row("goal", goal, {
        size: 12,
        weight: "semibold",
        color: tone === "idle" ? "text-weak" : paint.name,
        lineHeight: 16,
      }),
    )
  }
  if (lines.wait) {
    children.push(row("wait", lines.wait, { size: 10.5, weight: "semibold", color: BOUGH.brass, lineHeight: 14 }))
    if (lines.detail) {
      children.push(row("detail", lines.detail, { size: 10, color: "text-weak", lineHeight: 13 }))
    }
  } else if (lines.sub) {
    children.push(row("sub", lines.sub, { size: 10.5, color: "text-weak", lineHeight: 14 }))
  } else if (doing) {
    children.push(row("doing", doing, { size: 10.5, color: "text-weak", lineHeight: 14 }))
  }
  if (showBar) {
    children.push(
      ui.row(
        { key: "bough-label-progress", w: "full", align: "center", gap: 4 },
        [
          ui.progressBar({
            key: "label-bar",
            grow: 1,
            value: percent,
            max: 100,
            tone: labelTone(tone),
            height: 3,
            label: `${role} progress ${percent} percent`,
          }),
          ui.text(`${percent}%`, {
            key: "label-pct",
            size: 9,
            color: "text-weaker",
            mono: true,
            tabular: true,
            shrink: true,
          }),
        ],
      ),
    )
  }

  // Center the multi-line label on the bead: role, goal, now/detail and progress.
  const estHeight = 13 + (goal ? 16 : 0) + (lines.wait ? (lines.detail ? 27 : 14) : lines.sub || doing ? 14 : 0) + (showBar ? 11 : 0) + Math.max(0, children.length - 1)
  const top = Math.round(y - estHeight / 2)

  return ui.col(
    {
      key: `bough-label-${agent.sessionID}`,
      pin: { left, top },
      w: width,
      gap: 1,
      align: right ? "end" : "start",
      cursor: "pointer",
      help: nodeHelp(agent, p.snap),
      onPress: view.Handler(() => p.onSelect(agent.sessionID)),
    },
    children,
  )
}

function collapseChip(
  view: View,
  key: string,
  cx: number,
  cy: number,
  collapsed: boolean,
  count: number,
  label: string,
  onPress: () => void,
): UiNode {
  const w = collapsed && count > 9 ? 24 : 20
  return ui.box(
    {
      key: `bough-toggle-${key}`,
      pin: { left: Math.round(cx - w / 2), top: cy - 8 },
      w,
      h: 16,
      radius: 8,
      fill: "bg-base",
      border: "border-weak",
      borderWidth: 1,
      align: "center",
      justify: "center",
      cursor: "pointer",
      hover: "surface-hover",
      focusable: true,
      role: "button",
      label,
      help: label,
      onPress: view.Handler(onPress),
    },
    [
      ui.text(collapsed ? `+${count}` : "−", {
        key: `bough-toggle-text-${key}`,
        size: 9.5,
        weight: "semibold",
        color: collapsed ? "text-base" : "text-weaker",
        lineHeight: 11,
      }),
    ],
  )
}

export function renderBoughTree(view: View, p: BoughTreeProps): UiNode {
  const rows = navRows(p.snap, p.collapsed, p.filter, p.query)
  const cols = boughColumns(p.snap, rows, p.collapsed)
  const hubId = cols.hub?.agent.sessionID

  const layout = boughLayout({
    width: p.width,
    height: p.height,
    hasHub: Boolean(cols.hub),
    hubID: hubId,
    left: cols.left.map((n) => ({
      sessionID: n.agent.sessionID,
      parentID: n.agent.parentID,
      tone: agentTone(n.agent.state, n.agent.waitingOn),
      level: n.level,
    })),
    right: cols.right.map((n) => ({
      sessionID: n.agent.sessionID,
      parentID: n.agent.parentID,
      tone: agentTone(n.agent.state, n.agent.waitingOn),
      level: n.level,
    })),
    selectedId: p.selectedId,
  })

  const shapes: CanvasOp[] = []
  if (layout.trunk) {
    shapes.push({ kind: "path", d: layout.trunk, stroke: BOUGH.trunk, strokeWidth: 1.15 })
  }
  for (const branch of layout.branches) {
    const stroke =
      branch.tone === "blocked" ? BOUGH.brassLine : branch.tone === "working" ? BOUGH.steelLine : BOUGH.trunk
    shapes.push({
      kind: "path",
      d: branch.d,
      stroke,
      strokeWidth: branch.tone === "neutral" ? 1.15 : 1.25,
    })
  }
  for (const spine of layout.spines) {
    shapes.push({ kind: "path", d: spine.d, stroke: BOUGH.spine, strokeWidth: 1.15 })
  }
  for (const d of layout.subBranches) {
    shapes.push({ kind: "path", d, stroke: BOUGH.trunk, strokeWidth: 1.1 })
  }
  for (const halo of layout.halos) {
    shapes.push({
      kind: "circle",
      center: [halo.x, halo.y],
      radius: halo.r,
      stroke: BOUGH.selectedHalo,
      strokeWidth: 1.2,
    })
  }

  const overlays: UiNode[] = []

  // Coordinator hub at the crown.
  if (cols.hub) {
    const hub = cols.hub
    const agent = hub.agent
    const hx = layout.hub.x
    const hy = layout.hub.y
    const hr = layout.hub.r
    const hubTone = agentTone(agent.state, agent.waitingOn)
    const pendingLabel = hub.pendingAsks > 0 ? pendingDecisionsLabel(hub.pendingAsks) : ""

    overlays.push(
      ui.box(
        {
          key: "bough-hub",
          pin: { left: hx - hr, top: hy - hr },
          w: hr * 2,
          h: hr * 2,
          radius: hr,
          fill: BOUGH.hubDisc,
          border: BOUGH.hubStroke,
          borderWidth: 1.25,
          align: "center",
          justify: "center",
          cursor: "pointer",
          focusable: true,
          role: "button",
          label: `coordinator, ${stateTitle(agent.state, agent.waitingOn)}`,
          help: tooltipText(nodeHelp(agent, p.snap), pendingLabel ? `${pendingLabel} on the coordinator` : undefined),
          onPress: view.Handler(() => p.onSelect(agent.sessionID)),
        },
        [
          ...(hubTone === "working" && !p.reducedMotion
            ? [
                ui.box(
                  {
                    key: "bough-hub-orbit",
                    pin: { left: 0, top: 0 },
                    w: hr * 2,
                    h: hr * 2,
                    loop: "spin:4.2",
                  },
                  [
                    ui.box({
                      key: "bough-hub-orbit-dot",
                      pin: { left: hr - 2.5, top: -4 },
                      w: 5,
                      h: 5,
                      radius: 2.5,
                      fill: BOUGH.steel,
                    }),
                  ],
                ),
              ]
            : []),
          ui.icon("outline-worktree", { key: "bough-hub-icon", size: 28, color: BOUGH.hubIcon }),
        ],
      ),
    )

    const hubSummary = planSummary(p.snap)
    const hubGoal = agentGoal(agent, p.snap)
    const hubDoing = agentDoing(agent, p.snap)
    const hubPct = agentPercent(agent, p.snap)
    overlays.push(
      ui.col(
        {
          key: "bough-hub-label",
          pin: { left: hx + hr + 14, top: hy - 28 },
          w: Math.max(80, layout.width - (hx + hr + 14) - 18),
          gap: 1,
          cursor: "pointer",
          help: nodeHelp(agent, p.snap),
          onPress: view.Handler(() => p.onSelect(agent.sessionID)),
        },
        [
          ui.row({ key: "bough-hub-role-row", w: "full", align: "center", gap: 5 }, [
            ui.text("coordinator", {
              key: "bough-hub-name",
              size: 11,
              weight: "semibold",
              color: roleColor("coordinator"),
              noWrap: true,
              shrink: true,
            }),
            ui.text(stateTitle(agent.state, agent.waitingOn), {
              key: "bough-hub-state",
              size: 10,
              color: hubTone === "blocked" ? BOUGH.brass : "text-weaker",
              noWrap: true,
              truncate: true,
            }),
          ]),
          ...(hubGoal
            ? [
                ui.text(hubGoal, {
                  key: "bough-hub-goal",
                  size: 12,
                  weight: "semibold",
                  color: "text-strong",
                  noWrap: true,
                  truncate: true,
                }),
              ]
            : []),
          ...(hubDoing
            ? [
                ui.text(hubDoing, {
                  key: "bough-hub-doing",
                  size: 10.5,
                  color: "text-weak",
                  noWrap: true,
                  truncate: true,
                }),
              ]
            : []),
          ...(hubSummary
            ? [
                ui.row({ key: "bough-hub-progress", w: "full", align: "center", gap: 5, mt: 1 }, [
                  ui.progressBar({
                    key: "bough-hub-bar",
                    grow: 1,
                    value: hubPct,
                    max: 100,
                    tone: hubSummary.percent >= 100 ? "success" : "accent",
                    height: 3,
                    label: `Plan progress ${hubPct} percent`,
                  }),
                  ui.text(`${hubPct}%`, {
                    key: "bough-hub-pct",
                    size: 9,
                    color: "text-weak",
                    mono: true,
                    tabular: true,
                    shrink: true,
                  }),
                ]),
              ]
            : []),
        ],
      ),
    )

    if (pendingLabel) {
      const asksHelp = tooltipText(
        `${pendingLabel} on the coordinator`,
        ...p.snap.asks.slice(0, 8).map((a) => a.title),
      )
      const badgeW = Math.max(70, Math.min(210, hx - 46 - 8))
      overlays.push(
        ui.row(
          {
            key: "bough-pending-badge",
            pin: { left: hx - 46 - badgeW, top: hy - 8 },
            w: badgeW,
            align: "center",
            justify: "end",
            gap: 6,
            help: asksHelp,
          },
          [
            ui.text("◆", { key: "bough-pending-diamond", size: 7, color: BOUGH.brass }),
            ui.text(pendingLabel, {
              key: "bough-pending-text",
              size: 11,
              weight: "semibold",
              color: BOUGH.brass,
              noWrap: true,
              truncate: true,
            }),
          ],
        ),
      )
    }

    if (hub.hasChildren) {
      const cx = Math.round(hx - hr * 0.7)
      const cy = Math.round(hy + hr * 0.7)
      const label = hub.collapsed
        ? `Expand ${hub.descendants} hidden agent${hub.descendants === 1 ? "" : "s"}`
        : "Collapse the crew under the coordinator"
      overlays.push(
        collapseChip(view, `hub-${agent.sessionID}`, cx, cy, hub.collapsed, hub.descendants, label, () =>
          p.onToggleCollapse(agent.sessionID),
        ),
      )
    }
  }

  // Beads on the two spines.
  const itemsById = new Map<string, BoughItem>()
  for (const item of [...cols.left, ...cols.right]) itemsById.set(item.agent.sessionID, item)
  const centerX = layout.width / 2
  for (const placed of layout.placements) {
    const item = itemsById.get(placed.sessionID)
    if (!item) continue
    const agent = item.agent
    const tone = agentTone(agent.state, agent.waitingOn)

    overlays.push(renderDisc(view, agent, placed.x, placed.y, placed.r, p))
    overlays.push(renderLabel(view, agent, tone, placed.x, placed.y, placed.side, centerX, p))

    if (item.hasChildren) {
      const cx = Math.round(placed.x - placed.r * 0.7)
      const cy = Math.round(placed.y + placed.r * 0.7)
      const who = agentLabel(agent, p.snap)
      const label = item.collapsed
        ? `Expand ${item.descendants} hidden agent${item.descendants === 1 ? "" : "s"} under ${who}`
        : `Collapse agents under ${who}`
      overlays.push(
        collapseChip(view, agent.sessionID, cx, cy, item.collapsed, item.descendants, label, () =>
          p.onToggleCollapse(agent.sessionID),
        ),
      )
    }
  }

  // Calm empty states in the tree.
  const filtering = p.filter !== "all" || p.query.trim() !== ""
  const hasOtherAgents = p.snap.agents.some((a) => a.sessionID !== hubId)
  let emptyMessage: string | null = null
  if (cols.total === 0) {
    if (filtering) emptyMessage = "No agents match this filter."
    else if (!hasOtherAgents) emptyMessage = "Subagents appear here as they are created"
  }
  if (emptyMessage) {
    overlays.push(
      ui.col(
        {
          key: "bough-empty",
          pin: { left: 0, top: layout.hub.y + 104 },
          w: layout.width,
          align: "center",
        },
        [ui.text(emptyMessage, { key: "bough-empty-text", size: 11, color: "text-weaker", textAlign: "center" })],
      ),
    )
  }

  return ui.col(
    {
      key: "bough-scroll",
      w: "full",
      h: "full",
      grow: 1,
      minH: 0,
      scrollY: true,
      fill: "bg-base",
    },
    [
      ui.col(
        {
          key: "bough-tree",
          w: layout.width,
          h: layout.height,
          shrink: false,
          gap: 0,
        },
        [
          ui.canvas({
            key: "bough-canvas",
            w: layout.width,
            h: layout.height,
            viewBox: [0, 0, layout.width, layout.height],
            shapes,
          }),
          ...overlays,
        ],
      ),
    ],
  )
}
