/**
 * Materials for a general openEMS field run (phase 4′′′): a table of
 * conductors and dielectrics with typical values, the person's own values
 * overriding any field, and the source of every number recorded so the report
 * can say where it came from.
 *
 * openEMS takes a dielectric's loss as a conductivity κ (S/m), and that is what the
 * table holds: typical values at about 1 GHz, stated as data. The server converts
 * nothing; a person's loss tangent is for the agent to turn into a conductivity in
 * the conversation, saying so (Amir's rule, 2026-11-06: no physics in the server).
 */
import { OpenemsError } from './pipeline.mjs'

/** kind: pec (perfect conductor), conductor (a conducting sheet of given conductivity), dielectric. */
export const EM_MATERIALS = {
  pec: { kind: 'pec', note: 'a perfect electric conductor (lossless metal)' },
  copper: { kind: 'conductor', conductivity_S_m: 5.8e7, density: 8960 },
  aluminium: { kind: 'conductor', conductivity_S_m: 3.5e7, density: 2700 },
  aluminum: { kind: 'conductor', conductivity_S_m: 3.5e7, density: 2700 },
  brass: { kind: 'conductor', conductivity_S_m: 1.5e7, density: 8500 },
  steel: { kind: 'conductor', conductivity_S_m: 1.4e6, density: 7850 },
  stainless_steel: { kind: 'conductor', conductivity_S_m: 1.4e6, density: 7900 },
  solder: { kind: 'conductor', conductivity_S_m: 7e6, density: 7400 },
  gold: { kind: 'conductor', conductivity_S_m: 4.1e7, density: 19300 },
  silver: { kind: 'conductor', conductivity_S_m: 6.3e7, density: 10500 },
  air: { kind: 'dielectric', epsilon: 1.0, kappa_S_m: 0, density: 1.2 },
  vacuum: { kind: 'dielectric', epsilon: 1.0, kappa_S_m: 0, density: 0 },
  fr4: { kind: 'dielectric', epsilon: 4.4, kappa_S_m: 4.9e-3, density: 1850 },
  rogers_4350b: { kind: 'dielectric', epsilon: 3.66, kappa_S_m: 7.5e-4, density: 1860 },
  rogers_4003c: { kind: 'dielectric', epsilon: 3.55, kappa_S_m: 5.3e-4, density: 1790 },
  rogers_5880: { kind: 'dielectric', epsilon: 2.2, kappa_S_m: 1.1e-4, density: 2200 },
  ptfe: { kind: 'dielectric', epsilon: 2.1, kappa_S_m: 2.3e-5, density: 2200 },
  teflon: { kind: 'dielectric', epsilon: 2.1, kappa_S_m: 2.3e-5, density: 2200 },
  polycarbonate: { kind: 'dielectric', epsilon: 2.9, kappa_S_m: 1.6e-3, density: 1200 },
  abs: { kind: 'dielectric', epsilon: 2.7, kappa_S_m: 1.05e-3, density: 1040 },
  pla: { kind: 'dielectric', epsilon: 2.7, kappa_S_m: 1.5e-3, density: 1240 },
  nylon: { kind: 'dielectric', epsilon: 3.0, kappa_S_m: 3.3e-3, density: 1150 },
  polyethylene: { kind: 'dielectric', epsilon: 2.3, kappa_S_m: 3.8e-5, density: 950 },
  glass: { kind: 'dielectric', epsilon: 5.5, kappa_S_m: 1.2e-3, density: 2500 },
  alumina: { kind: 'dielectric', epsilon: 9.8, kappa_S_m: 1.1e-4, density: 3900 },
  silicon: { kind: 'dielectric', epsilon: 11.7, kappa_S_m: 3.3e-3, density: 2330 },
  water: { kind: 'dielectric', epsilon: 78, kappa_S_m: 0.2, density: 1000 },
  seawater: { kind: 'dielectric', epsilon: 72, kappa_S_m: 4.0, density: 1025 },
  // Tissue values at about 1 GHz, as the solver's own absorption tutorial states them.
  skin: { kind: 'dielectric', epsilon: 50, kappa_S_m: 0.65, density: 1100 },
  bone: { kind: 'dielectric', epsilon: 13, kappa_S_m: 0.1, density: 2000 },
  brain: { kind: 'dielectric', epsilon: 60, kappa_S_m: 0.7, density: 1040 },
  muscle: { kind: 'dielectric', epsilon: 55, kappa_S_m: 0.95, density: 1040 },
  fat: { kind: 'dielectric', epsilon: 5.5, kappa_S_m: 0.05, density: 910 },
}

export const MATERIAL_NAMES = Object.keys(EM_MATERIALS)

function keyOf(name) {
  return String(name ?? '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_')
}

/**
 * A material for one body or port dielectric, as `field_spec.json` carries
 * it: {id, kind: pec|sheet|dielectric|debye|lorentz|voxel, ...values, source}.
 *
 * `b` is the body (or material object) the agent gave: `material` names the
 * table row; `epsilon`, `kappa_S_m`, `conductivity_S_m`,
 * `thickness_um`, `mue`, `density`, `poles`, `voxel_file` override or replace
 * it.
 */
