/**
 * The activity bar down the left edge: explorer, search, source control, then
 * one tab per tool in plan order, then settings at the bottom.
 *
 * Every tool tab is shown. A tool that is not installed, or not yet wired
 * into this version, still gets a tab because clicking it is how the person
 * finds out what to do about it (phase 0 workbench contract).
 */
import type { JSX } from 'react'
import { TOOLS, type ToolDef, type ToolId } from '../tools'
import { ElmerMark, Files, FreecadMark, Gear, GitBranch, KicadMark, NgspiceMark, OpenemsMark, Search, Sparkle } from './icons'

export type SideView = 'explorer' | 'conversations' | 'search' | 'git' | 'settings' | ToolId

interface Props {
  view: SideView
  onSelect(view: SideView): void
  /** Tool state, so the tab can show a dot for missing and a pulse for busy. */
  toolState: Record<ToolId, 'ready' | 'missing' | 'later' | 'busy'>
}

const FIXED: { id: SideView; label: string; icon: JSX.Element }[] = [
  { id: 'explorer', label: 'Explorer', icon: <Files /> },
  { id: 'conversations', label: 'Conversations', icon: <Sparkle /> },
  { id: 'search', label: 'Search', icon: <Search /> },
  { id: 'git', label: 'Source Control', icon: <GitBranch /> },
]

export function toolIcon(t: ToolDef): JSX.Element {
  switch (t.id) {
    case 'kicad':
      return <KicadMark />
    case 'freecad':
      return <FreecadMark />
    case 'ngspice':
      return <NgspiceMark />
    case 'elmer':
      return <ElmerMark />
    case 'openems':
      return <OpenemsMark />
  }
}

export function ActivityBar({ view, onSelect, toolState }: Props) {
  return (
    <nav className="activity" aria-label="Views">
      {FIXED.map((v) => (
        <button key={v.id} className={view === v.id ? 'on' : ''} title={v.label} aria-label={v.label} onClick={() => onSelect(v.id)}>
          {v.icon}
        </button>
      ))}
      <div className="sep" />
      {TOOLS.map((t) => {
        const st = toolState[t.id]
        return (
          <button
            key={t.id}
            className={`tool ${view === t.id ? 'on' : ''} ${st}`}
            title={`${t.name} · ${st === 'ready' ? 'installed' : st === 'busy' ? 'running' : st === 'missing' ? 'not found' : `phase ${t.phase}`}`}
            aria-label={t.name}
            onClick={() => onSelect(t.id)}
          >
            {toolIcon(t)}
            {st !== 'ready' && <span className={`dot ${st}`} />}
          </button>
        )
      })}
      <div className="grow" />
      <button className={view === 'settings' ? 'on' : ''} title="Settings" aria-label="Settings" onClick={() => onSelect('settings')}>
        <Gear />
      </button>
    </nav>
  )
}
