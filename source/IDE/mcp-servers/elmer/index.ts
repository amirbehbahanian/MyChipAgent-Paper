/**
 * Launch recipe and health check for the IDE's own Elmer FEM MCP server
 * (server.mjs beside this file, phase 4). The server runs under Electron as
 * Node from the IDE folder and spawns Gmsh, ElmerGrid and ElmerSolver itself
 * as separate processes; the recipe tells it where they, the workspace and
 * (when KiCAD is ready) KiCAD's Python are. Both vendor harnesses spawn the
 * same recipe beside the KiCAD, plan and ngspice servers; the Elmer tab's
 * health check uses it to list the tools.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { McpLaunchRecipe } from '../../agent/session'
import type { ElmerInstall } from '../../installers/elmer'
import type { KicadInstall } from '../../installers/kicad'
import { McpClient } from '../client'
import type { McpStatus } from '../kicad/types'

export const ELMER_SERVER_NAME = 'pallas_elmer' as const

/** The tools server.mjs registers; the window opens the report `elmer_thermal_run` names. */
export const THERMAL_RUN_TOOL = 'elmer_thermal_run'
/** Phase 4′: the detailed 3D run; the window opens its report as a coloured model. */
export const THERMAL_3D_TOOL = 'elmer_thermal_3d'
/** Phase 4′′a: the structural run; the window opens its report as a field model. */
export const STRUCTURAL_TOOL = 'elmer_structural_run'
/** Phase 4′′b: the flow run; the window opens its report as a field model. */
export const FLOW_TOOL = 'elmer_flow_run'
/** Phase 4′′d: the person's own Elmer input; the window opens its report as a field model. */
export const RAW_TOOL = 'elmer_raw_run'
/** Phase 4′′c: fluid-structure interaction; the window opens its report as a field model. */
export const COUPLED_TOOL = 'elmer_coupled_run'
export const ELMER_TOOLS = ['elmer_board_geometry', 'elmer_thermal_run', 'elmer_reference_check', 'elmer_thermal_3d', 'elmer_structural_run', 'elmer_flow_run', 'elmer_coupled_run', 'elmer_raw_run'] as const

/** `resources` is the IDE folder in development and the unpacked resources folder when packaged (installers/platform.ts). */
export function elmerServerEntry(resources: string): string {
  return join(resources, 'mcp-servers', 'elmer', 'server.mjs')
}

export function elmerServerBundled(resources: string): boolean {
  const dir = join(resources, 'mcp-servers', 'elmer')
  return ['server.mjs', 'thermal.mjs', 'thermal3d.mjs', 'structural.mjs', 'flow.mjs', 'coupled.mjs', 'raw.mjs', 'glb.mjs', 'solidgeo.mjs', 'geo.mjs', 'vtu.mjs', 'jinja.mjs', 'board_thermal.py', 'enclosure_measure.py', join('templates', 'thermal.sif.jinja'), join('templates', 'thermal3d.sif.jinja'), join('templates', 'structural.sif.jinja'), join('templates', 'shell.sif.jinja'), join('templates', 'plate.sif.jinja'), join('templates', 'beam.sif.jinja'), join('templates', 'flow.sif.jinja'), join('templates', 'coupled.sif.jinja')].every((f) => existsSync(join(dir, f)))
}

/** One sentence for a missing server, for the Elmer tab. */
export function missingElmerServerMessage(resources: string): string {
  return `The IDE's Elmer server is missing (expected ${elmerServerEntry(resources)} with its template, board script and enclosure script). Reinstall the IDE.`
}

export interface ElmerRecipeOptions {
  ideRoot: string
  nodeCommand: string
  nodeIsElectron: boolean
  workspace: string
  install: ElmerInstall
  /** KiCAD's bundled Python (the only one that imports pcbnew), for the board-geometry tool; absent when KiCAD is not ready. */
  kicad?: Pick<KicadInstall, 'pythonExe' | 'sitePackages'> | null
  /** FreeCADCmd and the IDE's FreeCAD profile (phase 6): the thermal run measures the enclosure file FreeCAD saved; absent when FreeCAD is not ready, and then an enclosure must be given as numbers. */
  freecad?: { cmdPath: string; profileEnv: Record<string, string> } | null
}

export function elmerLaunchRecipe(opts: ElmerRecipeOptions): McpLaunchRecipe {
  if (!opts.install.solverPath || !opts.install.gridPath || !opts.install.home) throw new Error('Elmer was found without its solver or ElmerGrid, so the thermal tools cannot run.')
  if (!opts.install.gmsh.exePath) throw new Error('Gmsh, the mesher, was not found, so the thermal tools cannot run.')
  const env: Record<string, string> = {
    ...getDefaultEnvironment(),
    NODE_ENV: 'production',
    PALLAS_ELMER_SOLVER: opts.install.solverPath,
    PALLAS_ELMER_GRID: opts.install.gridPath,
    PALLAS_ELMER_HOME: opts.install.home,
    PALLAS_GMSH_EXE: opts.install.gmsh.exePath,
    PALLAS_WORKSPACE: opts.workspace,
  }
  if (opts.nodeIsElectron) env.ELECTRON_RUN_AS_NODE = '1'
  if (opts.kicad?.pythonExe) {
    env.PALLAS_KICAD_PYTHON = opts.kicad.pythonExe
    if (opts.kicad.sitePackages) env.PALLAS_KICAD_SITE = opts.kicad.sitePackages
  }
  if (opts.freecad?.cmdPath) {
    env.PALLAS_FREECAD_CMD = opts.freecad.cmdPath
    Object.assign(env, opts.freecad.profileEnv)
  }
  return { name: ELMER_SERVER_NAME, command: opts.nodeCommand, args: [elmerServerEntry(opts.ideRoot)], env, cwd: opts.ideRoot }
}

export interface ElmerMcpOptions {
  resources: string
  onLog: (line: string) => void
  onStatus: (status: McpStatus) => void
}

/** The Elmer tab's health-check client. */
export class ElmerMcp extends McpClient {
  private recipeOpts: ElmerRecipeOptions | null = null

  constructor(private readonly mcpOpts: ElmerMcpOptions) {
    super(
      {
        recipe: () => {
          if (!this.recipeOpts) throw new Error('Elmer is not ready.')
          return elmerLaunchRecipe(this.recipeOpts)
        },
        missing: () => (elmerServerBundled(mcpOpts.resources) ? null : missingElmerServerMessage(mcpOpts.resources)),
        onLog: mcpOpts.onLog,
        onStatus: mcpOpts.onStatus,
      },
      elmerServerEntry(mcpOpts.resources),
    )
  }

  /** The install and paths the probe found. Take effect on the next connect. */
  setRecipe(opts: ElmerRecipeOptions | null) {
    this.recipeOpts = opts
  }
}
