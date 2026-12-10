/**
 * The FreeCAD window the IDE owns (phase 2, decision 3).
 *
 * The vendor addon only runs inside FreeCAD's GUI process: it imports
 * FreeCADGui and runs every document operation on the Qt thread. So the IDE
 * starts `FreeCAD.exe` itself, minimised, and keeps it apart from the person's
 * own FreeCAD with three things that do not depend on environment variables
 * (measured on 1.1.4, 2026-10-08: `FreeCAD.exe` honours FREECAD_USER_HOME and
 * logs every path under the IDE's profile, but `FreeCADCmd.exe` ignores it,
 * so the variables alone are not a safe fence):
 *
 * - `-M <addon folder>` loads the bundled addon without copying it into the
 *   person's Mod folder;
 * - `-u <profile>/user.cfg` keeps FreeCAD's settings in the IDE's profile;
 * - a startup script passed on the command line starts the RPC server, so the
 *   addon's auto-start flag (which it would write beside the person's own
 *   FreeCAD data) is never needed.
 *
 * The variables are set as well, for the window and for Mac and Linux. It then
 * waits for `ping` on the RPC port and stops the process on exit.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { FreecadInstall } from '../../installers/freecad'

const execFileAsync = promisify(execFile)

/** The XML-RPC port the vendor addon listens on inside FreeCAD. */
export const FREECAD_RPC_PORT = 9875

export interface FreecadProcessOptions {
  install: FreecadInstall
  /**
   * The bundled addon folder, which contains FreeCADMCP/InitGui.py. FreeCAD's
   * `-M` names one module folder, not a parent of modules (measured 2026-10-08:
   * `-M addon` looked for addon/Init.py and ignored it), so the IDE passes
   * `addon/FreeCADMCP`.
   */
  addonDir: string
  /** FreeCAD's profile the IDE owns. */
  profileDir: string
  onLog: (line: string) => void
}

export type FreecadProcessState = 'stopped' | 'starting' | 'running' | 'error'

export interface FreecadProcessStatus {
  state: FreecadProcessState
  pid: number | null
  /** The addon answered ping on the RPC port. */
  rpc: boolean
  /** Milliseconds from launch to the first ping answer, for the spike's record. */
  startMs: number | null
  error?: string
  /** True when the port answered before the IDE started anything: another FreeCAD with the addon is already up. */
  external: boolean
}

/** Environment that moves everything FreeCAD saves into the IDE's profile. */
export function freecadProfileEnv(profileDir: string): Record<string, string> {
  return {
    FREECAD_USER_HOME: profileDir,
    FREECAD_USER_DATA: join(profileDir, 'data'),
    FREECAD_USER_TEMP: join(profileDir, 'temp'),
  }
}

