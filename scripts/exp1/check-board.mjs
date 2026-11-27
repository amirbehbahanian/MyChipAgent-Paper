// Experiment 1: the acceptance test, run outside the agent, the same for every condition.
//
//   node scripts/exp1/check-board.mjs experiments/exp1/runs/T01          writes T01/check.json
//   node scripts/exp1/check-board.mjs --workspace <folder> [--spec spec.json]   dry run, prints only
//
// Generic mandatory checks (every case): the project, schematic and board files exist; at
// least 3 footprints, 2 nets and 1 track; ERC reports no errors; DRC reports no violations and
// no unconnected items; gerbers, a drill file and a schematic PDF were exported.
// Generic graded checks: a bill of materials and a position file were exported.
// Task-specific checks come from the case's spec.json (see experiments/exp1/cases.json).
//
// Outcome: full (every mandatory check passes), partial (a board exists, a mandatory check
// fails), asked (no board, the reply ends with a question), budget (no board, the run hit the
// turn budget or the clock), failure (no board, other reason).
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, basename, extname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

export function findKicadCli() {
  const roots = [join(process.env.LOCALAPPDATA ?? '', 'Programs', 'KiCad'), 'C:\\Program Files\\KiCad']
  for (const r of roots) {
    if (!existsSync(r)) continue
    for (const v of readdirSync(r).sort().reverse()) {
      const p = join(r, v, 'bin', 'kicad-cli.exe')
      if (existsSync(p)) return p
    }
  }
  throw new Error('kicad-cli.exe not found under the KiCAD install roots.')
}

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

