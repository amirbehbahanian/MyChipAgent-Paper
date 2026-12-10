// Exploratory measure of circular work in experiment 1's test runs (not in the pre-registered plan).
// For each run, from its trace: tool calls, calls that repeat an earlier call exactly (same tool,
// same input), tool errors, and the longest run of consecutive identical calls. Then a paired
// comparison per case (mean of both passes), exact Wilcoxon signed-rank.
// Writes results/exp1-loops.md and results/exp1-loops.csv.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const runsDir = join(root, 'experiments', 'exp1', 'runs')
const ids = [...Array(15)].map((_, i) => String(i + 1).padStart(2, '0'))
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x))

function measure (run) {
  const lines = readFileSync(join(runsDir, run, 'trace.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const seen = new Set(); let calls = 0, repeats = 0, errors = 0, streak = 0, maxStreak = 0, last = null
  for (const e of lines) {
    if (e.type === 'tool_call') {
      const key = e.call.name + ' ' + stable(e.call.input)
      calls++
      if (seen.has(key)) repeats++
      seen.add(key)
      streak = key === last ? streak + 1 : 1; maxStreak = Math.max(maxStreak, streak); last = key
    } else if (e.type === 'tool_result' && e.result?.isError) errors++
  }
  return { run, calls, repeats, share: calls ? repeats / calls : 0, errors, maxStreak }
}
function wilcoxon (d) {
  const nz = d.filter((x) => Math.abs(x) > 1e-12), n = nz.length, a = nz.map(Math.abs)
  const ord = a.map((_, i) => i).sort((i, j) => a[i] - a[j]), rk = Array(n)
  for (let i = 0; i < n;) { let j = i; while (j + 1 < n && Math.abs(a[ord[j + 1]] - a[ord[i]]) < 1e-12) j++; for (let k = i; k <= j; k++) rk[ord[k]] = (i + j) / 2 + 1; i = j + 1 }
  const w = nz.reduce((s, x, i) => s + (x > 0 ? rk[i] : 0), 0); let ge = 0, le = 0
  for (let m = 0; m < 2 ** n; m++) { let t = 0; for (let i = 0; i < n; i++) if ((m >> i) & 1) t += rk[i]; if (t >= w - 1e-9) ge++; if (t <= w + 1e-9) le++ }
  return { n, pos: nz.filter((x) => x > 0).length, w, two: Math.min(1, (2 * Math.min(ge, le)) / 2 ** n) }
}
const rows = []
for (const c of ids) for (const p of ['', '-2']) for (const k of ['E', 'B']) rows.push({ case: c, cond: k === 'E' ? 'experience' : 'base', ...measure(k + c + p) })
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length
const L = ['# Experiment 1: circular work in the test runs (exploratory)', '', `Made ${new Date().toISOString()} by scripts/exp1/loops.mjs from the 60 test-run traces. Not in the pre-registered plan.`, '',
  '- A repeated call is a tool call with the same tool and the same input as an earlier call in the same run.',
  '- The longest streak is the longest run of identical calls back to back.', '',
  '| Condition | Runs | Mean tool calls | Mean repeated calls | Repeated share | Mean tool errors | Mean longest streak |', '|---|---|---|---|---|---|---|']
for (const cond of ['experience', 'base']) {
  const r = rows.filter((x) => x.cond === cond)
  L.push(`| ${cond === 'experience' ? 'With experience' : 'Without'} | ${r.length} | ${mean(r.map((x) => x.calls)).toFixed(0)} | ${mean(r.map((x) => x.repeats)).toFixed(1)} | ${(100 * r.reduce((s, x) => s + x.repeats, 0) / r.reduce((s, x) => s + x.calls, 0)).toFixed(1)} % | ${mean(r.map((x) => x.errors)).toFixed(1)} | ${mean(r.map((x) => x.maxStreak)).toFixed(1)} |`)
}
L.push('', '## Paired by case (mean of both passes, experience minus base)', '', '| Measure | Cases that differ | Experience lower | Two-sided p |', '|---|---|---|---|')
for (const [name, f] of [['Repeated calls', (x) => x.repeats], ['Repeated share', (x) => x.share], ['Tool calls', (x) => x.calls], ['Tool errors', (x) => x.errors]]) {
  const d = ids.map((c) => mean(rows.filter((x) => x.case === c && x.cond === 'experience').map(f)) - mean(rows.filter((x) => x.case === c && x.cond === 'base').map(f)))
  const w = wilcoxon(d)
  L.push(`| ${name} | ${w.n} | ${w.n - w.pos} | ${w.two.toFixed(4)} |`)
}
writeFileSync(join(root, 'results', 'exp1-loops.md'), L.join('\n') + '\n')
writeFileSync(join(root, 'results', 'exp1-loops.csv'), 'run,case,condition,tool_calls,repeated_calls,repeated_share,tool_errors,longest_streak\n' + rows.map((x) => [x.run, x.case, x.cond, x.calls, x.repeats, x.share.toFixed(4), x.errors, x.maxStreak].join(',')).join('\n') + '\n')
console.log(L.join('\n'))
