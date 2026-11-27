// The runner. Takes the next pending run of an experiment through the installed app, checks the
// result and writes the ledger row. One run at a time; nothing else may use the IDE meanwhile.
//
//   node scripts/run-next.mjs --exp exp1              the next pending run
//   node scripts/run-next.mjs --exp exp1 --id T03     that run (must be pending)
//   node scripts/run-next.mjs --exp exp1 --all        run until the schedule is done or a STOP file appears in experiments/exp1/
//   node scripts/run-next.mjs --exp exp1 --status     where things stand
//   node scripts/run-next.mjs --exp exp1 --retry T03  add T03r1 to the schedule after a machine failure (sign-in lapse, crash)
//   node scripts/run-next.mjs --exp exp1 --check T03  re-run the acceptance checker on a finished run (keeps the report)
//   node scripts/run-next.mjs --exp exp1 --rescrub T03  copy the trace again and scrub the run folder again (after a scrub fix)
//
// What it does for experiment 1, per condition, before launching the app:
//   train       leaves %APPDATA%\pallas14-ide\experience\kicad as it is (the library grows run by run)
//   base        deletes that folder, so the app rewrites the empty skeleton at start
//   experience  deletes it and restores experiments/exp1/library/kicad (the frozen library)
// It hashes the folder before and after every run, copies it after each training run to
// library/after-<id>, and after the last training run to library/kicad (the frozen library).
// After every run it copies the IDE's conversation file (the full LLM trace: prompt, agent text,
// every tool call with its input, every tool result, cost, end reason) into runs/<id>/trace.jsonl,
// with the home path replaced by %USERPROFILE%, and records its line count and hash in the ledger.
// It then replaces the home path, in every spelling, in every text file of the run folder (report,
// log, check, the tools' outputs), so no personal path reaches the public repo. Nothing else changes.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync, execFileSync } from 'node:child_process'
import { checkWorkspace, findKicadCli } from './exp1/check-board.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const args = process.argv.slice(2)
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null }
const exp = arg('--exp') ?? 'exp1'
const expDir = join(root, 'experiments', exp)
const schedulePath = join(expDir, 'schedule.json')
const ledgerJsonl = join(expDir, 'ledger.jsonl')
const ledgerMd = join(expDir, 'ledger.md')
const EXE = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Pallas14', 'Pallas14.exe')
const USER_DATA = join(process.env.APPDATA ?? '', 'pallas14-ide')
const EXPERIENCE = join(USER_DATA, 'experience')
const CREDENTIALS = join(USER_DATA, 'vendor', 'claude', '.credentials.json')

/* ---------------- helpers ---------------- */

function sha256File(p) { return createHash('sha256').update(readFileSync(p)).digest('hex') }

/** One hash over a folder: sorted relative paths and their file hashes. Missing folder hashes as "absent". */
export function hashFolder(dir) {
  if (!existsSync(dir)) return { hash: 'absent', files: 0 }
  const files = []
  const walk = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else files.push(p) } }
  walk(dir)
  const h = createHash('sha256')
  for (const f of files) h.update(relative(dir, f).split('\\').join('/') + '\n' + sha256File(f) + '\n')
  return { hash: h.digest('hex'), files: files.length }
}

function readSchedule() { return JSON.parse(readFileSync(schedulePath, 'utf8')) }
function writeSchedule(s) { writeFileSync(schedulePath, JSON.stringify(s, null, 2) + '\n') }
function readLedger() { return existsSync(ledgerJsonl) ? readFileSync(ledgerJsonl, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] }

