/**
 * The general field run (phase 4′′′): everything the openEMS solver can do
 * beyond the board trace of phase 5, as one tool with kinds.
 *
 *   the agent's arguments (bodies, ports, a wave, walls, the band, probes,
 *   dumps, the far field, the absorption readout, the solver's settings, the
 *   budget)
 *     -> emgeo.mjs: the bodies as shapes with materials and bounding boxes
 *        (STEP through Gmsh, a board's copper through KiCAD's Python)
 *     -> field_spec.json, with every default filled and its source recorded
 *     -> field_run.py (the IDE's own Python): the structure, the mesh, the
 *        solver's own setup for the cell count and the time step, the
 *        estimate (refused over the budget), one solve per driven port,
 *        results.py for the readback
 *     -> <name>.field.json, the report the window opens, with the field
 *        model, the far-field pattern and the preview as GLB files written
 *        here through the Elmer server's writer (shared, not copied)
 *
 * Rules (Amir, 2026-10-12 and 2026-11-06): the tool sets up, runs and reads;
 * every number is the solver's; the board trace stays the default; missing
 * inputs are asked for; the time is stated before it is spent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFieldGlb } from '../elmer/glb.mjs'
import { bodiesBbox, resolveFieldBodies } from './emgeo.mjs'
import { OpenemsError, absIn, pythonEnv, runDir, runProcess, tail } from './pipeline.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const C0 = 299792458

export const KINDS = ['antenna', 'transmission_line', 'waveguide', 'filter', 'shielding', 'scattering', 'absorption', 'custom']

export const DEFAULTS_F = {
  points: 801,
  cells_per_wavelength: 20,
  ratio: 1.4,
  /** The air kept around the structure on an absorbing face, in wavelengths at the pulse centre, plus the absorber's own cells. */
  margin_wavelengths: 0.5,
  pml_cells: 8,
  max_steps: 30000,
  end_criteria: 1e-4,
  budget_s: 900,
  cell_cap: 4e6,
  timeout_s: 3600,
  max_vertices: 60000,
  assumed_mcells_per_s: 15,
  threads: 0,
}

/** What each kind defaults to and what it must know before it runs. */
export const KIND_DEFAULTS = {
  antenna: { walls: 'open', far_field: true, cells_per_wavelength: 20, needs: 'a feed: one port across the feed gap (its position, direction and impedance), or a plane wave for a receiving pattern' },
  transmission_line: { walls: 'open', far_field: false, cells_per_wavelength: 20, needs: 'at least one port on the line (its kind, position and direction); two ports at its ends give S21 and the line’s impedance' },
  waveguide: { walls: 'pec_except_ports', far_field: false, cells_per_wavelength: 30, needs: 'a waveguide port (its cross-section a and b or its radius, its mode, its position and direction) at each end to drive and to read' },
  filter: { walls: 'open', far_field: false, cells_per_wavelength: 30, needs: 'two ports, one at each end of the filter' },
  shielding: { walls: 'open', far_field: false, cells_per_wavelength: 20, needs: 'a source (a port or a plane wave) and at least one field probe inside the shield, and a reference run or probe outside it to compare with' },
  scattering: { walls: 'open', far_field: true, cells_per_wavelength: 20, needs: 'a plane wave: its direction and polarisation, and the frequency of interest' },
  absorption: { walls: 'open', far_field: true, cells_per_wavelength: 20, needs: 'a source (a port or a plane wave), the body that absorbs with its conductivity and density, and the averaging mass (1 g, 10 g or 0 for the local rate)' },
  custom: { walls: 'open', far_field: false, cells_per_wavelength: 20, needs: 'a source: at least one port or a plane wave' },
}

const AX = 'xyz'

function axisLetter(v, what) {
  const s = String(v ?? '').toLowerCase()
  if (!AX.includes(s) || s.length !== 1) throw new OpenemsError(`${what} must be "x", "y" or "z".`, 'ports')
  return s
}

function num3(v, what) {
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => !Number.isFinite(Number(x)))) throw new OpenemsError(`${what} must be [x, y, z] in mm.`, 'ports')
  return v.map(Number)
}

function sig(v, n = 5) {
  if (v === null || v === undefined || !Number.isFinite(v)) return v ?? null
  if (v === 0) return 0
  return Number(v.toPrecision(n))
}

/* ---------------- walls ---------------- */

const WALL_WORDS = { open: 'PML_8', absorbing: 'PML_8', pml: 'PML_8', metal: 'PEC', pec: 'PEC', electric: 'PEC', magnetic: 'PMC', pmc: 'PMC', symmetry: 'PMC', mur: 'MUR' }

function wallOf(w, pml) {
  const s = String(w).trim()
  if (/^PML_\d+$/i.test(s)) return s.toUpperCase()
  if (/^(PEC|PMC|MUR)$/i.test(s)) return s.toUpperCase()
  const k = WALL_WORDS[s.toLowerCase()]
  if (!k) throw new OpenemsError(`walls: "${s}" is not a wall. Use open (absorbing), metal, magnetic (a symmetry plane) or mur, or the solver's own PEC, PMC, MUR, PML_8.`, 'walls')
  return k === 'PML_8' ? `PML_${pml}` : k
}

/** Six walls in the solver's order (x min, x max, y min, y max, z min, z max). */
export function resolveWalls(args, kind, ports, pml, notes) {
  const w = args.walls
  if (Array.isArray(w)) {
    if (w.length !== 6) throw new OpenemsError('walls as a list needs six entries: x min, x max, y min, y max, z min, z max.', 'walls')
    return { walls: w.map((v) => wallOf(v, pml)), source: 'given' }
  }
  if (typeof w === 'string' && w.trim()) {
    if (w.trim().toLowerCase() === 'pec_except_ports' || KIND_DEFAULTS[kind].walls === w) return pecExceptPorts(ports, pml, notes, 'given')
    return { walls: Array(6).fill(wallOf(w, pml)), source: `given (${w} on every face)` }
  }
  const d = KIND_DEFAULTS[kind].walls
  if (d === 'pec_except_ports') return pecExceptPorts(ports, pml, notes, `default for ${kind}`)
  return { walls: Array(6).fill(wallOf(d, pml)), source: `default for ${kind} (${d} on every face)` }
}

function pecExceptPorts(ports, pml, notes, source) {
  const walls = Array(6).fill('PEC')
  const axes = new Set(ports.map((p) => p.p_dir ?? p.prop_dir).filter(Boolean))
  for (const a of axes) {
    const i = AX.indexOf(a)
    walls[2 * i] = `PML_${pml}`
    walls[2 * i + 1] = `PML_${pml}`
  }
  if (!axes.size) notes.push('no port names a direction, so every wall is a metal wall; give walls to open a face')
  return { walls, source: `${source}: metal walls, absorbers on the port axis` }
}

/* ---------------- the spec ---------------- */

function frequencyOf(args, kind) {
  const start = Number(args.f_start_Hz)
  const stop = Number(args.f_stop_Hz)
  if (!(start > 0) || !(stop > start)) throw new OpenemsError(`Give the frequency band: f_start_Hz and f_stop_Hz, with the stop above the start (a ${kind} run is solved over that band and read out across it). Ask the person for it rather than assuming one.`, 'frequency')
  const points = Math.max(51, Math.min(4001, Number(args.points ?? DEFAULTS_F.points)))
  const interest = Array.isArray(args.f_interest_Hz) ? args.f_interest_Hz.map(Number).filter((v) => v >= start && v <= stop) : []
  const f0 = (start + stop) / 2
  const fc = (stop - start) / 2
  return { start_Hz: start, stop_Hz: stop, points, f0_Hz: f0, fc_Hz: fc, interest_Hz: interest }
}

