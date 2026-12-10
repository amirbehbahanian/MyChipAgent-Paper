/**
 * The workbench, laid out like VS Code with the agent in the middle:
 *
 *   title bar
 *   activity bar | side bar | agent conversation | editor tabs
 *                |          |                    | output / problems
 *   status bar
 *
 * This component owns view state (which side view, which tabs, panel sizes)
 * and mirrors backend state it is told about (settings, KiCAD install, MCP
 * status, the workspace tree, the conversation list). The conversation is a
 * reducer over the agent's event stream, and the same reducer replays a saved
 * conversation when one is reopened.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationRecord } from '../../../agent/conversations'
import type { ElmerStatus, FreecadStatus, InstallMode, KicadStatus, NgspiceStatus, OpenemsStatus } from '../../../installers/types'
import type { McpStatus } from '../../../mcp-servers/kicad/types'
import type { PublicSettings, SettingsPatch } from '../../../settings/types'
import type { AppInfo, FilePreview, SignInUpdate, TreeNode } from '../../preload/api'
import { ActivityBar, type SideView } from './components/ActivityBar'
import { BottomPanel, type BottomTab } from './components/BottomPanel'
import { Conversation } from './components/Conversation'
import { resultHeadline } from './tools'
import { EditorArea, type EditorTab } from './components/EditorArea'
import { Gutter } from './components/Gutter'
import { SideBar } from './components/SideBar'
import { GitBranch, LogoMark } from './components/icons'
import { addError, addUser, applyEvent, decideApproval, initialConvo, replay, type ConvoState } from './state'
import { errText } from './errors'
import { TOOLS, type ToolId } from './tools'

/**
 * The agent ends a run with a short list headed "Lessons for next time", one
 * per line starting with Do or Don't (system prompt). Pull those lines out;
 * anything else in the reply is left alone.
 */
export function extractLessons(text: string): string[] {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => /lessons for next time/i.test(l))
  if (start === -1) return []
  const out: string[] = []
  for (const raw of lines.slice(start + 1)) {
    const l = raw.trim()
    if (!l) {
      if (out.length) break
      continue
    }
    const m = /^(?:[-*•]|\d+[.)])?\s*(Do(?:n['’]t)?\b.*)$/i.exec(l)
    if (m) out.push(m[1].trim())
    else if (out.length) break
  }
  return out
}

interface Layout {
  side: number
  agent: number
  bottom: number
}
const LAYOUT_KEY = 'pallas14.ide.layout'
const DEFAULT_LAYOUT: Layout = { side: 280, agent: 460, bottom: 190 }

function loadLayout(): Layout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    if (raw) return { ...DEFAULT_LAYOUT, ...(JSON.parse(raw) as Partial<Layout>) }
  } catch {
    /* fresh profile */
  }
  return DEFAULT_LAYOUT
}

const api = window.pallas

