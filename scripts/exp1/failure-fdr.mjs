// Exploratory, not in the pre-registered plan: which kinds of failure did experience reduce?
// For each mandatory check that failed in any test run, and for each of the 15 test boards, the
// share of runs failing that check is taken per condition over both passes. The paired
// differences (experience minus base) are tested with an exact two-sided Wilcoxon signed-rank
// test, and the p values are adjusted for the number of checks with the Benjamini-Hochberg
// false discovery rate. Writes results/exp1-failure-fdr.md.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const rows = readFileSync(join(root, 'experiments', 'exp1', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const by = {}
for (const r of rows) by[r.run] = r
const ids = [...Array(15)].map((_, i) => String(i + 1).padStart(2, '0'))
const runsOf = (pre, c) => ['', '-2'].map((s) => by[pre + c + s])
const NAME = {
  drc_no_violations: 'design rule violations', drc_no_unconnected: 'unconnected pads', erc_no_errors: 'electrical rule errors',
  export_gerbers: 'no Gerber files', export_drill: 'no drill file', export_schematic_pdf: 'no schematic PDF'
}

function wilcoxon (d) {
  const nz = d.filter((x) => Math.abs(x) > 1e-12), n = nz.length, a = nz.map(Math.abs)
  if (!n) return { n: 0, pos: 0, two: 1 }
  const ord = a.map((_, i) => i).sort((i, j) => a[i] - a[j]), rk = Array(n)
  for (let i = 0; i < n;) { let j = i; while (j + 1 < n && Math.abs(a[ord[j + 1]] - a[ord[i]]) < 1e-12) j++; for (let k = i; k <= j; k++) rk[ord[k]] = (i + j) / 2 + 1; i = j + 1 }
  const w = nz.reduce((s, x, i) => s + (x > 0 ? rk[i] : 0), 0); let ge = 0, le = 0
  for (let m = 0; m < 2 ** n; m++) { let t = 0; for (let i = 0; i < n; i++) if ((m >> i) & 1) t += rk[i]; if (t >= w - 1e-9) ge++; if (t <= w + 1e-9) le++ }
  return { n, pos: nz.filter((x) => x > 0).length, two: Math.min(1, (2 * Math.min(ge, le)) / 2 ** n) }
}

const test = rows.filter((r) => r.condition !== 'train')
const checks = [...new Set(test.flatMap((r) => r.mandatory_failed || []))].sort()
const res = checks.map((k) => {
  const fails = (r) => ((r.mandatory_failed || []).includes(k) ? 1 : 0)
  const d = ids.map((c) => runsOf('E', c).reduce((s, r) => s + fails(r), 0) / 2 - runsOf('B', c).reduce((s, r) => s + fails(r), 0) / 2)
  const w = wilcoxon(d)
  const e = ids.reduce((s, c) => s + runsOf('E', c).reduce((t, r) => t + fails(r), 0), 0)
  const b = ids.reduce((s, c) => s + runsOf('B', c).reduce((t, r) => t + fails(r), 0), 0)
  return { k, e, b, n: w.n, fewer: w.n - w.pos, p: w.two }
})
// Benjamini-Hochberg: q_(i) = min over j >= i of p_(j) * m / j, capped at 1
const m = res.length
const sorted = [...res].sort((x, y) => x.p - y.p)
let run = 1
for (let i = m - 1; i >= 0; i--) { run = Math.min(run, (sorted[i].p * m) / (i + 1)); sorted[i].q = Math.min(1, run) }

const L = ['# Experiment 1: which failures experience reduced (exploratory)', '',
  `Made ${new Date().toISOString()} by scripts/exp1/failure-fdr.mjs from experiments/exp1/ledger.jsonl. Not in the pre-registered plan.`, '',
  '- For each mandatory check that failed in any test run: runs failing it with and without experience (of 30 each), the boards whose failing share differed, how many of those failed less with experience, the exact two-sided Wilcoxon p, and the Benjamini-Hochberg adjusted q over all checks listed.', '',
  '| Check | With experience | Without | Boards that differ | Fewer failures with experience | p | q (BH) |', '|---|---|---|---|---|---|---|']
for (const r of res) L.push(`| ${NAME[r.k] || r.k} | ${r.e} | ${r.b} | ${r.n} | ${r.fewer} | ${r.p.toFixed(4)} | ${r.q.toFixed(4)} |`)
writeFileSync(join(root, 'results', 'exp1-failure-fdr.md'), L.join('\n') + '\n')
console.log(L.slice(-(res.length + 2)).join('\n'))
