import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

/**
 * Crew GUI half. Scaffold: a single panel with a static hello line.
 * Real views, commands and RPC wiring arrive in later tasks.
 */
export default plugin.defineWindow((ctx) => {
  ctx.AddPanel({
    id: "mission",
    title: "Crew",
    description: "Crew Mission Control",
    width: 360,
    render: () => ui.text("Crew"),
  })
})
