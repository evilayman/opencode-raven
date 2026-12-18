import { createCompanion, type CompanionRpc } from "../companion"
import type { RavenNotice, RavenRpc } from "../rpc"
import { ravenRpcId } from "../presentation"
import type { z } from "zod"

// These are provided by Desktop's JavaScript runtime, not the Node plugin SDK.
const plugin: PluginLibrary = require("@opencode/plugin")
const ui: UiLibrary = require("@opencode/ui")
const eventType = `rpc.${ravenRpcId}.notice`
type Methods = typeof RavenRpc.methods
type Method = keyof CompanionRpc | "startupNotices"

function client(server: ServerService, directory: string, signal: AbortSignal) {
  async function call<K extends Method>(method: K, input: z.input<Methods[K]["input"]>): Promise<z.output<Methods[K]["output"]>> {
    if (signal.aborted) throw new Error("Workspace closed")
    const result = await server.RpcAsync(ravenRpcId, method, input, { server: "local", directory, timeout: 120 })
    if (signal.aborted) throw new Error("Workspace closed")
    if (!result.ok) {
      if (result.status === 404) throw new Error("Raven RPC not found. Check the global Raven plugin installation.")
      throw new Error(result.error || `Raven request failed (HTTP ${result.status})`)
    }
    const output = result.json?.output ?? result.json?.data?.output
    if (!output || typeof output !== "object") throw new Error("MalformedResponse: Raven returned no result")
    return output
  }
  const rpc: CompanionRpc = {
    command: (input) => call("command", input),
    listIntegrations: (input) => call("listIntegrations", input),
    integrationAction: (input) => call("integrationAction", input),
    refreshIntegrations: (input) => call("refreshIntegrations", input),
  }
  return { rpc, startup: () => call("startupNotices", {}) }
}

module.exports = plugin.defineWindow((ctx) => {
  const { Server, Sessions, Tabs, Dialog, Toast, Notifications, System, App } = ctx.services
  let focused = true
  ctx.FocusChanged.Connect((value) => { focused = value })
  App.VisibilityChanged.Connect((visible) => { if (!visible) focused = false })

  ctx.AddDialog({
    id: "result", title: "Raven", size: "large",
    render: (_view, props) => ui.col({ h: "full" }, [
      ui.dialogHeader({ title: "Raven" }),
      ui.col({ grow: 1, minH: 0, scrollY: true, px: 20, pb: 20 }, [
        ui.text(props.data?.text ?? "", { mono: true, selectable: true, wrap: true, lineHeight: 20 }),
      ]),
    ]),
  })

  function toast({ title = "Raven", message, variant, duration, sessionID }: Omit<RavenNotice, "kind">) {
    // Notify can itself fall back to an in-app toast. Use just one delivery path.
    if (!focused && (variant === "error" || variant === "warning" || title !== "Raven")) {
      Notifications.Notify({
        title, body: message, variant: variant === "error" || variant === "warning" ? "error" : "default",
        server: "local", sessionId: sessionID, id: `${title}:${message}:${Math.floor(System.Now() / 5000)}`,
      })
      return
    }
    Toast.Show({
      title, description: message, duration: (duration ?? 5000) / 1000,
      variant: variant === "success" || variant === "error" ? variant : "default",
    })
  }

  const checked = new Set<string>()
  ctx.BindHotState(() => [...checked], (prior) => {
    if (Array.isArray(prior)) for (const directory of prior) checked.add(directory)
  })
  function workspace(directory: string) {
    const controller = new AbortController()
    const { signal } = controller
    const { rpc, startup } = client(Server, directory, signal)
    const companion = createCompanion({
      show: (text) => Dialog.Open("result", { text }),
      toast,
      alert: (title, body) => Dialog.AlertAsync({ title, body }),
      select: async (title, choices, value) => (await Dialog.SelectAsync({
        title, value, placeholder: "Filter…",
        options: choices.map(({ title: label, value, description }) => ({ label, value, description })),
      })) ?? undefined,
      confirm: (title, body, confirmLabel, cancelLabel) => Dialog.ConfirmAsync({
        title, body, confirmLabel, cancelLabel, destructive: true,
      }),
      clear: () => Dialog.Close(),
      async openBrowser(url) {
        // Only an explicit sign-in action reaches this point. No shell or process capability.
        if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:[/?#]|$)/i.test(url)
          && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(url)) return false
        try { System.OpenExternal(url); return true } catch { return false }
      },
    }, rpc, signal)

    // Live events can arrive on either side of the startup snapshot.
    const received = new Set<string>()
    function notice(data: RavenNotice) {
      if (data.startupID) {
        if (received.has(data.startupID)) return
        received.add(data.startupID)
      }
      return companion.notice(data, Sessions.Routed()?.id)
    }
    // Commands issued during cold activation wait for the read-only probe, not
    // the potentially long integration check. Never retry a command or action.
    let ready: Promise<boolean> | undefined
    async function activate() {
      if (checked.has(directory)) return true
      const delays = [0.4, 1, 2, 4]
      for (let attempt = 0; !signal.aborted; attempt++) {
        try {
          const { notices } = await startup()
          for (const data of notices) notice(data)
          void companion.refresh()?.then(() => {
            if (!signal.aborted) checked.add(directory)
          })
          return true
        } catch (error) {
          if (signal.aborted) return false
          if (attempt === delays.length) {
            toast({ title: "Raven startup", message: String(error), variant: "error" })
            ready = undefined
            return false
          }
          await task.wait(delays[attempt])
        }
      }
      return false
    }
    const start = () => ready ??= activate()
    return {
      directory, start, notice,
      async run(input?: string) {
        if (await start()) await companion.run(input)
      },
      close() {
        controller.abort()
        companion.dispose()
        if (Dialog.IsOpen("result")) Dialog.Close()
      },
    }
  }

  let current: ReturnType<typeof workspace> | undefined
  function attach() {
    const session = Sessions.Routed()
    const tab = session ? undefined : Tabs.List().find((item) => item.active)
    const directory = (session?.serverId ?? tab?.server) === "local" ? session?.directory ?? tab?.directory : undefined
    if (current?.directory === directory) return current
    current?.close()
    current = directory ? workspace(directory) : undefined
    if (current) task.defer(current.start)
    return current
  }
  function run(input?: string) {
    const active = attach()
    if (active) return active.run(input)
    Toast.Info("Raven", "Open a project on the local OpenCode server to use Raven.")
  }

  ctx.AddCommand({
    id: "raven", title: "Raven", description: "Manage integrations, routing, models, and status",
    slash: { name: "raven", arguments: true }, run,
  })
  ctx.AddCommand({
    id: "raven-integrations", title: "Raven integrations", description: "Manage Raven's MCP and CLI integrations",
    slash: { name: "raven-integrations" }, run: () => run("integrations"),
  })
  Server.OnEvent(eventType, { server: "local" }).Connect((event) => {
    if (event.type !== eventType || event.serverId !== "local" || !current) return
    const data = event.data?.kind ? event.data : event.data?.data
    if (typeof data?.message !== "string" || (data.directory ?? event.directory) !== current.directory) return
    current.notice(data)
  })
  Tabs.Changed.Connect(attach)
  Sessions.RoutedChanged.Connect(attach)
  Server.Connected.Connect((up) => { if (up) void attach()?.start() })
  ctx.Disposing.Connect(() => current?.close())
  attach()
})