function pulseOf(args, freq) {
  const p = args.pulse
  if (!p || typeof p !== 'object') return { type: 'gauss', f0_Hz: freq.f0_Hz, fc_Hz: freq.fc_Hz, source: 'a Gaussian pulse covering the band' }
  const t = String(p.type ?? 'gauss').toLowerCase()
  if (t === 'gauss') return { type: 'gauss', f0_Hz: Number(p.f0_Hz ?? freq.f0_Hz), fc_Hz: Number(p.fc_Hz ?? freq.fc_Hz), source: 'given' }
  if (t === 'sinus') return { type: 'sinus', f0_Hz: Number(p.f0_Hz ?? freq.f0_Hz), source: 'given' }
  if (t === 'dirac' || t === 'step') return { type: t, f_max_Hz: Number(p.f_max_Hz ?? freq.stop_Hz), source: 'given' }
  if (t === 'custom') {
    if (!p.expr) throw new OpenemsError('pulse.custom needs expr (the solver’s own expression in t), f0_Hz and f_max_Hz.', 'pulse')
    return { type: 'custom', expr: String(p.expr), f0_Hz: Number(p.f0_Hz ?? freq.f0_Hz), f_max_Hz: Number(p.f_max_Hz ?? freq.stop_Hz), source: 'given' }
  }
  throw new OpenemsError('pulse.type must be gauss, sinus, dirac, step or custom.', 'pulse')
}

function portsOf(args, bodies, materials, notes) {
  const raw = Array.isArray(args.ports) ? args.ports : []
  if (raw.length > 16) throw new OpenemsError('At most 16 ports in one run.', 'ports')
  const byName = new Map(bodies.map((b) => [b.name, b]))
  const metalOf = (p, i) => {
    const b = byName.get(String(p.metal ?? ''))
    if (!b) throw new OpenemsError(`Port ${i + 1} (${p.kind}): give metal, the name of the conductor body the port sits on.`, 'ports')
    return b.material
  }
  const ports = raw.map((p, i) => {
    const kind = String(p.kind ?? 'lumped').toLowerCase()
    const start = num3(p.start, `Port ${i + 1}: start`)
    const stop = num3(p.stop, `Port ${i + 1}: stop`)
    const out = { nr: i + 1, kind, label: p.label ? String(p.label) : null, start, stop, excite: Boolean(p.excite), priority: Number(p.priority ?? 5), ref_impedance: p.ref_impedance === undefined ? null : Number(p.ref_impedance) }
    if (p.feed_shift_mm !== undefined) out.feed_shift_mm = Number(p.feed_shift_mm)
    if (p.meas_plane_shift_mm !== undefined) out.meas_plane_shift_mm = Number(p.meas_plane_shift_mm)
    if (kind === 'lumped' || kind === 'curve') {
      out.R = Number(p.impedance ?? 50)
      if (kind === 'lumped') out.p_dir = axisLetter(p.direction, `Port ${i + 1}: direction (the axis the port's voltage is across)`)
    } else if (kind === 'msl' || kind === 'stripline' || kind === 'cpw') {
      out.metal = metalOf(p, i)
      out.prop_dir = axisLetter(p.direction, `Port ${i + 1}: direction (the axis the line runs along)`)
      out.exc_dir = axisLetter(p.excite_dir, `Port ${i + 1}: excite_dir (the axis from the line to its reference plane)`)
      if (kind === 'stripline') {
        if (!(Number(p.height_mm) > 0)) throw new OpenemsError(`Port ${i + 1} (stripline): give height_mm, the distance from the strip to each ground plane.`, 'ports')
        out.height_mm = Number(p.height_mm)
      }
      if (kind === 'cpw') {
        if (!(Number(p.gap_width_mm) > 0)) throw new OpenemsError(`Port ${i + 1} (cpw): give gap_width_mm, the gap between the centre strip and the side grounds.`, 'ports')
        out.gap_width_mm = Number(p.gap_width_mm)
      }
    } else if (kind === 'rect_wg') {
      out.p_dir = axisLetter(p.direction, `Port ${i + 1}: direction (the guide's axis)`)
      if (!(Number(p.a_mm) > 0) || !(Number(p.b_mm) > 0)) throw new OpenemsError(`Port ${i + 1} (rect_wg): give a_mm and b_mm, the guide's inner width and height. Ask the person for them rather than assuming a standard guide.`, 'ports')
      out.a_mm = Number(p.a_mm)
      out.b_mm = Number(p.b_mm)
      out.mode = String(p.mode ?? 'TE10')
    } else if (kind === 'circ_wg') {
      out.p_dir = axisLetter(p.direction, `Port ${i + 1}: direction (the guide's axis)`)
      if (!(Number(p.radius_mm) > 0)) throw new OpenemsError(`Port ${i + 1} (circ_wg): give radius_mm, the guide's inner radius.`, 'ports')
      out.radius_mm = Number(p.radius_mm)
      out.mode = String(p.mode ?? 'TE11')
      out.pol_ang_deg = Number(p.pol_ang_deg ?? 0)
    } else if (kind === 'coax') {
      out.metal = metalOf(p, i)
      out.prop_dir = axisLetter(p.direction, `Port ${i + 1}: direction (the coax's axis)`)
      for (const k of ['r_i_mm', 'r_o_mm', 'r_os_mm']) if (!(Number(p[k]) > 0)) throw new OpenemsError(`Port ${i + 1} (coax): give r_i_mm (inner conductor), r_o_mm (inside of the shield) and r_os_mm (outside of the shield).`, 'ports')
      out.r_i_mm = Number(p.r_i_mm)
      out.r_o_mm = Number(p.r_o_mm)
      out.r_os_mm = Number(p.r_os_mm)
      if (p.dielectric) {
        const b = byName.get(String(p.dielectric))
        if (!b) throw new OpenemsError(`Port ${i + 1} (coax): dielectric names no body.`, 'ports')
        out.dielectric = b.material
      }
    } else {
      throw new OpenemsError(`Port ${i + 1}: kind must be lumped, msl, stripline, cpw, rect_wg, circ_wg, coax or curve.`, 'ports')
    }
    return out
  })
  let excite = ports.filter((p) => p.excite).map((p) => p.nr)
  if (!excite.length && ports.length) {
    excite = args.excite_all ? ports.map((p) => p.nr) : [ports[0].nr]
    if (!args.excite_all && ports.length > 1) notes.push(`port 1 is driven; the others are read (excite_all drives each in turn, one solve each)`)
  }
  return { ports, excite }
}

function waveOf(args, bbox, lambda0) {
  const w = args.wave
  if (!w) return null
  const k = num3(w.direction, 'wave.direction')
  const e = num3(w.polarisation, 'wave.polarisation')
  const kn = Math.hypot(...k)
  const en = Math.hypot(...e)
  if (!(kn > 0) || !(en > 0)) throw new OpenemsError('wave needs direction [kx, ky, kz] and polarisation [Ex, Ey, Ez], both non-zero, and perpendicular to each other.', 'wave')
  const dot = (k[0] * e[0] + k[1] * e[1] + k[2] * e[2]) / (kn * en)
  if (Math.abs(dot) > 1e-6) throw new OpenemsError('wave: the polarisation must be perpendicular to the direction.', 'wave')
  let box
  if (Array.isArray(w.box_mm) && w.box_mm.length === 6) {
    const v = w.box_mm.map(Number)
    box = { start: [Math.min(v[0], v[3]), Math.min(v[1], v[4]), Math.min(v[2], v[5])], stop: [Math.max(v[0], v[3]), Math.max(v[1], v[4]), Math.max(v[2], v[5])] }
  } else {
    const m = lambda0 / 4
    box = { start: [bbox[0] - m, bbox[1] - m, bbox[2] - m], stop: [bbox[3] + m, bbox[4] + m, bbox[5] + m] }
  }
  return { E_dir: e.map((v) => v / en), k_dir: k.map((v) => v / kn), f0_Hz: Number(w.f0_Hz ?? 0) || null, box, source: Array.isArray(w.box_mm) ? 'given' : 'the bodies plus a quarter wavelength (the total-field box)' }
}

