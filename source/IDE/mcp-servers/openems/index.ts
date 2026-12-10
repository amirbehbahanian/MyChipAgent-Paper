/**
 * Launch recipe and health check for the IDE's own openEMS MCP server
 * (server.mjs beside this file, phase 5). The server runs under Electron as
 * Node from the IDE folder and spawns KiCAD's Python, kicad-cli and the IDE's
 * own Python (the one with the openEMS modules and gerber2ems) itself as
 * separate processes; the recipe tells it where they and the workspace are.
 * Both vendor harnesses spawn the same recipe beside the KiCAD, plan,
 * ngspice and Elmer servers; the openEMS tab's health check uses it to list
 * the tools.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { McpLaunchRecipe } from '../../agent/session'
import type { KicadInstall } from '../../installers/kicad'
import type { OpenemsInstall } from '../../installers/openems'
import { McpClient } from '../client'
import type { McpStatus } from '../kicad/types'

export const OPENEMS_SERVER_NAME = 'pallas_openems' as const

/** The tools server.mjs registers; the window opens the report `openems_simulate` and `openems_field_run` name. */
export const SIMULATE_TOOL = 'openems_simulate'
export const FIELD_RUN_TOOL = 'openems_field_run'
export const OPENEMS_TOOLS = ['openems_board_ports', 'openems_simulate', 'openems_results', 'openems_geometry', 'openems_field_run', 'openems_field_results', 'openems_reference_check'] as const

/** `resources` is the IDE folder in development and the unpacked resources folder when packaged (installers/platform.ts). */
export function openemsServerEntry(resources: string): string {
  return join(resources, 'mcp-servers', 'openems', 'server.mjs')
}

export function openemsServerDir(resources: string): string {
  return join(resources, 'mcp-servers', 'openems')
}

export function openemsServerBundled(resources: string): boolean {
  const dir = openemsServerDir(resources)
  return ['server.mjs', 'pipeline.mjs', 'board_rf.py', 'run_ems.py', 'patch_gerber2ems.py', 'field.mjs', 'emgeo.mjs', 'materials.mjs', 'reference.mjs', 'field_run.py', 'geometry.py', 'results.py'].every((f) => existsSync(join(dir, f)))
}

/** One sentence for a missing server, for the openEMS tab. */
export function missingOpenemsServerMessage(resources: string): string {
  return `The IDE's openEMS server is missing (expected ${openemsServerEntry(resources)} with its pipeline, its field-run modules and their scripts). Reinstall the IDE.`
}

export interface OpenemsRecipeOptions {
  ideRoot: string
  nodeCommand: string
  nodeIsElectron: boolean
  workspace: string
  install: OpenemsInstall
  /** KiCAD's bundled Python (the only one that imports pcbnew) and kicad-cli, for the board side; the server needs both. */
  kicad?: Pick<KicadInstall, 'pythonExe' | 'sitePackages' | 'cliPath'> | null
  /** A folder the plotting library may write its font cache to, under the app's data folder. */
  mplDir?: string
  /** Gmsh (installed with Elmer), which turns a STEP body into the surface mesh the field solver reads (phase 4′′′); null when Elmer is not installed. */
  gmshExe?: string | null
}

export function openemsLaunchRecipe(opts: OpenemsRecipeOptions): McpLaunchRecipe {
  if (!opts.install.exePath || !opts.install.home) throw new Error('openEMS was found without its solver, so the signal tools cannot run.')
  if (!opts.install.python.exePath || !opts.install.python.packagesOk) throw new Error('The IDE’s Python for openEMS is not ready, so the signal tools cannot run.')
  const env: Record<string, string> = {
    ...getDefaultEnvironment(),
    NODE_ENV: 'production',
    PALLAS_OPENEMS_DIR: opts.install.home,
    PALLAS_OPENEMS_PYTHON: opts.install.python.exePath,
    PALLAS_WORKSPACE: opts.workspace,
  }
  if (opts.nodeIsElectron) env.ELECTRON_RUN_AS_NODE = '1'
  if (opts.kicad?.pythonExe) {
    env.PALLAS_KICAD_PYTHON = opts.kicad.pythonExe
    if (opts.kicad.sitePackages) env.PALLAS_KICAD_SITE = opts.kicad.sitePackages
  }
  if (opts.kicad?.cliPath) env.PALLAS_KICAD_CLI = opts.kicad.cliPath
  if (opts.mplDir) env.PALLAS_MPL_DIR = opts.mplDir
  if (opts.gmshExe) env.PALLAS_GMSH_EXE = opts.gmshExe
  return { name: OPENEMS_SERVER_NAME, command: opts.nodeCommand, args: [openemsServerEntry(opts.ideRoot)], env, cwd: opts.ideRoot }
}

export interface OpenemsMcpOptions {
  resources: string
  onLog: (line: string) => void
  onStatus: (status: McpStatus) => void
}

/** The openEMS tab's health-check client. */
export class OpenemsMcp extends McpClient {
  private recipeOpts: OpenemsRecipeOptions | null = null

  constructor(private readonly mcpOpts: OpenemsMcpOptions) {
    super(
      {
        recipe: () => {
          if (!this.recipeOpts) throw new Error('openEMS is not ready.')
          return openemsLaunchRecipe(this.recipeOpts)
        },
        missing: () => (openemsServerBundled(mcpOpts.resources) ? null : missingOpenemsServerMessage(mcpOpts.resources)),
        onLog: mcpOpts.onLog,
        onStatus: mcpOpts.onStatus,
      },
      openemsServerEntry(mcpOpts.resources),
    )
  }

  /** The install and paths the probe found. Take effect on the next connect. */
  setRecipe(opts: OpenemsRecipeOptions | null) {
    this.recipeOpts = opts
  }
}
