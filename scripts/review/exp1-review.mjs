// Experiment 1: the review before the paper. Reads every record and re-derives what it can,
// independently of the runner that wrote it. Writes results/exp1-review.json and prints a summary.
//
//   node scripts/review/exp1-review.mjs [--no-recheck]
//
// For every ledger row:
//   - the run file's prompt hashes to the ledger's and the schedule's prompt_sha256;
//   - the report exists, names the same conversation, model and version as the ledger;
//   - trace.jsonl hashes to the ledger's trace_sha256 and its last cost event equals the ledger's USD;
//   - the experience folder hashes fit the condition (training chains run to run; base starts
//     absent and ends at the skeleton; experience is the frozen library before and after, 0 writes);
//   - the board checker, re-run now on the run's workspace (unchanged code), gives the same outcome
//     and the same failed checks as check.json and the ledger.
// Then the primary result is recomputed from the rows: full counts per condition, the paired
// table, and the exact sign test.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { checkWorkspace } from '../exp1/check-board.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const exp = join(root, 'experiments', 'exp1')
const recheck = !process.argv.includes('--no-recheck')
const sha = (b) => createHash('sha256').update(b).digest('hex')
const rows = readFileSync(join(exp, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const schedule = JSON.parse(readFileSync(join(exp, 'schedule.json'), 'utf8'))
const sched = Object.fromEntries(schedule.runs.map((r) => [r.id, r]))
const FROZEN = 'a0efe12cf4bf', SKELETON = '0007f5cff15c'

const out = []
let prevTrainAfter = null
for (const r of rows) {
  const dir = join(exp, 'runs', r.run)
  const issues = []
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'))
  const ph = sha(run.prompt)
  if (ph !== r.prompt_sha256) issues.push('prompt hash differs from ledger')
  if (sched[r.run]?.prompt_sha256 !== ph) issues.push('prompt hash differs from schedule')
  const rp = join(dir, `${r.run}.report.json`)
  const report = existsSync(rp) ? JSON.parse(readFileSync(rp, 'utf8')) : null
  if (!report) issues.push('no report')
  else {
    if (report.conversationId !== r.conversation_id) issues.push('conversation id differs')
    if (report.model !== r.model) issues.push('model differs')
    if (report.version !== r.version) issues.push('version differs')
  }
  const tp = join(dir, 'trace.jsonl')
  let traceUsd = null
  if (!existsSync(tp)) issues.push('no trace')
  else {
    const buf = readFileSync(tp)
    if (sha(buf) !== r.trace_sha256) issues.push('trace hash differs from ledger')
    const costs = buf.toString('utf8').split('\n').filter((l) => l.includes('"type":"cost"')).map((l) => JSON.parse(l))
    traceUsd = costs.length ? costs[costs.length - 1].totalUsd ?? null : null
    if (r.usd != null && traceUsd != null && Math.abs(traceUsd - r.usd) > 0.005) issues.push(`trace USD ${traceUsd} differs from ledger ${r.usd}`)
  }
  const hb = r.experience_before?.hash?.slice(0, 12), ha = r.experience_after?.hash?.slice(0, 12)
  if (r.condition === 'experience' && (hb !== FROZEN || ha !== FROZEN || r.experience_writes)) issues.push(`experience folder ${hb} -> ${ha}, writes ${r.experience_writes}`)
  if (r.condition === 'base' && (hb !== 'absent' || ha !== SKELETON || r.experience_writes)) issues.push(`base folder ${hb} -> ${ha}, writes ${r.experience_writes}`)
  if (r.condition === 'train') {
    if (prevTrainAfter && hb !== prevTrainAfter) issues.push(`training chain broken: before ${hb}, previous after ${prevTrainAfter}`)
    prevTrainAfter = ha
  }
  const ck = JSON.parse(readFileSync(join(dir, 'check.json'), 'utf8'))
  if (ck.outcome !== r.outcome) issues.push(`check.json ${ck.outcome} vs ledger ${r.outcome}`)
  let again = null
  if (recheck) {
    const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8'))
    again = checkWorkspace(join(dir, run.workspace ?? 'workspace'), spec, report)
    if (again.outcome !== r.outcome) issues.push(`recheck ${again.outcome} vs ledger ${r.outcome}`)
    const a = [...again.mandatory_failed].sort().join(','), b = [...(r.mandatory_failed ?? [])].sort().join(',')
    if (a !== b) issues.push(`recheck failed [${a}] vs ledger [${b}]`)
  }
  out.push({ run: r.run, case: r.case, condition: r.condition, version: r.version, outcome: r.outcome, checks: `${r.checks_passed}/${r.checks_total}`, usd: r.usd, trace_usd: traceUsd, minutes: +(r.run_ms / 60000).toFixed(1), experience: `${hb} -> ${ha}`, writes: r.experience_writes, reads: r.experience_reads, recheck: again ? { outcome: again.outcome, failed: again.mandatory_failed, passed: again.passed, total: again.total } : null, issues })
  process.stderr.write(`${r.run} ${issues.length ? 'ISSUES: ' + issues.join('; ') : 'ok'}\n`)
}

// The primary result, from the rows.
const test = out.filter((r) => r.condition !== 'train')
const byCase = {}
for (const r of test) (byCase[r.case] ??= {})[r.condition] = r
let eOnly = 0, bOnly = 0, both = 0, neither = 0
for (const c of Object.values(byCase)) {
  const e = c.experience?.outcome === 'full', b = c.base?.outcome === 'full'
  if (e && b) both++; else if (e) eOnly++; else if (b) bOnly++; else neither++
}
const n = eOnly + bOnly
const binom = (k, n) => { let s = 0; for (let i = k; i <= n; i++) { let c = 1; for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1); s += c } return s / 2 ** n }
const summary = {
  reviewed: new Date().toISOString(),
  rows: out.length,
  rows_with_issues: out.filter((r) => r.issues.length).map((r) => ({ run: r.run, issues: r.issues })),
  full: Object.fromEntries(['train', 'base', 'experience'].map((c) => [c, out.filter((r) => r.condition === c && r.outcome === 'full').length])),
  checks_passed: Object.fromEntries(['base', 'experience'].map((c) => { const xs = test.filter((r) => r.condition === c); return [c, `${xs.reduce((a, r) => a + +r.checks.split('/')[0], 0)}/${xs.reduce((a, r) => a + +r.checks.split('/')[1], 0)}`] })),
  pairs: { both_full: both, experience_only: eOnly, base_only: bOnly, neither },
  sign_test: { discordant: n, one_sided_p: n ? binom(eOnly, n) : null, two_sided_p: n ? Math.min(1, 2 * binom(Math.max(eOnly, bOnly), n)) : null },
  runs: out,
}
writeFileSync(join(root, 'results', 'exp1-review.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify({ ...summary, runs: undefined }, null, 2))
