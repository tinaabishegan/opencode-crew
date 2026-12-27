import { Plugin } from "@opencode/plugin"

/**
 * Crew server half.
 *
 * Everything real (state, observation, tools, roles, skills, RPC) is wired in
 * later tasks; this is the package entry the host loads.
 */
export default Plugin.define({
  id: "crew",
  setup() {
    return () => {}
  },
})