export function emMaterialFor(b, f0Hz, where = 'body') {
  if (b.tan_delta !== undefined && b.tan_delta !== null) throw new OpenemsError(`The ${where} "${b.name ?? ''}" gives a loss tangent; the solver takes a conductivity. Give kappa_S_m (κ = tan δ · 2π · f · ε0 · εr at the frequency of interest, worked out and stated in the conversation), or name a table material.`, 'materials')
  const given = []
  const key = keyOf(b.material)
  const row = key ? EM_MATERIALS[key] : null
  const has = (k) => b[k] !== undefined && b[k] !== null
  // A voxel file or a pole list names its kind outright.
  if (has('voxel_file')) {
    return { id: `voxel_${keyOf(b.name ?? 'body')}`, kind: 'voxel', file: String(b.voxel_file), scale: Number(b.voxel_scale ?? 1), source: `a voxel material file (${b.voxel_file})` }
  }
  if (Array.isArray(b.poles) && b.poles.length) {
    const kind = b.poles.some((p) => p.eps_plasma_Hz !== undefined) ? 'lorentz' : 'debye'
    const base = row && row.kind === 'dielectric' ? row : { epsilon: 1, kappa_S_m: 0, density: null }
    const epsilon = Number(has('epsilon') ? b.epsilon : base.epsilon)
    const kappa = has('kappa_S_m') ? Number(b.kappa_S_m) : (base.kappa_S_m ?? 0)
    return { id: materialId(b, key, 'disp'), kind, epsilon, mue: Number(b.mue ?? 1), kappa, sigma: 0, density: has('density') ? Number(b.density) : (base.density ?? null), poles: b.poles.map((p) => ({ ...p })), source: `${kind} poles given${row ? `, base values from the ${key} table` : ''}` }
  }
  if (!row && !has('epsilon') && !has('conductivity_S_m') && !has('kappa_S_m')) {
    throw new OpenemsError(`The ${where} "${b.name ?? ''}" names the material "${b.material ?? ''}", which is not in the table. Give one of ${MATERIAL_NAMES.join(', ')}, or epsilon (with kappa_S_m for its loss) for a dielectric, or conductivity_S_m for a conductor. Ask the person for it rather than assuming one.`, 'materials')
  }
  // A conductor: perfect, or a sheet of a conductivity and thickness.
  if ((row && row.kind === 'pec' && !has('conductivity_S_m')) || keyOf(b.material) === 'metal') {
    return { id: 'pec', kind: 'pec', source: 'a perfect conductor' }
  }
  if ((row && row.kind === 'conductor') || (has('conductivity_S_m') && !has('epsilon'))) {
    const sigma = has('conductivity_S_m') ? Number(b.conductivity_S_m) : row.conductivity_S_m
    if (has('conductivity_S_m')) given.push('conductivity_S_m')
    if (b.as_pec || (!has('conductivity_S_m') && !has('thickness_um') && b.sheet !== true)) {
      // Table conductors are perfect conductors unless a thickness makes them a sheet: the solver's default for metal, and the cheapest mesh.
      return { id: 'pec', kind: 'pec', conductivity_S_m: sigma, source: `${key || 'metal'} modelled as a perfect conductor (give thickness_um or sheet: true for a conducting sheet with its loss)`, density: row?.density ?? null }
    }
    const t = Number(b.thickness_um ?? 35) * 1e-6
    if (has('thickness_um')) given.push('thickness_um')
    return { id: materialId(b, key || 'conductor', 'sheet'), kind: 'sheet', conductivity: sigma, thickness_m: t, density: has('density') ? Number(b.density) : (row?.density ?? null), source: `conducting sheet, ${given.length ? `${given.join(', ')} given` : `${key} table`}, ${(t * 1e6).toFixed(0)} µm thick` }
  }
  // A dielectric.
  const base = row && row.kind === 'dielectric' ? row : { epsilon: 1, kappa_S_m: 0, density: null }
  const epsilon = Number(has('epsilon') ? b.epsilon : base.epsilon)
  if (has('epsilon')) given.push('epsilon')
  if (!(epsilon >= 1)) throw new OpenemsError(`The ${where} "${b.name ?? ''}": epsilon must be at least 1.`, 'materials')
  let kappa
  let lossNote
  if (has('kappa_S_m')) {
    kappa = Number(b.kappa_S_m)
    given.push('kappa_S_m')
    lossNote = 'conductivity given'
  } else {
    kappa = base.kappa_S_m ?? 0
    lossNote = kappa ? `the table's conductivity ${kappa} S/m (a typical value at about 1 GHz)` : 'lossless'
  }
  const density = has('density') ? Number(b.density) : (base.density ?? null)
  if (has('density')) given.push('density')
  return { id: materialId(b, key || 'dielectric', 'diel'), kind: 'dielectric', epsilon, mue: Number(b.mue ?? 1), kappa, sigma: 0, density, source: `${row ? `${key} table` : 'values given'}${given.length ? ` with ${given.join(', ')} given` : ''}; ${lossNote}` }
}


function materialId(b, key, kind) {
  const name = keyOf(b.name ?? '')
  return `${key}_${kind}${name ? `_${name}` : ''}`.replace(/[^A-Za-z0-9_]+/g, '_')
}
