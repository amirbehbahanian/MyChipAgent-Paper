/**
 * KiCAD installer: detect, and (phase 1) fetch and run the official Windows
 * installer when KiCAD is missing.
 *
 * Detection probes the places KiCAD installs itself on Windows and Mac, runs
 * `kicad-cli version`, and reports what it found and every place it looked.
 * The lesson this encodes, from the repo's PITFALLS: never assume a version
 * directory. KiCAD's path carries the version number, so an upgrade silently
 * breaks any hardcoded path. Probe, then trust.
 *
 * Installation follows plan §3: the IDE fetches KiCAD's own signed installer
 * from KiCAD's own mirrors (never bundled in ours), verifies the file's
 * Authenticode signature (KiCAD publishes no checksums), runs it silently, and
 * then probes again. Facts measured on 2026-10-07:
 *
 * - `/S` runs the NSIS installer silently. `/currentuser` installs under
 *   %LOCALAPPDATA%\Programs\KiCad\<ver> with no administrator prompt;
 *   `/allusers` installs under Program Files and needs elevation.
 * - The NSIS process returns at once and keeps working in a copy of itself, so
 *   completion is detected by polling for kicad-cli, not by the exit code.
 * - The installer is about 969 MB. The CERN mirror answers HEAD requests and
 *   byte ranges, so downloads resume.
 * - KiCAD 11 will stop bundling Python, which the MCP server depends on, so
 *   this IDE pins to the 10.x line.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { InstallError, compareVersions, download, execFileAsync, fmtMB, freeBytes, remoteSize, runNsis, type InstallMode, type InstallPhase, type InstallProgress, type LogFn, type ProgressFn } from './common'
import { kicadCandidates, kicadCliName, kicadInstallRoot, kicadMissingHint, kicadPythonName, platform } from './platform'

// The shared installer pieces moved to common.ts in phase 2; these names stay importable from here.
export { InstallError }
export type { InstallMode, InstallPhase, InstallProgress }

export interface KicadInstall {
  found: boolean
  /** e.g. "10.0.5", from `kicad-cli version`. */
  version: string | null
  cliPath: string | null
  /** KiCAD's bundled Python, which is the only one that can import pcbnew. */
  pythonExe: string | null
  /** Where pcbnew.py lives, for PYTHONPATH. */
  sitePackages: string | null
  /** Every location probed, so a "missing" report says where it looked. */
  searched: string[]
  platform: NodeJS.Platform
  /** What to do when the tool is missing; shown in the tool tab. */
  installHint: string
  /** Null when the version is acceptable; otherwise one sentence saying why not. */
  versionProblem: string | null
}

/* ---------------- version policy ---------------- */

/** The KiCAD line this IDE installs and accepts. 11 drops the bundled Python the MCP server needs. */
export const KICAD_MAJOR = 10

export function versionProblem(version: string | null): string | null {
  if (!version) return 'KiCAD answered without a version number, so it cannot be checked against the supported line.'
  const major = Number(version.split('.')[0])
  if (!Number.isFinite(major)) return `KiCAD reported an unreadable version ("${version}").`
  if (major < KICAD_MAJOR) return `KiCAD ${version} is older than the ${KICAD_MAJOR}.x line this IDE supports. Install KiCAD ${KICAD_MAJOR} to continue.`
  if (major > KICAD_MAJOR) return `KiCAD ${version} is newer than the ${KICAD_MAJOR}.x line this IDE supports; KiCAD ${major} no longer bundles the Python the board tools need. Install KiCAD ${KICAD_MAJOR} beside it to continue.`
  return null
}

/* ---------------- detection ---------------- */

/** Everywhere KiCAD could be, from platform.ts, after an explicit override. */
function candidates(searched: string[]) {
  const env = process.env
  const override = env.KICAD_CLI ? [{ cli: env.KICAD_CLI, python: env.KICAD_PYTHON ?? null, site: env.PYTHONPATH ?? null }] : []
  return [...override, ...kicadCandidates(searched)]
}

async function cliVersion(cli: string): Promise<string | null> {
  const { stdout } = await execFileAsync(cli, ['version'], { timeout: 15000, windowsHide: true })
  return stdout.trim().split(/\s+/)[0] || null
}