function writeLedgerMd(rows) {
  const lines = [`# Ledger of ${exp}`, '', 'One row per run, in the order they ran. Written by scripts/run-next.mjs from ledger.jsonl; do not edit by hand. Tokens are the vendor\'s totals for the run; USD is what the vendor reported (Anthropic reports it, OpenAI does not).', '',
    '| # | Run | Case | Condition | Started | Outcome | End | Failed checks | Tool calls | Errors | Exp reads | Exp writes | Trace lines | Minutes | Tokens in | Tokens out | Cache read | Cache write | USD | Note |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|']
  rows.forEach((r, i) => lines.push(`| ${i + 1} | ${r.run} | ${r.case} | ${r.condition} | ${r.started?.slice(0, 16) ?? ''} | ${r.outcome} | ${r.end ?? ''} | ${(r.mandatory_failed ?? []).join(', ')} | ${r.tool_calls ?? ''} | ${r.tool_errors ?? ''} | ${r.experience_reads ?? ''} | ${r.experience_writes ?? ''} | ${r.trace_lines ?? ''} | ${r.run_ms != null ? (r.run_ms / 60000).toFixed(1) : ''} | ${r.tokens?.inputTokens ?? ''} | ${r.tokens?.outputTokens ?? ''} | ${r.tokens?.cacheRead ?? ''} | ${r.tokens?.cacheWrite ?? ''} | ${r.usd != null ? r.usd.toFixed(2) : ''} | ${r.note ?? ''} |`))
  writeFileSync(ledgerMd, lines.join('\n') + '\n')
}

function appendLedger(row) {
  appendFileSync(ledgerJsonl, JSON.stringify(row) + '\n')
  writeLedgerMd(readLedger())
}

/** Replace the machine's home path with %USERPROFILE% in every spelling it takes in the files the IDE and its tools write. */
export function scrubText(text) {
  const home = process.env.USERPROFILE ?? ''
  if (!home) return text
  // Plain, JSON-escaped (doubled backslashes), JSON inside JSON (quadrupled) and forward slashes:
  // match the parts with any run of slashes between them.
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = home.split(/[\\/]+/).filter(Boolean).map(esc)
  const re = new RegExp(parts.join('(?:\\\\+|/)'), 'gi')
  text = text.replace(re, '%USERPROFILE%')
  // The Claude vendor folder names its project folders after the path with every separator as a
  // dash: C--Users-name-Documents-... Replace that form too.
  const dashed = home.replace(/:/g, '-').split(/[\\/]+/).filter(Boolean).join('-')
  return text.split(dashed).join('USERPROFILE')
}

const BINARY = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.zip', '.h5', '.vtu', '.msh', '.glb', '.raw', '.step', '.stp', '.fcstd', '.exe', '.dll', '.wrl', '.stl'])
const SKIP_DIRS = new Set(['.mcp-backups', '.pallas', '__pycache__', 'node_modules'])

/** Scrub every text file in a run folder in place. Returns the number of files changed. */
export function scrubRunFolder(dir) {
  let changed = 0
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (SKIP_DIRS.has(n)) continue
      const p = join(d, n)
      const st = statSync(p)
      if (st.isDirectory()) { walk(p); continue }
      if (BINARY.has((n.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase()) || st.size > 50 * 1024 * 1024) continue
      const text = readFileSync(p, 'utf8')
      const out = scrubText(text)
      if (out !== text) { writeFileSync(p, out); changed++ }
    }
  }
  if (existsSync(dir)) walk(dir)
  return changed
}

/** Copy the IDE's conversation file for this run into runs/<id>/trace.jsonl, with the home path scrubbed. */
export function saveTrace(conversationId, runDir) {
  if (!conversationId) return { trace_lines: 0, trace_sha256: null, trace_note: 'no conversation id in the report' }
  const src = join(USER_DATA, 'conversations', `${conversationId}.jsonl`)
  if (!existsSync(src)) return { trace_lines: 0, trace_sha256: null, trace_note: `conversation file missing: ${conversationId}` }
  const text = scrubText(readFileSync(src, 'utf8'))
  const dst = join(runDir, 'trace.jsonl')
  writeFileSync(dst, text)
  return { trace_lines: text.split('\n').filter(Boolean).length, trace_sha256: sha256File(dst), trace_note: null }
}

