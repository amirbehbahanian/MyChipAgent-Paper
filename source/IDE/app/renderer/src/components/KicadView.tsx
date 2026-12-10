/**
 * The KiCAD tab. One view for every readiness state:
 *
 * - missing: the install procedure (plan §3) with its two buttons, and the
 *   paths the probe searched;
 * - installing: the download and install progress, with a cancel button;
 * - preparing: the server's Python packages being installed;
 * - wrong_version or error: the one sentence that says what is wrong, and a
 *   way to try again;
 * - ready: version and paths, the Python check, and the MCP server controls.
 *
 * Under it, the person's own notes on driving KiCAD through the agent
 * (`kicad/NOTES.md` in the workspace): an editor over the file, and the
 * lessons the last run proposed, each kept or discarded by hand. The agent
 * reads the file on every run.
 */
import { useEffect, useState } from 'react'
import type { InstallMode, KicadStatus } from '../../../../installers/types'
import type { McpStatus } from '../../../../mcp-servers/kicad/types'
import type { AppInfo, ExperienceSummary } from '../../../preload/api'
import { errText } from '../errors'
import type { ToolDef } from '../tools'
import { toolIcon } from './ActivityBar'
import { Check, Refresh, Warn } from './icons'

interface Props {
  tool: ToolDef
  kicad: KicadStatus | null
  mcp: McpStatus | null
  info: AppInfo | null
  onDetect(): void
  onInstall(mode: InstallMode): Promise<void>
  onCancelInstall(): Promise<void>
  onMcpStart(): void
  onMcpStop(): void
  lessons: string[]
  notesVersion: number
  onKeepLesson(line: string): Promise<void>
  onDiscardLesson(line: string): void
  /** Opens a file in the editor; experience files use the `@experience/<tool>/` prefix. */
  onOpenFile(path: string): void
}

function fmtMB(n: number) {
  return `${(n / 1024 / 1024).toFixed(0)} MB`
}

function fmtRate(bps: number) {
  return bps >= 1024 * 1024 ? `${(bps / 1024 / 1024).toFixed(1)} MB/s` : `${(bps / 1024).toFixed(0)} KB/s`
}

