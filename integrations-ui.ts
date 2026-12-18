import type { RavenIntegration, RavenMcpAction, RavenNotice } from "./rpc"
import { integrationStatus as STATUS, integrationType } from "./presentation"

interface ManagerApi {
  list(): Promise<{ integrations: RavenIntegration[] }>
  action(id: string, action: RavenMcpAction): Promise<{ text: string; authorizationUrl?: string }>
  refresh(id?: string): Promise<unknown>
}

export interface RavenUI {
  show(text: string): void | Promise<void>
  toast(notice: Omit<RavenNotice, "kind">): void
  alert(title: string, message: string): Promise<unknown>
  select(title: string, options: { title: string; value: string; description?: string }[], current?: string): Promise<string | undefined>
  confirm(title: string, message: string, confirm: string, cancel: string): Promise<boolean | undefined>
  clear(): void
  openBrowser(value: string): Promise<boolean>
}

export function createIntegrationManager(ui: RavenUI, api: ManagerApi, signal: AbortSignal) {
  let pending: Promise<void> | undefined
  let showing = false
  const modal = async <T>(show: () => Promise<T>): Promise<T | undefined> => {
    if (signal.aborted) return undefined
    showing = true
    try { return await show() }
    finally { showing = false }
  }
  const alert = (title: string, message: string) => modal(() => ui.alert(title, message))
  const select = (...args: Parameters<RavenUI["select"]>) => modal(() => ui.select(...args))
  const stop = () => {
    if (!showing) return
    showing = false
    ui.clear()
  }
  signal.addEventListener("abort", stop, { once: true })

  async function manageIntegration(id: string) {
    while (!signal.aborted) {
      const server = (await api.list()).integrations.find((item) => item.id === id)
      if (!server || signal.aborted) return false
      const name = server.name
      const options: { title: string; value: RavenMcpAction | "refresh" | "details" | "back"; description?: string }[] = []
      if (server.enabled) {
        if (server.oauth) options.push({
          title: server.status === "authorizing" ? "Continue browser sign-in" : server.authenticated ? "Sign in again" : "Sign in",
          value: "auth", description: "Open the authorization page in your browser",
        })
        options.push({
          title: server.kind === "cli" ? "Check executable availability" : "Refresh connection and tools", value: "refresh",
          description: server.kind === "cli" ? "Filesystem check only; no command is launched" : "Check server health and rediscover tools",
        })
      }
      if (server.oauth && (server.authenticated || server.status === "authorizing" || server.lastError)) {
        options.push({ title: server.status === "authorizing" ? "Cancel sign-in / clear credentials" : "Sign out / clear credentials", value: "logout" })
      }
      options.push(
        { title: server.enabled ? "Disable integration" : "Enable integration", value: server.enabled ? "disable" : "enable", description: "Saved in Raven configuration; takes effect immediately" },
        { title: "Integration details", value: "details", description: integrationType(server) },
        { title: "Back to Raven integrations", value: "back" },
      )
      const action = await select(`${name} · ${STATUS[server.status]}`, options)
      if (action === undefined || signal.aborted) return false
      if (action === "back") return true
      try {
        if (action === "details") {
          await alert(name, [
            `Status: ${STATUS[server.status]}`, `Type: ${integrationType(server)}`,
            server.kind === "mcp" ? `Discovered tools: ${server.toolCount ?? 0}` : "",
            server.executable ? `Executable: ${server.executable}` : "", server.cwd ? `Working directory: ${server.cwd}` : "",
            server.oauth ? `OAuth: ${server.authenticated ? "credentials saved" : "not signed in"}` : "",
            server.description, server.lastError ? `Last error: ${server.lastError}` : "",
            server.kind === "cli"
              ? "Available means the executable and working directory exist. No command was run. App/Editor connectivity and CLI credentials are not checked."
              : "Ready means health/tool discovery succeeded. On-demand connections open when Raven uses the server.",
          ].filter(Boolean).join("\n\n"))
        } else if (action === "refresh") {
          await api.refresh(id)
        } else {
          if (action === "logout") {
            const confirmed = await modal(() => ui.confirm(`Sign out of ${name}?`,
              "Clear Raven's saved OAuth credentials and close cached connections. This does not revoke the provider's grant.",
              "Sign out", "Keep credentials"))
            if (!confirmed || signal.aborted) continue
          }
          if (action !== "auth" && action !== "logout" && action !== "enable" && action !== "disable") return false
          const result = await api.action(id, action)
          if (signal.aborted) return
          if (result.authorizationUrl) {
            const opened = await ui.openBrowser(result.authorizationUrl)
            if (signal.aborted) return false
            await alert(`Sign in to ${name}`, `${opened ? "Browser opened. Approve access there, then return here for the completion notification." : "Could not open your browser automatically. Open the URL below to sign in."}\n\n${result.text}`)
          } else {
            ui.toast({ title: "Raven", message: result.text, variant: "info", duration: 3000 })
            if (action === "enable") await api.refresh(id)
            if (action === "disable") return true
          }
        }
      } catch (error) {
        if (signal.aborted) return
        ui.toast({ title: "Raven", message: String(error), variant: "error", duration: 6000 })
      }
    }
  }

  async function run() {
    let current: string | undefined
    let showDisabled = false
    while (!signal.aborted) {
      const { integrations } = await api.list()
      if (signal.aborted) return
      if (!integrations.length) {
        await alert("Raven integrations", "No integrations configured. Add raven_act.onDemandMcpServers or raven_act.onDemandClis in raven-config.json.")
        return
      }
      const disabled = integrations.filter((item) => !item.enabled).length
      const selected = await select("Raven integrations", [
        ...integrations.filter((item) => showDisabled || item.enabled).map((server) => ({
          title: server.name, value: `integration:${server.id}`,
          description: `${integrationType(server)} · ${STATUS[server.status]}`,
        })),
        { title: "Refresh all integrations", value: "action:refresh", description: "Check MCP connections and CLI executable availability" },
        ...(disabled ? [{ title: `${showDisabled ? "Hide" : "Show"} disabled (${disabled})`, value: "action:disabled" }] : []),
      ], current)
      if (selected === undefined || signal.aborted) return
      current = selected
      if (selected === "action:refresh") await api.refresh()
      else if (selected === "action:disabled") showDisabled = !showDisabled
      else if (!await manageIntegration(selected.slice("integration:".length))) return
    }
  }

  return {
    open() {
      if (pending) return pending
      pending = run().catch((error) => {
        if (!signal.aborted) ui.toast({ title: "Raven", message: `Could not load integrations: ${String(error)}`, variant: "error", duration: 6000 })
      }).finally(() => { pending = undefined })
      return pending
    },
    dispose() { signal.removeEventListener("abort", stop); stop() },
  }
}