function status() {
  const s = readSchedule()
  const by = {}
  for (const r of s.runs) { by[r.condition] ??= {}; by[r.condition][r.status] = (by[r.condition][r.status] ?? 0) + 1 }
  const ledger = readLedger()
  const usd = ledger.reduce((a, r) => a + (r.usd ?? 0), 0)
  const minutes = ledger.reduce((a, r) => a + (r.run_ms ?? 0), 0) / 60000
  const next = s.runs.find((r) => r.status === 'pending')
  console.log(`${exp}: ${s.runs.length} runs scheduled`)
  for (const [c, m] of Object.entries(by)) console.log(`  ${c.padEnd(11)} ${Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  console.log(`  ledger rows ${ledger.length}, ${minutes.toFixed(0)} min of runs, $${usd.toFixed(2)} reported`)
  const outcomes = {}
  for (const r of ledger) { outcomes[r.condition] ??= {}; outcomes[r.condition][r.outcome] = (outcomes[r.condition][r.outcome] ?? 0) + 1 }
  for (const [c, m] of Object.entries(outcomes)) console.log(`  outcomes ${c.padEnd(11)} ${Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  console.log(next ? `  next: ${next.id} (${next.condition}, ${next.case})` : '  nothing pending')
  const ex = hashFolder(join(EXPERIENCE, 'kicad'))
  console.log(`  experience folder now: ${ex.files} files, ${ex.hash.slice(0, 12)}`)
}

/* ---------------- the experience folder, per condition ---------------- */

function prepareExperience(run) {
  const kicad = join(EXPERIENCE, 'kicad')
  if (run.condition === 'train') return
  rmSync(kicad, { recursive: true, force: true })
  if (run.condition === 'experience') {
    const frozen = join(expDir, 'library', 'kicad')
    if (!existsSync(frozen)) throw new Error(`The frozen library ${frozen} does not exist. Finish the training runs first.`)
    cpSync(frozen, kicad, { recursive: true })
  }
}

function snapshotExperience(run, schedule) {
  const kicad = join(EXPERIENCE, 'kicad')
  if (run.condition !== 'train' || !existsSync(kicad)) return
  const dest = join(expDir, 'library', `after-${run.id}`, 'kicad')
  rmSync(join(expDir, 'library', `after-${run.id}`), { recursive: true, force: true })
  cpSync(kicad, dest, { recursive: true })
  const remaining = schedule.runs.filter((r) => r.condition === 'train' && r.status === 'pending' && r.id !== run.id)
  if (remaining.length === 0) {
    const frozen = join(expDir, 'library', 'kicad')
    rmSync(frozen, { recursive: true, force: true })
    cpSync(kicad, frozen, { recursive: true })
    const sums = []
    const walk = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else sums.push(`${sha256File(p)}  ${relative(join(expDir, 'library'), p).split('\\').join('/')}`) } }
    walk(frozen)
    writeFileSync(join(expDir, 'library', 'SHA256SUMS'), sums.join('\n') + '\n')
    console.log(`run-next: the library is frozen in ${frozen} (${sums.length} files)`)
  }
}

/* ---------------- one run ---------------- */

function preflight() {
  if (!existsSync(EXE)) throw new Error(`The installed app is missing: ${EXE}`)
  if (!existsSync(CREDENTIALS)) throw new Error(`No Claude sign-in file at ${CREDENTIALS}. Sign in through the IDE window first.`)
  const list = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Pallas14.exe', '/NH'], { encoding: 'utf8' }).stdout ?? ''
  if (/Pallas14\.exe/i.test(list)) throw new Error('Pallas14.exe is running. Close the IDE window (and any other run) first; the experience folder is swapped under it.')
}

