/**
 * The seam between the app and a vendor agent harness. The Claude Agent SDK
 * and the Codex SDK each own their loop, their tool calls and their saved
 * history; this file is the one shape both are wrapped into, so the main
 * process and the window never learn which one is live.
 */
import type { AgentEvent, ApprovalMode, ProviderId, ToolCall } from './events'

/** How to launch an MCP server. Both SDKs spawn them themselves from this. */
export interface McpLaunchRecipe {
  /** pallas_kicad is the board server; pallas_freecad the mechanical one (phase 2); pallas_ngspice the circuit simulator (phase 3); pallas_elmer the thermal solver (phase 4); pallas_openems the field solver (phase 5); pallas_ide the IDE's own plan, stage and check tools. */
  name: 'pallas_kicad' | 'pallas_freecad' | 'pallas_ngspice' | 'pallas_elmer' | 'pallas_openems' | 'pallas_ide'
  command: string
  args: string[]
  env: Record<string, string>
  /** The server's own folder (it writes backups and logs there). Codex uses it; Claude has no cwd field. */
  cwd: string
}

export type AuthConfig =
  | { mode: 'api_key'; apiKey: string }
  /** Vendor sign-in: the credential the person's own login left in `homeDir`. */
  | { mode: 'sign_in' }

export interface BackendConfig {
  provider: ProviderId
  model: string
  conversationId: string
  /** The prompt file plus the machine section, already assembled. */
  systemPrompt: string
  /** The working folder for both SDKs. Claude keys its saved sessions by it. */
  workspace: string
  /** CLAUDE_CONFIG_DIR or CODEX_HOME, under the app's own user-data folder. */
  homeDir: string
  /** The KiCAD server. */
  mcp: McpLaunchRecipe
  /** The IDE's own plan and stage server; optional so the headless checks can run without it. */
  ideMcp?: McpLaunchRecipe
  /** The FreeCAD server (phase 2); present only when FreeCAD is ready on this machine. */
  freecadMcp?: McpLaunchRecipe
  /** The IDE's ngspice server (phase 3); present only when ngspice is ready on this machine. */
  ngspiceMcp?: McpLaunchRecipe
  /** The IDE's Elmer server (phase 4); present only when Elmer and Gmsh are ready on this machine. */
  elmerMcp?: McpLaunchRecipe
  /** The IDE's openEMS server (phase 5); present only when openEMS and the IDE's Python for it are ready on this machine. */
  openemsMcp?: McpLaunchRecipe
  auth: AuthConfig
  approval: ApprovalMode
  effort?: 'low' | 'medium' | 'high'
  emit: (ev: AgentEvent) => void
  /** Asked once per KiCAD tool call when `approval` is `ask`. */
  askApproval: (call: ToolCall) => Promise<boolean>
}

export interface AgentBackend {
  readonly provider: ProviderId
  readonly model: string
  /** The vendor's session or thread id, known after the first turn starts. */
  readonly sessionId: string | null
  readonly isBusy: boolean
  /** Spawn or prepare the harness. With an id, continue that saved conversation. */
  start(resumeId?: string): Promise<void>
  /** One user message. Resolves after `run_end` has been emitted. */
  send(text: string): Promise<void>
  /** Interrupt the running turn. The conversation stays usable. */
  stop(): Promise<void>
  /** Tear the harness down, including the KiCAD server it spawned. */
  close(): Promise<void>
}

export type BackendErrorKind = 'auth' | 'request' | 'rate_limit' | 'network' | 'mcp' | 'other'

/** An error the person can act on, in one plain sentence. */
export class BackendError extends Error {
  constructor(message: string, readonly kind: BackendErrorKind) {
    super(message)
    this.name = 'BackendError'
  }
}

