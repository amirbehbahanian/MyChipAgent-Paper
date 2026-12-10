// Summary of experiment 1's two passes of the 30 test runs, per pass and pooled.
// Reads experiments/exp1/ledger.jsonl. Pass 1 runs are E01..E15 and B01..B15; pass 2 runs carry
// the suffix -2. Writes results/exp1-repeat-summary.md.
//
// Tests, as the plan's 2026-12-09 line fixes them:
// - Per pass: exact sign test on the paired full-success difference (experience minus base).
// - Pooled: each case's share of full runs per condition over both passes; exact Wilcoxon
//   signed-rank on the paired shares (mid-ranks for ties, all sign flips enumerated).
// - Also reported: the same Wilcoxon on each case's share of checks passed.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const rows = readFileSync(join(root, 'experiments', 'exp1', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const by = {}
for (const r of rows) by[r.run] = r // a later row for the same run id (a recheck) wins

const ids = [...Array(15)].map((_, i) => String(i + 1).padStart(2, '0'))
const passes = [['Pass 1', ['']], ['Pass 2', ['-2']], ['Both passes', ['', '-2']]]
const missing = ids.flatMap((c) => ['', '-2'].flatMap((s) => ['E' + c + s, 'B' + c + s])).filter((id) => !by[id])
if (missing.length) { console.error(`summarise-repeat: missing runs ${missing.join(', ')}`); process.exit(1) }

const full = (id) => (by[id].outcome === 'full' ? 1 : 0)
const share = (id) => by[id].checks_passed / by[id].checks_total
const fmt = (x, d = 1) => (x == null || Number.isNaN(x) ? '' : Number(x).toFixed(d))
const choose = (n, k) => { let r = 1; for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1); return r }

function signTest (d) {
  const nz = d.filter((x) => Math.abs(x) > 1e-12), n = nz.length, pos = nz.filter((x) => x > 0).length
  let p = 0
  for (let k = pos; k <= n; k++) p += choose(n, k)
  p /= 2 ** n
  return { n, pos, neg: n - pos, one: p, two: Math.min(1, 2 * p) }
}
function wilcoxon (d) {
  const nz = d.filter((x) => Math.abs(x) > 1e-12), n = nz.length, a = nz.map(Math.abs)
  const ord = a.map((_, i) => i).sort((i, j) => a[i] - a[j]), rk = Array(n)
  for (let i = 0; i < n;) { let j = i; while (j + 1 < n && Math.abs(a[ord[j + 1]] - a[ord[i]]) < 1e-12) j++; for (let k = i; k <= j; k++) rk[ord[k]] = (i + j) / 2 + 1; i = j + 1 }
  const w = nz.reduce((s, x, i) => s + (x > 0 ? rk[i] : 0), 0)
  let ge = 0, le = 0
  for (let m = 0; m < 2 ** n; m++) { let t = 0; for (let i = 0; i < n; i++) if ((m >> i) & 1) t += rk[i]; if (t >= w - 1e-9) ge++; if (t <= w + 1e-9) le++ }
  return { n, pos: nz.filter((x) => x > 0).length, w, one: ge / 2 ** n, two: Math.min(1, (2 * Math.min(ge, le)) / 2 ** n) }
}
function agg (list) {
  const r = list.map((id) => by[id]), paid = r.filter((x) => x.usd != null)
  return {
    n: r.length, full: r.filter((x) => x.outcome === 'full').length, partial: r.filter((x) => x.outcome === 'partial').length,
    other: r.filter((x) => !['full', 'partial'].includes(x.outcome)).length,
    cp: r.reduce((s, x) => s + x.checks_passed, 0), ct: r.reduce((s, x) => s + x.checks_total, 0),
    min: r.reduce((s, x) => s + x.run_ms, 0) / r.length / 60000,
    usd: paid.reduce((s, x) => s + x.usd, 0), unpriced: r.length - paid.length
  }
}

const L = []
L.push('# Experiment 1: both passes of the test runs', '',
  `Made ${new Date().toISOString()} from experiments/exp1/ledger.jsonl by scripts/exp1/summarise-repeat.mjs.`, '',
  '- Pass 1 is the 30 test runs of the frozen design. Pass 2 repeats them with the same build (0.1.2), library, prompts and run files; see the plan line of 2026-12-09.',
  '- "Full" means every mandatory check passed. That is the primary outcome.',
  '- A run that hit the 90 minute limit keeps the outcome its board reached; its cost was not reported, so it counts as unpriced.')

