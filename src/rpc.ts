import { Rpc } from "@opencode/plugin/rpc"

/**
 * Crew RPC definition, served by the server half and called by the GUI via
 * `Server.RpcAsync("crew", …)`. Methods and events are added in Task 6.
 */
export const CrewRpc = Rpc.define({
  id: "crew",
  methods: {},
  events: {},
})
