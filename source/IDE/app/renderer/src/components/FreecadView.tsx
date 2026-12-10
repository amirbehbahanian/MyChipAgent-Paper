/**
 * The FreeCAD tab (phase 2). The same readiness states as the KiCAD tab,
 * with one block the KiCAD tab does not have: the FreeCAD window the IDE owns
 * (the vendor addon runs inside it), with start and stop buttons and the
 * measured time to its first answer.
 *
 * Under it, the person's notes on driving FreeCAD through the agent
 * (`freecad/NOTES.md`), shared with the KiCAD tab's Notes component.
 */
import { useEffect, useState } from 'react'
import type { FreecadStatus, InstallMode } from '../../../../installers/types'
import type { FreecadProcessStatus } from '../../../../mcp-servers/freecad/process'
import type { McpStatus } from '../../../../mcp-servers/kicad/types'
import { errText } from '../errors'
import type { ToolDef } from '../tools'
import { toolIcon } from './ActivityBar'
import { Check, Refresh, Warn } from './icons'
import { Experience } from './KicadView'

interface Props {
  tool: ToolDef
  freecad: FreecadStatus | null
  lessons: string[]
  notesVersion: number
  onKeepLesson(line: string): Promise<void>
  onDiscardLesson(line: string): void
  onOpenFile(path: string): void
}

function fmtMB(n: number) {
  return `${(n / 1024 / 1024).toFixed(0)} MB`
}

function fmtRate(bps: number) {
  return bps >= 1024 * 1024 ? `${(bps / 1024 / 1024).toFixed(1)} MB/s` : `${(bps / 1024).toFixed(0)} KB/s`
}

