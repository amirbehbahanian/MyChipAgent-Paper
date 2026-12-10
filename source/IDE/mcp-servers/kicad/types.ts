/** MCP status shapes shared with the renderer; no Node imports here. */

export type McpState = 'stopped' | 'starting' | 'ready' | 'error'

export interface McpStatus {
  state: McpState
  toolCount: number
  serverPath: string
  error?: string
}
