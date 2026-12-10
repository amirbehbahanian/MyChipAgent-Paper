/**
 * The Elmer FEM tab (phase 4). The same readiness states as the ngspice tab:
 * Elmer ships its Windows build as a zip, so the IDE unpacks it into a folder
 * of its own, with no administrator prompt. Gmsh, the mesher, is part of the
 * same install and is reused from FreeCAD's bundle when FreeCAD is present.
 *
 * Under it, the IDE's own Elmer server (health check and tool count) and the
 * tool's experience folder, shared with the other tabs.
 */
import { useEffect, useState } from 'react'
import type { ElmerStatus } from '../../../../installers/types'
import type { McpStatus } from '../../../../mcp-servers/kicad/types'
import { errText } from '../errors'
import type { ToolDef } from '../tools'
import { toolIcon } from './ActivityBar'
import { Check, Refresh, Warn } from './icons'
import { Experience } from './KicadView'

interface Props {
  tool: ToolDef
  elmer: ElmerStatus | null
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

export function ElmerView({ tool, elmer, lessons, notesVersion, onKeepLesson, onDiscardLesson, onOpenFile }: Props) {
  const api = window.pallas
  const [err, setErr] = useState<string | null>(null)
  const [server, setServer] = useState<McpStatus | null>(null)
  useEffect(() => {
    void api.elmer.serverStatus().then(setServer)
    return api.elmer.onServerStatus(setServer)
  }, [api])

  const state = elmer?.state ?? 'probing'
  const install = elmer?.install ?? null
  const busy = state === 'probing' || state === 'installing' || state === 'preparing'
  const act = (p: Promise<unknown>) => p.then(() => setErr(null)).catch((e: unknown) => setErr(errText(e)))
  const detect = () => void act(api.elmer.detect())
  const gmshMissing = Boolean(install?.found && !install.gmsh.found)

  const tag =
    state === 'ready'
      ? { cls: 'ok', text: `Elmer ${install?.version ?? '?'}` }
      : state === 'probing'
        ? { cls: '', text: 'probing…' }
        : state === 'installing'
          ? { cls: '', text: 'installing…' }
          : state === 'wrong_version'
            ? { cls: 'warn', text: `${install?.version ?? '?'} unsupported` }
            : state === 'error'
              ? { cls: 'warn', text: 'not ready' }
              : gmshMissing
                ? { cls: 'warn', text: 'Gmsh missing' }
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

        {state === 'probing' && <p className="sbp dim">Looking for Elmer and Gmsh…</p>}

        {state === 'missing' && install && (
          <div className="install">
            <div className="ititle">
              <Warn /> {gmshMissing ? 'Gmsh, the mesher, is not installed' : 'Elmer is not installed'}
            </div>
            <p className="sbp">{install.installHint}</p>
            {install.platform === 'win32' && (
              <div className="btnrow">
                <button className="sbbtn" onClick={() => void act(api.elmer.install())}>
                  {gmshMissing ? 'Install Gmsh for me' : 'Install Elmer and Gmsh for me'}
                </button>
              </div>
            )}
            <p className="sbp dim">
              The IDE downloads Elmer’s official Windows build without the window (about 124 MB) from the project’s file
              server and Gmsh (about 37 MB) from gmsh.info, checks each against the checksum the IDE knows for that
              release, and unpacks them into folders of their own under your user profile. There is no installer and no
              administrator prompt. A Gmsh already on the machine, including the one FreeCAD bundles, is reused.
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

        {state === 'installing' && elmer && (
          <div className="install busy">
            <div className="ititle">
              <Refresh />{' '}
              {elmer.progress?.phase === 'downloading' ? 'Downloading' : elmer.progress?.phase === 'installing' ? 'Unpacking' : elmer.progress?.phase === 'verifying' ? 'Checking the archive' : 'Preparing the install'}
            </div>
            <p className="sbp">{elmer.progress?.message ?? elmer.message}</p>
            <div className={`progress ${elmer.progress?.percent === undefined ? 'indeterminate' : ''}`}>
              <i style={{ width: `${elmer.progress?.percent ?? 30}%` }} />
            </div>
            {elmer.progress?.phase === 'downloading' && elmer.progress.bytes !== undefined && (
              <div className="pmeta">
                <span>
                  {fmtMB(elmer.progress.bytes)}
                  {elmer.progress.total ? ` of ${fmtMB(elmer.progress.total)}` : ''}
                </span>
                <span>{elmer.progress.bytesPerSec ? fmtRate(elmer.progress.bytesPerSec) : ''}</span>
              </div>
            )}
            <div className="btnrow">
              <button className="sbbtn ghost" onClick={() => void act(api.elmer.cancelInstall())}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {(state === 'wrong_version' || state === 'error') && elmer && (
          <div className="install bad">
            <div className="ititle">
              <Warn /> {state === 'wrong_version' ? 'Unsupported release' : 'Elmer is not ready'}
            </div>
            <p className="sbp">{elmer.message}</p>
            <div className="btnrow">
              <button className="sbbtn" onClick={detect}>
                Try again
              </button>
              {install?.platform === 'win32' && (
                <button className="sbbtn ghost" onClick={() => void act(api.elmer.install())}>
                  Install the current release for me
                </button>
              )}
            </div>
          </div>
        )}

        {install?.found && state !== 'installing' && (
          <dl className="kv">
            <dt>Elmer</dt>
            <dd>{install.version ?? 'unknown'}</dd>
            <dt>Solver</dt>
            <dd className="mono">{install.solverPath}</dd>
            <dt>ElmerGrid</dt>
            <dd className="mono">{install.gridPath ?? 'missing'}</dd>
            <dt>Gmsh</dt>
            <dd>
              {install.gmsh.found ? `${install.gmsh.version ?? 'unknown'} (${install.gmsh.source === 'freecad' ? 'FreeCAD’s copy' : install.gmsh.source === 'ide' ? 'installed by the IDE' : install.gmsh.source === 'path' ? 'on PATH' : 'installed by hand'})` : 'not found'}
            </dd>
            {install.gmsh.exePath && (
              <>
                <dt>Mesher</dt>
                <dd className="mono">{install.gmsh.exePath}</dd>
              </>
            )}
          </dl>
        )}

        <div className="sbtitle static" style={{ marginTop: 12 }}>
          MCP SERVER
          <span className="ct">{server?.state ?? 'stopped'}</span>
        </div>
        <p className="sbp dim">
          The IDE’s own server: it reads the board with KiCAD’s Python, meshes a slab with a heat patch under each powered
          part with Gmsh, writes the solver input from a template, runs Elmer as a separate process, and reads the result
          back. Each run’s report opens here as a heat map of both faces.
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
            {(!server || server.state === 'stopped') && (state === 'ready' ? 'stopped (starts with the first prompt)' : 'waiting for Elmer')}
            {server?.state === 'error' && <span className="errline">{server.error}</span>}
          </dd>
          <dt>Server</dt>
          <dd className="mono">
            {elmer?.serverEntry}
            {elmer && !elmer.serverBundled && <span className="errline"> (missing)</span>}
          </dd>
        </dl>
        <div className="btnrow">
          {server?.state === 'ready' ? (
            <button className="sbbtn ghost" onClick={() => void act(api.elmer.serverStop())}>
              Stop server
            </button>
          ) : (
            <button className="sbbtn" onClick={() => void act(api.elmer.serverStart())} disabled={server?.state === 'starting' || state !== 'ready'}>
              Start server
            </button>
          )}
        </div>
        <Experience tool="elmer" version={notesVersion} lessons={lessons} onKeep={onKeepLesson} onDiscard={onDiscardLesson} onOpenFile={onOpenFile} />
      </div>
    </>
  )
}
