import ui from "@opencode/ui"
import type { ActInput, CrewSnapshot, Need } from "../lib/types.ts"
import { needAgentLabel, needTitle } from "../lib/plan.ts"
import { tooltipText, BOUGH } from "../theme.ts"

/**
 * "Needs you" — the warm decision card at the top of the Bough rail. Only
 * escalations, coordinator permissions/questions and config errors ever
 * appear here; worker asks that wait on the coordinator stay out of this card.
 * No timers or raw IDs: the title is the decision, buttons are the answer.
 */

export interface NeedsYouProps {
  snap: CrewSnapshot
  act(input: ActInput): void
  openSession(sessionID: string): void
  openConfig?(need: Need): void
}

type WarmButtonKind = "primary" | "quiet" | "plain"

function warmButton(
  view: View,
  key: string,
  text: string,
  kind: WarmButtonKind,
  onPress: () => void,
): UiNode {
  const base = {
    key,
    pad: 6,
    radius: 8,
    cursor: "pointer" as const,
    focusable: true,
    role: "button" as const,
    label: text,
    onPress: view.Handler(onPress),
  }
  if (kind === "primary") {
    return ui.box({ ...base, px: 13, fill: BOUGH.brass, hover: BOUGH.brassSoft }, [
      ui.text(text, { size: 11.5, weight: "semibold", color: BOUGH.brassInk }),
    ])
  }
  if (kind === "quiet") {
    return ui.box({ ...base, px: 13, border: BOUGH.brassQuietBorder, borderWidth: 1, hover: "surface-hover" }, [
      ui.text(text, { size: 11.5, weight: "medium", color: BOUGH.brassQuietText }),
    ])
  }
  return ui.box({ ...base, px: 6, hover: "surface-hover" }, [
    ui.text(text, { size: 11.5, weight: "medium", color: "text-weak" }),
  ])
}

function renderNeed(
  view: View,
  snap: CrewSnapshot,
  need: Need,
  p: NeedsYouProps,
): UiNode {
  const act = (input: ActInput) => p.act(input)
  const target = need.requestID ?? need.escalationID ?? need.askID ?? need.id
  const basePayload = { needID: need.id, sessionID: need.sessionID, agentName: need.agentName }
  const allow = () =>
    act({ sessionID: snap.rootID, action: "allow_once", targetID: target, payload: { ...basePayload } })
  const deny = () => act({ sessionID: snap.rootID, action: "deny", targetID: target, payload: { ...basePayload } })
  const answer = (choice: string) =>
    act({
      sessionID: snap.rootID,
      action: "answer_escalation",
      targetID: need.escalationID ?? need.id,
      payload: { needID: need.id, answer: choice },
    })
  const dismiss = () =>
    act({
      sessionID: snap.rootID,
      action: "dismiss",
      targetID: need.escalationID ?? need.id,
      payload: { ...basePayload },
    })
  const open = () => {
    if (need.kind === "config" && p.openConfig) p.openConfig(need)
    else p.openSession(need.sessionID)
  }
  const canDismiss = need.kind === "escalation" && Boolean(need.escalationID)

  const actions: UiNode[] = []
  if (need.kind === "permission") {
    actions.push(
      warmButton(view, `allow-${need.id}`, "Allow once", "primary", allow),
      warmButton(view, `deny-${need.id}`, "Deny", "quiet", deny),
      warmButton(view, `open-${need.id}`, "Open", "plain", open),
    )
  } else if (need.kind === "config") {
    actions.push(warmButton(view, `openfile-${need.id}`, "Open file", "primary", open))
  } else {
    const options = need.options ?? []
    if (options.length > 0) {
      options.slice(0, 6).forEach((choice, i) => {
        actions.push(
          warmButton(view, `opt-${need.id}-${i}`, choice, i === 0 ? "primary" : "quiet", () => answer(choice)),
        )
      })
    } else {
      actions.push(warmButton(view, `open-${need.id}`, "Open", "quiet", open))
    }
  }

  const monoDetail = need.kind === "permission" || need.kind === "config"
  const who = need.agentName ? needAgentLabel(need, snap) : ""
  const title = needTitle(need, snap)
  return ui.col(
    {
      key: `need-${need.id}`,
      w: "full",
      gap: 0,
      role: "alert",
      label: title,
    },
    [
      ui.row({ key: `need-top-${need.id}`, w: "full", align: "start", gap: 10 }, [
        ui.text("◆", { key: `need-diamond-${need.id}`, size: 8, color: BOUGH.brass, pt: 5, shrink: true }),
        ui.col({ key: `need-body-${need.id}`, grow: 1, minW: 0, gap: 2 }, [
          ui.text(title, {
            key: `need-title-${need.id}`,
            size: 13,
            weight: "semibold",
            color: BOUGH.brassTitle,
            lineHeight: 18,
            wrap: true,
            help: tooltipText(title, need.detail, who ? `from ${who}` : undefined),
          }),
          ...(who
            ? [
                ui.text(who, {
                  key: `need-agent-${need.id}`,
                  size: 11,
                  color: "text-weak",
                  truncate: true,
                }),
              ]
            : []),
        ]),
        ...(canDismiss
          ? [
              ui.iconButton({
                key: `dismiss-${need.id}`,
                icon: "close",
                variant: "ghost",
                size: "small",
                label: "Dismiss",
                help: "Dismiss this request",
                onPress: view.Handler(dismiss),
              }),
            ]
          : []),
      ]),
      ...(need.detail
        ? [
            ui.text(need.detail, {
              key: `need-detail-${need.id}`,
              size: 11,
              color: "text-weak",
              mono: monoDetail,
              lineHeight: 15,
              maxLines: 2,
              truncate: true,
              wrap: true,
              pl: 17,
              mt: 6,
              help: need.detail,
            }),
          ]
        : []),
      ...(actions.length > 0
        ? [ui.row({ key: `need-actions-${need.id}`, align: "center", gap: 8, pl: 17, mt: 12, wrap: true }, actions)]
        : []),
    ],
  )
}

export function renderNeedsYou(view: View, p: NeedsYouProps): UiNode | null {
  const needs = p.snap.needs
  if (needs.length === 0) return null
  const version = [
    p.snap.rootID,
    ...needs.map((n) =>
      [n.id, n.kind, needTitle(n, p.snap), n.detail ?? "", (n.options ?? []).join("|"), needAgentLabel(n, p.snap), n.escalationID ?? ""].join("~"),
    ),
  ].join("|")
  return view.Memo("crew-needs", version, () => {
    const blocks: UiNode[] = []
    needs.forEach((need, i) => {
      if (i > 0) {
        blocks.push(ui.box({ key: `need-rule-${need.id}`, w: "full", h: 1, fill: BOUGH.brassRule, my: 11 }))
      }
      blocks.push(renderNeed(view, p.snap, need, p))
    })
    return ui.col(
      {
        key: "crew-needs-card",
        w: "full",
        pad: 15,
        pl: 16,
        pt: 14,
        pb: 14,
        radius: 13,
        gap: 0,
        fill: BOUGH.brassCardBg,
        border: BOUGH.brassCardBorder,
        borderWidth: 1,
        role: "region",
        label: "Needs you",
      },
      blocks,
    )
  })
}