export async function detectKicad(): Promise<KicadInstall> {
  const searched: string[] = []
  const hint = kicadMissingHint()
  for (const c of candidates(searched)) {
    searched.push(c.cli)
    if (!existsSync(c.cli)) continue
    try {
      const version = await cliVersion(c.cli)
      return {
        found: true,
        version,
        cliPath: c.cli,
        pythonExe: c.python && existsSync(c.python) ? c.python : null,
        sitePackages: c.site,
        searched,
        platform: process.platform,
        installHint: '',
        versionProblem: versionProblem(version),
      }
    } catch (err) {
      searched.push(`${c.cli} (present but "version" failed: ${err instanceof Error ? err.message : String(err)})`)
    }
  }
  // Last resort: whatever is on PATH.
  const which = process.platform === 'win32' ? 'where' : 'which'
  try {
    const { stdout } = await execFileAsync(which, ['kicad-cli'], { timeout: 5000, windowsHide: true })
    const cli = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean)
    if (cli) {
      searched.push(`PATH -> ${cli}`)
      const version = await cliVersion(cli)
      const bin = dirname(cli)
      const python = [join(bin, kicadPythonName())].find(existsSync) ?? null
      const site = [join(bin, 'Lib', 'site-packages')].find(existsSync) ?? null
      return { found: true, version, cliPath: cli, pythonExe: python, sitePackages: site, searched, platform: process.platform, installHint: '', versionProblem: versionProblem(version) }
    }
  } catch {
    searched.push('PATH (no kicad-cli)')
  }
  return { found: false, version: null, cliPath: null, pythonExe: null, sitePackages: null, searched, platform: process.platform, installHint: hint, versionProblem: null }
}

/* ---------------- release lookup ---------------- */

export interface KicadRelease {
  version: string
  file: string
  /** Mirrors in the order to try them. */
  urls: string[]
  /** Where the version list came from, for the log. */
  source: string
}

/** KiCAD's own release listing. Plain HTML; file names carry the version. */
const EXPLORE_URL = 'https://downloads.kicad.org/kicad/windows/explore/stable'
/** The newest 10.0.x known when this was written, used only when the listing cannot be read. */
const FALLBACK_VERSION = '10.0.7'

function mirrorsFor(file: string): string[] {
  return [
    `https://kicad-downloads.s3.cern.ch/windows/stable/${file}`,
    `https://mirrors.mit.edu/kicad/windows/stable/${file}`,
    `https://mirror.aarnet.edu.au/pub/kicad/windows/stable/${file}`,
  ]
}

function windowsArch(): 'x86_64' | 'arm64' {
  return process.arch === 'arm64' ? 'arm64' : 'x86_64'
}

