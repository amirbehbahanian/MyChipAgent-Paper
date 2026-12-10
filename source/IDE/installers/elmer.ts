/**
 * Elmer FEM installer (phase 4): detect Elmer and Gmsh, and fetch and unpack
 * the official Windows builds of both when they are missing. Same shape as
 * the ngspice installer: no installer program, "install" is download, hash,
 * unpack and rename.
 *
 * Facts measured on 2026-10-11:
 *
 * - Elmer publishes Windows builds on the project's file server
 *   (nic.funet.fi/pub/sci/physics/elmer/bin/windows/). Release 26.1
 *   (2026-01-20) sits in `rel26.1/` in eight variants; the IDE takes the one
 *   without the GUI and without MPI, `ElmerFEM-nogui-nompi-Windows-AMD64-rel26.1.zip`
 *   (124 MB), which unpacks to one folder with `bin/ElmerSolver.exe`,
 *   `bin/ElmerGrid.exe`, their DLLs and `share/elmersolver`. The nightly builds
 *   at the top level are "temporarily out of order" per the server's
 *   Readme1st.txt (2026-09-17), so the IDE pins the release. No checksum is
 *   published; the IDE records the SHA256 it measured and compares.
 * - `ElmerSolver -v` prints a banner with "Version: 9.0 (Rev: Release,
 *   Compiled: 2026-01-20)"; the compile date is the only thing that tells the
 *   releases apart, so the IDE reports "9.0 (2026-01-20)".
 * - ElmerSolver looks for its Lua scripts under the prefix it was built with
 *   (`C:/Program Files (x86)/Elmer/share`) and logs a Lua error when it is
 *   not there; setting ELMER_HOME to the unpacked folder stops that.
 * - Gmsh publishes `gmsh-4.15.2-Windows64.zip` (37 MB, 2026-03-24) on
 *   gmsh.info/bin/Windows/, no checksum, unpacking to `gmsh-4.15.2-Windows64/gmsh.exe`.
 *   `gmsh -version` prints "4.15.2". FreeCAD bundles a Gmsh too, which is
 *   used when it is there, so a machine with FreeCAD downloads only Elmer.
 * - Windows 11's `tar.exe` (bsdtar) unpacks both zips cleanly (exit 0).
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { InstallError, compareVersions, download, execFileAsync, fmtMB, freeBytes, remoteSize, sha256File, type LogFn, type ProgressFn } from './common'
import { elmerCandidates, elmerInstallRoot, elmerMissingHint, elmerSolverName, gmshCandidates, gmshInstallRoot, gmshName, platform, sevenZipCandidates, windowsTarPath } from './platform'

export interface ElmerInstall {
  found: boolean
  /** e.g. "9.0 (2026-01-20)": Elmer's version word plus the compile date that tells releases apart. */
  version: string | null
  solverPath: string | null
  gridPath: string | null
  /** The install folder (parent of `bin`), set as ELMER_HOME for the solver. */
  home: string | null
  /** Gmsh, the mesher: found separately, may come from FreeCAD's bundle. */
  gmsh: { found: boolean; version: string | null; exePath: string | null; source: 'ide' | 'freecad' | 'manual' | 'path' | null }
  /** Every location probed, so a "missing" report says where it looked. */
  searched: string[]
  platform: NodeJS.Platform
  /** What to do when the tool is missing; shown in the tool tab. */
  installHint: string
  /** Null when the versions are acceptable; otherwise one sentence saying why not. */
  versionProblem: string | null
}

/* ---------------- version policy ---------------- */

/** The oldest Elmer the server's .sif template is written against (keywords measured on 9.0). */
export const ELMER_MIN_MAJOR = 9
/** Gmsh 4 introduced the OpenCASCADE boolean operations the geometry writer uses. */
export const GMSH_MIN_MAJOR = 4

