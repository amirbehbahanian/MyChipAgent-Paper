/**
 * The Python the vendor FreeCAD MCP server runs on, prepared by the IDE
 * (phase 2, decision 2).
 *
 * The server (`mcps/freecad-mcp/src`) needs two packages FreeCAD does not
 * ship, `mcp` and `validators`. They go into a folder the IDE owns under its
 * user data, installed with FreeCAD's own `python.exe -m pip --target`, and
 * that folder plus the server's source go on PYTHONPATH when the server
 * starts. Nothing is written into FreeCAD's site-packages, which upstream
 * forbids. Versions are the ones upstream's lock file pins.
 */
import { existsSync, mkdirSync } from 'node:fs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import type { FreecadInstall } from './freecad'

const execFileAsync = promisify(execFile)

/** pip requirement and the module name that proves it is importable. */
export const FREECAD_MCP_PACKAGES: { pip: string; module: string }[] = [
  { pip: 'mcp[cli]==1.30.0', module: 'mcp' },
  { pip: 'validators==0.35.0', module: 'validators' },
]

export interface FreecadPythonCheck {
  ok: boolean
  /** Module names that failed to import; `freecad_mcp` here means the bundled server source is missing. */
  missing: string[]
  pythonVersion: string | null
  /** One line for the tab: what is wrong, or that everything imports. */
  detail: string
}

export interface FreecadPythonPaths {
  /** The vendor server's `src/` folder, bundled with the IDE. */
  serverSrc: string
  /** The IDE-owned folder the two packages are installed into. */
  siteDir: string
}

function sep() {
  return process.platform === 'win32' ? ';' : ':'
}

function pythonEnv(paths: FreecadPythonPaths): NodeJS.ProcessEnv {
  return { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONPATH: [paths.siteDir, paths.serverSrc].join(sep()), PYTHONNOUSERSITE: '1' }
}

async function python(install: FreecadInstall, paths: FreecadPythonPaths, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<{ stdout: string; stderr: string }> {
  if (!install.pythonExe) throw new Error('FreeCAD was found without its bundled Python, so the mechanical tools cannot run.')
  return execFileAsync(install.pythonExe, args, { timeout: timeoutMs, windowsHide: true, env: pythonEnv(paths), maxBuffer: 8 * 1024 * 1024, signal })
}

/** Import every module the server needs, plus the server itself, and report which fail. */
export async function checkFreecadPython(install: FreecadInstall, paths: FreecadPythonPaths, signal?: AbortSignal): Promise<FreecadPythonCheck> {
  const modules = [...FREECAD_MCP_PACKAGES.map((p) => p.module), 'freecad_mcp.server']
  if (!install.found) return { ok: false, missing: modules, pythonVersion: null, detail: 'FreeCAD is not installed.' }
  if (!install.pythonExe) return { ok: false, missing: modules, pythonVersion: null, detail: 'FreeCAD was found without its bundled Python, so the mechanical tools cannot run.' }
  if (!existsSync(paths.serverSrc)) return { ok: false, missing: ['freecad_mcp.server'], pythonVersion: null, detail: `The IDE's copy of the FreeCAD MCP server is missing (expected ${paths.serverSrc}). Run "npm run build" in IDE/, or reinstall the IDE.` }
  const script = [
    // The package folder is registered as a site folder so its .pth files run: pywin32 (an mcp
    // dependency on Windows) needs that to find pywintypes (measured 2026-10-08).
    'import site, importlib, json, sys',
    `site.addsitedir(${pyStr(paths.siteDir)})`,
    `mods = ${JSON.stringify(modules)}`,
    'missing = []',
    'for m in mods:',
    '    try:',
    '        importlib.import_module(m)',
    '    except Exception:',
    '        missing.append(m)',
    'print(json.dumps({"missing": missing, "version": sys.version.split()[0]}))',
  ].join('\n')
  try {
    const { stdout } = await python(install, paths, ['-c', script], 120000, signal)
    const line = stdout.trim().split(/\r?\n/).pop() ?? '{}'
    const parsed = JSON.parse(line) as { missing?: string[]; version?: string }
    const missing = parsed.missing ?? modules
    const ok = missing.length === 0
    const detail = ok
      ? `Python ${parsed.version ?? ''} imports the server and its packages.`
      : missing.includes('freecad_mcp.server') && !missing.includes('mcp')
        ? 'The bundled FreeCAD MCP server does not import on FreeCAD’s Python.'
        : `Python packages missing for the mechanical tools: ${missing.filter((m) => m !== 'freecad_mcp.server').join(', ')}.`
    return { ok, missing, pythonVersion: parsed.version ?? null, detail }
  } catch (err) {
    return { ok: false, missing: modules, pythonVersion: null, detail: `FreeCAD’s Python did not run: ${firstLine(err)}` }
  }
}

async function hasPip(install: FreecadInstall, paths: FreecadPythonPaths, signal?: AbortSignal): Promise<boolean> {
  try {
    await python(install, paths, ['-m', 'pip', '--version'], 60000, signal)
    return true
  } catch {
    return false
  }
}

/**
 * Make the server importable on FreeCAD's Python: restore pip if needed,
 * install the two packages into the IDE's folder, check again. Returns the
 * final check.
 */
export async function prepareFreecadPython(install: FreecadInstall, paths: FreecadPythonPaths, onLog: (line: string) => void, signal?: AbortSignal): Promise<FreecadPythonCheck> {
  const before = await checkFreecadPython(install, paths, signal)
  if (before.ok) return before
  if (!install.pythonExe || !existsSync(paths.serverSrc)) return before
  const wanted = FREECAD_MCP_PACKAGES.filter((p) => before.missing.includes(p.module)).map((p) => p.pip)
  if (wanted.length === 0) return before

  if (!(await hasPip(install, paths, signal))) {
    onLog('pip is missing from FreeCAD’s Python; running ensurepip')
    try {
      await python(install, paths, ['-m', 'ensurepip', '--upgrade', '--default-pip'], 5 * 60000, signal)
    } catch (err) {
      onLog(`ensurepip failed: ${firstLine(err)}`)
    }
    if (!(await hasPip(install, paths, signal))) throw new Error('pip is not available in FreeCAD’s Python, so the server’s packages could not be installed.')
  }

  mkdirSync(paths.siteDir, { recursive: true })
  const args = ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-warn-script-location', '--no-input', '--upgrade', '--target', paths.siteDir, ...wanted]
  onLog(`pip install --target ${paths.siteDir} ${wanted.join(' ')}`)
  try {
    const { stdout } = await python(install, paths, args, 15 * 60000, signal)
    for (const l of tail(stdout, 3)) onLog(`pip: ${l}`)
  } catch (err) {
    throw new Error(`pip install failed: ${firstLine(err)}`)
  }
  return checkFreecadPython(install, paths, signal)
}

/** A Python string literal for a path. */
export function pyStr(s: string): string {
  return JSON.stringify(s)
}

function firstLine(err: unknown): string {
  const raw = err instanceof Error ? ((err as NodeJS.ErrnoException & { stderr?: string }).stderr || err.message) : String(err)
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const pick = lines.find((l) => /^error/i.test(l)) ?? lines[lines.length - 1] ?? 'unknown error'
  return pick.length > 240 ? pick.slice(0, 237) + '...' : pick
}

function tail(s: string, n: number): string[] {
  return s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-n)
}