function probesOf(args) {
  const raw = Array.isArray(args.probes) ? args.probes : []
  return raw.map((p, i) => {
    const name = String(p.name ?? `probe${i + 1}`).replace(/[^A-Za-z0-9_]+/g, '_')
    const kind = String(p.kind ?? 'E')
    if (!['voltage', 'current', 'E', 'H'].includes(kind)) throw new OpenemsError(`Probe ${name}: kind must be voltage, current, E or H.`, 'probes')
    let start
    let stop
    if (Array.isArray(p.at_mm)) {
      start = num3(p.at_mm, `Probe ${name}: at_mm`)
      stop = [...start]
    } else {
      start = num3(p.start, `Probe ${name}: start`)
      stop = num3(p.stop, `Probe ${name}: stop`)
    }
    const out = { name, kind, start, stop }
    if (p.axis !== undefined) out.norm_dir = axisLetter(p.axis, `Probe ${name}: axis`)
    if (kind === 'current' && out.norm_dir === undefined) throw new OpenemsError(`Probe ${name} (current): give axis, the direction the current is counted through.`, 'probes')
    return out
  })
}

function dumpsOf(args, bbox, freq, kind) {
  const f = args.fields
  if (f === false) return []
  const at = freq.interest_Hz[0] ?? freq.f0_Hz
  const c = [0, 1, 2].map((a) => (bbox[a] + bbox[a + 3]) / 2)
  if (!f || f === 'auto' || f === true) {
    if (kind === 'transmission_line' || kind === 'filter') return [{ name: 'E_cut', field: 'E', frequency: [at], plane: { axis: 'z', at_mm: c[2] } }, { name: 'E_along', field: 'E', frequency: [at], plane: { axis: 'y', at_mm: c[1] } }]
    return ['x', 'y', 'z'].map((ax) => ({ name: `E_${ax}`, field: 'E', frequency: [at], plane: { axis: ax, at_mm: c[AX.indexOf(ax)] } }))
  }
  if (!Array.isArray(f)) throw new OpenemsError('fields: give false, "auto", or a list of {name, field (E|H|J), axis, at_mm, frequency_Hz}.', 'fields')
  return f.map((d, i) => {
    const axis = axisLetter(d.axis, `fields[${i}].axis`)
    if (!Number.isFinite(Number(d.at_mm))) throw new OpenemsError(`fields[${i}]: give at_mm, where the plane sits on its axis.`, 'fields')
    const field = String(d.field ?? 'E')
    if (!['E', 'H', 'J', 'rotH', 'sar_local', 'sar_1g', 'sar_10g'].includes(field)) throw new OpenemsError(`fields[${i}].field must be E, H, J, rotH or sar_local.`, 'fields')
    return { name: String(d.name ?? `${field}_${axis}${i}`).replace(/[^A-Za-z0-9_]+/g, '_'), field, frequency: [Number(d.frequency_Hz ?? at)], plane: { axis, at_mm: Number(d.at_mm) } }
  })
}

function nf2ffOf(args, kind, bbox, freq) {
  const ff = args.far_field
  const want = ff === undefined ? KIND_DEFAULTS[kind].far_field : Boolean(ff)
  if (!want) return null
  const o = ff && typeof ff === 'object' ? ff : {}
  const center = Array.isArray(o.center_mm) ? num3(o.center_mm, 'far_field.center_mm') : [0, 1, 2].map((a) => (bbox[a] + bbox[a + 3]) / 2)
  const step = Number(o.theta_step_deg ?? 2)
  const theta = []
  for (let t = -180; t < 180; t += step) theta.push(t)
  const phi = Array.isArray(o.phi_deg) && o.phi_deg.length ? o.phi_deg.map(Number) : [0, 90]
  const frequencies = Array.isArray(o.frequencies_Hz) ? o.frequencies_Hz.map(Number) : freq.interest_Hz.length ? [freq.interest_Hz[0]] : []
  return { frequencies, theta_deg: theta, phi_deg: phi, center, source: Array.isArray(o.frequencies_Hz) ? 'given' : frequencies.length ? 'at the frequency of interest' : 'at the best match of S11 (or the pulse centre)' }
}

function sarOf(args, bodies, materials, freq) {
  const a = args.absorption
  if (!a) return null
  const mass = Number(a.mass_g ?? 10)
  const f = Number(a.frequency_Hz ?? (freq.interest_Hz[0] ?? freq.f0_Hz))
  const withDensity = bodies.filter((b) => materials[b.material]?.kind === 'dielectric' && materials[b.material]?.density)
  if (!withDensity.length) throw new OpenemsError('An absorption readout needs at least one lossy body with a density (give material from the tissue table, or epsilon, kappa_S_m and density). Ask the person what the absorbing body is rather than assuming one.', 'absorption')
  let box = null
  if (Array.isArray(a.box_mm) && a.box_mm.length === 6) {
    const v = a.box_mm.map(Number)
    box = { start: [Math.min(v[0], v[3]), Math.min(v[1], v[4]), Math.min(v[2], v[5])], stop: [Math.max(v[0], v[3]), Math.max(v[1], v[4]), Math.max(v[2], v[5])] }
  } else {
    const bb = bodiesBbox(withDensity)
    box = { start: [bb[0], bb[1], bb[2]], stop: [bb[3], bb[4], bb[5]] }
  }
  return { mass_g: mass, method: String(a.method ?? 'IEEE_62704'), frequency: f, box, bodies: withDensity.map((b) => b.name) }
}

function lumpedOf(args) {
  const raw = Array.isArray(args.parts) ? args.parts : []
  return raw.map((p, i) => {
    const name = String(p.name ?? `part${i + 1}`).replace(/[^A-Za-z0-9_]+/g, '_')
    const start = num3(p.start, `parts[${i}].start`)
    const stop = num3(p.stop, `parts[${i}].stop`)
    const out = { name, start, stop, ny: axisLetter(p.axis, `parts[${i}].axis (the direction the part conducts along)`), series: Boolean(p.series), caps: p.caps === undefined ? true : Boolean(p.caps) }
    for (const k of ['R', 'L', 'C']) if (p[k] !== undefined && p[k] !== null) out[k] = Number(p[k])
    if (out.R === undefined && out.L === undefined && out.C === undefined) throw new OpenemsError(`parts[${i}]: give at least one of R (ohm), L (henry), C (farad).`, 'parts')
    return out
  })
}

/** The pieces every kind must have; the message says what to ask. */
export function requiredFor(kind, { ports, wave, probes, sar }) {
  const ask = (what) => new OpenemsError(`A ${kind} run needs ${what}. ${KIND_DEFAULTS[kind].needs}. Ask the person for it rather than assuming one.`, 'inputs')
  const source = ports.length > 0 || wave
  if (kind === 'antenna' && !source) throw ask('its feed')
  if ((kind === 'transmission_line' || kind === 'waveguide') && !ports.length) throw ask('a port')
  if (kind === 'filter' && ports.length < 2) throw ask('two ports')
  if (kind === 'waveguide' && !ports.some((p) => p.kind === 'rect_wg' || p.kind === 'circ_wg')) throw ask('a waveguide port')
  if (kind === 'shielding' && (!source || !probes.length)) throw ask(source ? 'a field probe inside the shield' : 'a source')
  if (kind === 'scattering' && !wave) throw ask('a plane wave')
  if (kind === 'absorption' && (!source || !sar)) throw ask(source ? 'its absorption block (mass_g, frequency_Hz)' : 'a source')
  if (kind === 'custom' && !source) throw ask('a source')
}

