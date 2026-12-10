/**
 * The FreeCAD MCP server (phase 2): the vendor server `neka-nat/freecad-mcp`,
 * carried by the IDE in <resources>/resources/freecad-mcp/ (src/ and addon/,
 * copied by scripts/bundle-freecad-mcp.mjs), run on FreeCAD's own Python with
 * its two packages in an IDE-owned folder (installers/freecad-python.ts).
 *
 * The server talks XML-RPC to the addon inside a FreeCAD window the IDE
 * starts (process.ts); its `execute_code_headless` tool spawns FreeCADCmd
 * itself, which the recipe points at. Both get the IDE's own FreeCAD profile
 * through FREECAD_USER_HOME so the person's FreeCAD settings stay untouched.
 */
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { McpLaunchRecipe } from '../../agent/session'
import type { FreecadInstall } from '../../installers/freecad'
import { pyStr, type FreecadPythonPaths } from '../../installers/freecad-python'
import { McpClient } from '../client'
import type { McpStatus } from '../kicad/types'

export const FREECAD_SERVER_NAME = 'pallas_freecad' as const

export { FREECAD_RPC_PORT } from './process'

/** Where the bundled vendor server lives; `resources` comes from installers/platform.ts. */
export function freecadServerRoot(resources: string): string {
  return resolve(resources, 'resources', 'freecad-mcp')
}

export function freecadServerSrc(resources: string): string {
  return join(freecadServerRoot(resources), 'src')
}

/** The folder FreeCAD is pointed at with `-M`; it must contain FreeCADMCP/InitGui.py directly. */
export function freecadAddonDir(resources: string): string {
  return join(freecadServerRoot(resources), 'addon')
}

export function freecadServerBundled(resources: string): boolean {
  return existsSync(join(freecadServerSrc(resources), 'freecad_mcp', 'server.py')) && existsSync(join(freecadAddonDir(resources), 'FreeCADMCP', 'InitGui.py'))
}

/** One sentence for a missing bundle, for the FreeCAD tab. */
export function missingFreecadServerMessage(resources: string): string {
  return `The IDE's copy of the FreeCAD MCP server is missing (expected ${freecadServerRoot(resources)}). Run "npm run build" in IDE/ to produce it, or reinstall the IDE.`
}

export interface FreecadRecipeOptions {
  install: FreecadInstall
  paths: FreecadPythonPaths
  /** FreeCAD's profile the IDE owns (FREECAD_USER_HOME). */
  profileDir: string
}

/** A path for the vendor server's `--freecadcmd`, which it splits with shlex in POSIX mode: forward slashes, double quoted. */
function shlexPath(p: string): string {
  return `"${p.replace(/\\/g, '/')}"`
}

/**
 * How to launch the vendor server: FreeCAD's Python, the bundled source and
 * the IDE's package folder on PYTHONPATH, screenshots off by default (the
 * `get_view` tool still returns one on request), and FreeCADCmd named for
 * the headless tool. Shared by the FreeCAD tab's health check and both agent
 * backends.
 */
export function freecadLaunchRecipe(opts: FreecadRecipeOptions): McpLaunchRecipe {
  const { install, paths, profileDir } = opts
  if (!install.pythonExe) throw new Error('FreeCAD was found without its bundled Python, so the mechanical tools cannot run.')
  const sep = process.platform === 'win32' ? ';' : ':'
  const env: Record<string, string> = {
    ...getDefaultEnvironment(),
    PYTHONPATH: [paths.siteDir, paths.serverSrc].join(sep),
    PYTHONNOUSERSITE: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    FREECAD_USER_HOME: profileDir,
  }
  // The package folder is registered as a site folder so its .pth files run (pywin32 needs that).
  const boot = `import site; site.addsitedir(${pyStr(paths.siteDir)}); from freecad_mcp.server import main; main()`
  const args = ['-c', boot, '--only-text-feedback']
  if (install.cmdPath) args.push('--freecadcmd', shlexPath(install.cmdPath))
  return { name: FREECAD_SERVER_NAME, command: install.pythonExe, args, env, cwd: dirname(paths.serverSrc) }
}

export interface FreecadMcpOptions {
  resources: string
  onLog: (line: string) => void
  onStatus: (status: McpStatus) => void
}

/** The FreeCAD tab's health-check client. */
export class FreecadMcp extends McpClient {
  private recipeOpts: FreecadRecipeOptions | null = null

  constructor(private readonly mcpOpts: FreecadMcpOptions) {
    super(
      {
        recipe: () => {
          if (!this.recipeOpts) throw new Error('FreeCAD is not ready.')
          return freecadLaunchRecipe(this.recipeOpts)
        },
        missing: () => (freecadServerBundled(mcpOpts.resources) ? null : missingFreecadServerMessage(mcpOpts.resources)),
        onLog: mcpOpts.onLog,
        onStatus: mcpOpts.onStatus,
      },
      freecadServerSrc(mcpOpts.resources),
    )
  }

  /** The install and paths the probe found. Take effect on the next connect. */
  setRecipe(opts: FreecadRecipeOptions | null) {
    this.recipeOpts = opts
  }

  get resources(): string {
    return this.mcpOpts.resources
  }
}