const KICAD_PREFIX = 'mcp__pallas_kicad__'
const FREECAD_PREFIX = 'mcp__pallas_freecad__'
const NGSPICE_PREFIX = 'mcp__pallas_ngspice__'
const ELMER_PREFIX = 'mcp__pallas_elmer__'
const OPENEMS_PREFIX = 'mcp__pallas_openems__'
const IDE_PREFIX = 'mcp__pallas_ide__'
const PREFIXES = [KICAD_PREFIX, FREECAD_PREFIX, NGSPICE_PREFIX, ELMER_PREFIX, OPENEMS_PREFIX, IDE_PREFIX]

/** The bare tool name, without any of this IDE's server prefixes. */
export function stripMcpPrefix(name: string): string {
  for (const p of PREFIXES) if (name.startsWith(p)) return name.slice(p.length)
  return name
}

export function isKicadTool(name: string): boolean {
  return name.startsWith(KICAD_PREFIX)
}

export function isFreecadTool(name: string): boolean {
  return name.startsWith(FREECAD_PREFIX)
}

export function isNgspiceTool(name: string): boolean {
  return name.startsWith(NGSPICE_PREFIX)
}

export function isElmerTool(name: string): boolean {
  return name.startsWith(ELMER_PREFIX)
}

export function isOpenemsTool(name: string): boolean {
  return name.startsWith(OPENEMS_PREFIX)
}

/** A tool from any of the IDE's servers: the only tools the agent may use. */
export function isAgentTool(name: string): boolean {
  return PREFIXES.some((p) => name.startsWith(p))
}

/** Turn a vendor error into one sentence with a kind the UI can act on. */
export function translateError(err: unknown, provider: ProviderId): BackendError {
  if (err instanceof BackendError) return err
  const raw = err instanceof Error ? err.message : String(err)
  const text = raw.toLowerCase()
  const who = provider === 'anthropic' ? 'Anthropic' : 'OpenAI'
  if (/invalid[ _-]?(x-)?api[ _-]?key|authentication|unauthori[sz]ed|401|not logged in|invalid_api_key|incorrect api key|login/.test(text)) {
    return new BackendError(`${who} rejected the credentials. Check the key or sign in again under Settings.`, 'auth')
  }
  if (/429|rate limit|rate_limit|too many requests|overloaded|usage limit|quota/.test(text)) {
    return new BackendError(`${who} is rate limiting this account. Wait a moment and send again.`, 'rate_limit')
  }
  if (/enotfound|econnrefused|econnreset|etimedout|network|fetch failed|socket hang up/.test(text)) {
    return new BackendError(`Could not reach ${who}. Check the network connection.`, 'network')
  }
  if (/codex exec exited with code/i.test(text)) {
    // The Codex CLI's whole stderr arrives as one message; keep the line that says what went wrong.
    return new BackendError(`Codex stopped: ${codexExitLine(raw)}`, /mcp|pallas_kicad/.test(text) ? 'mcp' : 'other')
  }
  if (/mcp|pallas_kicad/.test(text)) {
    return new BackendError(`The KiCAD MCP server failed: ${firstSentence(raw)}`, 'mcp')
  }
  if (/model|not found|400|invalid request/.test(text)) {
    return new BackendError(`${who} rejected the request: ${firstSentence(raw)}`, 'request')
  }
  return new BackendError(firstSentence(raw) || 'The run failed.', 'other')
}

function firstSentence(s: string): string {
  const line = s.split(/\r?\n/).find((l) => l.trim()) ?? ''
  return line.length > 240 ? line.slice(0, 237) + '...' : line
}

/** The most telling line of a Codex exit dump: the last "error" line, else the last line, never a warning. */
function codexExitLine(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^warning:/i.test(l))
  const pick = [...lines].reverse().find((l) => /error|failed|refused|rejected|denied/i.test(l) && !/exited with code/i.test(l)) ?? lines[lines.length - 1] ?? 'the process exited.'
  const clean = pick.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z?\s+\w+\s+/, '')
  return clean.length > 220 ? clean.slice(0, 217) + '...' : clean
}