/**
 * Everything the solver will see, from the agent's arguments. Returns
 * { spec, bodies, materials, inputs, notes }.
 */
export async function buildFieldSpec(args, tools, dir, name, log) {
  const notes = []
  const kind = String(args.kind ?? 'custom')
  if (!KINDS.includes(kind)) throw new OpenemsError(`kind must be one of ${KINDS.join(', ')}.`, 'inputs')
  const kd = KIND_DEFAULTS[kind]
  const freq = frequencyOf(args, kind)
  const pulse = pulseOf(args, freq)
  const N = Number(args.mesh?.cells_per_wavelength ?? kd.cells_per_wavelength)
  const resAir = (C0 / freq.stop_Hz) * 1e3 / N
  const lambda0 = (C0 / freq.f0_Hz) * 1e3
  const { bodies, materials } = await resolveFieldBodies(args.bodies, tools, dir, log, notes, freq.f0_Hz, resAir)
  const { ports, excite } = portsOf(args, bodies, materials, notes)
  const bb = bodiesBbox(bodies)
  for (const p of ports) for (let a = 0; a < 3; a++) (bb[a] = Math.min(bb[a], p.start[a], p.stop[a])), (bb[a + 3] = Math.max(bb[a + 3], p.start[a], p.stop[a]))
  const wave = waveOf(args, bb, lambda0)
  if (wave && !wave.f0_Hz) wave.f0_Hz = freq.interest_Hz[0] ?? freq.f0_Hz
  const probes = probesOf(args)
  const sar = sarOf(args, bodies, materials, freq)
  requiredFor(kind, { ports, wave, probes, sar })
  const lumped = lumpedOf(args)
  const pml = Number(args.pml_cells ?? DEFAULTS_F.pml_cells)
  const { walls, source: wallsSource } = resolveWalls(args, kind, ports, pml, notes)
  // The box: given, or the structure (bodies, ports, probes, the wave's box) plus the margin on each absorbing face.
  const inner = [...bb]
  for (const p of probes) for (let a = 0; a < 3; a++) (inner[a] = Math.min(inner[a], p.start[a])), (inner[a + 3] = Math.max(inner[a + 3], p.stop[a]))
  if (wave) for (let a = 0; a < 3; a++) (inner[a] = Math.min(inner[a], wave.box.start[a])), (inner[a + 3] = Math.max(inner[a + 3], wave.box.stop[a]))
  let box
  let boxSource
  if (Array.isArray(args.box_mm) && args.box_mm.length === 6) {
    const v = args.box_mm.map(Number)
    box = { start: [Math.min(v[0], v[3]), Math.min(v[1], v[4]), Math.min(v[2], v[5])], stop: [Math.max(v[0], v[3]), Math.max(v[1], v[4]), Math.max(v[2], v[5])] }
    boxSource = 'given'
    for (let a = 0; a < 3; a++) if (inner[a] < box.start[a] - 1e-9 || inner[a + 3] > box.stop[a] + 1e-9) throw new OpenemsError(`box_mm does not contain the structure (bodies, ports and probes span ${inner.map((v) => v.toFixed(2)).join(', ')} mm).`, 'box')
  } else {
    const marginW = Number(args.margin_wavelengths ?? DEFAULTS_F.margin_wavelengths)
    // A line, a guide or a filter runs straight into the absorber on its port axis (the solver's own usage): no air gap there.
    const alongPorts = new Set(['transmission_line', 'waveguide', 'filter'].includes(kind) ? ports.map((p) => p.prop_dir ?? p.p_dir).filter(Boolean) : [])
    const start = [0, 0, 0]
    const stop = [0, 0, 0]
    for (let a = 0; a < 3; a++) {
      const mw = alongPorts.has(AX[a]) ? 0 : marginW
      const mLo = /^PML|^MUR/.test(walls[2 * a]) ? mw * lambda0 + (/^PML/.test(walls[2 * a]) && mw > 0 ? pml + 1 : mw > 0 ? 2 : 0) * resAir : 0
      const mHi = /^PML|^MUR/.test(walls[2 * a + 1]) ? mw * lambda0 + (/^PML/.test(walls[2 * a + 1]) && mw > 0 ? pml + 1 : mw > 0 ? 2 : 0) * resAir : 0
      start[a] = inner[a] - mLo
      stop[a] = inner[a + 3] + mHi
    }
    box = { start, stop }
    boxSource = `the structure plus ${marginW} wavelengths at ${(freq.f0_Hz / 1e9).toFixed(3)} GHz and the absorber's ${pml} cells on each open face${alongPorts.size ? `, except along ${[...alongPorts].join(' and ')} where the structure runs into the absorber` : ''}`
  }
  const dumps = dumpsOf(args, bb, freq, kind)
  // The loss for Elmer: the solver's local absorption field over the lossy bodies with a density, dumped at the frequency of interest.
  let loss = null
  if (args.loss_to_elmer) {
    const lossy = bodies.filter((b) => materials[b.material]?.kind === 'dielectric' && materials[b.material]?.density && materials[b.material]?.kappa > 0)
    if (!lossy.length) throw new OpenemsError('loss_to_elmer needs at least one lossy dielectric body with a density (a table material such as fr4, or epsilon, kappa_S_m and density given): the solver records its absorption there. Ask the person which body heats rather than assuming one.', 'loss')
    const lb = bodiesBbox(lossy)
    const fl = freq.interest_Hz[0] ?? freq.f0_Hz
    dumps.push({ name: 'loss', field: 'sar_local', frequency: [fl], box: { start: [lb[0], lb[1], lb[2]], stop: [lb[3], lb[4], lb[5]] } })
    loss = { dump: 'loss', frequency: fl, bodies: lossy.map((b) => b.name) }
    notes.push(`the local absorption field over ${lossy.map((b) => b.name).join(', ')} at ${(fl / 1e9).toFixed(3)} GHz is written for Elmer as a per-mass heat source (loss/ in the run folder); conductor loss is not in it (metals are perfect conductors or sheets, which the absorption dump does not cover)`)
  }
  const nf2ff = nf2ffOf(args, kind, bb, freq)
  const sol = args.solver && typeof args.solver === 'object' ? args.solver : {}
  const endCriteria = sol.end_dB !== undefined ? 10 ** (-Math.abs(Number(sol.end_dB)) / 10) : Number(sol.end_criteria ?? DEFAULTS_F.end_criteria)
  const solver = { max_steps: Number(sol.max_steps ?? DEFAULTS_F.max_steps), end_criteria: endCriteria, oversampling: sol.oversampling ?? null, timestep_factor: sol.timestep_factor ?? null, cell_constant_material: Boolean(sol.cell_constant_material) || Boolean(sar), threads: Number(sol.threads ?? DEFAULTS_F.threads), max_time: sol.max_time_s ?? null, timestep_method: sol.timestep_method ?? null, timestep_s: sol.timestep_s ?? null, coordinate_system: sol.coordinate_system ?? null, multigrid: sol.multigrid ?? null }
  // The background material's constants and any other setting the software's own API has, passed through untouched.
  const background = args.background && typeof args.background === 'object' ? Object.fromEntries(Object.entries(args.background).filter(([k, v]) => ['epsilon', 'mue', 'kappa', 'sigma'].includes(k) && v !== undefined && v !== null).map(([k, v]) => [k, Number(v)])) : null
  const apiCalls = Array.isArray(args.api_calls)
    ? args.api_calls.map((c, i) => {
        if (!c || typeof c.method !== 'string' || !c.method.trim()) throw new OpenemsError(`api_calls[${i}]: give method (the name of a method of the solver, the structure, its grid, the background material or the far-field box) and args.`, 'inputs')
        return { on: String(c.on ?? 'fdtd'), method: c.method.trim(), args: Array.isArray(c.args) ? c.args : [], kwargs: c.kwargs && typeof c.kwargs === 'object' ? c.kwargs : {} }
      })
    : []
  if (sar && !sol.cell_constant_material) notes.push('the solver uses constant material per cell (CellConstantMaterial) because an absorption readout needs it; the fields near material edges are slightly coarser')
  const budget = { budget_s: Number(args.budget_s ?? DEFAULTS_F.budget_s), cell_cap: Number(args.cell_cap ?? DEFAULTS_F.cell_cap), estimate_only: Boolean(args.estimate), assumed_mcells_per_s: DEFAULTS_F.assumed_mcells_per_s, speed_file: join(tools.workspace, 'openems', 'output', '.solver-speed.json') }
  const mesh = { cells_per_wavelength: N, ratio: Number(args.mesh?.ratio ?? DEFAULTS_F.ratio), metal_edge: args.mesh?.metal_edge === undefined ? true : Boolean(args.mesh.metal_edge), lines: args.mesh?.lines && typeof args.mesh.lines === 'object' ? args.mesh.lines : null, max_res_mm: args.mesh?.max_res_mm ?? null }
  // A shielding run set beside its reference run (the same source and probes with no shield), by that run's name.
  let shieldingReference = null
  if (args.reference_run) {
    const { dir: refDir, name: refName } = runDir(tools.workspace, String(args.reference_run))
    shieldingReference = join(refDir, 'field_result.json')
    if (!existsSync(shieldingReference)) throw new OpenemsError(`reference_run "${refName}" has not been run (no ${shieldingReference}). Run the same source and probes without the shield first, under that name.`, 'inputs')
  }
  const spec = {
    name,
    kind,
    unit: 1e-3,
    frequency: freq,
    pulse,
    materials,
    bodies: bodies.map((b) => ({ name: b.name, material: b.material, priority: b.priority, shape: b.shape, transform: b.transform, bbox: b.bbox, mesh_edges: b.mesh_edges, mesh_across: b.mesh_across, mesh_mm: b.mesh_mm })),
    ports,
    excite,
    lumped,
    plane_wave: wave,
    walls,
    box: { ...box, source: boxSource },
    mesh,
    probes,
    dumps,
    nf2ff,
    sar,
    solver,
    background,
    api_calls: apiCalls,
    shielding_reference: shieldingReference,
    loss,
    budget,
    view: { max_vertices: Number(args.max_vertices ?? DEFAULTS_F.max_vertices) },
  }
  const sources = {
    frequency: 'given',
    pulse: pulse.source,
    walls: wallsSource,
    box: boxSource,
    mesh: args.mesh?.cells_per_wavelength ? 'cells_per_wavelength given' : `${N} cells per wavelength, the default for ${kind}`,
    far_field: nf2ff ? nf2ff.source : 'off',
    fields: args.fields === undefined ? 'three planes through the structure at the frequency of interest (default)' : 'given',
    solver: `max_steps ${solver.max_steps}, end criterion ${(10 * Math.log10(endCriteria)).toFixed(0)} dB${sol.max_steps || sol.end_criteria || sol.end_dB ? ' (given)' : ' (default)'}`,
    budget: `${budget.budget_s} s and ${budget.cell_cap.toExponential(0)} cells${args.budget_s || args.cell_cap ? ' (given)' : ' (default)'}`,
    background: background && Object.keys(background).length ? `given: ${Object.entries(background).map(([k, v]) => `${k} ${v}`).join(', ')}` : "vacuum (the solver's default)",
    api_calls: apiCalls.length ? `${apiCalls.length} given, applied last` : 'none',
    materials: Object.fromEntries(Object.entries(materials).map(([k, m]) => [k, m.source])),
  }
  return { spec, bodies, materials, sources, notes, resAir, lambda0 }
}

