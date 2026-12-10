/**
 * Launch recipe for the IDE's own MCP server (server.mjs beside this file):
 * the plan and stage tools the Run panel reads. Spawned by both vendor
 * harnesses next to the KiCAD server.
 */
import { join } from 'node:path'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { McpLaunchRecipe } from '../../agent/session'

export const IDE_SERVER_NAME = 'pallas_ide' as const

/** The tools server.mjs registers; the reducer in the window recognises them by name. */
export const PLAN_TOOL = 'set_plan'
export const STAGE_TOOL = 'set_stage'

/** `resources` is the IDE folder in development and the unpacked resources folder when packaged (installers/platform.ts). */
export function ideServerEntry(resources: string): string {
  return join(resources, 'mcp-servers', 'pallas', 'server.mjs')
}

/** The headless FreeCAD checks (phase 2): registered only when FreeCAD is on the machine. */
export const FIT_CHECK_TOOL = 'freecad_fit_check'
export const FEM_RUN_TOOL = 'freecad_fem_run'

export interface PallasRecipeOptions {
  ideRoot: string
  nodeCommand: string
  nodeIsElectron: boolean
  /** The workspace, so relative paths in the FreeCAD checks resolve there. */
  workspace?: string
  /** The IDE's experience repo (one folder per tool under its data folder); the experience tools exist only when set. */
  experienceDir?: string
  /** FreeCADCmd and the IDE's FreeCAD profile; absent when FreeCAD is not ready, and then the FreeCAD tools are not registered. */
  freecad?: { cmdPath: string; profileEnv: Record<string, string> }
  /** kicad-cli (phase 6): the fit-check exports a routed board to STEP itself; absent when KiCAD is not ready. */
  kicadCli?: string | null
}

export function pallasLaunchRecipe(opts: PallasRecipeOptions): McpLaunchRecipe {
  const env: Record<string, string> = { ...getDefaultEnvironment(), NODE_ENV: 'production' }
  if (opts.nodeIsElectron) env.ELECTRON_RUN_AS_NODE = '1'
  if (opts.workspace) env.PALLAS_WORKSPACE = opts.workspace
  if (opts.experienceDir) env.PALLAS_EXPERIENCE_DIR = opts.experienceDir
  if (opts.freecad) {
    env.PALLAS_FREECAD_CMD = opts.freecad.cmdPath
    Object.assign(env, opts.freecad.profileEnv)
  }
  if (opts.kicadCli) env.PALLAS_KICAD_CLI = opts.kicadCli
  return { name: IDE_SERVER_NAME, command: opts.nodeCommand, args: [ideServerEntry(opts.ideRoot)], env, cwd: opts.ideRoot }
}
