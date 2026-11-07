// Experiment 1: write the schedule and the 45 run folders from split.json and prompts.md.
//
//   node scripts/exp1/make-runs.mjs           creates experiments/exp1/schedule.json and runs/<id>/{run.json,spec.json}
//
// Refuses to touch a schedule that already has a run started. Run ids: T01..T15 train, in pair
// order; then for each test pair, in a seeded order, the base (B) and experience (E) runs of its
// test case, alternating which comes first.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const expDir = join(here, '..', '..', 'experiments', 'exp1')
const TIMEOUT_S = 5400
const PROVIDER = 'anthropic'
const MODEL = 'claude-opus-5-5'

const { cases } = JSON.parse(readFileSync(join(expDir, 'cases.json'), 'utf8'))
const split = JSON.parse(readFileSync(join(expDir, 'split.json'), 'utf8'))
const prompts = readFileSync(join(expDir, 'prompts.md'), 'utf8')
const section = (name) => {
  const m = new RegExp(`^## ${name}\\s*\\n([\\s\\S]*?)(?=^## |\\s*$(?![\\s\\S]))`, 'm').exec(prompts)
  if (!m) throw new Error(`prompts.md has no section "${name}"`)
  return m[1].replace(/^<!--[\s\S]*?-->\s*/m, '').trim()
}
const PREAMBLE = section('Preamble, every condition')
const TRAIN = section('Train adds, at the end')
const EXPERIENCE = section('Experience adds, after the preamble')

const schedulePath = join(expDir, 'schedule.json')
if (existsSync(schedulePath)) {
  const s = JSON.parse(readFileSync(schedulePath, 'utf8'))
  if (s.runs.some((r) => r.status !== 'pending')) throw new Error('schedule.json has runs that started; it is a record now. Delete it only if no run has happened.')
}

function prompt(c, condition) {
  const parts = [PREAMBLE.replaceAll('<slug>', c.id)]
  if (condition === 'experience') parts.push(EXPERIENCE)
  parts.push(`The request:\n\n${c.prompt}`)
  if (condition === 'train') parts.push(TRAIN)
  return parts.join('\n\n')
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const by = Object.fromEntries(cases.map((c) => [c.id, c]))
const runs = []
split.pairs.forEach((p, i) => runs.push({ id: `T${String(i + 1).padStart(2, '0')}`, case: p.train, pair: p.pair, condition: 'train' }))
const rand = mulberry32(split.config.seed + 1)
const order = split.pairs.map((p, i) => ({ p, i, r: rand() })).sort((a, b) => a.r - b.r)
for (const { p, i } of order) {
  const first = rand() < 0.5 ? 'base' : 'experience'
  const second = first === 'base' ? 'experience' : 'base'
  for (const cond of [first, second]) runs.push({ id: `${cond === 'base' ? 'B' : 'E'}${String(i + 1).padStart(2, '0')}`, case: p.test, pair: p.pair, condition: cond })
}
runs.forEach((r, i) => { r.order = i + 1; r.status = 'pending'; r.started = null; r.ended = null; r.outcome = null })

for (const r of runs) {
  const c = by[r.case]
  const text = prompt(c, r.condition)
  r.prompt_sha256 = createHash('sha256').update(text).digest('hex')
  const dir = join(expDir, 'runs', r.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ name: r.id, prompt: text, provider: PROVIDER, model: MODEL, workspace: 'workspace', timeout_s: TIMEOUT_S }, null, 2) + '\n')
  writeFileSync(join(dir, 'spec.json'), JSON.stringify({ slug: c.id, case: c.id, prompt_number: c.prompt_number, category: c.category, difficulty: c.difficulty, condition: r.condition, checks: c.checks }, null, 2) + '\n')
}
writeFileSync(schedulePath, JSON.stringify({ about: 'The order of the runs of experiment 1 and their state, kept by scripts/run-next.mjs. Each id has a folder under runs/.', made: new Date().toISOString(), provider: PROVIDER, model: MODEL, timeout_s: TIMEOUT_S, runs }, null, 2) + '\n')
console.log(`make-runs: ${runs.length} runs written; order: ${runs.map((r) => r.id).join(' ')}`)
