/**
 * openEMS installer (phase 5): detect the field solver, the IDE's own Python
 * and the packages in it, and fetch and set up all three when they are
 * missing. Same shape as the ngspice and Elmer installers: no installer
 * program, "install" is download, hash, unpack, then one scripted package
 * step. Everything comes from the projects' own release pages; nothing is
 * bundled with the IDE.
 *
 * Facts measured on 2026-10-12 (the spike in
 * mcps/mcp experience/openems/native-windows-spike/):
 *
 * - openEMS v0.37.0 (2026-10-09) is the first stable release with a Windows
 *   package: `openEMS_x64_v0.37.0_msvc.zip` on GitHub, 65 MB, 150 MB unpacked
 *   to one `openEMS` folder with the solver, its DLLs and `python/` holding
 *   wheels for Python 3.13 and 3.14. GitHub publishes no checksum; the IDE
 *   records the SHA256 it measured.
 * - python.org's embeddable package (`python-3.13.16-embed-amd64.zip`, 11 MB)
 *   is a plain zip with a published SHA256. It ships without pip and with a
 *   `python313._pth` file that disables site-packages and ignores PYTHONPATH,
 *   so: uncomment `import site`, unpack pip's wheel into Lib/site-packages
 *   (pip refuses to install itself from a wheel it is running from), and build
 *   gerber2ems with `--no-build-isolation` after installing the build tools.
 * - The openEMS Python modules load the solver's DLLs from its folder, which
 *   must be on the process's DLL search path; the driver adds it itself.
 * - gerber2ems (Antmicro, Apache-2.0) is pinned to a commit, with the one-line
 *   tokenizer fix from mcps/mcp experience/openems/camstepper2-trace-si applied
 *   before the install (patch_gerber2ems.py beside the server). nanomesh, its
 *   geometry library, lists 1.2 GB of packages it never imports; the IDE installs
 *   it without them and names what it really loads (500 MB in all).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { InstallError, compareVersions, download, execFileAsync, fmtMB, freeBytes, remoteSize, sha256File, type LogFn, type ProgressFn } from './common'
import { idePythonCandidates, openemsCandidates, openemsExeName, openemsInstallRoot, openemsMissingHint, platform, sevenZipCandidates, windowsTarPath } from './platform'

export interface IdePython {
  found: boolean
  exePath: string | null
  home: string | null
  version: string | null
  /** The modules the server needs all import. */
  packagesOk: boolean
  missing: string[]
  detail: string
}

export interface OpenemsInstall {
  found: boolean
  /** e.g. "0.37.0" */
  version: string | null
  exePath: string | null
  /** The folder with the solver and its DLLs (the Python modules load them from here). */
  home: string | null
  python: IdePython
  /** Every location probed, so a "missing" report says where it looked. */
  searched: string[]
  platform: NodeJS.Platform
  /** What to do when the tool is missing; shown in the tool tab. */
  installHint: string
  /** Null when the versions are acceptable; otherwise one sentence saying why not. */
  versionProblem: string | null
}

/* ---------------- version policy ---------------- */

/** The first release with a Windows package and the probe-name check the driver works around. */
export const OPENEMS_MIN = '0.37.0'
/** The modules the server's driver imports; all must be present in the IDE's Python. */
export const REQUIRED_MODULES = ['CSXCAD', 'openEMS', 'gerber2ems', 'nanomesh', 'skrf', 'numpy', 'scipy', 'matplotlib', 'PIL', 'yaml', 'serde', 'h5py']

export function versionProblem(version: string | null): string | null {
  if (!version) return 'openEMS answered without a version number, so it cannot be checked against the supported line.'
  if (compareVersions(version, OPENEMS_MIN) < 0) return `openEMS ${version} is older than ${OPENEMS_MIN}, the first release with a stable Windows package. Install the current release to continue.`
  return null
}

/* ---------------- detection ---------------- */

/** The IDE's Python must never see the person's own user site-packages (%APPDATA%\Python), which shadowed the IDE's numpy and made pip skip it (measured 2026-10-12). */
export const ISOLATED_PYTHON_ENV = { PYTHONNOUSERSITE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }

