import ui from "@opencode/ui"
import type { ActInput, CrewSnapshot, Need } from "../lib/types.ts"
import { formatElapsed } from "../lib/selectors.ts"
import { tooltipText } from "../theme.ts"

/**
 * "Needs you" — the pinned human-facing card. Only escalations, coordinator
 * permissions/questions and config errors ever appear here; worker asks that
 * wait on the coordinator stay out of this section.
 */

export interface NeedsYouProps {
  snap: CrewSnapshot
  now: number
  act(input: ActInput): void
  openSession(sessionID: string): void
  openConfig?(need: Need): void
}

function needIcon(need: Need): IconName {
  switch (need.kind) {
    case "permission":
      return "lock"
    case "question":
      return "comment"
    case "escalation":
      return "circle-exclamation"
    case "config":
    default:
      return "outline-hexagonal-warning"
  }
}

function needIconColor(need: Need): Color {
  switch (need.kind) {
    case "permission":
    case "config":
      return "status-warning"
    case "question":
    case "escalation":
    default:
      return "status-info"
  }
}

function renderNeed(
  view: View,
  snap: CrewSnapshot,
  need: Need,
  now: number,
  p: NeedsYouProps,
): UiNode {
  const elapsed = formatElapsed(now - need.createdAt)
  const buttons: UiNode[] = []
  const act = (input: ActInput) => p.act(input)
  const allow = () => {
    const target = need.requestID ?? need.escalationID ?? need.askID ?? need.id
    act({
      sessionID: snap.rootID,
      action: "allow_once",
      targetID: target,
      payload: { needID: need.id, sessionID: need.sessionID, agentName: need.agentName },
    })
  }
  const deny = () => {
    const target = need.requestID ?? need.escalationID ?? need.askID ?? need.id
    act({
      sessionID: snap.rootID,
      action: "deny",
      targetID: target,
      payload: { needID: need.id, sessionID: need.sessionID, agentName: need.agentName },
    })
  }
  const answer = (choice: string) => {
    act({
      sessionID: snap.rootID,
      action: "answer_escalation",
      targetID: need.escalationID ?? need.id,
      payload: { needID: need.id, answer: choice },
    })
  }
  const dismiss = () => {
    act({
      sessionID: snap.rootID,
      action: "dismiss",
      targetID: need.escalationID ?? need.id,
      payload: { needID: need.id, sessionID: need.sessionID, agentName: need.agentName },
    })
  }
  const open = () => {
    if (need.kind === "config" && p.openConfig) p.openConfig(need)
    else p.openSession(need.sessionID)
  }

  if (need.kind === "permission") {
    buttons.push(
      ui.button({
        key: `allow-${need.id}`,
        text: "Allow once",
        variant: "primary",
        size: "small",
        onPress: view.Handler(() => allow()),
      }),
      ui.button({
        key: `deny-${need.id}`,
        text: "Deny",
        variant: "neutral",
        size: "small",
        onPress: view.Handler(() => deny()),
      }),
      ui.button({
        key: `open-${need.id}`,
        text: "Open",
        variant: "ghost",
        size: "small",
        onPress: view.Handler(() => open()),
      }),
    )
  } else if (need.kind === "config") {
    buttons.push(
      ui.button({
        key: `openfile-${need.id}`,
        text: "Open file",
        variant: "neutral",
        size: "small",
        onPress: view.Handler(() => open()),
      }),
    )
  } else if (need.kind === "escalation" || need.kind === "question") {
    const options = need.options ?? []
    if (options.length > 0) {
      for (const choice of options.slice(0, 6)) {
        buttons.push(
          ui.button({
            key: `opt-${need.id}-${choice}`,
            text: choice,
            variant: "outline",
            size: "small",
            onPress: view.Handler(() => answer(choice)),
          }),
        )
      }
    } else {
      buttons.push(
        ui.button({
          key: `open-${need.id}`,
          text: "Open",
          variant: "neutral",
          size: "small",
          onPress: view.Handler(() => open()),
        }),
      )
    }
    if (need.kind === "escalation" && need.escalationID) {
      buttons.push(
        ui.button({
          key: `dismiss-${need.id}`,
          text: "Dismiss",
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => dismiss()),
        }),
      )
    }
  }

  return ui.col(
    {
      key: `need-${need.id}`,
      pad: 7,
      radius: 7,
      gap: 4,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      role: "alert",
      label: need.title,
    },
    [
      ui.row({ align: "center", gap: 6 }, [
        ui.icon(needIcon(need), { size: 13, color: needIconColor(need) }),
        ui.badge({ text: need.agentName, variant: "subtle", mono: false }),
        ui.text(need.title, {
          size: 12,
          weight: "medium",
          color: "text-strong",
          grow: 1,
          truncate: true,
          help: tooltipText(need.title, need.detail),
        }),
        ui.text(elapsed, { size: 11, color: "text-weak", mono: true, tabular: true }),
      ]),
      ...(need.detail
        ? [
            ui.text(need.detail, {
              size: 11,
              color: "text-weak",
              mono: true,
              maxLines: 3,
              truncate: true,
              help: need.detail,
            }),
          ]
        : []),
      ...(buttons.length > 0 ? [ui.row({ gap: 5, align: "center", wrap: true }, buttons)] : []),
    ],
  )
}

export function renderNeedsYou(view: View, p: NeedsYouProps): UiNode | null {
  const needs = p.snap.needs
  if (needs.length === 0) return null
  const version = `${p.snap.rootID}:${needs.map((n) => `${n.id}:${n.createdAt}`).join(",")}:${Math.floor(p.now / 1000)}`
  return view.Memo("crew-needs", version, () => {
    const escalated = needs.some((n) => n.kind === "escalation")
    return ui.col(
      {
        key: "crew-needs-card",
        pad: 9,
        radius: 9,
        gap: 6,
        fill: "status-warning-bg",
        border: "status-warning",
        borderWidth: 1,
      },
      [
        ui.row({ align: "center", gap: 6 }, [
          ui.text("⚠ NEEDS YOU", { size: 11, weight: "semibold", color: "status-warning", tracking: 0.4 }),
          ui.text(`(${needs.length})`, { size: 11, color: "status-warning", weight: "medium" }),
          ui.spacer({ grow: 1 }),
          ui.text(escalated ? "escalated by coordinator" : "waiting on you", {
            size: 10,
            color: "text-weak",
          }),
        ]),
        ...needs.map((need) => renderNeed(view, p.snap, need, p.now, p)),
      ],
    )
  })
}
