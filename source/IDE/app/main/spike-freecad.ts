/**
 * `electron . --spike-freecad` (phase 2, step 3): the headless-vs-window
 * question, measured. Starts the FreeCAD window the way the IDE does
 * (minimised, bundled addon, IDE profile, startup script), connects the
 * vendor server, and runs one call of each kind through it:
 *
 * - create_document, create_object (a box), get_objects: the GUI-thread path;
 * - get_view: a screenshot from a minimised window (black or real?);
 * - execute_code: the shared Python namespace on the GUI thread;
 * - execute_code_headless: a separate FreeCADCmd process;
 * - a STEP export through execute_code, so the file side is exercised too.
 *
 * Prints one JSON report with the time to the first ping, each call's time
 * and outcome, and whether the window took focus. Stops the window at the end.
 */
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { detectFreecad } from '../../installers/freecad'
import { checkFreecadPython } from '../../installers/freecad-python'
import { freecadProfileDir, freecadSiteDir, resourceRoot } from '../../installers/platform'
import { FreecadMcp, freecadAddonDir, freecadServerSrc } from '../../mcp-servers/freecad'
import { FreecadProcess, pingRpc } from '../../mcp-servers/freecad/process'
import { SettingsStore } from '../../settings/store'

interface CallRecord {
  tool: string
  ms: number
  isError: boolean
  head: string
}

export async function runSpikeFreecad(): Promise<number> {
  const settings = new SettingsStore()
  const resources = resourceRoot(app.getAppPath(), app.isPackaged)
  const logs: string[] = []
  const onLog = (l: string) => {
    logs.push(l)
    process.stderr.write(`spike: ${l}\n`)
  }
  const report: Record<string, unknown> = {}
  const install = await detectFreecad()
  report.install = { found: install.found, version: install.version, guiPath: install.guiPath }
  if (!install.found || install.versionProblem || !install.guiPath) {
    report.error = install.versionProblem ?? 'FreeCAD is not installed; run --setup-freecad first.'
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    return 1
  }
  const paths = { serverSrc: freecadServerSrc(resources), siteDir: freecadSiteDir(settings.userData) }
  const python = await checkFreecadPython(install, paths)
  report.python = python
  if (!python.ok) {
    report.error = python.detail
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    return 1
  }
  const profileDir = freecadProfileDir(settings.userData)
  report.portBusyBefore = await pingRpc(1500)

  const proc = new FreecadProcess({ install, addonDir: freecadAddonDir(resources), profileDir, onLog })
  const t0 = Date.now()
  const started = await proc.start(180000)
  report.window = { ...started, wallMs: Date.now() - t0 }
  if (started.state !== 'running') {
    report.error = started.error
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    return 1
  }

  // Did the window take the foreground? Asked of Windows right after the addon answered.
  if (process.platform === 'win32') {
    try {
      const { execFile } = await import('node:child_process')
      const { promisify } = await import('node:util')
      const ps = `Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); }
"@
$h = [W]::GetForegroundWindow(); $sb = New-Object System.Text.StringBuilder 256; [void][W]::GetWindowText($h, $sb, 256); $pid2 = 0; [void][W]::GetWindowThreadProcessId($h, [ref]$pid2)
$fc = Get-Process -Id ${started.pid ?? 0} -ErrorAction SilentlyContinue
[pscustomobject]@{ foreground = $sb.ToString(); foregroundPid = $pid2; freecadMinimised = if ($fc) { [W]::IsIconic($fc.MainWindowHandle) } else { $null }; freecadTitle = if ($fc) { $fc.MainWindowTitle } else { $null } } | ConvertTo-Json -Compress`
      const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 30000, windowsHide: true })
      report.focus = JSON.parse(stdout.trim())
    } catch (err) {
      report.focus = { error: err instanceof Error ? err.message.split(/\r?\n/)[0] : String(err) }
    }
  }

  const mcp = new FreecadMcp({ resources, onLog: (l) => onLog(`server: ${l}`), onStatus: () => undefined })
  mcp.setRecipe({ install, paths, profileDir })
  const t1 = Date.now()
  const status = await mcp.connect()
  report.server = { state: status.state, toolCount: status.toolCount, error: status.error, ms: Date.now() - t1 }
  const calls: CallRecord[] = []
  const call = async (tool: string, args: Record<string, unknown>) => {
    const t = Date.now()
    const r = await mcp.callTool(tool, args, undefined, 5 * 60 * 1000)
    calls.push({ tool, ms: Date.now() - t, isError: r.isError, head: r.content.replace(/\s+/g, ' ').slice(0, 200) })
    return r
  }
  const outDir = join(settings.workspace, 'freecad', 'output', 'spike')
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const stepFile = join(outDir, 'spike-box.step').replace(/\\/g, '/')
  const shot = join(outDir, 'spike-view.png')
  try {
    if (status.state === 'ready') {
      await call('get_rpc_status', {})
      await call('create_document', { name: 'PallasSpike' })
      await call('create_object', { doc_name: 'PallasSpike', obj_type: 'Part::Box', obj_name: 'SpikeBox', obj_properties: { Length: 40, Width: 30, Height: 10 } })
      await call('get_objects', { doc_name: 'PallasSpike' })
      const view = await call('get_view', { view_name: 'Isometric' })
      // The screenshot comes back as an image block; the client renders those as "[image …]", so size it by asking FreeCAD directly.
      report.viewReturnedImage = /\[image/.test(view.content)
      // Fit the camera first: a fresh document's default camera may not show the box at all.
      const shotPy = `import FreeCADGui\nFreeCADGui.ActiveDocument.ActiveView.viewIsometric()\nFreeCADGui.SendMsgToActiveView('ViewFit')\nFreeCADGui.ActiveDocument.ActiveView.saveImage(${JSON.stringify(shot.replace(/\\/g, '/'))}, 640, 480, 'Current')\nprint('saved')`
      await call('execute_code', { code: shotPy })
      report.screenshotFile = existsSync(shot) ? { bytes: statSync(shot).size } : null
      const stepPy = `import FreeCAD, Part\ndoc = FreeCAD.getDocument('PallasSpike')\nPart.export([doc.getObject('SpikeBox')], ${JSON.stringify(stepFile)})\nprint('exported')`
      await call('execute_code', { code: stepPy })
      report.stepFile = existsSync(stepFile) ? { bytes: statSync(stepFile).size } : null
      const headlessPy = `import FreeCAD, Part\nshape = Part.read(${JSON.stringify(stepFile)})\nbb = shape.BoundBox\nprint('HEADLESS_OK', FreeCAD.Version()[0], FreeCAD.Version()[1], round(bb.XLength, 3), round(bb.YLength, 3), round(bb.ZLength, 3))`
      const hl = await call('execute_code_headless', { code: headlessPy, timeout: 180 })
      report.headlessOk = /HEADLESS_OK/.test(hl.content)
    }
  } catch (err) {
    report.callError = err instanceof Error ? err.message : String(err)
  }
  report.calls = calls
  await mcp.close()
  const t2 = Date.now()
  await proc.stop()
  report.stopMs = Date.now() - t2
  report.portBusyAfter = await pingRpc(1500)
  report.log = logs.slice(-15)
  const ok = status.state === 'ready' && calls.length >= 6 && calls.every((c) => !c.isError) && report.headlessOk === true
  report.ok = ok
  writeFileSync(join(outDir, 'spike-report.json'), JSON.stringify(report, null, 2))
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  return ok ? 0 : 1
}
