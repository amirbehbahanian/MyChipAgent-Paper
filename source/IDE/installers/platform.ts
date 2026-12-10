/**
 * Every location that depends on the operating system or on whether the app
 * is packaged, in one place. Phase 7 (packaging) changes `resourceRoot`;
 * phase 8 (Mac and Linux) fills in the other two branches of each function.
 * Nothing else in the IDE should spell out a platform path.
 *
 * What is already platform-neutral and therefore not here: Electron's
 * `userData` folder (settings, conversations, vendor homes, downloads hang
 * off it), and the MCP bundle's own layout.
 */
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export type Platform = 'win32' | 'darwin' | 'linux'

export function platform(): Platform {
  return process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'
}

/* ---------------- the IDE's own files ---------------- */

/**
 * Where the IDE's bundled files live: the MCP server copy, the plan server,
 * the prompt. In development that is the IDE folder. The packaged app (phase 7,
 * 2026-11-07) ships without an asar archive, so the same tree sits at
 * `<install>\resources\app\` and `app.getAppPath()` points at it; the servers run
 * from it on the exe as Node and resolve `@modelcontextprotocol/sdk` from the
 * `node_modules` beside them. The `packaged` flag is kept so call sites stay
 * the same, and so the one place that knows can change if a later build
 * moves the runnable folders out again.
 */
export function resourceRoot(ideRoot: string, _packaged: boolean): string {
  return ideRoot
}

/** Downloaded installers, kept so a failed install can be retried without fetching again. */
export function downloadsDir(userData: string): string {
  return join(userData, 'downloads')
}

/* ---------------- KiCAD ---------------- */

export function kicadCliName(): string {
  return platform() === 'win32' ? 'kicad-cli.exe' : 'kicad-cli'
}

export function kicadPythonName(): string {
  return platform() === 'win32' ? 'python.exe' : 'python3'
}

/**
 * Windows only: the two roots KiCAD's installer uses, per-user first because
 * that is what the IDE installs. Each holds one folder per version (`10.0`).
 */
export function kicadWindowsRoots(): string[] {
  const env = process.env
  return [
    join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'KiCad'),
    join(env.ProgramFiles ?? 'C:\\Program Files', 'KiCad'),
  ]
}

/** Mac only: the app bundles KiCAD's .dmg installs, system-wide first. */
export function kicadMacApps(): string[] {
  return ['/Applications/KiCad/KiCad.app', join(homedir(), 'Applications', 'KiCad', 'KiCad.app')]
}

/** Linux only: where distribution packages and the AppImage put kicad-cli. */
export function kicadLinuxBinaries(): string[] {
  return ['/usr/bin/kicad-cli', '/usr/local/bin/kicad-cli', '/opt/kicad/bin/kicad-cli']
}

export interface KicadCandidate {
  cli: string
  python: string | null
  /** Where pcbnew.py lives, for PYTHONPATH; null when not found beside the interpreter. */
  site: string | null
}

/**
 * Every place a KiCAD install could be on this machine, newest version first,
 * plus a note in `searched` for each root that had nothing. The caller tests
 * each candidate's `cli`.
 */