function cliJson(cli, args) {
  const tmp = mkdtempSync(join(tmpdir(), 'pallas-check-'))
  const out = join(tmp, 'report.json')
  let stdout = ''
  try {
    stdout = execFileSync(cli, [...args, '-o', out], { encoding: 'utf8', timeout: 300000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    stdout = String(e.stdout ?? '') + String(e.stderr ?? '')
  }
  const json = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null
  rmSync(tmp, { recursive: true, force: true })
  return { json, stdout }
}

/** Facts read from the board file's text. */
export function boardFacts(pcbText) {
  const copper = (pcbText.match(/^\s*\(\d+\s+"[^"]+\.Cu"\s+(signal|power|mixed|jumper)/gm) ?? []).length
  const footprints = [...pcbText.matchAll(/\(footprint\s+"([^"]*)"[\s\S]*?\(layer\s+"([FB])\.Cu"\)[\s\S]*?\(property\s+"Reference"\s+"([^"]*)"/g)].map((m) => ({ lib: m[1], side: m[2], ref: m[3] }))
  const tracks = (pcbText.match(/\(segment\s/g) ?? []).length + (pcbText.match(/\(arc\s+\(start/g) ?? []).length
  // KiCAD 9 lists nets as (net 1 "GND"); KiCAD 10 (file version 20260206) has no net table and names
  // the net on each pad and segment as (net "GND"). Count distinct non-empty names in either form.
  const netNames = new Set([...pcbText.matchAll(/\(net\s+(?:\d+\s+)?"([^"]*)"\)/g)].map((m) => m[1]).filter(Boolean))
  const nets = netNames.size
  const xs = [], ys = []
  for (const m of pcbText.matchAll(/\(gr_(?:line|rect|arc|circle|poly)\b([\s\S]*?)\(layer\s+"Edge\.Cuts"\)/g)) {
    for (const c of m[1].matchAll(/\((?:start|end|mid|center|xy)\s+(-?[\d.]+)\s+(-?[\d.]+)\)/g)) { xs.push(Number(c[1])); ys.push(Number(c[2])) }
  }
  const outline = xs.length ? { w: Number((Math.max(...xs) - Math.min(...xs)).toFixed(2)), h: Number((Math.max(...ys) - Math.min(...ys)).toFixed(2)) } : null
  const refPrefix = (ref) => (ref.match(/^[A-Za-z]+/) ?? [''])[0]
  const refs = {}
  for (const f of footprints) refs[refPrefix(f.ref)] = (refs[refPrefix(f.ref)] ?? 0) + 1
  const mountingHoles = footprints.filter((f) => /mounting|hole/i.test(f.lib) || /^(H|MH)\d/.test(f.ref)).length
  return { copper_layers: copper, footprints: footprints.length, footprints_bottom: footprints.filter((f) => f.side === 'B').length, tracks, nets, outline, refs, mounting_holes: mountingHoles }
}

function specCheck(check, facts, projects) {
  const c = { ...check, pass: false, measured: null }
  switch (check.type) {
    case 'layers_exact': c.measured = facts.copper_layers; c.pass = facts.copper_layers === check.n; break
    case 'layers_min': c.measured = facts.copper_layers; c.pass = facts.copper_layers >= check.n; break
    case 'outline_max_mm': c.measured = facts.outline; c.pass = Boolean(facts.outline) && ((facts.outline.w <= check.w + 0.01 && facts.outline.h <= check.h + 0.01) || (facts.outline.h <= check.w + 0.01 && facts.outline.w <= check.h + 0.01)); break
    case 'aspect_min': c.measured = facts.outline ? Number((Math.max(facts.outline.w, facts.outline.h) / Math.max(0.01, Math.min(facts.outline.w, facts.outline.h))).toFixed(2)) : null; c.pass = c.measured != null && c.measured >= check.ratio; break
    case 'both_sides': c.measured = facts.footprints_bottom; c.pass = facts.footprints_bottom > 0 && facts.footprints_bottom < facts.footprints; break
    case 'refs_min': c.measured = facts.refs[check.prefix] ?? 0; c.pass = c.measured >= check.n; break
    case 'footprints_min': c.measured = facts.footprints; c.pass = facts.footprints >= check.n; break
    case 'mounting_holes_min': c.measured = facts.mounting_holes; c.pass = facts.mounting_holes >= check.n; break
    case 'projects_min': c.measured = projects.length; c.pass = projects.length >= check.n; break
    default: c.measured = 'unknown check type'
  }
  return c
}

export function checkWorkspace(workspace, spec = {}, report = null) {
  const cli = findKicadCli()
  const cliVersion = execFileSync(cli, ['version'], { encoding: 'utf8', windowsHide: true }).trim()
  const outRoot = join(workspace, 'kicad', 'output')
  const files = existsSync(outRoot) ? walk(outRoot) : []
  const projects = [...new Set(files.filter((f) => extname(f) === '.kicad_pro').map((f) => f.slice(0, -'.kicad_pro'.length)))]
  // The main project: the one named after the case when there is one, otherwise the one with the most files beside it.
  const slug = spec.slug ?? ''
  const main = projects.find((p) => basename(p) === slug) ?? projects.sort((a, b) => files.filter((f) => f.startsWith(b)).length - files.filter((f) => f.startsWith(a)).length)[0] ?? null
  const checks = []
  const add = (id, pass, mandatory, measured, note) => checks.push({ id, pass: Boolean(pass), mandatory, measured: measured ?? null, note: note ?? null })

  const sch = main && existsSync(main + '.kicad_sch') ? main + '.kicad_sch' : null
  const pcb = main && existsSync(main + '.kicad_pcb') ? main + '.kicad_pcb' : null
  add('project_files', main && sch && pcb, true, { project: main ? basename(main) : null, schematic: Boolean(sch), board: Boolean(pcb) })

  let facts = null, erc = null, drc = null
  if (sch) {
    const r = cliJson(cli, ['sch', 'erc', '--format', 'json', '--severity-all', sch])
    erc = r.json
    const violations = (erc?.sheets ?? []).flatMap((s) => s.violations ?? [])
    const errors = violations.filter((v) => v.severity === 'error')
    add('erc_no_errors', erc && errors.length === 0, true, { errors: errors.length, warnings: violations.length - errors.length }, erc ? null : r.stdout.slice(-300))
  } else add('erc_no_errors', false, true, null, 'no schematic')
  if (pcb) {
    const text = readFileSync(pcb, 'utf8')
    facts = boardFacts(text)
    add('board_has_parts', facts.footprints >= 3, true, facts.footprints)
    add('board_has_nets', facts.nets >= 2, true, facts.nets)
    add('board_is_routed', facts.tracks >= 1, true, facts.tracks)
    const r = cliJson(cli, ['pcb', 'drc', '--format', 'json', '--severity-all', '--schematic-parity', pcb])
    drc = r.json
    const viol = (drc?.violations ?? []).filter((v) => v.severity === 'error')
    const unc = drc?.unconnected_items ?? []
    const parity = (drc?.schematic_parity ?? []).filter((v) => v.severity === 'error')
    add('drc_no_violations', drc && viol.length === 0, true, { errors: viol.length, warnings: (drc?.violations ?? []).length - viol.length, types: [...new Set(viol.map((v) => v.type))] }, drc ? null : r.stdout.slice(-300))
    add('drc_no_unconnected', drc && unc.length === 0, true, unc.length)
    add('schematic_parity', drc && parity.length === 0, false, parity.length)
  } else {
    for (const id of ['board_has_parts', 'board_has_nets', 'board_is_routed', 'drc_no_violations', 'drc_no_unconnected']) add(id, false, true, null, 'no board')
    add('schematic_parity', false, false, null, 'no board')
  }
  const near = main ? files.filter((f) => f.startsWith(join(main, '..'))) : []
  const has = (re) => near.some((f) => re.test(basename(f)))
  add('export_gerbers', has(/\.(gbr|gtl|gbl|gts|gbs|gto|gbo|gm1|gko|g\d)$/i), true, near.filter((f) => /\.(gbr|gtl|gbl|gts|gbs|gto|gbo|gm1|gko|g\d)$/i.test(f)).length)
  add('export_drill', has(/\.(drl|xln)$/i) || has(/drill.*\.(txt|gbr)$/i), true)
  add('export_schematic_pdf', has(/\.pdf$/i), true)
  add('export_bom', has(/bom.*\.(csv|xml|html)$/i), false)
  add('export_position', has(/(pos|position|cpl|placement).*\.(csv|pos|txt)$/i) || has(/\.pos$/i), false)
  if (facts) for (const c of spec.checks ?? []) { const r = specCheck(c, facts, projects); add(`spec_${c.type}${c.prefix ? '_' + c.prefix : ''}`, r.pass, Boolean(c.mandatory), r.measured, c.why) }
  else for (const c of spec.checks ?? []) add(`spec_${c.type}${c.prefix ? '_' + c.prefix : ''}`, false, Boolean(c.mandatory), null, 'no board')

  const mandatoryFailed = checks.filter((c) => c.mandatory && !c.pass).map((c) => c.id)
  let outcome
  if (mandatoryFailed.length === 0) outcome = 'full'
  else if (pcb) outcome = 'partial'
  else if (report && /\?\s*$/.test((report.reply ?? '').trim())) outcome = 'asked'
  else if (report && (report.timedOut || report.end?.reason === 'max_turns')) outcome = 'budget'
  else outcome = 'failure'

  return {
    checked: new Date().toISOString(),
    kicad_cli: cliVersion,
    workspace,
    projects: projects.map((p) => basename(p)),
    main_project: main ? basename(main) : null,
    outcome,
    mandatory_failed: mandatoryFailed,
    passed: checks.filter((c) => c.pass).length,
    total: checks.length,
    checks,
    board: facts,
  }
}

function main() {
  const args = process.argv.slice(2)
  const wsIdx = args.indexOf('--workspace')
  if (wsIdx >= 0) {
    const specIdx = args.indexOf('--spec')
    const spec = specIdx >= 0 ? JSON.parse(readFileSync(args[specIdx + 1], 'utf8')) : {}
    const result = checkWorkspace(resolve(args[wsIdx + 1]), spec, null)
    console.log(JSON.stringify(result, null, 2))
    return
  }
  const runDir = resolve(args[0])
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'))
  const reportPath = join(runDir, `${run.name}.report.json`)
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null
  const specPath = join(runDir, 'spec.json')
  const spec = existsSync(specPath) ? JSON.parse(readFileSync(specPath, 'utf8')) : {}
  const result = checkWorkspace(join(runDir, run.workspace ?? 'workspace'), spec, report)
  writeFileSync(join(runDir, 'check.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(`${run.name}: ${result.outcome}${result.mandatory_failed.length ? ' (' + result.mandatory_failed.join(', ') + ')' : ''}`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) main()
