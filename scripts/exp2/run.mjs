// Experiment 2: the runner. Takes the next pending task through the installed app, checks it
// against its pass rule and writes the ledger row. One run at a time.
//
//   node scripts/exp2/run.mjs              the next pending run
//   node scripts/exp2/run.mjs --id A4      that run (must be pending)
//   node scripts/exp2/run.mjs --all        run until the schedule is done or experiments/exp2/STOP exists
//   node scripts/exp2/run.mjs --status     where things stand
//   node scripts/exp2/run.mjs --retry A4   add A4r1 to the schedule after a machine failure
//   node scripts/exp2/run.mjs --check A4   re-run the pass-rule checker on a finished run (keeps the report)
//
// Separate from scripts/run-next.mjs on purpose: experiment 1's runner, records and library are
// not touched. It reuses that runner's helpers (hash, scrub, trace copy) by import only.
//
// Before every run it deletes all five tool experience folders under
// %APPDATA%\pallas14-ide\experience (kicad, freecad, ngspice, elmer, openems), so every run starts
// the way a fresh install does; the app writes its empty skeletons at start. It hashes each
// folder before and after the run. It never restores experiment 1's library: experiment 1 is
// finished, and its frozen library lives in experiments/exp1/library/.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync, execFileSync } from 'node:child_process'
import { findKicadCli } from '../exp1/check-board.mjs'
import { hashFolder, scrubRunFolder, saveTrace } from './shared.mjs'
import { checkRun } from './check-task.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const args = process.argv.slice(2)
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null }
const exp = 'exp2'
const expDir = join(root, 'experiments', exp)
const schedulePath = join(expDir, 'schedule.json')
const ledgerJsonl = join(expDir, 'ledger.jsonl')
const ledgerMd = join(expDir, 'ledger.md')
const EXE = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Pallas14', 'Pallas14.exe')
const USER_DATA = join(process.env.APPDATA ?? '', 'pallas14-ide')
const EXPERIENCE = join(USER_DATA, 'experience')
const CREDENTIALS = join(USER_DATA, 'vendor', 'claude', '.credentials.json')
const TOOLS = ['kicad', 'freecad', 'ngspice', 'elmer', 'openems']

function sha256File(p) { return createHash('sha256').update(readFileSync(p)).digest('hex') }
function readSchedule() { return JSON.parse(readFileSync(schedulePath, 'utf8')) }
function writeSchedule(s) { writeFileSync(schedulePath, JSON.stringify(s, null, 2) + '\n') }
function readLedger() { return existsSync(ledgerJsonl) ? readFileSync(ledgerJsonl, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] }
const hashAll = () => Object.fromEntries(TOOLS.map((t) => { const h = hashFolder(join(EXPERIENCE, t)); return [t, { hash: h.hash.slice(0, 12), files: h.files }] }))

function writeLedgerMd(rows) {
  const lines = ['# Ledger of exp2', '', 'One row per run, in the order they ran. Written by scripts/exp2/run.mjs from ledger.jsonl; do not edit by hand. Pass is the task\'s pass rule as checked by scripts/exp2/check-task.mjs (see check.json in the run folder). USD is what the vendor reported.', '',
    '| # | Run | Tools | Started | Pass | Failed rules | End | Tool calls | Errors | Minutes | Tokens in | Tokens out | Cache read | Cache write | USD | Note |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|']
  rows.forEach((r, i) => lines.push(`| ${i + 1} | ${r.run} | ${(r.tools ?? []).join(' + ')} | ${r.started?.slice(0, 16) ?? ''} | ${r.outcome} | ${(r.failed_rules ?? []).join(', ')} | ${r.end ?? ''} | ${r.tool_calls ?? ''} | ${r.tool_errors ?? ''} | ${r.run_ms != null ? (r.run_ms / 60000).toFixed(1) : ''} | ${r.tokens?.inputTokens ?? ''} | ${r.tokens?.outputTokens ?? ''} | ${r.tokens?.cacheRead ?? ''} | ${r.tokens?.cacheWrite ?? ''} | ${r.usd != null ? r.usd.toFixed(2) : ''} | ${r.note ?? ''} |`))
  writeFileSync(ledgerMd, lines.join('\n') + '\n')
}
function appendLedger(row) { appendFileSync(ledgerJsonl, JSON.stringify(row) + '\n'); writeLedgerMd(readLedger()) }