/* ---------------- models ---------------- */

function meshFromInput(input) {
  const n = input.nodes.length
  const x = new Float64Array(n)
  const y = new Float64Array(n)
  const z = new Float64Array(n)
  input.nodes.forEach((p, i) => {
    x[i] = p[0]
    y[i] = p[1]
    z[i] = p[2]
  })
  const tris = input.tris.map((t) => ({ a: t[0], b: t[1], c: t[2], id: t[3] ?? 0 }))
  return { n, x, y, z, tris, tets: [], lines: [] }
}

/** A GLB from a `*_glb_input.json` the Python side wrote, through the Elmer server's writer. Returns the view record. */
export function writeModel(input, path) {
  const mesh = meshFromInput(input)
  if (!mesh.n || !mesh.tris.length) return null
  const fields = (input.fields ?? []).map((f) => {
    let values = f.values
    if (!values || values.length !== mesh.n) {
      // The preview: colour by the body index of each triangle.
      values = new Array(mesh.n).fill(0)
      for (const t of mesh.tris) values[t.a] = values[t.b] = values[t.c] = t.id
    }
    const arr = Float64Array.from(values, Number)
    let min = Infinity
    let max = -Infinity
    for (const v of arr) if (Number.isFinite(v)) (min = Math.min(min, v)), (max = Math.max(max, v))
    if (!Number.isFinite(min)) (min = 0), (max = 1)
    return { id: f.id, label: f.label, unit: f.unit ?? '', values: arr, min, max }
  })
  const glb = writeFieldGlb(mesh, path, { fields: fields.length ? fields : [{ id: 'none', label: 'surface', unit: '', values: new Float64Array(mesh.n), min: 0, max: 1 }], morphs: [] })
  let ext = 0
  for (let a = 0; a < 3; a++) {
    const arr = [mesh.x, mesh.y, mesh.z][a]
    let lo = Infinity
    let hi = -Infinity
    for (const v of arr) (lo = Math.min(lo, v)), (hi = Math.max(hi, v))
    ext = Math.max(ext, hi - lo)
  }
  return { vertices: glb.vertices, triangles: glb.triangles, fields: fields.map((f) => ({ id: f.id, label: f.label, unit: f.unit, min: sig(f.min), max: sig(f.max) })), morphs: [], suggested_scale: 1, extent_mm: sig(ext), cut: null }
}

/* ---------------- the run ---------------- */

function parseSentinel(out, key) {
  const line = out.split(/\r?\n/).find((l) => l.startsWith(`${key} `))
  if (!line) return null
  try {
    return JSON.parse(line.slice(key.length + 1))
  } catch {
    return null
  }
}

function bodySummary(b, materials) {
  const m = materials[b.material] ?? {}
  const shape = b.shape.kind === 'copper' ? { kind: 'copper', layers: b.shape.layers.map((l) => ({ name: l.name, z: l.z, thickness: l.thickness, polygons: l.rings.length })) } : b.shape.kind === 'stl' ? { kind: 'stl', file: b.shape.source_file ?? b.shape.file } : b.shape
  return { name: b.name, shape, material: { id: b.material, kind: m.kind, epsilon: m.epsilon ?? null, kappa_S_m: m.kappa ?? null, conductivity_S_m: m.conductivity ?? m.conductivity_S_m ?? null, density: m.density ?? null, source: m.source }, bbox_mm: b.bbox.map((v) => sig(v, 6)), priority: b.priority, source: b.source }
}

/**
 * The whole run: spec, estimate, solve, readback, models, report. `args` as
 * the tool receives them. Throws OpenemsError with the stage (inputs, bodies,
 * ports, budget, solve) and the question to ask when something is missing.
 */
