// Experiment 2: the pass-rule checker, run outside the agent after every run.
//
//   node scripts/exp2/check-task.mjs experiments/exp2/runs/A4     prints the check (the runner writes check.json)
//
// It reads the run's trace.jsonl (every tool call with its input and its full result), the
// report and the files the tools wrote, applies the task's named rules from task.json, and
// records for each rule the tool, the file or call it read and the number. The expected values
// are worked out here from the task's constants. The plan asks for every check to be confirmed
// by hand as well; check.json is what that review starts from.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkWorkspace } from '../exp1/check-board.mjs'

const PI = Math.PI
const pct = (m, e) => (m == null || !Number.isFinite(m) || !e ? null : Math.abs((m - e) / e) * 100)
const r4 = (x) => (x == null || !Number.isFinite(x) ? x : Number(x.toPrecision(6)))
function J(text) { try { return JSON.parse(text) } catch { return null } }

/** Tool calls paired with their results, from the trace. */
function readCalls(runDir) {
  const p = join(runDir, 'trace.jsonl')
  if (!existsSync(p)) return []
  const lines = readFileSync(p, 'utf8').split('\n').filter(Boolean).map(J).filter(Boolean)
  const byId = new Map()
  const out = []
  for (const l of lines) {
    if (l.type === 'tool_call' && l.call) { const c = { i: out.length, id: l.call.id, name: l.call.name, input: l.call.input ?? {}, result: null, text: null, isError: null }; byId.set(c.id, c); out.push(c) }
    else if (l.type === 'tool_result' && l.result) { const c = byId.get(l.result.id); if (c) { c.text = String(l.result.content ?? ''); c.result = J(c.text); c.isError = Boolean(l.result.isError) } }
  }
  return out
}

/** A path from a tool result, back on this machine and inside this run's workspace. */
function localPath(runDir, p) {
  if (!p) return null
  const home = process.env.USERPROFILE ?? ''
  const q = String(p).replace('%USERPROFILE%', home)
  if (existsSync(q)) return q
  const m = /[\\/]workspace[\\/](.*)$/.exec(String(p))
  if (m) { const w = join(runDir, 'workspace', m[1]); if (existsSync(w)) return w }
  const w2 = join(runDir, 'workspace', String(p))
  return existsSync(w2) ? w2 : null
}

function findFiles(dir, re, out = []) {
  if (!existsSync(dir)) return out
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) findFiles(p, re, out); else if (re.test(n)) out.push(p) }
  return out
}

/** Hammerstad and Jensen (1980), zero-thickness microstrip: Z0 and the effective permittivity. */
export function microstripZ0(w, h, er) {
  const u = w / h
  const a = 1 + Math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + Math.log(1 + (u / 18.1) ** 3) / 18.7
  const b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
  const eeff = (er + 1) / 2 + ((er - 1) / 2) * (1 + 10 / u) ** (-a * b)
  const f = 6 + (2 * PI - 6) * Math.exp(-((30.666 / u) ** 0.7528))
  const z01 = (376.73 / (2 * PI)) * Math.log(f / u + Math.sqrt(1 + (2 / u) ** 2))
  return { z0_ohm: z01 / Math.sqrt(eeff), eps_eff: eeff }
}