export function versionProblem(elmer: string | null, gmsh: string | null): string | null {
  if (!elmer) return 'ElmerSolver answered without a version number, so it cannot be checked against the supported line.'
  const major = Number(elmer.split(/[ .]/)[0])
  if (!Number.isFinite(major)) return `Elmer reported an unreadable version ("${elmer}").`
  if (major < ELMER_MIN_MAJOR) return `Elmer ${elmer} is older than release ${ELMER_MIN_MAJOR}, the oldest this IDE drives. Install the current release to continue.`
  if (gmsh) {
    const g = Number(gmsh.split('.')[0])
    if (Number.isFinite(g) && g < GMSH_MIN_MAJOR) return `Gmsh ${gmsh} is older than release ${GMSH_MIN_MAJOR}, which the mesh writer needs. Install the current release to continue.`
  }
  return null
}

/* ---------------- detection ---------------- */

/** `ElmerSolver -v` prints its banner and exits. */
async function solverVersion(exe: string, home: string): Promise<string | null> {
  const { stdout, stderr } = await execFileAsync(exe, ['-v'], { timeout: 30000, windowsHide: true, env: { ...process.env, ELMER_HOME: home } })
  const text = stdout + '\n' + stderr
  const m = /Version:\s*([\d.]+)(?:\s*\(Rev:\s*([^,)]+),\s*Compiled:\s*([\d-]+)\))?/.exec(text)
  if (!m) return null
  return m[3] ? `${m[1]} (${m[3]})` : m[1]
}

async function gmshVersion(exe: string): Promise<string | null> {
  const { stdout, stderr } = await execFileAsync(exe, ['-version'], { timeout: 30000, windowsHide: true })
  const m = /(\d+\.\d+(?:\.\d+)?)/.exec(stdout + '\n' + stderr)
  return m ? m[1] : null
}

async function onPath(name: string): Promise<string | null> {
  const which = process.platform === 'win32' ? 'where' : 'which'
  try {
    const { stdout } = await execFileAsync(which, [name], { timeout: 5000, windowsHide: true })
    return stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? null
  } catch {
    return null
  }
}

async function detectGmsh(searched: string[]): Promise<ElmerInstall['gmsh']> {
  const override = process.env.PALLAS_GMSH_EXE
  const cands = [...(override ? [{ exe: override, source: 'manual' as const }] : []), ...gmshCandidates(searched)]
  for (const c of cands) {
    searched.push(`gmsh: ${c.exe}`)
    if (!existsSync(c.exe)) continue
    try {
      return { found: true, version: await gmshVersion(c.exe), exePath: c.exe, source: c.source }
    } catch (err) {
      searched.push(`gmsh: ${c.exe} (present but "-version" failed: ${err instanceof Error ? err.message : String(err)})`)
    }
  }
  const exe = await onPath(gmshName())
  if (exe) {
    searched.push(`gmsh: PATH -> ${exe}`)
    try {
      return { found: true, version: await gmshVersion(exe), exePath: exe, source: 'path' }
    } catch {
      /* fall through */
    }
  } else searched.push(`gmsh: PATH (no ${gmshName()})`)
  return { found: false, version: null, exePath: null, source: null }
}