export async function runFieldRun(args, tools, log = () => undefined) {
  if (!tools.python || !tools.openemsDir) throw new OpenemsError('openEMS and the IDE’s Python for it are not ready on this machine.', 'setup')
  const { dir, name } = runDir(tools.workspace, args.name ?? 'field')
  const tAll = Date.now()
  const timings = {}
  let t0 = Date.now()
  const { spec, bodies, materials, sources, notes, resAir, lambda0 } = await buildFieldSpec(args, tools, dir, name, log)
  timings.prepare = (Date.now() - t0) / 1000
  const specPath = join(dir, 'field_spec.json')
  writeFileSync(specPath, JSON.stringify(spec, null, 1))
  const timeoutS = Number(args.timeout_s ?? Math.max(DEFAULTS_F.timeout_s, spec.budget.budget_s * 1.5 + 300))
  t0 = Date.now()
  const r = await runProcess(tools.python, [join(here, 'field_run.py'), dir], { cwd: dir, env: pythonEnv(tools), timeoutS, onLine: (l) => (/FIELD_RUN|Timestep:|Time for|Speed:|Error|Traceback|Warning/.test(l) ? log(l) : null) })
  timings.python = (Date.now() - t0) / 1000
  const est = parseSentinel(r.out, 'FIELD_RUN_ESTIMATE')
  const refused = parseSentinel(r.out, 'FIELD_RUN_REFUSED')
  if (refused) {
    const why = refused.reason === 'cells' ? `the mesh would have ${Math.round(refused.cells).toLocaleString()} cells, above the cap of ${refused.cell_cap.toExponential(1)}` : `the solve would take up to ${Math.round(refused.seconds_worst)} s (${Math.round(refused.cells).toLocaleString()} cells over ${refused.max_steps} steps at ${refused.mcells_per_s_assumed.toFixed(1)} Mcells/s, ${refused.speed_source}), above the budget of ${refused.budget_s} s`
    throw new OpenemsError(`Not run: ${why}. Tell the person the estimate and ask before raising it: budget_s or cell_cap raise the limit; mesh.cells_per_wavelength (now ${spec.mesh.cells_per_wavelength}) or a smaller box_mm cut the cells; solver.max_steps (now ${spec.solver.max_steps}) cuts the worst-case time; estimate: true returns the estimate alone.`, 'budget')
  }
  const okLine = parseSentinel(r.out, 'FIELD_RUN_OK')
  const errLine = r.out.split(/\r?\n/).find((l) => l.startsWith('FIELD_RUN_ERROR'))
  if (spec.budget.estimate_only) {
    if (!est) throw new OpenemsError(`The estimate did not finish: ${errLine ? errLine.slice('FIELD_RUN_ERROR '.length) : r.killed ? `timed out after ${timeoutS} s` : r.error ?? `exit code ${r.code}`}`, 'estimate', tail(r.out, 30))
    return { ok: true, kind: 'field', field_kind: spec.kind, name, estimate_only: true, estimate: est, what: `The estimate alone, from the solver's own setup: ${Math.round(est.cells).toLocaleString()} cells, a time step of ${est.dt_s.toExponential(2)} s, up to ${est.max_steps} steps per solve, ${est.solves} solve(s): at most about ${Math.round(est.seconds_worst)} s at ${est.mcells_per_s_assumed.toFixed(1)} Mcells/s (${est.speed_source}). Nothing was solved.`, bodies: bodies.map((b) => bodySummary(b, materials)), walls: spec.walls, box: spec.box, inputs: { sources }, notes, files: { dir, spec: specPath, estimate: join(dir, 'estimate.json') }, timings_s: timings }
  }
  const resultPath = join(dir, 'field_result.json')
  if (!okLine || errLine || r.code !== 0 || !existsSync(resultPath)) {
    const why = errLine ? errLine.slice('FIELD_RUN_ERROR '.length) : r.killed ? `timed out after ${timeoutS} s` : r.error ?? `exit code ${r.code}`
    throw new OpenemsError(`The field solve did not finish: ${why}`, errLine && /^FIELD_RUN_ERROR (setup|geometry)/.test(errLine) ? 'geometry' : 'solve', tail(r.out, 30))
  }
  const res = JSON.parse(readFileSync(resultPath, 'utf8'))
  // The models, through the shared writer.
  t0 = Date.now()
  const files = { report: join(dir, `${name}.field.json`), dir, spec: specPath, log: join(dir, 'solver.log'), result: resultPath, estimate: join(dir, 'estimate.json'), ...Object.fromEntries(Object.entries(res.files ?? {}).filter(([k]) => !/glb_input/.test(k))) }
  files.report_rel = relative(tools.workspace, files.report).replace(/\\/g, '/')
  let view = null
  let patternView = null
  let previewView = null
  const models = [
    ['glb_input', `${name}.field.glb`, 'glb', (v) => (view = v)],
    ['pattern_glb_input', `${name}.pattern.glb`, 'pattern_glb', (v) => (patternView = v)],
    ['preview_glb_input', `${name}.preview.glb`, 'preview_glb', (v) => (previewView = v)],
  ]
  for (const [key, file, fk, set] of models) {
    const src = res.files?.[key]
    if (!src || !existsSync(src)) continue
    try {
      const v = writeModel(JSON.parse(readFileSync(src, 'utf8')), join(dir, file))
      if (v) {
        set(v)
        files[fk] = join(dir, file)
        files[`${fk}_rel`] = relative(tools.workspace, join(dir, file)).replace(/\\/g, '/')
      }
    } catch (err) {
      notes.push(`the ${fk.replace('_', ' ')} model could not be written: ${err.message}`)
    }
  }
  timings.models = (Date.now() - t0) / 1000
  timings.total = (Date.now() - tAll) / 1000
  const nPorts = spec.ports.length
  const what = `An openEMS FDTD run of kind ${spec.kind}: ${bodies.length} bod${bodies.length === 1 ? 'y' : 'ies'}, ${nPorts} port${nPorts === 1 ? '' : 's'}${spec.plane_wave ? ', a plane wave' : ''}, walls ${spec.walls.join('/')}, ${Math.round(res.estimate?.cells ?? 0).toLocaleString()} cells, ${spec.excite.length} solve${spec.excite.length === 1 ? '' : 's'}. Every number is the solver's own: S-parameters and impedances from its port classes, the far field from its near-to-far-field transform, the absorption rate from its SAR calculator, the fields from its dumps. The server works out nothing else: the key figures of each curve are its extremes and end points, and the field pictures are on a dB scale.`
  const report = {
    ok: true,
    kind: 'field',
    field_kind: spec.kind,
    name,
    what,
    ports: res.ports,
    frequency_Hz: res.frequency_Hz,
    frequencies_Hz: res.frequencies_Hz,
    s: res.s,
    z: res.z,
    z_ref: res.z_ref,
    delay: res.delay ?? {},
    key: res.key,
    power_check: res.power_check,
    convergence: res.convergence,
    solver: res.solver,
    estimate: res.estimate,
    far_field: res.far_field,
    probes: res.probes ?? [],
    sar: res.sar,
    wave: res.wave,
    shielding: res.shielding ?? null,
    loss: res.loss ?? null,
    planes: res.planes ?? [],
    bodies: bodies.map((b) => bodySummary(b, materials)),
    walls: spec.walls,
    box: spec.box,
    mesh: { cells_per_wavelength: spec.mesh.cells_per_wavelength, res_air_mm: sig(resAir), res_fine_mm: sig(res.estimate?.res_fine_mm), lines: res.estimate?.lines ?? null, cells: res.estimate?.cells ?? null, wavelength_mm: sig(lambda0) },
    inputs: { kind: spec.kind, frequency: spec.frequency, pulse: spec.pulse, walls: spec.walls, box: spec.box, mesh: spec.mesh, ports: spec.ports, excite: spec.excite, parts: spec.lumped, wave: spec.plane_wave, nf2ff: spec.nf2ff, absorption: spec.sar, probes: spec.probes, fields: spec.dumps, solver: spec.solver, background: spec.background, api_calls: spec.api_calls, budget: spec.budget, sources },
    view,
    pattern_view: patternView,
    preview_view: previewView,
    files,
    timings_s: { ...(res.timings_s ?? {}), ...timings },
    notes: [...notes, ...(res.notes ?? [])],
  }
  if (res.power_check && !res.power_check.ok) report.notes.push(res.power_check.note)
  if (res.convergence && !res.convergence.settled) report.notes.push(res.convergence.note)
  writeFileSync(files.report, JSON.stringify(report))
  return report
}

