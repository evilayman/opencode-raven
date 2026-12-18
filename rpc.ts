import type { Rpc } from "@opencode/plugin/promise/index"
import { z } from "zod"
import { ravenRpcId } from "./presentation"
export * from "./presentation"

export const RavenMcpServerSchema = z.object({
  name: z.string(),
  type: z.enum(["remote", "local"]),
  enabled: z.boolean(),
  status: z.enum(["disabled", "pending", "ready", "connected", "failed", "auth_required", "authorizing"]),
  description: z.string(),
  toolCount: z.number(),
  oauth: z.boolean(),
  authenticated: z.boolean(),
  lastError: z.string().optional(),
})
export type RavenMcpServer = z.infer<typeof RavenMcpServerSchema>
export const RavenMcpActionSchema = z.enum(["auth", "logout", "enable", "disable"])
export type RavenMcpAction = z.infer<typeof RavenMcpActionSchema>

export const RavenIntegrationSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["mcp", "cli"]),
  transport: z.enum(["http", "stdio", "cli"]),
  enabled: z.boolean(),
  status: z.enum(["disabled", "pending", "ready", "connected", "available", "failed", "auth_required", "authorizing"]),
  description: z.string(),
  toolCount: z.number().optional(),
  oauth: z.boolean().optional(),
  authenticated: z.boolean().optional(),
  executable: z.string().optional(),
  cwd: z.string().optional(),
  lastError: z.string().optional(),
})
export type RavenIntegration = z.infer<typeof RavenIntegrationSchema>
export const RavenIntegrationListSchema = z.object({ integrations: z.array(RavenIntegrationSchema) })
const noticeSchema = z.object({
  kind: z.enum(["command", "toast", "integrations"]),
  message: z.string(),
  title: z.string().optional(),
  sessionID: z.string().optional(),
  directory: z.string().optional(),
  startupID: z.string().optional(),
  variant: z.enum(["info", "success", "warning", "error"]).optional(),
  duration: z.number().optional(),
})

// Portable contract shared by the v2 server, terminal companion, and clients.
export const RavenRpc = {
  id: ravenRpcId,
  methods: {
    startupNotices: {
      input: z.object({}),
      output: z.object({ notices: z.array(noticeSchema) }),
    },
    listIntegrations: {
      input: z.object({}),
      output: RavenIntegrationListSchema,
    },
    integrationAction: {
      input: z.object({ id: z.string(), action: RavenMcpActionSchema }),
      output: z.object({ text: z.string(), authorizationUrl: z.string().optional() }),
    },
    refreshIntegrations: {
      input: z.object({ id: z.string().optional() }),
      output: RavenIntegrationListSchema,
    },
    listMcps: {
      input: z.object({}),
      output: z.object({ servers: z.array(RavenMcpServerSchema) }),
    },
    mcpAction: {
      input: z.object({ serverName: z.string(), action: RavenMcpActionSchema }),
      output: z.object({ text: z.string(), authorizationUrl: z.string().optional() }),
    },
    refreshMcps: {
      input: z.object({ serverName: z.string().optional() }),
      output: z.object({ refreshed: z.array(z.string()), failed: z.array(z.string()) }),
    },
    command: {
      input: z.object({ arguments: z.string() }),
      output: z.object({ text: z.string() }),
    },
  },
  events: {
    notice: { schema: noticeSchema },
  },
} as const satisfies Rpc.PortableDefinition

export type RavenNotice = z.infer<typeof noticeSchema>
export default RavenRpc
