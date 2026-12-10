/**
 * ngspice installer (phase 3): detect, and fetch and unpack the official
 * Windows build when ngspice is missing. Same shape as the KiCAD and FreeCAD
 * installers, with one difference: ngspice ships no installer on Windows,
 * only a 7z archive, so "install" is download, unpack and rename.
 *
 * Facts measured on 2026-10-11:
 *
 * - ngspice 47 (2026-08-11) is current. The Windows build is
 *   `ngspice-47_64.7z` (13.8 MB) on SourceForge, which unpacks to a `Spice64/`
 *   folder: `bin/ngspice.exe` (opens a window) and `bin/ngspice_con.exe`
 *   (console only, the one the IDE runs), the code models, the manual.
 *   SourceForge publishes no checksum; the IDE pins the SHA256 it measured
 *   for release 47 and logs the hash of any other release.
 * - Windows 11 ships `tar.exe` (bsdtar, libarchive 3.8), which reads 7z. On
 *   this archive it extracts every file but exits 1 after skipping twenty
 *   entries with empty names, so the result is judged by the files that must
 *   exist, not the exit code. 7-Zip is used when present and never required.
 * - `ngspice_con.exe -v` prints "** ngspice-47 : Circuit level simulation
 *   program" and exits; that is the version probe.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { InstallError, compareVersions, download, execFileAsync, fmtMB, freeBytes, remoteSize, sha256File, type LogFn, type ProgressFn } from './common'
import { ngspiceCandidates, ngspiceConsoleName, ngspiceInstallRoot, ngspiceMissingHint, platform, sevenZipCandidates, windowsTarPath } from './platform'

export interface NgspiceInstall {
  found: boolean
  /** e.g. "47" or "44.2", from `ngspice_con -v`. */
  version: string | null
  /** The console binary the server runs (ngspice_con.exe on Windows, ngspice elsewhere). */
  exePath: string | null
  /** The windowed binary, when the install has one; the IDE never runs it. */
  guiPath: string | null
  /** The install folder (`Spice64` on Windows), parent of `bin`. */
  root: string | null
  /** Every location probed, so a "missing" report says where it looked. */
  searched: string[]
  platform: NodeJS.Platform
  /** What to do when the tool is missing; shown in the tool tab. */
  installHint: string
  /** Null when the version is acceptable; otherwise one sentence saying why not. */
  versionProblem: string | null
}

/* ---------------- version policy ---------------- */

/** The oldest release the server's control-block recipe is written against. */
export const NGSPICE_MIN = 40

export function versionProblem(version: string | null): string | null {
  if (!version) return 'ngspice answered without a version number, so it cannot be checked against the supported line.'
  const major = Number(version.split('.')[0])
  if (!Number.isFinite(major)) return `ngspice reported an unreadable version ("${version}").`
  if (major < NGSPICE_MIN) return `ngspice ${version} is older than release ${NGSPICE_MIN}, the oldest this IDE drives. Install the current release to continue.`
  return null
}

/* ---------------- detection ---------------- */

function candidates(searched: string[]) {
  const env = process.env
  const override = env.NGSPICE_EXE ? [{ exe: env.NGSPICE_EXE, gui: null, root: dirname(dirname(env.NGSPICE_EXE)) }] : []
  return [...override, ...ngspiceCandidates(searched)]
}

/** `ngspice_con -v` prints a banner whose second line names the release. */
async function exeVersion(exe: string): Promise<string | null> {
  const { stdout, stderr } = await execFileAsync(exe, ['-v'], { timeout: 20000, windowsHide: true })
  const m = /ngspice-(\d+(?:\.\d+)?)/.exec(stdout + '\n' + stderr)
  return m ? m[1] : null
}

export async function detectNgspice(): Promise<NgspiceInstall> {
  const searched: string[] = []
  const hint = ngspiceMissingHint()
  for (const c of candidates(searched)) {
    searched.push(c.exe)
    if (!existsSync(c.exe)) continue
    try {
      const version = await exeVersion(c.exe)
      return {
        found: true,
        version,
        exePath: c.exe,
        guiPath: c.gui && existsSync(c.gui) ? c.gui : null,
        root: c.root,
        searched,
        platform: process.platform,
        installHint: '',
        versionProblem: versionProblem(version),
      }
    } catch (err) {
      searched.push(`${c.exe} (present but "-v" failed: ${err instanceof Error ? err.message : String(err)})`)
    }
  }
  // Last resort: whatever is on PATH.
  const which = process.platform === 'win32' ? 'where' : 'which'
  try {
    const { stdout } = await execFileAsync(which, [ngspiceConsoleName()], { timeout: 5000, windowsHide: true })
    const exe = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean)
    if (exe) {
      searched.push(`PATH -> ${exe}`)
      const version = await exeVersion(exe)
      const bin = dirname(exe)
      const gui = process.platform === 'win32' ? join(bin, 'ngspice.exe') : null
      return { found: true, version, exePath: exe, guiPath: gui && existsSync(gui) ? gui : null, root: dirname(bin), searched, platform: process.platform, installHint: '', versionProblem: versionProblem(version) }
    }
  } catch {
    searched.push(`PATH (no ${ngspiceConsoleName()})`)
  }
  return { found: false, version: null, exePath: null, guiPath: null, root: null, searched, platform: process.platform, installHint: hint, versionProblem: null }
}

