/**
 * The contract between the workbench (renderer) and the main process. The
 * preload script implements it over IPC; the renderer types `window.pallas`
 * with it. Only plain data crosses: no keys, no tokens, no handles.
 */
import type { ConversationRecord, ReplayItem } from '../../agent/conversations'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { ElmerStatus, FreecadStatus, InstallMode, KicadStatus, NgspiceStatus, OpenemsStatus } from '../../installers/types'
import type { FreecadProcessStatus } from '../../mcp-servers/freecad/process'
import type { McpStatus } from '../../mcp-servers/kicad/types'
import type { CoupledReport, FlowReport, RawReport, StructuralReport, Thermal3dReport, ThermalReport } from '../../mcp-servers/elmer/types'
import type { FieldReport, SparamReport } from '../../mcp-servers/openems/types'
import type { WaveformData } from '../../mcp-servers/ngspice/types'
import type { ExperienceSummary } from '../../mcp-servers/pallas/experience.mjs'
import type { PublicSettings, SettingsPatch } from '../../settings/types'

export interface AppInfo {
  platform: NodeJS.Platform
  electron: string
  node: string
  ideRoot: string
  /** dev (from the tree), research (both sign-ins) or public (Codex sign-in only). */
  build: 'dev' | 'research' | 'public'
  version: string
  systemPromptPath: string
  serverEntry: string
  vendorHome: Record<ProviderId, string>
}

export interface TreeNode {
  name: string
  /** Relative to the workspace, '/' separated. */
  path: string
  kind: 'dir' | 'file'
  size?: number
  children?: TreeNode[]
}

/**
 * What the editor shows for a workspace file. Bytes for images, PDFs and
 * meshes travel over the IDE's own `pallas-file://` protocol (workspace only),
 * never as data URLs.
 */
export type FilePreview =
  | { path: string; size: number; kind: 'missing' }
  | { path: string; size: number; kind: 'binary' }
  | { path: string; size: number; kind: 'text'; text: string; truncated: boolean }
  | { path: string; size: number; kind: 'image'; url: string }
  | { path: string; size: number; kind: 'pdf'; url: string }
  | { path: string; size: number; kind: 'model3d'; url: string }
  /**
   * A STEP file. `board` is the KiCAD board beside it, if any; `converter` says how the IDE
   * can show it: kicad-cli exports the board, FreeCAD (phase 2) converts the STEP itself,
   * null when neither is possible on this machine.
   */
  | { path: string; size: number; kind: 'cad'; url: string; board: string | null; converter: 'kicad-cli' | 'freecad' | null }
  /** An ngspice raw file (phase 3), parsed by the main process and thinned for display. */
  | { path: string; size: number; kind: 'waveform'; data: WaveformData }
  /** A raw file that could not be read; `error` says why. */
  | { path: string; size: number; kind: 'waveform_error'; error: string }
  /** A thermal report from the Elmer server (phase 4), `<name>.thermal.json`, shown as a heat map of both faces. */
  | { path: string; size: number; kind: 'thermal'; report: ThermalReport }
  | { path: string; size: number; kind: 'thermal_error'; error: string }
  /** A detailed 3D thermal report (phase 4′), `<name>.thermal3d.json`, shown as a coloured surface model with the numbers beside it. */
  | { path: string; size: number; kind: 'thermal3d'; report: Thermal3dReport; glbUrl: string | null; glbInsideUrl: string | null }
  /** A structural report (phase 4′′a), `<name>.structural.json`, shown as a field model (colour by field, deformed, modes animated) with the numbers beside it. */
  | { path: string; size: number; kind: 'structural'; report: StructuralReport; glbUrl: string | null }
  /** A flow report (phase 4′′b), `<name>.flow.json`, shown as a field model with the openings, walls and samples beside it. */
  | { path: string; size: number; kind: 'flow'; report: FlowReport; glbUrl: string | null }
  /** A fluid-structure report (phase 4′′c), `<name>.coupled.json`, shown as a field model (deformed by the displacement) with the history beside it. */
  | { path: string; size: number; kind: 'coupled'; report: CoupledReport; glbUrl: string | null }
  /** A raw Elmer run's report (phase 4′′d), `<name>.raw.json`: the saved columns and fields beside the model. */
  | { path: string; size: number; kind: 'raw'; report: RawReport; glbUrl: string | null }
  /** An S-parameter report from the openEMS server (phase 5), `<name>.sparams.json`, shown as plots. */
  | { path: string; size: number; kind: 'sparams'; report: SparamReport }
  | { path: string; size: number; kind: 'sparams_error'; error: string }
  /** A general field run's report (phase 4′′′), `<name>.field.json`: S-parameters, the far field, the probes, the absorption and the field model (with the pattern as a second model). */
  | { path: string; size: number; kind: 'field'; report: FieldReport; glbUrl: string | null; patternGlbUrl: string | null; previewGlbUrl: string | null }

