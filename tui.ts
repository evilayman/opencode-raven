import type { Plugin } from "@opencode/plugin/tui"
import { RavenRpc } from "./rpc"
import { createCompanion } from "./companion"

// Run the platform opener on the TUI's machine, not the background server.
// Never interpolate an authorization URL into a shell command.
async function openBrowser(value: string, signal: AbortSignal): Promise<boolean> {
  try {
    const url = new URL(value)
    if (url.username || url.password || (url.protocol !== "https:"
      && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) return false
    const { execFile } = await import("node:child_process")
    const windows = process.platform === "win32"
    const command = windows ? "powershell.exe" : process.platform === "darwin" ? "open" : "xdg-open"
    const args = windows
      ? ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:OPENCODE_RAVEN_AUTH_URL"]
      : [url.href]
    return await new Promise<boolean>((resolve) => {
      execFile(command, args, {
        windowsHide: true, timeout: 10_000, signal,
        ...(windows ? { env: { ...process.env, OPENCODE_RAVEN_AUTH_URL: url.href } } : {}),
      }, (error) => resolve(!error))
    })
  } catch { return false }
}

export default {
  id: "opencode-raven.tui",
  setup(ctx) {
    const rpc = ctx.client.rpc(RavenRpc)
    const controller = new AbortController()
    const location = ctx.location ?? ctx.data.location.default()
    const options = { location, signal: controller.signal }
    const show = async (text: string) => {
      // Load the host's OpenTUI peer only when the terminal needs it.
      const { BoxRenderable, TextRenderable, ScrollBoxRenderable, RGBA } = await import("@opentui/core")
      ctx.ui.dialog.show(() => {
        const theme = ctx.theme.surface("dialog")
        const color = theme.background.base
        const backgroundColor = RGBA.fromValues(color.r, color.g, color.b, 1)
        const height = () => Math.max(1, Math.min(32, ctx.renderer.height - 4))
        const box = new BoxRenderable(ctx.renderer, {
          width: "100%", height: height(), flexDirection: "column",
          paddingX: 2, paddingY: 1, gap: 1, backgroundColor, overflow: "hidden",
        })
        box.add(new TextRenderable(ctx.renderer, {
          content: "Raven", fg: theme.text.base, flexShrink: 0,
        }))
        const scroll = new ScrollBoxRenderable(ctx.renderer, {
          flexGrow: 1, minHeight: 1, scrollX: false, scrollY: true,
          contentOptions: { paddingRight: 1 },
        })
        scroll.add(new TextRenderable(ctx.renderer, {
          content: text, fg: theme.text.base, width: "100%", wrapMode: "word", flexShrink: 0,
        }))
        box.add(scroll)
        box.add(new TextRenderable(ctx.renderer, {
          content: "↑/↓ PgUp/PgDn wheel · esc close",
          fg: theme.text.muted, flexShrink: 0, wrapMode: "word",
        }))
        const resize = () => { box.height = height() }
        ctx.renderer.on("resize", resize)
        box.once("destroyed", () => ctx.renderer.off("resize", resize))
        scroll.focus()
        return box
      })
      ctx.ui.dialog.set({ size: "large", centered: true })
    }
    const companion = createCompanion({
      show,
      toast: (notice) => ctx.ui.toast.show(notice),
      alert: (title, message) => ctx.ui.dialog.alert({ title, message }),
      select: (title, choices, current) => ctx.ui.dialog.select({ title, options: choices, current }),
      confirm: (title, message, confirm, cancel) => ctx.ui.dialog.confirm({ title, message, label: { confirm, cancel } }),
      clear: () => ctx.ui.dialog.clear(),
      openBrowser: (url) => openBrowser(url, controller.signal),
    }, {
      command: (input) => rpc.command(input, { location }),
      listIntegrations: (input) => rpc.listIntegrations(input, options),
      integrationAction: (input) => rpc.integrationAction(input, options),
      refreshIntegrations: (input) => rpc.refreshIntegrations(input, options),
    }, controller.signal)
    const unsubscribe = rpc.events.on("notice", async (event) => {
      if (event.location?.directory !== location.directory) return
      const route = event.data.sessionID ? ctx.ui.router.current() : undefined
      await companion.notice(event.data, route?.type === "session" ? route.sessionID : undefined)
    })
    // Plugin activation can repeat during a single TUI's lifetime. Memory state
    // survives those reloads, but resets on a real TUI restart (unlike disk state).
    const [startup, updateStartup] = ctx.storage.memory("integration-startup-refresh", {
      initial: { directories: [] as string[] },
    })
    if (!startup.directories.includes(location.directory)) {
      updateStartup((state) => { state.directories.push(location.directory) })
      void companion.refresh()
    }
    ctx.keymap.layer(() => ({ commands: [{
      id: "raven", title: "Raven", description: "Manage Raven integrations, routing, models, and status",
      slash: { name: "raven", arguments: true },
      run: companion.run,
    }, {
      id: "raven-integrations", title: "Raven integrations", description: "Manage Raven's MCP and CLI integrations",
      palette: true, slash: { name: "raven-integrations" }, run: () => companion.run("integrations"),
    }] }))
    return () => {
      controller.abort()
      companion.dispose()
      unsubscribe()
    }
  },
} satisfies Plugin.Definition