/** `openEMS --version` prints its banner and exits with code 127 (measured 2026-10-12), so the banner is read whatever the exit code. */
async function solverVersion(exe: string): Promise<string | null> {
  let text: string
  try {
    const { stdout, stderr } = await execFileAsync(exe, ['--version'], { timeout: 30000, windowsHide: true })
    text = stdout + '\n' + stderr
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
    if (e.code === 'ENOENT' || !(e.stdout || e.stderr)) throw err
    text = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
  }
  const m = /version\s+v?(\d+\.\d+\.\d+(?:-[\w.]+)?)/i.exec(text)
  return m ? m[1] : null
}

/** Try the imports the driver needs, with the solver folder on the DLL path, and say which fail. */
export async function checkIdePython(exe: string, home: string, solverHome: string | null): Promise<Pick<IdePython, 'packagesOk' | 'missing' | 'detail' | 'version'>> {
  const code = [
    'import json, os, sys',
    solverHome ? `os.add_dll_directory(${JSON.stringify(solverHome)})` : '',
    'missing = []',
    `for m in ${JSON.stringify(REQUIRED_MODULES)}:`,
    '    try:',
    '        __import__(m)',
    '    except Exception as e:',
    '        missing.append(m + ": " + str(e)[:120])',
    // gerber2ems reads guidelines.yml beside its code; an install without it imports fine and fails on the first solve.
    'try:',
    '    import gerber2ems',
    '    if not any(os.path.exists(os.path.join(d, "guidelines.yml")) for d in list(gerber2ems.__path__)):',
    '        missing.append("gerber2ems data: guidelines.yml is not installed beside the package")',
    'except Exception:',
    '    pass',
    'print("PALLAS_PY " + json.dumps({"version": sys.version.split()[0], "missing": missing}))',
  ].join('\n')
  try {
    const { stdout } = await execFileAsync(exe, ['-c', code], { timeout: 120000, windowsHide: true, env: { ...process.env, ...ISOLATED_PYTHON_ENV, MPLBACKEND: 'Agg' } })
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith('PALLAS_PY '))
    if (!line) return { packagesOk: false, missing: REQUIRED_MODULES, detail: 'the interpreter printed no report', version: null }
    const r = JSON.parse(line.slice('PALLAS_PY '.length)) as { version: string; missing: string[] }
    return { packagesOk: r.missing.length === 0, missing: r.missing.map((m) => m.split(':')[0]), detail: r.missing.length ? r.missing.join('; ') : `all ${REQUIRED_MODULES.length} modules import`, version: r.version }
  } catch (err) {
    return { packagesOk: false, missing: REQUIRED_MODULES, detail: `the interpreter could not run: ${(err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0]}`, version: null }
  }
}

export async function detectOpenems(): Promise<OpenemsInstall> {
  const searched: string[] = []
  const hint = openemsMissingHint()
  const override = process.env.PALLAS_OPENEMS_HOME
  const cands = [...(override ? [{ exe: join(override, openemsExeName()), home: override, root: dirname(override) }] : []), ...openemsCandidates(searched)]
  let solver: { exe: string; home: string; version: string | null } | null = null
  for (const c of cands) {
    searched.push(c.exe)
    if (!existsSync(c.exe)) continue
    try {
      solver = { exe: c.exe, home: c.home, version: await solverVersion(c.exe) }
      break
    } catch (err) {
      searched.push(`${c.exe} (present but "--version" failed: ${err instanceof Error ? err.message : String(err)})`)
    }
  }
  let python: IdePython = { found: false, exePath: null, home: null, version: null, packagesOk: false, missing: REQUIRED_MODULES, detail: 'no IDE Python' }
  const pyOverride = process.env.PALLAS_OPENEMS_PYTHON
  const pyCands = [...(pyOverride ? [{ exe: pyOverride, home: dirname(pyOverride), version: 'manual' }] : []), ...idePythonCandidates(searched)]
  for (const c of pyCands) {
    searched.push(`python: ${c.exe}`)
    if (!existsSync(c.exe)) continue
    const check = await checkIdePython(c.exe, c.home, solver?.home ?? null)
    python = { found: true, exePath: c.exe, home: c.home, version: check.version ?? c.version, packagesOk: check.packagesOk, missing: check.missing, detail: check.detail }
    if (check.packagesOk) break
  }
  if (!solver) {
    return { found: false, version: null, exePath: null, home: null, python, searched, platform: process.platform, installHint: hint, versionProblem: null }
  }
  const vp = versionProblem(solver.version)
  return {
    found: true,
    version: solver.version,
    exePath: solver.exe,
    home: solver.home,
    python,
    searched,
    platform: process.platform,
    installHint: python.found && python.packagesOk ? '' : python.found ? `openEMS is installed but its Python packages are not complete (${python.detail}). Use the Install button to finish the setup.` : 'openEMS is installed but the IDE’s Python for it is not. Use the Install button to finish the setup.',
    versionProblem: vp,
  }
}