L.push('', '## Outcomes per condition', '', '| Pass | Condition | Runs | Full | Partial | Other | Full rate | Checks passed | Mean min | USD (priced runs) | Unpriced runs |', '|---|---|---|---|---|---|---|---|---|---|---|')
for (const [name, sfx] of passes) {
  for (const [cond, pre] of [['With experience', 'E'], ['Without', 'B']]) {
    const a = agg(ids.flatMap((c) => sfx.map((s) => pre + c + s)))
    L.push(`| ${name} | ${cond} | ${a.n} | ${a.full} | ${a.partial} | ${a.other} | ${fmt((100 * a.full) / a.n, 0)} % | ${a.cp}/${a.ct} (${fmt((100 * a.cp) / a.ct, 1)} %) | ${fmt(a.min)} | ${fmt(a.usd, 2)} | ${a.unpriced} |`)
  }
}

L.push('', '## Per case', '', '| # | Case | Experience pass 1 | Experience pass 2 | Base pass 1 | Base pass 2 | Experience full share | Base full share | Difference | Experience checks share | Base checks share |', '|---|---|---|---|---|---|---|---|---|---|---|')
const dFull = { 'Pass 1': [], 'Pass 2': [], 'Both passes': [] }, dChecks = []
for (const c of ids) {
  const e1 = 'E' + c, e2 = e1 + '-2', b1 = 'B' + c, b2 = b1 + '-2'
  for (const [name, sfx] of passes) dFull[name].push(sfx.reduce((s, x) => s + full('E' + c + x) - full('B' + c + x), 0) / sfx.length)
  const es = (full(e1) + full(e2)) / 2, bs = (full(b1) + full(b2)) / 2
  const ec = (share(e1) + share(e2)) / 2, bc = (share(b1) + share(b2)) / 2
  dChecks.push(ec - bc)
  const o = (id) => `${by[id].outcome} ${by[id].checks_passed}/${by[id].checks_total}`
  L.push(`| ${c} | ${by[e1].case} | ${o(e1)} | ${o(e2)} | ${o(b1)} | ${o(b2)} | ${fmt(es, 2)} | ${fmt(bs, 2)} | ${fmt(es - bs, 2)} | ${fmt(ec, 3)} | ${fmt(bc, 3)} |`)
}

L.push('', '## Tests (experience minus base, paired by case)', '', '| Measure | Test | Cases that differ | Experience better | Base better | Statistic | One-sided p | Two-sided p |', '|---|---|---|---|---|---|---|---|')
for (const name of ['Pass 1', 'Pass 2']) {
  const s = signTest(dFull[name])
  L.push(`| Full success, ${name.toLowerCase()} | Exact sign test | ${s.n} | ${s.pos} | ${s.neg} | ${s.pos} of ${s.n} | ${fmt(s.one, 4)} | ${fmt(s.two, 4)} |`)
}
const wf = wilcoxon(dFull['Both passes']), sf = signTest(dFull['Both passes']), wc = wilcoxon(dChecks)
L.push(`| Full-success share, both passes | Exact Wilcoxon signed-rank (planned test) | ${wf.n} | ${wf.pos} | ${wf.n - wf.pos} | W+ = ${wf.w} | ${fmt(wf.one, 4)} | ${fmt(wf.two, 4)} |`)
L.push(`| Full-success share, both passes | Exact sign test | ${sf.n} | ${sf.pos} | ${sf.neg} | ${sf.pos} of ${sf.n} | ${fmt(sf.one, 4)} | ${fmt(sf.two, 4)} |`)
L.push(`| Checks-passed share, both passes | Exact Wilcoxon signed-rank | ${wc.n} | ${wc.pos} | ${wc.n - wc.pos} | W+ = ${wc.w} | ${fmt(wc.one, 4)} | ${fmt(wc.two, 4)} |`)

writeFileSync(join(root, 'results', 'exp1-repeat-summary.md'), L.join('\n') + '\n')
console.log(`summarise-repeat: 60 test runs; pooled Wilcoxon on full share W+=${wf.w}, two-sided p=${fmt(wf.two, 4)}; wrote results/exp1-repeat-summary.md`)
