// Experiment 1: add a repeat of the 30 test runs (Amir's ask of 2026-12-09, after the first pass gave
// a one-sided p of 0.031 on 5 discordant pairs). The training is not repeated: the frozen library
// is the treatment, and it is unchanged.
//
//   node scripts/exp1/add-repeat.mjs 2      adds E09-2, B09-2, ... in the first pass's order
//
// Each repeat run gets the original run's run.json (the same prompt, provider, model, workspace
// name and clock; only the name changes to the new id) and spec.json, and a schedule entry after the
// last run. The original runs, their folders and their ledger rows are not touched. Refuses if a
// run is pending or if the repeat already exists.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const expDir = join(here, '..', '..', 'experiments', 'exp1')
const k = Number(process.argv[2])
if (!(k >= 2)) throw new Error('Give the repeat number, 2 or more.')
const schedulePath = join(expDir, 'schedule.json')
const s = JSON.parse(readFileSync(schedulePath, 'utf8'))
if (s.runs.some((r) => r.status === 'pending' || r.status === 'running')) throw new Error('The schedule has a pending or running run; finish it first.')
const tests = s.runs.filter((r) => r.condition !== 'train' && !r.retry_of && !r.repeat_of).sort((a, b) => a.order - b.order)
if (tests.length !== 30) throw new Error(`Expected 30 first-pass test runs, found ${tests.length}.`)
let order = Math.max(...s.runs.map((r) => r.order))
const added = []
for (const r of tests) {
  const id = `${r.id}-${k}`
  if (s.runs.some((x) => x.id === id)) throw new Error(`${id} already exists.`)
  const src = join(expDir, 'runs', r.id), dst = join(expDir, 'runs', id)
  mkdirSync(dst, { recursive: true })
  const rj = JSON.parse(readFileSync(join(src, 'run.json'), 'utf8'))
  rj.name = id
  writeFileSync(join(dst, 'run.json'), JSON.stringify(rj, null, 2) + '\n')
  if (existsSync(join(src, 'spec.json'))) writeFileSync(join(dst, 'spec.json'), readFileSync(join(src, 'spec.json')))
  const sha = createHash('sha256').update(rj.prompt).digest('hex')
  if (sha !== r.prompt_sha256) throw new Error(`${id}: the prompt differs from ${r.id}'s`)
  s.runs.push({ id, case: r.case, pair: r.pair, condition: r.condition, order: ++order, status: 'pending', started: null, ended: null, outcome: null, prompt_sha256: sha, repeat_of: r.id, repeat: k })
  added.push(id)
}
writeFileSync(schedulePath, JSON.stringify(s, null, 2) + '\n')
console.log(`add-repeat: ${added.length} runs added: ${added.join(' ')}`)
