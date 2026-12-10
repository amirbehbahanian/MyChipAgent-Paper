/**
 * Everything the main process owns, behind IPC: settings, the KiCAD install
 * probe, the KiCAD tab's MCP health check, the live agent backend, the
 * conversation index, and the workspace file tree.
 *
 * One backend per app. The window it talks to can be recreated; the agent
 * backend and the conversation survive that. The agent backend is one of two
 * vendor harnesses (Claude Agent SDK, Codex SDK) behind one interface; each
 * spawns the KiCAD MCP server itself, so the health-check client here is
 * closed before a run starts.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron'
import * as experience from '../../mcp-servers/pallas/experience.mjs'
import type { ExperienceSummary } from '../../mcp-servers/pallas/experience.mjs'

/** Files from the IDE's experience repo open in the editor under this prefix, beside workspace paths. */
const EXPERIENCE_PREFIX = '@experience/'

const execFileAsync = promisify(execFile)
import { SignInFlow, signOut } from '../../agent/auth'
import { createBackend } from '../../agent/backends'
import { ConversationIndex, type ConversationRecord } from '../../agent/conversations'
import type { AgentEvent, Problem, ProviderId, ToolCall, Usage } from '../../agent/events'
import type { AgentBackend, BackendConfig } from '../../agent/session'
import { InstallError, detectKicad, installKicad, type InstallMode, type KicadInstall } from '../../installers/kicad'
import { checkPython, preparePython } from '../../installers/kicad-python'
import { detectFreecad, installFreecad, type FreecadInstall } from '../../installers/freecad'
import { checkFreecadPython, prepareFreecadPython } from '../../installers/freecad-python'
import { detectNgspice, installNgspice, type NgspiceInstall } from '../../installers/ngspice'
import { downloadsDir, freecadProfileDir, freecadSiteDir, resourceRoot } from '../../installers/platform'
import { detectElmer, installElmer, type ElmerInstall } from '../../installers/elmer'
import { detectOpenems, installOpenems, type OpenemsInstall } from '../../installers/openems'
import type { ElmerStatus, FreecadStatus, KicadStatus, NgspiceStatus, OpenemsStatus } from '../../installers/types'
import type { CoupledReport, FlowReport, RawReport, StructuralReport, Thermal3dReport, ThermalReport } from '../../mcp-servers/elmer/types'
import type { FieldReport, SparamReport } from '../../mcp-servers/openems/types'
import { ElmerMcp, elmerLaunchRecipe, elmerServerBundled, elmerServerEntry, missingElmerServerMessage, type ElmerRecipeOptions } from '../../mcp-servers/elmer'
import { OpenemsMcp, openemsLaunchRecipe, openemsServerBundled, openemsServerDir, openemsServerEntry, missingOpenemsServerMessage, type OpenemsRecipeOptions } from '../../mcp-servers/openems'
import * as ngraw from '../../mcp-servers/ngspice/raw.mjs'
import { NgspiceMcp, ngspiceLaunchRecipe, ngspiceServerBundled, ngspiceServerEntry, missingNgspiceServerMessage } from '../../mcp-servers/ngspice'
import { FreecadMcp, freecadAddonDir, freecadLaunchRecipe, freecadServerBundled, freecadServerSrc, missingFreecadServerMessage } from '../../mcp-servers/freecad'
import { FreecadProcess, freecadProfileEnv, type FreecadProcessStatus } from '../../mcp-servers/freecad/process'
import { KicadMcp, defaultServerEntry, kicadLaunchRecipe, missingServerMessage } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import { BUILD_TAG, SettingsStore, TOOL_FOLDERS } from '../../settings/store'
import type { SettingsPatch } from '../../settings/types'
import type { AppInfo, ConversationOpen, FilePreview, StepConversion, TreeNode } from '../preload/api'

const IMAGE_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}
/** Media types the file protocol serves; anything else goes out as octet-stream. */
const MIME: Record<string, string> = {
  ...IMAGE_EXT,
  '.pdf': 'application/pdf',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.step': 'model/step',
  '.stp': 'model/step',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json',
}
/** The IDE's own scratch folder inside the workspace: converted views live here. */
const PALLAS_DIR = '.pallas'
const SKIP_DIRS = new Set(['node_modules', '.git', '.mcp-backups', '__pycache__', PALLAS_DIR])
export const FILE_SCHEME = 'pallas-file'

export interface HeadlessRunOptions {
  prompt: string
  provider?: ProviderId
  model?: string
  workspace?: string
  timeoutMs: number
  onProgress?: (line: string) => void
}

export interface HeadlessToolCall {
  name: string
  ms: number
  ok: boolean
  firstLine: string
}

export interface HeadlessRunResult {
  conversationId: string
  provider: ProviderId
  model: string
  workspace: string
  startedAt: number
  runMs: number
  timedOut: boolean
  end: { reason: 'done' | 'stopped' | 'error' | 'max_turns'; message?: string }
  reply: string
  toolCalls: HeadlessToolCall[]
  cost: { total: Usage; totalUsd: number | null } | null
  events: number
  sessionId: string | null
}
const TEXT_CAP = 2 * 1024 * 1024
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000

export class Backend {
  readonly settings = new SettingsStore()
  readonly conversations: ConversationIndex
  readonly ideRoot: string
  /** Where the bundled MCP server and the plan server live: the IDE folder in development, the unpacked resources folder when packaged. */
  readonly resources: string
  readonly systemPromptPath: string
  private win: BrowserWindow | null = null
  /** Set by runHeadless: sees every agent event beside the window and the conversation file. */
  private listener: ((ev: AgentEvent) => void) | null = null
  private install: KicadInstall | null = null
  /** The one readiness state for KiCAD: the probe, the install, the Python packages and the server bundle. */
  private kicad: KicadStatus
  private kicadRefresh: Promise<KicadStatus> | null = null
  private installAbort: AbortController | null = null
  private mcp: KicadMcp
  /** FreeCAD (phase 2): the same readiness shape as KiCAD, plus the window the IDE owns. FreeCAD is optional. */
  private freecadInstall: FreecadInstall | null = null
  private freecad: FreecadStatus
  private freecadRefresh: Promise<FreecadStatus> | null = null
  private freecadInstallAbort: AbortController | null = null
  private freecadMcp: FreecadMcp
  private freecadProc: FreecadProcess
  /** The FreeCAD window answered when the live backend started, so its tools are usable this conversation. */
  private freecadLive = false
  /** ngspice (phase 3): optional, the same readiness shape; the server is the IDE's own. */
  private ngspiceInstall: NgspiceInstall | null = null
  private ngspice: NgspiceStatus
  private ngspiceRefresh: Promise<NgspiceStatus> | null = null
  private ngspiceInstallAbort: AbortController | null = null
  private ngspiceMcp: NgspiceMcp
  /** Elmer FEM (phase 4): optional, the same readiness shape; the server is the IDE's own, and Gmsh is part of the install. */
  private elmerInstall: ElmerInstall | null = null
  private elmer: ElmerStatus
  private elmerRefresh: Promise<ElmerStatus> | null = null
  private elmerInstallAbort: AbortController | null = null
  private elmerMcp: ElmerMcp
  /** openEMS (phase 5): optional, the same readiness shape; the install is the solver plus the IDE's own Python with its packages; the server is the IDE's own. */
  private openemsInstall: OpenemsInstall | null = null
  private openems: OpenemsStatus
  private openemsRefresh: Promise<OpenemsStatus> | null = null
  private openemsInstallAbort: AbortController | null = null
  private openemsMcp: OpenemsMcp
  private backend: AgentBackend | null = null
  private current: ConversationRecord | null = null
  private approvals = new Map<string, (ok: boolean) => void>()
  private signIns = new Map<ProviderId, SignInFlow>()
  private watcher: FSWatcher | null = null
  private watchTimer: NodeJS.Timeout | null = null

  constructor() {
    this.ideRoot = app.getAppPath()
    this.resources = resourceRoot(this.ideRoot, app.isPackaged)
    this.systemPromptPath = join(this.ideRoot, 'agent', 'prompts', 'system.md')
    this.conversations = new ConversationIndex(this.settings.userData)
    this.mcp = new KicadMcp({
      serverEntry: this.serverEntry(),
      install: null,
      nodeCommand: process.execPath,
      nodeIsElectron: true,
      onLog: (line) => this.send('mcp:log', line),
      onStatus: (s) => this.send('mcp:status', s),
    })
    this.kicad = { state: 'probing', install: null, progress: null, python: null, message: 'Looking for KiCAD…', serverBundled: existsSync(this.serverEntry()), serverEntry: this.serverEntry() }
    this.freecadMcp = new FreecadMcp({
      resources: this.resources,
      onLog: (line) => this.send('mcp:log', `freecad: ${line}`),
      onStatus: (s) => this.send('freecad-mcp:status', s),
    })
    this.freecadProc = new FreecadProcess({
      install: { found: false, version: null, cmdPath: null, guiPath: null, pythonExe: null, searched: [], platform: process.platform, installHint: '', versionProblem: null },
      addonDir: freecadAddonDir(this.resources),
      profileDir: freecadProfileDir(this.settings.userData),
      onLog: (line) => this.send('mcp:log', `freecad window: ${line}`),
    })
    this.freecad = {
      state: 'probing',
      install: null,
      progress: null,
      python: null,
      message: 'Looking for FreeCAD…',
      serverBundled: freecadServerBundled(this.resources),
      serverSrc: freecadServerSrc(this.resources),
      addonDir: freecadAddonDir(this.resources),
      profileDir: freecadProfileDir(this.settings.userData),
    }
    this.ngspiceMcp = new NgspiceMcp({
      resources: this.resources,
      onLog: (line) => this.send('mcp:log', `ngspice: ${line}`),
      onStatus: (s) => this.send('ngspice-mcp:status', s),
    })
    this.ngspice = { state: 'probing', install: null, progress: null, message: 'Looking for ngspice…', serverBundled: ngspiceServerBundled(this.resources), serverEntry: ngspiceServerEntry(this.resources) }
    this.elmerMcp = new ElmerMcp({
      resources: this.resources,
      onLog: (line) => this.send('mcp:log', `elmer: ${line}`),
      onStatus: (s) => this.send('elmer-mcp:status', s),
    })
    this.elmer = { state: 'probing', install: null, progress: null, message: 'Looking for Elmer…', serverBundled: elmerServerBundled(this.resources), serverEntry: elmerServerEntry(this.resources) }
    this.openemsMcp = new OpenemsMcp({
      resources: this.resources,
      onLog: (line) => this.send('mcp:log', `openems: ${line}`),
      onStatus: (s) => this.send('openems-mcp:status', s),
    })
    this.openems = { state: 'probing', install: null, progress: null, message: 'Looking for openEMS…', serverBundled: openemsServerBundled(this.resources), serverEntry: openemsServerEntry(this.resources) }
    this.registerIpc()
    void this.refreshKicad()
    void this.refreshFreecad()
    void this.refreshNgspice()
    void this.refreshElmer()
    void this.refreshOpenems()
    this.watchWorkspace()
  }