function runOne(run, schedule) {
  preflight()
  const runDir = join(expDir, 'runs', run.id)
  const runFile = join(runDir, 'run.json')
  if (!existsSync(runFile)) throw new Error(`No run file ${runFile}; run make-runs first.`)
  const spec = JSON.parse(readFileSync(runFile, 'utf8'))
  prepareExperience(run)
  const before = hashFolder(join(EXPERIENCE, 'kicad'))
  const kicadCli = findKicadCli()
  const cliVersion = execFileSync(kicadCli, ['version'], { encoding: 'utf8', windowsHide: true }).trim()
  const exeSha = sha256File(EXE)
  run.status = 'running'; run.started = new Date().toISOString(); writeSchedule(schedule)
  console.log(`run-next: ${run.id} (${run.condition}, ${run.case}) starting at ${run.started}; experience folder ${before.files} files ${before.hash.slice(0, 12)}`)

  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'PALLAS_SMOKE_KEY', 'ELECTRON_RUN_AS_NODE', 'PALLAS_KICAD_MCP']) delete env[k]
  const t0 = Date.now()
  const proc = spawnSync(EXE, ['--run', runFile], { env, encoding: 'utf8', maxBuffer: 1024 * 1024 * 256, timeout: ((spec.timeout_s ?? 3600) + 900) * 1000, windowsHide: true })
  writeFileSync(join(runDir, 'run.log'), (proc.stderr ?? '') + (proc.error ? `\nrunner: ${proc.error.message}\n` : ''))
  const ended = new Date().toISOString()
  const after = hashFolder(join(EXPERIENCE, 'kicad'))
  snapshotExperience(run, schedule)

  const reportPath = join(runDir, `${spec.name}.report.json`)
  const report = existsSync(reportPath) && statSync(reportPath).mtimeMs >= t0 ? JSON.parse(readFileSync(reportPath, 'utf8')) : null
  let check = null
  if (report) {
    const specPath = join(runDir, 'spec.json')
    const caseSpec = existsSync(specPath) ? JSON.parse(readFileSync(specPath, 'utf8')) : {}
    check = checkWorkspace(join(runDir, spec.workspace ?? 'workspace'), caseSpec, report)
    writeFileSync(join(runDir, 'check.json'), JSON.stringify(check, null, 2) + '\n')
  }
  const trace = saveTrace(report?.conversationId, runDir)
  const scrubbed = scrubRunFolder(runDir)
  const calls = report?.toolCalls ?? []
  const expReads = calls.filter((c) => c.name === 'experience_read' || c.name === 'experience_list')
  const expWrites = calls.filter((c) => c.name === 'experience_write' || c.name === 'experience_edit')
  const row = {
    run: run.id, case: run.case, condition: run.condition, order: run.order, experiment: exp,
    started: run.started, ended, exit_code: proc.status, exe_sha256: exeSha, build: report?.build ?? null, version: report?.version ?? null,
    model: report?.model ?? null, provider: report?.provider ?? null, prompt_sha256: run.prompt_sha256,
    experience_before: before, experience_after: after,
    timed_out: report?.timedOut ?? null, end: report ? `${report.end?.reason ?? 'none'}${report.end?.message ? ': ' + String(report.end.message).slice(0, 80) : ''}` : 'no report',
    outcome: check?.outcome ?? 'machine', mandatory_failed: check?.mandatory_failed ?? [], checks_passed: check?.passed ?? null, checks_total: check?.total ?? null,
    tool_calls: calls.length, tool_errors: (report?.toolErrors ?? []).length,
    experience_reads: expReads.length, experience_read_files: expReads.map((c) => c.firstLine?.slice(0, 60)),
    experience_writes: expWrites.length,
    run_ms: report?.runMs ?? Date.now() - t0, setup_ms: report?.setupMs ?? null,
    tokens: report?.cost?.total ?? null, usd: report?.cost?.totalUsd ?? null,
    conversation_id: report?.conversationId ?? null, trace_lines: trace.trace_lines, trace_sha256: trace.trace_sha256, scrubbed_files: scrubbed, kicad_cli: cliVersion,
    note: [report ? null : `no report written; exit ${proc.status}${proc.error ? ', ' + proc.error.message : ''}`, trace.trace_note].filter(Boolean).join('; ') || null,
  }
  appendLedger(row)
  run.status = report ? 'done' : 'crashed'; run.ended = ended; run.outcome = row.outcome; writeSchedule(schedule)
  console.log(`run-next: ${run.id} ${row.outcome}${row.mandatory_failed.length ? ' (' + row.mandatory_failed.join(', ') + ')' : ''}; ${(row.run_ms / 60000).toFixed(1)} min, ${calls.length} tool calls, $${row.usd?.toFixed(2) ?? '?'}; experience folder ${after.files} files ${after.hash.slice(0, 12)}`)
  return row
}

