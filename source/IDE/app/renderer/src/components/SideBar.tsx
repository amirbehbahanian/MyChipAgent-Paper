/**
 * The side bar: whichever view the activity bar selected.
 *
 * - Explorer: the workspace as a tree, one folder per tool.
 * - Search: the same files filtered by name.
 * - Source control: says plainly that it arrives later.
 * - One view per tool: version and path when present, the install procedure
 *   (a stub in phase 0) when missing, "arrives in phase N" when not wired.
 * - Settings: provider, model, key, workspace.
 */
import { useEffect, useMemo, useState } from 'react'
import type { ConversationRecord } from '../../../../agent/conversations'
import type { ProviderId } from '../../../../agent/events'
import type { ElmerStatus, FreecadStatus, InstallMode, KicadStatus, NgspiceStatus, OpenemsStatus } from '../../../../installers/types'
import type { McpStatus } from '../../../../mcp-servers/kicad/types'
import type { PublicSettings, SettingsPatch } from '../../../../settings/types'
import type { AppInfo, SignInStart, SignInUpdate, TreeNode } from '../../../preload/api'
import { TOOLS, toolById, type ToolDef } from '../tools'
import type { SideView } from './ActivityBar'
import { toolIcon } from './ActivityBar'
import { Check, ChevronDown, ChevronRight, Close, Doc, Folder, Image, Key, Refresh, Sparkle, Warn } from './icons'
import { FreecadView } from './FreecadView'
import { KicadView } from './KicadView'
import { NgspiceView } from './NgspiceView'
import { ElmerView } from './ElmerView'
import { OpenemsView } from './OpenemsView'
import { errText } from '../errors'

export interface SideBarProps {
  view: SideView
  info: AppInfo | null
  settings: PublicSettings | null
  kicad: KicadStatus | null
  /** FreeCAD (phase 2); the tab reads its server and window state itself. */
  freecad: FreecadStatus | null
  /** ngspice (phase 3); the tab reads its server state itself. */
  ngspice: NgspiceStatus | null
  /** Elmer FEM (phase 4); the tab reads its server state itself. */
  elmer: ElmerStatus | null
  /** openEMS (phase 5); the tab reads its server state itself. */
  openems: OpenemsStatus | null
  mcp: McpStatus | null
  tree: TreeNode[]
  expanded: Set<string>
  conversations: ConversationRecord[]
  currentConversationId: string | null
  running: boolean
  onToggleDir(path: string): void
  onOpenFile(path: string): void
  onRefreshTree(): void
  onRevealWorkspace(): void
  onDetect(): void
  onInstall(mode: InstallMode): Promise<void>
  onCancelInstall(): Promise<void>
  /** Lessons proposed by the last run, waiting for Keep or Discard in the tool's tab. */
  lessons: string[]
  /** Bumped whenever the notes file changed, so the tab reloads it. */
  notesVersion: number
  onKeepLesson(line: string): Promise<void>
  onDiscardLesson(line: string): void
  onMcpStart(): void
  onMcpStop(): void
  onUpdateSettings(patch: SettingsPatch): Promise<void>
  onSetKey(provider: ProviderId, key: string): Promise<void>
  onClearKey(provider: ProviderId): Promise<void>
  /** The sign-in in flight for the selected provider, if any. */
  signIn: SignInUpdate | null
  onSignIn(provider: ProviderId): Promise<SignInStart>
  onSubmitCode(provider: ProviderId, code: string): Promise<void>
  onCancelSignIn(provider: ProviderId): Promise<void>
  onSignOut(provider: ProviderId): Promise<void>
  onChooseWorkspace(): Promise<void>
  onNewConversation(): Promise<void>
  onOpenConversation(id: string): Promise<void>
  onDeleteConversation(id: string): Promise<void>
}

export function SideBar(props: SideBarProps) {
  const { view } = props
  const tool = toolById(view)
  return (
    <aside className="sidebar">
      {view === 'explorer' && <Explorer {...props} />}
      {view === 'conversations' && <ConversationsView {...props} />}
      {view === 'search' && <SearchView {...props} />}
      {view === 'git' && <GitView />}
      {view === 'settings' && <SettingsView {...props} />}
      {tool && <ToolView {...props} tool={tool} />}
    </aside>
  )
}

/* ---------------- explorer ---------------- */

function countFiles(nodes: TreeNode[]): number {
  return nodes.reduce((n, c) => n + (c.kind === 'file' ? 1 : countFiles(c.children ?? [])), 0)
}

