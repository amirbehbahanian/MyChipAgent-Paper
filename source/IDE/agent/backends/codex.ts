/**
 * The OpenAI backend: the Codex SDK, which runs the Codex CLI as a child
 * process, one `codex exec` per user turn. One thread per conversation; the
 * thread lives in `<homeDir>/sessions` and is continued with `resumeThread`.
 *
 * Codex reads its configuration from `$CODEX_HOME/config.toml`. The app owns
 * that folder, so the file is rewritten before each start with the KiCAD MCP
 * server, the system prompt and the timeouts. Long values therefore never go
 * on the command line, which Windows caps.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Codex, type Thread, type ThreadEvent, type ThreadItem, type ThreadOptions } from '@openai/codex-sdk'
import { EMPTY_USAGE, addUsage, type AgentEvent, type Usage } from '../events'
import { BackendError, translateError, type AgentBackend, type BackendConfig } from '../session'

/** TOML basic strings: JSON string escaping is a valid subset. */
const s = (v: string) => JSON.stringify(v)

export function codexConfigToml(cfg: BackendConfig): string {
  const lines = [
    `model = ${s(cfg.model)}`,
    `model_reasoning_effort = ${s(cfg.effort ?? 'medium')}`,
    `approval_policy = "never"`,
    `sandbox_mode = "workspace-write"`,
    `project_doc_max_bytes = 0`,
    `developer_instructions = ${s(cfg.systemPrompt)}`,
    ``,
    `[history]`,
    `persistence = "save-all"`,
    ``,
    `[sandbox_workspace_write]`,
    `writable_roots = [${[cfg.mcp.cwd, ...(cfg.ideMcp ? [cfg.ideMcp.cwd] : []), ...(cfg.freecadMcp ? [cfg.freecadMcp.cwd] : []), ...(cfg.ngspiceMcp ? [cfg.ngspiceMcp.cwd] : []), ...(cfg.elmerMcp ? [cfg.elmerMcp.cwd] : []), ...(cfg.openemsMcp ? [cfg.openemsMcp.cwd] : [])].map(s).join(', ')}]`,
    ``,
    `[mcp_servers.pallas_kicad]`,
    `command = ${s(cfg.mcp.command)}`,
    `args = [${cfg.mcp.args.map(s).join(', ')}]`,
    `cwd = ${s(cfg.mcp.cwd)}`,
    // Required: otherwise Codex gives the server a one second grace period and
    // builds the tool list without it. KiCAD's Python backend needs longer.
    `required = true`,
    `startup_timeout_sec = 180`,
    `tool_timeout_sec = 600`,
    `default_tools_approval_mode = "approve"`,
    ``,
    `[mcp_servers.pallas_kicad.env]`,
    ...Object.entries(cfg.mcp.env).map(([k, v]) => `${k} = ${s(v)}`),
    ``,
  ]
  if (cfg.ideMcp) {
    // The IDE's own plan and stage tools, required like the KiCAD server so Codex waits for it.
    lines.push(
      `[mcp_servers.pallas_ide]`,
      `command = ${s(cfg.ideMcp.command)}`,
      `args = [${cfg.ideMcp.args.map(s).join(', ')}]`,
      `cwd = ${s(cfg.ideMcp.cwd)}`,
      `required = true`,
      `startup_timeout_sec = 60`,
      `tool_timeout_sec = 30`,
      `default_tools_approval_mode = "approve"`,
      ``,
      `[mcp_servers.pallas_ide.env]`,
      ...Object.entries(cfg.ideMcp.env).map(([k, v]) => `${k} = ${s(v)}`),
      ``,
    )
  }
  if (cfg.freecadMcp) {
    // The FreeCAD server (phase 2), required like the others so Codex waits for it; its first
    // call reaches a FreeCAD window the IDE started, so the timeouts match the KiCAD server's.
    lines.push(
      `[mcp_servers.pallas_freecad]`,
      `command = ${s(cfg.freecadMcp.command)}`,
      `args = [${cfg.freecadMcp.args.map(s).join(', ')}]`,
      `cwd = ${s(cfg.freecadMcp.cwd)}`,
      `required = true`,
      `startup_timeout_sec = 180`,
      `tool_timeout_sec = 600`,
      `default_tools_approval_mode = "approve"`,
      ``,
      `[mcp_servers.pallas_freecad.env]`,
      ...Object.entries(cfg.freecadMcp.env).map(([k, v]) => `${k} = ${s(v)}`),
      ``,
    )
  }
  if (cfg.ngspiceMcp) {
    // The IDE's ngspice server (phase 3): Node, starts in a second; a long transient can run minutes.
    lines.push(
      `[mcp_servers.pallas_ngspice]`,
      `command = ${s(cfg.ngspiceMcp.command)}`,
      `args = [${cfg.ngspiceMcp.args.map(s).join(', ')}]`,
      `cwd = ${s(cfg.ngspiceMcp.cwd)}`,
      `required = true`,
      `startup_timeout_sec = 60`,
      `tool_timeout_sec = 3700`,
      `default_tools_approval_mode = "approve"`,
      ``,
      `[mcp_servers.pallas_ngspice.env]`,
      ...Object.entries(cfg.ngspiceMcp.env).map(([k, v]) => `${k} = ${s(v)}`),
      ``,
    )
  }
  if (cfg.elmerMcp) {
    // The IDE's Elmer server (phase 4): Node, starts in a second; a fine mesh can solve for minutes.
    lines.push(
      `[mcp_servers.pallas_elmer]`,
      `command = ${s(cfg.elmerMcp.command)}`,
      `args = [${cfg.elmerMcp.args.map(s).join(', ')}]`,
      `cwd = ${s(cfg.elmerMcp.cwd)}`,
      `required = true`,
      `startup_timeout_sec = 60`,
      `tool_timeout_sec = 3700`,
      `default_tools_approval_mode = "approve"`,
      ``,
      `[mcp_servers.pallas_elmer.env]`,
      ...Object.entries(cfg.elmerMcp.env).map(([k, v]) => `${k} = ${s(v)}`),
      ``,
    )
  }
  if (cfg.openemsMcp) {
    // The IDE's openEMS server (phase 5): Node, starts in a second; a field solve runs seconds to minutes.
    lines.push(
      `[mcp_servers.pallas_openems]`,
      `command = ${s(cfg.openemsMcp.command)}`,
      `args = [${cfg.openemsMcp.args.map(s).join(', ')}]`,
      `cwd = ${s(cfg.openemsMcp.cwd)}`,
      `required = true`,
      `startup_timeout_sec = 60`,
      `tool_timeout_sec = 7300`,
      `default_tools_approval_mode = "approve"`,
      ``,
      `[mcp_servers.pallas_openems.env]`,
      ...Object.entries(cfg.openemsMcp.env).map(([k, v]) => `${k} = ${s(v)}`),
      ``,
    )
  }
  return lines.join('\n')
}

