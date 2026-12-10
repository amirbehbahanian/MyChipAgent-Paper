/**
 * The Python side of the KiCAD MCP server, prepared by the IDE (phase 1).
 *
 * The server's backend runs under KiCAD's bundled Python (the only one that
 * can import pcbnew) and needs four packages KiCAD does not ship: sexpdata (a
 * hard import at the top of its entry script), kicad-skip, Pillow and
 * requests. The ranges below are the server's own requirements.txt.
 *
 * The bundled Python has shipped without pip in some KiCAD builds, so pip is
 * restored with ensurepip, then get-pip.py, before anything is installed. An
 * all-users install lives under Program Files, where pip cannot write without
 * elevation; the install is retried with --user, which the bundled interpreter
 * reads at start.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { KicadInstall } from './kicad'

const execFileAsync = promisify(execFile)

/** pip requirement and the module name that proves it is importable. */
export const KICAD_PYTHON_PACKAGES: { pip: string; module: string }[] = [
  { pip: 'sexpdata>=1.0.2', module: 'sexpdata' },
  { pip: 'kicad-skip>=0.1.0', module: 'skip' },
  { pip: 'Pillow>=9.0.0', module: 'PIL' },
  { pip: 'requests>=2.32.5', module: 'requests' },
]

export interface PythonCheck {
  ok: boolean
  /** Module names that failed to import; `pcbnew` here means the interpreter is not KiCAD's. */
  missing: string[]
  pythonVersion: string | null
  /** One line for the tab: what is wrong, or that everything imports. */
  detail: string
}

const GET_PIP_URL = 'https://bootstrap.pypa.io/get-pip.py'

function pythonEnv(install: KicadInstall): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
  if (install.sitePackages) env.PYTHONPATH = install.sitePackages
  return env
}

async function python(install: KicadInstall, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<{ stdout: string; stderr: string }> {
  if (!install.pythonExe) throw new Error('KiCAD was found without its bundled Python, so the board tools cannot run.')
  return execFileAsync(install.pythonExe, args, { timeout: timeoutMs, windowsHide: true, env: pythonEnv(install), maxBuffer: 8 * 1024 * 1024, signal })
}

/** Import every module the server needs, one at a time, and report which fail. */
export async function checkPython(install: KicadInstall, signal?: AbortSignal): Promise<PythonCheck> {
  if (!install.found) return { ok: false, missing: ['pcbnew', ...KICAD_PYTHON_PACKAGES.map((p) => p.module)], pythonVersion: null, detail: 'KiCAD is not installed.' }
  if (!install.pythonExe) return { ok: false, missing: ['pcbnew'], pythonVersion: null, detail: 'KiCAD was found without its bundled Python, so the board tools cannot run.' }
  const modules = ['pcbnew', ...KICAD_PYTHON_PACKAGES.map((p) => p.module)]
  const script = [
    'import importlib, json, sys',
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
    const { stdout } = await python(install, ['-c', script], 60000, signal)
    const line = stdout.trim().split(/\r?\n/).pop() ?? '{}'
    const parsed = JSON.parse(line) as { missing?: string[]; version?: string }
    const missing = parsed.missing ?? modules
    const ok = missing.length === 0
    const detail = ok
      ? `Python ${parsed.version ?? ''} imports pcbnew and the server's packages.`
      : missing.includes('pcbnew')
        ? 'KiCAD’s Python cannot import pcbnew; the install looks incomplete.'
        : `Python packages missing for the board tools: ${missing.join(', ')}.`
    return { ok, missing, pythonVersion: parsed.version ?? null, detail }
  } catch (err) {
    return { ok: false, missing: modules, pythonVersion: null, detail: `KiCAD’s Python did not run: ${firstLine(err)}` }
  }
}

async function hasPip(install: KicadInstall, signal?: AbortSignal): Promise<boolean> {
  try {
    await python(install, ['-m', 'pip', '--version'], 60000, signal)
    return true
  } catch {
    return false
  }
}

async function restorePip(install: KicadInstall, cacheDir: string, onLog: (line: string) => void, signal?: AbortSignal): Promise<void> {
  onLog('pip is missing from KiCAD’s Python; running ensurepip')
  try {
    await python(install, ['-m', 'ensurepip', '--upgrade', '--default-pip'], 5 * 60000, signal)
    if (await hasPip(install, signal)) return
  } catch (err) {
    onLog(`ensurepip failed: ${firstLine(err)}`)
  }
  try {
    await python(install, ['-m', 'ensurepip', '--upgrade', '--default-pip', '--user'], 5 * 60000, signal)
    if (await hasPip(install, signal)) return
  } catch (err) {
    onLog(`ensurepip --user failed: ${firstLine(err)}`)
  }
  onLog(`fetching ${GET_PIP_URL}`)
  const res = await fetch(GET_PIP_URL, { signal, headers: { 'user-agent': 'pallas14-ide' } })
  if (!res.ok) throw new Error(`get-pip.py download failed with HTTP ${res.status}`)
  mkdirSync(cacheDir, { recursive: true })
  const getPip = join(cacheDir, 'get-pip.py')
  writeFileSync(getPip, Buffer.from(await res.arrayBuffer()))
  try {
    await python(install, [getPip, '--no-warn-script-location'], 10 * 60000, signal)
  } catch (err) {
    onLog(`get-pip.py failed, retrying with --user: ${firstLine(err)}`)
    await python(install, [getPip, '--user', '--no-warn-script-location'], 10 * 60000, signal)
  }
  if (!(await hasPip(install, signal))) throw new Error('pip could not be installed into KiCAD’s Python.')
}

/**
 * Make the server's Python packages importable: restore pip if needed, install
 * the missing packages, check again. Returns the final check.
 */
export async function preparePython(install: KicadInstall, cacheDir: string, onLog: (line: string) => void, signal?: AbortSignal): Promise<PythonCheck> {
  const before = await checkPython(install, signal)
  if (before.ok) return before
  if (before.missing.includes('pcbnew')) return before
  if (!install.pythonExe) return before

  if (!(await hasPip(install, signal))) await restorePip(install, cacheDir, onLog, signal)

  const wanted = KICAD_PYTHON_PACKAGES.filter((p) => before.missing.includes(p.module)).map((p) => p.pip)
  const base = ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-warn-script-location', '--no-input', ...wanted]
  onLog(`pip install ${wanted.join(' ')}`)
  try {
    const { stdout } = await python(install, base, 15 * 60000, signal)
    for (const l of tail(stdout, 3)) onLog(`pip: ${l}`)
  } catch (err) {
    const msg = firstLine(err)
    if (/permission|access is denied|errno 13|winerror 5/i.test(msg) || existsSync(join(process.env.ProgramFiles ?? 'C:\\Program Files', 'KiCad'))) {
      onLog(`pip install into the KiCAD folder failed (${msg}); retrying with --user`)
      const { stdout } = await python(install, [...base, '--user'], 15 * 60000, signal)
      for (const l of tail(stdout, 3)) onLog(`pip: ${l}`)
    } else {
      throw new Error(`pip install failed: ${msg}`)
    }
  }
  return checkPython(install, signal)
}

function firstLine(err: unknown): string {
  const raw = err instanceof Error ? ((err as NodeJS.ErrnoException & { stderr?: string }).stderr || err.message) : String(err)
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  // pip's useful line is usually the last one.
  const pick = lines.find((l) => /^error/i.test(l)) ?? lines[lines.length - 1] ?? 'unknown error'
  return pick.length > 240 ? pick.slice(0, 237) + '...' : pick
}

function tail(s: string, n: number): string[] {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.slice(-n)
}
