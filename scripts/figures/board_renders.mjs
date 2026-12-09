// High-quality 3D renders of boards the agents built, made by KiCAD's own renderer (kicad-cli pcb
// render, the same engine as the 3D viewer). Reads the boards in the run folders and changes nothing
// there; writes results/figures/boards/<run>-<view>.png.
//
//   node scripts/figures/board_renders.mjs
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { findKicadCli } from '../exp1/check-board.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = join(root, 'results', 'figures', 'boards')
mkdirSync(out, { recursive: true })
const cli = findKicadCli()
const boards = [
  ['exp2', 'A1'], ['exp2', 'B7'], ['exp2', 'C1'],
  ['exp1', 'E09'], ['exp1', 'B09'], ['exp1', 'E02'], ['exp1', 'B02'], ['exp1', 'E15'], ['exp1', 'B15'],
]
const views = [
  { name: 'iso', args: ['--rotate', '-40,0,30', '--perspective', '--zoom', '0.9'] },
  { name: 'top', args: ['--side', 'top'] },
]
const find = (d) => { const o = []; const w = (x) => { for (const n of readdirSync(x)) { if (n === '.mcp-backups') continue; const p = join(x, n); if (statSync(p).isDirectory()) w(p); else if (n.endsWith('.kicad_pcb')) o.push(p) } }; if (existsSync(d)) w(d); return o }
for (const [exp, run] of boards) {
  const pcbs = find(join(root, 'experiments', exp, 'runs', run, 'workspace', 'kicad', 'output'))
  const pcb = pcbs.sort((a, b) => statSync(b).size - statSync(a).size)[0]
  if (!pcb) { console.log(`${run}: no board`); continue }
  for (const v of views) {
    const file = join(out, `${exp}-${run}-${v.name}.png`)
    execFileSync(cli, ['pcb', 'render', '--output', file, '--width', '3200', '--height', '2200', '--quality', 'high', '--background', 'opaque', '--floor', ...v.args, pcb], { stdio: 'ignore', timeout: 600000, windowsHide: true })
    console.log(`${run} ${v.name}: ${basename(pcb)} -> ${basename(file)}`)
  }
}
