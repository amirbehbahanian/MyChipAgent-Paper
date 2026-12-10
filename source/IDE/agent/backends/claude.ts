/**
 * The Anthropic backend: the Claude Agent SDK, which runs Claude Code's own
 * harness as a child process. One long-lived streaming query per open
 * conversation; user turns are pushed through a queue so the KiCAD MCP server
 * (and its slow Python backend) is spawned once, not once per message.
 *
 * The harness keeps the conversation in `<homeDir>/projects/...` and
 * continues it with `resume`, so a restart of the app picks up where it left.
 */
import { query, type Options, type PermissionResult, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { EMPTY_USAGE, addUsage, type AgentEvent, type ToolCall, type Usage } from '../events'
import { BackendError, isAgentTool, isElmerTool, isFreecadTool, isKicadTool, isNgspiceTool, isOpenemsTool, stripMcpPrefix, translateError, type AgentBackend, type BackendConfig } from '../session'
import { AsyncQueue } from './queue'

/** Claude Code's own tools, switched off so the agent only has KiCAD. `ToolSearch` stays so the 189 schemas are deferred. */
export const CLAUDE_BUILTIN_TOOLS = [
  'Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS', 'WebSearch', 'WebFetch',
  'Agent', 'Task', 'Skill', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'AskUserQuestion',
  'KillShell', 'BashOutput', 'SlashCommand', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree',
  'CronCreate', 'CronDelete', 'CronList', 'DesignSync', 'ListAgents', 'ListMcpResourcesTool', 'Monitor', 'PushNotification',
  'ReadMcpResourceDirTool', 'ReadMcpResourceTool', 'ReportFindings', 'ScheduleWakeup', 'SendMessage', 'Workflow',
]

const IDLE_CLOSE_MS = 20 * 60 * 1000

interface PendingTurn {
  resolve: () => void
}

export class ClaudeBackend implements AgentBackend {
  readonly provider = 'anthropic' as const
  readonly model: string
  private cfg: BackendConfig
  private q: Query | null = null
  private queue: AsyncQueue<SDKUserMessage> | null = null
  private abort: AbortController | null = null
  private _sessionId: string | null = null
  private resumed = false
  private pending: PendingTurn | null = null
  private stopRequested = false
  private total: Usage = { ...EMPTY_USAGE }
  private totalUsd: number | undefined
  private calls = new Map<string, { name: string; startedAt: number }>()
  private idleTimer: NodeJS.Timeout | null = null
  private pump: Promise<void> | null = null

  constructor(cfg: BackendConfig) {
    this.cfg = cfg
    this.model = cfg.model
  }

  get sessionId() {
    return this._sessionId
  }

  get isBusy() {
    return this.pending !== null
  }

  private emit(ev: AgentEvent) {
    this.cfg.emit(ev)
  }

  private options(resume: string | undefined): Options {
    const { cfg } = this
    const env: Record<string, string | undefined> = {
      ...process.env,
      CLAUDE_CONFIG_DIR: cfg.homeDir,
      CLAUDE_AGENT_SDK_CLIENT_APP: 'pallas14-ide/0.0.1',
      MCP_TIMEOUT: '180000',
      CLAUDE_CODE_MCP_STARTUP_WAIT_MS: '180000',
      // 4 h (0.1.3, was 10 min): the field and thermal tools take their own budget up to 4 h
      // (openems timeout_s max 14400) and refuse a run over it; the call must not be cut first.
      MCP_TOOL_TIMEOUT: '14400000',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_MAX_RETRIES: '2',
    }
    delete env.CLAUDE_CODE_OAUTH_TOKEN
    if (cfg.auth.mode === 'api_key') env.ANTHROPIC_API_KEY = cfg.auth.apiKey
    // Sign-in mode: no key in the environment, so the harness uses the login stored under CLAUDE_CONFIG_DIR.
    else delete env.ANTHROPIC_API_KEY
    const autoApprove = cfg.approval === 'auto'
    return {
      cwd: cfg.workspace,
      resume,
      systemPrompt: cfg.systemPrompt,
      settingSources: [],
      mcpServers: {
        pallas_kicad: { type: 'stdio', command: cfg.mcp.command, args: cfg.mcp.args, env: cfg.mcp.env },
        ...(cfg.ideMcp ? { pallas_ide: { type: 'stdio' as const, command: cfg.ideMcp.command, args: cfg.ideMcp.args, env: cfg.ideMcp.env } } : {}),
        ...(cfg.freecadMcp ? { pallas_freecad: { type: 'stdio' as const, command: cfg.freecadMcp.command, args: cfg.freecadMcp.args, env: cfg.freecadMcp.env } } : {}),
        ...(cfg.ngspiceMcp ? { pallas_ngspice: { type: 'stdio' as const, command: cfg.ngspiceMcp.command, args: cfg.ngspiceMcp.args, env: cfg.ngspiceMcp.env } } : {}),
        ...(cfg.elmerMcp ? { pallas_elmer: { type: 'stdio' as const, command: cfg.elmerMcp.command, args: cfg.elmerMcp.args, env: cfg.elmerMcp.env } } : {}),
        ...(cfg.openemsMcp ? { pallas_openems: { type: 'stdio' as const, command: cfg.openemsMcp.command, args: cfg.openemsMcp.args, env: cfg.openemsMcp.env } } : {}),
      },
      // The IDE's own plan and stage tools never need approval; they only update the window.
      allowedTools: autoApprove ? ['mcp__pallas_kicad__*', 'mcp__pallas_freecad__*', 'mcp__pallas_ngspice__*', 'mcp__pallas_elmer__*', 'mcp__pallas_openems__*', 'mcp__pallas_ide__*'] : ['mcp__pallas_ide__*'],
      disallowedTools: CLAUDE_BUILTIN_TOOLS,
      permissionMode: 'default',
      // In auto mode the wildcard above approves every KiCAD call before the callback; passing it would only earn a warning.
      canUseTool: autoApprove ? undefined : (toolName, input) => this.canUseTool(toolName, input),
      includePartialMessages: true,
      thinking: { type: 'adaptive' },
      effort: cfg.effort,
      model: cfg.model,
      // A full board (schematic, layout, routing, checks, exports) runs well past 60 tool turns; the person has Stop.
      maxTurns: 200,
      abortController: this.abort ?? undefined,
      stderr: (line) => this.emit({ type: 'log', line: `claude: ${String(line).trimEnd()}` }),
      env,
    }
  }

  private async canUseTool(toolName: string, input: Record<string, unknown>): Promise<PermissionResult> {
    if (!isAgentTool(toolName)) return { behavior: 'deny', message: 'Only the KiCAD, FreeCAD, ngspice, Elmer, openEMS and IDE tools are available in this IDE.' }
    const call: ToolCall = { id: `ask-${Date.now()}`, name: stripMcpPrefix(toolName), input }
    this.emit({ type: 'approval_request', call })
    const ok = await this.cfg.askApproval(call)
    return ok ? { behavior: 'allow' } : { behavior: 'deny', message: 'The user declined this tool call.' }
  }

  async start(resumeId?: string): Promise<void> {
    if (this.q) return
    this.queue = new AsyncQueue<SDKUserMessage>()
    this.abort = new AbortController()
    this.resumed = Boolean(resumeId)
    if (resumeId) this._sessionId = resumeId
    this.q = query({ prompt: this.queue, options: this.options(resumeId) })
    this.pump = this.consume(this.q).catch((err) => this.failed(err))
    this.touchIdle()
  }

  private touchIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      if (!this.pending) void this.close()
    }, IDLE_CLOSE_MS)
  }

  async send(text: string): Promise<void> {
    if (this.pending) throw new BackendError('A run is already in progress.', 'request')
    if (!this.q || !this.queue) await this.start(this._sessionId ?? undefined)
    this.stopRequested = false
    this.touchIdle()
    const done = new Promise<void>((resolve) => {
      this.pending = { resolve }
    })
    this.emit({ type: 'run_start', provider: this.provider, model: this.model })
    this.queue!.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null })
    await done
    this.touchIdle()
  }

  async stop(): Promise<void> {
    if (!this.pending || !this.q) return
    this.stopRequested = true
    try {
      await this.q.interrupt()
    } catch {
      /* the turn may already be over */
    }
  }

  async close(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const q = this.q
    this.q = null
    this.queue?.close()
    this.queue = null
    try {
      q?.close()
    } catch {
      /* already closed */
    }
    this.abort?.abort()
    this.abort = null
    if (this.pending) this.endTurn('stopped')
  }

  private endTurn(reason: 'done' | 'stopped' | 'error' | 'max_turns', message?: string) {
    const p = this.pending
    this.pending = null
    this.calls.clear()
    this.emit({ type: 'run_end', reason, message })
    p?.resolve()
  }

  /** The generator died without a result for the open turn. Next send() starts a fresh query with resume. */
  private failed(err: unknown) {
    const e = translateError(err, 'anthropic')
    this.q = null
    this.queue?.close()
    this.queue = null
    if (this.pending) this.endTurn(this.stopRequested ? 'stopped' : 'error', this.stopRequested ? undefined : e.message)
    else this.emit({ type: 'log', line: `claude: session ended: ${e.message}` })
  }

  private async consume(q: Query) {
    for await (const msg of q) this.handle(msg)
    // Clean end of the stream (close() was called). Anything still pending is reported.
    if (this.pending) this.endTurn(this.stopRequested ? 'stopped' : 'error', this.stopRequested ? undefined : 'The agent process ended.')
  }

  private handle(msg: SDKMessage) {
    switch (msg.type) {
      case 'system': {
        if (msg.subtype === 'init') {
          this._sessionId = msg.session_id
          const kicad = msg.tools.filter(isKicadTool)
          const others = msg.tools.filter((t) => !isAgentTool(t) && t !== 'ToolSearch')
          this.emit({
            type: 'session_start',
            provider: this.provider,
            model: this.model,
            conversationId: this.cfg.conversationId,
            sessionId: msg.session_id,
            resumed: this.resumed,
            toolCount: kicad.length,
          })
          if (others.length) this.emit({ type: 'log', line: `claude: built-in tools still present: ${others.join(', ')}` })
          const server = msg.mcp_servers.find((s) => s.name === 'pallas_kicad')
          const ide = msg.mcp_servers.find((s) => s.name === 'pallas_ide')
          const freecad = msg.mcp_servers.find((s) => s.name === 'pallas_freecad')
          const freecadTools = msg.tools.filter(isFreecadTool).length
          const ngspice = msg.mcp_servers.find((s) => s.name === 'pallas_ngspice')
          const ngspiceTools = msg.tools.filter(isNgspiceTool).length
          const elmer = msg.mcp_servers.find((s) => s.name === 'pallas_elmer')
          const elmerTools = msg.tools.filter(isElmerTool).length
          const openems = msg.mcp_servers.find((s) => s.name === 'pallas_openems')
          const openemsTools = msg.tools.filter(isOpenemsTool).length
          this.emit({ type: 'log', line: `claude: KiCAD MCP ${server?.status ?? 'missing'}, ${kicad.length} tools; FreeCAD MCP ${freecad ? `${freecad.status}, ${freecadTools} tools` : 'not configured'}; ngspice MCP ${ngspice ? `${ngspice.status}, ${ngspiceTools} tools` : 'not configured'}; Elmer MCP ${elmer ? `${elmer.status}, ${elmerTools} tools` : 'not configured'}; openEMS MCP ${openems ? `${openems.status}, ${openemsTools} tools` : 'not configured'}; IDE MCP ${ide?.status ?? 'not configured'}; Claude Code ${msg.claude_code_version}` })
          if (server?.status === 'failed') {
            this.emit({ type: 'log', line: 'claude: the KiCAD MCP server failed to connect' })
          }
          if (freecad?.status === 'failed') {
            this.emit({ type: 'log', line: 'claude: the FreeCAD MCP server failed to connect' })
          }
          if (ngspice?.status === 'failed') {
            this.emit({ type: 'log', line: 'claude: the ngspice MCP server failed to connect' })
          }
          if (elmer?.status === 'failed') {
            this.emit({ type: 'log', line: 'claude: the Elmer MCP server failed to connect' })
          }
          if (openems?.status === 'failed') {
            this.emit({ type: 'log', line: 'claude: the openEMS MCP server failed to connect' })
          }
        } else if (msg.subtype === 'compact_boundary') {
          this.emit({ type: 'compacted' })
        }
        return
      }
      case 'stream_event': {
        if (msg.parent_tool_use_id) return
        const ev = msg.event as { type: string; delta?: { type: string; text?: string; thinking?: string } }
        if (ev.type === 'content_block_delta' && ev.delta) {
          if (ev.delta.type === 'text_delta' && ev.delta.text) this.emit({ type: 'text_delta', text: ev.delta.text })
          else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) this.emit({ type: 'thinking_delta', text: ev.delta.thinking })
        }
        return
      }
      case 'assistant': {
        if (msg.parent_tool_use_id) return
        for (const block of msg.message.content) {
          if (block.type === 'tool_use') {
            // The harness's own tool search is plumbing, not work: it goes to the Output panel, not the conversation.
            if (block.name === 'ToolSearch') {
              this.emit({ type: 'log', line: `claude: searched the tool list for ${JSON.stringify((block.input as { query?: unknown })?.query ?? '')}` })
              continue
            }
            const name = stripMcpPrefix(block.name)
            this.calls.set(block.id, { name, startedAt: Date.now() })
            this.emit({ type: 'tool_call', call: { id: block.id, name, input: (block.input ?? {}) as Record<string, unknown> } })
          }
        }
        return
      }
      case 'user': {
        const content = msg.message.content
        if (!Array.isArray(content)) return
        for (const block of content) {
          if (block.type !== 'tool_result') continue
          const started = this.calls.get(block.tool_use_id)
          if (!started) continue
          this.calls.delete(block.tool_use_id)
          this.emit({
            type: 'tool_result',
            result: { id: block.tool_use_id, name: started.name, content: resultText(block.content), isError: Boolean(block.is_error) },
            ms: Date.now() - started.startedAt,
          })
        }
        return
      }
      case 'result': {
        const r = msg as SDKMessage & {
          subtype: string
          usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
          total_cost_usd?: number
          errors?: string[]
          result?: string
          stop_reason?: string
          /** Set when the turn failed inside the harness (for example a 401) even though the subtype reads success. */
          is_error?: boolean
        }
        const turn: Usage | undefined = r.usage
          ? {
              inputTokens: r.usage.input_tokens ?? 0,
              outputTokens: r.usage.output_tokens ?? 0,
              cacheRead: r.usage.cache_read_input_tokens ?? 0,
              cacheWrite: r.usage.cache_creation_input_tokens ?? 0,
            }
          : undefined
        if (turn) this.total = addUsage(this.total, turn)
        if (typeof r.total_cost_usd === 'number') this.totalUsd = r.total_cost_usd
        this.emit({ type: 'cost', turn, total: this.total, totalUsd: this.totalUsd })
        if (r.subtype === 'success' && r.is_error) {
          this.endTurn(this.stopRequested ? 'stopped' : 'error', this.stopRequested ? undefined : translateError(new Error(r.result || 'The run failed.'), 'anthropic').message)
        } else if (r.subtype === 'success') {
          this.endTurn('done', r.stop_reason === 'refusal' ? 'The model declined to continue.' : undefined)
        } else if (r.subtype === 'error_max_turns') {
          this.endTurn('max_turns', 'Stopped after the turn limit without the model finishing.')
        } else if (this.stopRequested) {
          this.endTurn('stopped')
        } else {
          const raw = r.errors?.join(' ') || r.result || r.subtype
          this.endTurn('error', translateError(new Error(raw), 'anthropic').message)
        }
        return
      }
      default:
        return
    }
  }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((p: { type?: string; text?: string }) => (p.type === 'text' ? p.text ?? '' : p.type === 'image' ? '[image]' : JSON.stringify(p)))
      .join('\n')
  }
  return content === undefined || content === null ? '(no output)' : JSON.stringify(content)
}
