/**
 * Types shared by the agent backends (main process) and the workbench
 * (renderer). Nothing here imports a provider SDK, so the renderer can use
 * these types without pulling Node code into the browser bundle.
 */

export type ProviderId = 'anthropic' | 'openai'

/** How the person authenticates with a provider: their own API key, or a vendor sign-in. */
export type AuthMode = 'api_key' | 'sign_in'

/** Whether KiCAD tool calls run on their own or wait for the person's approval. */
export type ApprovalMode = 'auto' | 'ask'

/** One tool the agent can call, in the provider-neutral shape MCP hands us. */
export interface ToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface ToolCall {
  id: string
  /** The KiCAD tool name, without any vendor prefix. */
  name: string
  input: Record<string, unknown>
}

export interface ToolResult {
  id: string
  name: string
  content: string
  isError: boolean
}

/** One stage of the agent's declared plan, driven by the IDE's set_plan and set_stage tools. */
export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface Stage {
  id: string
  label: string
  status: StageStatus
  note?: string
}

/** One finding from a design rule check (DRC) or electrical rule check (ERC). */
export interface Problem {
  source: 'drc' | 'erc'
  severity: 'error' | 'warning' | 'info'
  type: string
  message: string
  /** Board or sheet coordinates in mm, when the check reported one. */
  x?: number
  y?: number
}

export interface Usage {
  /** Uncached input tokens, billed at full price. */
  inputTokens: number
  outputTokens: number
  /** Input tokens served from the provider's prompt cache. */
  cacheRead?: number
  /** Input tokens written to the cache. */
  cacheWrite?: number
  /** Reasoning tokens, when the provider reports them separately. */
  reasoningTokens?: number
}

/**
 * What the renderer receives, in order, while a conversation is live. Both
 * backends emit the same stream, so the window never knows which one runs.
 *
 * - `session_start` once per backend start: the vendor's own session or
 *   thread id, and whether an earlier conversation was resumed.
 * - `run_start` .. `run_end` bracket one user message.
 * - `cost` arrives once per user message, before `run_end`. `total` and
 *   `totalUsd` are running totals for the conversation; never sum them.
 */
export type AgentEvent =
  | { type: 'session_start'; provider: ProviderId; model: string; conversationId: string; sessionId: string; resumed: boolean; toolCount?: number }
  | { type: 'run_start'; provider: ProviderId; model: string }
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'tool_result'; result: ToolResult; ms: number }
  | { type: 'cost'; turn?: Usage; total: Usage; totalUsd?: number }
  | { type: 'compacted' }
  /** The findings of one DRC or ERC run, read by the main process from the tool's result. Replaces the previous list for that source. */
  | { type: 'problems'; source: 'drc' | 'erc'; file: string | null; problems: Problem[] }
  | { type: 'approval_request'; call: ToolCall }
  | { type: 'run_end'; reason: 'done' | 'stopped' | 'error' | 'max_turns'; message?: string }
  | { type: 'log'; line: string }

export const EMPTY_USAGE: Usage = { inputTokens: 0, outputTokens: 0 }

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheRead: (a.cacheRead ?? 0) + (b.cacheRead ?? 0),
    cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0),
  }
}