/** The newest KiCAD 10 release for this machine's architecture, from KiCAD's listing. */
export async function resolveRelease(signal?: AbortSignal): Promise<KicadRelease> {
  const arch = windowsArch()
  try {
    const res = await fetch(EXPLORE_URL, { signal, headers: { 'user-agent': 'pallas14-ide' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const html = await res.text()
    const re = new RegExp(`kicad-(${KICAD_MAJOR}\\.\\d+\\.\\d+(?:_\\d+)?)-${arch}\\.exe`, 'g')
    const versions = new Set<string>()
    for (const m of html.matchAll(re)) versions.add(m[1])
    const newest = [...versions].sort(compareVersions).pop()
    if (!newest) throw new Error('no 10.x build listed')
    const file = `kicad-${newest}-${arch}.exe`
    return { version: newest, file, urls: mirrorsFor(file), source: EXPLORE_URL }
  } catch (err) {
    const file = `kicad-${FALLBACK_VERSION}-${arch}.exe`
    return { version: FALLBACK_VERSION, file, urls: mirrorsFor(file), source: `built-in fallback (listing unreadable: ${err instanceof Error ? err.message : String(err)})` }
  }
}

/* ---------------- download, verify, install ---------------- */

export interface InstallOptions {
  mode: InstallMode
  /** Where the installer file is kept; a finished download is reused on the next attempt. */
  downloadsDir: string
  onProgress: ProgressFn
  onLog: LogFn
  signal?: AbortSignal
  /** Skip the download and use this installer file (one the person fetched themselves). */
  localInstaller?: string
}

const MIN_FREE_BYTES = 5 * 1024 * 1024 * 1024
const INSTALL_TIMEOUT_MS = 25 * 60 * 1000

export interface Signature {
  status: string
  subject: string | null
  statusMessage: string | null
}

/** Windows only: the file's Authenticode signature, through PowerShell. */
export async function authenticode(file: string): Promise<Signature> {
  const script = `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; [pscustomobject]@{ status = $s.Status.ToString(); subject = $s.SignerCertificate.Subject; statusMessage = $s.StatusMessage } | ConvertTo-Json -Compress`
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeout: 120000, windowsHide: true, maxBuffer: 1024 * 1024 })
  const parsed = JSON.parse(stdout.trim()) as { status?: string; subject?: string | null; statusMessage?: string | null }
  return { status: parsed.status ?? 'Unknown', subject: parsed.subject ?? null, statusMessage: parsed.statusMessage ?? null }
}

function signedByKicad(sig: Signature): boolean {
  return sig.status === 'Valid' && /kicad/i.test(sig.subject ?? '')
}

/** Run the installer and wait until kicad-cli appears under the expected root. */
async function runInstaller(file: string, mode: InstallMode, onLog: LogFn, signal?: AbortSignal): Promise<void> {
  await runNsis(file, ['/S', mode === 'allusers' ? '/allusers' : '/currentuser'], mode, 'KiCAD', onLog, INSTALL_TIMEOUT_MS)
  const root = kicadInstallRoot(mode)
  const started = Date.now()
  for (;;) {
    if (signal?.aborted) throw new InstallError('Install cancelled while the KiCAD installer was running; it may still finish on its own.', 'installing')
    if (Date.now() - started > INSTALL_TIMEOUT_MS) throw new InstallError('The KiCAD installer did not finish within 25 minutes.', 'installing')
    const cli = newestCli(root)
    if (cli) {
      // The file exists; wait until the installer has stopped writing beside it.
      try {
        await cliVersion(cli)
        return
      } catch {
        /* still being written */
      }
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
}

function newestCli(root: string): string | null {
  try {
    const versions = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const v of versions) {
      const cli = join(root, v, 'bin', kicadCliName())
      if (existsSync(cli)) return cli
    }
  } catch {
    /* root not there yet */
  }
  return null
}

/**
 * Install KiCAD on Windows: resolve the release, download (or reuse) the
 * installer, verify its signature, run it, and probe again. Resolves with the
 * new detection result. Throws InstallError with the phase that failed.
 */
export async function installKicad(opts: InstallOptions): Promise<KicadInstall> {
  if (platform() !== 'win32') throw new InstallError('The IDE installs KiCAD on Windows only in this version; Mac and Linux follow in phase 8.', 'resolving')
  const { onProgress, onLog, signal } = opts
  mkdirSync(opts.downloadsDir, { recursive: true })

  let file: string
  if (opts.localInstaller) {
    if (!existsSync(opts.localInstaller)) throw new InstallError(`The installer file ${opts.localInstaller} does not exist.`, 'resolving')
    file = opts.localInstaller
    onProgress({ phase: 'resolving', message: `Using the installer at ${file}` })
  } else {
    onProgress({ phase: 'resolving', message: 'Looking up the newest KiCAD 10 release…' })
    const release = await resolveRelease(signal)
    onLog(`release ${release.version} (${release.file}) from ${release.source}`)
    file = join(opts.downloadsDir, release.file)

    const free = freeBytes(opts.downloadsDir)
    const installRoot = kicadInstallRoot(opts.mode)
    const freeInstall = freeBytes(dirname(dirname(installRoot))) ?? freeBytes(homedir())
    const least = Math.min(free ?? Infinity, freeInstall ?? Infinity)
    if (least < MIN_FREE_BYTES) {
      throw new InstallError(`Not enough free disk space: KiCAD needs about 5 GB for the download and the install, and ${fmtMB(least)} is free.`, 'resolving')
    }

    const size = await remoteSize(release.urls, signal)
    const done = existsSync(file) && (size === null || statSync(file).size === size)
    if (done) {
      onLog(`reusing the finished download at ${file}`)
    } else {
      if (existsSync(file)) rmSync(file, { force: true })
      onProgress({ phase: 'downloading', message: `Downloading KiCAD ${release.version}…`, percent: 0, total: size ?? undefined })
      await download('KiCAD', release.urls, file, size, onProgress, onLog, signal)
    }
  }

  onProgress({ phase: 'verifying', message: 'Checking the installer’s signature…' })
  let sig: Signature
  try {
    sig = await authenticode(file)
  } catch (err) {
    throw new InstallError(`Could not check the installer’s signature: ${err instanceof Error ? err.message.split(/\r?\n/)[0] : String(err)}`, 'verifying')
  }
  onLog(`signature ${sig.status}: ${sig.subject ?? 'no signer'}`)
  if (!signedByKicad(sig)) {
    rmSync(file, { force: true })
    throw new InstallError(`The downloaded file is not signed by KiCAD (${sig.status}${sig.subject ? `, signer ${sig.subject}` : ''}). It was deleted; try the download again.`, 'verifying')
  }

  onProgress({ phase: 'installing', message: opts.mode === 'allusers' ? 'Installing KiCAD for all users. Answer the administrator prompt if Windows shows one…' : 'Installing KiCAD for this user. This takes a few minutes…' })
  await runInstaller(file, opts.mode, onLog, signal)

  const install = await detectKicad()
  if (!install.found) throw new InstallError('The installer finished but KiCAD was not found afterwards. Probe again, or install it by hand from kicad.org.', 'installing')
  if (install.versionProblem) throw new InstallError(install.versionProblem, 'installing')
  onProgress({ phase: 'done', message: `KiCAD ${install.version} installed at ${install.cliPath}` })
  return install
}
