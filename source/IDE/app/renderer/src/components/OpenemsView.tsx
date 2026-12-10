/**
 * The openEMS tab (phase 5). The same readiness states as the Elmer tab:
 * openEMS ships its Windows build as a zip, so the IDE unpacks it into a
 * folder of its own, sets up its own Python beside it (python.org's
 * embeddable package with the openEMS modules and gerber2ems), and never asks
 * for administrator rights.
 *
 * Under it, the IDE's own openEMS server (health check and tool count) and
 * the tool's experience folder, shared with the other tabs.
 */
import { useEffect, useState } from 'react'
import type { OpenemsStatus } from '../../../../installers/types'
import type { McpStatus } from '../../../../mcp-servers/kicad/types'
import { errText } from '../errors'
import type { ToolDef } from '../tools'
import { toolIcon } from './ActivityBar'
import { Check, Refresh, Warn } from './icons'
import { Experience } from './KicadView'

interface Props {
  tool: ToolDef
  openems: OpenemsStatus | null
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

export function OpenemsView({ tool, openems, lessons, notesVersion, onKeepLesson, onDiscardLesson, onOpenFile }: Props) {
  const api = window.pallas
  const [err, setErr] = useState<string | null>(null)
  const [server, setServer] = useState<McpStatus | null>(null)
  useEffect(() => {
    void api.openems.serverStatus().then(setServer)
    return api.openems.onServerStatus(setServer)
  }, [api])

  const state = openems?.state ?? 'probing'
  const install = openems?.install ?? null
  const busy = state === 'probing' || state === 'installing' || state === 'preparing'
  const act = (p: Promise<unknown>) => p.then(() => setErr(null)).catch((e: unknown) => setErr(errText(e)))
  const detect = () => void act(api.openems.detect())
  const pythonMissing = Boolean(install?.found && (!install.python.found || !install.python.packagesOk))

  const tag =
    state === 'ready'
      ? { cls: 'ok', text: `openEMS ${install?.version ?? '?'}` }
      : state === 'probing'
        ? { cls: '', text: 'probing…' }
        : state === 'installing'
          ? { cls: '', text: 'installing…' }
          : state === 'wrong_version'
            ? { cls: 'warn', text: `${install?.version ?? '?'} unsupported` }
            : state === 'error'
              ? { cls: 'warn', text: 'not ready' }
              : pythonMissing
                ? { cls: 'warn', text: 'Python not set up' }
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

        {state === 'probing' && <p className="sbp dim">Looking for openEMS and the IDE’s Python for it…</p>}

        {state === 'missing' && install && (
          <div className="install">
            <div className="ititle">
              <Warn /> {pythonMissing ? 'The IDE’s Python for openEMS is not set up' : 'openEMS is not installed'}
            </div>
            <p className="sbp">{install.installHint}</p>
            {install.platform === 'win32' && (
              <div className="btnrow">
                <button className="sbbtn" onClick={() => void act(api.openems.install())}>
                  {pythonMissing ? 'Finish the setup for me' : 'Install openEMS for me'}
                </button>
              </div>
            )}
            <p className="sbp dim">
              The IDE downloads openEMS’s official Windows build (about 65 MB) from its GitHub release page, python.org’s
              embeddable Python (11 MB) and the Python packages the field solver and gerber2ems need (about 400 MB from
              PyPI), checks each download against the checksum the IDE knows, and sets them up in folders of their own
              under your user profile. There is no installer and no administrator prompt. About 650 MB on disk; the
              package step takes a few minutes.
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

        {state === 'installing' && openems && (
          <div className="install busy">
            <div className="ititle">
              <Refresh />{' '}
              {openems.progress?.phase === 'downloading' ? 'Downloading' : openems.progress?.phase === 'installing' ? 'Setting up' : openems.progress?.phase === 'verifying' ? 'Checking a download' : 'Preparing the install'}
            </div>
            <p className="sbp">{openems.progress?.message ?? openems.message}</p>
            <div className={`progress ${openems.progress?.percent === undefined ? 'indeterminate' : ''}`}>
              <i style={{ width: `${openems.progress?.percent ?? 30}%` }} />
            </div>
            {openems.progress?.phase === 'downloading' && openems.progress.bytes !== undefined && (
              <div className="pmeta">
                <span>
                  {fmtMB(openems.progress.bytes)}
                  {openems.progress.total ? ` of ${fmtMB(openems.progress.total)}` : ''}
                </span>
                <span>{openems.progress.bytesPerSec ? fmtRate(openems.progress.bytesPerSec) : ''}</span>
              </div>
            )}
            <div className="btnrow">
              <button className="sbbtn ghost" onClick={() => void act(api.openems.cancelInstall())}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {(state === 'wrong_version' || state === 'error') && openems && (
          <div className="install bad">
            <div className="ititle">
              <Warn /> {state === 'wrong_version' ? 'Unsupported release' : 'openEMS is not ready'}
            </div>
            <p className="sbp">{openems.message}</p>
            <div className="btnrow">
              <button className="sbbtn" onClick={detect}>
                Try again
              </button>
              {install?.platform === 'win32' && (
                <button className="sbbtn ghost" onClick={() => void act(api.openems.install())}>
                  Install the current release for me
                </button>
              )}
            </div>
          </div>
        )}

        {install?.found && state !== 'installing' && (
          <dl className="kv">
            <dt>openEMS</dt>
            <dd>{install.version ?? 'unknown'}</dd>
            <dt>Solver</dt>
            <dd className="mono">{install.exePath}</dd>
            <dt>Python</dt>
            <dd>{install.python.found ? `${install.python.version ?? 'unknown'}, ${install.python.packagesOk ? 'packages ready' : `packages missing: ${install.python.missing.join(', ')}`}` : 'not set up'}</dd>
            {install.python.exePath && (
              <>
                <dt>Interpreter</dt>
                <dd className="mono">{install.python.exePath}</dd>
              </>
            )}
          </dl>
        )}

        <div className="sbtitle static" style={{ marginTop: 12 }}>
          MCP SERVER
          <span className="ct">{server?.state ?? 'stopped'}</span>
        </div>
        <p className="sbp dim">
          The IDE’s own server: it reads the board with KiCAD’s Python, cuts the region around the ports and rasterises its
          copper, checks each port sits on a trace over a solid plane, builds the geometry and mesh with gerber2ems, runs
          openEMS as a separate process, and reads the result back. Each run’s report opens here as S-parameter and
          impedance plots.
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
            {(!server || server.state === 'stopped') && (state === 'ready' ? 'stopped (starts with the first prompt)' : 'waiting for openEMS')}
            {server?.state === 'error' && <span className="errline">{server.error}</span>}
          </dd>
          <dt>Server</dt>
          <dd className="mono">
            {openems?.serverEntry}
            {openems && !openems.serverBundled && <span className="errline"> (missing)</span>}
          </dd>
        </dl>
        <div className="btnrow">
          {server?.state === 'ready' ? (
            <button className="sbbtn ghost" onClick={() => void act(api.openems.serverStop())}>
              Stop server
            </button>
          ) : (
            <button className="sbbtn" onClick={() => void act(api.openems.serverStart())} disabled={server?.state === 'starting' || state !== 'ready'}>
              Start server
            </button>
          )}
        </div>
        <Experience tool="openems" version={notesVersion} lessons={lessons} onKeep={onKeepLesson} onDiscard={onDiscardLesson} onOpenFile={onOpenFile} />
      </div>
    </>
  )
}
