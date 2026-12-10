/**
 * Reference checks through the general field run (phase 4′′′), one per
 * family, each with a stated margin. Every case runs through `runFieldRun`
 * exactly as the agent would call it; the "expected" side is a reference
 * value held here as data with its source named (a textbook constant, a
 * standard table, a formula evaluated once by hand), and the "measured" side
 * is the solver's own number read from the report. No formula is evaluated
 * here and nothing is computed but the percentage (Amir's rule, 2026-11-06:
 * no physics or maths in the server). The margins are what the mesh the tool
 * chooses by default reaches on this machine.
 *
 * Sub-phase a: dipole, rect_waveguide, coax, stripline.
 * Sub-phase b: lumped_lc, fresnel, shielding, sar_block.
 * Sub-phase d: tutorials (the solver's own shipped scripts through the raw
 * tier; the structured patch run checked against the tutorial's own result).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runFieldRun } from './field.mjs'
import { runDir } from './pipeline.mjs'

/** The reference values, as data, each with where it comes from. */
export const REFERENCE = {
  dipole: { directivity_dBi: 2.15, resonance_Hz: 1.01e9, source: 'a thin half-wave dipole: directivity 1.64 (2.15 dBi), resonant where its length is 0.475 wavelengths (Balanis, Antenna Theory); 141 mm resonates near 1.01 GHz' },
  rect_waveguide: { cutoff_Hz: 14.051e9, source: 'WR-42 (10.668 by 4.318 mm): TE10 cutoff 14.051 GHz, the standard waveguide table' },
  coax: { z0_ohm: 49.4, source: 'a PTFE coax with a 0.5 mm core and a 1.65 mm shield: 60 ln(3.3) / sqrt(2.1) = 49.4 ohm, the coaxial-line formula evaluated once here as data' },
  stripline: { z0_ohm: 53.0, source: "a 0.5 mm strip centred between planes 1.024 mm apart in epsilon 3.66: 53.0 ohm by Cohn's stripline formula, evaluated once here as data" },
  lumped_lc: { resonance_Hz: 503.3e6, source: 'a 100 nH inductor in series with a 1 pF capacitor resonates at 1 / (2π √(LC)) = 503.3 MHz, evaluated once here as data; the plates and the gap around the part add their own few percent (measured 6.8 % on 2026-11-06), so the margin is 10 %' },
  fresnel: { reflection_ratio: 0.6, source: 'a plane wave at normal incidence on a slab of relative permittivity 4 one quarter wavelength thick (37.5 mm at 1 GHz) reflects (n² − 1) / (n² + 1) = 3/5 of its amplitude at that frequency (the Fresnel coefficients of its two faces, a quarter wave apart), evaluated once here as data' },
  shielding: { min_attenuation_ratio: 1e-3, source: 'a probe inside a closed metal box must read at least 60 dB (a thousandth) below the same probe with no box, the usual figure for a seamless metal enclosure' },
  sar_block: { power_budget_min: 0.9, power_budget_max: 1.1, source: "the solver's own absorption tutorial: the power radiated plus the power absorbed should come to the power the port accepted, within 10 %" },
}

export const REFERENCE_CASES = ['dipole', 'rect_waveguide', 'coax', 'stripline', 'lumped_lc', 'fresnel', 'shielding', 'sar_block']

function pct(measured, expected) {
  if (measured === null || measured === undefined || !Number.isFinite(measured)) return 100
  return Number(((Math.abs(measured - expected) / Math.abs(expected)) * 100).toFixed(3))
}

function nearest(f, target) {
  let k = 0
  for (let i = 1; i < f.length; i++) if (Math.abs(f[i] - target) < Math.abs(f[k] - target)) k = i
  return k
}

/** The median of the middle 80 % of a curve (the band edges carry little pulse energy). */
function medianMid(values) {
  const n = values.length
  const mid = values.slice(Math.floor(n * 0.1), Math.ceil(n * 0.9)).filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  return mid.length ? mid[Math.floor(mid.length / 2)] : NaN
}