/** A finished field run's report, by name. */
export function readFieldRun(tools, name) {
  const { dir, name: clean } = runDir(tools.workspace, name)
  const file = join(dir, `${clean}.field.json`)
  if (!existsSync(file)) throw new OpenemsError(`There is no finished field run named "${clean}" (no ${file}).`, 'read')
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** What the agent gets back: the report without its curves and arrays, which the window draws. */
export function briefField(report) {
  if (report.estimate_only) return report
  const { s, z, z_ref, delay, frequencies_Hz, probes, far_field, wave, shielding, planes, inputs, view, pattern_view, preview_view, ...rest } = report
  const ff = far_field ? { ...far_field, cuts: (far_field.cuts ?? []).map((c) => ({ f_Hz: c.f_Hz, phi_deg: c.phi_deg, max_dBi: sig(Math.max(...c.dBi)), min_dBi: sig(Math.min(...c.dBi)) })) } : null
  return {
    ...rest,
    curves: Object.keys(s ?? {}),
    z_ref: z_ref ? Object.fromEntries(Object.entries(z_ref).map(([k, v]) => [k, { median_ohm: v.median_ohm, source: v.source }])) : {},
    far_field: ff,
    probes: (probes ?? []).map((p) => ({ name: p.name, kind: p.kind, unit: p.unit, max: p.max, at_s: p.at_s, driven_by: p.driven_by })),
    wave: wave ? { E_dir: wave.E_dir, k_dir: wave.k_dir, f0_Hz: wave.f0_Hz, source: wave.source } : null,
    shielding: shielding ? { reference_run: shielding.reference_run, source: shielding.source, probes: shielding.probes.map((p) => ({ probe: p.probe, unit: p.unit, with_shield_peak: p.with_shield_peak, reference_peak: p.reference_peak })) } : null,
    planes,
    inputs: inputs ? { sources: inputs.sources, walls: inputs.walls, box: inputs.box, solver: inputs.solver, budget: { budget_s: inputs.budget?.budget_s, cell_cap: inputs.budget?.cell_cap } } : undefined,
    view: view ? { vertices: view.vertices, triangles: view.triangles, fields: view.fields.map((f) => f.id) } : null,
    pattern_view: pattern_view ? { vertices: pattern_view.vertices, triangles: pattern_view.triangles } : null,
  }
}

/* ---------------- the expert tier ---------------- */

/**
 * `openems_raw_run`: the person's own openEMS Python script, run unchanged on
 * the IDE's Python in the run's folder by raw_run.py, which arranges only
 * what is around it (the temporary folder, the plotting backend, the viewer,
 * the budget guard on the solver's Run) and reads back what it left through
 * the solver's own readers. `args`: name, script (text) or script_file,
 * budget_s, cell_cap, max_steps_assumed, timeout_s.
 */
export async function runRaw(args, tools, log = () => undefined) {
  if (!tools.python || !tools.openemsDir) throw new OpenemsError('openEMS and the IDE’s Python for it are not ready on this machine.', 'setup')
  const { dir, name } = runDir(tools.workspace, args.name ?? 'raw')
  const tAll = Date.now()
  const notes = []
  let text
  let sourceFile = null
  if (typeof args.script === 'string' && args.script.trim()) text = args.script
  else if (args.script_file) {
    sourceFile = absIn(tools.workspace, String(args.script_file))
    if (!existsSync(sourceFile)) throw new OpenemsError(`The script ${sourceFile} does not exist.`, 'input')
    text = readFileSync(sourceFile, 'utf8')
  } else throw new OpenemsError('Give the person’s script as `script` (its text) or `script_file` (its path). Ask the person for it rather than writing one.', 'input')
  if (!/openEMS|CSXCAD/.test(text)) throw new OpenemsError('The script does not import openEMS or CSXCAD, so it is not a solver script; the expert tier runs the person’s own openEMS Python unchanged.', 'input')
  const rawDir = join(dir, 'raw')
  mkdirSync(rawDir, { recursive: true })
  const scriptPath = join(rawDir, 'script.py')
  writeFileSync(scriptPath, text)
  const speedFile = join(tools.workspace, 'openems', 'output', '.solver-speed.json')
  let speed = DEFAULTS_F.assumed_mcells_per_s
  try {
    if (existsSync(speedFile)) speed = Number(JSON.parse(readFileSync(speedFile, 'utf8')).mcells_per_s) || speed
  } catch {
    /* the assumed speed stands */
  }
  const budget = { budget_s: Number(args.budget_s ?? DEFAULTS_F.budget_s), cell_cap: Number(args.cell_cap ?? DEFAULTS_F.cell_cap), max_steps_assumed: Number(args.max_steps_assumed ?? DEFAULTS_F.max_steps), mcells_per_s: speed }
  const budgetPath = join(dir, 'budget.json')
  writeFileSync(budgetPath, JSON.stringify(budget, null, 1))
  const timeoutS = Number(args.timeout_s ?? Math.max(DEFAULTS_F.timeout_s, budget.budget_s * 1.5 + 300))
  const t0 = Date.now()
  const r = await runProcess(tools.python, [join(here, 'raw_run.py'), dir, scriptPath, budgetPath], { cwd: rawDir, env: pythonEnv(tools), timeoutS, onLine: (l) => (/RAW_RUN|Time for|Speed:|Error|Traceback/.test(l) ? log(l) : null) })
  const pythonS = (Date.now() - t0) / 1000
  const est = parseSentinel(r.out, 'RAW_RUN_ESTIMATE')
  const refused = parseSentinel(r.out, 'RAW_RUN_REFUSED')
  if (refused) {
    const why = refused.reason === 'cells' ? `the script's mesh has ${Math.round(refused.cells).toLocaleString()} cells, above the cap of ${refused.cell_cap.toExponential(1)}` : `the script's solve would take up to ${Math.round(refused.seconds_worst)} s (${Math.round(refused.cells).toLocaleString()} cells over an assumed ${refused.max_steps_assumed} steps at ${refused.mcells_per_s_assumed.toFixed(1)} Mcells/s), above the budget of ${refused.budget_s} s`
    throw new OpenemsError(`Not run: ${why}. Tell the person the estimate and ask before raising it: budget_s or cell_cap raise the limit, max_steps_assumed sets the worst case when the script's own step limit is lower.`, 'budget')
  }
  const okLine = parseSentinel(r.out, 'RAW_RUN_OK')
  const errLine = r.out.split(/\r?\n/).find((l) => l.startsWith('RAW_RUN_ERROR'))
  const resultPath = join(dir, 'field_result.json')
  if (!okLine || errLine || r.code !== 0 || !existsSync(resultPath)) {
    const why = errLine ? errLine.slice('RAW_RUN_ERROR '.length) : r.killed ? `timed out after ${timeoutS} s` : r.error ?? `exit code ${r.code}`
    throw new OpenemsError(`The script did not finish: ${why}`, 'script', tail(r.out, 40))
  }
  const res = JSON.parse(readFileSync(resultPath, 'utf8'))
  const files = { report: join(dir, `${name}.field.json`), dir, script: scriptPath, source: sourceFile, budget: budgetPath, log: join(dir, 'solver.log'), result: resultPath, ...(res.files ?? {}) }
  files.report_rel = relative(tools.workspace, files.report).replace(/\\/g, '/')
  const report = {
    ok: true,
    kind: 'field',
    field_kind: 'raw',
    name,
    what: "The person's own openEMS Python script, run unchanged on the IDE's Python in the run's folder. Arranged around it and not in it: the temporary folder redirected into the run folder, the plotting backend without a window (plt.show saves the figures), the solver's viewer not launched, and the solver's Run guarded by the time budget. Everything below is what the script computed or the solver wrote, read back through the solver's own port, far-field and dump readers; the server interprets nothing.",
    ports: Object.entries(res.ports ?? {}).map(([n, p], i) => ({ index: p.number ?? i + 1, name: n, label: null, kind: p.kind, excite: Boolean(p.excite), impedance: null, start_mm: [0, 0, 0], stop_mm: [0, 0, 0] })),
    frequency_Hz: { start: 0, stop: 0 },
    frequencies_Hz: [],
    s: res.s ?? {},
    z: res.z ?? {},
    z_ref: Object.fromEntries(Object.entries(res.ports ?? {}).filter(([, p]) => p.z_ref).map(([n, p]) => [n, { median_ohm: p.z_ref?.min !== undefined ? null : null, values: null, source: "the port's own Z_ref as the script left it", raw: p.z_ref }])),
    delay: {},
    key: res.key ?? {},
    power_check: null,
    convergence: res.convergence,
    solver: res.solver,
    estimate: est,
    far_field: res.far_field?.length ? { source: "the script's own nf2ff results", results: res.far_field, frequencies_Hz: res.far_field[0].frequencies_Hz, theta_deg: res.far_field[0].theta_deg, phi_deg: res.far_field[0].phi_deg, Dmax_dBi: res.far_field[0].Dmax_dBi, Dmax: res.far_field[0].Dmax, Prad_W: res.far_field[0].Prad_W, P_acc_W: [], cuts: [], s11_min_Hz: null } : null,
    probes: [],
    sar: null,
    wave: null,
    planes: [],
    bodies: [],
    walls: [],
    box: { start: [0, 0, 0], stop: [0, 0, 0], source: "the script's own" },
    mesh: { cells_per_wavelength: 0, res_air_mm: 0, res_fine_mm: null, lines: est?.lines ?? null, cells: est?.cells ?? null, wavelength_mm: 0 },
    inputs: { sources: { script: sourceFile ? `file ${sourceFile}` : 'given as text', budget: `${budget.budget_s} s and ${budget.cell_cap.toExponential(0)} cells` }, script: text.length > 4000 ? text.slice(0, 4000) + '\n# (cut here in the report; the full script is raw/script.py in the run folder)' : text },
    view: null,
    pattern_view: null,
    preview_view: null,
    script: res.script,
    figures: res.figures ?? [],
    namespace: res.namespace ?? {},
    files,
    timings_s: { ...(res.timings_s ?? {}), python: pythonS, total: (Date.now() - tAll) / 1000 },
    notes: [...notes, ...(res.notes ?? [])],
  }
  writeFileSync(files.report, JSON.stringify(report))
  return report
}

/* ---------------- the geometry tool ---------------- */

/**
 * `openems_geometry`: the bodies resolved, converted (STEP to STL, the board
 * to polygons), previewed as a model and reported with their bounding boxes
 * and the wavelength each material allows. Nothing is solved.
 */
export async function runGeometry(args, tools, log = () => undefined) {
  if (!tools.python || !tools.openemsDir) throw new OpenemsError('openEMS and the IDE’s Python for it are not ready on this machine.', 'setup')
  const { dir, name } = runDir(tools.workspace, args.name ?? 'geometry')
  const notes = []
  const fStop = Number(args.f_stop_Hz ?? 1e9)
  const f0 = Number(args.f_start_Hz) > 0 ? (Number(args.f_start_Hz) + fStop) / 2 : fStop / 2
  const N = Number(args.mesh?.cells_per_wavelength ?? 20)
  const resAir = (C0 / fStop) * 1e3 / N
  const t0 = Date.now()
  const { bodies, materials } = await resolveFieldBodies(args.bodies, tools, dir, log, notes, f0, resAir)
  const spec = { name, frequency: { start_Hz: Number(args.f_start_Hz ?? fStop / 2), stop_Hz: fStop, f0_Hz: f0 }, materials, bodies: bodies.map((b) => ({ name: b.name, material: b.material, priority: b.priority, shape: b.shape, transform: b.transform, bbox: b.bbox })) }
  const specPath = join(dir, 'geometry_spec.json')
  writeFileSync(specPath, JSON.stringify(spec, null, 1))
  const r = await runProcess(tools.python, [join(here, 'field_run.py'), dir, '--preview-only'], { cwd: dir, env: pythonEnv(tools), timeoutS: 600, onLine: (l) => (/FIELD_RUN|Error|Traceback/.test(l) ? log(l) : null) })
  const okLine = parseSentinel(r.out, 'FIELD_RUN_OK')
  const errLine = r.out.split(/\r?\n/).find((l) => l.startsWith('FIELD_RUN_ERROR'))
  if (!okLine || errLine || r.code !== 0) throw new OpenemsError(`The preview could not be built: ${errLine ? errLine.slice('FIELD_RUN_ERROR '.length) : r.error ?? `exit code ${r.code}`}`, 'geometry', tail(r.out, 30))
  const input = JSON.parse(readFileSync(join(dir, 'preview_glb_input.json'), 'utf8'))
  const glbPath = join(dir, `${name}.preview.glb`)
  const view = writeModel(input, glbPath)
  const wavelengths = existsSync(join(dir, 'wavelengths.json')) ? JSON.parse(readFileSync(join(dir, 'wavelengths.json'), 'utf8')) : {}
  const bb = bodiesBbox(bodies)
  const report = {
    ok: true,
    kind: 'geometry',
    name,
    what: `${bodies.length} bod${bodies.length === 1 ? 'y' : 'ies'} resolved for a field run (STEP files through Gmsh, boards through KiCAD's Python); nothing solved. The preview model shows them; the wavelengths say how fine a mesh the band needs.`,
    bodies: bodies.map((b) => bodySummary(b, materials)),
    bbox_mm: bb.map((v) => sig(v, 6)),
    size_mm: [bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]].map((v) => sig(v)),
    wavelengths_mm_at_f_stop: wavelengths,
    mesh_hint: { res_air_mm: sig(resAir), cells_per_wavelength: N, f_stop_Hz: fStop },
    materials: Object.fromEntries(Object.entries(materials).map(([k, m]) => [k, { kind: m.kind, epsilon: m.epsilon ?? null, kappa_S_m: m.kappa ?? null, conductivity_S_m: m.conductivity ?? null, density: m.density ?? null, source: m.source }])),
    view,
    files: { dir, spec: specPath, glb: view ? glbPath : null, glb_rel: view ? relative(tools.workspace, glbPath).replace(/\\/g, '/') : null },
    timings_s: { total: (Date.now() - t0) / 1000 },
    notes,
    open: view ? 'The IDE opens the preview model beside this conversation.' : undefined,
  }
  writeFileSync(join(dir, `${name}.geometry.json`), JSON.stringify(report, null, 1))
  return report
}