export function KicadView({ tool, kicad, mcp, info, onDetect, onInstall, onCancelInstall, onMcpStart, onMcpStop, lessons, notesVersion, onKeepLesson, onDiscardLesson, onOpenFile }: Props) {
  const [err, setErr] = useState<string | null>(null)
  const state = kicad?.state ?? 'probing'
  const install = kicad?.install ?? null
  const busy = state === 'probing' || state === 'installing' || state === 'preparing'
  const act = (p: Promise<void>) => p.then(() => setErr(null)).catch((e: unknown) => setErr(errText(e)))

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
                : { cls: 'warn', text: 'not found' }

  return (
    <>
      <div className="sbhead">
        {toolIcon(tool)} {tool.name}
        <span className={`sbtag ${tag.cls}`}>{tag.text}</span>
        <span className="grow" />
        <button className="ibtn" title="Probe again" aria-label="Probe again" onClick={onDetect} disabled={busy}>
          <Refresh />
        </button>
      </div>
      <div className="sbbody">
        <p className="sbp">{tool.role}</p>
        {err && <div className="blocked">{err}</div>}

        {state === 'probing' && <p className="sbp dim">Looking for KiCAD…</p>}

        {state === 'missing' && install && (
          <div className="install">
            <div className="ititle">
              <Warn /> KiCAD is not installed
            </div>
            <p className="sbp">{install.installHint}</p>
            {install.platform === 'win32' && (
              <div className="btnrow">
                <button className="sbbtn" onClick={() => void act(onInstall('currentuser'))}>
                  Install KiCAD 10 for me
                </button>
                <button className="sbbtn ghost" title="Installs under Program Files and asks for administrator approval" onClick={() => void act(onInstall('allusers'))}>
                  For all users…
                </button>
              </div>
            )}
            <p className="sbp dim">
              The IDE downloads KiCAD’s own signed installer from a KiCAD mirror, checks the signature, and runs it
              silently for your user account. Nothing is bundled with the IDE.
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

        {state === 'installing' && kicad && (
          <div className="install busy">
            <div className="ititle">
              <Refresh /> {kicad.progress?.phase === 'downloading' ? 'Downloading KiCAD' : kicad.progress?.phase === 'installing' ? 'Installing KiCAD' : kicad.progress?.phase === 'verifying' ? 'Checking the installer' : 'Preparing the install'}
            </div>
            <p className="sbp">{kicad.progress?.message ?? kicad.message}</p>
            <div className={`progress ${kicad.progress?.percent === undefined ? 'indeterminate' : ''}`}>
              <i style={{ width: `${kicad.progress?.percent ?? 30}%` }} />
            </div>
            {kicad.progress?.phase === 'downloading' && kicad.progress.bytes !== undefined && (
              <div className="pmeta">
                <span>
                  {fmtMB(kicad.progress.bytes)}
                  {kicad.progress.total ? ` of ${fmtMB(kicad.progress.total)}` : ''}
                </span>
                <span>{kicad.progress.bytesPerSec ? fmtRate(kicad.progress.bytesPerSec) : ''}</span>
              </div>
            )}
            <div className="btnrow">
              <button className="sbbtn ghost" onClick={() => void act(onCancelInstall())}>
                Cancel
              </button>
            </div>
            {kicad.progress?.phase === 'installing' && (
              <p className="sbp dim">The installer runs in the background; this panel updates when kicad-cli appears.</p>
            )}
          </div>
        )}

        {state === 'preparing' && kicad && (
          <div className="install busy">
            <div className="ititle">
              <Refresh /> Preparing KiCAD’s Python
            </div>
            <p className="sbp">{kicad.message}</p>
            <div className="progress indeterminate">
              <i />
            </div>
            <p className="sbp dim">
              The board tools need four Python packages KiCAD does not ship. They are installed into KiCAD’s own
              Python now. Progress lines are in the Output panel.
            </p>
          </div>
        )}

        {(state === 'wrong_version' || state === 'error') && kicad && (
          <div className="install bad">
            <div className="ititle">
              <Warn /> {state === 'wrong_version' ? 'Unsupported KiCAD version' : 'KiCAD is not ready'}
            </div>
            <p className="sbp">{kicad.message}</p>
            <div className="btnrow">
              <button className="sbbtn" onClick={onDetect}>
                Try again
              </button>
              {install?.platform === 'win32' && (state === 'wrong_version' || !install.found) && (
                <button className="sbbtn ghost" onClick={() => void act(onInstall('currentuser'))}>
                  Install KiCAD 10 for me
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
            <dd className="mono">{install.cliPath}</dd>
            <dt>Python</dt>
            <dd className="mono">{install.pythonExe ?? 'not found beside kicad-cli'}</dd>
            <dt>pcbnew</dt>
            <dd className="mono">{install.sitePackages ?? 'not found'}</dd>
            {kicad?.python && (
              <>
                <dt>Packages</dt>
                <dd>
                  {kicad.python.ok ? (
                    <span className="okline">
                      <Check /> {kicad.python.detail}
                    </span>
                  ) : (
                    <span className="errline">{kicad.python.detail}</span>
                  )}
                </dd>
              </>
            )}
          </dl>
        )}

        <div className="sbtitle static" style={{ marginTop: 12 }}>
          MCP SERVER
          <span className="ct">{mcp?.state ?? 'stopped'}</span>
        </div>
        <dl className="kv">
          <dt>State</dt>
          <dd>
            {mcp?.state === 'ready' && (
              <span className="okline">
                <Check /> connected, {mcp.toolCount} tools
              </span>
            )}
            {mcp?.state === 'starting' && 'starting…'}
            {mcp?.state === 'stopped' && (state === 'ready' ? 'stopped (starts with the first prompt)' : 'waiting for KiCAD')}
            {mcp?.state === 'error' && <span className="errline">{mcp.error}</span>}
          </dd>
          <dt>Server</dt>
          <dd className="mono">
            {info?.serverEntry}
            {kicad && !kicad.serverBundled && <span className="errline"> (missing)</span>}
          </dd>
        </dl>
        <div className="btnrow">
          {mcp?.state === 'ready' ? (
            <button className="sbbtn ghost" onClick={onMcpStop}>
              Stop server
            </button>
          ) : (
            <button className="sbbtn" onClick={onMcpStart} disabled={mcp?.state === 'starting' || state !== 'ready'}>
              Start server
            </button>
          )}
        </div>
        <Experience tool="kicad" version={notesVersion} lessons={lessons} onKeep={onKeepLesson} onDiscard={onDiscardLesson} onOpenFile={onOpenFile} />
      </div>
    </>
  )
}

function fmtSize(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
}

/**
 * The tool's experience folder: the IDE's own per-tool repo of what earlier
 * runs learned (`<userData>/experience/<tool>/`, outside any project). A file
 * viewer over that folder; each file opens in the editor. The agent reads and
 * writes these files itself; the Keep buttons add single rules from the lessons
 * the last run proposed.
 */
export function Experience({
  tool,
  version,
  lessons,
  onKeep,
  onDiscard,
  onOpenFile,
}: {
  tool: string
  version: number
  lessons: string[]
  onKeep(line: string): Promise<void>
  onDiscard(line: string): void
  onOpenFile(path: string): void
}) {
  const [sum, setSum] = useState<ExperienceSummary | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    window.pallas.experience
      .summary(tool)
      .then((s) => {
        if (live) setSum(s)
      })
      .catch((e: unknown) => {
        if (live) setMsg(errText(e))
      })
    return () => {
      live = false
    }
  }, [tool, version])
  const act = (p: Promise<unknown>, ok?: string) => p.then(() => setMsg(ok ?? null)).catch((e: unknown) => setMsg(errText(e)))
  const outcomes = sum ? Object.entries(sum.outcomes).map(([k, v]) => `${v} ${k}`).join(', ') : ''
  return (
    <>
      <div className="sbtitle static" style={{ marginTop: 12 }}>
        EXPERIENCE
        <span className="ct">{sum ? `${sum.runs} run${sum.runs === 1 ? '' : 's'} · ${sum.rules} rule${sum.rules === 1 ? '' : 's'}` : '…'}</span>
      </div>
      {lessons.length > 0 && (
        <div className="lessons">
          <div className="sbmeta">The last run proposed these lessons. Keep the ones that should become rules in PITFALLS.md.</div>
          {lessons.map((l) => (
            <div key={l} className="lesson">
              <span className="tx">{l}</span>
              <button className="sbbtn" onClick={() => void act(onKeep(l), 'Kept as a rule.')}>
                Keep
              </button>
              <button className="sbbtn ghost" onClick={() => onDiscard(l)}>
                Discard
              </button>
            </div>
          ))}
        </div>
      )}
      <p className="sbp dim">
        What the agent learned driving {tool} on this machine, kept outside any project: the ledger of runs, the rules it
        reads before its first {tool} call, and one write-up per recorded run. Ask the agent to record a run as a success
        or a failure and it writes these files itself.{outcomes ? ` So far: ${outcomes}.` : ''}
      </p>
      {sum && (
        <ul className="paths files">
          {sum.files.map((f) => (
            <li key={f.name}>
              <button className="linkbtn file" title={`Open ${f.name}`} onClick={() => onOpenFile(`@experience/${tool}/${f.name}`)}>
                {f.name}
              </button>
              <span className="dim"> · {fmtSize(f.size)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="sbmeta mono">{sum?.dir}</div>
      <div className="btnrow">
        <button className="sbbtn ghost" onClick={() => void act(window.pallas.experience.reveal(tool))}>
          Open folder
        </button>
      </div>
      {msg && <div className="sbmeta">{msg}</div>}
    </>
  )
}
