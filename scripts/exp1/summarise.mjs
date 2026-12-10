// Experiment 1: the ledger summarised for the paper.
//
//   node scripts/exp1/summarise.mjs     writes results/exp1-summary.md and results/exp1-runs.csv
//
// Reads experiments/exp1/ledger.jsonl. Full success is the primary outcome. The paired
// difference is per test case: experience minus base, each 1 or 0, averaged over the cases
// that have both runs. Time, tool calls, tokens and dollars are reported per condition.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const ledgerPath = join(root, 'experiments', 'exp1', 'ledger.jsonl')
const outDir = join(root, 'results')
mkdirSync(outDir, { recursive: true })
const rows = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
// A retried run replaces its original in the analysis; the original stays in the ledger.
const latest = {}
for (const r of rows) latest[r.run.replace(/r\d+$/, '')] = r
const runs = Object.values(latest)

const conditions = ['train', 'base', 'experience']
const outcomes = ['full', 'partial', 'failure', 'asked', 'budget', 'machine']
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const fmt = (x, d = 1) => (x == null ? '' : Number(x).toFixed(d))

const lines = ['# Experiment 1: summary', '', `Made ${new Date().toISOString()} from experiments/exp1/ledger.jsonl (${rows.length} rows, ${runs.length} runs after retries). Written by scripts/exp1/summarise.mjs.`, '']
lines.push('## Outcomes per condition', '', `| Condition | Runs | ${outcomes.join(' | ')} | Full success rate |`, `|---|---|${outcomes.map(() => '---').join('|')}|---|`)
for (const c of conditions) {
  const rs = runs.filter((r) => r.condition === c)
  const n = (o) => rs.filter((r) => r.outcome === o).length
  lines.push(`| ${c} | ${rs.length} | ${outcomes.map(n).join(' | ')} | ${rs.length ? fmt((100 * n('full')) / rs.length, 0) + ' %' : ''} |`)
}
lines.push('', '## Cost and effort per condition', '', '| Condition | Runs | Mean min | Median min | Mean tool calls | Mean tool errors | Mean tokens in | Mean tokens out | Mean cache read | Mean cache write | Mean USD | Total USD |', '|---|---|---|---|---|---|---|---|---|---|---|---|')
for (const c of conditions) {
  const rs = runs.filter((r) => r.condition === c && r.run_ms != null)
  const t = (k) => mean(rs.map((r) => r.tokens?.[k] ?? 0))
  lines.push(`| ${c} | ${rs.length} | ${fmt(mean(rs.map((r) => r.run_ms / 60000)))} | ${fmt(median(rs.map((r) => r.run_ms / 60000)))} | ${fmt(mean(rs.map((r) => r.tool_calls)), 0)} | ${fmt(mean(rs.map((r) => r.tool_errors)), 1)} | ${fmt(t('inputTokens'), 0)} | ${fmt(t('outputTokens'), 0)} | ${fmt(t('cacheRead'), 0)} | ${fmt(t('cacheWrite'), 0)} | ${fmt(mean(rs.map((r) => r.usd ?? 0)), 2)} | ${fmt(rs.reduce((a, r) => a + (r.usd ?? 0), 0), 2)} |`)
}
lines.push('', '## Paired outcomes per test case, first pass', '', 'Both passes, with the pooled test, are in `exp1-repeat-summary.md` (scripts/exp1/summarise-repeat.mjs).', '', '| Case | Base | Experience | Base full | Experience full | Difference | Experience reads | Base min | Experience min | Base USD | Experience USD |', '|---|---|---|---|---|---|---|---|---|---|---|')
const diffs = []
const cases = [...new Set(runs.filter((r) => r.condition !== 'train').map((r) => r.case))].sort()
for (const c of cases) {
  const b = runs.find((r) => r.case === c && r.condition === 'base' && !/-\d+$/.test(r.run))
  const e = runs.find((r) => r.case === c && r.condition === 'experience' && !/-\d+$/.test(r.run))
  const bf = b ? (b.outcome === 'full' ? 1 : 0) : null, ef = e ? (e.outcome === 'full' ? 1 : 0) : null
  const d = bf != null && ef != null ? ef - bf : null
  if (d != null) diffs.push(d)
  lines.push(`| ${c} | ${b?.outcome ?? ''} | ${e?.outcome ?? ''} | ${bf ?? ''} | ${ef ?? ''} | ${d ?? ''} | ${e?.experience_reads ?? ''} | ${b ? fmt(b.run_ms / 60000) : ''} | ${e ? fmt(e.run_ms / 60000) : ''} | ${b ? fmt(b.usd, 2) : ''} | ${e ? fmt(e.usd, 2) : ''} |`)
}
if (diffs.length) {
  const m = mean(diffs)
  const sd = Math.sqrt(mean(diffs.map((d) => (d - m) ** 2)) * (diffs.length / Math.max(1, diffs.length - 1)))
  const se = sd / Math.sqrt(diffs.length)
  lines.push('', `**Mean paired difference in full success (experience minus base): ${fmt(100 * m, 1)} percentage points over ${diffs.length} cases**, standard error ${fmt(100 * se, 1)} points, approximate 95 % interval ${fmt(100 * (m - 1.96 * se), 1)} to ${fmt(100 * (m + 1.96 * se), 1)} points. Wins ${diffs.filter((d) => d > 0).length}, ties ${diffs.filter((d) => d === 0).length}, losses ${diffs.filter((d) => d < 0).length}. With one run per case this is descriptive; see the plan's analysis section.`)
}
lines.push('', '## Training runs', '', '| Run | Case | Outcome | Recorded itself (experience writes) | Min | USD |', '|---|---|---|---|---|---|')
for (const r of runs.filter((r) => r.condition === 'train').sort((a, b) => a.order - b.order)) lines.push(`| ${r.run} | ${r.case} | ${r.outcome} | ${r.experience_writes} | ${fmt(r.run_ms / 60000)} | ${fmt(r.usd, 2)} |`)
writeFileSync(join(outDir, 'exp1-summary.md'), lines.join('\n') + '\n')

const cols = ['run', 'case', 'condition', 'order', 'started', 'ended', 'model', 'build', 'version', 'outcome', 'end', 'mandatory_failed', 'checks_passed', 'checks_total', 'tool_calls', 'tool_errors', 'experience_reads', 'experience_writes', 'run_ms', 'setup_ms', 'tokens_in', 'tokens_out', 'cache_read', 'cache_write', 'reasoning', 'usd', 'experience_hash_before', 'experience_hash_after', 'prompt_sha256', 'exe_sha256', 'kicad_cli', 'note']
const csv = [cols.join(',')]
for (const r of rows) {
  const v = { ...r, mandatory_failed: (r.mandatory_failed ?? []).join(';'), tokens_in: r.tokens?.inputTokens, tokens_out: r.tokens?.outputTokens, cache_read: r.tokens?.cacheRead, cache_write: r.tokens?.cacheWrite, reasoning: r.tokens?.reasoningTokens, experience_hash_before: r.experience_before?.hash, experience_hash_after: r.experience_after?.hash }
  csv.push(cols.map((k) => { const x = v[k]; const s = x == null ? '' : String(x); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }).join(','))
}
writeFileSync(join(outDir, 'exp1-runs.csv'), csv.join('\n') + '\n')
console.log(`summarise: ${runs.length} runs, ${diffs.length} paired cases; wrote results/exp1-summary.md and results/exp1-runs.csv`)