export function kicadCandidates(searched: string[]): KicadCandidate[] {
  const out: KicadCandidate[] = []
  switch (platform()) {
    case 'win32':
      for (const root of kicadWindowsRoots()) {
        let versions: string[] = []
        try {
          versions = readdirSync(root, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        } catch {
          searched.push(`${root} (not present)`)
          continue
        }
        if (versions.length === 0) searched.push(`${root} (present, but no KiCAD version inside)`)
        for (const v of versions) {
          const bin = join(root, v, 'bin')
          const site = [join(bin, 'Lib', 'site-packages'), join(root, v, 'lib', 'python3', 'dist-packages')].find(existsSync) ?? null
          out.push({ cli: join(bin, kicadCliName()), python: join(bin, kicadPythonName()), site })
        }
      }
      return out
    case 'darwin':
      for (const app of kicadMacApps()) {
        const fw = join(app, 'Contents', 'Frameworks', 'Python.framework', 'Versions')
        let python: string | null = null
        let site: string | null = null
        try {
          const ver = readdirSync(fw).find((v) => v !== 'Current' && existsSync(join(fw, v, 'bin', 'python3')))
          if (ver) {
            python = join(fw, ver, 'bin', 'python3')
            const lib = join(fw, ver, 'lib', `python${ver}`, 'site-packages')
            site = existsSync(lib) ? lib : null
          }
        } catch {
          searched.push(`${app} (not present)`)
        }
        out.push({ cli: join(app, 'Contents', 'MacOS', 'kicad-cli'), python, site })
      }
      return out
    case 'linux':
      for (const cli of kicadLinuxBinaries()) out.push({ cli, python: '/usr/bin/python3', site: null })
      return out
  }
}

/** The root the IDE's own installer writes to, so the install can be awaited there. */
export function kicadInstallRoot(mode: 'currentuser' | 'allusers'): string {
  const [perUser, allUsers] = kicadWindowsRoots()
  return mode === 'allusers' ? allUsers : perUser
}

/** The one-line hint for a machine with no KiCAD, per platform. */
export function kicadMissingHint(): string {
  switch (platform()) {
    case 'win32':
      return 'The IDE can download KiCAD 10 from kicad.org and install it for you (about 1 GB). Use the Install button, or install it yourself from https://www.kicad.org/download/windows/ and probe again.'
    case 'darwin':
      return 'Phase 8 brings the Mac install procedure. For now, install KiCAD from https://www.kicad.org/download/macos/ and probe again.'
    case 'linux':
      return 'Phase 8 covers Linux. For now, install KiCAD from your distribution or the official AppImage and make sure kicad-cli is on PATH.'
  }
}

/* ---------------- FreeCAD (phase 2) ---------------- */

export function freecadCmdName(): string {
  return platform() === 'win32' ? 'FreeCADCmd.exe' : 'FreeCADCmd'
}

export function freecadGuiName(): string {
  return platform() === 'win32' ? 'FreeCAD.exe' : 'FreeCAD'
}

/**
 * Windows only: the two parents FreeCAD's installer uses, per user first
 * because that is what the IDE installs. Each holds one folder per version,
 * named `FreeCAD 1.1` (major.minor, with a space).
 */
export function freecadWindowsParents(): string[] {
  const env = process.env
  return [
    join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs'),
    env.ProgramFiles ?? 'C:\\Program Files',
  ]
}

/** Mac only: FreeCAD's .app, system-wide first. Phase 8 fills in the procedure. */
export function freecadMacApps(): string[] {
  return ['/Applications/FreeCAD.app', join(homedir(), 'Applications', 'FreeCAD.app')]
}

/** Linux only: distribution packages and the AppImage's usual spot. Phase 8 fills in the procedure. */
export function freecadLinuxBinaries(): string[] {
  return ['/usr/bin/FreeCADCmd', '/usr/bin/freecadcmd', '/usr/local/bin/FreeCADCmd', '/opt/freecad/bin/FreeCADCmd']
}

export interface FreecadCandidate {
  /** The windowless binary, used for versions, conversions and the IDE's own checks. */
  cmd: string
  /** The GUI binary the vendor addon needs; null when the install has none. */
  gui: string | null
  /** FreeCAD's bundled Python, which runs the vendor MCP server; null when not found beside the binaries. */
  python: string | null
}

/**
 * Every place a FreeCAD install could be on this machine, newest version
 * first, plus a note in `searched` for each parent that had nothing. The
 * caller tests each candidate's `cmd`.
 */
export function freecadCandidates(searched: string[]): FreecadCandidate[] {
  const out: FreecadCandidate[] = []
  switch (platform()) {
    case 'win32':
      for (const parent of freecadWindowsParents()) {
        let dirs: string[] = []
        try {
          dirs = readdirSync(parent, { withFileTypes: true })
            .filter((d) => d.isDirectory() && /^FreeCAD(\s|$)/i.test(d.name))
            .map((d) => d.name)
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        } catch {
          searched.push(`${parent} (not present)`)
          continue
        }
        if (dirs.length === 0) searched.push(`${join(parent, 'FreeCAD <version>')} (no FreeCAD folder)`)
        for (const d of dirs) {
          const bin = join(parent, d, 'bin')
          const gui = join(bin, freecadGuiName())
          const python = join(bin, 'python.exe')
          out.push({ cmd: join(bin, freecadCmdName()), gui: existsSync(gui) ? gui : null, python: existsSync(python) ? python : null })
        }
      }
      return out
    case 'darwin':
      for (const app of freecadMacApps()) {
        const bin = join(app, 'Contents', 'MacOS')
        out.push({ cmd: join(bin, 'FreeCADCmd'), gui: join(bin, 'FreeCAD'), python: null })
      }
      return out
    case 'linux':
      for (const cmd of freecadLinuxBinaries()) out.push({ cmd, gui: null, python: '/usr/bin/python3' })
      return out
  }
}

/** The parent the IDE's own FreeCAD installer writes into, so the install can be awaited there. */
export function freecadInstallParent(mode: 'currentuser' | 'allusers'): string {
  const [perUser, allUsers] = freecadWindowsParents()
  return mode === 'allusers' ? allUsers : perUser
}

/** The one-line hint for a machine with no FreeCAD, per platform. */
export function freecadMissingHint(): string {
  switch (platform()) {
    case 'win32':
      return 'The IDE can download FreeCAD 1.1 from its GitHub release page and install it for you (about 520 MB). Use the Install button, or install it yourself from https://www.freecad.org/downloads.php and probe again. FreeCAD is optional: KiCAD work runs without it.'
    case 'darwin':
      return 'Phase 8 brings the Mac install procedure. For now, install FreeCAD from https://www.freecad.org/downloads.php and probe again.'
    case 'linux':
      return 'Phase 8 covers Linux. For now, install FreeCAD from your distribution or the official AppImage and make sure FreeCADCmd is on PATH.'
  }
}

/**
 * FreeCAD's own profile for the IDE's use: settings, the addon's auto-start
 * flag and FreeCAD's logs, under the app's user data. The person's own
 * FreeCAD settings (%APPDATA%\FreeCAD) are never read or written.
 */
export function freecadProfileDir(userData: string): string {
  return join(userData, 'vendor', 'freecad')
}

/** Where the IDE installs the vendor MCP server's Python packages, beside FreeCAD's Python but never inside it. */
export function freecadSiteDir(userData: string): string {
  return join(userData, 'freecad-mcp-site')
}

/* ---------------- ngspice (phase 3) ---------------- */

/** The console binary: no window on Windows (`ngspice.exe` there opens one); plain `ngspice` elsewhere. */
export function ngspiceConsoleName(): string {
  return platform() === 'win32' ? 'ngspice_con.exe' : 'ngspice'
}

/**
 * Windows only: where the IDE unpacks ngspice, one folder per release, each
 * holding the archive's `Spice64` folder. ngspice ships no installer, so this
 * root is the IDE's own choice, beside the per-user KiCAD and FreeCAD installs.
 */
export function ngspiceInstallRoot(): string {
  const env = process.env
  return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'ngspice')
}

