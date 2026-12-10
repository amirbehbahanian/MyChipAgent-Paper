/**
 * `electron . --setup-openems` (phase 5, step 2): install openEMS, the IDE's
 * Python and its packages if they are missing, start the IDE's own openEMS
 * server once through Electron as Node and list its tools, then run one
 * check solve through it: a trace on the motor-board trial, whose power
 * balance must close and whose characteristic impedance must land near the
 * closed-form microstrip value. Prints one JSON report with timings. The
 * window's openEMS tab runs the same install code.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { InstallProgress } from '../../installers/common'
import { detectKicad } from '../../installers/kicad'
import { detectOpenems, installOpenems } from '../../installers/openems'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { OpenemsMcp, openemsServerBundled, openemsServerDir } from '../../mcp-servers/openems'
import { SettingsStore } from '../../settings/store'

/** The check board: the motor-driver trial, copied into the workspace's openems/input/. */
export function referenceBoard(ideRoot: string, workspace: string): string | null {
  const src = join(ideRoot, '..', 'mcps', 'trials', 'motor-board', 'hardware', 'QuadDrive1.kicad_pcb')
  if (!existsSync(src)) return null
  const dir = join(workspace, 'openems', 'input')
  mkdirSync(dir, { recursive: true })
  const dst = join(dir, 'QuadDrive1.kicad_pcb')
  copyFileSync(src, dst)
  return dst
}

/** The check trace: net RXD's straight segment on F.Cu over the B.Cu pour, ports where the plane is solid (measured 2026-10-12). */
export const CHECK_PORTS = [
  { name: 'SP1', x: 40.5, y: 10.267, rot: 270, layer: 0, plane: 1, width_mm: 0.25 },
  { name: 'SP2', x: 49.463, y: 10.267, rot: 90, layer: 0, plane: 1, width_mm: 0.25 },
]

export async function runSetupOpenems(): Promise<number> {
  const settings = new SettingsStore()
  const resources = resourceRoot(app.getAppPath(), app.isPackaged)
  const log: string[] = []
  const progress: InstallProgress[] = []
  const onLog = (l: string) => {
    log.push(l)
    process.stderr.write(`setup: ${l}\n`)
  }
  const t0 = Date.now()
  let install = await detectOpenems()
  const before = install
  let installMs = 0
  let error: string | null = null
  if (!install.found || !install.python.packagesOk || install.versionProblem) {
    const t1 = Date.now()
    try {
      install = await installOpenems({
        downloadsDir: downloadsDir(settings.userData),
        serverDir: openemsServerDir(resources),
        onLog,
        onProgress: (p) => {
          progress.push(p)
          process.stderr.write(`setup: ${p.phase}: ${p.message}\n`)
        },
      })
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    installMs = Date.now() - t1
  }

  let server: { state: string; toolCount: number; error?: string; ms: number; tools?: string[] } | null = null
  let check: unknown = null
  let checkOk = false
  const ready = install.found && install.python.packagesOk && !install.versionProblem && openemsServerBundled(resources)
  if (ready) {
    const t2 = Date.now()
    const kicad = await detectKicad()
    const mcp = new OpenemsMcp({ resources, onLog: (l) => onLog(`server: ${l}`), onStatus: () => undefined })
    mcp.setRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace, install, kicad: kicad.found ? kicad : null, mplDir: join(settings.userData, 'openems-mpl') })
    const status = await mcp.connect()
    server = { state: status.state, toolCount: status.toolCount, error: status.error, ms: Date.now() - t2, tools: mcp.getTools().map((t) => t.name) }
    const board = referenceBoard(app.getAppPath(), settings.workspace)
    if (status.state === 'ready' && kicad.found && board) {
      const t3 = Date.now()
      const res = await mcp.callTool('openems_simulate', { name: 'setup-check', board, ports: CHECK_PORTS }, undefined, 30 * 60 * 1000)
      try {
        const parsed = JSON.parse(res.content) as { ok?: boolean; error?: string; line?: { z0_ohm?: { median: number }; z0_vs_reference_pct?: number; microstrip_reference?: { z0_ohm: number } }; power_check?: { ok: boolean; worst_power_sum: number }; convergence?: { settled: boolean }; solver?: unknown; timings_s?: unknown; notes?: string[] }
        const z0 = parsed.line?.z0_ohm?.median
        const pct = parsed.line?.z0_vs_reference_pct
        checkOk = Boolean(parsed.ok !== false && !res.isError && parsed.power_check?.ok && z0 !== undefined && pct !== undefined && Math.abs(pct) <= 15)
        check = { ok: checkOk, ms: Date.now() - t3, z0_ohm: z0, textbook_ohm: parsed.line?.microstrip_reference?.z0_ohm, z0_vs_reference_pct: pct, power_check: parsed.power_check, convergence: parsed.convergence, solver: parsed.solver, timings_s: parsed.timings_s, notes: parsed.notes, error: parsed.error }
      } catch {
        check = { ok: false, raw: res.content.slice(0, 600) }
      }
    } else if (!board) check = { ok: false, error: 'the reference board mcps/trials/motor-board/hardware/QuadDrive1.kicad_pcb is not in this checkout' }
    else if (!kicad.found) check = { ok: false, error: 'KiCAD is not installed, so the board side cannot run' }
    await mcp.close()
  }

  const ok = ready && server?.state === 'ready' && checkOk && !error
  const phases = progress.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i)
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        before: { found: before.found, version: before.version, python: before.python },
        after: { found: install.found, version: install.version, exePath: install.exePath, home: install.home, python: install.python, searched: install.searched, versionProblem: install.versionProblem },
        phases,
        installMs,
        server,
        check,
        serverBundled: openemsServerBundled(resources),
        totalMs: Date.now() - t0,
        error,
        log: log.slice(-14),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
