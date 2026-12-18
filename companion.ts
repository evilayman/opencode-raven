import type { z } from "zod"
import type { RavenNotice, RavenRpc } from "./rpc"
import { createIntegrationManager, type RavenUI } from "./integrations-ui"
import { integrationRefreshArguments, integrationRefreshToast, integrationRefreshingToast, integrationRefreshErrorToast } from "./presentation"

type Methods = typeof RavenRpc.methods
export type CompanionRpc = {
  [K in "command" | "refreshIntegrations" | "listIntegrations" | "integrationAction"]:
    (input: z.input<Methods[K]["input"]>) => Promise<z.output<Methods[K]["output"]>>
}

// One companion per active workspace. Direct UI commands use RPC results locally;
// only commands invoked through the server need a notice on the event stream.
export function createCompanion(ui: RavenUI, rpc: CompanionRpc, signal: AbortSignal) {
  const refreshes = new Map<string, Promise<void>>()
  function refresh(input: { id?: string } = {}) {
    const key = input.id?.toLowerCase() ?? "*"
    const pending = refreshes.get(key)
    if (pending || signal.aborted) return pending
    ui.toast(integrationRefreshingToast(input.id))
    const run = rpc.refreshIntegrations(input).then((result) => {
      if (!signal.aborted) ui.toast(integrationRefreshToast(result))
    }).catch((error) => {
      if (!signal.aborted) ui.toast(integrationRefreshErrorToast(error))
    }).finally(() => refreshes.delete(key))
    refreshes.set(key, run)
    return run
  }
  const manager = createIntegrationManager(ui, {
    list: () => rpc.listIntegrations({}),
    action: (id, action) => rpc.integrationAction({ id, action }),
    refresh: async (id) => refresh(id ? { id } : {}),
  }, signal)

  async function run(input = "") {
    if (signal.aborted) return
    try {
      const args = input.replace(/^\s*\/raven(?:\s+|$)/i, "").trim()
      if (["integrations", "mcp"].includes(args.toLowerCase())) return manager.open()
      const request = integrationRefreshArguments(args)
      if (request) return refresh(request)
      const result = await rpc.command({ arguments: args })
      if (!signal.aborted) await ui.show(result.text)
    } catch (error) {
      if (!signal.aborted) ui.toast({ title: "Raven", message: String(error), variant: "error" })
    }
  }

  function notice(data: RavenNotice, sessionID?: string) {
    if (signal.aborted || (data.sessionID && data.sessionID !== sessionID)) return
    // Don't hold up OAuth/refresh events while the user is choosing an action.
    if (data.kind === "integrations") void manager.open()
    else if (data.kind === "command" && data.sessionID) return ui.show(data.message)
    else if (data.kind === "toast") ui.toast(data)
  }
  return { run, notice, refresh, dispose: manager.dispose }
}
