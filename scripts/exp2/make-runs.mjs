// Experiment 2: write the schedule and the run folders from tasks.json and prompts.md.
//
//   node scripts/exp2/make-runs.mjs     creates experiments/exp2/schedule.json and runs/<id>/{run.json,task.json}
//
// Refuses to touch a schedule that already has a run started. The order is tasks.json's order.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const expDir = join(here, '..', '..', 'experiments', 'exp2')
const { tasks, provider, model } = JSON.parse(readFileSync(join(expDir, 'tasks.json'), 'utf8'))
const prompts = readFileSync(join(expDir, 'prompts.md'), 'utf8')
const section = (name) => {
  const m = new RegExp(`^## ${name}\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(prompts)
  if (!m) throw new Error(`prompts.md has no section "${name}"`)
  return m[1].trim()
}
const PREAMBLE = section('Preamble')
const BOARD = section('Shared: BOARD')
const BUILD = section('Shared: BUILD')
const ENCLOSURE = section('Shared: ENCLOSURE')

const schedulePath = join(expDir, 'schedule.json')
if (existsSync(schedulePath)) {
  const s = JSON.parse(readFileSync(schedulePath, 'utf8'))
  if (s.runs.some((r) => r.status !== 'pending')) throw new Error('schedule.json has runs that started; it is a record now.')
}

const runs = tasks.map((t, i) => {
  const body = section(t.id)
    .replaceAll('{BOARD}', BOARD)
    .replace(/\{BUILD ([\w-]+)\}/g, (_, slug) => BUILD.replaceAll('<slug>', slug))
    .replaceAll('{ENCLOSURE}', ENCLOSURE)
  if (/\{[A-Z]+/.test(body)) throw new Error(`${t.id}: a placeholder was left in the prompt`)
  const text = `${PREAMBLE}\n\n${body}`
  const dir = join(expDir, 'runs', t.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ name: t.id, prompt: text, provider, model, workspace: 'workspace', timeout_s: t.timeout_s }, null, 2) + '\n')
  writeFileSync(join(dir, 'task.json'), JSON.stringify(t, null, 2) + '\n')
  return { id: t.id, part: t.part, tools: t.tools, order: i + 1, status: 'pending', started: null, ended: null, outcome: null, timeout_s: t.timeout_s, prompt_sha256: createHash('sha256').update(text).digest('hex') }
})
writeFileSync(schedulePath, JSON.stringify({ about: 'The order of the runs of experiment 2 and their state, kept by scripts/exp2/run.mjs. Each id has a folder under runs/.', made: new Date().toISOString(), provider, model, runs }, null, 2) + '\n')
console.log(`make-runs: ${runs.length} runs written; order: ${runs.map((r) => r.id).join(' ')}`)