export async function detectElmer(): Promise<ElmerInstall> {
  const searched: string[] = []
  const hint = elmerMissingHint()
  const gmsh = await detectGmsh(searched)
  const override = process.env.PALLAS_ELMER_HOME
  const cands = [...(override ? [{ solver: join(override, 'bin', elmerSolverName()), grid: join(override, 'bin', process.platform === 'win32' ? 'ElmerGrid.exe' : 'ElmerGrid'), home: override }] : []), ...elmerCandidates(searched)]
  const found = async (solver: string, grid: string, home: string): Promise<ElmerInstall> => {
    const version = await solverVersion(solver, home)
    return {
      found: true,
      version,
      solverPath: solver,
      gridPath: existsSync(grid) ? grid : null,
      home,
      gmsh,
      searched,
      platform: process.platform,
      installHint: gmsh.found ? '' : 'Elmer is installed but Gmsh, the mesher, is not. Use the Install button to fetch Gmsh, or install it from gmsh.info and probe again.',
      versionProblem: versionProblem(version, gmsh.version) ?? (existsSync(grid) ? null : 'ElmerSolver was found without ElmerGrid beside it, which the mesh conversion needs. Reinstall Elmer.'),
    }
  }
  for (const c of cands) {
    searched.push(c.solver)
    if (!existsSync(c.solver)) continue
    try {
      return await found(c.solver, c.grid, c.home)
    } catch (err) {
      searched.push(`${c.solver} (present but "-v" failed: ${err instanceof Error ? err.message : String(err)})`)
    }
  }
  const exe = await onPath(elmerSolverName())
  if (exe) {
    searched.push(`PATH -> ${exe}`)
    const bin = dirname(exe)
    try {
      return await found(exe, join(bin, process.platform === 'win32' ? 'ElmerGrid.exe' : 'ElmerGrid'), dirname(bin))
    } catch {
      /* fall through */
    }
  } else searched.push(`PATH (no ${elmerSolverName()})`)
  return { found: false, version: null, solverPath: null, gridPath: null, home: null, gmsh, searched, platform: process.platform, installHint: hint, versionProblem: null }
}

/* ---------------- release lookup ---------------- */

export interface ArchiveRelease {
  version: string
  file: string
  urls: string[]
  /** The SHA256 the IDE knows for this release; null for a release it has not seen. */
  sha256: string | null
  source: string
  /** The folder the archive unpacks to, which must hold the binary below. */
  topFolder: string
  /** The binary that proves the unpack worked, relative to the top folder. */
  proof: string
}

const ELMER_LISTING = 'https://www.nic.funet.fi/pub/sci/physics/elmer/bin/windows/'
const GMSH_LISTING = 'https://gmsh.info/bin/Windows/'

/** Hashes measured by the IDE's developers for the archives they unpacked; neither project publishes any. */
const KNOWN_SHA256: Record<string, string> = {
  'elmer-26.1': '8ce866cc6ff16a842f01edc1dc56c9a801cdd758210ec02cf1353398e6839455',
  'gmsh-4.15.2': 'a8208b56aedee3434907a893e303422acacd9003140766e09f2abbc664ba7157',
}

function elmerReleaseFor(version: string, source: string): ArchiveRelease {
  const top = 'ElmerFEM-nogui-nompi-Windows-AMD64'
  const file = `${top}-rel${version}.zip`
  return { version, file, urls: [`${ELMER_LISTING}rel${version}/${file}`], sha256: KNOWN_SHA256[`elmer-${version}`] ?? null, source, topFolder: top, proof: join('bin', 'ElmerSolver.exe') }
}

function gmshReleaseFor(version: string, source: string): ArchiveRelease {
  const top = `gmsh-${version}-Windows64`
  return { version, file: `${top}.zip`, urls: [`${GMSH_LISTING}${top}.zip`], sha256: KNOWN_SHA256[`gmsh-${version}`] ?? null, source, topFolder: top, proof: 'gmsh.exe' }
}