/* ---------------- release lookup ---------------- */

export interface NgspiceRelease {
  version: string
  file: string
  urls: string[]
  /** The SHA256 the IDE knows for this release; null for a release it has not seen. */
  sha256: string | null
  /** Where the version came from, for the log. */
  source: string
}

const FEED = 'https://sourceforge.net/projects/ngspice/rss?path=/ng-spice-rework'
/** Hashes measured by the IDE's developers for releases they ran; SourceForge publishes none. */
const KNOWN_SHA256: Record<string, string> = {
  '47': '59225971bd68cdd1199443649aa4615a9e6d684933f205ab49006a3942518f5a',
}

function releaseFor(version: string, source: string): NgspiceRelease {
  const file = `ngspice-${version}_64.7z`
  return {
    version,
    file,
    urls: [`https://sourceforge.net/projects/ngspice/files/ng-spice-rework/${version}/${file}/download`, `https://downloads.sourceforge.net/project/ngspice/ng-spice-rework/${version}/${file}`],
    sha256: KNOWN_SHA256[version] ?? null,
    source,
  }
}

/** The newest release with a 64-bit Windows archive, from SourceForge's file feed; release 47 when the feed cannot be read. */
export async function resolveNgspiceRelease(signal?: AbortSignal): Promise<NgspiceRelease> {
  try {
    const res = await fetch(FEED, { signal, headers: { 'user-agent': 'pallas14-ide' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await res.text()
    const versions = new Set<string>()
    const re = /ng-spice-rework\/(\d+(?:\.\d+)?)\/ngspice-\1_64\.7z\/download/g
    for (let m = re.exec(text); m; m = re.exec(text)) versions.add(m[1])
    const newest = [...versions].sort((a, b) => compareVersions(b, a))[0]
    if (!newest) throw new Error('no 64-bit Windows archive listed')
    return releaseFor(newest, FEED)
  } catch (err) {
    return releaseFor('47', `built-in fallback (feed unreadable: ${err instanceof Error ? err.message : String(err)})`)
  }
}

/* ---------------- download, verify, unpack ---------------- */

export interface NgspiceInstallOptions {
  downloadsDir: string
  onProgress: ProgressFn
  onLog: LogFn
  signal?: AbortSignal
  /** Skip the download and unpack this archive (one the person fetched themselves). */
  localArchive?: string
}

const MIN_FREE_BYTES = 300 * 1024 * 1024
const UNPACK_TIMEOUT_MS = 10 * 60 * 1000

/** Unpack a 7z archive into `dest` with Windows' own tar, or 7-Zip when tar is missing or fails. */
async function unpack7z(file: string, dest: string, onLog: LogFn, signal?: AbortSignal): Promise<string> {
  mkdirSync(dest, { recursive: true })
  const expected = join(dest, 'Spice64', 'bin', ngspiceConsoleName())
  const attempts: string[] = []
  const tar = windowsTarPath()
  if (tar && existsSync(tar)) {
    onLog(`unpacking with ${tar}`)
    try {
      await execFileAsync(tar, ['-xf', file, '-C', dest], { timeout: UNPACK_TIMEOUT_MS, windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024 })
    } catch (err) {
      // bsdtar exits 1 after skipping the archive's empty-named folder entries, with every file written (measured 2026-10-11).
      const m = err instanceof Error ? err.message : String(err)
      attempts.push(`tar: ${m.split(/\r?\n/)[0]}`)
      onLog(`tar exited with a complaint; checking what it wrote (${m.split(/\r?\n/).filter(Boolean).pop() ?? m})`)
    }
    if (existsSync(expected)) return 'tar'
  } else attempts.push('tar.exe is not on this Windows install')
  for (const sz of sevenZipCandidates()) {
    if (!existsSync(sz)) continue
    onLog(`unpacking with ${sz}`)
    try {
      await execFileAsync(sz, ['x', '-y', `-o${dest}`, file], { timeout: UNPACK_TIMEOUT_MS, windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024 })
    } catch (err) {
      attempts.push(`7-Zip: ${(err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0]}`)
    }
    if (existsSync(expected)) return '7-Zip'
  }
  throw new InstallError(`The ngspice archive could not be unpacked (${attempts.join('; ') || 'no unpacker found'}). Install 7-Zip from 7-zip.org, or unpack ${file} by hand into ${dirname(dest)} and probe again.`, 'installing')
}

/**
 * Install ngspice on Windows: resolve the release, download (or reuse) the
 * archive, hash it, unpack into a staging folder, rename it into place, and
 * probe again. Resolves with the new detection result. Throws InstallError
 * with the phase that failed.
 */
export async function installNgspice(opts: NgspiceInstallOptions): Promise<NgspiceInstall> {
  if (platform() !== 'win32') throw new InstallError('The IDE installs ngspice on Windows only in this version; Mac and Linux follow in phase 8.', 'resolving')
  const { onProgress, onLog, signal } = opts
  mkdirSync(opts.downloadsDir, { recursive: true })

  let file: string
  let version: string
  let expectedSha: string | null = null
  if (opts.localArchive) {
    if (!existsSync(opts.localArchive)) throw new InstallError(`The archive ${opts.localArchive} does not exist.`, 'resolving')
    file = opts.localArchive
    version = /ngspice-(\d+(?:\.\d+)?)/.exec(file)?.[1] ?? 'local'
    onProgress({ phase: 'resolving', message: `Using the archive at ${file}` })
  } else {
    onProgress({ phase: 'resolving', message: 'Looking up the newest ngspice release…' })
    const release = await resolveNgspiceRelease(signal)
    onLog(`release ${release.version} (${release.file}) from ${release.source}${release.sha256 ? '' : '; no known SHA256 for this release, the download is hashed and logged'}`)
    file = join(opts.downloadsDir, release.file)
    version = release.version
    expectedSha = release.sha256

    const free = freeBytes(opts.downloadsDir)
    if (free !== null && free < MIN_FREE_BYTES) {
      throw new InstallError(`Not enough free disk space: ngspice needs about 300 MB for the download and the unpacked folder, and ${fmtMB(free)} is free.`, 'resolving')
    }
    const size = await remoteSize(release.urls, signal)
    const done = existsSync(file) && statSync(file).size > 0 && (size === null || statSync(file).size === size)
    if (done) {
      onLog(`reusing the finished download at ${file}`)
    } else {
      if (existsSync(file)) rmSync(file, { force: true })
      onProgress({ phase: 'downloading', message: `Downloading ngspice ${release.version}…`, percent: 0, total: size ?? undefined })
      await download('ngspice', release.urls, file, size, onProgress, onLog, signal)
    }
  }

  onProgress({ phase: 'verifying', message: 'Checking the archive’s checksum…' })
  const actual = await sha256File(file)
  if (expectedSha) {
    onLog(`sha256 ${actual}${actual === expectedSha ? ' (matches the hash the IDE knows for this release)' : ` (the IDE knows ${expectedSha} for this release)`}`)
    if (actual !== expectedSha) {
      rmSync(file, { force: true })
      throw new InstallError('The downloaded archive does not match the checksum the IDE knows for this ngspice release. It was deleted; try the download again.', 'verifying')
    }
  } else {
    onLog(`sha256 ${actual} (no known checksum to compare against)`)
  }

  const root = ngspiceInstallRoot()
  const target = join(root, version)
  const staging = join(root, `${version}.unpacking`)
  onProgress({ phase: 'installing', message: `Unpacking ngspice ${version} into ${target}…` })
  rmSync(staging, { recursive: true, force: true })
  const how = await unpack7z(file, staging, onLog, signal)
  if (signal?.aborted) {
    rmSync(staging, { recursive: true, force: true })
    throw new InstallError('Install cancelled while unpacking.', 'installing')
  }
  rmSync(target, { recursive: true, force: true })
  renameSync(staging, target)
  onLog(`unpacked with ${how} into ${target}`)

  const install = await detectNgspice()
  if (!install.found) throw new InstallError('The archive was unpacked but ngspice was not found afterwards. Probe again, or install it by hand from ngspice.sourceforge.io.', 'installing')
  if (install.versionProblem) throw new InstallError(install.versionProblem, 'installing')
  onProgress({ phase: 'done', message: `ngspice ${install.version} installed at ${install.exePath}` })
  return install
}

/** The versions the IDE has unpacked under its own root, newest first. */
export function installedVersions(): string[] {
  try {
    return readdirSync(ngspiceInstallRoot(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d/.test(d.name) && !d.name.endsWith('.unpacking'))
      .map((d) => d.name)
      .sort((a, b) => compareVersions(b, a))
  } catch {
    return []
  }
}
