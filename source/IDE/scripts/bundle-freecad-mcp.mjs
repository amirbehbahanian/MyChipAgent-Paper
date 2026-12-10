/**
 * Copy the FreeCAD MCP server from mcps/freecad-mcp into IDE/resources/freecad-mcp/.
 *
 * Why: the IDE carries the vendor server and its FreeCAD addon itself (phase 2).
 * There is nothing to build: the server is Python that runs on FreeCAD's own
 * interpreter, and the addon is loaded by FreeCAD from the copy. Only the two
 * runtime folders travel: src/ (the MCP server) and addon/ (the in-FreeCAD half).
 * The folder is ignored by git and produced by `npm run build` (prebuild).
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const ideRoot = resolve(here, '..')
const repoRoot = resolve(ideRoot, '..')
const source = join(repoRoot, 'mcps', 'freecad-mcp')
const target = join(ideRoot, 'resources', 'freecad-mcp')

function log(line) {
  process.stdout.write(`[bundle-freecad-mcp] ${line}\n`)
}

for (const must of [join(source, 'src', 'freecad_mcp', 'server.py'), join(source, 'addon', 'FreeCADMCP', 'InitGui.py')]) {
  if (!existsSync(must)) throw new Error(`FreeCAD MCP server source not found: ${must}`)
}

const skip = (p) => /(^|[\\/])(__pycache__|\.pytest_cache|\.mypy_cache)([\\/]|$)/.test(p) || /\.(pyc|pyo)$/.test(p)
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
for (const dir of ['src', 'addon']) {
  cpSync(join(source, dir), join(target, dir), { recursive: true, filter: (src) => !skip(src) })
}
for (const file of ['pyproject.toml', 'LICENSE']) cpSync(join(source, file), join(target, file))
writeFileSync(join(target, '.bundle-stamp'), new Date().toISOString() + '\n')
log(`done: ${target}`)