/** Windows only: the folders a person unpacks the archive into by hand; the manual suggests `C:\Spice64`. */
export function ngspiceWindowsManualRoots(): string[] {
  const env = process.env
  return ['C:\\Spice64', join(env.ProgramFiles ?? 'C:\\Program Files', 'Spice64'), join(env.ProgramFiles ?? 'C:\\Program Files', 'ngspice', 'Spice64')]
}

/** Mac only: Homebrew's binary. Phase 8 fills in the procedure. */
export function ngspiceMacBinaries(): string[] {
  return ['/opt/homebrew/bin/ngspice', '/usr/local/bin/ngspice']
}

/** Linux only: distribution packages. Phase 8 fills in the procedure. */
export function ngspiceLinuxBinaries(): string[] {
  return ['/usr/bin/ngspice', '/usr/local/bin/ngspice']
}

export interface NgspiceCandidate {
  /** The console binary the server runs. */
  exe: string
  /** The windowed binary beside it, if any. */
  gui: string | null
  /** The install folder, parent of `bin`. */
  root: string
}

/**
 * Every place an ngspice install could be on this machine, the IDE's own
 * root newest release first, plus a note in `searched` for each root that had
 * nothing. The caller tests each candidate's `exe`.
 */
export function ngspiceCandidates(searched: string[]): NgspiceCandidate[] {
  const out: NgspiceCandidate[] = []
  switch (platform()) {
    case 'win32': {
      const root = ngspiceInstallRoot()
      let versions: string[] = []
      try {
        versions = readdirSync(root, { withFileTypes: true })
          .filter((d) => d.isDirectory() && /^\d/.test(d.name) && !d.name.endsWith('.unpacking'))
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      } catch {
        searched.push(`${root} (not present)`)
      }
      for (const v of versions) {
        const spice = join(root, v, 'Spice64')
        out.push({ exe: join(spice, 'bin', ngspiceConsoleName()), gui: join(spice, 'bin', 'ngspice.exe'), root: spice })
      }
      for (const spice of ngspiceWindowsManualRoots()) {
        out.push({ exe: join(spice, 'bin', ngspiceConsoleName()), gui: join(spice, 'bin', 'ngspice.exe'), root: spice })
      }
      return out
    }
    case 'darwin':
      for (const exe of ngspiceMacBinaries()) out.push({ exe, gui: null, root: join(exe, '..', '..') })
      return out
    case 'linux':
      for (const exe of ngspiceLinuxBinaries()) out.push({ exe, gui: null, root: join(exe, '..', '..') })
      return out
  }
}

