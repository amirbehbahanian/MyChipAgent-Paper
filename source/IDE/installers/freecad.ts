/**
 * FreeCAD installer (phase 2): detect, and fetch and run the official Windows
 * installer when FreeCAD is missing. Same shape as the KiCAD installer.
 *
 * Detection probes the two parents FreeCAD's installer uses on Windows
 * (`%LOCALAPPDATA%\Programs\FreeCAD 1.1`, `C:\Program Files\FreeCAD 1.1`),
 * newest version first, then PATH, and runs `FreeCADCmd --version`. The
 * folder name carries the version, so nothing is assumed (PITFALLS R11).
 *
 * Installation follows plan §3: the IDE fetches FreeCAD's own installer from
 * FreeCAD's GitHub release (never bundled in ours), checks the file against
 * the SHA256 FreeCAD publishes beside it, runs it silently, and probes again.
 * Facts measured on 2026-10-08:
 *
 * - FreeCAD 1.1.4 is current. One NSIS installer per release, about 519 MB,
 *   named `FreeCAD_<ver>-Windows-x86_64-py311-installer.exe`, with a
 *   `-SHA256.txt` beside it.
 * - `/S` runs it silently. `/CurrentUser` installs into
 *   `%LOCALAPPDATA%\Programs\FreeCAD <major.minor>` with no administrator
 *   prompt; `/AllUsers` installs under Program Files and needs elevation.
 * - The build bundles Python 3.11 (`bin\python.exe`), the GUI binary
 *   (`bin\FreeCAD.exe`) and the windowless one (`bin\FreeCADCmd.exe`).
 * - FreeCAD 1.0 keeps its profile in an unversioned folder and 1.1 in a
 *   versioned one; the IDE gives FreeCAD its own profile, so both work. The
 *   IDE pins to the 1.x line and refuses 0.x and 2.x with a sentence.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { InstallError, compareVersions, download, execFileAsync, fmtMB, freeBytes, remoteSize, runNsis, sha256File, type InstallMode, type LogFn, type ProgressFn } from './common'
import { freecadCandidates, freecadCmdName, freecadGuiName, freecadInstallParent, freecadMissingHint, platform } from './platform'

export interface FreecadInstall {
  found: boolean
  /** e.g. "1.1.4", from `FreeCADCmd --version`. */
  version: string | null
  /** The windowless binary. */
  cmdPath: string | null
  /** The GUI binary the vendor addon runs in; null when the install has none. */
  guiPath: string | null
  /** FreeCAD's bundled Python, which runs the vendor MCP server. */
  pythonExe: string | null
  /** Every location probed, so a "missing" report says where it looked. */
  searched: string[]
  platform: NodeJS.Platform
  /** What to do when the tool is missing; shown in the tool tab. */
  installHint: string
  /** Null when the version is acceptable; otherwise one sentence saying why not. */
  versionProblem: string | null
}

/* ---------------- version policy ---------------- */

/** The FreeCAD line this IDE installs and accepts. */
export const FREECAD_MAJOR = 1

export function versionProblem(version: string | null): string | null {
  if (!version) return 'FreeCAD answered without a version number, so it cannot be checked against the supported line.'
  const major = Number(version.split('.')[0])
  if (!Number.isFinite(major)) return `FreeCAD reported an unreadable version ("${version}").`
  if (major < FREECAD_MAJOR) return `FreeCAD ${version} is older than the ${FREECAD_MAJOR}.x line this IDE supports. Install FreeCAD ${FREECAD_MAJOR}.1 to continue.`
  if (major > FREECAD_MAJOR) return `FreeCAD ${version} is newer than the ${FREECAD_MAJOR}.x line this IDE supports and has not been tested with the mechanical tools. Install FreeCAD ${FREECAD_MAJOR}.1 beside it to continue.`
  return null
}

/* ---------------- detection ---------------- */

function candidates(searched: string[]) {
  const env = process.env
  const override = env.FREECAD_CMD ? [{ cmd: env.FREECAD_CMD, gui: env.FREECAD_GUI ?? null, python: env.FREECAD_PYTHON ?? null }] : []
  return [...override, ...freecadCandidates(searched)]
}

