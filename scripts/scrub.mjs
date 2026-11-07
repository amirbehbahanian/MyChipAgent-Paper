// Fails if a personal identifier appears in any text file under experiments/.
// Run before every commit: `node scripts/scrub.mjs`. Add words to PATTERNS as needed.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'experiments')
const PATTERNS = [/amirb/i, /behbahanian/i, /amir\.behbahanian@gmail\.com/i, /sk-ant-/, /sk-proj-/, /OPENAI_API_KEY=/, /ANTHROPIC_API_KEY=/]
const TEXT = new Set(['.json', '.md', '.txt', '.log', '.cir', '.sif', '.geo', '.csv', '.kicad_pcb', '.kicad_sch', '.kicad_pro', '.py', '.mjs', '.js', '.ts', '.yml', '.yaml', '.gbr', '.drl', '.net', '.xml', '.html', '.svg'])
const SKIP = new Set(['node_modules', '.git', '.pallas', '.mcp-backups'])

const hits = []
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p)
    else if (TEXT.has(extname(name).toLowerCase()) && st.size < 50 * 1024 * 1024) {
      const text = readFileSync(p, 'utf8')
      for (const re of PATTERNS) {
        const m = text.match(re)
        if (m) hits.push(`${p}: ${m[0]}`)
      }
    }
  }
}
walk(root)
if (hits.length) {
  console.error('scrub: personal identifiers found, fix before committing:')
  for (const h of hits) console.error('  ' + h)
  process.exit(1)
}
console.log('scrub: clean')