/** The one-line hint for a machine with no ngspice, per platform. */
export function ngspiceMissingHint(): string {
  switch (platform()) {
    case 'win32':
      return 'The IDE can download the official ngspice build from the project’s SourceForge page and unpack it for you (about 14 MB, no installer, no administrator prompt). Use the Install button, or unpack it yourself to C:\\Spice64 from https://ngspice.sourceforge.io/download.html and probe again. ngspice is optional: KiCAD work runs without it.'
    case 'darwin':
      return 'Phase 8 brings the Mac install procedure. For now, run "brew install ngspice" and probe again.'
    case 'linux':
      return 'Phase 8 covers Linux. For now, install ngspice from your distribution and make sure it is on PATH.'
  }
}

/** Windows' own tar (bsdtar, libarchive), which reads 7z archives; null off Windows. */
export function windowsTarPath(): string | null {
  if (platform() !== 'win32') return null
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
}

/** Where 7-Zip's console binary sits when a person has installed it; used only as a fallback. */
export function sevenZipCandidates(): string[] {
  if (platform() !== 'win32') return []
  const env = process.env
  return [
    join(env.ProgramFiles ?? 'C:\\Program Files', '7-Zip', '7z.exe'),
    join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps', '7z.exe'),
    join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', '7-Zip', '7z.exe'),
  ]
}

/* ---------------- Elmer FEM and Gmsh (phase 4) ---------------- */

export function elmerSolverName(): string {
  return platform() === 'win32' ? 'ElmerSolver.exe' : 'ElmerSolver'
}

export function elmerGridName(): string {
  return platform() === 'win32' ? 'ElmerGrid.exe' : 'ElmerGrid'
}

export function gmshName(): string {
  return platform() === 'win32' ? 'gmsh.exe' : 'gmsh'
}

/**
 * Windows only: where the IDE unpacks Elmer, one folder per release, each
 * holding the archive's own top folder (`ElmerFEM-nogui-nompi-Windows-AMD64`,
 * with `bin`, `lib` and `share` inside). Elmer's zip needs no installer and no
 * administrator prompt, so this root is the IDE's own choice, beside the
 * per-user KiCAD, FreeCAD and ngspice installs.
 */
export function elmerInstallRoot(): string {
  const env = process.env
  return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'Elmer')
}

/** Windows only: where the IDE unpacks Gmsh, one folder per release, each holding the archive's `gmsh-<v>-Windows64` folder. */
export function gmshInstallRoot(): string {
  const env = process.env
  return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'gmsh')
}

/** Windows only: where Elmer's own installer (the .exe variant) puts it when a person runs that by hand. */
export function elmerWindowsManualRoots(): string[] {
  const env = process.env
  const pf = env.ProgramFiles ?? 'C:\Program Files'
  const pf86 = env['ProgramFiles(x86)'] ?? 'C:\Program Files (x86)'
  return [join(pf, 'Elmer'), join(pf86, 'Elmer'), join(pf, 'Elmer 9.0-Release'), 'C:\Elmer']
}