export class CodexBackend implements AgentBackend {
  readonly provider = 'openai' as const
  readonly model: string
  private cfg: BackendConfig
  private codex: Codex | null = null
  private thread: Thread | null = null
  private _sessionId: string | null = null
  private resumed = false
  private announced = false
  private busy = false
  private abort: AbortController | null = null
  private total: Usage = { ...EMPTY_USAGE }

  constructor(cfg: BackendConfig) {
    this.cfg = cfg
    this.model = cfg.model
  }

  get sessionId() {
    return this._sessionId
  }

  get isBusy() {
    return this.busy
  }

  private emit(ev: AgentEvent) {
    this.cfg.emit(ev)
  }

  private threadOptions(): ThreadOptions {
    return {
      model: this.cfg.model,
      workingDirectory: this.cfg.workspace,
      sandboxMode: 'workspace-write',
      approvalPolicy: 'never',
      skipGitRepoCheck: true,
      webSearchEnabled: false,
      networkAccessEnabled: false,
    }
  }

  async start(resumeId?: string): Promise<void> {
    const { cfg } = this
    mkdirSync(cfg.homeDir, { recursive: true })
    writeFileSync(join(cfg.homeDir, 'config.toml'), codexConfigToml(cfg))
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
    env.CODEX_HOME = cfg.homeDir
    delete env.OPENAI_API_KEY
    delete env.CODEX_API_KEY
    if (cfg.auth.mode === 'api_key') env.CODEX_API_KEY = cfg.auth.apiKey
    this.codex = new Codex({ env, apiKey: cfg.auth.mode === 'api_key' ? cfg.auth.apiKey : undefined })
    this.resumed = Boolean(resumeId)
    if (resumeId) {
      this._sessionId = resumeId
      this.thread = this.codex.resumeThread(resumeId, this.threadOptions())
    } else {
      this.thread = this.codex.startThread(this.threadOptions())
    }
  }

  async send(text: string): Promise<void> {
    if (this.busy) throw new BackendError('A run is already in progress.', 'request')
    if (!this.thread) await this.start(this._sessionId ?? undefined)
    this.busy = true
    this.abort = new AbortController()
    const signal = this.abort.signal
    this.emit({ type: 'run_start', provider: this.provider, model: this.model })
    const seen = new Map<string, string>()
    const calls = new Map<string, { name: string; startedAt: number }>()
    let ended = false
    let lastError: string | undefined
    const end = (reason: 'done' | 'stopped' | 'error' | 'max_turns', message?: string) => {
      if (ended) return
      ended = true
      this.emit({ type: 'run_end', reason, message })
    }
    try {
      const { events } = await this.thread!.runStreamed(text, { signal })
      for await (const ev of events) this.handle(ev, seen, calls, (m) => (lastError = m), end)
      if (!ended) end(signal.aborted ? 'stopped' : 'error', signal.aborted ? undefined : lastError ?? 'The turn ended without completing.')
    } catch (err) {
      if (signal.aborted) end('stopped')
      else end('error', translateError(err, 'openai').message)
    } finally {
      this.busy = false
      this.abort = null
      if (!this._sessionId && this.thread?.id) this._sessionId = this.thread.id
    }
  }