/** A STEP file turned into a GLB so its tab has something to show. */
export interface StepConversion {
  /** Workspace-relative path of the GLB. */
  glb: string
  url: string
  /** The KiCAD board it was made from, or null when the STEP itself was converted by FreeCAD. */
  board: string | null
  converter: 'kicad-cli' | 'freecad'
  cached: boolean
}

/** The tool's experience folder (`<tool>/experience/`): its files and counts, for the tool tab. */
export type { ExperienceSummary } from '../../mcp-servers/pallas/experience.mjs'

export interface ConversationOpen {
  record: ConversationRecord
  /** Everything needed to redraw the conversation, oldest first. */
  events: ReplayItem[]
}

export interface SignInStart {
  message: string
  /** The sign-in page, in case the browser did not open on its own. */
  url: string | null
  /** True when the browser shows a code the person must paste back (Claude). */
  expectsCode: boolean
}

export interface SignInUpdate {
  provider: ProviderId
  state: 'waiting' | 'done' | 'failed'
  message: string
  url: string | null
}

export interface PallasApi {
  app: {
    info(): Promise<AppInfo>
  }
  settings: {
    get(): Promise<PublicSettings>
    update(patch: SettingsPatch): Promise<PublicSettings>
    setKey(provider: ProviderId, key: string): Promise<PublicSettings>
    clearKey(provider: ProviderId): Promise<PublicSettings>
    signIn(provider: ProviderId): Promise<SignInStart>
    submitCode(provider: ProviderId, code: string): Promise<void>
    cancelSignIn(provider: ProviderId): Promise<void>
    signOut(provider: ProviderId): Promise<PublicSettings>
    onSignIn(cb: (u: SignInUpdate) => void): () => void
    chooseWorkspace(): Promise<PublicSettings | null>
    onChanged(cb: (s: PublicSettings) => void): () => void
  }
  kicad: {
    /** The current readiness state, without probing again. */
    status(): Promise<KicadStatus>
    /** Probe again (and prepare the Python packages if KiCAD is present). */
    detect(): Promise<KicadStatus>
    /** Download and run KiCAD's own installer; progress arrives through onStatus. */
    install(mode: InstallMode): Promise<KicadStatus>
    cancelInstall(): Promise<void>
    onStatus(cb: (s: KicadStatus) => void): () => void
  }
  mcp: {
    status(): Promise<McpStatus>
    start(): Promise<McpStatus>
    stop(): Promise<McpStatus>
    onStatus(cb: (s: McpStatus) => void): () => void
    onLog(cb: (line: string) => void): () => void
  }
  /** FreeCAD (phase 2): readiness, the vendor server's health check, and the window the IDE owns. */
  freecad: {
    status(): Promise<FreecadStatus>
    detect(): Promise<FreecadStatus>
    install(mode: InstallMode): Promise<FreecadStatus>
    cancelInstall(): Promise<void>
    onStatus(cb: (s: FreecadStatus) => void): () => void
    serverStatus(): Promise<McpStatus>
    serverStart(): Promise<McpStatus>
    serverStop(): Promise<McpStatus>
    onServerStatus(cb: (s: McpStatus) => void): () => void
    processStatus(): Promise<FreecadProcessStatus>
    startWindow(): Promise<FreecadProcessStatus>
    stopWindow(): Promise<FreecadProcessStatus>
    onProcess(cb: (s: FreecadProcessStatus) => void): () => void
  }
  /** ngspice (phase 3): readiness and the IDE's own server's health check. ngspice is optional. */
  ngspice: {
    status(): Promise<NgspiceStatus>
    detect(): Promise<NgspiceStatus>
    /** Download and unpack the official archive; progress arrives through onStatus. */
    install(): Promise<NgspiceStatus>
    cancelInstall(): Promise<void>
    onStatus(cb: (s: NgspiceStatus) => void): () => void
    serverStatus(): Promise<McpStatus>
    serverStart(): Promise<McpStatus>
    serverStop(): Promise<McpStatus>
    onServerStatus(cb: (s: McpStatus) => void): () => void
  }
  /** Elmer FEM (phase 4): readiness (Elmer and Gmsh together) and the IDE's own server's health check. Elmer is optional. */
  elmer: {
    status(): Promise<ElmerStatus>
    detect(): Promise<ElmerStatus>
    /** Download and unpack Elmer's official build, and Gmsh when none is present; progress arrives through onStatus. */
    install(): Promise<ElmerStatus>
    cancelInstall(): Promise<void>
    onStatus(cb: (s: ElmerStatus) => void): () => void
    serverStatus(): Promise<McpStatus>
    serverStart(): Promise<McpStatus>
    serverStop(): Promise<McpStatus>
    onServerStatus(cb: (s: McpStatus) => void): () => void
  }
  /** openEMS (phase 5): readiness (the solver, the IDE's Python and its packages together) and the IDE's own server's health check. openEMS is optional. */
  openems: {
    status(): Promise<OpenemsStatus>
    detect(): Promise<OpenemsStatus>
    /** Download and set up openEMS, the IDE's Python and the packages; progress arrives through onStatus. */
    install(): Promise<OpenemsStatus>
    cancelInstall(): Promise<void>
    onStatus(cb: (s: OpenemsStatus) => void): () => void
    serverStatus(): Promise<McpStatus>
    serverStart(): Promise<McpStatus>
    serverStop(): Promise<McpStatus>
    onServerStatus(cb: (s: McpStatus) => void): () => void
  }
  workspace: {
    tree(): Promise<TreeNode[]>
    readFile(path: string): Promise<FilePreview>
    openExternal(path: string): Promise<void>
    reveal(): Promise<void>
    /** Export the board beside a STEP file to GLB for display. */
    convertStep(path: string): Promise<StepConversion>
    /** Fires, debounced, when anything under the workspace changes on disk. */
    onChanged(cb: () => void): () => void
  }
  experience: {
    /** The tool's experience folder: files and counts. Makes the folder if it is missing. */
    summary(tool: string): Promise<ExperienceSummary>
    /** Kept lessons become new numbered rules in the tool's PITFALLS.md. */
    addRules(tool: string, lines: string[]): Promise<ExperienceSummary>
    /** Show the folder in the system file manager. */
    reveal(tool: string): Promise<void>
  }
  conversations: {
    list(): Promise<ConversationRecord[]>
    current(): Promise<ConversationRecord | null>
    create(): Promise<ConversationRecord>
    open(id: string): Promise<ConversationOpen>
    delete(id: string): Promise<void>
    onChanged(cb: (list: ConversationRecord[]) => void): () => void
  }
  agent: {
    send(text: string): Promise<void>
    stop(): Promise<void>
    approve(callId: string, allow: boolean): Promise<void>
    onEvent(cb: (ev: AgentEvent) => void): () => void
  }
}

declare global {
  interface Window {
    pallas: PallasApi
  }
}
