/**
 * The ngspice tab (phase 3). The same readiness states as the KiCAD and
 * FreeCAD tabs, with the one difference the tool has: ngspice ships no
 * installer on Windows, so the IDE unpacks the official archive into a folder
 * of its own, with no administrator prompt and no all-users option.
 *
 * Under it, the IDE's own ngspice server (health check and tool count) and
 * the tool's experience folder, shared with the other tabs.
 */
import { useEffect, useState } from 'react'
import type { NgspiceStatus } from '../../../../installers/types'
import type { McpStatus } from '../../../../mcp-servers/kicad/types'
import { errText } from '../errors'
import type { ToolDef } from '../tools'
import { toolIcon } from './ActivityBar'
import { Check, Refresh, Warn } from './icons'
import { Experience } from './KicadView'

interface Props {
  tool: ToolDef
  ngspice: NgspiceStatus | null
  lessons: string[]
  notesVersion: number
  onKeepLesson(line: string): Promise<void>
  onDiscardLesson(line: string): void
  onOpenFile(path: string): void
}

function fmtMB(n: number) {
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function fmtRate(bps: number) {
  return bps >= 1024 * 1024 ? `${(bps / 1024 / 1024).toFixed(1)} MB/s` : `${(bps / 1024).toFixed(0)} KB/s`
}

export function NgspiceView({ tool, ngspice, lessons, notesVersion, onKeepLesson, onDiscardLesson, onOpenFile }: Props) {
  const api = window.pallas
  const [err, setErr] = useState<string | null>(null)
  const [server, setServer] = useState<McpStatus | null>(null)
  useEffect(() => {
    void api.ngspice.serverStatus().then(setServer)
    return api.ngspice.onServerStatus(setServer)
  }, [api])

  const state = ngspice?.state ?? 'probing'
  const install = ngspice?.install ?? null
  const busy = state === 'probing' || state === 'installing' || state === 'preparing'
  const act = (p: Promise<unknown>) => p.then(() => setErr(null)).catch((e: unknown) => setErr(errText(e)))
  const detect = () => void act(api.ngspice.detect())

  const tag =
    state === 'ready'
      ? { cls: 'ok', text: `release ${install?.version ?? '?'}` }
      : state === 'probing'
        ? { cls: '', text: 'probing…' }
        : state === 'installing'
          ? { cls: '', text: 'installing…' }
          : state === 'wrong_version'
            ? { cls: 'warn', text: `release ${install?.version ?? '?'} unsupported` }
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

        {state === 'probing' && <p className="sbp dim">Looking for ngspice…</p>}

        {state === 'missing' && install && (
          <div className="install">
            <div className="ititle">
              <Warn /> ngspice is not installed
            </div>
            <p className="sbp">{install.installHint}</p>
            {install.platform === 'win32' && (
              <div className="btnrow">
                <button className="sbbtn" onClick={() => void act(api.ngspice.install())}>
                  Install ngspice for me
                </button>
              </div>
            )}
            <p className="sbp dim">
              The IDE downloads the official 64-bit archive from ngspice’s SourceForge page, checks it against the
              checksum the IDE knows for that release, and unpacks it into a folder of its own under your user profile.
              There is no installer and no administrator prompt. Nothing is bundled with the IDE.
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

        {state === 'installing' && ngspice && (
          <div className="install busy">
            <div className="ititle">
              <Refresh /> {ngspice.progress?.phase === 'downloading' ? 'Downloading ngspice' : ngspice.progress?.phase === 'installing' ? 'Unpacking ngspice' : ngspice.progress?.phase === 'verifying' ? 'Checking the archive' : 'Preparing the install'}
            </div>
            <p className="sbp">{ngspice.progress?.message ?? ngspice.message}</p>
            <div className={`progress ${ngspice.progress?.percent === undefined ? 'indeterminate' : ''}`}>
              <i style={{ width: `${ngspice.progress?.percent ?? 30}%` }} />
            </div>
            {ngspice.progress?.phase === 'downloading' && ngspice.progress.bytes !== undefined && (
              <div className="pmeta">
                <span>
                  {fmtMB(ngspice.progress.bytes)}
                  {ngspice.progress.total ? ` of ${fmtMB(ngspice.progress.total)}` : ''}
                </span>
                <span>{ngspice.progress.bytesPerSec ? fmtRate(ngspice.progress.bytesPerSec) : ''}</span>
              </div>
            )}
            <div className="btnrow">
              <button className="sbbtn ghost" onClick={() => void act(api.ngspice.cancelInstall())}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {(state === 'wrong_version' || state === 'error') && ngspice && (
          <div className="install bad">
            <div className="ititle">
              <Warn /> {state === 'wrong_version' ? 'Unsupported ngspice release' : 'ngspice is not ready'}
            </div>
            <p className="sbp">{ngspice.message}</p>
            <div className="btnrow">
              <button className="sbbtn" onClick={detect}>
                Try again
              </button>
              {install?.platform === 'win32' && (
                <button className="sbbtn ghost" onClick={() => void act(api.ngspice.install())}>
                  Install the current release for me
                </button>
              )}
            </div>
          </div>
        )}

        {install?.found && state !== 'installing' && (
          <dl className="kv">
            <dt>Release</dt>
            <dd>{install.version ?? 'unknown'}</dd>
            <dt>Command</dt>
            <dd className="mono">{install.exePath}</dd>
            <dt>Folder</dt>
            <dd className="mono">{install.root}</dd>
          </dl>
        )}

        <div className="sbtitle static" style={{ marginTop: 12 }}>
          MCP SERVER
          <span className="ct">{server?.state ?? 'stopped'}</span>
        </div>
        <p className="sbp dim">
          The IDE’s own server: it writes a batch deck, runs ngspice as a separate process in the run’s folder, and reads
          the raw files and the log back. One raw file per analysis; each opens here as a waveform.
        </p>
        <dl className="kv">
          <dt>State</dt>
          <dd>
            {server?.state === 'ready' && (
              <span className="okline">
                <Check /> connected, {server.toolCount} tools
              </span>
            )}
            {server?.state === 'starting' && 'starting…'}
            {(!server || server.state === 'stopped') && (state === 'ready' ? 'stopped (starts with the first prompt)' : 'waiting for ngspice')}
            {server?.state === 'error' && <span className="errline">{server.error}</span>}
          </dd>
          <dt>Server</dt>
          <dd className="mono">
            {ngspice?.serverEntry}
            {ngspice && !ngspice.serverBundled && <span className="errline"> (missing)</span>}
          </dd>
        </dl>
        <div className="btnrow">
          {server?.state === 'ready' ? (
            <button className="sbbtn ghost" onClick={() => void act(api.ngspice.serverStop())}>
              Stop server
            </button>
          ) : (
            <button className="sbbtn" onClick={() => void act(api.ngspice.serverStart())} disabled={server?.state === 'starting' || state !== 'ready'}>
              Start server
            </button>
          )}
        </div>
        <Experience tool="ngspice" version={notesVersion} lessons={lessons} onKeep={onKeepLesson} onDiscard={onDiscardLesson} onOpenFile={onOpenFile} />
      </div>
    </>
  )
}
