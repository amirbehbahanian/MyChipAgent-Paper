/**
 * The KiCAD MCP client. Spawns `mcps/KiCAD-MCP-Server` over stdio, lists its
 * tools, and runs one tool call at a time (the server's Python backend is
 * single-threaded, so calls are serialised here rather than raced).
 *
 * Phase 0 reuses the server as-is. This file points at the built server in
 * the repo; a packaged app decides later whether to copy or reference it
 * (plan §7).
 */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { ToolDef } from '../../agent/events'
import type { McpLaunchRecipe } from '../../agent/session'
import type { KicadInstall } from '../../installers/kicad'
import type { McpStatus } from './types'

export type { McpState, McpStatus } from './types'

export interface KicadMcpOptions {
  /** Path to the server's `dist/index.js`. */
  serverEntry: string
  /** The KiCAD install the installer found, so the server uses the same one. */
  install: KicadInstall | null
  /** The node binary to run the server with. Electron itself works with ELECTRON_RUN_AS_NODE. */
  nodeCommand: string
  nodeIsElectron: boolean
  onLog: (line: string) => void
  onStatus: (status: McpStatus) => void
}

/**
 * The built server the IDE carries: <resources>/resources/kicad-mcp/dist/index.js,
 * produced from the subtree by scripts/bundle-kicad-mcp.mjs (phase 1). The
 * person's machine never builds it; Electron's own Node runs it. `resources`
 * comes from installers/platform.ts: the IDE folder in development, the
 * unpacked resources folder in a packaged app.
 */
export function defaultServerEntry(resources: string): string {
  return resolve(resources, 'resources', 'kicad-mcp', 'dist', 'index.js')
}

/** One sentence for a missing bundle, for the KiCAD tab and the composer. */
export function missingServerMessage(serverEntry: string): string {
  return `The IDE's copy of the KiCAD MCP server is missing (expected ${serverEntry}). Run "npm run build" in IDE/ to produce it, or reinstall the IDE.`
}

/**
 * How to launch the server: the one recipe shared by this client (the KiCAD
 * tab's health probe) and by both agent backends, which hand it to their SDK
 * so the harness spawns the server itself.
 */
export function kicadLaunchRecipe(opts: Pick<KicadMcpOptions, 'serverEntry' | 'install' | 'nodeCommand' | 'nodeIsElectron'>): McpLaunchRecipe {
  const { serverEntry, install, nodeCommand, nodeIsElectron } = opts
  const env: Record<string, string> = { ...getDefaultEnvironment(), NODE_ENV: 'production', LOG_LEVEL: 'info' }
  if (nodeIsElectron) env.ELECTRON_RUN_AS_NODE = '1'
  if (install?.pythonExe) env.KICAD_PYTHON = install.pythonExe
  if (install?.sitePackages) env.PYTHONPATH = install.sitePackages
  if (install?.cliPath) env.PATH = `${dirname(install.cliPath)}${process.platform === 'win32' ? ';' : ':'}${env.PATH ?? ''}`
  return { name: 'pallas_kicad', command: nodeCommand, args: [serverEntry], env, cwd: dirname(dirname(serverEntry)) }
}

export class KicadMcp {
  private client: Client | null = null
  private transport: StdioClientTransport | null = null
  private tools: ToolDef[] = []
  private routed: Set<string> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private status: McpStatus

  constructor(private opts: KicadMcpOptions) {
    this.status = { state: 'stopped', toolCount: 0, serverPath: opts.serverEntry }
  }

  getStatus(): McpStatus {
    return this.status
  }

  /** The install the probe found. Takes effect on the next connect. */
  setInstall(install: KicadInstall | null) {
    this.opts = { ...this.opts, install }
  }

  getTools(): ToolDef[] {
    return this.tools
  }

  private setStatus(patch: Partial<McpStatus>) {
    this.status = { ...this.status, ...patch }
    this.opts.onStatus(this.status)
  }

  async connect(): Promise<McpStatus> {
    if (this.client) return this.status
    const { serverEntry, install, nodeCommand, nodeIsElectron } = this.opts
    if (!existsSync(serverEntry)) {
      this.setStatus({ state: 'error', error: missingServerMessage(serverEntry) })
      return this.status
    }
    this.setStatus({ state: 'starting', error: undefined })

    const recipe = kicadLaunchRecipe({ serverEntry, install, nodeCommand, nodeIsElectron })
    const transport = new StdioClientTransport({
      command: recipe.command,
      args: recipe.args,
      env: recipe.env,
      cwd: recipe.cwd,
      stderr: 'pipe',
    })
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

  /** Run one tool. Calls are serialised because the Python backend is. */
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ content: string; isError: boolean }> {
    const run = async () => {
      const client = this.client
      if (!client) throw new Error('The KiCAD MCP server is not running.')
      if (signal?.aborted) throw new Error('Stopped.')
      const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 10 * 60 * 1000 })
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

  /**
   * Names of tools the server files under a category, as the provider-cap
   * fallback in agent/tools.ts needs them. Fetched once, from the server's
   * own discovery tools, so this file does not import the subtree's registry.
   */
  async routedToolNames(): Promise<Set<string>> {
    if (this.routed) return this.routed
    const names = new Set<string>()
    try {
      const cats = JSON.parse((await this.callTool('list_tool_categories', {})).content) as {
        categories?: { name: string }[]
      }
      for (const c of cats.categories ?? []) {
        const r = JSON.parse((await this.callTool('get_category_tools', { category: c.name })).content) as {
          tools?: { name: string }[]
        }
        for (const t of r.tools ?? []) names.add(t.name)
      }
    } catch (err) {
      this.opts.onLog(`could not read tool categories: ${err instanceof Error ? err.message : String(err)}`)
    }
    this.routed = names
    return names
  }
}