export interface ElmerCandidate {
  /** The solver binary the server runs. */
  solver: string
  /** ElmerGrid beside it, which turns a Gmsh mesh into Elmer's mesh folder. */
  grid: string
  /** The install folder, parent of `bin`; set as ELMER_HOME so the solver finds its own libraries. */
  home: string
}

function versionDirs(root: string, searched: string[]): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.endsWith('.unpacking'))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  } catch {
    searched.push(`${root} (not present)`)
    return []
  }
}

/**
 * Every place an Elmer install could be on this machine, the IDE's own root
 * newest release first, plus a note in `searched` for each root that had
 * nothing. The caller tests each candidate's `solver`.
 */
export function elmerCandidates(searched: string[]): ElmerCandidate[] {
  const out: ElmerCandidate[] = []
  const ofHome = (home: string): ElmerCandidate => ({ solver: join(home, 'bin', elmerSolverName()), grid: join(home, 'bin', elmerGridName()), home })
  switch (platform()) {
    case 'win32': {
      const root = elmerInstallRoot()
      for (const v of versionDirs(root, searched)) {
        // The archive unpacks to one top folder; a hand-made folder may hold bin/ directly.
        const dir = join(root, v)
        const inner = versionDirs(dir, []).filter((d) => existsSync(join(dir, d, 'bin')))
        if (inner.length) for (const d of inner) out.push(ofHome(join(dir, d)))
        else out.push(ofHome(dir))
      }
      for (const home of elmerWindowsManualRoots()) out.push(ofHome(home))
      return out
    }
    case 'darwin':
      for (const home of ['/opt/homebrew', '/usr/local', '/Applications/Elmer']) out.push(ofHome(home))
      return out
    case 'linux':
      for (const home of ['/usr', '/usr/local', '/opt/elmer']) out.push(ofHome(home))
      return out
  }
}

export interface GmshCandidate {
  exe: string
  /** Where it came from, for the tab: the IDE's own unpack, FreeCAD's bundled copy, a hand install, or PATH. */
  source: 'ide' | 'freecad' | 'manual' | 'path'
}

/**
 * Every place a Gmsh binary could be: the IDE's own unpack first, then the
 * copy FreeCAD bundles when FreeCAD is installed (phase 2), then the usual
 * hand-install folders. PATH is probed last by the caller.
 */
export function gmshCandidates(searched: string[]): GmshCandidate[] {
  const out: GmshCandidate[] = []
  switch (platform()) {
    case 'win32': {
      const root = gmshInstallRoot()
      for (const v of versionDirs(root, searched)) {
        const dir = join(root, v)
        const inner = versionDirs(dir, []).filter((d) => existsSync(join(dir, d, gmshName())))
        if (inner.length) for (const d of inner) out.push({ exe: join(dir, d, gmshName()), source: 'ide' })
        else out.push({ exe: join(dir, gmshName()), source: 'ide' })
      }
      for (const c of freecadCandidates([])) out.push({ exe: join(dirname(c.cmd), gmshName()), source: 'freecad' })
      const env = process.env
      for (const dir of [join(env.ProgramFiles ?? 'C:\Program Files', 'gmsh'), 'C:\gmsh']) out.push({ exe: join(dir, gmshName()), source: 'manual' })
      return out
    }
    case 'darwin':
      for (const exe of ['/opt/homebrew/bin/gmsh', '/usr/local/bin/gmsh', '/Applications/Gmsh.app/Contents/MacOS/gmsh']) out.push({ exe, source: 'manual' })
      return out
    case 'linux':
      for (const exe of ['/usr/bin/gmsh', '/usr/local/bin/gmsh']) out.push({ exe, source: 'manual' })
      return out
  }
}

/** The one-line hint for a machine with no Elmer, per platform. */
export function elmerMissingHint(): string {
  switch (platform()) {
    case 'win32':
      return 'The IDE can download Elmer’s official Windows build (the solver without a window, about 124 MB) from the project’s file server at nic.funet.fi, and Gmsh (about 37 MB) from gmsh.info, and unpack both for you: no installer, no administrator prompt. Use the Install button, or unpack them yourself and probe again. Elmer is optional: KiCAD work runs without it.'
    case 'darwin':
      return 'Phase 8 brings the Mac install procedure. For now, run "brew install elmerfem/elmer/elmer" and "brew install gmsh" and probe again.'
    case 'linux':
      return 'Phase 8 covers Linux. For now, install elmerfem-csc (the Elmer PPA) and gmsh from your distribution and make sure ElmerSolver and gmsh are on PATH.'
  }
}

