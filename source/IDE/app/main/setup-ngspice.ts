/**
 * `electron . --setup-ngspice` (phase 3, step 1): install ngspice if it is
 * missing or unsupported, then start the IDE's own ngspice server once through
 * Electron as Node and list its tools. Prints one JSON report with timings.
 * The window's ngspice tab runs the same code.
 */
import { app } from 'electron'
import type { InstallProgress } from '../../installers/common'
import { detectKicad } from '../../installers/kicad'
import { detectNgspice, installNgspice } from '../../installers/ngspice'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { NgspiceMcp, ngspiceServerBundled } from '../../mcp-servers/ngspice'
import { SettingsStore } from '../../settings/store'

export async function runSetupNgspice(): Promise<number> {
  const settings = new SettingsStore()
  const resources = resourceRoot(app.getAppPath(), app.isPackaged)
  const log: string[] = []
  const progress: InstallProgress[] = []
  const onLog = (l: string) => {
    log.push(l)
    process.stderr.write(`setup: ${l}\n`)
  }
  const t0 = Date.now()
  let install = await detectNgspice()
  const before = install
  let installMs = 0
  let error: string | null = null
  if (!install.found || install.versionProblem) {
    const t1 = Date.now()
    try {
      install = await installNgspice({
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
  if (install.found && !install.versionProblem && ngspiceServerBundled(resources)) {
    const t2 = Date.now()
    const kicad = await detectKicad()
    const mcp = new NgspiceMcp({ resources, onLog: (l) => onLog(`server: ${l}`), onStatus: () => undefined })
    mcp.setRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace, install, kicadCli: kicad.cliPath })
    const status = await mcp.connect()
    server = { state: status.state, toolCount: status.toolCount, error: status.error, ms: Date.now() - t2, tools: mcp.getTools().map((t) => t.name) }
    await mcp.close()
  }

  const ok = install.found && !install.versionProblem && server?.state === 'ready' && !error
  const phases = progress.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i)
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        before: { found: before.found, version: before.version },
        after: { found: install.found, version: install.version, exePath: install.exePath, root: install.root },
        phases,
        installMs,
        server,
        serverBundled: ngspiceServerBundled(resources),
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
