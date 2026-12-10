/**
 * Conversation state: a flat list of entries built from the agent's event
 * stream. The reducer is pure so the panel only renders. The same reducer
 * replays a saved conversation after a restart.
 */
import type { ReplayItem } from '../../../agent/conversations'
import { EMPTY_USAGE, type AgentEvent, type Problem, type ProviderId, type Stage, type StageStatus, type ToolCall, type ToolResult, type Usage } from '../../../agent/events'

/** The IDE's own tools, recognised by name: they drive the plan band instead of showing as tool cards. */
const PLAN_TOOL = 'set_plan'
const STAGE_TOOL = 'set_stage'

export type Entry =
  | { id: number; kind: 'user'; text: string }
  | { id: number; kind: 'assistant'; text: string; live: boolean }
  | { id: number; kind: 'thinking'; text: string; live: boolean }
  | { id: number; kind: 'tool'; call: ToolCall; result?: ToolResult; ms?: number }
  | { id: number; kind: 'approval'; call: ToolCall; decided?: boolean }
  | { id: number; kind: 'note'; text: string }
  | { id: number; kind: 'error'; text: string }

export interface RunInfo {
  provider: ProviderId | null
  model: string | null
  conversationId: string | null
  /** The vendor's own session or thread id. */
  sessionId: string | null
  resumed: boolean
  toolCount: number
  /** Running totals for the conversation, as the backend reports them. */
  total: Usage
  totalUsd?: number
  compactions: number
  running: boolean
  lastEnd: 'done' | 'stopped' | 'error' | 'max_turns' | null
  /** The plan the agent declared with set_plan, updated by set_stage. */
  stages: Stage[]
  /** DRC and ERC findings from the latest run of each check. */
  problems: Problem[]
  /** Which checks have run at least once, so the Problems tab can say "no checks yet" honestly. */
  checksRun: ('drc' | 'erc')[]
}

export interface ConvoState {
  entries: Entry[]
  run: RunInfo
  nextId: number
}

export const initialConvo: ConvoState = {
  entries: [],
  run: {
    provider: null,
    model: null,
    conversationId: null,
    sessionId: null,
    resumed: false,
    toolCount: 0,
    total: { ...EMPTY_USAGE },
    compactions: 0,
    running: false,
    lastEnd: null,
    stages: [],
    problems: [],
    checksRun: [],
  },
  nextId: 1,
}

function applyPlanTool(s: ConvoState, call: ToolCall): ConvoState | null {
  if (call.name === PLAN_TOOL) {
    const raw = Array.isArray(call.input.stages) ? (call.input.stages as { id?: unknown; label?: unknown }[]) : []
    const stages: Stage[] = raw
      .filter((st) => typeof st.id === 'string' && typeof st.label === 'string')
      .map((st) => ({ id: st.id as string, label: st.label as string, status: 'pending' }))
    return { ...s, run: { ...s.run, stages } }
  }
  if (call.name === STAGE_TOOL) {
    const id = typeof call.input.id === 'string' ? call.input.id : null
    const status = call.input.status as StageStatus | undefined
    if (!id || !status) return s
    const stageNote = typeof call.input.note === 'string' ? call.input.note : undefined
    const known = s.run.stages.some((st) => st.id === id)
    // A stage the plan never named is appended, so nothing the agent reports is lost.
    const stages = known ? s.run.stages.map((st) => (st.id === id ? { ...st, status, note: stageNote } : st)) : [...s.run.stages, { id, label: id, status, note: stageNote }]
    const next = { ...s, run: { ...s.run, stages } }
    // The run log (phase 6): a skipped or failed stage is written into the conversation with its reason, so the record of what did not run survives in the saved conversation and not only in the band.
    if (status === 'skipped' || status === 'failed') {
      const label = stages.find((st) => st.id === id)?.label ?? id
      return note(next, `${status === 'skipped' ? 'Skipped' : 'Failed'}: ${label}${stageNote ? `. ${stageNote}` : ''}`)
    }
    return next
  }
  return null
}

export function addUser(s: ConvoState, text: string): ConvoState {
  return { ...s, entries: [...closeLive(s.entries), { id: s.nextId, kind: 'user', text }], nextId: s.nextId + 1 }
}

export function addError(s: ConvoState, text: string): ConvoState {
  return { ...s, entries: [...s.entries, { id: s.nextId, kind: 'error', text }], nextId: s.nextId + 1 }
}

function closeLive(entries: Entry[]): Entry[] {
  return entries.map((e) => ((e.kind === 'assistant' || e.kind === 'thinking') && e.live ? { ...e, live: false } : e))
}

