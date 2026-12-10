/**
 * The middle panel: a real conversation with the agent. Prompt box at the
 * bottom, streamed replies, thinking folded, tool calls and their results
 * inline, approval cards when a tool call waits on the person, and a stop
 * button while a run is live.
 */
import { useEffect, useRef, useState } from 'react'
import type { ConvoState, Entry } from '../state'
import { resultHeadline } from '../tools'
import { ChevronDown, ChevronRight, Refresh, Send, Sparkle, Stop, Wrench } from './icons'

interface Props {
  convo: ConvoState
  /** Null when a message can be sent; otherwise why it cannot. */
  blocked: string | null
  providerLabel: string
  onSend(text: string): void
  onStop(): void
  onNew(): void
  onApprove(callId: string, allow: boolean): void
}

export function Conversation({ convo, blocked, providerLabel, onSend, onStop, onNew, onApprove }: Props) {
  const { entries, run } = convo
  const [draft, setDraft] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)

  function submit() {
    const text = draft.trim()
    if (!text || run.running || blocked) return
    onSend(text)
    setDraft('')
  }

  const hasUsage = run.total.inputTokens > 0 || run.total.outputTokens > 0

  return (
    <section className="agent">
      <div className="ahead">
        <Sparkle className="ic" />
        <h2>Pallas14 Agent</h2>
        <span className={`tag ${run.running ? 'live' : run.lastEnd === 'done' ? 'done' : ''}`}>
          {run.running ? 'Running' : run.lastEnd ? `Idle · ${run.lastEnd}` : 'Idle'}
        </span>
        <button className="ibtn" title="New conversation" aria-label="New conversation" onClick={onNew} disabled={run.running}>
          <Refresh />
        </button>
      </div>

      <div className="runinfo">
        <span>{providerLabel}</span>
        {run.toolCount > 0 && <span>{run.toolCount} tools</span>}
        {run.sessionId && (
          <span title={`${run.resumed ? 'Resumed' : 'New'} session ${run.sessionId}`}>
            {run.resumed ? 'resumed' : 'session'} {run.sessionId.slice(0, 8)}
          </span>
        )}
        {hasUsage && (
          <span title="Uncached input · cached input read back · output">
            {fmtK(run.total.inputTokens)} in · {fmtK(run.total.cacheRead ?? 0)} cached · {fmtK(run.total.outputTokens)} out
          </span>
        )}
        {run.totalUsd !== undefined && <span title="Estimated cost for this conversation">${run.totalUsd.toFixed(4)}</span>}
        {run.compactions > 0 && <span title="Times the history was summarised">{run.compactions} compacted</span>}
      </div>

      {run.stages.length > 0 && <Plan stages={run.stages} />}

      <Stream entries={entries} running={run.running} onStop={onStop} onApprove={onApprove} />

      <div className="composer">
        {blocked && <div className="blocked">{blocked}</div>}
        <textarea
          ref={box}
          className="prompt"
          placeholder={blocked ? 'Fix the item above to send a prompt.' : 'Ask for a board, a change, or a check. Enter sends, Shift+Enter adds a line.'}
          value={draft}
          disabled={Boolean(blocked)}
          rows={3}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className="crow">
          <span className="hint">{run.running ? 'The agent is working. Stop it to send something else.' : ' '}</span>
          {run.running ? (
            <button className="stopbtn" onClick={onStop}>
              <Stop />
              Stop
            </button>
          ) : (
            <button className="sendbtn" onClick={submit} disabled={!draft.trim() || Boolean(blocked)}>
              <Send />
              Send
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

/** The agent's declared plan: one row per stage, as in the demo's PLAN band. */
function Plan({ stages }: { stages: ConvoState['run']['stages'] }) {
  const [open, setOpen] = useState(true)
  const done = stages.filter((s) => s.status === 'done').length
  const running = stages.find((s) => s.status === 'running')
  return (
    <div className="plan">
      <button className="sbtitle" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown /> : <ChevronRight />}
        PLAN
        <span className="ct">
          {done} of {stages.length} done{!open && running ? ` · ${running.label}` : ''}
        </span>
      </button>
      {open && (
        <div className="steps">
          {stages.map((s) => (
            <div key={s.id} className={`step ${s.status}`} title={s.note}>
              <span className="mk">{s.status === 'done' ? '\u2713' : s.status === 'running' ? '\u25B8' : s.status === 'failed' ? '\u2715' : s.status === 'skipped' ? '\u2013' : '\u25CB'}</span>
              <span className="tx">{s.label}</span>
              {s.note && <span className="nt">{s.note}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function fmtK(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

/** Autoscroll only when the reader is already at the bottom. */
function Stream({
  entries,
  running,
  onStop,
  onApprove,
}: {
  entries: Entry[]
  running: boolean
  onStop(): void
  onApprove(callId: string, allow: boolean): void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  })
  return (
    <div
      className="convo"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
    >
      {entries.length === 0 && (
        <div className="logempty">
          Type a prompt below. The agent answers here, and every KiCAD tool it calls shows up inline with what the tool
          said back. Conversations are saved and can be reopened from the conversations view.
        </div>
      )}
      {entries.map((e) => (
        <EntryView key={e.id} e={e} onApprove={onApprove} />
      ))}
      {running && entries[entries.length - 1]?.kind !== 'assistant' && (
        <div className="working">
          <span className="spin" /> working
          <button className="linkbtn" onClick={onStop}>
            stop
          </button>
        </div>
      )}
    </div>
  )
}

function EntryView({ e, onApprove }: { e: Entry; onApprove(callId: string, allow: boolean): void }) {
  switch (e.kind) {
    case 'user':
      return (
        <div className="entry user">
          <div className="who">
            <span className="bdg u">YOU</span>
          </div>
          <div className="msg">{e.text}</div>
        </div>
      )
    case 'assistant':
      return (
        <div className="entry assistant">
          <div className="who">
            <span className="bdg c">AI</span>
          </div>
          <div className="msg">
            {e.text}
            {e.live && <span className="caret" />}
          </div>
        </div>
      )
    case 'thinking':
      return <Fold label="Thinking" className="thinking" text={e.text} />
    case 'tool':
      return <ToolEntry e={e} />
    case 'approval':
      return (
        <div className="toolcard pending">
          <div className="toolhead">
            <Wrench className="wi" />
            <span className="tn">{e.call.name}</span>
            <span className="ts">{e.decided ? 'answered' : 'wants to run. Allow it?'}</span>
          </div>
          {!e.decided && (
            <div className="toolbody">
              <pre>{JSON.stringify(e.call.input, null, 2)}</pre>
              <div className="btnrow">
                <button className="sbbtn" onClick={() => onApprove(e.call.id, true)}>
                  Allow
                </button>
                <button className="sbbtn ghost" onClick={() => onApprove(e.call.id, false)}>
                  Deny
                </button>
              </div>
            </div>
          )}
        </div>
      )
    case 'note':
      return <div className="entry note">{e.text}</div>
    case 'error':
      return <div className="entry error">{e.text}</div>
  }
}

function Fold({ label, text, className }: { label: string; text: string; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`fold ${className ?? ''}`}>
      <button className="foldhead" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown /> : <ChevronRight />}
        {label}
        {!open && <span className="peek">{text.slice(0, 80)}</span>}
      </button>
      {open && <pre className="foldbody">{text}</pre>}
    </div>
  )
}

function ToolEntry({ e }: { e: Extract<Entry, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const pending = !e.result
  const err = e.result?.isError
  const summary = e.result ? resultHeadline(e.result.content, Boolean(e.result.isError), 120) : 'running…'
  return (
    <div className={`toolcard ${pending ? 'pending' : err ? 'err' : 'ok'}`}>
      <button className="toolhead" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown /> : <ChevronRight />}
        <Wrench className="wi" />
        <span className="tn">{e.call.name}</span>
        <span className="ts">{summary}</span>
        {e.ms !== undefined && <span className="tm">{e.ms >= 1000 ? `${(e.ms / 1000).toFixed(1)}s` : `${e.ms}ms`}</span>}
      </button>
      {open && (
        <div className="toolbody">
          <div className="lbl">input</div>
          <pre>{JSON.stringify(e.call.input, null, 2)}</pre>
          {e.result && (
            <>
              <div className="lbl">{err ? 'error' : 'result'}</div>
              <pre>{e.result.content}</pre>
            </>
          )}
        </div>
      )}
    </div>
  )
}