  attach(win: BrowserWindow) {
    this.win = win
  }

  private send(channel: string, payload: unknown) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload)
  }

  /** Used by the screenshot mode: send a prompt as if typed into the window. */
  async sendFromShell(text: string): Promise<void> {
    await this.sendMessage(text)
  }

  async shutdown() {
    for (const f of this.signIns.values()) f.cancel('The IDE closed.')
    this.installAbort?.abort()
    this.freecadInstallAbort?.abort()
    this.ngspiceInstallAbort?.abort()
    this.elmerInstallAbort?.abort()
    this.openemsInstallAbort?.abort()
    this.watcher?.close()
    this.watcher = null
    await this.backend?.close()
    this.backend = null
    await this.mcp.close()
    await this.freecadMcp.close()
    await this.ngspiceMcp.close()
    await this.elmerMcp.close()
    await this.openemsMcp.close()
    await this.freecadProc.stop()
  }

  /* ---------------- vendor sign-in ---------------- */

  private async signIn(provider: ProviderId) {
    if (!this.settings.public().signInApproved[provider]) {
      throw new Error('Sign-in is not available for this provider yet. Use an API key.')
    }
    const live = this.signIns.get(provider)
    if (live && !live.isFinished) throw new Error('A sign-in is already in progress. Finish it in the browser.')
    const flow = new SignInFlow(provider, this.settings.vendorHome(provider), (u) => {
      this.send('auth:update', { provider, ...u })
      if (u.state !== 'waiting') this.send('settings:changed', this.settings.public())
    })
    this.signIns.set(provider, flow)
    return flow.start()
  }

  /* ---------------- KiCAD readiness ---------------- */

  private setKicad(patch: Partial<KicadStatus>) {
    this.kicad = { ...this.kicad, ...patch, serverBundled: existsSync(this.serverEntry()), serverEntry: this.serverEntry() }
    this.send('kicad:status', this.kicad)
  }

  private kicadLog(line: string) {
    this.send('mcp:log', `kicad setup: ${line}`)
  }

  /**
   * Probe KiCAD, then make sure the server's Python packages import. With
   * `prepare`, missing packages are installed on the spot. The result is the
   * single state the composer, the KiCAD tab and the status bar read.
   */
  private refreshKicad(prepare = true): Promise<KicadStatus> {
    if (this.kicadRefresh) return this.kicadRefresh
    this.kicadRefresh = this.doRefreshKicad(prepare).finally(() => {
      this.kicadRefresh = null
    })
    return this.kicadRefresh
  }

  private async doRefreshKicad(prepare: boolean): Promise<KicadStatus> {
    if (this.kicad.state === 'installing') return this.kicad
    this.setKicad({ state: 'probing', message: 'Looking for KiCAD…' })
    this.install = await detectKicad()
    this.mcp.setInstall(this.install)
    const install = this.install
    if (!install.found) {
      this.setKicad({ state: 'missing', install, python: null, progress: null, message: 'KiCAD is not installed on this machine. Open the KiCAD tab to install it.' })
      return this.kicad
    }
    if (install.versionProblem) {
      this.setKicad({ state: 'wrong_version', install, python: null, progress: null, message: install.versionProblem })
      return this.kicad
    }
    let python = await checkPython(install)
    if (!python.ok && prepare && !python.missing.includes('pcbnew')) {
      this.setKicad({ state: 'preparing', install, python, progress: null, message: `Preparing KiCAD’s Python for the board tools (${python.missing.join(', ')})…` })
      try {
        python = await preparePython(install, downloadsDir(this.settings.userData), (l) => this.kicadLog(l))
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err)
        this.kicadLog(m)
        this.setKicad({ state: 'error', install, python, progress: null, message: `KiCAD is installed, but its Python packages could not be prepared: ${m}` })
        return this.kicad
      }
    }
    if (!python.ok) {
      this.setKicad({ state: 'error', install, python, progress: null, message: `KiCAD is installed, but the board tools cannot run: ${python.detail}` })
      return this.kicad
    }
    if (!existsSync(this.serverEntry())) {
      this.setKicad({ state: 'error', install, python, progress: null, message: missingServerMessage(this.serverEntry()) })
      return this.kicad
    }
    this.setKicad({ state: 'ready', install, python, progress: null, message: null })
    if (this.ngspice.state === 'ready' && this.ngspiceInstall) {
      this.ngspiceMcp.setRecipe({ ideRoot: this.resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: this.settings.workspace, install: this.ngspiceInstall, kicadCli: install.cliPath })
    }
    if (this.elmer.state === 'ready' && this.elmerInstall) this.elmerMcp.setRecipe(this.elmerRecipeOpts())
    if (this.openems.state === 'ready' && this.openemsInstall) this.openemsMcp.setRecipe(this.openemsRecipeOpts())
    return this.kicad
  }

  /** Download and run KiCAD's own installer, then refresh. One install at a time. */
  private async installKicad(mode: InstallMode): Promise<KicadStatus> {
    if (this.kicad.state === 'installing') throw new Error('A KiCAD install is already running.')
    if (this.backend?.isBusy) throw new Error('Stop the running agent turn before installing KiCAD.')
    if (this.kicadRefresh) await this.kicadRefresh
    this.installAbort = new AbortController()
    this.setKicad({ state: 'installing', progress: { phase: 'resolving', message: 'Starting the KiCAD install…' }, message: 'KiCAD is being installed.' })
    try {
      await installKicad({
        mode,
        downloadsDir: downloadsDir(this.settings.userData),
        signal: this.installAbort.signal,
        onLog: (l) => this.kicadLog(l),
        onProgress: (p) => this.setKicad({ progress: p, message: p.message }),
      })
      this.kicadLog('installer finished; probing again')
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      const phase = err instanceof InstallError ? err.phase : 'error'
      this.kicadLog(`install failed in ${phase}: ${m}`)
      this.setKicad({ state: 'error', progress: null, message: m })
      // A failed install still leaves whatever KiCAD is there; the probe says what that is.
      if (phase === 'installing' || phase === 'done') {
        this.kicad = { ...this.kicad, state: 'probing' }
        await this.refreshKicad()
        if (this.kicad.state === 'missing') this.setKicad({ state: 'error', message: m })
      }
      return this.kicad
    } finally {
      this.installAbort = null
    }
    this.kicad = { ...this.kicad, state: 'probing', progress: null }
    return this.refreshKicad()
  }

  private cancelInstall() {
    this.installAbort?.abort()
  }

  /* ---------------- FreeCAD (phase 2) ---------------- */

  private freecadPaths() {
    return { serverSrc: freecadServerSrc(this.resources), siteDir: freecadSiteDir(this.settings.userData) }
  }

  private setFreecad(patch: Partial<FreecadStatus>) {
    this.freecad = { ...this.freecad, ...patch, serverBundled: freecadServerBundled(this.resources) }
    this.send('freecad:status', this.freecad)
  }

  private freecadLog(line: string) {
    this.send('mcp:log', `freecad setup: ${line}`)
  }

  private refreshFreecad(prepare = true): Promise<FreecadStatus> {
    if (this.freecadRefresh) return this.freecadRefresh
    this.freecadRefresh = this.doRefreshFreecad(prepare).finally(() => {
      this.freecadRefresh = null
    })
    return this.freecadRefresh
  }

  private async doRefreshFreecad(prepare: boolean): Promise<FreecadStatus> {
    if (this.freecad.state === 'installing') return this.freecad
    this.setFreecad({ state: 'probing', message: 'Looking for FreeCAD…' })
    this.freecadInstall = await detectFreecad()
    const install = this.freecadInstall
    if (!install.found) {
      this.setFreecad({ state: 'missing', install, python: null, progress: null, message: 'FreeCAD is not installed on this machine. Open the FreeCAD tab to install it; KiCAD work runs without it.' })
      return this.freecad
    }
    if (install.versionProblem) {
      this.setFreecad({ state: 'wrong_version', install, python: null, progress: null, message: install.versionProblem })
      return this.freecad
    }
    if (!install.guiPath) {
      this.setFreecad({ state: 'error', install, python: null, progress: null, message: 'FreeCAD was found without its window binary (FreeCAD.exe), which the mechanical tools need.' })
      return this.freecad
    }
    const paths = this.freecadPaths()
    let python = await checkFreecadPython(install, paths)
    const needsPackages = python.missing.some((m) => m === 'mcp' || m === 'validators')
    if (!python.ok && prepare && needsPackages && this.freecad.serverBundled) {
      this.setFreecad({ state: 'preparing', install, python, progress: null, message: `Preparing FreeCAD’s Python for the mechanical tools (${python.missing.filter((m) => m !== 'freecad_mcp.server').join(', ')})…` })
      try {
        python = await prepareFreecadPython(install, paths, (l) => this.freecadLog(l))
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err)
        this.freecadLog(m)
        this.setFreecad({ state: 'error', install, python, progress: null, message: `FreeCAD is installed, but the server’s Python packages could not be prepared: ${m}` })
        return this.freecad
      }
    }
    if (!this.freecad.serverBundled) {
      this.setFreecad({ state: 'error', install, python, progress: null, message: missingFreecadServerMessage(this.resources) })
      return this.freecad
    }
    if (!python.ok) {
      this.setFreecad({ state: 'error', install, python, progress: null, message: `FreeCAD is installed, but the mechanical tools cannot run: ${python.detail}` })
      return this.freecad
    }
    this.freecadMcp.setRecipe({ install, paths, profileDir: freecadProfileDir(this.settings.userData) })
    this.freecadProc.setInstall(install)
    this.setFreecad({ state: 'ready', install, python, progress: null, message: null })
    return this.freecad
  }

  /** The FreeCAD tab's Install button. Progress flows through `freecad:status`. */
  private async installFreecad(mode: InstallMode): Promise<FreecadStatus> {
    if (this.freecad.state === 'installing') throw new Error('A FreeCAD install is already running.')
    if (this.freecadRefresh) await this.freecadRefresh
    this.freecadInstallAbort = new AbortController()
    this.setFreecad({ state: 'installing', progress: { phase: 'resolving', message: 'Starting the FreeCAD install…' }, message: 'FreeCAD is being installed.' })
    try {
      await installFreecad({
        mode,
        downloadsDir: downloadsDir(this.settings.userData),
        signal: this.freecadInstallAbort.signal,
        onLog: (l) => this.freecadLog(l),
        onProgress: (p) => this.setFreecad({ progress: p, message: p.message }),
      })
      this.freecadLog('installer finished; probing again')
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      const phase = err instanceof InstallError ? err.phase : 'error'
      this.freecadLog(`install failed in ${phase}: ${m}`)
      this.setFreecad({ state: 'error', progress: null, message: m })
      if (phase === 'installing') {
        this.freecad = { ...this.freecad, state: 'probing' }
        await this.refreshFreecad()
        if (this.freecad.state === 'missing') this.setFreecad({ state: 'error', message: m })
      }
      return this.freecad
    } finally {
      this.freecadInstallAbort = null
    }
    this.freecad = { ...this.freecad, state: 'probing', progress: null }
    return this.refreshFreecad()
  }

  private cancelFreecadInstall() {
    this.freecadInstallAbort?.abort()
  }

  /** The FreeCAD tab's health check: start the vendor server once and list its tools. */
  private async startFreecadMcp() {
    if (this.backend) throw new Error('A conversation is open; its agent already runs the FreeCAD server.')
    if (this.freecadRefresh) await this.freecadRefresh
    if (this.freecad.state !== 'ready') throw new Error(this.freecad.message ?? 'FreeCAD is not ready.')
    return this.freecadMcp.connect()
  }

  /** Start the FreeCAD window the IDE owns, or report the one already running. */
  private async startFreecadWindow(): Promise<FreecadProcessStatus> {
    if (this.freecadRefresh) await this.freecadRefresh
    if (this.freecad.state !== 'ready') throw new Error(this.freecad.message ?? 'FreeCAD is not ready.')
    const st = await this.freecadProc.start()
    this.send('freecad:process', st)
    return st
  }

  private async stopFreecadWindow(): Promise<FreecadProcessStatus> {
    await this.freecadProc.stop()
    this.freecadLive = false
    const st = this.freecadProc.getStatus()
    this.send('freecad:process', st)
    return st
  }

  /* ---------------- ngspice (phase 3) ---------------- */

  private setNgspice(patch: Partial<NgspiceStatus>) {
    this.ngspice = { ...this.ngspice, ...patch, serverBundled: ngspiceServerBundled(this.resources) }
    this.send('ngspice:status', this.ngspice)
  }

  private ngspiceLog(line: string) {
    this.send('mcp:log', `ngspice setup: ${line}`)
  }

  private refreshNgspice(): Promise<NgspiceStatus> {
    if (this.ngspiceRefresh) return this.ngspiceRefresh
    this.ngspiceRefresh = this.doRefreshNgspice().finally(() => {
      this.ngspiceRefresh = null
    })
    return this.ngspiceRefresh
  }

  private async doRefreshNgspice(): Promise<NgspiceStatus> {
    if (this.ngspice.state === 'installing') return this.ngspice
    this.setNgspice({ state: 'probing', message: 'Looking for ngspice…' })
    this.ngspiceInstall = await detectNgspice()
    const install = this.ngspiceInstall
    if (!install.found) {
      this.setNgspice({ state: 'missing', install, progress: null, message: 'ngspice is not installed on this machine. Open the ngspice tab to install it; KiCAD work runs without it.' })
      return this.ngspice
    }
    if (install.versionProblem) {
      this.setNgspice({ state: 'wrong_version', install, progress: null, message: install.versionProblem })
      return this.ngspice
    }
    if (!this.ngspice.serverBundled) {
      this.setNgspice({ state: 'error', install, progress: null, message: missingNgspiceServerMessage(this.resources) })
      return this.ngspice
    }
    this.ngspiceMcp.setRecipe({ ideRoot: this.resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: this.settings.workspace, install, kicadCli: this.install?.cliPath ?? null })
    this.setNgspice({ state: 'ready', install, progress: null, message: null })
    return this.ngspice
  }

  /** The ngspice tab's Install button. Progress flows through `ngspice:status`. */
  private async installNgspice(): Promise<NgspiceStatus> {
    if (this.ngspice.state === 'installing') throw new Error('An ngspice install is already running.')
    if (this.ngspiceRefresh) await this.ngspiceRefresh
    this.ngspiceInstallAbort = new AbortController()
    this.setNgspice({ state: 'installing', progress: { phase: 'resolving', message: 'Starting the ngspice install…' }, message: 'ngspice is being installed.' })
    try {
      await installNgspice({
        downloadsDir: downloadsDir(this.settings.userData),
        signal: this.ngspiceInstallAbort.signal,
        onLog: (l) => this.ngspiceLog(l),
        onProgress: (p) => this.setNgspice({ progress: p, message: p.message }),
      })
      this.ngspiceLog('unpacked; probing again')
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      const phase = err instanceof InstallError ? err.phase : 'error'
      this.ngspiceLog(`install failed in ${phase}: ${m}`)
      this.setNgspice({ state: 'error', progress: null, message: m })
      return this.ngspice
    } finally {
      this.ngspiceInstallAbort = null
    }
    this.ngspice = { ...this.ngspice, state: 'probing', progress: null }
    return this.refreshNgspice()
  }

  private cancelNgspiceInstall() {
    this.ngspiceInstallAbort?.abort()
  }

  /** The ngspice tab's health check: start the IDE's server once and list its tools. */
  private async startNgspiceMcp() {
    if (this.backend) throw new Error('A conversation is open; its agent already runs the ngspice server.')
    if (this.ngspiceRefresh) await this.ngspiceRefresh
    if (this.ngspice.state !== 'ready') throw new Error(this.ngspice.message ?? 'ngspice is not ready.')
    return this.ngspiceMcp.connect()
  }

  /* ---------------- Elmer FEM (phase 4) ---------------- */

  private setElmer(patch: Partial<ElmerStatus>) {
    this.elmer = { ...this.elmer, ...patch, serverBundled: elmerServerBundled(this.resources) }
    this.send('elmer:status', this.elmer)
  }

  private elmerLog(line: string) {
    this.send('mcp:log', `elmer setup: ${line}`)
  }

  private refreshElmer(): Promise<ElmerStatus> {
    if (this.elmerRefresh) return this.elmerRefresh
    this.elmerRefresh = this.doRefreshElmer().finally(() => {
      this.elmerRefresh = null
    })
    return this.elmerRefresh
  }

  /** The recipe for the Elmer server: the install the probe found, and KiCAD's Python when KiCAD is ready (for the board reader). */
  private elmerRecipeOpts(): ElmerRecipeOptions {
    if (!this.elmerInstall) throw new Error('Elmer is not ready.')
    return {
      ideRoot: this.resources,
      nodeCommand: process.execPath,
      nodeIsElectron: true,
      workspace: this.settings.workspace,
      install: this.elmerInstall,
      kicad: this.kicad.state === 'ready' ? this.install : null,
      // Phase 6: the thermal run measures the enclosure FreeCAD saved; FreeCADCmd is enough, no window needed.
      freecad: this.freecad.state === 'ready' && this.freecadInstall?.cmdPath ? { cmdPath: this.freecadInstall.cmdPath, profileEnv: freecadProfileEnv(freecadProfileDir(this.settings.userData)) } : null,
    }
  }

  private async doRefreshElmer(): Promise<ElmerStatus> {
    if (this.elmer.state === 'installing') return this.elmer
    this.setElmer({ state: 'probing', message: 'Looking for Elmer and Gmsh…' })
    this.elmerInstall = await detectElmer()
    const install = this.elmerInstall
    if (!install.found) {
      this.setElmer({ state: 'missing', install, progress: null, message: 'Elmer is not installed on this machine. Open the Elmer tab to install it; KiCAD work runs without it.' })
      return this.elmer
    }
    if (!install.gmsh.found) {
      this.setElmer({ state: 'missing', install, progress: null, message: 'Elmer is installed but Gmsh, the mesher, is not. Open the Elmer tab to install it.' })
      return this.elmer
    }
    if (install.versionProblem) {
      this.setElmer({ state: 'wrong_version', install, progress: null, message: install.versionProblem })
      return this.elmer
    }
    if (!this.elmer.serverBundled) {
      this.setElmer({ state: 'error', install, progress: null, message: missingElmerServerMessage(this.resources) })
      return this.elmer
    }
    this.elmerMcp.setRecipe(this.elmerRecipeOpts())
    this.setElmer({ state: 'ready', install, progress: null, message: null })
    return this.elmer
  }

  /** The Elmer tab's Install button: Elmer, and Gmsh when none is present. Progress flows through `elmer:status`. */
  private async installElmer(): Promise<ElmerStatus> {
    if (this.elmer.state === 'installing') throw new Error('An Elmer install is already running.')
    if (this.elmerRefresh) await this.elmerRefresh
    this.elmerInstallAbort = new AbortController()
    this.setElmer({ state: 'installing', progress: { phase: 'resolving', message: 'Starting the Elmer install…' }, message: 'Elmer is being installed.' })
    try {
      await installElmer({
        downloadsDir: downloadsDir(this.settings.userData),
        signal: this.elmerInstallAbort.signal,
        onLog: (l) => this.elmerLog(l),
        onProgress: (p) => this.setElmer({ progress: p, message: p.message }),
      })
      this.elmerLog('unpacked; probing again')
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      const phase = err instanceof InstallError ? err.phase : 'error'
      this.elmerLog(`install failed in ${phase}: ${m}`)
      this.setElmer({ state: 'error', progress: null, message: m })
      return this.elmer
    } finally {
      this.elmerInstallAbort = null
    }
    this.elmer = { ...this.elmer, state: 'probing', progress: null }
    return this.refreshElmer()
  }

  private cancelElmerInstall() {
    this.elmerInstallAbort?.abort()
  }

  /** The Elmer tab's health check: start the IDE's server once and list its tools. */
  private async startElmerMcp() {
    if (this.backend) throw new Error('A conversation is open; its agent already runs the Elmer server.')
    if (this.elmerRefresh) await this.elmerRefresh
    if (this.elmer.state !== 'ready') throw new Error(this.elmer.message ?? 'Elmer is not ready.')
    return this.elmerMcp.connect()
  }

  /* ---------------- openEMS (phase 5) ---------------- */

  private setOpenems(patch: Partial<OpenemsStatus>) {
    this.openems = { ...this.openems, ...patch, serverBundled: openemsServerBundled(this.resources) }
    this.send('openems:status', this.openems)
  }

  private openemsLog(line: string) {
    this.send('mcp:log', `openems setup: ${line}`)
  }

  private refreshOpenems(): Promise<OpenemsStatus> {
    if (this.openemsRefresh) return this.openemsRefresh
    this.openemsRefresh = this.doRefreshOpenems().finally(() => {
      this.openemsRefresh = null
    })
    return this.openemsRefresh
  }

  /** The recipe for the openEMS server: the install the probe found, and KiCAD's Python and kicad-cli when KiCAD is ready (for the board side). */
  private openemsRecipeOpts(): OpenemsRecipeOptions {
    if (!this.openemsInstall) throw new Error('openEMS is not ready.')
    return {
      ideRoot: this.resources,
      nodeCommand: process.execPath,
      nodeIsElectron: true,
      workspace: this.settings.workspace,
      install: this.openemsInstall,
      kicad: this.kicad.state === 'ready' ? this.install : null,
      mplDir: join(this.settings.userData, 'openems-mpl'),
      // Gmsh comes with Elmer; a STEP body in a field run needs it (phase 4′′′).
      gmshExe: this.elmerInstall?.gmsh.found ? this.elmerInstall.gmsh.exePath : null,
    }
  }

  private async doRefreshOpenems(): Promise<OpenemsStatus> {
    if (this.openems.state === 'installing') return this.openems
    this.setOpenems({ state: 'probing', message: 'Looking for openEMS and the IDE’s Python for it…' })
    this.openemsInstall = await detectOpenems()
    const install = this.openemsInstall
    if (!install.found) {
      this.setOpenems({ state: 'missing', install, progress: null, message: 'openEMS is not installed on this machine. Open the openEMS tab to install it; KiCAD work runs without it.' })
      return this.openems
    }
    if (install.versionProblem) {
      this.setOpenems({ state: 'wrong_version', install, progress: null, message: install.versionProblem })
      return this.openems
    }
    if (!install.python.found || !install.python.packagesOk) {
      this.setOpenems({ state: 'missing', install, progress: null, message: install.installHint || 'openEMS is installed but the IDE’s Python for it is not ready. Open the openEMS tab to finish the setup.' })
      return this.openems
    }
    if (!this.openems.serverBundled) {
      this.setOpenems({ state: 'error', install, progress: null, message: missingOpenemsServerMessage(this.resources) })
      return this.openems
    }
    this.openemsMcp.setRecipe(this.openemsRecipeOpts())
    this.setOpenems({ state: 'ready', install, progress: null, message: null })
    return this.openems
  }

  /** The openEMS tab's Install button: the solver, the IDE's Python and its packages. Progress flows through `openems:status`. */
  private async installOpenems(): Promise<OpenemsStatus> {
    if (this.openems.state === 'installing') throw new Error('An openEMS install is already running.')
    if (this.openemsRefresh) await this.openemsRefresh
    this.openemsInstallAbort = new AbortController()
    this.setOpenems({ state: 'installing', progress: { phase: 'resolving', message: 'Starting the openEMS install…' }, message: 'openEMS is being installed.' })
    try {
      await installOpenems({
        downloadsDir: downloadsDir(this.settings.userData),
        serverDir: openemsServerDir(this.resources),
        signal: this.openemsInstallAbort.signal,
        onLog: (l) => this.openemsLog(l),
        onProgress: (p) => this.setOpenems({ progress: p, message: p.message }),
      })
      this.openemsLog('set up; probing again')
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      const phase = err instanceof InstallError ? err.phase : 'error'
      this.openemsLog(`install failed in ${phase}: ${m}`)
      this.setOpenems({ state: 'error', progress: null, message: m })
      return this.openems
    } finally {
      this.openemsInstallAbort = null
    }
    this.openems = { ...this.openems, state: 'probing', progress: null }
    return this.refreshOpenems()
  }

  private cancelOpenemsInstall() {
    this.openemsInstallAbort?.abort()
  }

  /** The openEMS tab's health check: start the IDE's server once and list its tools. */
  private async startOpenemsMcp() {
    if (this.backend) throw new Error('A conversation is open; its agent already runs the openEMS server.')
    if (this.openemsRefresh) await this.openemsRefresh
    if (this.openems.state !== 'ready') throw new Error(this.openems.message ?? 'openEMS is not ready.')
    return this.openemsMcp.connect()
  }

  private async startMcp() {
    if (this.backend) throw new Error('A conversation is open; its agent already runs the KiCAD server.')
    if (this.kicadRefresh) await this.kicadRefresh
    if (this.kicad.state !== 'ready') throw new Error(this.kicad.message ?? 'KiCAD is not ready.')
    return this.mcp.connect()
  }

  /* ---------------- agent ---------------- */

  private serverEntry() {
    return process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(this.resources)
  }

  /** The live backend for the current conversation, created on demand. */
  private async ensureBackend(): Promise<AgentBackend> {
    const providerId = this.settings.provider
    const model = this.settings.model
    if (this.backend && this.current && this.current.provider === providerId && this.current.model === model) return this.backend

    // A provider or model change closes the live harness and starts a new conversation.
    if (this.backend) {
      await this.backend.close()
      this.backend = null
      this.current = null
    }
    const auth = this.settings.authFor(providerId)
    if ('error' in auth) throw new Error(auth.error)
    if (this.kicadRefresh) await this.kicadRefresh
    if (this.kicad.state !== 'ready') throw new Error(this.kicad.message ?? 'KiCAD is not ready on this machine. Open the KiCAD tab for what to do.')
    // The health-check client and the harness would each start a Python backend. One is enough.
    if (this.mcp.getStatus().state !== 'stopped') await this.mcp.close()

    // FreeCAD is optional (phase 2): when it is ready, the IDE starts its window first and
    // hands the harness the server only if the addon answered; otherwise the run goes on
    // without FreeCAD and the prompt says so.
    if (this.freecadRefresh) await this.freecadRefresh
    this.freecadLive = false
    let freecadMcp: BackendConfig['freecadMcp']
    if (this.freecad.state === 'ready' && this.freecadInstall) {
      if (this.freecadMcp.getStatus().state !== 'stopped') await this.freecadMcp.close()
      const proc = await this.freecadProc.start()
      this.send('freecad:process', proc)
      if (proc.state === 'running') {
        this.freecadLive = true
        freecadMcp = freecadLaunchRecipe({ install: this.freecadInstall, paths: this.freecadPaths(), profileDir: freecadProfileDir(this.settings.userData) })
      } else {
        this.send('mcp:log', `freecad: window not available, running without FreeCAD (${proc.error ?? 'unknown error'})`)
      }
    }

    // ngspice is optional too (phase 3): the IDE's own server, handed over whenever ngspice is ready.
    if (this.ngspiceRefresh) await this.ngspiceRefresh
    let ngspiceMcp: BackendConfig['ngspiceMcp']
    if (this.ngspice.state === 'ready' && this.ngspiceInstall) {
      if (this.ngspiceMcp.getStatus().state !== 'stopped') await this.ngspiceMcp.close()
      ngspiceMcp = ngspiceLaunchRecipe({ ideRoot: this.resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: this.settings.workspace, install: this.ngspiceInstall, kicadCli: this.install?.cliPath ?? null })
    }

    // Elmer is optional too (phase 4): the IDE's own server, handed over whenever Elmer and Gmsh are ready.
    if (this.elmerRefresh) await this.elmerRefresh
    let elmerMcp: BackendConfig['elmerMcp']
    if (this.elmer.state === 'ready' && this.elmerInstall) {
      if (this.elmerMcp.getStatus().state !== 'stopped') await this.elmerMcp.close()
      elmerMcp = elmerLaunchRecipe(this.elmerRecipeOpts())
    }

    // openEMS is optional too (phase 5): the IDE's own server, handed over whenever the solver and the IDE's Python are ready.
    if (this.openemsRefresh) await this.openemsRefresh
    let openemsMcp: BackendConfig['openemsMcp']
    if (this.openems.state === 'ready' && this.openemsInstall) {
      if (this.openemsMcp.getStatus().state !== 'stopped') await this.openemsMcp.close()
      openemsMcp = openemsLaunchRecipe(this.openemsRecipeOpts())
    }

    if (!this.current) this.current = this.conversations.create(providerId, model, this.settings.workspace)
    const record = this.current
    const cfg: BackendConfig = {
      provider: providerId,
      model,
      conversationId: record.id,
      systemPrompt: this.systemPrompt(),
      workspace: record.workspace,
      homeDir: this.settings.vendorHome(providerId),
      mcp: kicadLaunchRecipe({ serverEntry: this.serverEntry(), install: this.install, nodeCommand: process.execPath, nodeIsElectron: true }),
      ideMcp: pallasLaunchRecipe({
        ideRoot: this.resources,
        nodeCommand: process.execPath,
        nodeIsElectron: true,
        workspace: record.workspace,
        experienceDir: this.experienceRoot(),
        // The IDE's own headless checks need only FreeCADCmd, so they are offered whenever FreeCAD is ready, window or not.
        freecad: this.freecad.state === 'ready' && this.freecadInstall?.cmdPath ? { cmdPath: this.freecadInstall.cmdPath, profileEnv: freecadProfileEnv(freecadProfileDir(this.settings.userData)) } : undefined,
        kicadCli: this.kicad.state === 'ready' ? this.install?.cliPath : null,
      }),
      freecadMcp,
      ngspiceMcp,
      elmerMcp,
      openemsMcp,
      auth: auth.auth,
      approval: this.settings.approvalFor(providerId),
      emit: (ev) => this.onEvent(record.id, ev),
      askApproval: (call) => this.askApproval(call),
    }
    const backend = createBackend(cfg)
    await backend.start(record.backendSessionId ?? undefined)
    this.backend = backend
    return backend
  }

  private onEvent(conversationId: string, ev: AgentEvent) {
    this.send('agent:event', ev)
    this.listener?.(ev)
    this.conversations.appendEvent(conversationId, ev)
    if (ev.type === 'tool_result' && !ev.result.isError && (ev.result.name === 'run_drc' || ev.result.name === 'run_erc')) {
      const problems = this.problemsFrom(ev.result.name === 'run_drc' ? 'drc' : 'erc', ev.result.content)
      if (problems) this.onEvent(conversationId, problems)
    }
    if (ev.type === 'session_start') this.conversations.update(conversationId, { backendSessionId: ev.sessionId })
    else if (ev.type === 'cost') this.conversations.update(conversationId, { total: ev.total, totalUsd: ev.totalUsd })
    else if (ev.type === 'run_end') {
      const rec = this.conversations.get(conversationId)
      this.conversations.update(conversationId, { turns: (rec?.turns ?? 0) + 1, backendSessionId: this.backend?.sessionId ?? rec?.backendSessionId ?? null })
      this.send('conversations:changed', this.conversations.list())
    }
  }

  /**
   * The findings of a DRC or ERC run. DRC writes its full list to a file beside
   * the board and returns the path; ERC returns the list inline. Either way the
   * window gets one event it can replay.
   */
  private problemsFrom(source: 'drc' | 'erc', content: string): Extract<AgentEvent, { type: 'problems' }> | null {
    const json = content.indexOf('{')
    if (json === -1) return null
    let parsed: { violationsFile?: string; violations?: unknown[] }
    try {
      parsed = JSON.parse(content.slice(json)) as typeof parsed
    } catch {
      return null
    }
    let list: unknown[] | undefined = parsed.violations
    let file: string | null = null
    if (!list && parsed.violationsFile) {
      try {
        // Only files under the workspace are read: the result came from the agent's own run there.
        const abs = resolve(parsed.violationsFile)
        if (relative(resolve(this.settings.workspace), abs).startsWith('..')) return null
        list = (JSON.parse(readFileSync(abs, 'utf8')) as { violations?: unknown[] }).violations
        file = relative(this.settings.workspace, abs).split(sep).join('/')
      } catch {
        return null
      }
    }
    if (!Array.isArray(list)) return null
    const problems: Problem[] = list.flatMap((v) => {
      const o = v as { type?: unknown; severity?: unknown; message?: unknown; location?: { x?: unknown; y?: unknown } }
      const sev = o.severity === 'warning' || o.severity === 'info' ? o.severity : 'error'
      return [{ source, severity: sev, type: String(o.type ?? 'unknown'), message: String(o.message ?? ''), x: typeof o.location?.x === 'number' ? o.location.x : undefined, y: typeof o.location?.y === 'number' ? o.location.y : undefined }]
    })
    return { type: 'problems', source, file, problems }
  }

  private askApproval(call: ToolCall): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.approvals.delete(call.id)
        resolve(false)
      }, APPROVAL_TIMEOUT_MS)
      this.approvals.set(call.id, (ok) => {
        clearTimeout(timer)
        this.approvals.delete(call.id)
        resolve(ok)
      })
    })
  }

  private async sendMessage(text: string): Promise<void> {
    const backend = await this.ensureBackend()
    if (backend.isBusy) throw new Error('A run is already in progress. Stop it first.')
    const record = this.current!
    this.conversations.appendUser(record.id, text)
    if (record.turns === 0 && record.title === 'New conversation') {
      this.conversations.update(record.id, { title: text.trim().replace(/\s+/g, ' ').slice(0, 80) })
      this.send('conversations:changed', this.conversations.list())
    }
    try {
      await backend.send(text)
    } catch (err) {
      this.onEvent(record.id, { type: 'run_end', reason: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  /* ---------------- headless run (phase 7) ---------------- */

  /** Wait until every tool's first readiness check has settled, so a headless run sees the same live tools the window would after a moment. */
  private async settled(): Promise<void> {
    await Promise.all([this.kicadRefresh, this.freecadRefresh, this.ngspiceRefresh, this.elmerRefresh, this.openemsRefresh].map((p) => p?.catch(() => undefined)))
  }

  /**
   * One prompt through the window's own path, without a window: the same settings,
   * system prompt, live tools and MCP recipes, and the conversation is saved, so it
   * opens in the IDE afterwards. Used by `--run <file>` on the installed exe for the
   * paper's experiments. Resolves when the run ends or the time is up; the caller
   * shuts the backend down.
   */
  async runHeadless(opts: HeadlessRunOptions): Promise<HeadlessRunResult> {
    // The run file's provider, model and workspace apply to this run only; the
    // person's own settings come back afterwards (see the finally below).
    const before = this.settings.public()
    const patch: SettingsPatch = {}
    if (opts.provider) patch.provider = opts.provider
    if (opts.model) patch.models = { [opts.provider ?? this.settings.provider]: opts.model } as SettingsPatch['models']
    if (opts.workspace) patch.workspace = opts.workspace
    if (Object.keys(patch).length) {
      this.settings.update(patch)
      if (opts.workspace) this.watchWorkspace()
    }
    try {
      return await this.runHeadlessInner(opts)
    } finally {
      if (Object.keys(patch).length) this.settings.update({ provider: before.provider, models: before.models, workspace: before.workspace })
    }
  }

  private async runHeadlessInner(opts: HeadlessRunOptions): Promise<HeadlessRunResult> {
    await this.settled()
    const record = await this.newConversation()
    const events: AgentEvent[] = []
    let reply = ''
    const toolCalls: HeadlessToolCall[] = []
    this.listener = (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') reply += ev.text
      else if (ev.type === 'tool_call') opts.onProgress?.(`tool ${ev.call.name}`)
      else if (ev.type === 'tool_result') {
        toolCalls.push({ name: ev.result.name, ms: ev.ms, ok: !ev.result.isError, firstLine: ev.result.content.split(/\r?\n/)[0].slice(0, 200) })
        opts.onProgress?.(`${ev.result.isError ? 'failed' : 'done'} ${ev.result.name} ${Math.round(ev.ms / 1000)} s`)
      } else if (ev.type === 'run_end') opts.onProgress?.(`run end: ${ev.reason}${ev.message ? ': ' + ev.message : ''}`)
    }
    const startedAt = Date.now()
    let timedOut = false
    let timer: NodeJS.Timeout | null = null
    const clock = new Promise<void>((res) => {
      timer = setTimeout(() => {
        timedOut = true
        res()
      }, opts.timeoutMs)
    })
    try {
      await Promise.race([this.sendMessage(opts.prompt), clock])
      if (timedOut) {
        opts.onProgress?.(`time is up after ${Math.round(opts.timeoutMs / 1000)} s; stopping the run`)
        await this.backend?.stop().catch(() => undefined)
      }
    } finally {
      if (timer) clearTimeout(timer)
      this.listener = null
    }
    const ends = events.filter((e): e is Extract<AgentEvent, { type: 'run_end' }> => e.type === 'run_end')
    const costs = events.filter((e): e is Extract<AgentEvent, { type: 'cost' }> => e.type === 'cost')
    const lastEnd = ends[ends.length - 1]
    const lastCost = costs[costs.length - 1]
    const rec = this.conversations.get(record.id)
    return {
      conversationId: record.id,
      provider: record.provider,
      model: record.model,
      workspace: record.workspace,
      startedAt,
      runMs: Date.now() - startedAt,
      timedOut,
      end: timedOut ? { reason: 'stopped', message: 'The time budget ran out.' } : lastEnd ? { reason: lastEnd.reason, message: lastEnd.message } : { reason: 'error', message: 'The run ended without a run_end event.' },
      reply,
      toolCalls,
      cost: lastCost ? { total: lastCost.total, totalUsd: lastCost.totalUsd ?? rec?.totalUsd ?? null } : null,
      events: events.length,
      sessionId: this.backend?.sessionId ?? rec?.backendSessionId ?? null,
    }
  }

  private systemPrompt(): string {
    let base: string
    try {
      base = readFileSync(this.systemPromptPath, 'utf8')
    } catch {
      base = '# Pallas14 agent\n\nYou drive KiCAD through the tools in this conversation.'
    }
    // The IDE's experience repo per installed tool: every rule and the last ledger rows, under the heading the prompt reserves.
    const sections: string[] = []
    const live: [string, string, boolean][] = [
      ['kicad', 'KiCAD', this.kicad.state === 'ready'],
      ['freecad', 'FreeCAD', this.freecad.state === 'ready'],
      ['ngspice', 'ngspice', this.ngspice.state === 'ready'],
      ['elmer', 'Elmer', this.elmer.state === 'ready'],
      ['openems', 'openEMS', this.openems.state === 'ready'],
    ]
    for (const [tool, name, ready] of live) {
      if (!ready) continue
      try {
        this.ensureExperience(tool)
        sections.push('', experience.promptSection(this.experienceRoot(), tool, name))
      } catch (err) {
        this.send('mcp:log', `experience: could not read ${tool}'s folder: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    base = base.trimEnd() + (sections.length ? '\n' + sections.join('\n') : '')
    const kicad =
      this.kicad.state === 'ready' && this.install?.found
        ? `KiCAD ${this.install.version ?? ''} at ${this.install.cliPath}`
        : `KiCAD is not ready on this machine (${this.kicad.message ?? 'unknown state'}); say so instead of guessing.`
    const freecad =
      this.freecad.state === 'ready' && this.freecadInstall?.found
        ? this.freecadLive
          ? `FreeCAD ${this.freecadInstall.version ?? ''} at ${this.freecadInstall.cmdPath}; its window runs minimised under the IDE and the pallas_freecad tools are live.`
          : `FreeCAD ${this.freecadInstall.version ?? ''} is installed but its window did not start (${this.freecadProc.getStatus().error ?? 'unknown error'}), so there are no FreeCAD tools this run; say so instead of guessing.`
        : `FreeCAD is not available on this machine (${this.freecad.message ?? 'unknown state'}), so there are no FreeCAD tools; skip mechanical work and say so.`
    const ngspice =
      this.ngspice.state === 'ready' && this.ngspiceInstall?.found
        ? `ngspice release ${this.ngspiceInstall.version ?? ''} at ${this.ngspiceInstall.exePath}; the pallas_ngspice tools are live.`
        : `ngspice is not available on this machine (${this.ngspice.message ?? 'unknown state'}), so there are no simulation tools; skip circuit simulation and say so.`
    const elmer =
      this.elmer.state === 'ready' && this.elmerInstall?.found
        ? `Elmer ${this.elmerInstall.version ?? ''} at ${this.elmerInstall.solverPath}, with Gmsh ${this.elmerInstall.gmsh.version ?? ''} at ${this.elmerInstall.gmsh.exePath}; the pallas_elmer tools are live.`
        : `Elmer is not available on this machine (${this.elmer.message ?? 'unknown state'}), so there are no thermal tools; skip thermal analysis and say so, and never estimate a temperature in its place.`
    const openems =
      this.openems.state === 'ready' && this.openemsInstall?.found
        ? `openEMS ${this.openemsInstall.version ?? ''} at ${this.openemsInstall.exePath}, with the IDE's Python ${this.openemsInstall.python.version ?? ''} at ${this.openemsInstall.python.exePath}; the pallas_openems tools are live${this.elmerInstall?.gmsh.found ? `, with Gmsh at ${this.elmerInstall.gmsh.exePath} for STEP bodies in a field run` : ', without Gmsh (Elmer is not installed), so a field run takes no STEP bodies'}.`
        : `openEMS is not available on this machine (${this.openems.message ?? 'unknown state'}), so there are no signal-integrity tools; skip field simulation and say so, and never estimate an impedance or an S-parameter in its place.`
    const runtime = [
      '',
      '## This machine',
      '',
      `- Workspace root: \`${this.settings.workspace}\``,
      `- KiCAD projects go in: \`${join(this.settings.workspace, 'kicad', 'output')}\``,
      `- Files the user provides for KiCAD are in: \`${join(this.settings.workspace, 'kicad', 'input')}\``,
      `- ${kicad}`,
      `- FreeCAD models and results go in: \`${join(this.settings.workspace, 'freecad', 'output')}\``,
      `- Files handed to FreeCAD (the board STEP, enclosure models) go in: \`${join(this.settings.workspace, 'freecad', 'input')}\``,
      `- ${freecad}`,
      `- ngspice runs and raw files go in: \`${join(this.settings.workspace, 'ngspice', 'output')}\``,
      `- Netlists and models the user provides for ngspice are in: \`${join(this.settings.workspace, 'ngspice', 'input')}\``,
      `- ${ngspice}`,
      `- Elmer thermal runs and their reports go in: \`${join(this.settings.workspace, 'elmer', 'output')}\``,
      `- Boards and enclosure notes the user hands to Elmer are in: \`${join(this.settings.workspace, 'elmer', 'input')}\``,
      `- ${elmer}`,
      `- openEMS runs and their reports go in: \`${join(this.settings.workspace, 'openems', 'output')}\``,
      `- Boards the user hands to openEMS are in: \`${join(this.settings.workspace, 'openems', 'input')}\``,
      `- ${openems}`,
      `- Platform: ${process.platform}. Use absolute paths in tool calls.`,
      '- The KiCAD tools, the FreeCAD tools, the ngspice tools, the Elmer tools, the openEMS tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.',
      '',
    ].join('\n')
    return base.trimEnd() + '\n' + runtime
  }

  /* ---------------- conversations ---------------- */

  private async newConversation(): Promise<ConversationRecord> {
    await this.backend?.close()
    this.backend = null
    this.current = this.conversations.create(this.settings.provider, this.settings.model, this.settings.workspace)
    this.send('conversations:changed', this.conversations.list())
    return this.current
  }

  private async openConversation(id: string): Promise<ConversationOpen> {
    const rec = this.conversations.get(id)
    if (!rec) throw new Error('That conversation no longer exists.')
    if (this.backend?.isBusy) throw new Error('A run is in progress. Stop it before switching conversations.')
    await this.backend?.close()
    this.backend = null
    this.current = rec
    // The conversation remembers its provider and model; the settings follow it.
    if (rec.provider !== this.settings.provider || rec.model !== this.settings.model) {
      this.settings.update({ provider: rec.provider, models: { ...this.settings.public().models, [rec.provider]: rec.model } })
      this.send('settings:changed', this.settings.public())
    }
    return { record: rec, events: this.conversations.readEvents(id) }
  }

  private async deleteConversation(id: string) {
    if (this.current?.id === id) {
      if (this.backend?.isBusy) throw new Error('Stop the run before deleting this conversation.')
      await this.backend?.close()
      this.backend = null
      this.current = null
    }
    this.conversations.remove(id)
    this.send('conversations:changed', this.conversations.list())
  }

  /* ---------------- workspace ---------------- */

  private tree(): TreeNode[] {
    const root = this.settings.workspace
    let count = 0
    const walk = (dir: string, depth: number): TreeNode[] => {
      if (depth > 8 || count > 3000) return []
      let entries: import('node:fs').Dirent[]
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return []
      }
      // Folders first. At the top level the tool folders come in plan order.
      const rank = (e: import('node:fs').Dirent) => {
        const i = depth === 0 ? (TOOL_FOLDERS as readonly string[]).indexOf(e.name) : -1
        return i === -1 ? TOOL_FOLDERS.length : i
      }
      entries.sort(
        (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || rank(a) - rank(b) || a.name.localeCompare(b.name),
      )
      const out: TreeNode[] = []
      for (const e of entries) {
        if (SKIP_DIRS.has(e.name)) continue
        count++
        const abs = join(dir, e.name)
        const rel = relative(root, abs).split(sep).join('/')
        if (e.isDirectory()) out.push({ name: e.name, path: rel, kind: 'dir', children: walk(abs, depth + 1) })
        else if (e.isFile()) {
          let size = 0
          try {
            size = statSync(abs).size
          } catch {
            /* vanished */
          }
          out.push({ name: e.name, path: rel, kind: 'file', size })
        }
      }
      return out
    }
    return walk(root, 0)
  }

  /** Resolve a workspace-relative path and refuse anything that escapes it. */
  /**
   * A renderer path is either workspace-relative, or `@experience/<tool>/<file>` for the
   * IDE's own experience repo (one folder per tool under the app's data folder). Both resolve
   * to one absolute path; anything that escapes its root is refused.
   */
  private inWorkspace(rel: string): string {
    if (rel.startsWith(EXPERIENCE_PREFIX)) {
      const [tool, ...rest] = rel.slice(EXPERIENCE_PREFIX.length).split('/')
      if (!(TOOL_FOLDERS as readonly string[]).includes(tool) || rest.length === 0) throw new Error('Path is outside the experience folder.')
      return experience.resolveFile(this.experienceRoot(), tool, rest.join('/')).abs
    }
    const root = resolve(this.settings.workspace)
    const abs = resolve(root, rel)
    const r = relative(root, abs)
    if (r.startsWith('..') || resolve(abs) !== abs) throw new Error('Path is outside the workspace.')
    return abs
  }

  /** The IDE's experience repo: `<userData>/experience/<tool>/`, outside any project. */
  private experienceRoot(): string {
    return join(this.settings.userData, 'experience')
  }

  /** The URL the renderer loads a workspace file from. */
  private fileUrl(rel: string): string {
    return `${FILE_SCHEME}://workspace/${rel.split('/').map(encodeURIComponent).join('/')}`
  }

  /**
   * Serve one workspace file to the renderer over the IDE's own protocol.
   * Only paths inside the workspace resolve; everything else is a 404.
   */
  serveFile(request: Request): Response {
    let rel: string
    try {
      const u = new URL(request.url)
      if (u.host !== 'workspace') return new Response('not found', { status: 404 })
      rel = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
    } catch {
      return new Response('bad url', { status: 400 })
    }
    let abs: string
    try {
      abs = this.inWorkspace(rel)
    } catch {
      return new Response('forbidden', { status: 403 })
    }
    if (!existsSync(abs) || !statSync(abs).isFile()) return new Response('not found', { status: 404 })
    const size = statSync(abs).size
    const type = MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream'
    const body = Readable.toWeb(createReadStream(abs)) as ReadableStream
    return new Response(body, { status: 200, headers: { 'content-type': type, 'content-length': String(size), 'cache-control': 'no-store' } })
  }

  private readFile(rel: string): FilePreview {
    const abs = this.inWorkspace(rel)
    if (!existsSync(abs)) return { path: rel, size: 0, kind: 'missing' }
    const size = statSync(abs).size
    const ext = extname(rel).toLowerCase()
    if (IMAGE_EXT[ext]) return { path: rel, size, kind: 'image', url: this.fileUrl(rel) }
    if (ext === '.pdf') return { path: rel, size, kind: 'pdf', url: this.fileUrl(rel) }
    if (ext === '.glb' || ext === '.gltf') return { path: rel, size, kind: 'model3d', url: this.fileUrl(rel) }
    if (ext === '.raw') {
      // An ngspice raw file (phase 3): parsed here with the server's own reader, thinned for the view.
      try {
        return { path: rel, size, kind: 'waveform', data: ngraw.waveformData(ngraw.parseRaw(readFileSync(abs))) }
      } catch (err) {
        return { path: rel, size, kind: 'waveform_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.thermal\.json$/i.test(rel)) {
      // A thermal report from the Elmer server (phase 4): the whole report, rasters included, for the heat map.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as ThermalReport
        if (!report.rasters?.top || !report.result) throw new Error('the file has no rasters or result, so it is not a thermal report')
        return { path: rel, size, kind: 'thermal', report }
      } catch (err) {
        return { path: rel, size, kind: 'thermal_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.thermal3d\.json$/i.test(rel)) {
      // A detailed 3D thermal report (phase 4′): the numbers here, the coloured surface as the GLB beside it.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as Thermal3dReport
        if (report.kind !== 'thermal3d' || !report.result || !Array.isArray(report.bodies)) throw new Error('the file has no bodies or result, so it is not a detailed thermal report')
        const glbRel = rel.replace(/\.thermal3d\.json$/i, '.thermal3d.glb')
        const glbAbs = this.inWorkspace(glbRel)
        const insideRel = rel.replace(/\.thermal3d\.json$/i, '.thermal3d.inside.glb')
        const insideAbs = this.inWorkspace(insideRel)
        return { path: rel, size, kind: 'thermal3d', report, glbUrl: glbAbs && existsSync(glbAbs) ? this.fileUrl(glbRel) : null, glbInsideUrl: insideAbs && existsSync(insideAbs) ? this.fileUrl(insideRel) : null }
      } catch (err) {
        return { path: rel, size, kind: 'thermal_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.structural\.json$/i.test(rel)) {
      // A structural report (phase 4′′a): the numbers here, the field model as the GLB beside it.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as StructuralReport
        if (report.kind !== 'structural' || !report.result || !Array.isArray(report.bodies) || !report.view) throw new Error('the file has no bodies, result or view, so it is not a structural report')
        const glbRel = rel.replace(/\.structural\.json$/i, '.structural.glb')
        const glbAbs = this.inWorkspace(glbRel)
        return { path: rel, size, kind: 'structural', report, glbUrl: glbAbs && existsSync(glbAbs) ? this.fileUrl(glbRel) : null }
      } catch (err) {
        return { path: rel, size, kind: 'thermal_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.flow\.json$/i.test(rel)) {
      // A flow report (phase 4′′b): the numbers here, the field model as the GLB beside it.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as FlowReport
        if (report.kind !== 'flow' || !report.result || !Array.isArray(report.faces) || !report.view) throw new Error('the file has no faces, result or view, so it is not a flow report')
        const glbRel = rel.replace(/\.flow\.json$/i, '.flow.glb')
        const glbAbs = this.inWorkspace(glbRel)
        return { path: rel, size, kind: 'flow', report, glbUrl: glbAbs && existsSync(glbAbs) ? this.fileUrl(glbRel) : null }
      } catch (err) {
        return { path: rel, size, kind: 'thermal_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.coupled\.json$/i.test(rel)) {
      // A fluid-structure report (phase 4′′c): the numbers and the history here, the field model as the GLB beside it.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as CoupledReport
        if (report.kind !== 'coupled' || !report.result || !Array.isArray(report.bodies) || !report.view) throw new Error('the file has no bodies, result or view, so it is not a fluid-structure report')
        const glbRel = rel.replace(/\.coupled\.json$/i, '.coupled.glb')
        const glbAbs = this.inWorkspace(glbRel)
        return { path: rel, size, kind: 'coupled', report, glbUrl: glbAbs && existsSync(glbAbs) ? this.fileUrl(glbRel) : null }
      } catch (err) {
        return { path: rel, size, kind: 'thermal_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.raw\.json$/i.test(rel)) {
      // A raw Elmer run's report (phase 4′′d): the saved columns and fields, the model beside it when a field was written.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as RawReport
        if (report.kind !== 'raw' || !report.scalars || !Array.isArray(report.fields)) throw new Error('the file has no scalars or fields, so it is not a raw Elmer report')
        const glbRel = rel.replace(/\.raw\.json$/i, '.raw.glb')
        const glbAbs = this.inWorkspace(glbRel)
        return { path: rel, size, kind: 'raw', report, glbUrl: glbAbs && existsSync(glbAbs) ? this.fileUrl(glbRel) : null }
      } catch (err) {
        return { path: rel, size, kind: 'thermal_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.sparams\.json$/i.test(rel)) {
      // An S-parameter report from the openEMS server (phase 5): the whole report, curves included, for the plots.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as SparamReport
        if (!report.s || !report.key || !report.ports) throw new Error('the file has no S-parameters, so it is not an openEMS report')
        return { path: rel, size, kind: 'sparams', report }
      } catch (err) {
        return { path: rel, size, kind: 'sparams_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (/\.field\.json$/i.test(rel)) {
      // A general field run's report (phase 4′′′): the whole report for the plots, with its models beside it.
      try {
        const report = JSON.parse(readFileSync(abs, 'utf8')) as FieldReport
        if (report.kind !== 'field' || !report.ports || !report.convergence) throw new Error('the file is not a field-run report')
        const urlFor = (suffix: string) => {
          const r = rel.replace(/\.field\.json$/i, suffix)
          const a = this.inWorkspace(r)
          return a && existsSync(a) ? this.fileUrl(r) : null
        }
        return { path: rel, size, kind: 'field', report, glbUrl: urlFor('.field.glb'), patternGlbUrl: urlFor('.pattern.glb'), previewGlbUrl: urlFor('.preview.glb') }
      } catch (err) {
        return { path: rel, size, kind: 'sparams_error', error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (ext === '.step' || ext === '.stp') {
      const board = this.boardBeside(rel)
      // A tab opened at startup can ask before the FreeCAD probe has finished; the converter then
      // waits for it and reports plainly if FreeCAD turns out to be missing.
      const freecadPossible = this.freecad.state === 'ready' || this.freecad.state === 'probing' || this.freecad.state === 'preparing'
      const converter = board ? 'kicad-cli' : freecadPossible ? 'freecad' : null
      return { path: rel, size, kind: 'cad', url: this.fileUrl(rel), board, converter }
    }
    const buf = readFileSync(abs)
    const sample = buf.subarray(0, Math.min(buf.length, 8000))
    if (sample.includes(0)) return { path: rel, size, kind: 'binary' }
    const truncated = buf.length > TEXT_CAP
    return { path: rel, size, kind: 'text', text: buf.subarray(0, TEXT_CAP).toString('utf8'), truncated }
  }

  /** The KiCAD board a STEP file was most likely exported from: same name first, else the only board in the folder. */
  private boardBeside(rel: string): string | null {
    const abs = this.inWorkspace(rel)
    const dir = dirname(abs)
    const stem = basename(abs).replace(/\.(step|stp)$/i, '')
    let boards: string[]
    try {
      boards = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.kicad_pcb'))
    } catch {
      return null
    }
    const pick = boards.find((f) => f.slice(0, -'.kicad_pcb'.length) === stem) ?? (boards.length === 1 ? boards[0] : null)
    if (!pick) return null
    return relative(this.settings.workspace, join(dir, pick)).split(sep).join('/')
  }

  /**
   * Export the board beside a STEP file to GLB, into the IDE's scratch folder
   * in the workspace, keyed by the board's path and modification time so an
   * unchanged board is converted once.
   */
  private async convertStep(rel: string): Promise<StepConversion> {
    const board = this.boardBeside(rel)
    if (!board) return this.convertStepWithFreecad(rel)
    // A tab opened at startup can ask before the probe has finished.
    if (this.kicadRefresh) await this.kicadRefresh
    if (!this.install?.cliPath) throw new Error('KiCAD is not ready, so kicad-cli cannot export the board.')
    const boardAbs = this.inWorkspace(board)
    const key = createHash('sha1').update(boardAbs).update(String(statSync(boardAbs).mtimeMs)).digest('hex').slice(0, 16)
    const outDir = join(this.settings.workspace, PALLAS_DIR, 'converted')
    mkdirSync(outDir, { recursive: true })
    const glbAbs = join(outDir, `${basename(board, '.kicad_pcb')}-${key}.glb`)
    const glbRel = relative(this.settings.workspace, glbAbs).split(sep).join('/')
    if (existsSync(glbAbs) && statSync(glbAbs).size > 0) return { glb: glbRel, url: this.fileUrl(glbRel), board, converter: 'kicad-cli', cached: true }
    const args = ['pcb', 'export', 'glb', '--force', '--subst-models', '--include-tracks', '--include-pads', '--include-zones', '--include-silkscreen', '--include-soldermask', '-o', glbAbs, boardAbs]
    try {
      await execFileAsync(this.install.cliPath, args, { timeout: 5 * 60 * 1000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
    } catch (err) {
      const e = err as NodeJS.ErrnoException & { stderr?: string }
      throw new Error(`kicad-cli could not export the board: ${(e.stderr || e.message).split(/\r?\n/).filter(Boolean).pop() ?? 'unknown error'}`)
    }
    if (!existsSync(glbAbs)) throw new Error('kicad-cli finished but wrote no GLB file.')
    this.send('mcp:log', `converted ${board} to ${glbRel} for the STEP tab`)
    return { glb: glbRel, url: this.fileUrl(glbRel), board, converter: 'kicad-cli', cached: false }
  }

  /**
   * A STEP with no board beside it (an enclosure, a bought part): FreeCADCmd
   * reads it, tessellates it and writes a GLB (phase 2, step 5). Cached by
   * the file's path and modification time.
   */
  private async convertStepWithFreecad(rel: string): Promise<StepConversion> {
    if (this.freecadRefresh) await this.freecadRefresh
    const cmd = this.freecad.state === 'ready' ? this.freecadInstall?.cmdPath : null
    if (!cmd) throw new Error('No KiCAD board sits beside this STEP file, and FreeCAD is not ready to convert it. Open the FreeCAD tab to install it.')
    const srcAbs = this.inWorkspace(rel)
    const key = createHash('sha1').update(srcAbs).update(String(statSync(srcAbs).mtimeMs)).digest('hex').slice(0, 16)
    const outDir = join(this.settings.workspace, PALLAS_DIR, 'converted')
    mkdirSync(outDir, { recursive: true })
    const glbAbs = join(outDir, `${basename(rel).replace(/\.[^.]+$/, '')}-${key}.glb`)
    const glbRel = relative(this.settings.workspace, glbAbs).split(sep).join('/')
    if (existsSync(glbAbs) && statSync(glbAbs).size > 0) return { glb: glbRel, url: this.fileUrl(glbRel), board: null, converter: 'freecad', cached: true }
    const specFile = join(outDir, `${key}.spec.json`)
    writeFileSync(specFile, JSON.stringify({ input: srcAbs, output: glbAbs, deflection: 0.1 }))
    const script = join(this.resources, 'mcp-servers', 'pallas', 'freecad', 'step_to_glb.py').replace(/\\/g, '/')
    const result = await new Promise<{ success?: boolean; error?: string }>((resolveRun, reject) => {
      // stdin closed on purpose: FreeCADCmd waits on an inherited pipe otherwise (measured 2026-10-08).
      const child = spawn(cmd, ['-c', `exec(open(${JSON.stringify(script)}, encoding='utf-8').read())`], {
        env: { ...process.env, PALLAS_SPEC: specFile, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...freecadProfileEnv(freecadProfileDir(this.settings.userData)) },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      const timer = setTimeout(() => child.kill(), 5 * 60 * 1000)
      child.stdout.on('data', (d) => (out += d.toString('utf8')))
      child.stderr.on('data', (d) => (out += d.toString('utf8')))
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(new Error(`FreeCADCmd could not be started: ${err.message}`))
      })
      child.on('close', () => {
        clearTimeout(timer)
        const line = out.split(/\r?\n/).find((l) => l.startsWith('PALLAS_RESULT '))
        if (!line) return reject(new Error(`FreeCADCmd printed no result: ${out.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ')}`))
        try {
          resolveRun(JSON.parse(line.slice('PALLAS_RESULT '.length)) as { success?: boolean; error?: string })
        } catch {
          reject(new Error('FreeCADCmd printed an unreadable result.'))
        }
      })
    })
    rmSync(specFile, { force: true })
    if (!result.success) throw new Error(`FreeCAD could not convert the file: ${result.error ?? 'unknown error'}`)
    if (!existsSync(glbAbs)) throw new Error('FreeCAD finished but wrote no GLB file.')
    this.send('mcp:log', `converted ${rel} to ${glbRel} with FreeCAD for the STEP tab`)
    return { glb: glbRel, url: this.fileUrl(glbRel), board: null, converter: 'freecad', cached: false }
  }

  /* ---------------- per-tool experience folder ---------------- */

  /** Make the tool's folder if missing, folding a phase 1 `<workspace>/<tool>/NOTES.md` into its rules once. */
  private ensureExperience(tool: string): string {
    if (!(TOOL_FOLDERS as readonly string[]).includes(tool)) throw new Error('Unknown tool.')
    return experience.ensureExperience(this.experienceRoot(), tool, join(this.settings.workspace, tool, 'NOTES.md'))
  }

  private experienceSummary(tool: string): ExperienceSummary {
    this.ensureExperience(tool)
    return experience.summary(this.experienceRoot(), tool)
  }

  /** A kept lesson becomes one new numbered rule in the tool's PITFALLS.md. */
  private addRules(tool: string, lines: string[]): ExperienceSummary {
    this.ensureExperience(tool)
    const clean = lines.map((l) => l.trim()).filter(Boolean)
    if (clean.length) experience.addRules(this.experienceRoot(), tool, clean.map((rule) => ({ evidence: 'Kept by the person from the lessons the agent proposed at the end of a run.', rule })))
    return this.experienceSummary(tool)
  }

  /* ---------------- workspace watcher ---------------- */

  /** Tell the window when files change on disk, debounced, so the explorer and open tabs follow the run. */
  private watchWorkspace() {
    this.watcher?.close()
    this.watcher = null
    try {
      this.watcher = watch(this.settings.workspace, { recursive: true }, (_event, file) => {
        const name = typeof file === 'string' ? file : ''
        if (name.split(/[\\/]/).some((part) => SKIP_DIRS.has(part))) return
        if (this.watchTimer) clearTimeout(this.watchTimer)
        this.watchTimer = setTimeout(() => this.send('workspace:changed', null), 400)
      })
      this.watcher.on('error', () => undefined)
    } catch {
      /* no watcher: the explorer still refreshes after each tool result */
    }
  }

  /* ---------------- IPC ---------------- */

  private registerIpc() {
    ipcMain.handle('app:info', (): AppInfo => ({
      platform: process.platform,
      electron: process.versions.electron,
      node: process.versions.node,
      ideRoot: this.ideRoot,
      build: BUILD_TAG,
      version: app.getVersion(),
      systemPromptPath: this.systemPromptPath,
      serverEntry: this.mcp.getStatus().serverPath,
      vendorHome: { anthropic: this.settings.vendorHome('anthropic'), openai: this.settings.vendorHome('openai') },
    }))

    ipcMain.handle('settings:get', () => this.settings.public())
    ipcMain.handle('settings:update', async (_e, patch: SettingsPatch) => {
      const before = this.settings.public()
      const after = this.settings.update(patch)
      const providerChanged = after.provider !== before.provider
      const modelChanged = after.models[after.provider] !== before.models[before.provider]
      if ((providerChanged || modelChanged) && this.backend) {
        if (this.backend.isBusy) {
          // Undo: the run owns the harness until it ends.
          this.settings.update({ provider: before.provider, models: before.models })
          throw new Error('A run is in progress. Stop it before changing the provider or model.')
        }
        await this.backend.close()
        this.backend = null
        this.current = null
        this.send('agent:event', { type: 'log', line: 'Provider or model changed. The next message starts a new conversation.' } satisfies AgentEvent)
      }
      return this.settings.public()
    })
    ipcMain.handle('settings:setKey', (_e, provider: ProviderId, key: string) => this.settings.setKey(provider, key))
    ipcMain.handle('settings:clearKey', (_e, provider: ProviderId) => this.settings.clearKey(provider))
    ipcMain.handle('settings:chooseWorkspace', async () => {
      const r = await dialog.showOpenDialog({
        title: 'Choose the workspace folder',
        defaultPath: this.settings.workspace,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (r.canceled || !r.filePaths[0]) return null
      const s = this.settings.update({ workspace: r.filePaths[0] })
      this.watchWorkspace()
      return s
    })
    ipcMain.handle('auth:signIn', (_e, provider: ProviderId) => this.signIn(provider))
    ipcMain.handle('auth:submitCode', (_e, provider: ProviderId, code: string) => {
      const flow = this.signIns.get(provider)
      if (!flow || flow.isFinished) throw new Error('No sign-in is waiting for a code. Start the sign-in again.')
      flow.submitCode(code)
    })
    ipcMain.handle('auth:cancel', (_e, provider: ProviderId) => this.signIns.get(provider)?.cancel())
    ipcMain.handle('auth:signOut', async (_e, provider: ProviderId) => {
      this.signIns.get(provider)?.cancel()
      if (this.backend?.provider === provider) {
        if (this.backend.isBusy) throw new Error('Stop the run before signing out.')
        await this.backend.close()
        this.backend = null
        this.current = null
      }
      signOut(provider, this.settings.vendorHome(provider))
      return this.settings.public()
    })

    ipcMain.handle('kicad:status', () => this.kicad)
    ipcMain.handle('kicad:detect', () => this.refreshKicad())
    ipcMain.handle('kicad:install', (_e, mode: InstallMode) => this.installKicad(mode))
    ipcMain.handle('kicad:cancelInstall', () => this.cancelInstall())

    ipcMain.handle('freecad:status', () => this.freecad)
    ipcMain.handle('freecad:detect', () => this.refreshFreecad())
    ipcMain.handle('freecad:install', (_e, mode: InstallMode) => this.installFreecad(mode))
    ipcMain.handle('freecad:cancelInstall', () => this.cancelFreecadInstall())
    ipcMain.handle('freecad:processStatus', () => this.freecadProc.getStatus())
    ipcMain.handle('freecad:startWindow', () => this.startFreecadWindow())
    ipcMain.handle('freecad:stopWindow', () => this.stopFreecadWindow())
    ipcMain.handle('freecad-mcp:status', () => this.freecadMcp.getStatus())
    ipcMain.handle('freecad-mcp:start', () => this.startFreecadMcp())
    ipcMain.handle('freecad-mcp:stop', async () => {
      await this.freecadMcp.close()
      return this.freecadMcp.getStatus()
    })

    ipcMain.handle('ngspice:status', () => this.ngspice)
    ipcMain.handle('ngspice:detect', () => this.refreshNgspice())
    ipcMain.handle('ngspice:install', () => this.installNgspice())
    ipcMain.handle('ngspice:cancelInstall', () => this.cancelNgspiceInstall())
    ipcMain.handle('ngspice-mcp:status', () => this.ngspiceMcp.getStatus())
    ipcMain.handle('ngspice-mcp:start', () => this.startNgspiceMcp())
    ipcMain.handle('ngspice-mcp:stop', async () => {
      await this.ngspiceMcp.close()
      return this.ngspiceMcp.getStatus()
    })

    ipcMain.handle('elmer:status', () => this.elmer)
    ipcMain.handle('elmer:detect', () => this.refreshElmer())
    ipcMain.handle('elmer:install', () => this.installElmer())
    ipcMain.handle('elmer:cancelInstall', () => this.cancelElmerInstall())
    ipcMain.handle('elmer-mcp:status', () => this.elmerMcp.getStatus())
    ipcMain.handle('elmer-mcp:start', () => this.startElmerMcp())
    ipcMain.handle('elmer-mcp:stop', async () => {
      await this.elmerMcp.close()
      return this.elmerMcp.getStatus()
    })

    ipcMain.handle('openems:status', () => this.openems)
    ipcMain.handle('openems:detect', () => this.refreshOpenems())
    ipcMain.handle('openems:install', () => this.installOpenems())
    ipcMain.handle('openems:cancelInstall', () => this.cancelOpenemsInstall())
    ipcMain.handle('openems-mcp:status', () => this.openemsMcp.getStatus())
    ipcMain.handle('openems-mcp:start', () => this.startOpenemsMcp())
    ipcMain.handle('openems-mcp:stop', async () => {
      await this.openemsMcp.close()
      return this.openemsMcp.getStatus()
    })

    ipcMain.handle('mcp:status', () => this.mcp.getStatus())
    ipcMain.handle('mcp:start', () => this.startMcp())
    ipcMain.handle('mcp:stop', async () => {
      await this.mcp.close()
      return this.mcp.getStatus()
    })

    ipcMain.handle('workspace:tree', () => this.tree())
    ipcMain.handle('workspace:readFile', (_e, rel: string) => this.readFile(rel))
    ipcMain.handle('workspace:openExternal', async (_e, rel: string) => {
      const err = await shell.openPath(this.inWorkspace(rel))
      if (err) throw new Error(err)
    })
    ipcMain.handle('workspace:reveal', async () => {
      await shell.openPath(this.settings.workspace)
    })
    ipcMain.handle('workspace:convertStep', (_e, rel: string) => this.convertStep(rel))

    ipcMain.handle('experience:summary', (_e, tool: string) => this.experienceSummary(tool))
    ipcMain.handle('experience:addRules', (_e, tool: string, lines: string[]) => this.addRules(tool, lines))
    ipcMain.handle('experience:reveal', async (_e, tool: string) => {
      await shell.openPath(this.ensureExperience(tool))
    })

    ipcMain.handle('conversations:list', () => this.conversations.list())
    ipcMain.handle('conversations:current', () => this.current)
    ipcMain.handle('conversations:new', () => this.newConversation())
    ipcMain.handle('conversations:open', (_e, id: string) => this.openConversation(id))
    ipcMain.handle('conversations:delete', (_e, id: string) => this.deleteConversation(id))

    ipcMain.handle('agent:send', async (_e, text: string) => {
      if (this.backend?.isBusy) throw new Error('A run is already in progress. Stop it first.')
      // The harness is started here so a missing key or KiCAD surfaces as the invoke's error.
      await this.ensureBackend()
      // Not awaited: the reply streams back as events; the invoke returns at once.
      void this.sendMessage(text)
    })
    ipcMain.handle('agent:stop', () => this.backend?.stop())
    ipcMain.handle('agent:approve', (_e, callId: string, allow: boolean) => {
      this.approvals.get(callId)?.(allow)
    })
  }
}
