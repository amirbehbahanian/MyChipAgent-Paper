/**
 * The one readiness state for a tool, shared with the renderer. Phase 1 fills
 * it for KiCAD; phase 2 adds FreeCAD in the same shape.
 */
import type { InstallMode, InstallProgress } from './common'
import type { FreecadInstall } from './freecad'
import type { FreecadPythonCheck } from './freecad-python'
import type { KicadInstall } from './kicad'
import type { PythonCheck } from './kicad-python'
import type { NgspiceInstall } from './ngspice'
import type { ElmerInstall } from './elmer'
import type { OpenemsInstall } from './openems'

export type ToolState =
  /** The probe has not finished yet. */
  | 'probing'
  /** The tool is not on this machine. */
  | 'missing'
  /** The tool is present but outside the supported line. */
  | 'wrong_version'
  /** The IDE is downloading or running the installer. */
  | 'installing'
  /** The tool is present; the server's Python packages are being installed. */
  | 'preparing'
  /** The tool, its Python packages and the server bundle are all in place. */
  | 'ready'
  /** Something failed; `message` says what. */
  | 'error'

export type KicadState = ToolState

export interface KicadStatus {
  state: KicadState
  install: KicadInstall | null
  /** The install step in progress, while `state` is `installing`. */
  progress: InstallProgress | null
  python: PythonCheck | null
  /** Why the tool is not ready, in one sentence; null when `ready`. */
  message: string | null
  /** The IDE's copy of the MCP server exists on disk. */
  serverBundled: boolean
  serverEntry: string
}

export type FreecadState = ToolState

export interface FreecadStatus {
  state: FreecadState
  install: FreecadInstall | null
  progress: InstallProgress | null
  python: FreecadPythonCheck | null
  message: string | null
  /** The IDE's copy of the vendor server (src/ and addon/) exists on disk. */
  serverBundled: boolean
  /** The vendor server's `src/` folder. */
  serverSrc: string
  /** The addon folder FreeCAD is pointed at. */
  addonDir: string
  /** FreeCAD's profile the IDE owns (settings, auto-start flag, logs). */
  profileDir: string
}

export type NgspiceState = ToolState

/** ngspice (phase 3): the same readiness shape, without a Python step (the IDE's own server runs in Node). */
export interface NgspiceStatus {
  state: NgspiceState
  install: NgspiceInstall | null
  progress: InstallProgress | null
  message: string | null
  /** The IDE's own ngspice server (server.mjs) exists on disk. */
  serverBundled: boolean
  serverEntry: string
}

export type ElmerState = ToolState

/** Elmer FEM (phase 4): the same readiness shape as ngspice; the server is the IDE's own, in Node. Gmsh is part of the install. */
export interface ElmerStatus {
  state: ElmerState
  install: ElmerInstall | null
  progress: InstallProgress | null
  message: string | null
  /** The IDE's own Elmer server (server.mjs and its template) exists on disk. */
  serverBundled: boolean
  serverEntry: string
}

export type { InstallMode, InstallProgress }

export type OpenemsState = ToolState

/**
 * openEMS (phase 5): the same readiness shape; the install is the solver, the
 * IDE's own Python and the packages in it (the openEMS wheels and gerber2ems),
 * so `preparing` is a real state here. The server is the IDE's own, in Node.
 */
export interface OpenemsStatus {
  state: OpenemsState
  install: OpenemsInstall | null
  progress: InstallProgress | null
  message: string | null
  /** The IDE's own openEMS server (server.mjs and its two scripts) exists on disk. */
  serverBundled: boolean
  serverEntry: string
}