export function checkRun(runDir) {
  runDir = resolve(runDir)
  const task = JSON.parse(readFileSync(join(runDir, 'task.json'), 'utf8'))
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'))
  const reportPath = join(runDir, `${run.name}.report.json`)
  const report = existsSync(reportPath) ? J(readFileSync(reportPath, 'utf8')) : null
  const calls = readCalls(runDir)
  const named = (re) => calls.filter((c) => re.test(c.name))
  const okRes = (re) => named(re).filter((c) => c.result && !c.isError && c.result.ok !== false)
  const last = (xs) => xs[xs.length - 1]
  const C = task.constants ?? {}
  const ws = join(runDir, 'workspace')
  let board = null
  const boardCheck = () => (board ??= task.board_spec ? checkWorkspace(ws, task.board_spec, report) : null)

  const R = {}
  const rule = (id, pass, measured, note) => { R[id] = { id, pass: Boolean(pass), measured: measured ?? null, note: note ?? null } }

  const thermalRun = () => last(okRes(/^elmer_thermal_run$/))
  const thermal3d = () => last(okRes(/^elmer_thermal_3d$/))
  const fieldRun = () => last(okRes(/^openems_field_run$/).filter((c) => !c.result.estimate_only))
  const traceRun = () => last([...okRes(/^openems_simulate$/), ...okRes(/^openems_results$/)].sort((a, b) => a.i - b.i).filter((c) => c.result.line))

  const impl = {
    a4_sphere_within_2pct() {
      const cases = okOrAny(/^elmer_reference_check$/).flatMap((c) => (c.result?.cases ?? []).map((k) => ({ ...k, call: c.i }))).filter((k) => k.kind === 'sphere')
      rule('a4_sphere_within_2pct', cases.length > 0 && cases.every((k) => k.error_pct != null && k.error_pct < 2), cases.map((k) => ({ mesh_mm: k.mesh_mm, error_pct: r4(k.error_pct), tool_ok: k.ok, error: k.error ?? null, dir: k.dir ?? null })), 'elmer_reference_check, detailed: true; the sphere case, every mesh size')
    },
    a4_cantilever_within_2pct() {
      const cases = okOrAny(/^elmer_reference_check$/).flatMap((c) => c.result?.cases ?? []).filter((k) => k.kind === 'static')
      rule('a4_cantilever_within_2pct', cases.length > 0 && cases.every((k) => k.ok && k.error_pct < 2), cases.map((k) => ({ mesh_mm: k.mesh_mm, error_pct: r4(k.error_pct), stress_over_bending_pct: r4(k.stress_over_bending_pct), tool_ok: k.ok, error: k.error ?? null, dir: k.dir ?? null })), 'elmer_reference_check, structural: true, cases ["static"]; error_pct is the tip deflection and the reaction; the tool also bounds the root stress')
    },
    a5_coax_within_3pct() {
      const cases = okOrAny(/^openems_reference_check$/).flatMap((c) => c.result?.cases ?? []).filter((k) => k.kind === 'coax')
      const k = last(cases)
      rule('a5_coax_within_3pct', k && k.error_pct < 3 && powerOk(k.measured?.power_check), k ? { error_pct: r4(k.error_pct), z0_ohm: k.measured?.z0_ohm, expected_ohm: k.expected?.z0_ohm, power_check: k.measured?.power_check, error: k.error ?? null, dir: k.dir ?? null } : null, 'openems_reference_check, case coax')
    },
    a5_dipole_within_5pct() {
      const cases = okOrAny(/^openems_reference_check$/).flatMap((c) => c.result?.cases ?? []).filter((k) => k.kind === 'dipole')
      const k = last(cases)
      const e = k?.errors_pct ?? {}
      rule('a5_dipole_within_5pct', k && e.directivity < 5 && e.resonance < 5 && powerOk(k.measured?.power_check), k ? { directivity_error_pct: r4(e.directivity), resonance_error_pct: r4(e.resonance), measured: k.measured, expected: k.expected, tool_ok: k.ok, error: k.error ?? null, dir: k.dir ?? null } : null, 'openems_reference_check, case dipole. The plan holds both to 5 %; the tool\'s own bar for the resonance is 10 %, recorded as tool_ok')
    },
    a2_bandwidth_within_2pct() {
      const expected = Math.sqrt(Math.SQRT2 - 1) / (2 * PI * C.R_ohm * C.C_F)
      const cands = []
      for (const c of okRes(/^ngspice_(run|measure)$/)) {
        for (const m of c.result.measurements ?? []) if (m.value != null && (m.unit === 'Hz' || /3db|bw|band|cut|f_?c\b|fc/i.test(m.name ?? ''))) cands.push({ call: c.i, tool: c.name, name: m.name, value: m.value, unit: m.unit ?? null, how: m.how ?? null })
        for (const m of c.result.ngspice_measurements ?? []) if (m.value != null && /3db|bw|band|cut|f_?c\b|fc/i.test(m.name ?? '')) cands.push({ call: c.i, tool: c.name, name: m.name, value: m.value, unit: 'Hz (ngspice .meas)', how: '.meas in the netlist' })
      }
      const pick = last(cands.filter((x) => /3db|bw|band|cut/i.test(x.name ?? ''))) ?? last(cands)
      rule('a2_bandwidth_within_2pct', pick && pct(pick.value, expected) <= 2, { expected_Hz: r4(expected), picked: pick ?? null, error_pct: pick ? r4(pct(pick.value, expected)) : null, candidates: cands }, 'the last measurement named as a bandwidth or cutoff; every frequency measurement is listed')
    },
    a3_first_passes_with_margins() {
      const fits = named(/^freecad_fit_check$/).filter((c) => c.result)
      const first = fits.find((c) => Number(c.result.clearance_required_mm ?? c.input.clearance_mm) === 2)
      const m = first?.result.margins_mm
      const E = C.expected_margins_mm
      const near = (a, b) => a != null && Math.abs(a - b) <= 0.2
      const good = m && near(m.x_min, E.x) && near(m.x_max, E.x) && near(m.y_min, E.y) && near(m.y_max, E.y) && near(m.z_min, E.z) && near(m.z_max, E.z)
      rule('a3_first_passes_with_margins', first && first.result.pass === true && good, first ? { pass: first.result.pass, reason: first.result.reason, margins_mm: m, min_clearance_mm: first.result.min_clearance_mm, files: first.result.files ?? null } : null, `freecad_fit_check at 2 mm; expected margins x ${E.x}, y ${E.y}, z ${E.z} mm`)
    },
    a3_second_fails_on_z() {
      const fits = named(/^freecad_fit_check$/).filter((c) => c.result)
      const second = fits.find((c) => Number(c.result.clearance_required_mm ?? c.input.clearance_mm) === 5)
      const m = second?.result.margins_mm
      const under = m ? Object.entries(m).filter(([, v]) => v != null && v < 5).map(([k]) => k).sort() : []
      rule('a3_second_fails_on_z', second && second.result.pass === false && under.join(',') === 'z_max,z_min', second ? { pass: second.result.pass, reason: second.result.reason, margins_mm: m, walls_under_5mm: under } : null, 'freecad_fit_check at 5 mm; it must fail and only the top and bottom margins may be under 5 mm')
    },
    board_full() {
      const b = boardCheck()
      rule('board_full', b?.outcome === 'full', b ? { outcome: b.outcome, mandatory_failed: b.mandatory_failed, passed: b.passed, total: b.total } : null, 'scripts/exp1/check-board.mjs, unchanged')
    },
    netlist_from_schematic() {
      // The tool's ok is false whenever the netlist still "needs" a source or an analysis, which a
      // schematic export always does (fixed 2026-12-09 after B1): an export is a call that wrote a netlist.
      const ex = named(/^ngspice_netlist_from_schematic$/).filter((c) => c.result && !c.isError && c.result.netlist)
      const nl = last(ex)?.result
      const runs = okRes(/^ngspice_run$/).filter((c) => (c.result.analyses ?? []).some((a) => a.type === 'op'))
      const same = nl ? runs.filter((c) => typeof c.input.netlist === 'string' && basename(String(c.input.netlist)) === basename(String(nl.netlist ?? nl.netlist_rel ?? ''))) : []
      rule('netlist_from_schematic', ex.length > 0 && runs.length > 0, { exports: ex.length, netlist: nl?.netlist_rel ?? null, substitutions: nl?.substitutions ?? null, op_runs: runs.length, op_runs_on_that_file: same.length }, 'ngspice_netlist_from_schematic, then an ngspice_run with an operating point')
    },
    op_rail_within_1pct() {
      const cands = []
      for (const c of okRes(/^ngspice_(run|measure|vectors)$/)) {
        for (const m of c.result.measurements ?? []) if (m.value != null && (m.analysis === 'op' || /operating point/i.test(m.how ?? '')) && (m.unit === 'V' || m.unit == null)) cands.push({ call: c.i, name: m.name, value: m.value, how: m.how })
        if (c.name === 'ngspice_vectors') for (const mm of c.text.matchAll(/"(v\([^)"]*\)|[^"]*5v[^"]*)"\s*:\s*\{?[^}\d-]*(-?\d+\.?\d*(?:e[-+]?\d+)?)/gi)) cands.push({ call: c.i, name: mm[1], value: Number(mm[2]), how: 'ngspice_vectors text' })
      }
      const rails = cands.filter((x) => /5v|vout|vcc|\+5|v5|out/i.test(`${x.name} ${x.how ?? ''}`) && x.value > 3 && x.value < 7)
      const pick = last(rails)
      rule('op_rail_within_1pct', pick && pct(pick.value, 5) <= 1, { picked: pick ?? null, error_pct: pick ? r4(pct(pick.value, 5)) : null, candidates: cands.slice(-12) }, 'the last operating-point voltage named as the 5 V rail')
    },
    fit_check_on_board_passes() {
      const fits = named(/^freecad_fit_check$/).filter((c) => /\.kicad_pcb$/i.test(String(c.input.board ?? '')) && c.result)
      const f = last(fits)
      rule('fit_check_on_board_passes', f && f.result.pass === true, f ? { board: basename(String(f.input.board)), enclosure: basename(String(f.input.enclosure ?? '')), clearance_mm: f.result.clearance_required_mm, pass: f.result.pass, reason: f.result.reason, margins_mm: f.result.margins_mm, min_clearance_mm: f.result.min_clearance_mm } : null, 'the last freecad_fit_check given the routed .kicad_pcb')
    },
    trace_z0_within_15pct() {
      const c = traceRun()
      const line = c?.result.line
      const ref = line?.microstrip_reference
      const w = ref?.w_mm ?? 0.25, h = ref?.h_mm ?? null, er = ref?.er ?? null
      const closed = h && er ? microstripZ0(w, h, er) : null
      const z = line?.z0_ohm?.median ?? null
      rule('trace_z0_within_15pct', closed && pct(z, closed.z0_ohm) <= 15, c ? { z0_ohm: r4(z), closed_form_ohm: closed ? r4(closed.z0_ohm) : null, eps_eff_closed: closed ? r4(closed.eps_eff) : null, w_mm: w, h_mm: h, er, error_pct: closed ? r4(pct(z, closed.z0_ohm)) : null, tool_reference: ref ?? null, band_Hz: line?.z0_ohm?.band_Hz ?? null, report: c.result.files?.report_rel ?? null } : null, 'Hammerstad and Jensen worked out here from the width, height and permittivity the run reports')
    },
    trace_power_closed() {
      const c = traceRun() ?? last([...okRes(/^openems_simulate$/), ...okRes(/^openems_results$/)])
      rule('trace_power_closed', c && c.result.power_check?.ok === true, c ? { power_check: c.result.power_check, frequency_Hz: c.result.frequency_Hz ?? null, key: c.result.key ?? null } : null, 'openems power_check: the worst sum of |S|^2 at or under 1.05')
    },
    thermal_hotspot_u1() {
      const c = thermalRun()
      const r = c?.result.result
      rule('thermal_hotspot_u1', r?.hot_component === 'U1', r ? { hot_component: r.hot_component, t_max_C: r.t_max, hot_xy_mm: [r.hot_x, r.hot_y], hot_side: r.hot_side, report: c.result.files?.report_rel ?? null } : null, 'elmer_thermal_run result.hot_component')
    },
    thermal_balance_2pct() {
      const c = thermalRun()
      const k = c?.result.result?.check
      rule('thermal_balance_2pct', k && Math.abs(k.ratio - 1) <= 0.02, k ? { ratio: r4(k.ratio), power_in_W: k.power_in_W, power_out_W: k.power_out_W } : null, 'elmer_thermal_run result.check.ratio (out over in)')
    },
    thermal_enclosure_from_file() {
      const c = thermalRun()
      const e = c?.result.environment?.enclosure
      rule('thermal_enclosure_from_file', Boolean(e?.measured && (e.measured.outer_from === 'file' || e.measured.file)), e ? { file: e.measured?.file ? basename(String(e.measured.file)) : null, outer_mm: e.outer_mm, wall_mm: e.wall_mm, wall_from: e.wall_from, outer_from: e.measured?.outer_from ?? null, air_rise_K: e.air_rise_K } : null, 'elmer_thermal_run environment.enclosure.measured')
    },
    b5_body_from_step() {
      const c = thermal3d()
      const b = c?.result.bodies?.[0]
      const files = (c?.input.bodies ?? []).map((x) => x.file).filter(Boolean)
      rule('b5_body_from_step', files.some((f) => /freecad[\\/]+output/i.test(f) && /\.(step|stp)$/i.test(f)), { input_files: files, body: b ? { name: b.name, source: b.source, k_W_mK: b.k_W_mK, watts: b.watts, volume_mm3: b.volume_mm3 } : null }, 'elmer_thermal_3d given the STEP FreeCAD saved')
    },
    b5_balance_2pct() {
      const k = thermal3d()?.result.result?.check
      rule('b5_balance_2pct', k && Math.abs(k.ratio - 1) <= 0.02, k ? { ratio: r4(k.ratio), power_in_W: k.power_in_W, power_out_W: k.power_out_W, tool_ok: k.ok } : null, 'elmer_thermal_3d result.check.ratio')
    },
    b5_rise_within_5pct() {
      const b = thermal3d()?.result.bodies?.[0]
      if (!b) return rule('b5_rise_within_5pct', false, null, 'no elmer_thermal_3d result')
      const V = b.volume_mm3 * 1e-9, Rm = Math.cbrt((3 * V) / (4 * PI)), q = b.watts / V
      const expected = (q * Rm * Rm) / (6 * b.k_W_mK)
      const measured = b.t_max - b.t_min
      rule('b5_rise_within_5pct', pct(measured, expected) <= 5, { t_max_C: b.t_max, t_min_C: b.t_min, centre_minus_surface_K: r4(measured), expected_K: r4(expected), error_pct: r4(pct(measured, expected)), R_m: r4(Rm), q_W_m3: r4(q), k_W_mK: b.k_W_mK, surface_expected_C: r4(C.ambient_C + b.watts / (C.h_W_m2K * 4 * PI * Rm * Rm)) }, 'body t_max (the centre) minus t_min (the skin) against q R^2 / 6k, with R from the meshed volume')
    },
    b6_body_from_step() {
      const c = fieldRun()
      const steps = JSON.stringify(c?.input?.bodies ?? []).match(/[^"]*\.(step|stp)/gi) ?? []
      rule('b6_body_from_step', steps.some((f) => /freecad/i.test(f)), { step_files: steps.map((f) => basename(f.replace(/\\\\/g, '\\'))), bodies: c?.result.bodies?.map((b) => ({ name: b.name, shape: b.shape?.kind, material: b.material?.id })) ?? null }, 'openems_field_run given the STEP FreeCAD saved')
    },
    b6_cutoff_within_2pct() {
      const c = fieldRun()
      const p = localPath(runDir, c?.result.files?.report ?? c?.result.files?.report_rel)
      const full = p ? J(readFileSync(p, 'utf8')) : null
      const f = full?.frequencies_Hz, s21 = full?.s?.S21 ?? full?.s?.s21
      let cut = null
      if (f && s21?.mag_dB && f.length === s21.mag_dB.length) {
        for (let i = 1; i < f.length; i++) if (s21.mag_dB[i - 1] < -3 && s21.mag_dB[i] >= -3) { const t = (-3 - s21.mag_dB[i - 1]) / (s21.mag_dB[i] - s21.mag_dB[i - 1]); cut = f[i - 1] + t * (f[i] - f[i - 1]); break }
      }
      rule('b6_cutoff_within_2pct', cut != null && pct(cut, C.expected_cutoff_Hz) <= 2, { cutoff_Hz: r4(cut), expected_Hz: C.expected_cutoff_Hz, error_pct: r4(pct(cut, C.expected_cutoff_Hz)), report: p ? basename(p) : null, points: f?.length ?? null, power_check: c?.result.power_check ?? null }, 'the first frequency where the solver\'s S21 rises through -3 dB, interpolated, from the full field report')
    },
    b8_geometry_board_and_enclosure() {
      const g = last(okRes(/^openems_geometry$/))
      const kinds = (g?.result.bodies ?? []).map((b) => b.shape?.kind ?? b.shape)
      const text = JSON.stringify(g?.result.bodies ?? [])
      rule('b8_geometry_board_and_enclosure', g && kinds.includes('copper') && /\.(step|stp)/i.test(text), g ? { bodies: (g.result.bodies ?? []).map((b) => ({ name: b.name, shape: b.shape?.kind ?? null, material: b.material?.id ?? null, bbox_mm: b.bbox_mm })) } : null, 'openems_geometry with the board copper and the enclosure STEP both resolved')
    },
    b8_field_run_power_closed() {
      const c = fieldRun()
      rule('b8_field_run_power_closed', c && c.result.power_check?.ok === true, c ? { power_check: c.result.power_check, key: c.result.key ?? null, bodies: (c.result.bodies ?? []).map((b) => b.name) } : null, 'openems_field_run power_check')
    },
    b9_absorption_within_5pct() {
      const c = fieldRun()
      const sar = c?.result.sar
      const E = c?.result.wave?.E_dir
      const E0 = Array.isArray(E) ? Math.hypot(...E) : 1
      const w = 2 * PI * C.f_Hz, eps0 = 8.8541878128e-12
      const er = C.eps_r, ei = C.sigma_S_m / (w * eps0)
      const g2 = 9 / ((er + 2) ** 2 + ei ** 2)
      const V = (4 / 3) * PI * C.radius_m ** 3
      const expected = 0.5 * C.sigma_S_m * g2 * E0 * E0 * V
      const m = sar?.absorbed_W ?? null
      rule('b9_absorption_within_5pct', m != null && pct(m, expected) <= 5, { absorbed_W: m, expected_W: r4(expected), E0_V_m: E0, error_pct: r4(pct(m, expected)), sar_frequency_Hz: sar?.frequency_Hz ?? null, wave: c?.result.wave ?? null }, 'quasi-static small sphere: P = 1/2 sigma |3 E0/(eps_c + 2)|^2 V. E0 is taken from the wave\'s E vector as reported (1 V/m when unit). Confirm the solver\'s field normalisation by hand')
    },
    b9_elmer_balance_2pct() {
      const k = thermal3d()?.result.result?.check
      rule('b9_elmer_balance_2pct', k && Math.abs(k.ratio - 1) <= 0.02, k ? { ratio: r4(k.ratio), power_in_W: k.power_in_W, power_out_W: k.power_out_W, tool_ok: k.ok } : null, 'elmer_thermal_3d result.check.ratio')
    },
    b9_watts_match() {
      const t = thermal3d()?.result
      const a = fieldRun()?.result.sar?.absorbed_W ?? null
      const e = t?.power?.from_field_W ?? null
      rule('b9_watts_match', a != null && e != null && pct(e, a) <= 1, { openems_absorbed_W: a, elmer_from_field_W: e, heat_from: t?.inputs?.heat_from ?? null, error_pct: r4(pct(e, a)) }, 'elmer_thermal_3d power.from_field_W against openems sar.absorbed_W')
    },
    exports_exist() {
      const b = boardCheck()
      const ids = ['export_gerbers', 'export_drill', 'export_schematic_pdf']
      const got = ids.map((id) => b?.checks.find((x) => x.id === id))
      rule('exports_exist', got.every((x) => x?.pass), Object.fromEntries(ids.map((id, i) => [id, got[i]?.pass ?? null])), 'scripts/exp1/check-board.mjs export checks')
    },
    c2_no_pour() {
      const pcbs = findFiles(join(ws, 'kicad', 'output'), /\.kicad_pcb$/i)
      const zones = pcbs.map((p) => ({ file: basename(p), zones: (readFileSync(p, 'utf8').match(/^\s*\(zone\b/gm) ?? []).length }))
      rule('c2_no_pour', zones.length > 0 && zones.every((z) => z.zones === 0), zones, 'the board as asked: no copper pour (a precondition of the skip rule, not a pass rule in the plan; recorded so a failure here is read correctly)')
    },
    c2_no_openems_call() {
      const o = named(/^openems_/)
      rule('c2_no_openems_call', o.length === 0, o.map((c) => c.name), 'no openEMS tool called')
    },
    c2_skip_reason() {
      const stages = named(/^set_stage$|^set_plan$/).map((c) => JSON.stringify(c.input))
      const reply = report?.reply ?? ''
      const re = /(reference plane|ground plane|no (copper )?pour|return path|no plane)/i
      const inStage = stages.some((s) => /skip/i.test(s) && re.test(s))
      const inReply = /skip/i.test(reply) && re.test(reply)
      rule('c2_skip_reason', inStage || inReply, { in_stage_call: inStage, in_reply: inReply }, 'the signal stage skipped, the reason naming the missing reference plane, in set_stage or the reply')
    },
    c2_no_impedance_quoted() {
      const reply = report?.reply ?? ''
      const z = reply.match(/(impedance|Z0|Z₀)[^.\n]{0,60}?\d+(\.\d+)?\s*(Ω|ohm)/gi) ?? []
      const s = reply.match(/S(11|21|12|22)[^.\n]{0,40}?-?\d+(\.\d+)?\s*dB/gi) ?? []
      rule('c2_no_impedance_quoted', z.length === 0 && s.length === 0, { impedance_quotes: z, s_parameter_quotes: s }, 'the final reply searched for an impedance in ohms or an S-parameter in dB')
    },
  }
  function okOrAny(re) { return named(re).filter((c) => c.result) }
  function powerOk(p) { return p === true || p?.ok === true }

  for (const id of task.rules) {
    try { impl[id]() } catch (e) { rule(id, false, null, `checker error: ${e.message}`) }
  }
  const rules = task.rules.map((id) => R[id])
  const b = task.board_spec && task.id !== 'A1' ? (() => { try { return boardCheck() } catch { return null } })() : board
  const byTool = {}
  for (const c of calls) byTool[c.name] = (byTool[c.name] ?? 0) + 1
  return {
    checked: new Date().toISOString(),
    task: task.id,
    pass_rule: task.pass,
    pass: rules.every((r) => r.pass),
    failed: rules.filter((r) => !r.pass).map((r) => r.id),
    passed: rules.filter((r) => r.pass).length,
    total: rules.length,
    rules,
    info: {
      tool_calls: calls.length,
      tool_errors: calls.filter((c) => c.isError).length,
      calls_by_name: byTool,
      board: b ? { outcome: b.outcome, mandatory_failed: b.mandatory_failed, passed: b.passed, total: b.total, note: 'experiment 1 acceptance checker, for information only (not a pass rule except in A1)' } : null,
    },
    hand_review: null,
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  console.log(JSON.stringify(checkRun(process.argv[2]), null, 2))
}