export function fmtSize(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function Explorer({ tree, settings, expanded, onToggleDir, onOpenFile, onRefreshTree, onRevealWorkspace }: SideBarProps) {
  const root = settings?.workspace.split(/[\\/]/).filter(Boolean).pop() ?? 'workspace'
  return (
    <>
      <div className="sbhead">
        Explorer
        <span className="grow" />
        <button className="ibtn" title="Refresh" aria-label="Refresh" onClick={onRefreshTree}>
          <Refresh />
        </button>
      </div>
      <div className="sbsection grow-y">
        <button className="sbtitle open" title={settings?.workspace} onClick={onRevealWorkspace}>
          <ChevronDown />
          {root.toUpperCase()}
          <span className="ct">{countFiles(tree)} files</span>
        </button>
        <div className="tree" role="tree">
          {tree.map((n) => (
            <Node key={n.path} node={n} depth={0} expanded={expanded} onToggle={onToggleDir} onOpen={onOpenFile} />
          ))}
        </div>
      </div>
      <div className="sbnote">
        Every tool gets an <code>input</code> and an <code>output</code> folder at setup. KiCAD projects land in{' '}
        <code>kicad/output</code> as the agent works.
      </div>
    </>
  )
}

function Node({
  node,
  depth,
  expanded,
  onToggle,
  onOpen,
}: {
  node: TreeNode
  depth: number
  expanded: Set<string>
  onToggle(path: string): void
  onOpen(path: string): void
}) {
  const pad = { paddingLeft: 8 + depth * 12 }
  if (node.kind === 'dir') {
    const open = expanded.has(node.path)
    const n = countFiles(node.children ?? [])
    return (
      <>
        <button className="tn dir" style={pad} onClick={() => onToggle(node.path)} title={node.path}>
          {open ? <ChevronDown className="tw" /> : <ChevronRight className="tw" />}
          <Folder className="fi" />
          <span className="nm">{node.name}</span>
          {n > 0 && <span className="ct">{n}</span>}
        </button>
        {open &&
          (node.children ?? []).map((c) => (
            <Node key={c.path} node={c} depth={depth + 1} expanded={expanded} onToggle={onToggle} onOpen={onOpen} />
          ))}
      </>
    )
  }
  const img = /\.(png|jpe?g|gif|webp|svg)$/i.test(node.name)
  return (
    <button className="tn file" style={pad} onClick={() => onOpen(node.path)} title={`${node.path} · ${fmtSize(node.size ?? 0)}`}>
      <span className="tw" />
      {img ? <Image className="fi" /> : <Doc className="fi" />}
      <span className="nm">{node.name}</span>
    </button>
  )
}

/* ---------------- conversations ---------------- */

function fmtWhen(ms: number) {
  const d = new Date(ms)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString()
}

function ConversationsView({ conversations, currentConversationId, running, onNewConversation, onOpenConversation, onDeleteConversation }: SideBarProps) {
  const [err, setErr] = useState<string | null>(null)
  const act = (p: Promise<void>) => p.then(() => setErr(null)).catch((e: unknown) => setErr(errText(e)))
  return (
    <>
      <div className="sbhead">
        Conversations
        <span className="grow" />
        <button className="ibtn" title="New conversation" aria-label="New conversation" onClick={() => act(onNewConversation())} disabled={running}>
          <Refresh />
        </button>
      </div>
      <div className="sbbody">
        {err && <div className="blocked">{err}</div>}
        {conversations.length === 0 && <p className="sbp dim">No conversations yet. The first prompt starts one.</p>}
        <div className="hits">
          {conversations.map((c) => (
            <div key={c.id} className={`hit ${c.id === currentConversationId ? 'on' : ''}`} title={`${c.title}\n${c.provider} · ${c.model}`}>
              <button className="grow hitmain" onClick={() => act(onOpenConversation(c.id))} disabled={running}>
                <Sparkle className="fi" />
                <span className="nm">{c.title}</span>
                <span className="pt">
                  {c.provider === 'anthropic' ? 'Claude' : 'Codex'} · {c.turns} {c.turns === 1 ? 'turn' : 'turns'}
                  {c.totalUsd !== undefined ? ` · $${c.totalUsd.toFixed(3)}` : ''} · {fmtWhen(c.updatedAt)}
                </span>
              </button>
              <button className="ibtn" title="Delete" aria-label="Delete conversation" onClick={() => act(onDeleteConversation(c.id))} disabled={running}>
                <Close />
              </button>
            </div>
          ))}
        </div>
      </div>
      <div className="sbnote">
        Each conversation keeps its own history with the provider it started on. Changing the provider starts a new one.
      </div>
    </>
  )
}

/* ---------------- search ---------------- */

function flatten(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    if (n.kind === 'file') out.push(n)
    else flatten(n.children ?? [], out)
  }
  return out
}

