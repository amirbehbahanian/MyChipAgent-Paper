/**
 * Under the editor: Output and Problems. Output carries the MCP server's
 * log lines and the agent's tool-call log. Problems fills with DRC and ERC
 * findings from phase 1 on, and says so until then.
 */
import { useEffect, useRef } from 'react'
import type { Problem } from '../../../../agent/events'
import { ChevronDown, ChevronRight, Warn } from './icons'

export type BottomTab = 'output' | 'problems'

interface Props {
  open: boolean
  tab: BottomTab
  lines: string[]
  /** DRC and ERC findings from the latest run of each check. */
  problems: Problem[]
  checksRun: ('drc' | 'erc')[]
  onTab(t: BottomTab): void
  onToggle(): void
  onClear(): void
}

export function BottomPanel({ open, tab, lines, problems, checksRun, onTab, onToggle, onClear }: Props) {
  const errors = problems.filter((p) => p.severity === 'error').length
  const warnings = problems.filter((p) => p.severity === 'warning').length
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines.length, open, tab])

  const pick = (t: BottomTab) => () => {
    if (open && tab === t) onToggle()
    else {
      onTab(t)
      if (!open) onToggle()
    }
  }

  return (
    <section className={`bottom ${open ? 'open' : ''}`}>
      <div className="btabs" role="tablist">
        <button role="tab" aria-selected={tab === 'output'} onClick={pick('output')}>
          Output
          {lines.length > 0 && <span className="ct">{lines.length}</span>}
        </button>
        <button role="tab" aria-selected={tab === 'problems'} onClick={pick('problems')}>
          Problems
          {problems.length > 0 && <span className={`ct ${errors ? 'bad' : 'warn'}`}>{problems.length}</span>}
        </button>
        <span className="grow" />
        {open && tab === 'output' && lines.length > 0 && (
          <button className="linkbtn" onClick={onClear}>
            clear
          </button>
        )}
        <button className="tog" onClick={onToggle} title={open ? 'Hide panel' : 'Show panel'} aria-label={open ? 'Hide panel' : 'Show panel'}>
          {open ? <ChevronDown /> : <ChevronRight />}
        </button>
      </div>
      {open && tab === 'output' && (
        <div className="bstream" ref={ref}>
          {lines.length === 0 && <div className="logempty">The KiCAD MCP server's log lines land here as it runs.</div>}
          {lines.map((l, i) => (
            <div key={i} className="oline">
              {l}
            </div>
          ))}
        </div>
      )}
      {open && tab === 'problems' && (
        <div className="bstream problems">
          {checksRun.length === 0 && <div className="logempty">No checks yet. DRC and ERC findings appear here once the agent runs them.</div>}
          {checksRun.length > 0 && problems.length === 0 && (
            <div className="logempty">No problems. {checksRun.map((c) => c.toUpperCase()).join(' and ')} passed clean.</div>
          )}
          {problems.length > 0 && (
            <div className="probsum">
              {problems.length} finding{problems.length === 1 ? '' : 's'} · {errors} error{errors === 1 ? '' : 's'} · {warnings} warning{warnings === 1 ? '' : 's'} ·{' '}
              {checksRun.map((c) => c.toUpperCase()).join(', ')}
            </div>
          )}
          {problems.map((p, i) => (
            <div key={`${p.source}-${i}`} className={`prob ${p.severity}`}>
              <Warn />
              <span className="src">{p.source.toUpperCase()}</span>
              <span className="l">
                {p.message || p.type}
                <em>
                  {p.type}
                  {p.x !== undefined && p.y !== undefined ? ` · at ${p.x.toFixed(2)}, ${p.y.toFixed(2)} mm` : ''}
                </em>
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