function appendTo(s: ConvoState, kind: 'assistant' | 'thinking', text: string): ConvoState {
  const last = s.entries[s.entries.length - 1]
  if (last && last.kind === kind && last.live) {
    const entries = s.entries.slice(0, -1)
    entries.push({ ...last, text: last.text + text })
    return { ...s, entries }
  }
  // A new block closes whatever was streaming before it.
  const entries = closeLive(s.entries)
  entries.push({ id: s.nextId, kind, text, live: true })
  return { ...s, entries, nextId: s.nextId + 1 }
}

function note(s: ConvoState, text: string): ConvoState {
  return { ...s, entries: [...closeLive(s.entries), { id: s.nextId, kind: 'note', text }], nextId: s.nextId + 1 }
}

export function applyEvent(s: ConvoState, ev: AgentEvent): ConvoState {
  switch (ev.type) {
    case 'session_start':
      return {
        ...s,
        run: {
          ...s.run,
          provider: ev.provider,
          model: ev.model,
          conversationId: ev.conversationId,
          sessionId: ev.sessionId,
          resumed: ev.resumed,
          toolCount: ev.toolCount ?? s.run.toolCount,
        },
      }
    case 'run_start':
      return { ...s, run: { ...s.run, provider: ev.provider, model: ev.model, running: true, lastEnd: null } }
    case 'text_delta':
      return appendTo(s, 'assistant', ev.text)
    case 'thinking_delta':
      return appendTo(s, 'thinking', ev.text)
    case 'tool_call': {
      const planned = applyPlanTool(s, ev.call)
      if (planned) return planned
      return { ...s, entries: [...closeLive(s.entries), { id: s.nextId, kind: 'tool', call: ev.call }], nextId: s.nextId + 1 }
    }
    case 'problems': {
      const problems = [...s.run.problems.filter((p) => p.source !== ev.source), ...ev.problems]
      const checksRun = s.run.checksRun.includes(ev.source) ? s.run.checksRun : [...s.run.checksRun, ev.source]
      return { ...s, run: { ...s.run, problems, checksRun } }
    }
    case 'tool_result': {
      if (ev.result.name === PLAN_TOOL || ev.result.name === STAGE_TOOL) return s
      const entries = s.entries.map((e) =>
        e.kind === 'tool' && e.call.id === ev.result.id && !e.result ? { ...e, result: ev.result, ms: ev.ms } : e,
      )
      return { ...s, entries }
    }
    case 'approval_request':
      return { ...s, entries: [...closeLive(s.entries), { id: s.nextId, kind: 'approval', call: ev.call }], nextId: s.nextId + 1 }
    case 'cost':
      return { ...s, run: { ...s.run, total: ev.total, totalUsd: ev.totalUsd ?? s.run.totalUsd } }
    case 'compacted':
      return { ...note(s, 'Earlier context was summarised to make room.'), run: { ...s.run, compactions: s.run.compactions + 1 } }
    case 'run_end': {
      let entries = closeLive(s.entries)
      if (ev.reason === 'error') entries = [...entries, { id: s.nextId, kind: 'error', text: ev.message ?? 'The run failed.' }]
      else if (ev.reason === 'stopped') entries = [...entries, { id: s.nextId, kind: 'note', text: 'Stopped.' }]
      else if (ev.reason === 'max_turns') entries = [...entries, { id: s.nextId, kind: 'note', text: ev.message ?? 'Turn limit reached.' }]
      else if (ev.message) entries = [...entries, { id: s.nextId, kind: 'note', text: ev.message }]
      return { ...s, entries, nextId: s.nextId + 1, run: { ...s.run, running: false, lastEnd: ev.reason } }
    }
    case 'log':
      return s
  }
}

/** Mark an approval entry as answered. */
export function decideApproval(s: ConvoState, callId: string): ConvoState {
  return { ...s, entries: s.entries.map((e) => (e.kind === 'approval' && e.call.id === callId ? { ...e, decided: true } : e)) }
}

/** Rebuild a conversation from its saved items. Nothing is live afterwards. */
export function replay(items: ReplayItem[]): ConvoState {
  let s = initialConvo
  for (const it of items) {
    if (it.type === 'user') s = addUser(s, it.text)
    else s = applyEvent(s, it)
  }
  // A conversation saved mid-run (a crash) must not look like it is still running.
  return { ...s, entries: closeLive(s.entries), run: { ...s.run, running: false } }
}