function SearchView({ tree, onOpenFile }: SideBarProps) {
  const [q, setQ] = useState('')
  const files = useMemo(() => flatten(tree), [tree])
  const hits = q.trim() ? files.filter((f) => f.path.toLowerCase().includes(q.toLowerCase())).slice(0, 200) : []
  return (
    <>
      <div className="sbhead">Search</div>
      <div className="sbbody">
        <input className="sbinput" placeholder="File name" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <div className="sbmeta">{q.trim() ? `${hits.length} of ${files.length} files` : `${files.length} files in the workspace`}</div>
        <div className="hits">
          {hits.map((f) => (
            <button key={f.path} className="hit" onClick={() => onOpenFile(f.path)} title={f.path}>
              <Doc className="fi" />
              <span className="nm">{f.name}</span>
              <span className="pt">{f.path}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

/* ---------------- source control ---------------- */

function GitView() {
  return (
    <>
      <div className="sbhead">Source Control</div>
      <div className="sbnote">
        Not in this version. Phase 0 proves the agent loop against KiCAD; commits, diffs and a branch picker come with
        the hardened workbench in phase 1.
      </div>
    </>
  )
}

/* ---------------- tools ---------------- */

function ToolView(props: SideBarProps & { tool: ToolDef }) {
  const { tool } = props
  if (tool.id === 'freecad') {
    return (
      <FreecadView
        tool={tool}
        freecad={props.freecad}
        lessons={props.lessons}
        notesVersion={props.notesVersion}
        onKeepLesson={props.onKeepLesson}
        onDiscardLesson={props.onDiscardLesson}
        onOpenFile={props.onOpenFile}
      />
    )
  }
  if (tool.id === 'ngspice') {
    return (
      <NgspiceView
        tool={tool}
        ngspice={props.ngspice}
        lessons={props.lessons}
        notesVersion={props.notesVersion}
        onKeepLesson={props.onKeepLesson}
        onDiscardLesson={props.onDiscardLesson}
        onOpenFile={props.onOpenFile}
      />
    )
  }
  if (tool.id === 'elmer') {
    return (
      <ElmerView
        tool={tool}
        elmer={props.elmer}
        lessons={props.lessons}
        notesVersion={props.notesVersion}
        onKeepLesson={props.onKeepLesson}
        onDiscardLesson={props.onDiscardLesson}
        onOpenFile={props.onOpenFile}
      />
    )
  }
  if (tool.id === 'openems') {
    return (
      <OpenemsView
        tool={tool}
        openems={props.openems}
        lessons={props.lessons}
        notesVersion={props.notesVersion}
        onKeepLesson={props.onKeepLesson}
        onDiscardLesson={props.onDiscardLesson}
        onOpenFile={props.onOpenFile}
      />
    )
  }
  if (tool.id !== 'kicad') {
    return (
      <>
        <div className="sbhead">
          {toolIcon(tool)} {tool.name}
          <span className="sbtag">phase {tool.phase}</span>
        </div>
        <div className="sbbody">
          <p className="sbp">{tool.role}</p>
          <p className="sbp">
            Not wired in this version. Phase {tool.phase} adds its install procedure and its MCP server. Its folders (
            <code>{tool.folder}/input</code>, <code>{tool.folder}/output</code>) already exist so hand-offs have a place
            to land.
          </p>
        </div>
      </>
    )
  }
  return (
    <KicadView
      tool={tool}
      kicad={props.kicad}
      mcp={props.mcp}
      info={props.info}
      onDetect={props.onDetect}
      onInstall={props.onInstall}
      onCancelInstall={props.onCancelInstall}
      onMcpStart={props.onMcpStart}
      onMcpStop={props.onMcpStop}
      lessons={props.lessons}
      notesVersion={props.notesVersion}
      onKeepLesson={props.onKeepLesson}
      onDiscardLesson={props.onDiscardLesson}
      onOpenFile={props.onOpenFile}
    />
  )
}

/* ---------------- settings ---------------- */

const PROVIDERS: { id: ProviderId; label: string; vendor: string; hint: string; signIn: string }[] = [
  { id: 'anthropic', label: 'Anthropic', vendor: 'Claude', hint: 'Runs on the Claude Agent SDK. Default model claude-opus-5-5.', signIn: 'Sign in with Claude' },
  { id: 'openai', label: 'OpenAI', vendor: 'Codex', hint: 'Runs on the Codex SDK. Default model gpt-6.1-sol.', signIn: 'Sign in with ChatGPT' },
]

function SettingsView({ settings, signIn, onUpdateSettings, onSetKey, onClearKey, onSignIn, onSubmitCode, onCancelSignIn, onSignOut, onChooseWorkspace }: SideBarProps) {
  const [keyDraft, setKeyDraft] = useState('')
  const [codeDraft, setCodeDraft] = useState('')
  const [signInUrl, setSignInUrl] = useState<string | null>(null)
  const [modelDraft, setModelDraft] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const p = settings?.provider ?? 'anthropic'
  const storedModel = settings?.models[p] ?? ''
  useEffect(() => setModelDraft(storedModel), [storedModel, p])
  if (!settings) return <div className="sbhead">Settings</div>
  const pr = PROVIDERS.find((x) => x.id === p)!
  const authMode = settings.auth[p]
  const signInOffered = settings.signInApproved[p]

  const report = (fn: () => Promise<unknown>, okMsg?: string) =>
    fn()
      .then(() => setMsg(okMsg ?? null))
      .catch((err: unknown) => setMsg(errText(err)))

  function saveKey() {
    void report(async () => {
      await onSetKey(p, keyDraft)
      setKeyDraft('')
    }, 'Key stored in the system secure store.')
  }

  function submitCode() {
    void report(async () => {
      await onSubmitCode(p, codeDraft)
      setCodeDraft('')
    }, 'Code sent. Waiting for the sign-in to finish.')
  }
  const signingIn = signIn?.provider === p && signIn.state === 'waiting'

  function saveModel() {
    const m = modelDraft.trim()
    if (!m || m === storedModel) return
    void report(() => onUpdateSettings({ models: { ...settings!.models, [p]: m } }), 'Model saved. The next message starts a new conversation.')
  }

  return (
    <>
      <div className="sbhead">Settings</div>
      <div className="sbbody">
        <div className="sbtitle static">MODEL PROVIDER</div>
        <div className="seg">
          {PROVIDERS.map((x) => (
            <button key={x.id} className={p === x.id ? 'on' : ''} onClick={() => void report(() => onUpdateSettings({ provider: x.id }))}>
              {x.label}
            </button>
          ))}
        </div>
        <label className="field">
          <span>Model</span>
          <input
            className="sbinput"
            value={modelDraft}
            onChange={(e) => setModelDraft(e.target.value)}
            onBlur={saveModel}
            onKeyDown={(e) => e.key === 'Enter' && saveModel()}
          />
        </label>
        <div className="sbmeta">{pr.hint}</div>

        <div className="sbtitle static" style={{ marginTop: 14 }}>
          ACCESS · {pr.label.toUpperCase()}
        </div>
        {signInOffered && (
          <div className="seg">
            <button className={authMode === 'api_key' ? 'on' : ''} onClick={() => void report(() => onUpdateSettings({ auth: { ...settings.auth, [p]: 'api_key' } }))}>
              API key
            </button>
            <button className={authMode === 'sign_in' ? 'on' : ''} onClick={() => void report(() => onUpdateSettings({ auth: { ...settings.auth, [p]: 'sign_in' } }))}>
              {pr.signIn}
            </button>
          </div>
        )}
        {!settings.secureStorage && (
          <div className="blocked">This system offers no secure key store, so keys cannot be saved here.</div>
        )}
        {authMode === 'api_key' || !signInOffered ? (
          <>
            <div className="keyrow">
              <Key className="ki" />
              <span className={settings.hasKey[p] ? 'okline' : 'dim'}>{settings.hasKey[p] ? 'A key is stored' : 'No key stored'}</span>
              {settings.hasKey[p] && (
                <button className="linkbtn" onClick={() => void report(() => onClearKey(p))}>
                  remove
                </button>
              )}
            </div>
            <label className="field">
              <span>{settings.hasKey[p] ? 'Replace key' : 'Paste key'}</span>
              <input
                className="sbinput"
                type="password"
                placeholder={p === 'anthropic' ? 'sk-ant-…' : 'sk-…'}
                value={keyDraft}
                disabled={!settings.secureStorage}
                onChange={(e) => setKeyDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && saveKey()}
              />
            </label>
            <div className="btnrow">
              <button className="sbbtn" disabled={!keyDraft.trim() || !settings.secureStorage} onClick={saveKey}>
                Save key
              </button>
            </div>
            <p className="sbp dim">
              The key is encrypted by the operating system before it is written, and it only ever leaves this machine in
              requests to {pr.label}.
            </p>
          </>
        ) : (
          <>
            <div className="keyrow">
              <Key className="ki" />
              <span className={settings.hasToken[p] ? 'okline' : 'dim'}>
                {settings.hasToken[p] ? `Signed in to ${pr.vendor} on this machine` : signingIn ? 'Sign-in in progress' : `Not signed in to ${pr.vendor}`}
              </span>
              {settings.hasToken[p] && (
                <button className="linkbtn" onClick={() => void report(() => onSignOut(p))}>
                  sign out
                </button>
              )}
            </div>
            {!settings.hasToken[p] && !signingIn && (
              <div className="btnrow">
                <button
                  className="sbbtn"
                  onClick={() =>
                    void report(async () => {
                      const r = await onSignIn(p)
                      setSignInUrl(r.url)
                      setMsg(r.message)
                    })
                  }
                >
                  {pr.signIn}
                </button>
              </div>
            )}
            {signingIn && (
              <>
                <p className="sbp">
                  {signIn?.message}{' '}
                  {(signIn?.url ?? signInUrl) && (
                    <a href={signIn?.url ?? signInUrl ?? '#'} target="_blank" rel="noreferrer">
                      Open the sign-in page again
                    </a>
                  )}
                </p>
                {p === 'anthropic' && (
                  <>
                    <label className="field">
                      <span>Paste the code the browser shows</span>
                      <input className="sbinput" value={codeDraft} onChange={(e) => setCodeDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submitCode()} />
                    </label>
                    <div className="btnrow">
                      <button className="sbbtn" disabled={!codeDraft.trim()} onClick={submitCode}>
                        Send code
                      </button>
                      <button className="sbbtn ghost" onClick={() => void report(() => onCancelSignIn(p))}>
                        Cancel
                      </button>
                    </div>
                  </>
                )}
                {p === 'openai' && (
                  <div className="btnrow">
                    <button className="sbbtn ghost" onClick={() => void report(() => onCancelSignIn(p))}>
                      Cancel
                    </button>
                  </div>
                )}
              </>
            )}
            {signIn?.provider === p && signIn.state === 'failed' && <div className="blocked">{signIn.message}</div>}
            <p className="sbp dim">
              Sign-in is per person and per machine, kept in the IDE's own folder. {pr.vendor} and the other provider are
              signed in separately.
            </p>
          </>
        )}
        {msg && <div className="sbmeta">{msg}</div>}

        <div className="sbtitle static" style={{ marginTop: 14 }}>
          TOOL CALLS
        </div>
        <div className="seg">
          <button
            className={settings.approval[p] === 'auto' ? 'on' : ''}
            onClick={() => void report(() => onUpdateSettings({ approval: { ...settings.approval, [p]: 'auto' } }))}
          >
            Run on their own
          </button>
          <button
            className={settings.approval[p] === 'ask' ? 'on' : ''}
            disabled={p === 'openai'}
            title={p === 'openai' ? 'Not available with Codex yet' : undefined}
            onClick={() => void report(() => onUpdateSettings({ approval: { ...settings.approval, [p]: 'ask' } }))}
          >
            Ask me first
          </button>
        </div>
        <p className="sbp dim">
          {p === 'openai' ? 'Codex runs KiCAD tool calls without asking; per-call approval is not available on its side.' : 'With "Ask me first", every KiCAD tool call waits for Allow or Deny in the conversation.'}
        </p>

        <div className="sbtitle static" style={{ marginTop: 14 }}>
          WORKSPACE
        </div>
        <div className="mono wrap">{settings.workspace}</div>
        <div className="btnrow">
          <button className="sbbtn ghost" onClick={() => void onChooseWorkspace()}>
            Choose folder…
          </button>
        </div>
        <p className="sbp dim">
          One folder per tool, each with <code>input</code> and <code>output</code>. Created on the spot if missing.
        </p>
        <div className="sbmeta">Settings file: {settings.settingsPath}</div>
        <div className="sbmeta">{pr.vendor} home: {settings.vendorHome[p]}</div>
      </div>
    </>
  )
}

export { TOOLS }