/* ---------------- openEMS and the IDE's own Python (phase 5) ---------------- */

export function openemsExeName(): string {
  return platform() === 'win32' ? 'openEMS.exe' : 'openEMS'
}

/**
 * Windows only: where the IDE unpacks openEMS, one folder per release, each
 * holding the archive's own top folder (`openEMS`, with the solver, its DLLs
 * and the Python wheels inside). openEMS's zip needs no installer and no
 * administrator prompt, so this root is the IDE's own choice, beside the
 * per-user KiCAD, FreeCAD, ngspice and Elmer installs. The IDE's own Python
 * for the openEMS wheels and gerber2ems lives under the same root, as
 * `python-<version>`, since nothing else in the IDE needs it yet.
 */
export function openemsInstallRoot(): string {
  const env = process.env
  return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'openEMS')
}

export interface OpenemsCandidate {
  /** The solver binary; its folder holds the DLLs the Python modules load. */
  exe: string
  /** The folder with the solver, the DLLs and `python/` (the wheels). */
  home: string
  /** The release folder the archive was unpacked into. */
  root: string
}

/** Every place the IDE could have unpacked openEMS, newest release first. */
export function openemsCandidates(searched: string[]): OpenemsCandidate[] {
  const out: OpenemsCandidate[] = []
  switch (platform()) {
    case 'win32': {
      const root = openemsInstallRoot()
      let versions: string[] = []
      try {
        versions = readdirSync(root, { withFileTypes: true })
          .filter((d) => d.isDirectory() && /^\d/.test(d.name) && !d.name.endsWith('.unpacking'))
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      } catch {
        searched.push(`${root} (not present)`)
      }
      for (const v of versions) {
        const dir = join(root, v)
        // The archive unpacks to one `openEMS` folder; a hand-made folder may hold the binary directly.
        const inner = existsSync(join(dir, 'openEMS', openemsExeName())) ? join(dir, 'openEMS') : dir
        out.push({ exe: join(inner, openemsExeName()), home: inner, root: dir })
      }
      return out
    }
    case 'darwin':
      for (const home of ['/opt/homebrew/bin', '/usr/local/bin']) out.push({ exe: join(home, 'openEMS'), home, root: home })
      return out
    case 'linux':
      for (const home of ['/usr/bin', '/usr/local/bin']) out.push({ exe: join(home, 'openEMS'), home, root: home })
      return out
  }
}

/** Windows only: the IDE's own Python folders under the openEMS root (`python-<version>`), newest first. */
export function idePythonCandidates(searched: string[]): { exe: string; home: string; version: string }[] {
  if (platform() !== 'win32') return []
  const root = openemsInstallRoot()
  let dirs: string[] = []
  try {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^python-\d/.test(d.name) && !d.name.endsWith('.unpacking'))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  } catch {
    searched.push(`${join(root, 'python-<version>')} (not present)`)
  }
  return dirs.map((d) => ({ exe: join(root, d, 'python.exe'), home: join(root, d), version: d.replace(/^python-/, '') }))
}

/** The one-line hint for a machine with no openEMS, per platform. */
export function openemsMissingHint(): string {
  switch (platform()) {
    case 'win32':
      return 'The IDE can download openEMS’s official Windows build (about 65 MB) from its GitHub release page, python.org’s embeddable Python (11 MB) and the Python packages the field solver needs (about 400 MB from PyPI), and set them up for you: no installer, no administrator prompt. Use the Install button. openEMS is optional: KiCAD work runs without it.'
    case 'darwin':
      return 'Phase 8 brings the Mac install procedure. For now, build openEMS from source per openems.de and probe again.'
    case 'linux':
      return 'Phase 8 covers Linux. For now, install openems and python3-openems from your distribution and make sure openEMS is on PATH.'
  }
}