export function FreecadView({ tool, freecad, lessons, notesVersion, onKeepLesson, onDiscardLesson, onOpenFile }: Props) {
  const api = window.pallas
  const [err, setErr] = useState<string | null>(null)
  const [server, setServer] = useState<McpStatus | null>(null)
  const [proc, setProc] = useState<FreecadProcessStatus | null>(null)
  const [busyBtn, setBusyBtn] = useState(false)
  useEffect(() => {
    void api.freecad.serverStatus().then(setServer)
    void api.freecad.processStatus().then(setProc)
    const offs = [api.freecad.onServerStatus(setServer), api.freecad.onProcess(setProc)]
    return () => offs.forEach((off) => off())
  }, [api])

  const state = freecad?.state ?? 'probing'
  const install = freecad?.install ?? null
  const busy = state === 'probing' || state === 'installing' || state === 'preparing'
  const act = (p: Promise<unknown>) =>
    p
      .then(() => setErr(null))
      .catch((e: unknown) => setErr(errText(e)))
      .finally(() => setBusyBtn(false))
  const detect = () => void act(api.freecad.detect())

  const tag =
    state === 'ready'
      ? { cls: 'ok', text: `v${install?.version ?? '?'}` }
      : state === 'probing'
        ? { cls: '', text: 'probing…' }
        : state === 'installing'
          ? { cls: '', text: 'installing…' }
          : state === 'preparing'
            ? { cls: '', text: 'preparing…' }
            : state === 'wrong_version'
              ? { cls: 'warn', text: `v${install?.version ?? '?'} unsupported` }
              : state === 'error'
                ? { cls: 'warn', text: 'not ready' }
                : { cls: '', text: 'optional, not found' }

  return (
    <>
      <div className="sbhead">
        {toolIcon(tool)} {tool.name}
        <span className={`sbtag ${tag.cls}`}>{tag.text}</span>
        <span className="grow" />
        <button className="ibtn" title="Probe again" aria-label="Probe again" onClick={detect} disabled={busy}>
          <Refresh />
        </button>
      </div>
      <div className="sbbody">
        <p className="sbp">{tool.role}</p>
        {err && <div className="blocked">{err}</div>}

        {state === 'probing' && <p className="sbp dim">Looking for FreeCAD…</p>}

        {state === 'missing' && install && (
          <div className="install">
            <div className="ititle">
              <Warn /> FreeCAD is not installed
            </div>
            <p className="sbp">{install.installHint}</p>
            {install.platform === 'win32' && (
              <div className="btnrow">
                <button className="sbbtn" onClick={() => void act(api.freecad.install('currentuser'))}>
                  Install FreeCAD 1.1 for me
                </button>
                <button className="sbbtn ghost" title="Installs under Program Files and asks for administrator approval" onClick={() => void act(api.freecad.install('allusers'))}>
                  For all users…
                </button>
              </div>
            )}
            <p className="sbp dim">
              The IDE downloads FreeCAD’s own installer from its GitHub release, checks it against the checksum
              FreeCAD publishes, and runs it silently. FreeCAD’s installer asks Windows for administrator rights
              even for a per-user install, so expect one prompt. Nothing is bundled with the IDE.
            </p>
            <div className="sbmeta">Looked in:</div>
            <ul className="paths">
              {install.searched.map((p) => (
                <li key={p} className="mono">
                  {p}
                </li>
              ))}
            </ul>
          </div>
        )}

        {state === 'installing' && freecad && (
          <div className="install busy">
            <div className="ititle">
              <Refresh /> {freecad.progress?.phase === 'downloading' ? 'Downloading FreeCAD' : freecad.progress?.phase === 'installing' ? 'Installing FreeCAD' : freecad.progress?.phase === 'verifying' ? 'Checking the installer' : 'Preparing the install'}
            </div>
            <p className="sbp">{freecad.progress?.message ?? freecad.message}</p>
            <div className={`progress ${freecad.progress?.percent === undefined ? 'indeterminate' : ''}`}>
              <i style={{ width: `${freecad.progress?.percent ?? 30}%` }} />
            </div>
            {freecad.progress?.phase === 'downloading' && freecad.progress.bytes !== undefined && (
              <div className="pmeta">
                <span>
                  {fmtMB(freecad.progress.bytes)}
                  {freecad.progress.total ? ` of ${fmtMB(freecad.progress.total)}` : ''}
                </span>
                <span>{freecad.progress.bytesPerSec ? fmtRate(freecad.progress.bytesPerSec) : ''}</span>
              </div>
            )}
            <div className="btnrow">
              <button className="sbbtn ghost" onClick={() => void act(api.freecad.cancelInstall())}>
                Cancel
              </button>
            </div>
            {freecad.progress?.phase === 'installing' && (
              <p className="sbp dim">The installer runs in the background; this panel updates when FreeCADCmd appears.</p>
            )}
          </div>
        )}

        {state === 'preparing' && freecad && (
          <div className="install busy">
            <div className="ititle">
              <Refresh /> Preparing FreeCAD’s Python
            </div>
            <p className="sbp">{freecad.message}</p>
            <div className="progress indeterminate">
              <i />
            </div>
            <p className="sbp dim">
              The mechanical tools need two Python packages FreeCAD does not ship. They are installed into a folder
              the IDE owns, never into FreeCAD itself. Progress lines are in the Output panel.
            </p>
          </div>
        )}

        {(state === 'wrong_version' || state === 'error') && freecad && (
          <div className="install bad">
            <div className="ititle">
              <Warn /> {state === 'wrong_version' ? 'Unsupported FreeCAD version' : 'FreeCAD is not ready'}
            </div>
            <p className="sbp">{freecad.message}</p>
            <div className="btnrow">
              <button className="sbbtn" onClick={detect}>
                Try again
              </button>
              {install?.platform === 'win32' && (state === 'wrong_version' || !install.found) && (
                <button className="sbbtn ghost" onClick={() => void act(api.freecad.install('currentuser'))}>
                  Install FreeCAD 1.1 for me
                </button>
              )}
            </div>
          </div>
        )}

        {install?.found && state !== 'installing' && (
          <dl className="kv">
            <dt>Version</dt>
            <dd>{install.version ?? 'unknown'}</dd>
            <dt>Command</dt>
            <dd className="mono">{install.cmdPath}</dd>
            <dt>Window</dt>
            <dd className="mono">{install.guiPath ?? 'not found beside FreeCADCmd'}</dd>
            <dt>Python</dt>
            <dd className="mono">{install.pythonExe ?? 'not found beside FreeCADCmd'}</dd>
            {freecad?.python && (
              <>
                <dt>Packages</dt>
                <dd>
                  {freecad.python.ok ? (
                    <span className="okline">
                      <Check /> {freecad.python.detail}
                    </span>
                  ) : (
                    <span className="errline">{freecad.python.detail}</span>
                  )}
                </dd>
              </>
            )}
          </dl>
        )}

        <div className="sbtitle static" style={{ marginTop: 12 }}>
          FREECAD WINDOW
          <span className="ct">{proc?.state ?? 'stopped'}</span>
        </div>
        <p className="sbp dim">
          The FreeCAD tools run inside a FreeCAD window the IDE starts minimised, with its own settings and the
          IDE’s copy of the addon. It starts with the first prompt and closes with the IDE. Your own FreeCAD
          settings are not touched.
        </p>
        <dl className="kv">
          <dt>State</dt>
          <dd>
            {proc?.state === 'running' && (
              <span className="okline">
                <Check /> {proc.external ? 'another FreeCAD with the addon is answering' : `running${proc.pid ? `, PID ${proc.pid}` : ''}`}
                {proc.startMs ? `, answered after ${(proc.startMs / 1000).toFixed(1)} s` : ''}
              </span>
            )}
            {proc?.state === 'starting' && 'starting…'}
            {(!proc || proc.state === 'stopped') && (state === 'ready' ? 'stopped (starts with the first prompt)' : 'waiting for FreeCAD')}
            {proc?.state === 'error' && <span className="errline">{proc.error}</span>}
          </dd>
        </dl>
        <div className="btnrow">
          {proc?.state === 'running' ? (
            <button className="sbbtn ghost" disabled={busyBtn} onClick={() => (setBusyBtn(true), void act(api.freecad.stopWindow()))}>
              Stop window
            </button>
          ) : (
            <button className="sbbtn" disabled={busyBtn || proc?.state === 'starting' || state !== 'ready'} onClick={() => (setBusyBtn(true), void act(api.freecad.startWindow()))}>
              Start window
            </button>
          )}
        </div>

        <div className="sbtitle static" style={{ marginTop: 12 }}>
          MCP SERVER
          <span className="ct">{server?.state ?? 'stopped'}</span>
        </div>
        <dl className="kv">
          <dt>State</dt>
          <dd>
            {server?.state === 'ready' && (
              <span className="okline">
                <Check /> connected, {server.toolCount} tools
              </span>
            )}
            {server?.state === 'starting' && 'starting…'}
            {(!server || server.state === 'stopped') && (state === 'ready' ? 'stopped (starts with the first prompt)' : 'waiting for FreeCAD')}
            {server?.state === 'error' && <span className="errline">{server.error}</span>}
          </dd>
          <dt>Server</dt>
          <dd className="mono">
            {freecad?.serverSrc}
            {freecad && !freecad.serverBundled && <span className="errline"> (missing)</span>}
          </dd>
        </dl>
        <div className="btnrow">
          {server?.state === 'ready' ? (
            <button className="sbbtn ghost" onClick={() => void act(api.freecad.serverStop())}>
              Stop server
            </button>
          ) : (
            <button className="sbbtn" onClick={() => void act(api.freecad.serverStart())} disabled={server?.state === 'starting' || state !== 'ready'}>
              Start server
            </button>
          )}
        </div>
        <Experience tool="freecad" version={notesVersion} lessons={lessons} onKeep={onKeepLesson} onDiscard={onDiscardLesson} onOpenFile={onOpenFile} />
      </div>
    </>
  )
}

export type { InstallMode }
