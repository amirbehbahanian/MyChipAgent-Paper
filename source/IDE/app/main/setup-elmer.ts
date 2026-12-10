/**
 * `electron . --setup-elmer` (phase 4, step 1): install Elmer and Gmsh if
 * they are missing or unsupported, start the IDE's own Elmer server once
 * through Electron as Node and list its tools, then run the two reference
 * checks through it at three mesh sizes. Prints one JSON report with timings
 * and the measured margins. The window's Elmer tab runs the same install code.
 */
import { app } from 'electron'
import type { InstallProgress } from '../../installers/common'
import { detectElmer, installElmer } from '../../installers/elmer'
import { detectKicad } from '../../installers/kicad'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { ElmerMcp, elmerServerBundled } from '../../mcp-servers/elmer'
import { SettingsStore } from '../../settings/store'

export async function runSetupElmer(): Promise<number> {
  const settings = new SettingsStore()
  const resources = resourceRoot(app.getAppPath(), app.isPackaged)
  const log: string[] = []
  const progress: InstallProgress[] = []
  const onLog = (l: string) => {
    log.push(l)
    process.stderr.write(`setup: ${l}\n`)
  }
  const t0 = Date.now()
  let install = await detectElmer()
  const before = install
  let installMs = 0
  let error: string | null = null
  if (!install.found || !install.gmsh.found || install.versionProblem) {
    const t1 = Date.now()
    try {
      install = await installElmer({
        downloadsDir: downloadsDir(settings.userData),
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
  let reference: unknown = null
  let referenceOk = false
  if (install.found && install.gmsh.found && !install.versionProblem && elmerServerBundled(resources)) {
    const t2 = Date.now()
    const kicad = await detectKicad()
    const mcp = new ElmerMcp({ resources, onLog: (l) => onLog(`server: ${l}`), onStatus: () => undefined })
    mcp.setRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace, install, kicad: kicad.found ? kicad : null })
    const status = await mcp.connect()
    server = { state: status.state, toolCount: status.toolCount, error: status.error, ms: Date.now() - t2, tools: mcp.getTools().map((t) => t.name) }
    if (status.state === 'ready') {
      // The reference checks: the documented accuracy of the pipeline on this machine.
      const t3 = Date.now()
      const res = await mcp.callTool('elmer_reference_check', { mesh_mm: [2, 1, 0.5] })
      try {
        const parsed = JSON.parse(res.content) as { ok: boolean; cases: { kind: string; mesh_mm: number; ok: boolean; error_pct?: number; mesh?: { nodes: number }; timings_ms?: { total: number }; error?: string }[] }
        referenceOk = parsed.ok
        reference = { ok: parsed.ok, ms: Date.now() - t3, cases: parsed.cases.map((c) => ({ kind: c.kind, mesh_mm: c.mesh_mm, ok: c.ok, error_pct: c.error_pct, nodes: c.mesh?.nodes, ms: c.timings_ms?.total, error: c.error })) }
      } catch {
        reference = { ok: false, raw: res.content.slice(0, 400) }
      }
    }
    await mcp.close()
  }

  const ok = install.found && install.gmsh.found && !install.versionProblem && server?.state === 'ready' && referenceOk && !error
  const phases = progress.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i)
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        before: { found: before.found, version: before.version, gmsh: before.gmsh },
        after: { found: install.found, version: install.version, solverPath: install.solverPath, gridPath: install.gridPath, home: install.home, gmsh: install.gmsh },
        phases,
        installMs,
        server,
        reference,
        serverBundled: elmerServerBundled(resources),
        totalMs: Date.now() - t0,
        error,
        log: log.slice(-12),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