/* ---------------- releases ---------------- */

export interface ArchiveRelease {
  version: string
  file: string
  urls: string[]
  sha256: string | null
  source: string
  /** The folder the archive unpacks to, relative to the staging folder ('' when it has none). */
  topFolder: string
  /** A file that proves the unpack worked, relative to the top folder. */
  proof: string
}

/** Hashes measured by the IDE's developers (openEMS and gerber2ems publish none); python.org publishes this one and it matched. */
const KNOWN_SHA256: Record<string, string> = {
  'openems-0.37.0': 'e4f14fd6e9be7d0c1fd9c244768c21c1c2b62b8aa81f08253ebf6e06040cda5a',
  'python-3.13.16': '97dae5274cc54867065e8d5a3226e48c35017ed332a0fdb0e27d5b5821961297',
  'pip-26.2.1': '71138adf1f4ca900cdb7d289c21b7494329f2332b6d85f0e1c42108c0384ed3e',
  'gerber2ems-3d5345508e8914fe16f059c5c8e9afbcbde53efd': 'bc5c9bc4880ee113cf4d76c417ab63c3f98cc8d0879afcb334bd1576dcbbc685',
}

/** The Python line the openEMS wheels and the measured package set are for. */
export const PYTHON_VERSION = '3.13.16'
export const PIP_VERSION = '26.2.1'
export const PIP_URL = 'https://files.pythonhosted.org/packages/f3/6e/1736e5b4ae2b778ef2f81c47d797de9f891d4d8acb047a24ca37a60294dd/pip-26.2.1-py3-none-any.whl'
/** gerber2ems main at 2026-10-07; the fix the IDE applies is not upstream yet. */
export const GERBER2EMS_COMMIT = '3d5345508e8914fe16f059c5c8e9afbcbde53efd'
/**
 * What the driver imports, pinned to the set measured on 2026-10-12. nanomesh is installed
 * without its declared dependencies (itk, scikit-learn, notebook widgets: 700 MB it never
 * loads) and the modules it does load at import time are named here instead.
 */
export const PACKAGE_PINS = [
  'numpy==2.4.2',
  'scipy==1.17.0',
  'matplotlib==3.10.8',
  'coloredlogs==15.0.1',
  'scikit-rf==1.9.0',
  'pillow==12.1.0',
  'pyserde==0.28.0',
  'PyYAML==6.0.3',
  'h5py==3.16.0',
  'pandas==3.0.0',
  'meshio==5.3.5',
  'scikit-image==0.26.0',
  'triangle==20250106',
  'pyvista==0.49.1',
  'ipython==9.17.1',
  'ipywidgets==8.1.9',
]
export const BUILD_TOOL_PINS = ['setuptools==84.0.0', 'wheel==0.48.0', 'setuptools-scm==10.3.4']

function openemsReleaseFor(version: string, source: string): ArchiveRelease {
  const file = `openEMS_x64_v${version}_msvc.zip`
  return { version, file, urls: [`https://github.com/thliebig/openEMS-Project/releases/download/v${version}/${file}`], sha256: KNOWN_SHA256[`openems-${version}`] ?? null, source, topFolder: 'openEMS', proof: openemsExeName() }
}