/** `FreeCADCmd --version` prints "FreeCAD 1.1.4 Revision: ..." (and loads the core first, so allow time). */
async function cmdVersion(cmd: string): Promise<string | null> {
  const { stdout, stderr } = await execFileAsync(cmd, ['--version'], { timeout: 90000, windowsHide: true, env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' } })
  const m = /FreeCAD\s+(\d+\.\d+(?:\.\d+)?)/.exec(stdout + '\n' + stderr) ?? /(\d+\.\d+\.\d+)/.exec(stdout)
  return m ? m[1] : null
}

export async function detectFreecad(): Promise<FreecadInstall> {
  const searched: string[] = []
  const hint = freecadMissingHint()
  for (const c of candidates(searched)) {
    searched.push(c.cmd)
    if (!existsSync(c.cmd)) continue
    try {
      const version = await cmdVersion(c.cmd)
      return {
        found: true,
        version,
        cmdPath: c.cmd,
        guiPath: c.gui && existsSync(c.gui) ? c.gui : null,
        pythonExe: c.python && existsSync(c.python) ? c.python : null,
        searched,
        platform: process.platform,
        installHint: '',
        versionProblem: versionProblem(version),
      }
    } catch (err) {
      searched.push(`${c.cmd} (present but "--version" failed: ${err instanceof Error ? err.message : String(err)})`)
    }
  }
  // Last resort: whatever is on PATH.
  const which = process.platform === 'win32' ? 'where' : 'which'
  try {
    const { stdout } = await execFileAsync(which, [freecadCmdName()], { timeout: 5000, windowsHide: true })
    const cmd = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean)
    if (cmd) {
      searched.push(`PATH -> ${cmd}`)
      const version = await cmdVersion(cmd)
      const bin = dirname(cmd)
      const gui = [join(bin, freecadGuiName())].find(existsSync) ?? null
      const python = [join(bin, 'python.exe'), join(bin, 'python3')].find(existsSync) ?? null
      return { found: true, version, cmdPath: cmd, guiPath: gui, pythonExe: python, searched, platform: process.platform, installHint: '', versionProblem: versionProblem(version) }
    }
  } catch {
    searched.push(`PATH (no ${freecadCmdName()})`)
  }
  return { found: false, version: null, cmdPath: null, guiPath: null, pythonExe: null, searched, platform: process.platform, installHint: hint, versionProblem: null }
}

/* ---------------- release lookup ---------------- */

export interface FreecadRelease {
  version: string
  file: string
  urls: string[]
  /** The SHA256 FreeCAD publishes for the file; null when the listing could not be read. */
  sha256: string | null
  /** Where the version came from, for the log. */
  source: string
}

const RELEASES_API = 'https://api.github.com/repos/FreeCAD/FreeCAD/releases?per_page=20'
/** The newest 1.1.x known when this was written, used only when the listing cannot be read. */
const FALLBACK: FreecadRelease = {
  version: '1.1.4',
  file: 'FreeCAD_1.1.4-Windows-x86_64-py311-installer.exe',
  urls: ['https://github.com/FreeCAD/FreeCAD/releases/download/1.1.4/FreeCAD_1.1.4-Windows-x86_64-py311-installer.exe'],
  sha256: '845f7101d33faf257a82a0cadc5f4f3804441f46ee493eb32b92fcf9c7147a24',
  source: 'built-in fallback',
}

interface GhRelease {
  tag_name: string
  prerelease: boolean
  draft: boolean
  assets: { name: string; browser_download_url: string; size: number }[]
}

/** The newest FreeCAD 1.x release with a Windows x86_64 installer, from GitHub's listing. */
export async function resolveFreecadRelease(signal?: AbortSignal): Promise<FreecadRelease> {
  try {
    const res = await fetch(RELEASES_API, { signal, headers: { 'user-agent': 'pallas14-ide', accept: 'application/vnd.github+json' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const list = (await res.json()) as GhRelease[]
    const candidates = list
      .filter((r) => !r.prerelease && !r.draft && new RegExp(`^${FREECAD_MAJOR}\\.\\d+\\.\\d+$`).test(r.tag_name))
      .sort((a, b) => compareVersions(b.tag_name, a.tag_name))
    for (const r of candidates) {
      const asset = r.assets.find((a) => /^FreeCAD_.*-Windows-x86_64-py\d+-installer\.exe$/.test(a.name))
      if (!asset) continue
      const shaAsset = r.assets.find((a) => a.name === `${asset.name}-SHA256.txt`)
      let sha256: string | null = null
      if (shaAsset) {
        try {
          const t = await (await fetch(shaAsset.browser_download_url, { signal, headers: { 'user-agent': 'pallas14-ide' } })).text()
          const m = /([0-9a-f]{64})/i.exec(t)
          sha256 = m ? m[1].toLowerCase() : null
        } catch {
          sha256 = null
        }
      }
      return { version: r.tag_name, file: asset.name, urls: [asset.browser_download_url], sha256, source: RELEASES_API }
    }
    throw new Error(`no ${FREECAD_MAJOR}.x release with a Windows installer listed`)
  } catch (err) {
    return { ...FALLBACK, source: `built-in fallback (listing unreadable: ${err instanceof Error ? err.message : String(err)})` }
  }
}

/* ---------------- download, verify, install ---------------- */

export interface FreecadInstallOptions {
  mode: InstallMode
  downloadsDir: string
  onProgress: ProgressFn
  onLog: LogFn
  signal?: AbortSignal
  /** Skip the download and use this installer file (one the person fetched themselves). */
  localInstaller?: string
}

const MIN_FREE_BYTES = 3 * 1024 * 1024 * 1024
const INSTALL_TIMEOUT_MS = 25 * 60 * 1000

function newestCmd(parent: string): string | null {
  try {
    const dirs = readdirSync(parent, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^FreeCAD(\s|$)/i.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const d of dirs) {
      const cmd = join(parent, d, 'bin', freecadCmdName())
      if (existsSync(cmd)) return cmd
    }
  } catch {
    /* parent not there yet */
  }
  return null
}

/** Run the installer and wait until FreeCADCmd answers under the expected parent. */
async function runInstaller(file: string, mode: InstallMode, onLog: LogFn, signal?: AbortSignal): Promise<void> {
  await runNsis(file, ['/S', mode === 'allusers' ? '/AllUsers' : '/CurrentUser'], mode, 'FreeCAD', onLog, INSTALL_TIMEOUT_MS)
  const parent = freecadInstallParent(mode)
  const started = Date.now()
  for (;;) {
    if (signal?.aborted) throw new InstallError('Install cancelled while the FreeCAD installer was running; it may still finish on its own.', 'installing')
    if (Date.now() - started > INSTALL_TIMEOUT_MS) throw new InstallError('The FreeCAD installer did not finish within 25 minutes.', 'installing')
    const cmd = newestCmd(parent)
    if (cmd) {
      // The binary exists; wait until the installer has stopped writing beside it.
      try {
        await cmdVersion(cmd)
        return
      } catch {
        /* still being written */
      }
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
}

/**
 * Install FreeCAD on Windows: resolve the release, download (or reuse) the
 * installer, check its SHA256, run it, and probe again. Resolves with the new
 * detection result. Throws InstallError with the phase that failed.
 */
export async function installFreecad(opts: FreecadInstallOptions): Promise<FreecadInstall> {
  if (platform() !== 'win32') throw new InstallError('The IDE installs FreeCAD on Windows only in this version; Mac and Linux follow in phase 8.', 'resolving')
  const { onProgress, onLog, signal } = opts
  mkdirSync(opts.downloadsDir, { recursive: true })

  let file: string
  let expectedSha: string | null = null
  if (opts.localInstaller) {
    if (!existsSync(opts.localInstaller)) throw new InstallError(`The installer file ${opts.localInstaller} does not exist.`, 'resolving')
    file = opts.localInstaller
    onProgress({ phase: 'resolving', message: `Using the installer at ${file}` })
  } else {
    onProgress({ phase: 'resolving', message: 'Looking up the newest FreeCAD 1.1 release…' })
    const release = await resolveFreecadRelease(signal)
    onLog(`release ${release.version} (${release.file}) from ${release.source}${release.sha256 ? '' : '; no published SHA256 found'}`)
    file = join(opts.downloadsDir, release.file)
    expectedSha = release.sha256

    const free = freeBytes(opts.downloadsDir)
    const freeInstall = freeBytes(dirname(freecadInstallParent(opts.mode))) ?? freeBytes(homedir())
    const least = Math.min(free ?? Infinity, freeInstall ?? Infinity)
    if (least < MIN_FREE_BYTES) {
      throw new InstallError(`Not enough free disk space: FreeCAD needs about 3 GB for the download and the install, and ${fmtMB(least)} is free.`, 'resolving')
    }

    const size = await remoteSize(release.urls, signal)
    const done = existsSync(file) && (size === null || statSync(file).size === size)
    if (done) {
      onLog(`reusing the finished download at ${file}`)
    } else {
      if (existsSync(file)) rmSync(file, { force: true })
      onProgress({ phase: 'downloading', message: `Downloading FreeCAD ${release.version}…`, percent: 0, total: size ?? undefined })
      await download('FreeCAD', release.urls, file, size, onProgress, onLog, signal)
    }
  }

  onProgress({ phase: 'verifying', message: 'Checking the installer’s checksum…' })
  const actual = await sha256File(file)
  if (expectedSha) {
    onLog(`sha256 ${actual}${actual === expectedSha ? ' (matches the published checksum)' : ` (published ${expectedSha})`}`)
    if (actual !== expectedSha) {
      rmSync(file, { force: true })
      throw new InstallError('The downloaded file does not match the checksum FreeCAD published. It was deleted; try the download again.', 'verifying')
    }
  } else {
    onLog(`sha256 ${actual} (no published checksum to compare against)`)
  }

  // FreeCAD's installer asks Windows for the highest rights available, so an administrator
  // account sees a prompt even for a per-user install (measured 2026-10-08).
  onProgress({ phase: 'installing', message: opts.mode === 'allusers' ? 'Installing FreeCAD for all users. Answer the administrator prompt if Windows shows one…' : 'Installing FreeCAD for this user. FreeCAD’s installer may show an administrator prompt; answer it, then this takes a few minutes…' })
  await runInstaller(file, opts.mode, onLog, signal)

  const install = await detectFreecad()
  if (!install.found) throw new InstallError('The installer finished but FreeCAD was not found afterwards. Probe again, or install it by hand from freecad.org.', 'installing')
  if (install.versionProblem) throw new InstallError(install.versionProblem, 'installing')
  onProgress({ phase: 'done', message: `FreeCAD ${install.version} installed at ${install.cmdPath}` })
  return install
}
