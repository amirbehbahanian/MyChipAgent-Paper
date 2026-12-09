// Experiment 2: the ledger summarised for the paper.
//
//   node scripts/exp2/summarise.mjs     writes results/exp2-summary.md and results/exp2-runs.csv
//
// One row per task (a retry replaces its original in the table; the original stays in the
// ledger): tools, pass, the failed rules, time, tool calls, tokens, dollars.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const ledgerPath = join(root, 'experiments', 'exp2', 'ledger.jsonl')
const outDir = join(root, 'results')
mkdirSync(outDir, { recursive: true })
const rows = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
const latest = {}
for (const r of rows) latest[r.run.replace(/r\d+$/, '')] = r
const runs = Object.values(latest)
const fmt = (x, d = 1) => (x == null ? '' : Number(x).toFixed(d))

const lines = ['# Experiment 2: summary', '', `Made ${new Date().toISOString()} from experiments/exp2/ledger.jsonl (${rows.length} rows, ${runs.length} tasks after retries). Written by scripts/exp2/summarise.mjs.`, '']
for (const part of ['A', 'B', 'C']) {
  const rs = runs.filter((r) => r.part === part)
  lines.push(`- Part ${part}: ${rs.filter((r) => r.outcome === 'pass').length} of ${rs.length} run tasks pass.`)
}
const usd = rows.reduce((a, r) => a + (r.usd ?? 0), 0)
const min = rows.reduce((a, r) => a + (r.run_ms ?? 0), 0) / 60000
lines.push(`- Spend: $${usd.toFixed(2)} reported over ${min.toFixed(0)} minutes, every ledger row (the 0.1.2 rows a rerun replaced included).`, '')
lines.push('| Task | Version | Tools | Pass | Rules passed | Failed rules | Minutes | Tool calls | Tool errors | Tokens out | USD |', '|---|---|---|---|---|---|---|---|---|---|---|')
for (const r of runs) lines.push(`| ${r.run} | ${r.version ?? ''} | ${(r.tools ?? []).join(' + ')} | ${r.outcome} | ${r.rules_passed ?? ''}/${r.rules_total ?? ''} | ${(r.failed_rules ?? []).join(', ')} | ${fmt(r.run_ms / 60000)} | ${r.tool_calls ?? ''} | ${r.tool_errors ?? ''} | ${r.tokens?.outputTokens ?? ''} | ${r.usd != null ? r.usd.toFixed(2) : ''} |`)
writeFileSync(join(outDir, 'exp2-summary.md'), lines.join('\n') + '\n')
const head = ['run', 'part', 'tools', 'outcome', 'rules_passed', 'rules_total', 'failed_rules', 'minutes', 'tool_calls', 'tool_errors', 'tokens_in', 'tokens_out', 'cache_read', 'cache_write', 'usd', 'version']
const csv = [head.join(',')]
for (const r of runs) csv.push([r.run, r.part, (r.tools ?? []).join('+'), r.outcome, r.rules_passed, r.rules_total, (r.failed_rules ?? []).join('+'), fmt(r.run_ms / 60000, 2), r.tool_calls, r.tool_errors, r.tokens?.inputTokens, r.tokens?.outputTokens, r.tokens?.cacheRead, r.tokens?.cacheWrite, r.usd, r.version].map((v) => v ?? '').join(','))
writeFileSync(join(outDir, 'exp2-runs.csv'), csv.join('\n') + '\n')
console.log(`summarise: ${runs.length} tasks; results/exp2-summary.md and results/exp2-runs.csv written`)