function pythonRelease(): ArchiveRelease {
  const file = `python-${PYTHON_VERSION}-embed-amd64.zip`
  return { version: PYTHON_VERSION, file, urls: [`https://www.python.org/ftp/python/${PYTHON_VERSION}/${file}`], sha256: KNOWN_SHA256[`python-${PYTHON_VERSION}`] ?? null, source: 'python.org', topFolder: '', proof: 'python.exe' }
}

function pipRelease(): ArchiveRelease {
  return { version: PIP_VERSION, file: `pip-${PIP_VERSION}-py3-none-any.whl`, urls: [PIP_URL], sha256: KNOWN_SHA256[`pip-${PIP_VERSION}`] ?? null, source: 'PyPI', topFolder: '', proof: '' }
}

function gerber2emsRelease(): ArchiveRelease {
  return { version: GERBER2EMS_COMMIT.slice(0, 12), file: `gerber2ems-${GERBER2EMS_COMMIT}.zip`, urls: [`https://github.com/antmicro/gerber2ems/archive/${GERBER2EMS_COMMIT}.zip`], sha256: KNOWN_SHA256[`gerber2ems-${GERBER2EMS_COMMIT}`] ?? null, source: 'GitHub', topFolder: `gerber2ems-${GERBER2EMS_COMMIT}`, proof: 'pyproject.toml' }
}

