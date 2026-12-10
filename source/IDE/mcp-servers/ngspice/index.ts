/**
 * Launch recipe and health check for the IDE's own ngspice MCP server
 * (server.mjs beside this file, phase 3). The server runs under Electron as
 * Node from the IDE folder and spawns `ngspice_con.exe` itself; the recipe
 * tells it where ngspice, the workspace and (when KiCAD is ready) kicad-cli
 * are. Both vendor harnesses spawn the same recipe beside the KiCAD and plan
 * servers; the ngspice tab's health check uses it to list the tools.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { McpLaunchRecipe } from '../../agent/session'
import type { NgspiceInstall } from '../../installers/ngspice'
import { McpClient } from '../client'
import type { McpStatus } from '../kicad/types'

export const NGSPICE_SERVER_NAME = 'pallas_ngspice' as const

/** The tools server.mjs registers; the window opens the raw files `ngspice_run` names. */
export const NGSPICE_RUN_TOOL = 'ngspice_run'
export const NGSPICE_TOOLS = ['ngspice_write_netlist', 'ngspice_netlist_from_schematic', 'ngspice_run', 'ngspice_vectors', 'ngspice_measure'] as const

/** `resources` is the IDE folder in development and the unpacked resources folder when packaged (installers/platform.ts). */
export function ngspiceServerEntry(resources: string): string {
  return join(resources, 'mcp-servers', 'ngspice', 'server.mjs')
}

export function ngspiceServerBundled(resources: string): boolean {
  return existsSync(ngspiceServerEntry(resources)) && existsSync(join(resources, 'mcp-servers', 'ngspice', 'raw.mjs'))
}

/** One sentence for a missing server, for the ngspice tab. */
export function missingNgspiceServerMessage(resources: string): string {
  return `The IDE's ngspice server is missing (expected ${ngspiceServerEntry(resources)}). Reinstall the IDE.`
}

export interface NgspiceRecipeOptions {
  ideRoot: string
  nodeCommand: string
  nodeIsElectron: boolean
  workspace: string
  install: NgspiceInstall
  /** kicad-cli, for the schematic-to-netlist tool; absent when KiCAD is not ready. */
  kicadCli?: string | null
}

export function ngspiceLaunchRecipe(opts: NgspiceRecipeOptions): McpLaunchRecipe {
  if (!opts.install.exePath) throw new Error('ngspice was found without its console binary, so the simulation tools cannot run.')
  const env: Record<string, string> = { ...getDefaultEnvironment(), NODE_ENV: 'production', PALLAS_NGSPICE_EXE: opts.install.exePath, PALLAS_WORKSPACE: opts.workspace }
  if (opts.nodeIsElectron) env.ELECTRON_RUN_AS_NODE = '1'
  if (opts.kicadCli) env.PALLAS_KICAD_CLI = opts.kicadCli
  return { name: NGSPICE_SERVER_NAME, command: opts.nodeCommand, args: [ngspiceServerEntry(opts.ideRoot)], env, cwd: opts.ideRoot }
}

export interface NgspiceMcpOptions {
  resources: string
  onLog: (line: string) => void
  onStatus: (status: McpStatus) => void
}

/** The ngspice tab's health-check client. */
export class NgspiceMcp extends McpClient {
  private recipeOpts: NgspiceRecipeOptions | null = null

  constructor(private readonly mcpOpts: NgspiceMcpOptions) {
    super(
      {
        recipe: () => {
          if (!this.recipeOpts) throw new Error('ngspice is not ready.')
          return ngspiceLaunchRecipe(this.recipeOpts)
        },
        missing: () => (ngspiceServerBundled(mcpOpts.resources) ? null : missingNgspiceServerMessage(mcpOpts.resources)),
        onLog: mcpOpts.onLog,
        onStatus: mcpOpts.onStatus,
      },
      ngspiceServerEntry(mcpOpts.resources),
    )
  }

  /** The install and paths the probe found. Take effect on the next connect. */
  setRecipe(opts: NgspiceRecipeOptions | null) {
    this.recipeOpts = opts
  }
}