/** One XML-RPC `ping` to the addon; true only when it answers true. */
export async function pingRpc(timeoutMs = 3000): Promise<boolean> {
  const body = '<?xml version="1.0"?><methodCall><methodName>ping</methodName><params></params></methodCall>'
  try {
    const res = await fetch(`http://127.0.0.1:${FREECAD_RPC_PORT}/`, {
      method: 'POST',
      headers: { 'content-type': 'text/xml', 'user-agent': 'pallas14-ide' },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    return res.ok && /<boolean>1<\/boolean>/.test(text)
  } catch {
    return false
  }
}

export class FreecadProcess {
  private child: ChildProcess | null = null
  private pid: number | null = null
  private status: FreecadProcessStatus = { state: 'stopped', pid: null, rpc: false, startMs: null, external: false }

  constructor(private opts: FreecadProcessOptions) {}

  getStatus(): FreecadProcessStatus {
    return this.status
  }

  setInstall(install: FreecadInstall) {
    this.opts = { ...this.opts, install }
  }

  /**
   * The startup script FreeCAD runs once its window is up: it starts the
   * addon's RPC server on the loopback port. The addon put its own folder on
   * sys.path when FreeCAD loaded it through `-M`, so the import works.
   */
  private writeStartScript(): string {
    const file = join(this.opts.profileDir, 'start-rpc.py')
    const script = [
      'import sys',
      'import FreeCAD',
      // Belt and braces: the module folder is on sys.path through -M already.
      `sys.path.insert(0, ${JSON.stringify(join(this.opts.addonDir, 'FreeCADMCP'))})`,
      'try:',
      '    from rpc_server import rpc_server',
      '    FreeCAD.Console.PrintMessage("[Pallas14] " + rpc_server.start_rpc_server() + "\\n")',
      'except Exception as e:',
      '    FreeCAD.Console.PrintError("[Pallas14] RPC server did not start: %s\\n" % e)',
      '',
    ].join('\n')
    if (!existsSync(file) || readFileSync(file, 'utf8') !== script) writeFileSync(file, script)
    return file
  }

  /** Start the window if the port is not already answering, and wait for the addon. */
  async start(waitMs = 120000): Promise<FreecadProcessStatus> {
    if (this.status.state === 'running' && (await pingRpc())) return this.status
    const { install, addonDir, profileDir, onLog } = this.opts
    if (!install.guiPath) {
      this.status = { state: 'error', pid: null, rpc: false, startMs: null, external: false, error: 'FreeCAD was found without its window binary (FreeCAD.exe), which the mechanical tools need.' }
      return this.status
    }
    if (await pingRpc()) {
      onLog(`a FreeCAD with the MCP addon already answers on port ${FREECAD_RPC_PORT}; using it`)
      this.status = { state: 'running', pid: null, rpc: true, startMs: 0, external: true }
      return this.status
    }
    this.status = { state: 'starting', pid: null, rpc: false, startMs: null, external: false }
    mkdirSync(profileDir, { recursive: true })
    let script: string
    try {
      script = this.writeStartScript()
    } catch (err) {
      this.status = { state: 'error', pid: null, rpc: false, startMs: null, external: false, error: `Could not prepare FreeCAD's profile: ${err instanceof Error ? err.message : String(err)}` }
      return this.status
    }

    const t0 = Date.now()
    const env = { ...process.env, ...freecadProfileEnv(profileDir) }
    const args = ['-M', join(addonDir, 'FreeCADMCP'), '-u', join(profileDir, 'user.cfg'), '--log-file', join(profileDir, 'FreeCAD.log'), script]
    onLog(`starting ${install.guiPath} ${args.join(' ')} (minimised)`)
    if (process.platform === 'win32') {
      // Start-Process is the one portable way to open a window minimised; the PID comes back for the stop.
      const q = (s: string) => `'${s.replace(/'/g, "''")}'`
      const ps = `$p = Start-Process -FilePath ${q(install.guiPath)} -ArgumentList ${args.map(q).join(',')} -WindowStyle Minimized -PassThru; $p.Id`
      try {
        const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 60000, windowsHide: true, env })
        this.pid = Number(stdout.trim().split(/\r?\n/).pop()) || null
      } catch (err) {
        this.status = { state: 'error', pid: null, rpc: false, startMs: null, external: false, error: `FreeCAD could not be started: ${err instanceof Error ? err.message.split(/\r?\n/)[0] : String(err)}` }
        return this.status
      }
    } else {
      const child = spawn(install.guiPath, args, { env, stdio: 'ignore', detached: false })
      this.child = child
      this.pid = child.pid ?? null
      child.on('exit', (code) => {
        onLog(`FreeCAD exited with code ${code}`)
        this.child = null
        if (this.status.state !== 'error') this.status = { state: 'stopped', pid: null, rpc: false, startMs: this.status.startMs, external: false }
      })
    }
    this.status = { ...this.status, pid: this.pid }

    while (Date.now() - t0 < waitMs) {
      if (await pingRpc(2000)) {
        const ms = Date.now() - t0
        onLog(`FreeCAD's addon answered ping after ${ms} ms (PID ${this.pid ?? '?'})`)
        this.status = { state: 'running', pid: this.pid, rpc: true, startMs: ms, external: false }
        return this.status
      }
      if (this.pid && process.platform === 'win32' && !(await this.alive())) {
        this.status = { state: 'error', pid: null, rpc: false, startMs: null, external: false, error: 'FreeCAD exited before its MCP addon started. Open the Output panel for what it printed.' }
        return this.status
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
    // A window whose addon never answered is no use; close it rather than leave it behind.
    const error = `FreeCAD started but its MCP addon did not answer on port ${FREECAD_RPC_PORT} within ${Math.round(waitMs / 1000)} s. Its log is ${join(profileDir, 'FreeCAD.log')}.`
    await this.stop()
    this.status = { state: 'error', pid: null, rpc: false, startMs: null, external: false, error }
    return this.status
  }

  private async alive(): Promise<boolean> {
    if (!this.pid) return false
    try {
      process.kill(this.pid, 0)
      return true
    } catch {
      return false
    }
  }

  /** Stop the window the IDE started. A FreeCAD the IDE did not start is left alone. */
  async stop(): Promise<void> {
    const pid = this.pid
    const external = this.status.external
    this.status = { state: 'stopped', pid: null, rpc: false, startMs: this.status.startMs, external: false }
    if (external || !pid) return
    this.opts.onLog(`stopping FreeCAD (PID ${pid})`)
    if (process.platform === 'win32') {
      try {
        await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 30000, windowsHide: true })
      } catch {
        /* already gone */
      }
    } else {
      try {
        this.child?.kill()
      } catch {
        /* already gone */
      }
    }
    this.child = null
    this.pid = null
  }
}
