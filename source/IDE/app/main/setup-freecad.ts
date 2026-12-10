/**
 * `electron . --setup-freecad [currentuser|allusers]` (phase 2, step 1):
 * install FreeCAD if it is missing or unsupported, prepare the vendor
 * server's packages on FreeCAD's Python, and start the server once through
 * Electron as Node to list its tools. Prints one JSON report with timings.
 * The window's FreeCAD tab runs the same code.
 */
import { app } from 'electron'
import type { InstallMode, InstallProgress } from '../../installers/common'
import { detectFreecad, installFreecad } from '../../installers/freecad'
import { checkFreecadPython, prepareFreecadPython } from '../../installers/freecad-python'
import { downloadsDir, freecadProfileDir, freecadSiteDir, resourceRoot } from '../../installers/platform'
import { FreecadMcp, freecadServerBundled, freecadServerSrc } from '../../mcp-servers/freecad'
import { SettingsStore } from '../../settings/store'

export async function runSetupFreecad(mode: InstallMode): Promise<number> {
  const settings = new SettingsStore()
  const resources = resourceRoot(app.getAppPath(), app.isPackaged)
  const log: string[] = []
  const progress: InstallProgress[] = []
  const onLog = (l: string) => {
    log.push(l)
    process.stderr.write(`setup: ${l}\n`)
  }
  const t0 = Date.now()
  let install = await detectFreecad()
  const before = install
  let installMs = 0
  let error: string | null = null
  if (!install.found || install.versionProblem) {
    const t1 = Date.now()
    try {
      install = await installFreecad({
        mode,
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

  const paths = { serverSrc: freecadServerSrc(resources), siteDir: freecadSiteDir(settings.userData) }
  let python = null
  let pythonMs = 0
  if (install.found && !install.versionProblem) {
    const t2 = Date.now()
    try {
      python = await prepareFreecadPython(install, paths, onLog)
    } catch (err) {
      error = error ?? (err instanceof Error ? err.message : String(err))
      python = await checkFreecadPython(install, paths)
    }
    pythonMs = Date.now() - t2
  }

  let server: { state: string; toolCount: number; error?: string; ms: number; tools?: string[] } | null = null
  if (python?.ok && freecadServerBundled(resources)) {
    const t3 = Date.now()
    const mcp = new FreecadMcp({ resources, onLog: (l) => onLog(`server: ${l}`), onStatus: () => undefined })
    mcp.setRecipe({ install, paths, profileDir: freecadProfileDir(settings.userData) })
    const status = await mcp.connect()
    server = { state: status.state, toolCount: status.toolCount, error: status.error, ms: Date.now() - t3, tools: mcp.getTools().map((t) => t.name) }
    await mcp.close()
  }

  const ok = install.found && !install.versionProblem && Boolean(python?.ok) && server?.state === 'ready' && !error
  const phases = progress.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i)
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        mode,
        before: { found: before.found, version: before.version },
        after: { found: install.found, version: install.version, cmdPath: install.cmdPath, guiPath: install.guiPath, pythonExe: install.pythonExe },
        phases,
        installMs,
        python,
        pythonMs,
        server,
        serverBundled: freecadServerBundled(resources),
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