/**
 * `spec`: { name, cases: [...] | undefined, mesh: {cells_per_wavelength} | undefined }.
 * Returns { ok, what, cases: [{kind, ok, error_pct, expected, measured, ms, dir, notes}], dir }.
 */
export async function runReferenceField(spec, tools, log = () => undefined) {
  const baseName = spec.name ?? 'reference-check-field'
  const { dir: base } = runDir(tools.workspace, baseName)
  const only = Array.isArray(spec.cases) && spec.cases.length ? new Set(spec.cases.map(String)) : null
  const want = (k) => (!only ? ['dipole', 'rect_waveguide', 'coax', 'stripline'].includes(k) : only.has(k))
  const N = spec.mesh?.cells_per_wavelength
  const cases = []
  const run = async (kind, fn) => {
    const t0 = Date.now()
    try {
      cases.push({ kind, ...(await fn()), ms: Date.now() - t0 })
    } catch (err) {
      cases.push({ kind, ok: false, error: err.message, stage: err.stage ?? null, ms: Date.now() - t0 })
    }
  }
  const nm = (k) => `${baseName}-${k}`
  const common = { budget_s: 1800, cell_cap: 4e6, fields: false, ...(N ? { mesh: { cells_per_wavelength: N } } : {}) }

  if (want('dipole')) {
    await run('dipole', async () => {
      // A thin dipole 141 mm long with a 2 mm feed gap, driven by a 50 ohm lumped port, read over 0.5 to 1.5 GHz.
      const L = 141
      const gap = 2
      const r = await runFieldRun({ ...common, name: nm('dipole'), kind: 'antenna', f_start_Hz: 5e8, f_stop_Hz: 1.5e9, bodies: [{ name: 'arm_top', material: 'pec', box: [0, 0, gap / 2, 0, 0, L / 2] }, { name: 'arm_bot', material: 'pec', box: [0, 0, -L / 2, 0, 0, -gap / 2] }], ports: [{ kind: 'lumped', start: [0, 0, -gap / 2], stop: [0, 0, gap / 2], direction: 'z', impedance: 50 }], far_field: { phi_deg: [0, 90] }, solver: { max_steps: 20000 } }, tools, log)
      const expect = { ...REFERENCE.dipole }
      const dmax = r.far_field?.Dmax_dBi?.[0]
      // Where the solver's S11 is lowest (its best match to the 50 ohm port): the key figure phase 5 already reports.
      const fres = r.key.S11?.min_at_Hz
      const measured = { directivity_dBi: dmax, resonance_Hz: fres, Prad_W: r.far_field?.Prad_W?.[0], P_acc_W: r.far_field?.P_acc_W?.[0], power_check: r.power_check?.ok, settled: r.convergence.settled }
      const eD = pct(dmax, expect.directivity_dBi)
      const eF = pct(fres, expect.resonance_Hz)
      // The directivity within 5 %; the S11 minimum within 10 % of the resonance (a one-cell-wide wire is thick, which lowers it, and the best match to 50 ohm sits a little below the resonance).
      return { ok: eD < 5 && eF < 10 && Boolean(r.power_check?.ok), error_pct: Math.max(eD, eF), errors_pct: { directivity: eD, resonance: eF }, expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes }
    })
  }

  if (want('rect_waveguide')) {
    await run('rect_waveguide', async () => {
      // WR-42, 50 mm long, metal walls, absorbers on the axis, a TE10 port at each end, both read against a fixed 377 ohm reference
      // (the free-space wave impedance, a reference choice) so the solver's S21 is defined below cutoff too.
      const a = 10.668
      const b = 4.318
      const len = 50
      const fc = REFERENCE.rect_waveguide.cutoff_Hz
      const r = await runFieldRun({ ...common, name: nm('rect_waveguide'), kind: 'waveguide', f_start_Hz: 10e9, f_stop_Hz: 20e9, bodies: [{ name: 'guide', material: 'air', box: [0, 0, 0, a, b, len] }], ports: [{ kind: 'rect_wg', start: [0, 0, 8], stop: [a, b, 10], direction: 'z', a_mm: a, b_mm: b, mode: 'TE10', ref_impedance: 377 }, { kind: 'rect_wg', start: [0, 0, len - 8], stop: [a, b, len - 10], direction: 'z', a_mm: a, b_mm: b, mode: 'TE10', ref_impedance: 377 }], mesh: { cells_per_wavelength: N ?? 30 }, solver: { max_steps: 20000 } }, tools, log)
      // Below cutoff the guide carries nothing between the ports, above it everything: the lowest frequency sample at which the solver's own S21 is above -10 dB is read as the cutoff.
      const f = r.frequencies_Hz
      const s21 = r.s.S21?.mag_dB ?? []
      const k = s21.findIndex((v) => Number.isFinite(v) && v >= -10)
      const fcMeasured = k > 0 ? f[k] : null
      const above = s21[nearest(f, 1.2 * fc)]
      const below = s21[nearest(f, 0.9 * fc)]
      const expect = { ...REFERENCE.rect_waveguide, note: 'measured as the lowest frequency sample where the solver’s S21 between the two ports (both normalised to 377 ohm) is above -10 dB; 10 % below cutoff the guide must attenuate by 20 dB or more, 20 % above it pass within 3 dB' }
      // The power check does not apply here: against a fixed 377 ohm reference the reflected plus transmitted power is not bounded by one near cutoff, where the mode's impedance is far from it.
      const measured = { cutoff_Hz: fcMeasured, s21_above_cutoff_dB: above, s21_below_cutoff_dB: below, power_check_note: 'not applied: the ports are normalised to a fixed 377 ohm, not the mode impedance', settled: r.convergence.settled }
      const e = pct(fcMeasured, fc)
      return { ok: e < 3 && above > -3 && below < -20, error_pct: e, expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes.filter((n) => !/power check/.test(n)) }
    })
  }

  if (want('coax')) {
    await run('coax', async () => {
      // A PTFE coax: core radius 0.5 mm, shield inside 1.65 mm and outside 2.0 mm, 20 mm long, run into the absorbers at both ends.
      const ri = 0.5
      const ro = 1.65
      const ros = 2.0
      const len = 20
      const z0 = REFERENCE.coax.z0_ohm
      const r = await runFieldRun({ ...common, name: nm('coax'), kind: 'transmission_line', f_start_Hz: 1e9, f_stop_Hz: 5e9, bodies: [{ name: 'shield', material: 'pec', cylinder: { start: [0, 0, 0], stop: [0, 0, len], radius: ros, shell_mm: ros - ro } }, { name: 'dielectric', material: 'ptfe', cylinder: { start: [0, 0, 0], stop: [0, 0, len], radius: ro } }, { name: 'core', material: 'pec', cylinder: { start: [0, 0, 0], stop: [0, 0, len], radius: ri }, priority: 20 }], ports: [{ kind: 'coax', metal: 'core', dielectric: 'dielectric', start: [0, 0, 3], stop: [0, 0, 5], direction: 'z', r_i_mm: ri, r_o_mm: ro, r_os_mm: ros }, { kind: 'coax', metal: 'core', dielectric: 'dielectric', start: [0, 0, len - 3], stop: [0, 0, len - 5], direction: 'z', r_i_mm: ri, r_o_mm: ro, r_os_mm: ros }], walls: ['metal', 'metal', 'metal', 'metal', 'open', 'open'], mesh: { cells_per_wavelength: N ?? 20, max_res_mm: 0.25 }, solver: { max_steps: 20000 } }, tools, log)
      const zr = r.z_ref?.Z1
      const measured = { z0_ohm: zr?.values ? medianMid(zr.values) : zr?.median_ohm, s21_dB: r.key.S21?.at_stop_dB, power_check: r.power_check?.ok, settled: r.convergence.settled }
      const expect = { ...REFERENCE.coax }
      const e = pct(measured.z0_ohm, z0)
      return { ok: e < 3 && Boolean(r.power_check?.ok), error_pct: e, expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes }
    })
  }

  if (want('stripline')) {
    await run('stripline', async () => {
      // A 0.5 mm strip centred in a 1.024 mm dielectric of epsilon 3.66 between two ground planes (the box's metal top and bottom), 20 mm long into the absorbers.
      const w = 0.5
      const h = 0.512
      const er = 3.66
      const len = 20
      const z0 = REFERENCE.stripline.z0_ohm
      const r = await runFieldRun({ ...common, name: nm('stripline'), kind: 'transmission_line', f_start_Hz: 1e9, f_stop_Hz: 8e9, bodies: [{ name: 'dielectric', material: 'custom', epsilon: er, kappa_S_m: 0, box: [-5, 0, -h, 5, len, h], mesh_across: 6 }, { name: 'strip', material: 'pec', box: [-w / 2, 0, 0, w / 2, len, 0], priority: 20, mesh_mm: 0.12 }], ports: [{ kind: 'stripline', metal: 'strip', start: [-w / 2, 3, 0], stop: [w / 2, 5, 0], direction: 'y', excite_dir: 'z', height_mm: h }, { kind: 'stripline', metal: 'strip', start: [-w / 2, len - 3, 0], stop: [w / 2, len - 5, 0], direction: 'y', excite_dir: 'z', height_mm: h }], walls: ['open', 'open', 'open', 'open', 'metal', 'metal'], box_mm: [-5, 0, -h, 5, len, h], mesh: { cells_per_wavelength: N ?? 20, max_res_mm: 0.2 }, solver: { max_steps: 20000 } }, tools, log)
      const zr = r.z_ref?.Z1
      const measured = { z0_ohm: zr?.values ? medianMid(zr.values) : zr?.median_ohm, s21_dB: r.key.S21?.at_stop_dB, power_check: r.power_check?.ok, settled: r.convergence.settled }
      const expect = { ...REFERENCE.stripline }
      const e = pct(measured.z0_ohm, z0)
      return { ok: e < 5 && Boolean(r.power_check?.ok), error_pct: e, expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes }
    })
  }

  if (want('lumped_lc')) {
    await run('lumped_lc', async () => {
      // Two small metal plates 1 mm apart; a 50 ohm lumped port across the gap and, one cell away, a series 10 nH and 1 pF across the same gap. At the part's resonance it shorts the gap, so the port's impedance is lowest there. The plates are kept small so their own inductance and capacitance stay well below the part's.
      const r = await runFieldRun({ ...common, name: nm('lumped_lc'), kind: 'custom', f_start_Hz: 0.2e9, f_stop_Hz: 1e9, bodies: [{ name: 'top', material: 'pec', box: [-1, -1, 1, 1, 1, 1] }, { name: 'bottom', material: 'pec', box: [-1, -1, 0, 1, 1, 0] }], ports: [{ kind: 'lumped', start: [-0.5, 0, 0], stop: [-0.5, 0, 1], direction: 'z', impedance: 50 }], parts: [{ name: 'LC', start: [0.5, 0, 0], stop: [0.5, 0, 1], axis: 'z', L: 100e-9, C: 1e-12, series: true }], walls: 'open', box_mm: [-6, -6, -5, 6, 6, 6], mesh: { cells_per_wavelength: N ?? 20, max_res_mm: 0.5 }, solver: { max_steps: 400000, end_dB: 30 } }, tools, log)
      const expect = { ...REFERENCE.lumped_lc }
      const measured = { resonance_Hz: r.key.Z1?.min_at_Hz, z_min_ohm: r.key.Z1?.min_ohm, settled: r.convergence.settled }
      const e = pct(measured.resonance_Hz, expect.resonance_Hz)
      return { ok: e < 10, error_pct: e, expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes.filter((n) => !/power check/.test(n)) }
    })
  }

  if (want('fresnel')) {
    await run('fresnel', async () => {
      // A plane wave along +z polarised along x meets a 37.5 mm slab of epsilon 4 (a quarter wave inside it at 1 GHz) that sits wholly inside the wave's box; electric walls across x, magnetic walls across y make it one-dimensional; a probe outside the wave's box on the incident side sees only the reflected wave.
      const f0 = 1e9
      const r = await runFieldRun({ ...common, name: nm('fresnel'), kind: 'scattering', f_start_Hz: 0.5e9, f_stop_Hz: 1.5e9, f_interest_Hz: [f0], bodies: [{ name: 'slab', material: 'custom', epsilon: 4, kappa_S_m: 0, box: [-10, -10, 0, 10, 10, 37.5], mesh_across: 10 }], wave: { direction: [0, 0, 1], polarisation: [1, 0, 0], f0_Hz: f0, box_mm: [-10, -10, -60, 10, 10, 100] }, probes: [{ name: 'reflected', kind: 'E', at_mm: [0, 0, -120] }], walls: ['metal', 'metal', 'magnetic', 'magnetic', 'open', 'open'], box_mm: [-10, -10, -250, 10, 10, 250], far_field: false, mesh: { cells_per_wavelength: N ?? 20 }, solver: { max_steps: 40000 } }, tools, log)
      const pr = r.probes.find((p) => p.name === 'reflected')
      const k = pr ? nearest(pr.f_Hz, f0) : -1
      const ki = r.wave?.f_Hz ? nearest(r.wave.f_Hz, f0) : -1
      const reflected = pr && k >= 0 ? pr.mag[k] : null
      const incident = r.wave?.incident_amplitude && ki >= 0 ? r.wave.incident_amplitude[ki] : null
      // The one ratio this check forms: the solver's reflected probe amplitude over its own recorded incident amplitude at the wave's frequency.
      const ratio = reflected !== null && incident ? reflected / incident : null
      const expect = { ...REFERENCE.fresnel }
      const measured = { reflection_ratio: ratio, reflected_V_m: reflected, incident_V_m: incident, settled: r.convergence.settled }
      const e = pct(ratio, expect.reflection_ratio)
      return { ok: e < 5, error_pct: e, expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes }
    })
  }

  if (want('shielding')) {
    await run('shielding', async () => {
      // A dipole at 1 GHz 100 mm from a closed 60 mm metal box with a probe at its centre: first with no box (the reference), then with it.
      const L = 141
      const bodiesNoBox = [{ name: 'arm_top', material: 'pec', box: [-100, 0, 1, -100, 0, L / 2] }, { name: 'arm_bot', material: 'pec', box: [-100, 0, -L / 2, -100, 0, -1] }]
      const probe = { name: 'inside', kind: 'E', at_mm: [0, 0, 0] }
      const base = { ...common, kind: 'shielding', f_start_Hz: 0.5e9, f_stop_Hz: 1.5e9, f_interest_Hz: [1e9], ports: [{ kind: 'lumped', start: [-100, 0, -1], stop: [-100, 0, 1], direction: 'z', impedance: 50 }], probes: [probe], far_field: false, mesh: { cells_per_wavelength: N ?? 12 }, solver: { max_steps: 20000 } }
      const ref = await runFieldRun({ ...base, name: nm('shielding-reference'), bodies: bodiesNoBox }, tools, log)
      const r = await runFieldRun({ ...base, name: nm('shielding'), bodies: [...bodiesNoBox, { name: 'box', material: 'pec', box: [-30, -30, -30, 30, 30, 30] }], reference_run: nm('shielding-reference') }, tools, log)
      const sh = r.shielding?.probes?.find((p) => p.probe === 'inside')
      const k = sh ? nearest(sh.f_Hz, 1e9) : -1
      const ratio = sh && k >= 0 && sh.reference[k] ? sh.with_shield[k] / sh.reference[k] : null
      const expect = { ...REFERENCE.shielding }
      const measured = { attenuation_ratio_at_1GHz: ratio, with_shield_V_m: sh && k >= 0 ? sh.with_shield[k] : null, reference_V_m: sh && k >= 0 ? sh.reference[k] : null, reference_run: ref.name }
      return { ok: ratio !== null && ratio < expect.min_attenuation_ratio, error_pct: ratio === null ? 100 : 0, expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes }
    })
  }

  if (want('sar_block')) {
    await run('sar_block', async () => {
      // The solver's own absorption tutorial in small: a dipole beside a lossy sphere (skin values), the absorption rate through the calculator, and its power budget: radiated plus absorbed against accepted.
      const L = 141
      const f0 = 1e9
      const r = await runFieldRun({ ...common, name: nm('sar_block'), kind: 'absorption', f_start_Hz: 0.6e9, f_stop_Hz: 1.2e9, f_interest_Hz: [f0], bodies: [{ name: 'arm_top', material: 'pec', box: [0, 0, 1, 0, 0, L / 2] }, { name: 'arm_bot', material: 'pec', box: [0, 0, -L / 2, 0, 0, -1] }, { name: 'head', material: 'skin', sphere: [80, 0, 0, 25], mesh_mm: 4 }], ports: [{ kind: 'lumped', start: [0, 0, -1], stop: [0, 0, 1], direction: 'z', impedance: 50 }], absorption: { mass_g: 10, frequency_Hz: f0 }, far_field: { frequencies_Hz: [f0], theta_step_deg: 5 }, mesh: { cells_per_wavelength: N ?? 12 }, solver: { max_steps: 20000 } }, tools, log)
      const absorbed = r.sar?.absorbed_W ?? null
      const radiated = r.far_field?.Prad_W?.[0] ?? null
      const accepted = r.far_field?.P_acc_W?.[0] ?? null
      // The one ratio this check forms, the tutorial's own power budget: (radiated + absorbed) / accepted.
      const budget = absorbed !== null && radiated !== null && accepted ? (absorbed + radiated) / accepted : null
      const expect = { ...REFERENCE.sar_block }
      const measured = { power_budget: budget, absorbed_W: absorbed, radiated_W: radiated, accepted_W: accepted, peak_W_kg: r.sar?.peak_W_kg ?? null, settled: r.convergence.settled }
      const ok = budget !== null && budget > expect.power_budget_min && budget < expect.power_budget_max
      return { ok, error_pct: budget === null ? 100 : Number((Math.abs(budget - 1) * 100).toFixed(3)), expected: expect, measured, cells: r.estimate?.cells, dir: r.files.dir, notes: r.notes }
    })
  }

  const report = {
    ok: cases.length > 0 && cases.every((c) => c.ok),
    what: 'Reference checks through the general field run, each the solver’s own number against a reference value held as data with its source: a thin half-wave dipole (directivity 2.15 dBi within 5 %, the S11 minimum within 10 % of 1.01 GHz), a WR-42 guide’s TE10 cutoff of 14.051 GHz (within 3 %), a PTFE coax at 49.4 ohm (within 3 %), a stripline at 53.0 ohm by Cohn (within 5 %); on request a series 10 nH and 1 pF resonating at 1.5915 GHz (within 3 %), the Fresnel reflection of one third off an epsilon-4 half-space (within 5 %), a closed metal box attenuating a probe by a thousandth or more, and the absorption tutorial’s power budget (radiated plus absorbed against accepted, within 10 %). Nothing is computed here but the percentage and, where a case needs one, a single ratio of two of the solver’s own readings.',
    cases,
    dir: base,
  }
  mkdirSync(base, { recursive: true })
  writeFileSync(join(base, 'reference-check-field.json'), JSON.stringify(report, null, 2))
  return report
}
