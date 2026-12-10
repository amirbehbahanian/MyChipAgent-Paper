/**
 * Build the KiCAD MCP server from the subtree at mcps/KiCAD-MCP-Server and copy
 * a runnable, production-only copy into IDE/resources/kicad-mcp/.
 *
 * Why: the person's machine has Electron's Node but no npm, so the IDE must
 * carry a built server. The subtree stays the single source; this folder is
 * ignored by git and produced by `npm run build` (prebuild) or
 * `npm run bundle:kicad`.
 *
 * What the server reads at run time relative to its own folder, and is
 * therefore copied: dist/ (compiled TypeScript), python/ (the interpreter-side
 * backend, spawned by relative path from dist/), config/ (default config),
 * package.json and package-lock.json (so a production `npm ci` can run in the
 * copy), and node_modules/ (installed in the copy with --omit=dev).
 *
 * A stamp file records the subtree's tracked-file state plus its dirty files,
 * so an unchanged subtree is not rebuilt. `--force` rebuilds anyway.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const ideRoot = resolve(here, '..')
const repoRoot = resolve(ideRoot, '..')
const source = join(repoRoot, 'mcps', 'KiCAD-MCP-Server')
const target = join(ideRoot, 'resources', 'kicad-mcp')
const stampFile = join(target, '.bundle-stamp')
const force = process.argv.includes('--force')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function log(line) {
  process.stdout.write(`[bundle-kicad-mcp] ${line}\n`)
}

function run(cmd, args, cwd) {
  log(`${cmd} ${args.join(' ')}  (in ${cwd})`)
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed with exit code ${r.status}`)
}

/** The subtree's tracked content plus whatever is modified locally, as one hash. */
function sourceStamp() {
  const h = createHash('sha1')
  try {
    h.update(execFileSync('git', ['ls-files', '-s', '--', source], { cwd: repoRoot }))
    h.update(execFileSync('git', ['status', '--porcelain', '--', source], { cwd: repoRoot }))
    // Modified tracked files: hash their contents too, so an edit without a commit still rebuilds.
    const modified = execFileSync('git', ['diff', '--name-only', '--', source], { cwd: repoRoot })
      .toString()
      .split(/\r?\n/)
      .filter(Boolean)
    for (const f of modified) {
      const p = join(repoRoot, f)
      if (existsSync(p)) h.update(readFileSync(p))
    }
  } catch (err) {
    // Not a git checkout: always rebuild.
    h.update(String(Date.now()))
  }
  return h.digest('hex')
}

if (!existsSync(join(source, 'package.json'))) {
  throw new Error(`KiCAD MCP server source not found at ${source}`)
}

const stamp = sourceStamp()
const upToDate = !force && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === stamp && existsSync(join(target, 'dist', 'index.js')) && existsSync(join(target, 'node_modules', '@modelcontextprotocol'))
if (upToDate) {
  log(`up to date (${target})`)
  process.exit(0)
}

// 1. Build in the subtree. `npm ci` runs its `prepare` script, which is the tsc build.
if (!existsSync(join(source, 'node_modules'))) run(npm, ['ci'], source)
run(npm, ['run', 'build'], source)
for (const must of [join(source, 'dist', 'index.js'), join(source, 'python', 'kicad_interface.py'), join(source, 'config', 'default-config.json')]) {
  if (!existsSync(must)) throw new Error(`expected build output missing: ${must}`)
}

// 2. Copy the runtime pieces into a fresh target folder.
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
const skip = (p) => /(^|[\\/])(__pycache__|\.pytest_cache|tests?|\.mypy_cache)([\\/]|$)/.test(p) || /\.(pyc|pyo)$/.test(p)
for (const dir of ['dist', 'python', 'config']) {
  cpSync(join(source, dir), join(target, dir), { recursive: true, filter: (src) => !skip(src) })
}
for (const file of ['package.json', 'package-lock.json']) cpSync(join(source, file), join(target, file))

// 3. Production dependencies only, installed in the copy. The `prepare` script
//    would try to run tsc here, so scripts are skipped.
run(npm, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], target)

writeFileSync(stampFile, stamp + '\n')
log(`done: ${target}`)