function status() {
  const s = readSchedule()
  const ledger = readLedger()
  const by = {}
  for (const r of s.runs) by[r.status] = (by[r.status] ?? 0) + 1
  const usd = ledger.reduce((a, r) => a + (r.usd ?? 0), 0)
  const minutes = ledger.reduce((a, r) => a + (r.run_ms ?? 0), 0) / 60000
  const pass = ledger.filter((r) => r.outcome === 'pass').length
  const next = s.runs.find((r) => r.status === 'pending')
  console.log(`exp2: ${s.runs.length} runs scheduled; ${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  console.log(`  ledger rows ${ledger.length}, pass ${pass}, ${minutes.toFixed(0)} min of runs, $${usd.toFixed(2)} reported`)
  console.log(next ? `  next: ${next.id} (${next.tools.join(' + ')})` : '  nothing pending')
}

function preflight() {
  if (!existsSync(EXE)) throw new Error(`The installed app is missing: ${EXE}`)
  if (!existsSync(CREDENTIALS)) throw new Error(`No Claude sign-in file at ${CREDENTIALS}. Sign in through the IDE window first.`)
  const list = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Pallas14.exe', '/NH'], { encoding: 'utf8' }).stdout ?? ''
  if (/Pallas14\.exe/i.test(list)) throw new Error('Pallas14.exe is running. Close the IDE window (and any other run) first; the experience folders are deleted under it.')
}

function runOne(run, schedule) {
  preflight()
  const runDir = join(expDir, 'runs', run.id)
  const runFile = join(runDir, 'run.json')
  if (!existsSync(runFile)) throw new Error(`No run file ${runFile}; run scripts/exp2/make-runs.mjs first.`)
  const spec = JSON.parse(readFileSync(runFile, 'utf8'))
  for (const t of TOOLS) rmSync(join(EXPERIENCE, t), { recursive: true, force: true })
  const before = hashAll()
  let cliVersion = null
  try { cliVersion = execFileSync(findKicadCli(), ['version'], { encoding: 'utf8', windowsHide: true }).trim() } catch { /* recorded as null */ }
  const exeSha = sha256File(EXE)
  run.status = 'running'; run.started = new Date().toISOString(); writeSchedule(schedule)
  console.log(`exp2: ${run.id} (${run.tools.join(' + ')}) starting at ${run.started}; experience folders deleted`)

  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'PALLAS_SMOKE_KEY', 'ELECTRON_RUN_AS_NODE', 'PALLAS_KICAD_MCP']) delete env[k]
  const t0 = Date.now()
  const proc = spawnSync(EXE, ['--run', runFile], { env, encoding: 'utf8', maxBuffer: 1024 * 1024 * 256, timeout: ((spec.timeout_s ?? 3600) + 900) * 1000, windowsHide: true })
  writeFileSync(join(runDir, 'run.log'), (proc.stderr ?? '') + (proc.error ? `\nrunner: ${proc.error.message}\n` : ''))
  const ended = new Date().toISOString()
  const after = hashAll()

  const reportPath = join(runDir, `${spec.name}.report.json`)
  const report = existsSync(reportPath) && statSync(reportPath).mtimeMs >= t0 ? JSON.parse(readFileSync(reportPath, 'utf8')) : null
  const trace = saveTrace(report?.conversationId, runDir)
  let check = null
  // A run that never reached the model (sign-in lapsed, backend error before the first token) is
  // a machine failure, not a task failure: no check, outcome machine, retry under a new id.
  const noModel = report && report.end?.reason === 'error' && (report.toolCalls ?? []).length === 0 && !(report.cost?.total?.outputTokens > 0)
  if (report && !noModel) {
    check = checkRun(runDir)
    writeFileSync(join(runDir, 'check.json'), JSON.stringify(check, null, 2) + '\n')
  }
  const scrubbed = scrubRunFolder(runDir)
  const calls = report?.toolCalls ?? []
  const byTool = {}
  for (const c of calls) { const t = toolOf(c.name); byTool[t] = (byTool[t] ?? 0) + 1 }
  const row = {
    run: run.id, part: run.part, tools: run.tools, order: run.order, experiment: exp,
    started: run.started, ended, exit_code: proc.status, exe_sha256: exeSha, build: report?.build ?? null, version: report?.version ?? null,
    model: report?.model ?? null, provider: report?.provider ?? null, prompt_sha256: run.prompt_sha256,
    experience_before: before, experience_after: after,
    timed_out: report?.timedOut ?? null, end: report ? `${report.end?.reason ?? 'none'}${report.end?.message ? ': ' + String(report.end.message).slice(0, 80) : ''}` : 'no report',
    outcome: check ? (check.pass ? 'pass' : 'fail') : 'machine', failed_rules: check?.failed ?? [], rules_passed: check?.passed ?? null, rules_total: check?.total ?? null,
    tool_calls: calls.length, tool_calls_by_tool: byTool, tool_errors: (report?.toolErrors ?? []).length,
    run_ms: report?.runMs ?? Date.now() - t0, setup_ms: report?.setupMs ?? null,
    tokens: report?.cost?.total ?? null, usd: report?.cost?.totalUsd ?? null,
    conversation_id: report?.conversationId ?? null, trace_lines: trace.trace_lines, trace_sha256: trace.trace_sha256, scrubbed_files: scrubbed, kicad_cli: cliVersion,
    note: [report ? null : `no report written; exit ${proc.status}${proc.error ? ', ' + proc.error.message : ''}`, noModel ? `the model was never reached: ${report.end?.message ?? ''}` : null, trace.trace_note].filter(Boolean).join('; ') || null,
  }
  appendLedger(row)
  if (noModel) { run.status = 'crashed'; run.ended = ended; run.outcome = 'machine'; writeSchedule(schedule); throw new Error(`${run.id}: the model was never reached (${report.end?.message}). Fix the machine (sign in through the IDE window, then close it), then --retry ${run.id}.`) }
  run.status = report ? 'done' : 'crashed'; run.ended = ended; run.outcome = row.outcome; writeSchedule(schedule)
  console.log(`exp2: ${run.id} ${row.outcome}${row.failed_rules.length ? ' (' + row.failed_rules.join(', ') + ')' : ''}; ${(row.run_ms / 60000).toFixed(1)} min, ${calls.length} tool calls, $${row.usd?.toFixed(2) ?? '?'}`)
  return row
}

export function toolOf(name) {
  if (/^ngspice_/.test(name)) return 'ngspice'
  if (/^elmer_/.test(name)) return 'elmer'
  if (/^openems_/.test(name)) return 'openems'
  if (/^freecad_|^execute_code|^create_document|^create_object|^edit_object|^delete_object|^get_objects?|^get_view|^insert_part|^get_parts_list|^list_documents|^save_document|^export_/.test(name)) return 'freecad'
  if (/^experience_/.test(name)) return 'experience'
  if (/^set_plan$|^set_stage$/.test(name)) return 'ide'
  return 'kicad'
}

function main() {
  if (!existsSync(schedulePath)) throw new Error(`No schedule at ${schedulePath}. Run scripts/exp2/make-runs.mjs first.`)
  if (args.includes('--status')) return status()
  const schedule = readSchedule()
  const retry = arg('--retry')
  if (retry) {
    const orig = schedule.runs.find((r) => r.id === retry)
    if (!orig) throw new Error(`No run ${retry}`)
    const n = schedule.runs.filter((r) => r.id.startsWith(retry + 'r')).length + 1
    const id = `${retry}r${n}`
    const clone = { ...orig, id, status: 'pending', started: null, ended: null, outcome: null, retry_of: retry, order: orig.order + n / 10 }
    schedule.runs.splice(schedule.runs.findIndex((r) => r.id === retry) + n, 0, clone)
    const src = join(expDir, 'runs', retry), dst = join(expDir, 'runs', id)
    mkdirSync(dst, { recursive: true })
    const rj = JSON.parse(readFileSync(join(src, 'run.json'), 'utf8')); rj.name = id
    writeFileSync(join(dst, 'run.json'), JSON.stringify(rj, null, 2) + '\n')
    cpSync(join(src, 'task.json'), join(dst, 'task.json'))
    writeSchedule(schedule)
    console.log(`exp2: added ${id} after ${retry}; the original row stays. Say why in docs/progress.md.`)
    return
  }
  const recheck = arg('--check')
  if (recheck) {
    const runDir = join(expDir, 'runs', recheck)
    const check = checkRun(runDir)
    writeFileSync(join(runDir, 'check.json'), JSON.stringify(check, null, 2) + '\n')
    scrubRunFolder(runDir)
    const rows = readLedger()
    const row = rows.find((r) => r.run === recheck)
    if (row) { row.outcome = check.pass ? 'pass' : 'fail'; row.failed_rules = check.failed; row.rules_passed = check.passed; row.rules_total = check.total; row.rechecked = new Date().toISOString(); writeFileSync(ledgerJsonl, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); writeLedgerMd(rows) }
    console.log(`exp2: ${recheck} rechecked: ${check.pass ? 'pass' : 'fail'}${check.failed.length ? ' (' + check.failed.join(', ') + ')' : ''}`)
    return
  }
  const rescrub = arg('--rescrub')
  if (rescrub) {
    // Scrub the run folder again after a scrub fix; the ledger row gets the new trace hash.
    const runDir = join(expDir, 'runs', rescrub)
    const n = scrubRunFolder(runDir)
    const tp = join(runDir, 'trace.jsonl')
    const rows = readLedger()
    const row = rows.find((r) => r.run === rescrub)
    if (row && existsSync(tp)) { row.trace_sha256 = sha256File(tp); row.scrubbed_files = (row.scrubbed_files ?? 0) + n; row.rescrubbed = new Date().toISOString(); writeFileSync(ledgerJsonl, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); writeLedgerMd(rows) }
    console.log(`exp2: ${rescrub} rescrubbed: ${n} files changed`)
    return
  }
  const id = arg('--id')
  const pick = () => {
    const s = readSchedule()
    const r = id ? s.runs.find((x) => x.id === id) : s.runs.find((x) => x.status === 'pending')
    if (id && !r) throw new Error(`No run ${id}`)
    if (id && r.status !== 'pending') throw new Error(`${id} is ${r.status}, not pending`)
    return [r, s]
  }
  if (args.includes('--all')) {
    for (;;) {
      if (existsSync(join(expDir, 'STOP'))) { console.log('exp2: STOP file found, stopping'); return }
      const [r, s] = pick()
      if (!r) { console.log('exp2: schedule done'); return }
      runOne(r, s)
    }
  }
  const [r, s] = pick()
  if (!r) { console.log('exp2: nothing pending'); return }
  runOne(r, s)
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) main()