  private handle(
    ev: ThreadEvent,
    seen: Map<string, string>,
    calls: Map<string, { name: string; startedAt: number }>,
    noteError: (m: string) => void,
    end: (reason: 'done' | 'stopped' | 'error' | 'max_turns', message?: string) => void,
  ) {
    switch (ev.type) {
      case 'thread.started':
        this._sessionId = ev.thread_id
        if (!this.announced) {
          this.announced = true
          this.emit({
            type: 'session_start',
            provider: this.provider,
            model: this.model,
            conversationId: this.cfg.conversationId,
            sessionId: ev.thread_id,
            resumed: this.resumed,
          })
        }
        return
      case 'turn.started':
        if (this.resumed && !this.announced && this._sessionId) {
          // A resumed thread emits no thread.started; announce from the stored id.
          this.announced = true
          this.emit({
            type: 'session_start',
            provider: this.provider,
            model: this.model,
            conversationId: this.cfg.conversationId,
            sessionId: this._sessionId,
            resumed: true,
          })
        }
        return
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        this.handleItem(ev.type, ev.item, seen, calls, noteError)
        return
      case 'turn.completed': {
        const u = ev.usage
        const turn: Usage = {
          inputTokens: Math.max(0, u.input_tokens - u.cached_input_tokens),
          outputTokens: u.output_tokens,
          cacheRead: u.cached_input_tokens,
          cacheWrite: u.cache_write_input_tokens,
          reasoningTokens: u.reasoning_output_tokens,
        }
        this.total = addUsage(this.total, turn)
        this.emit({ type: 'cost', turn, total: this.total })
        end('done')
        return
      }
      case 'turn.failed':
        end(this.abort?.signal.aborted ? 'stopped' : 'error', translateError(new Error(ev.error?.message ?? 'turn failed'), 'openai').message)
        return
      case 'error':
        noteError(translateError(new Error(ev.message), 'openai').message)
        return
    }
  }

  private handleItem(
    phase: 'item.started' | 'item.updated' | 'item.completed',
    item: ThreadItem,
    seen: Map<string, string>,
    calls: Map<string, { name: string; startedAt: number }>,
    noteError: (m: string) => void,
  ) {
    switch (item.type) {
      case 'agent_message':
      case 'reasoning': {
        // Text may arrive cumulatively through item.updated, or whole at item.completed. Emit only what is new.
        const prev = seen.get(item.id) ?? ''
        const text = item.text ?? ''
        const delta = text.startsWith(prev) ? text.slice(prev.length) : text
        seen.set(item.id, text)
        if (delta) this.emit(item.type === 'agent_message' ? { type: 'text_delta', text: delta } : { type: 'thinking_delta', text: delta })
        return
      }
      case 'mcp_tool_call': {
        if (phase === 'item.started' || (!calls.has(item.id) && phase !== 'item.completed')) {
          calls.set(item.id, { name: item.tool, startedAt: Date.now() })
          this.emit({ type: 'tool_call', call: { id: item.id, name: item.tool, input: (item.arguments ?? {}) as Record<string, unknown> } })
        }
        if (phase === 'item.completed') {
          if (!calls.has(item.id)) {
            calls.set(item.id, { name: item.tool, startedAt: Date.now() })
            this.emit({ type: 'tool_call', call: { id: item.id, name: item.tool, input: (item.arguments ?? {}) as Record<string, unknown> } })
          }
          const started = calls.get(item.id)!
          const parts = item.result?.content ?? []
          const text = parts
            .map((p) => (p.type === 'text' ? p.text : p.type === 'image' ? `[image ${p.mimeType}]` : JSON.stringify(p)))
            .join('\n')
          const structured = item.result?.structured_content ? `\n${JSON.stringify(item.result.structured_content)}` : ''
          const content = (item.error?.message ?? (text + structured)).trim() || '(no output)'
          this.emit({
            type: 'tool_result',
            result: { id: item.id, name: item.tool, content, isError: item.status === 'failed' || Boolean(item.error) },
            ms: Date.now() - started.startedAt,
          })
        }
        return
      }
      case 'command_execution':
        if (phase === 'item.completed') this.emit({ type: 'log', line: `codex ran a shell command (not expected): ${item.command}` })
        return
      case 'file_change':
        if (phase === 'item.completed') this.emit({ type: 'log', line: `codex changed files directly (not expected): ${item.changes.map((c) => c.path).join(', ')}` })
        return
      case 'web_search':
        this.emit({ type: 'log', line: `codex web search (not expected): ${item.query}` })
        return
      case 'error':
        noteError(item.message)
        this.emit({ type: 'log', line: `codex: ${item.message}` })
        return
      case 'todo_list':
        return
    }
  }

  async stop(): Promise<void> {
    this.abort?.abort()
  }

  async close(): Promise<void> {
    this.abort?.abort()
    this.thread = null
    this.codex = null
  }
}