async function listing(url: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal, headers: { 'user-agent': 'pallas14-ide' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

/** The newest `relX.Y/` folder on Elmer's file server; release 26.1 when the listing cannot be read. */
export async function resolveElmerRelease(signal?: AbortSignal): Promise<ArchiveRelease> {
  try {
    const text = await listing(ELMER_LISTING, signal)
    const versions = new Set<string>()
    const re = /href="rel(\d+(?:\.\d+)*)\/"/g
    for (let m = re.exec(text); m; m = re.exec(text)) versions.add(m[1])
    const newest = [...versions].sort((a, b) => compareVersions(b, a))[0]
    if (!newest) throw new Error('no release folder listed')
    // The variant the IDE wants must exist in that folder; otherwise fall back to the pinned one.
    const inner = await listing(`${ELMER_LISTING}rel${newest}/`, signal)
    const rel = elmerReleaseFor(newest, ELMER_LISTING)
    if (!inner.includes(rel.file)) throw new Error(`release ${newest} has no ${rel.file}`)
    return rel
  } catch (err) {
    return elmerReleaseFor('26.1', `built-in fallback (listing unreadable: ${err instanceof Error ? err.message : String(err)})`)
  }
}

/** The newest stable `gmsh-X.Y.Z-Windows64.zip` on gmsh.info; 4.15.2 when the listing cannot be read. */
export async function resolveGmshRelease(signal?: AbortSignal): Promise<ArchiveRelease> {
  try {
    const text = await listing(GMSH_LISTING, signal)
    const versions = new Set<string>()
    const re = /href="gmsh-(\d+\.\d+\.\d+)-Windows64\.zip"/g
    for (let m = re.exec(text); m; m = re.exec(text)) versions.add(m[1])
    const newest = [...versions].sort((a, b) => compareVersions(b, a))[0]
    if (!newest) throw new Error('no 64-bit Windows archive listed')
    return gmshReleaseFor(newest, GMSH_LISTING)
  } catch (err) {
    return gmshReleaseFor('4.15.2', `built-in fallback (listing unreadable: ${err instanceof Error ? err.message : String(err)})`)
  }
}

/* ---------------- download, verify, unpack ---------------- */

export interface ElmerInstallOptions {
  downloadsDir: string
  onProgress: ProgressFn
  onLog: LogFn
  signal?: AbortSignal
  /** Skip the Elmer download and unpack this archive (one the person fetched themselves). */
  localElmerArchive?: string
  localGmshArchive?: string
}

const MIN_FREE_BYTES = 1200 * 1024 * 1024
const UNPACK_TIMEOUT_MS = 15 * 60 * 1000

/** Unpack a zip into `dest` with Windows' own tar, or 7-Zip when tar is missing or fails; `proof` must exist afterwards. */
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

interface Fetched {
  file: string
  version: string
  release: ArchiveRelease
}

/** Resolve, download (or reuse) and hash one archive. */
async function fetchArchive(label: string, resolve: (signal?: AbortSignal) => Promise<ArchiveRelease>, local: string | undefined, opts: ElmerInstallOptions): Promise<Fetched> {
  const { onProgress, onLog, signal } = opts
  if (local) {
    if (!existsSync(local)) throw new InstallError(`The archive ${local} does not exist.`, 'resolving')
    const version = /(\d+(?:\.\d+)+)/.exec(local.replace(/.*[\\/]/, ''))?.[1] ?? 'local'
    onProgress({ phase: 'resolving', message: `Using the ${label} archive at ${local}` })
    const release = label === 'Elmer' ? elmerReleaseFor(version, 'local archive') : gmshReleaseFor(version, 'local archive')
    return { file: local, version, release }
  }
  onProgress({ phase: 'resolving', message: `Looking up the newest ${label} release…` })
  const release = await resolve(signal)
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
  onProgress({ phase: 'verifying', message: `Checking the ${label} archive’s checksum…` })
  const actual = await sha256File(file)
  if (release.sha256) {
    onLog(`${label} sha256 ${actual}${actual === release.sha256 ? ' (matches the hash the IDE knows for this release)' : ` (the IDE knows ${release.sha256} for this release)`}`)
    if (actual !== release.sha256) {
      rmSync(file, { force: true })
      throw new InstallError(`The downloaded ${label} archive does not match the checksum the IDE knows for this release. It was deleted; try the download again.`, 'verifying')
    }
  } else onLog(`${label} sha256 ${actual} (no known checksum to compare against)`)
  return { file, version: release.version, release }
}

/** Unpack into `<root>/<version>.unpacking`, then rename into `<root>/<version>`. */
async function place(label: string, fetched: Fetched, root: string, opts: ElmerInstallOptions): Promise<string> {
  const target = join(root, fetched.version)
  const staging = join(root, `${fetched.version}.unpacking`)
  opts.onProgress({ phase: 'installing', message: `Unpacking ${label} ${fetched.version} into ${target}…` })
  rmSync(staging, { recursive: true, force: true })
  const how = await unpackZip(fetched.file, staging, join(staging, fetched.release.topFolder, fetched.release.proof), opts.onLog, opts.signal)
  if (opts.signal?.aborted) {
    rmSync(staging, { recursive: true, force: true })
    throw new InstallError('Install cancelled while unpacking.', 'installing')
  }
  rmSync(target, { recursive: true, force: true })
  renameSync(staging, target)
  opts.onLog(`${label} unpacked with ${how} into ${target}`)
  return target
}

/**
 * Install Elmer, and Gmsh when no Gmsh is on the machine, on Windows:
 * resolve each release, download (or reuse) the archive, hash it, unpack it
 * into a staging folder, rename it into place, and probe again. Resolves with
 * the new detection result. Throws InstallError with the phase that failed.
 */
export async function installElmer(opts: ElmerInstallOptions): Promise<ElmerInstall> {
  if (platform() !== 'win32') throw new InstallError('The IDE installs Elmer on Windows only in this version; Mac and Linux follow in phase 8.', 'resolving')
  mkdirSync(opts.downloadsDir, { recursive: true })
  const before = await detectElmer()
  const needElmer = !before.found || Boolean(before.versionProblem && !before.gmsh.found) || (before.versionProblem !== null && !/Gmsh/.test(before.versionProblem))
  const needGmsh = !before.gmsh.found || (before.versionProblem !== null && /Gmsh/.test(before.versionProblem))
  if (!needElmer && !needGmsh) return before

  const free = freeBytes(opts.downloadsDir)
  if (free !== null && free < MIN_FREE_BYTES) {
    throw new InstallError(`Not enough free disk space: Elmer and Gmsh need about 1.2 GB for the downloads and the unpacked folders, and ${fmtMB(free)} is free.`, 'resolving')
  }

  if (needElmer) {
    const fetched = await fetchArchive('Elmer', resolveElmerRelease, opts.localElmerArchive, opts)
    await place('Elmer', fetched, elmerInstallRoot(), opts)
  } else opts.onLog(`Elmer ${before.version} is already installed at ${before.home}`)
  if (needGmsh) {
    const fetched = await fetchArchive('Gmsh', resolveGmshRelease, opts.localGmshArchive, opts)
    await place('Gmsh', fetched, gmshInstallRoot(), opts)
  } else opts.onLog(`Gmsh ${before.gmsh.version} is already present at ${before.gmsh.exePath} (${before.gmsh.source})`)

  const install = await detectElmer()
  if (!install.found) throw new InstallError('The archive was unpacked but ElmerSolver was not found afterwards. Probe again, or install Elmer by hand from elmerfem.org.', 'installing')
  if (!install.gmsh.found) throw new InstallError('The archive was unpacked but Gmsh was not found afterwards. Probe again, or install Gmsh by hand from gmsh.info.', 'installing')
  if (install.versionProblem) throw new InstallError(install.versionProblem, 'installing')
  opts.onProgress({ phase: 'done', message: `Elmer ${install.version} installed at ${install.solverPath}; Gmsh ${install.gmsh.version} at ${install.gmsh.exePath}` })
  return install
}

/** The Elmer versions the IDE has unpacked under its own root, newest first. */
export function installedVersions(): string[] {
  try {
    return readdirSync(elmerInstallRoot(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d/.test(d.name) && !d.name.endsWith('.unpacking'))
      .map((d) => d.name)
      .sort((a, b) => compareVersions(b, a))
  } catch {
    return []
  }
}