/** The newest stable openEMS release on GitHub with a Windows package; 0.37.0 when the API cannot be read. */
export async function resolveOpenemsRelease(signal?: AbortSignal): Promise<ArchiveRelease> {
  try {
    const res = await fetch('https://api.github.com/repos/thliebig/openEMS-Project/releases/latest', { signal, headers: { 'user-agent': 'pallas14-ide', accept: 'application/vnd.github+json' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const rel = (await res.json()) as { tag_name?: string; prerelease?: boolean; assets?: { name: string }[] }
    const version = (rel.tag_name ?? '').replace(/^v/, '')
    if (!version || rel.prerelease) throw new Error('no stable release')
    const want = openemsReleaseFor(version, 'GitHub releases')
    if (!rel.assets?.some((a) => a.name === want.file)) throw new Error(`release ${version} has no ${want.file}`)
    if (compareVersions(version, OPENEMS_MIN) < 0) throw new Error(`latest ${version} is below ${OPENEMS_MIN}`)
    return want
  } catch (err) {
    return openemsReleaseFor('0.37.0', `built-in fallback (release lookup failed: ${err instanceof Error ? err.message : String(err)})`)
  }
}

/* ---------------- download, verify, unpack ---------------- */

export interface OpenemsInstallOptions {
  downloadsDir: string
  /** The folder holding the IDE's own openEMS server (for patch_gerber2ems.py). */
  serverDir: string
  onProgress: ProgressFn
  onLog: LogFn
  signal?: AbortSignal
}

const MIN_FREE_BYTES = 2500 * 1024 * 1024
const UNPACK_TIMEOUT_MS = 15 * 60 * 1000
const PIP_TIMEOUT_MS = 30 * 60 * 1000

async function unpackZip(file: string, dest: string, proof: string, onLog: LogFn, signal?: AbortSignal): Promise<string> {
  mkdirSync(dest, { recursive: true })
  const attempts: string[] = []
  const tar = windowsTarPath()
  if (tar && existsSync(tar)) {
    onLog(`unpacking with ${tar}`)
    try {
      await execFileAsync(tar, ['-xf', file, '-C', dest], { timeout: UNPACK_TIMEOUT_MS, windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024 })
    } catch (err) {
      attempts.push(`tar: ${(err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0]}`)
    }
    if (existsSync(proof)) return 'tar'
  } else attempts.push('tar.exe is not on this Windows install')
  for (const sz of sevenZipCandidates()) {
    if (!existsSync(sz)) continue
    onLog(`unpacking with ${sz}`)
    try {
      await execFileAsync(sz, ['x', '-y', `-o${dest}`, file], { timeout: UNPACK_TIMEOUT_MS, windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024 })
    } catch (err) {
      attempts.push(`7-Zip: ${(err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0]}`)
    }
    if (existsSync(proof)) return '7-Zip'
  }
  throw new InstallError(`The archive ${file} could not be unpacked (${attempts.join('; ') || 'no unpacker found'}). Install 7-Zip from 7-zip.org, or unpack it by hand into ${dirname(dest)} and probe again.`, 'installing')
}

async function fetchArchive(label: string, release: ArchiveRelease, opts: OpenemsInstallOptions): Promise<string> {
  const { onProgress, onLog, signal } = opts
  onLog(`${label} ${release.version} (${release.file}) from ${release.source}${release.sha256 ? '' : '; no known SHA256 for this release, the download is hashed and logged'}`)
  const file = join(opts.downloadsDir, release.file)
  const size = await remoteSize(release.urls, signal)
  const done = existsSync(file) && statSync(file).size > 0 && (size === null || statSync(file).size === size)
  if (done) onLog(`reusing the finished download at ${file}`)
  else {
    if (existsSync(file)) rmSync(file, { force: true })
    onProgress({ phase: 'downloading', message: `Downloading ${label} ${release.version}…`, percent: 0, total: size ?? undefined })
    await download(label, release.urls, file, size, onProgress, onLog, signal)
  }
  onProgress({ phase: 'verifying', message: `Checking the ${label} download’s checksum…` })
  const actual = await sha256File(file)
  if (release.sha256) {
    onLog(`${label} sha256 ${actual}${actual === release.sha256 ? ' (matches the hash the IDE knows for this release)' : ` (the IDE knows ${release.sha256})`}`)
    if (actual !== release.sha256) {
      rmSync(file, { force: true })
      throw new InstallError(`The downloaded ${label} does not match the checksum the IDE knows for this release. It was deleted; try the download again.`, 'verifying')
    }
  } else onLog(`${label} sha256 ${actual} (no known checksum to compare against)`)
  return file
}

/** Unpack into `<root>/<name>.unpacking`, check the proof, rename into `<root>/<name>`. */
async function place(label: string, file: string, release: ArchiveRelease, root: string, name: string, opts: OpenemsInstallOptions): Promise<string> {
  const target = join(root, name)
  const staging = join(root, `${name}.unpacking`)
  opts.onProgress({ phase: 'installing', message: `Unpacking ${label} ${release.version} into ${target}…` })
  rmSync(staging, { recursive: true, force: true })
  const proof = release.topFolder ? join(staging, release.topFolder, release.proof) : join(staging, release.proof)
  const how = await unpackZip(file, staging, proof, opts.onLog, opts.signal)
  if (opts.signal?.aborted) {
    rmSync(staging, { recursive: true, force: true })
    throw new InstallError('Install cancelled while unpacking.', 'installing')
  }
  rmSync(target, { recursive: true, force: true })
  renameSync(staging, target)
  opts.onLog(`${label} unpacked with ${how} into ${target}`)
  return target
}

async function pip(python: string, args: string[], label: string, opts: OpenemsInstallOptions, env: Record<string, string> = {}): Promise<void> {
  opts.onLog(`pip ${args.slice(0, 4).join(' ')}${args.length > 4 ? ' …' : ''}`)
  try {
    // `--no-warn-script-location` belongs to the install command, not to pip itself (measured 2026-10-12: pip rejects it as a global option).
    const argv = args[0] === 'install' ? ['install', '--no-warn-script-location', ...args.slice(1)] : args
    const { stdout, stderr } = await execFileAsync(python, ['-m', 'pip', '--disable-pip-version-check', ...argv], {
      timeout: PIP_TIMEOUT_MS,
      windowsHide: true,
      signal: opts.signal,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, ...ISOLATED_PYTHON_ENV, PIP_NO_INPUT: '1', ...env },
    })
    const last = (stdout + '\n' + stderr).split(/\r?\n/).filter((l) => l.trim()).slice(-2).join(' | ')
    opts.onLog(`${label}: ${last.slice(0, 300)}`)
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
    const lines = `${e.stderr ?? ''}\n${e.stdout ?? ''}`.split(/\r?\n/).filter((l) => l.trim())
    const telling = lines.filter((l) => /error|ERROR|No matching|Could not|no such option/i.test(l)).slice(-4)
    const text = (telling.length ? telling : lines.slice(-3)).join(' | ')
    if (opts.signal?.aborted) throw new InstallError('Install cancelled while installing the Python packages.', 'installing')
    throw new InstallError(`The Python package step "${label}" failed: ${text || (e.message ?? '').split(/\r?\n/)[0]}`, 'installing')
  }
}

/**
 * Set up the IDE's Python: the embeddable interpreter, pip from its wheel, the openEMS wheels
 * from the unpacked solver, the build tools, gerber2ems at the pinned commit with the fix, and
 * the packages the driver imports. Returns the interpreter path.
 */
async function preparePython(solverHome: string, opts: OpenemsInstallOptions): Promise<string> {
  const root = openemsInstallRoot()
  const pyName = `python-${PYTHON_VERSION}`
  let pyHome = join(root, pyName)
  const exe = join(pyHome, 'python.exe')
  if (!existsSync(exe)) {
    const file = await fetchArchive('Python', pythonRelease(), opts)
    pyHome = await place('Python', file, pythonRelease(), root, pyName, opts)
  }
  // Site-packages on: the embeddable package ships with `#import site` commented out.
  const pth = readdirSync(pyHome).find((f) => /^python\d+\._pth$/.test(f))
  if (pth) {
    const p = join(pyHome, pth)
    const text = readFileSync(p, 'utf8')
    if (/^#import site/m.test(text)) writeFileSync(p, text.replace(/^#import site/m, 'import site'))
  }
  // pip, by unpacking its wheel: a wheel is a zip, and pip refuses to install itself from one it runs from.
  const site = join(pyHome, 'Lib', 'site-packages')
  mkdirSync(site, { recursive: true })
  if (!existsSync(join(site, 'pip'))) {
    const whl = await fetchArchive('pip', pipRelease(), opts)
    opts.onProgress({ phase: 'installing', message: 'Setting up pip in the IDE’s Python…' })
    const tar = windowsTarPath()
    if (!tar || !existsSync(tar)) throw new InstallError('tar.exe is not on this Windows install, so pip’s wheel cannot be unpacked.', 'installing')
    await execFileAsync(tar, ['-xf', whl, '-C', site], { timeout: UNPACK_TIMEOUT_MS, windowsHide: true, signal: opts.signal })
  }
  const wheelsDir = join(solverHome, 'python')
  const tag = `cp${PYTHON_VERSION.split('.').slice(0, 2).join('')}`
  const wheels = existsSync(wheelsDir) ? readdirSync(wheelsDir).filter((f) => f.endsWith('.whl') && f.includes(`-${tag}-`)) : []
  if (wheels.length < 2) throw new InstallError(`The openEMS package has no Python wheels for ${tag} in ${wheelsDir}; the IDE needs csxcad and openems wheels for its Python ${PYTHON_VERSION}.`, 'installing')
  opts.onProgress({ phase: 'installing', message: 'Installing the openEMS Python modules…' })
  await pip(exe, ['install', ...wheels.map((w) => join(wheelsDir, w))], 'openEMS wheels', opts)
  opts.onProgress({ phase: 'installing', message: 'Installing the build tools…' })
  await pip(exe, ['install', ...BUILD_TOOL_PINS], 'build tools', opts)
  // gerber2ems at the pinned commit, patched, built without isolation (the embeddable Python cannot see pip's isolated build env).
  const g2eRel = gerber2emsRelease()
  const g2eZip = await fetchArchive('gerber2ems', g2eRel, opts)
  const g2eDir = await place('gerber2ems', g2eZip, g2eRel, join(opts.downloadsDir, 'src'), `gerber2ems-${g2eRel.version}`, opts)
  const src = join(g2eDir, g2eRel.topFolder)
  const patch = join(opts.serverDir, 'patch_gerber2ems.py')
  if (!existsSync(patch)) throw new InstallError(`The IDE’s gerber2ems patch script is missing (${patch}). Reinstall the IDE.`, 'installing')
  const { stdout } = await execFileAsync(exe, [patch, src], { timeout: 60000, windowsHide: true, env: { ...process.env, ...ISOLATED_PYTHON_ENV } })
  opts.onLog(`gerber2ems patch: ${stdout.trim()}`)
  if (/NOT FOUND/.test(stdout)) throw new InstallError(`gerber2ems’s source no longer has a line the IDE patches (${stdout.trim()}); the pinned commit may have changed.`, 'installing')
  opts.onProgress({ phase: 'installing', message: 'Installing gerber2ems and the packages it needs (about 400 MB from PyPI)…' })
  await pip(exe, ['install', '--no-deps', '--no-build-isolation', 'nanomesh==0.9.1', src], 'gerber2ems', opts, { SETUPTOOLS_SCM_PRETEND_VERSION: `0.0.0+pallas.${g2eRel.version}` })
  await pip(exe, ['install', ...PACKAGE_PINS], 'packages', opts)
  // gerber2ems is a namespace package (no __init__.py) whose data files pip leaves behind when it is
  // built from an archive (measured 2026-10-12); copy them beside the installed code.
  const installed = join(site, 'gerber2ems')
  if (existsSync(installed)) {
    for (const f of readdirSync(join(src, 'src', 'gerber2ems'))) {
      if (/\.(yml|yaml|mplstyle)$/.test(f)) copyFileSync(join(src, 'src', 'gerber2ems', f), join(installed, f))
    }
    opts.onLog('gerber2ems data files copied beside the installed package')
  }
  return exe
}

/**
 * Install openEMS and the IDE's Python with its packages on Windows: resolve
 * the release, download (or reuse) each archive, hash it, unpack it into a
 * staging folder, rename it into place, run the package step, and probe again.
 */
export async function installOpenems(opts: OpenemsInstallOptions): Promise<OpenemsInstall> {
  if (platform() !== 'win32') throw new InstallError('The IDE installs openEMS on Windows only in this version; Mac and Linux follow in phase 8.', 'resolving')
  mkdirSync(opts.downloadsDir, { recursive: true })
  const before = await detectOpenems()
  const needSolver = !before.found || before.versionProblem !== null
  const needPython = !before.python.found || !before.python.packagesOk
  if (!needSolver && !needPython) return before

  const free = freeBytes(opts.downloadsDir)
  if (free !== null && free < MIN_FREE_BYTES) {
    throw new InstallError(`Not enough free disk space: openEMS, its Python and the packages need about 2.5 GB for the downloads and the unpacked folders, and ${fmtMB(free)} is free.`, 'resolving')
  }

  let solverHome = before.home
  if (needSolver || !solverHome) {
    opts.onProgress({ phase: 'resolving', message: 'Looking up the newest openEMS release…' })
    const release = await resolveOpenemsRelease(opts.signal)
    const file = await fetchArchive('openEMS', release, opts)
    const dir = await place('openEMS', file, release, openemsInstallRoot(), release.version, opts)
    solverHome = join(dir, release.topFolder)
  } else opts.onLog(`openEMS ${before.version} is already installed at ${before.home}`)

  opts.onProgress({ phase: 'installing', message: 'Setting up the IDE’s Python for openEMS…' })
  await preparePython(solverHome, opts)

  const install = await detectOpenems()
  if (!install.found) throw new InstallError('The archive was unpacked but openEMS was not found afterwards. Probe again, or report this.', 'installing')
  if (install.versionProblem) throw new InstallError(install.versionProblem, 'installing')
  if (!install.python.found || !install.python.packagesOk) throw new InstallError(`The packages were installed but the IDE’s Python still cannot import them: ${install.python.detail}`, 'installing')
  opts.onProgress({ phase: 'done', message: `openEMS ${install.version} installed at ${install.exePath}; Python ${install.python.version} with its packages at ${install.python.exePath}` })
  return install
}
