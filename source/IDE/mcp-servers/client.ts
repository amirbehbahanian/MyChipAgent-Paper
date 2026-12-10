/**
 * A small stdio MCP client used by the tool tabs' health checks and the
 * headless checks (phase 2 generalised it from the KiCAD client). It spawns a
 * server from a launch recipe, lists its tools, and runs one tool call at a
 * time. The vendor harnesses spawn the same recipes themselves at run time;
 * this client never runs beside them.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { ToolDef } from '../agent/events'
import type { McpLaunchRecipe } from '../agent/session'
import type { McpStatus } from './kicad/types'

export interface McpClientOptions {
  recipe: () => McpLaunchRecipe
  /** One sentence shown when the server's files are missing; null when they are present. */
  missing: () => string | null
  onLog: (line: string) => void
  onStatus: (status: McpStatus) => void
}

export class McpClient {
  private client: Client | null = null
  private transport: StdioClientTransport | null = null
  private tools: ToolDef[] = []
  private queue: Promise<unknown> = Promise.resolve()
  private status: McpStatus

  constructor(
    private opts: McpClientOptions,
    serverPath: string,
  ) {
    this.status = { state: 'stopped', toolCount: 0, serverPath }
  }

  getStatus(): McpStatus {
    return this.status
  }

  getTools(): ToolDef[] {
    return this.tools
  }

  protected setStatus(patch: Partial<McpStatus>) {
    this.status = { ...this.status, ...patch }
    this.opts.onStatus(this.status)
  }

  async connect(): Promise<McpStatus> {
    if (this.client) return this.status
    const missing = this.opts.missing()
    if (missing) {
      this.setStatus({ state: 'error', error: missing })
      return this.status
    }
    this.setStatus({ state: 'starting', error: undefined })

    const recipe = this.opts.recipe()
    const transport = new StdioClientTransport({ command: recipe.command, args: recipe.args, env: recipe.env, cwd: recipe.cwd, stderr: 'pipe' })
    transport.stderr?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) this.opts.onLog(line)
    })
    transport.onclose = () => {
      this.client = null
      this.transport = null
      this.tools = []
      if (this.status.state !== 'error') this.setStatus({ state: 'stopped', toolCount: 0 })
    }
    transport.onerror = (err) => this.setStatus({ state: 'error', error: err.message })

    const client = new Client({ name: 'pallas14-ide', version: '0.0.1' })
    try {
      await client.connect(transport)
      const listed = await client.listTools()
      this.tools = listed.tools.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
      }))
      this.client = client
      this.transport = transport
      this.setStatus({ state: 'ready', toolCount: this.tools.length })
    } catch (err) {
      this.setStatus({ state: 'error', toolCount: 0, error: err instanceof Error ? err.message : String(err) })
      try {
        await transport.close()
      } catch {
        /* already gone */
      }
    }
    return this.status
  }

  async close(): Promise<void> {
    const t = this.transport
    this.client = null
    this.transport = null
    this.tools = []
    if (t) await t.close()
    this.setStatus({ state: 'stopped', toolCount: 0 })
  }

  /** Run one tool. Calls are serialised; the servers behind them are single-threaded. */
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs = 10 * 60 * 1000): Promise<{ content: string; isError: boolean }> {
    const run = async () => {
      const client = this.client
      if (!client) throw new Error('The MCP server is not running.')
      if (signal?.aborted) throw new Error('Stopped.')
      const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: timeoutMs })
      const parts = Array.isArray(result.content) ? result.content : []
      const text = parts
        .map((p) => (p.type === 'text' ? p.text : p.type === 'image' ? `[image ${p.mimeType}]` : JSON.stringify(p)))
        .join('\n')
      const structured = result.structuredContent ? `\n${JSON.stringify(result.structuredContent)}` : ''
      return { content: (text + structured).trim() || '(no output)', isError: Boolean(result.isError) }
    }
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }
}
