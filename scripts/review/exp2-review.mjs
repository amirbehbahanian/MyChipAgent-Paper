// Experiment 2: the review before the paper. For each task's latest run it reads the tools' own
// result files in the run's workspace (not the conversation trace the checker used) and re-derives
// each pass rule, so the two paths can be compared. Writes results/exp2-review.json.
//
//   node scripts/review/exp2-review.mjs
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, dirname, relative, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { checkWorkspace } from '../exp1/check-board.mjs'
import { microstripZ0 } from '../exp2/check-task.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const exp = join(root, 'experiments', 'exp2')
const J = (p) => JSON.parse(readFileSync(p, 'utf8'))
const rows = readFileSync(join(exp, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const latest = {}
for (const r of rows) latest[r.run.replace(/r\d+$/, '')] = r
const pct = (m, e) => (m == null || !e ? null : +(Math.abs((m - e) / e) * 100).toFixed(3))
const walk = (d, re, out = []) => { if (!existsSync(d)) return out; for (const n of readdirSync(d)) { if (n === '.mcp-backups') continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, re, out); else if (re.test(n)) out.push(p) } return out }
const newest = (xs) => xs.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).at(-1)

const out = []
for (const [task, r] of Object.entries(latest)) {
  const dir = join(exp, 'runs', r.run)
  const ws = join(dir, 'workspace')
  const rel = (p) => relative(dir, p).split('\\').join('/')
  const f = []          // { rule, pass, value, file }
  const add = (rule, pass, value, file) => f.push({ rule, pass: Boolean(pass), value, file: file ? rel(file) : null })
  const report = J(join(dir, `${r.run}.report.json`))
  const check = J(join(dir, 'check.json'))
  const thermal = () => newest(walk(join(ws, 'elmer', 'output'), /\.thermal\.json$/))
  const issues = []
  // integrity, as for experiment 1
  const run = J(join(dir, 'run.json'))
  if (createHash('sha256').update(run.prompt).digest('hex') !== r.prompt_sha256) issues.push('prompt hash differs')
  if (createHash('sha256').update(readFileSync(join(dir, 'trace.jsonl'))).digest('hex') !== r.trace_sha256) issues.push('trace hash differs')
  for (const [t, h] of Object.entries(r.experience_before ?? {})) if (h.hash !== 'absent') issues.push(`experience ${t} not empty before`)

  switch (task) {
    case 'A1': { const b = checkWorkspace(ws, J(join(dir, 'task.json')).board_spec, report); add('board full', b.outcome === 'full', `${b.outcome}, ${b.passed}/${b.total}`, join(ws, 'kicad', 'output')); break }
    case 'A2': { const p = join(ws, 'ngspice', 'output', 'rc-filter', 'result.json'); const m = J(p); const all = [...(m.measurements ?? []), ...(m.ngspice_measurements ?? [])]; const bw = all.find((x) => /3db|bw|band|cut/i.test(x.name)); const e = Math.sqrt(Math.SQRT2 - 1) / (2 * Math.PI * 1e3 * 1e-7); add('bandwidth within 2 %', pct(bw?.value, e) <= 2, `${bw?.value} Hz vs ${e.toFixed(2)} Hz (${pct(bw?.value, e)} %)`, p); const tr = all.find((x) => /rise|tr\b/i.test(x.name)); add('rise time reported', tr?.value != null, `${tr?.name} = ${tr?.value}`, p); break }
    case 'A3': { for (const c of ['check-2mm', 'check-5mm']) { const p = join(ws, 'freecad', 'output', 'fit-a3', c, 'fit-check-report.json'); const m = J(p); add(c === 'check-2mm' ? 'fits at 2 mm, margins 8/8/3' : 'fails at 5 mm on z only', c === 'check-2mm' ? m.pass === true && m.margins_mm.z_min === 3 && m.margins_mm.x_min === 8 && m.margins_mm.y_min === 8 : m.pass === false && Object.entries(m.margins_mm).filter(([, v]) => v < 5).map(([k]) => k).sort().join() === 'z_max,z_min', `pass ${m.pass}; margins ${JSON.stringify(m.margins_mm)}; ${m.reason}`, p) } break }
    case 'A4': { const p1 = join(ws, 'elmer', 'output', 'ref-detailed', 'reference-check-3d.json'); const s = J(p1).cases.filter((c) => c.kind === 'sphere'); add('sphere within 2 % at every mesh', s.length && s.every((c) => c.error_pct < 2), s.map((c) => `${c.mesh_mm} mm: ${c.error_pct} %`).join(', '), p1); const p2 = join(ws, 'elmer', 'output', 'ref-structural-static', 'reference-check-structural.json'); const k = J(p2).cases.filter((c) => c.kind === 'static'); add('cantilever within 2 %', k.length && k.every((c) => c.ok && c.error_pct < 2), k.map((c) => `tip/reaction ${c.error_pct} %, stress ${c.stress_over_bending_pct} %`).join(', '), p2); break }
    case 'A5': { const p = join(ws, 'openems', 'output', 'reference-check-field', 'reference-check-field.json'); const cs = J(p).cases; const co = cs.find((c) => c.kind === 'coax'), di = cs.find((c) => c.kind === 'dipole'); add('coax within 3 %', co.error_pct < 3 && co.measured.power_check, `Z0 ${co.measured.z0_ohm.toFixed(2)} vs ${co.expected.z0_ohm} ohm (${co.error_pct.toFixed(2)} %)`, p); add('dipole within 5 %', di.errors_pct.directivity < 5 && di.errors_pct.resonance < 5, `D ${di.measured.directivity_dBi.toFixed(3)} dBi (${di.errors_pct.directivity.toFixed(2)} %), f ${(di.measured.resonance_Hz / 1e6).toFixed(1)} MHz vs ${di.expected.resonance_Hz / 1e6} (${di.errors_pct.resonance.toFixed(2)} %; the tool's own bar 10 %)`, p); break }
    case 'B1': case 'C1': case 'C2': {
      const nr = newest(walk(join(ws, 'ngspice', 'output'), /^result\.json$/))
      if (nr) { const m = J(nr); const v = (m.measurements ?? []).find((x) => /5v/i.test(`${x.name} ${x.how}`) && x.value > 3); add('5 V rail within 1 %', pct(v?.value, 5) <= 1, `${v?.value} V (${pct(v?.value, 5)} %)`, nr) }
      const exported = walk(join(ws, 'ngspice', 'output'), /\.kicad-export\.cir$/)
      add('netlist exported from the schematic', exported.length > 0, exported.map((p) => basename(p)).join(', '), exported[0])
      if (task === 'B1') break
    } // falls through for C1 and C2
    case 'B2': case 'B3': case 'B4': case 'B7': case 'B8': {
      const fits = walk(join(ws, 'freecad', 'output'), /^fit-check-report\.json$/)
      if (['B2', 'B7', 'B8', 'C1', 'C2'].includes(task)) { const p = newest(fits); const m = p ? J(p) : null; add('fit-check on the routed board passes', m?.pass === true && /kicad_pcb|\.step/i.test(JSON.stringify(m.files ?? {}) + (m.name ?? '')), m ? `pass ${m.pass}; required ${m.clearance_required_mm} mm; margins ${JSON.stringify(m.margins_mm)}` : 'no report', p) }
      if (['B3', 'C1'].includes(task)) { const ps = walk(join(ws, 'openems', 'output'), /\.sparams\.json$/).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs); for (const p of ps) { const final = p === ps.at(-1); const m = J(p); const ref = m.line?.microstrip_reference; const z = m.line?.z0_ohm?.median; const cf = ref ? microstripZ0(ref.w_mm, ref.h_mm, ref.er).z0_ohm : null; add(`${final ? "" : "(info) earlier attempt, "}trace ${basename(p)}: Z0 within 15 %, power closed`, pct(z, cf) <= 15 && m.power_check?.ok, `Z0 ${z?.toFixed(1)} ohm vs ${cf?.toFixed(1)} closed form (${pct(z, cf)} %); tool reference ${ref?.z0_ohm?.toFixed(1)}; power sum ${m.power_check?.worst_power_sum?.toFixed(4)}`, p) } }
      if (['B4', 'B7', 'C1', 'C2'].includes(task)) { const p = thermal(); const m = J(p); add('hotspot on U1, balance within 2 %', m.result.hot_component === 'U1' && Math.abs(m.result.check.ratio - 1) <= 0.02, `hot ${m.result.hot_component} at ${m.result.t_max} °C; balance ${m.result.check.ratio}; enclosure ${m.environment?.enclosure?.measured ? 'measured from ' + basename(m.environment.enclosure.measured.file) : 'none'}`, p) }
      if (task === 'B8') { const ps = walk(join(ws, 'openems', 'output'), /\.field\.json$/); const p = newest(ps); const m = J(p); const g = newest(walk(join(ws, 'openems', 'output'), /\.geometry\.json$/)); const gm = g ? J(g) : null; add('geometry has board copper and the enclosure STEP', gm && (gm.bodies ?? []).some((b) => b.shape?.kind === 'copper') && /\.st(e)?p/i.test(JSON.stringify(gm.bodies)), (gm?.bodies ?? []).map((b) => `${b.name}:${b.shape?.kind}`).join(', '), g); add('field run power closed', m.power_check?.ok, `worst power sum ${m.power_check?.worst_power_sum?.toFixed(4)} at ${(m.power_check?.at_Hz / 1e6).toFixed(0)} MHz; solver ${m.solver?.seconds?.toFixed(0)} s`, p) }
      if (task === 'C2') { const pcb = walk(join(ws, 'kicad', 'output'), /\.kicad_pcb$/)[0]; add('board has no copper pour', pcb && !/^\s*\(zone\b/m.test(readFileSync(pcb, 'utf8')), basename(pcb ?? ''), pcb); const oe = (report.toolCalls ?? []).filter((c) => /^openems_/.test(c.name)).map((c) => c.name); add('no openEMS tool called', oe.length === 0, oe.join(', ') || 'none', join(dir, `${r.run}.report.json`)); add('skip reason names the missing plane', /skip/i.test(report.reply) && /reference plane|ground plane|no (copper )?pour|return path/i.test(report.reply), 'reply', join(dir, `${r.run}.report.json`)) }
      if (['B2', 'B3', 'B4', 'B7', 'B8', 'C1', 'C2'].includes(task)) { const b = checkWorkspace(ws, J(join(dir, 'task.json')).board_spec, report); add('(info) board checker', true, `${b.outcome}; failed ${b.mandatory_failed.join(', ') || 'none'}`, null) }
      break
    }
    case 'B5': { const p = join(ws, 'elmer', 'output', 'sphere-b5', 'sphere-b5.thermal3d.json'); const m = J(p); const b = m.bodies[0]; const V = b.volume_mm3 * 1e-9, R = Math.cbrt((3 * V) / (4 * Math.PI)), e = (b.watts / V) * R * R / (6 * b.k_W_mK); add('body from the FreeCAD STEP', /\.step$/i.test(b.source), b.source, p); add('balance within 2 %', Math.abs(m.result.check.ratio - 1) <= 0.02, `${m.result.check.ratio}`, p); add('rise within 5 %', pct(b.t_max - b.t_min, e) <= 5, `${(b.t_max - b.t_min).toFixed(3)} K vs ${e.toFixed(4)} K; temperatures reported to 0.01 °C, so the rise is good to about ±0.005 K (±25 %)`, p); add('(info) surface temperature', true, `${b.t_min} °C vs ${(25 + b.watts / (10 * 4 * Math.PI * R * R)).toFixed(2)} °C from P/(hA)`, p); break }
    case 'B6': { for (const p of walk(join(ws, 'openems', 'output'), /\.field\.json$/)) { const m = J(p); const fr = m.frequencies_Hz, s = m.s?.S21?.mag_dB; let cut = null, firstDefined = null; if (fr && s) { for (let i = 0; i < fr.length; i++) if (firstDefined == null && s[i] != null && Number.isFinite(s[i])) firstDefined = fr[i]; for (let i = 1; i < fr.length; i++) if (s[i - 1] != null && s[i] != null && s[i - 1] < -3 && s[i] >= -3) { cut = fr[i - 1] + ((-3 - s[i - 1]) / (s[i] - s[i - 1])) * (fr[i] - fr[i - 1]); break } } add(`${basename(p)}: S21 −3 dB crossing within 2 % of 6.557 GHz`, cut != null && pct(cut, 6.557e9) <= 2, `crossing ${cut ? (cut / 1e9).toFixed(4) + ' GHz' : 'none'}; first defined S21 at ${firstDefined ? (firstDefined / 1e9).toFixed(4) : '-'} GHz; power check ${m.power_check?.ok}`, p) } break }
    case 'B9': { const p = join(ws, 'openems', 'output', 'sphere-b9-sar', 'sphere-b9-sar.field.json'); const m = J(p); const w = 2 * Math.PI * 3e8, ei = 0.5 / (w * 8.8541878128e-12), V = (4 / 3) * Math.PI * 0.005 ** 3; const e = 0.5 * 0.5 * (9 / (42 ** 2 + ei ** 2)) * V; add('absorption within 5 % of the closed form', pct(m.sar.absorbed_W, e) <= 5, `${m.sar.absorbed_W.toExponential(3)} W vs ${e.toExponential(3)} W (${pct(m.sar.absorbed_W, e)} %); exposed mass ${(m.sar.exposed_mass_kg * 1e3).toFixed(3)} g vs ${(V * 1000 * 1e3).toFixed(3)} g; ${m.sar.normalised_to ? 'per 1 V/m' : 'per pulse'}`, p); for (const t of walk(join(ws, 'elmer', 'output'), /\.thermal3d\.json$/)) { const h = J(t); add(`${basename(t)}: balance within 2 %, watts match`, Math.abs(h.result.check.ratio - 1) <= 0.02 && pct(h.power.from_field_W, m.sar.absorbed_W) <= 1, `balance ${h.result.check.ratio}; from field ${h.power.from_field_W?.toExponential(3)} W`, t) } break }
  }
  const pass = f.filter((x) => !x.rule.startsWith('(info)')).every((x) => x.pass)
  out.push({ task, run: r.run, version: r.version, ledger: r.outcome, checker_pass: check.pass, review_pass: pass, agrees: pass === check.pass, findings: f, issues })
  process.stderr.write(`${r.run}: ledger ${r.outcome}, review ${pass ? 'pass' : 'fail'}${issues.length ? '; ISSUES ' + issues.join('; ') : ''}\n`)
}
writeFileSync(join(root, 'results', 'exp2-review.json'), JSON.stringify({ reviewed: new Date().toISOString(), tasks: out }, null, 2) + '\n')
console.log(`${out.filter((t) => t.review_pass).length} of ${out.length} pass on review; ${out.filter((t) => !t.agrees).map((t) => t.run).join(', ') || 'no'} disagreement with the checker`)