/* ---------------- commands ---------------- */

function main() {
  if (!existsSync(schedulePath)) throw new Error(`No schedule at ${schedulePath}.`)
  if (args.includes('--status')) return status()
  const schedule = readSchedule()
  const retry = arg('--retry')
  if (retry) {
    const orig = schedule.runs.find((r) => r.id === retry)
    if (!orig) throw new Error(`No run ${retry}`)
    const n = schedule.runs.filter((r) => r.id.startsWith(retry + 'r')).length + 1
    const id = `${retry}r${n}`
    const clone = { ...orig, id, status: 'pending', started: null, ended: null, outcome: null, retry_of: retry, order: orig.order + n / 10 }
    const idx = schedule.runs.findIndex((r) => r.id === retry)
    schedule.runs.splice(idx + n, 0, clone)
    const src = join(expDir, 'runs', retry), dst = join(expDir, 'runs', id)
    mkdirSync(dst, { recursive: true })
    const rj = JSON.parse(readFileSync(join(src, 'run.json'), 'utf8')); rj.name = id
    writeFileSync(join(dst, 'run.json'), JSON.stringify(rj, null, 2) + '\n')
    if (existsSync(join(src, 'spec.json'))) cpSync(join(src, 'spec.json'), join(dst, 'spec.json'))
    writeSchedule(schedule)
    console.log(`run-next: added ${id} after ${retry}; the original row stays. Say why in docs/progress.md.`)
    return
  }
  const recheck = arg('--check')
  if (recheck) {
    const runDir = join(expDir, 'runs', recheck)
    const rj = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'))
    const report = JSON.parse(readFileSync(join(runDir, `${rj.name}.report.json`), 'utf8'))
    const caseSpec = existsSync(join(runDir, 'spec.json')) ? JSON.parse(readFileSync(join(runDir, 'spec.json'), 'utf8')) : {}
    const check = checkWorkspace(join(runDir, rj.workspace ?? 'workspace'), caseSpec, report)
    writeFileSync(join(runDir, 'check.json'), JSON.stringify(check, null, 2) + '\n')
    const rows = readLedger()
    const row = rows.find((r) => r.run === recheck)
    if (row) { row.outcome = check.outcome; row.mandatory_failed = check.mandatory_failed; row.checks_passed = check.passed; row.checks_total = check.total; row.rechecked = new Date().toISOString(); writeFileSync(ledgerJsonl, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); writeLedgerMd(rows) }
    console.log(`run-next: ${recheck} rechecked: ${check.outcome}`)
    return
  }
  const rescrub = arg('--rescrub')
  if (rescrub) {
    // Copy the trace again from the IDE's conversation file and scrub the run folder again (after a
    // scrub fix); the ledger row gets the new trace hash and a rescrubbed time.
    const runDir = join(expDir, 'runs', rescrub)
    const rj = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'))
    const report = JSON.parse(readFileSync(join(runDir, `${rj.name}.report.json`), 'utf8'))
    const trace = saveTrace(report.conversationId, runDir)
    const scrubbed = scrubRunFolder(runDir)
    const rows = readLedger()
    const row = rows.find((r) => r.run === rescrub)
    if (row) { row.trace_lines = trace.trace_lines; row.trace_sha256 = trace.trace_sha256; row.scrubbed_files = (row.scrubbed_files ?? 0) + scrubbed; row.rescrubbed = new Date().toISOString(); writeFileSync(ledgerJsonl, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); writeLedgerMd(rows) }
    console.log(`run-next: ${rescrub} rescrubbed: trace ${trace.trace_lines} lines ${trace.trace_sha256?.slice(0, 12) ?? ''}, ${scrubbed} files changed ${trace.trace_note ?? ''}`)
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
      if (existsSync(join(expDir, 'STOP'))) { console.log('run-next: STOP file found, stopping'); return }
      const [r, s] = pick()
      if (!r) { console.log('run-next: schedule done'); return }
      runOne(r, s)
    }
  }
  const [r, s] = pick()
  if (!r) { console.log('run-next: nothing pending'); return }
  runOne(r, s)
}

main()