export default function App() {
  /* ---------------- backend mirrors ---------------- */
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [kicad, setKicad] = useState<KicadStatus | null>(null)
  const [freecad, setFreecad] = useState<FreecadStatus | null>(null)
  const [ngspice, setNgspice] = useState<NgspiceStatus | null>(null)
  const [elmer, setElmer] = useState<ElmerStatus | null>(null)
  const [openems, setOpenems] = useState<OpenemsStatus | null>(null)
  const [mcp, setMcp] = useState<McpStatus | null>(null)
  const [tree, setTree] = useState<TreeNode[]>([])
  const [convo, setConvo] = useState<ConvoState>(initialConvo)
  const [conversations, setConversations] = useState<ConversationRecord[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [signIn, setSignIn] = useState<SignInUpdate | null>(null)
  const [output, setOutput] = useState<string[]>([])
  /** Lessons the agent proposed at the end of the last run, waiting for Keep or Discard. */
  const [lessons, setLessons] = useState<string[]>([])
  const [notesVersion, setNotesVersion] = useState(0)

  const refreshTree = useCallback(() => {
    api.workspace.tree().then(setTree).catch(() => setTree([]))
  }, [])

  const detect = useCallback(async () => {
    setKicad(await api.kicad.detect())
  }, [])

  useEffect(() => {
    void api.app.info().then(setInfo)
    void api.settings.get().then(setSettings)
    void api.mcp.status().then(setMcp)
    void api.conversations.list().then(setConversations)
    void api.kicad.status().then(setKicad)
    void api.freecad.status().then(setFreecad)
    void api.ngspice.status().then(setNgspice)
    void api.elmer.status().then(setElmer)
    void api.openems.status().then(setOpenems)
    refreshTree()
    const offs = [
      api.kicad.onStatus(setKicad),
      api.freecad.onStatus(setFreecad),
      api.ngspice.onStatus(setNgspice),
      api.elmer.onStatus(setElmer),
      api.openems.onStatus(setOpenems),
      api.workspace.onChanged(() => refreshTree()),
      api.mcp.onStatus(setMcp),
      api.mcp.onLog((l) => setOutput((o) => [...o.slice(-1999), l])),
      api.settings.onChanged(setSettings),
      api.settings.onSignIn((u) => {
        setSignIn(u)
        setOutput((o) => [...o.slice(-1999), `sign-in (${u.provider}): ${u.state}: ${u.message}`])
      }),
      api.conversations.onChanged(setConversations),
      api.agent.onEvent((ev) => {
        setConvo((c) => applyEvent(c, ev))
        if (ev.type === 'log') setOutput((o) => [...o.slice(-1999), `agent: ${ev.line}`])
        // One Output line per tool call, as the demo's process lines: name, time, ok or failed.
        // The plan tools are the run log (phase 6): one Output line per stage change, with the reason when a stage is skipped or failed.
        if (ev.type === 'tool_call' && ev.call.name === 'set_stage') {
          const note = typeof ev.call.input.note === 'string' && ev.call.input.note ? `: ${ev.call.input.note}` : ''
          setOutput((o) => [...o.slice(-1999), `stage ${String(ev.call.input.id)} ${String(ev.call.input.status)}${note}`])
        } else if (ev.type === 'tool_call' && ev.call.name === 'set_plan') {
          const ids = Array.isArray(ev.call.input.stages) ? (ev.call.input.stages as { id?: unknown }[]).map((st) => String(st.id)).join(', ') : ''
          setOutput((o) => [...o.slice(-1999), `plan  ${ids}`])
        } else if (ev.type === 'tool_call') setOutput((o) => [...o.slice(-1999), `tool  ${ev.call.name} …`])
        if (ev.type === 'tool_result') {
          const t = ev.ms >= 1000 ? `${(ev.ms / 1000).toFixed(1)}s` : `${ev.ms}ms`
          const head = ev.result.isError ? `: ${resultHeadline(ev.result.content, true)}` : ''
          setOutput((o) => [...o.slice(-1999), `tool  ${ev.result.name} ${ev.result.isError ? 'failed' : 'ok'} in ${t}${head}`])
        }
        if (ev.type === 'problems') setBottomTab('problems')
        if (ev.type === 'session_start') setCurrentId(ev.conversationId)
        if (ev.type === 'tool_result' || ev.type === 'run_end') refreshTree()
        // A thermal run names its report; it opens as a heat map (phase 4).
        if (ev.type === 'tool_result' && (ev.result.name === 'elmer_thermal_run' || ev.result.name === 'elmer_thermal_3d' || ev.result.name === 'elmer_structural_run' || ev.result.name === 'elmer_flow_run' || ev.result.name === 'elmer_coupled_run' || ev.result.name === 'elmer_raw_run') && !ev.result.isError) {
          try {
            const r = JSON.parse(ev.result.content) as { files?: { report_rel?: string } }
            const rel = r.files?.report_rel
            if (rel && !/^[A-Za-z]:|^\//.test(rel)) openFileRef.current(rel)
          } catch {
            /* not a JSON result: nothing to open */
          }
        }
        // A field solve names its report; it opens as S-parameter plots (phase 5), or as the field view (phase 4′′′); the geometry tool opens its preview model.
        if (ev.type === 'tool_result' && (ev.result.name === 'openems_simulate' || ev.result.name === 'openems_field_run' || ev.result.name === 'openems_raw_run' || ev.result.name === 'openems_geometry') && !ev.result.isError) {
          try {
            const r = JSON.parse(ev.result.content) as { files?: { report_rel?: string; glb_rel?: string | null } }
            const rel = ev.result.name === 'openems_geometry' ? r.files?.glb_rel : r.files?.report_rel
            if (rel && !/^[A-Za-z]:|^\//.test(rel)) openFileRef.current(rel)
          } catch {
            /* not a JSON result: nothing to open */
          }
        }
        // A simulation run names its raw files; the newest one opens as a waveform (phase 3).
        if (ev.type === 'tool_result' && ev.result.name === 'ngspice_run' && !ev.result.isError) {
          try {
            const r = JSON.parse(ev.result.content) as { analyses?: { raw_rel?: string }[] }
            const rel = r.analyses?.map((a) => a.raw_rel).filter((x): x is string => typeof x === 'string' && !/^[A-Za-z]:|^\//.test(x))
            if (rel?.length) for (const path of rel) openFileRef.current(path)
          } catch {
            /* not a JSON result: nothing to open */
          }
        }
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [refreshTree])

  // When a run ends cleanly, lift the "Lessons for next time" list out of the last reply.
  const lastEnd = convo.run.lastEnd
  const running = convo.run.running
  useEffect(() => {
    if (running || lastEnd !== 'done') return
    const last = [...convo.entries].reverse().find((e) => e.kind === 'assistant')
    if (!last || last.kind !== 'assistant') return
    const found = extractLessons(last.text)
    if (found.length) setLessons((prev) => Array.from(new Set([...prev, ...found])))
    // Only the run's end matters here, not every keystroke of the stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, lastEnd])

  /* ---------------- view state ---------------- */
  const [view, setView] = useState<SideView>(() => {
    const m = /view=([a-z]+)/.exec(window.location.hash)
    return (m?.[1] as SideView | undefined) ?? 'explorer'
  })
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(TOOLS.map((t) => t.folder)))
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [previews, setPreviews] = useState<Record<string, FilePreview | 'loading' | undefined>>({})
  const [bottomOpen, setBottomOpen] = useState(true)
  const [bottomTab, setBottomTab] = useState<BottomTab>('output')
  const [sizes, setSizes] = useState<Layout>(loadLayout)
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(sizes))
    } catch {
      /* storage blocked: layout does not persist */
    }
  }, [sizes])
  const setSize = (k: keyof Layout) => (v: number) => setSizes((p) => ({ ...p, [k]: v }))
  const vw = window.innerWidth
  const vh = window.innerHeight

  function toggleDir(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const loadPreview = useCallback((path: string) => {
    setPreviews((p) => ({ ...p, [path]: 'loading' }))
    api.workspace
      .readFile(path)
      .then((f) => setPreviews((p) => ({ ...p, [path]: f })))
      .catch((err: unknown) =>
        setPreviews((p) => ({ ...p, [path]: { path, size: 0, kind: 'text', text: `Could not read: ${String(err)}`, truncated: false } })),
      )
  }, [])

  function openFile(path: string) {
    const id = `file:${path}`
    setTabs((prev) => (prev.some((t) => t.id === id) ? prev : [...prev, { id, path, title: path.split('/').pop() ?? path }]))
    setActive(id)
    loadPreview(path)
  }
  // The agent event subscription is created once; it reaches the latest openFile through this ref.
  const openFileRef = useRef(openFile)
  openFileRef.current = openFile

  function closeTab(id: string) {
    setTabs((prev) => {
      const i = prev.findIndex((t) => t.id === id)
      const next = prev.filter((t) => t.id !== id)
      if (active === id) setActive(next[Math.min(i, next.length - 1)]?.id ?? null)
      return next
    })
  }

  // `#open=<path>` (the screenshot mode) opens that file tab on load.
  useEffect(() => {
    const m = /open=([^&]+)/.exec(window.location.hash)
    if (m) openFile(decodeURIComponent(m[1]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Files the run touches change under an open tab; reload them when the tree does.
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  useEffect(() => {
    for (const t of tabsRef.current) loadPreview(t.path)
  }, [tree, loadPreview])

  /* ---------------- actions ---------------- */
  async function send(text: string) {
    setConvo((c) => addUser(c, text))
    try {
      await api.agent.send(text)
    } catch (err) {
      setConvo((c) => addError(c, errText(err)))
    }
  }

  async function updateSettings(patch: SettingsPatch) {
    const before = settings
    const after = await api.settings.update(patch)
    setSettings(after)
    if (patch.workspace) refreshTree()
    // A provider or model change starts a new conversation; clear the panel so the next one starts clean.
    if (before && (after.provider !== before.provider || after.models[after.provider] !== before.models[before.provider])) {
      setConvo(initialConvo)
      setCurrentId(null)
    }
  }

  async function newConversation() {
    const rec = await api.conversations.create()
    setConvo(initialConvo)
    setCurrentId(rec.id)
  }

  async function openConversation(id: string) {
    const { record, events } = await api.conversations.open(id)
    setConvo(replay(events))
    setCurrentId(record.id)
    setSettings(await api.settings.get())
  }

  async function deleteConversation(id: string) {
    await api.conversations.delete(id)
    if (id === currentId) {
      setConvo(initialConvo)
      setCurrentId(null)
    }
  }

  function approve(callId: string, allow: boolean) {
    setConvo((c) => decideApproval(c, callId))
    void api.agent.approve(callId, allow)
  }

  const providerLabel = settings ? `${settings.provider === 'anthropic' ? 'Claude' : 'Codex'} · ${settings.models[settings.provider]}` : '…'
  const hasCredential = settings ? (settings.auth[settings.provider] === 'sign_in' ? settings.hasToken[settings.provider] : settings.hasKey[settings.provider]) : false
  // KiCAD comes first: on a fresh machine the install is the story, and the tab explains it.
  const blocked = !settings
    ? 'Loading settings…'
    : kicad && kicad.state !== 'ready'
      ? `${kicad.message ?? 'KiCAD is not ready.'}${kicad.state === 'missing' ? '' : ' See the KiCAD tab.'}`
      : !hasCredential
        ? settings.auth[settings.provider] === 'sign_in'
          ? `Not signed in to ${settings.provider === 'anthropic' ? 'Claude' : 'ChatGPT'}. Sign in under Settings (gear icon).`
          : `No ${settings.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} key stored. Add one under Settings (gear icon).`
        : mcp?.state === 'error'
          ? `The KiCAD MCP server failed to start: ${mcp.error ?? 'unknown error'}`
          : null

  const toolState = useMemo(() => {
    const s = {} as Record<ToolId, 'ready' | 'missing' | 'later' | 'busy'>
    for (const t of TOOLS) {
      const status = t.id === 'kicad' ? kicad : t.id === 'freecad' ? freecad : t.id === 'ngspice' ? ngspice : t.id === 'elmer' ? elmer : openems
      const st = status?.state
      s[t.id] = convo.run.running || st === 'installing' || st === 'preparing' || st === 'probing' ? 'busy' : st === 'ready' ? 'ready' : 'missing'
    }
    return s
  }, [convo.run.running, kicad, freecad, ngspice, elmer, openems])

  return (
    <div className="shell">
      <header className="titlebar">
        <div className="brand">
          <LogoMark className="lm" />
          <h1>Pallas14</h1>
        </div>
        <span className="wtitle">{settings ? `${settings.workspace} — Pallas14` : 'Pallas14'}</span>
      </header>

      <div className="body" style={{ gridTemplateColumns: `48px ${sizes.side}px 5px ${sizes.agent}px 5px minmax(0, 1fr)` }}>
        <ActivityBar view={view} onSelect={setView} toolState={toolState} />

        <SideBar
          view={view}
          info={info}
          settings={settings}
          kicad={kicad}
          freecad={freecad}
          ngspice={ngspice}
          elmer={elmer}
          openems={openems}
          mcp={mcp}
          tree={tree}
          expanded={expanded}
          conversations={conversations}
          currentConversationId={currentId}
          running={convo.run.running}
          onToggleDir={toggleDir}
          onOpenFile={openFile}
          onRefreshTree={refreshTree}
          onRevealWorkspace={() => void api.workspace.reveal()}
          onDetect={() => void detect()}
          onInstall={async (mode: InstallMode) => {
            setKicad(await api.kicad.install(mode))
          }}
          onCancelInstall={() => api.kicad.cancelInstall()}
          lessons={lessons}
          notesVersion={notesVersion}
          onKeepLesson={async (line) => {
            // A kept line becomes a rule in the PITFALLS.md of the tool whose tab is open (KiCAD, FreeCAD, ngspice, Elmer or openEMS).
            await api.experience.addRules(view === 'freecad' ? 'freecad' : view === 'ngspice' ? 'ngspice' : view === 'elmer' ? 'elmer' : view === 'openems' ? 'openems' : 'kicad', [line])
            setLessons((l) => l.filter((x) => x !== line))
            setNotesVersion((v) => v + 1)
          }}
          onDiscardLesson={(line) => setLessons((l) => l.filter((x) => x !== line))}
          onMcpStart={() => api.mcp.start().then(setMcp).catch((e: unknown) => setOutput((o) => [...o, `mcp: ${String(e)}`]))}
          onMcpStop={() => void api.mcp.stop().then(setMcp)}
          onUpdateSettings={updateSettings}
          onSetKey={async (p, k) => setSettings(await api.settings.setKey(p, k))}
          onClearKey={async (p) => setSettings(await api.settings.clearKey(p))}
          signIn={signIn}
          onSignIn={async (p) => {
            const r = await api.settings.signIn(p)
            setSignIn({ provider: p, state: 'waiting', message: r.message, url: r.url })
            return r
          }}
          onSubmitCode={(p, code) => api.settings.submitCode(p, code)}
          onCancelSignIn={async (p) => {
            await api.settings.cancelSignIn(p)
            setSignIn(null)
          }}
          onSignOut={async (p) => {
            setSettings(await api.settings.signOut(p))
            setSignIn(null)
          }}
          onChooseWorkspace={async () => {
            const s = await api.settings.chooseWorkspace()
            if (s) {
              setSettings(s)
              refreshTree()
            }
          }}
          onNewConversation={newConversation}
          onOpenConversation={openConversation}
          onDeleteConversation={deleteConversation}
        />

        <Gutter axis="x" value={sizes.side} min={200} max={Math.max(240, vw * 0.4)} onChange={setSize('side')} label="Resize side bar" />

        <Conversation
          convo={convo}
          blocked={blocked}
          providerLabel={providerLabel}
          onSend={(t) => void send(t)}
          onStop={() => void api.agent.stop()}
          onNew={() => void newConversation()}
          onApprove={approve}
        />

        <Gutter axis="x" value={sizes.agent} min={320} max={Math.max(360, vw * 0.6)} onChange={setSize('agent')} label="Resize agent panel" />

        <div className="right" style={{ gridTemplateRows: `minmax(0, 1fr) 5px ${bottomOpen ? sizes.bottom : 30}px` }}>
          <EditorArea
            tabs={tabs}
            active={active}
            previews={previews}
            onSelect={setActive}
            onClose={closeTab}
            onOpenExternal={(p) => void api.workspace.openExternal(p)}
          />
          <Gutter axis="y" value={sizes.bottom} min={80} max={Math.max(120, vh * 0.7)} invert onChange={setSize('bottom')} label="Resize bottom panel" />
          <BottomPanel
            open={bottomOpen}
            tab={bottomTab}
            lines={output}
            problems={convo.run.problems}
            checksRun={convo.run.checksRun}
            onTab={setBottomTab}
            onToggle={() => setBottomOpen((v) => !v)}
            onClear={() => setOutput([])}
          />
        </div>
      </div>

      <footer className="statusbar">
        <span className="sitem">
          <GitBranch />
          main
        </span>
        <span className={`sitem conn ${mcp?.state ?? 'stopped'}`}>
          <span className="dot" />
          KiCAD MCP {mcp?.state ?? 'stopped'}
          {mcp?.state === 'ready' ? ` · ${mcp.toolCount} tools` : ''}
        </span>
        <span className="sitem mid">
          {convo.run.running ? 'Running' : convo.run.lastEnd ? `Last run: ${convo.run.lastEnd}` : 'Ready'}
          {convo.run.sessionId ? ` · ${convo.run.resumed ? 'resumed' : 'session'} ${convo.run.sessionId.slice(0, 8)}` : ''}
        </span>
        <span className="sitem dim">{providerLabel}</span>
        <span className="sitem dim">KiCAD {kicad?.install?.found ? kicad.install.version : kicad && kicad.state !== 'probing' ? 'missing' : '…'}</span>
        <span className="sitem dim">FreeCAD {freecad?.install?.found ? freecad.install.version : freecad && freecad.state !== 'probing' ? 'not installed' : '…'}</span>
        <span className="sitem dim">ngspice {ngspice?.install?.found ? ngspice.install.version : ngspice && ngspice.state !== 'probing' ? 'not installed' : '…'}</span>
        <span className="sitem dim">Elmer {elmer?.install?.found ? (elmer.install.version ?? '').split(' ')[0] : elmer && elmer.state !== 'probing' ? 'not installed' : '…'}</span>
        <span className="sitem dim">openEMS {openems?.install?.found ? openems.install.version : openems && openems.state !== 'probing' ? 'not installed' : '…'}</span>
        <span className="sitem dim">{info ? `Pallas14 ${info.version} ${info.build === 'dev' ? 'from the tree' : info.build + ' build'} · Electron ${info.electron}` : ''}</span>
      </footer>
    </div>
  )
}
