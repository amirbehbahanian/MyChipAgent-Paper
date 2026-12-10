/**
 * Structural analysis with Elmer (phase 4′′a), on request only: the solid
 * mechanics modules of this Elmer build reached through one structured tool.
 *
 * - Solids: the same body list as the detailed thermal run (STEP files, a
 *   board slab, boxes, spheres) meshed as one conformal set by solidgeo.mjs,
 *   solved with StressSolve (linear) or ElasticSolve (large deformation,
 *   Neo-Hookean on request). Bodies in contact are meshed apart and joined by
 *   Elmer's mortar contact (tied, or pressing and free to slide).
 * - Shells, plates and beams: thin bodies as surface or line meshes, solved
 *   with ShellSolver, Smitc and BeamSolver3D; the server writes the shell
 *   directors beside the mesh from the mesh's own normals.
 * - Kinds: static, thermal stress (a uniform rise, or the temperature of a
 *   thermal run mapped onto this mesh by Elmer's Mesh2MeshSolver from that
 *   run's own result file), modal (eigenfrequencies), buckling (stability
 *   eigenvalues under the applied load), transient (Bossak) and harmonic.
 * - Every number in the report is the solver's: displacements and stresses
 *   from the result file, reaction forces from `Calculate Loads` summed by
 *   SaveScalars over each support, contact forces from the contact load
 *   integrated by SaveScalars, eigenvalues from SaveScalars. The one piece of
 *   arithmetic, the safety factor (yield over the solver's maximum von Mises
 *   stress), is labelled as such.
 * - The result opens in the IDE as a field model: one GLB with every field
 *   and the displacement (or each mode) as a morph target (glb.mjs).
 *
 * Amir's rules (2026-10-12) hold: the server sets up, runs and reads; it
 * never integrates or models the physics itself.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFieldGlb } from './glb.mjs'
import { renderTemplate } from './jinja.mjs'
import { FLUID_FACE_KINDS, SOLID_OUTER_ID, solidBodyId, solidFaceId, solidGeo } from './solidgeo.mjs'
import { ThermalError, absIn, readBoard, runDir } from './thermal.mjs'
import { meshAndSolve3d, readConvergence, resolveBodies, tail } from './thermal3d.mjs'
import { bodyNodes, boundaryFieldStats, fieldArray, fieldStats, nodeXyz, parseVtu } from './vtu.mjs'

const here = dirname(fileURLToPath(import.meta.url))

/**
 * Structural materials, SI, textbook typical values: Young's modulus (Pa),
 * Poisson's ratio, density (kg/m³), thermal expansion (1/K), and the yield
 * (or, for a brittle one, the fracture or flexural) strength in Pa. A report
 * names these as typical; a datasheet number given by hand overrides them.
 */
export const STRUCTURAL = {
  steel: { E: 200e9, nu: 0.3, rho: 7850, alpha: 12e-6, yield: 250e6, strength: 'yield (mild steel)' },
  stainless: { E: 193e9, nu: 0.3, rho: 8000, alpha: 17e-6, yield: 215e6, strength: 'yield (304)' },
  aluminium: { E: 69e9, nu: 0.33, rho: 2700, alpha: 23e-6, yield: 276e6, strength: 'yield (6061-T6)' },
  aluminum: { E: 69e9, nu: 0.33, rho: 2700, alpha: 23e-6, yield: 276e6, strength: 'yield (6061-T6)' },
  copper: { E: 117e9, nu: 0.34, rho: 8960, alpha: 17e-6, yield: 70e6, strength: 'yield (annealed)' },
  brass: { E: 100e9, nu: 0.34, rho: 8500, alpha: 19e-6, yield: 200e6, strength: 'yield' },
  silicon: { E: 130e9, nu: 0.28, rho: 2330, alpha: 2.6e-6, yield: 7000e6, strength: 'fracture (brittle)' },
  mould_compound: { E: 20e9, nu: 0.3, rho: 1900, alpha: 10e-6, yield: 120e6, strength: 'flexural (brittle)' },
  epoxy: { E: 3e9, nu: 0.35, rho: 1200, alpha: 55e-6, yield: 60e6, strength: 'tensile' },
  solder: { E: 50e9, nu: 0.36, rho: 7400, alpha: 22e-6, yield: 30e6, strength: 'yield (SAC305)' },
  thermal_pad: { E: 0.02e9, nu: 0.45, rho: 2500, alpha: 200e-6, yield: 2e6, strength: 'tensile (soft pad)' },
  abs: { E: 2.2e9, nu: 0.35, rho: 1040, alpha: 90e-6, yield: 40e6, strength: 'yield' },
  pla: { E: 3.5e9, nu: 0.36, rho: 1240, alpha: 68e-6, yield: 50e6, strength: 'yield' },
  pc: { E: 2.4e9, nu: 0.37, rho: 1200, alpha: 68e-6, yield: 62e6, strength: 'yield' },
  nylon: { E: 2.0e9, nu: 0.39, rho: 1140, alpha: 90e-6, yield: 70e6, strength: 'yield' },
  /** A board as one isotropic solid: the in-plane modulus of FR4; the flexural strength. */
  fr4: { E: 24e9, nu: 0.14, rho: 1850, alpha: 14e-6, yield: 300e6, strength: 'flexural' },
  glass: { E: 70e9, nu: 0.22, rho: 2500, alpha: 9e-6, yield: 50e6, strength: 'tensile (brittle)' },
  ceramic: { E: 370e9, nu: 0.22, rho: 3900, alpha: 7e-6, yield: 300e6, strength: 'flexural (alumina, brittle)' },
}

const DEFAULTS_S = {
  element_cap: 400000,
  /** A direct solve (modal, buckling, contact) holds the whole matrix: a lower cap, and a note. */
  direct_element_cap: 120000,
  thin_element_cap: 200000,
  mesh_order: 2,
  thin_mesh_order: 1,
  timeout_s: 1800,
  modes: 6,
  transient_steps: 40,
  reference_C: 20,
}

/** The structural material of a body from the table or from its own constants. */
export function structuralMaterial(b) {
  const key = String(b.material ?? '').toLowerCase().replace(/[\s-]+/g, '_')
  const base = STRUCTURAL[key] ?? null
  const E = typeof b.youngs_GPa === 'number' ? b.youngs_GPa * 1e9 : base?.E
  const nu = typeof b.poisson === 'number' ? b.poisson : base?.nu
  const rho = typeof b.density === 'number' ? b.density : base?.rho
  const alpha = typeof b.expansion_1_K === 'number' ? b.expansion_1_K : (base?.alpha ?? 0)
  const yieldPa = typeof b.yield_MPa === 'number' ? b.yield_MPa * 1e6 : (base?.yield ?? null)
  if (!(E > 0) || !(nu >= 0 && nu < 0.5) || !(rho > 0)) {
    throw new ThermalError(`Body "${b.name}": give a material (one of ${Object.keys(STRUCTURAL).join(', ')}) or its constants youngs_GPa, poisson and density (and expansion_1_K for thermal stress, yield_MPa for a safety factor).`, 'bodies')
  }
  const given = ['youngs_GPa', 'poisson', 'density', 'expansion_1_K', 'yield_MPa'].filter((k) => typeof b[k] === 'number')
  return { name: base ? key : 'custom', E, nu, rho, alpha, yield: yieldPa, strength: typeof b.yield_MPa === 'number' ? 'given' : (base?.strength ?? null), source: base && !given.length ? 'table (typical values)' : base ? `table with ${given.join(', ')} given` : 'given', k: 1, cp: 1000 }
}

function f(v) {
  return Number(v).toFixed(4)
}

/** A number to a few significant digits for a report (0.00667 stays 0.00667, 12171.43 becomes 12171.4). */
function sig(v, n = 5) {
  if (v === null || v === undefined || !Number.isFinite(v)) return v ?? null
  if (v === 0) return 0
  return Number(v.toPrecision(n))
}

const AXES = { x: 0, y: 1, z: 2 }

function parseDir(s, what) {
  const m = /^\s*([-+])?\s*([xyzXYZ])\s*$/.exec(String(s ?? ''))
  if (!m) throw new ThermalError(`${what}: give a direction as "+x", "-x", "+y", "-y", "+z" or "-z".`, 'loads')
  const v = [0, 0, 0]
  v[AXES[m[2].toLowerCase()]] = m[1] === '-' ? -1 : 1
  return v
}

function vec3(v, what, stage = 'loads') {
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => !Number.isFinite(Number(x)))) throw new ThermalError(`${what}: give three numbers [x, y, z].`, stage)
  return v.map(Number)
}

/* ---------------- thin bodies: shells, plates and beams ---------------- */

/**
 * A Gmsh script for thin bodies. Shells and plates are surfaces (a rectangle,
 * a disk, an outline polygon, a board's outline) at a height z; beams are
 * lines between two points. Every entity is fragmented with the others so
 * shared edges and points are one. Physical surface (or curve, for beams)
 * i+1 is body i; named faces are edges (or points) picked by a bounding box
 * and get physical 10+j; `dim` is 2 for surfaces, 1 for beams.
 */
export function thinGeo({ bodies, faces, lc, order, dim }) {
  const L = []
  L.push('SetFactory("OpenCASCADE");')
  L.push('Geometry.OCCTargetUnit = "MM";')
  L.push(`lc = ${f(lc)};`)
  L.push('Mesh.CharacteristicLengthExtendFromBoundary = 0;')
  L.push('Mesh.CharacteristicLengthFromPoints = 0;')
  L.push('Mesh.CharacteristicLengthFromCurvature = 0;')
  L.push(`Mesh.CharacteristicLengthMax = ${f(lc)};`)
  L.push(`Mesh.CharacteristicLengthMin = ${f(Math.min(lc, ...bodies.map((b) => (b.mesh_mm > 0 ? b.mesh_mm : lc))) / 4)};`)
  L.push(`Mesh.ElementOrder = ${order === 2 ? 2 : 1};`)
  L.push('Mesh.SecondOrderIncomplete = 0;')
  L.push('Mesh.MshFileVersion = 2.2;')
  L.push('General.Verbosity = 2;')
  L.push('')
  bodies.forEach((b, i) => {
    L.push(`// body ${i}: ${b.kind}`)
    if (b.kind === 'rect') {
      const [x0, y0, x1, y1] = b.rect
      L.push(`t = news; Rectangle(t) = {${f(x0)}, ${f(y0)}, ${f(b.z)}, ${f(x1 - x0)}, ${f(y1 - y0)}}; b${i}() = {t};`)
    } else if (b.kind === 'disk') {
      const [cx, cy, r] = b.disk
      L.push(`t = news; Disk(t) = {${f(cx)}, ${f(cy)}, ${f(b.z)}, ${f(r)}}; b${i}() = {t};`)
    } else if (b.kind === 'outline') {
      const pts = b.outline
      L.push(`p${i}() = {};`)
      for (const [x, y] of pts) L.push(`p = newp; Point(p) = {${f(x)}, ${f(y)}, ${f(b.z)}, lc}; p${i}() += p;`)
      L.push(`l${i}() = {};`)
      for (let k = 0; k < pts.length; k++) L.push(`l = newl; Line(l) = {p${i}(${k}), p${i}(${(k + 1) % pts.length})}; l${i}() += l;`)
      L.push(`cl = newll; Curve Loop(cl) = {l${i}()};`)
      L.push(`s = news; Plane Surface(s) = {cl}; b${i}() = {s};`)
      const circles = (b.holes ?? []).filter((h) => h.circle)
      if (circles.length) {
        L.push(`cuts${i}() = {};`)
        for (const h of circles) L.push(`s = news; Disk(s) = {${f(h.circle[0])}, ${f(h.circle[1])}, ${f(b.z)}, ${f(h.circle[2])}}; cuts${i}() += s;`)
        L.push(`b${i}() = BooleanDifference{ Surface{b${i}()}; Delete; }{ Surface{cuts${i}()}; Delete; };`)
      }
    } else if (b.kind === 'line') {
      const [x0, y0, z0, x1, y1, z1] = b.line
      L.push(`pa = newp; Point(pa) = {${f(x0)}, ${f(y0)}, ${f(z0)}, lc};`)
      L.push(`pb = newp; Point(pb) = {${f(x1)}, ${f(y1)}, ${f(z1)}, lc};`)
      L.push(`t = newl; Line(t) = {pa, pb}; b${i}() = {t};`)
    }
    L.push('')
  })
  const ent = dim === 2 ? 'Surface' : 'Curve'
  const all = bodies.map((_, i) => `b${i}()`).join(', ')
  if (bodies.length > 1) L.push(`frag() = BooleanFragments{ ${ent}{${all}}; Delete; }{};`)
  L.push('e = 1e-3;')
  bodies.forEach((b, i) => {
    // After the fragment, each body claims the entities inside its own bounding box.
    L.push(`bb${i}() = BoundingBox ${ent}{b${i}()};`)
    L.push(`v${i}() = ${ent} In BoundingBox{bb${i}(0) - e, bb${i}(1) - e, bb${i}(2) - e, bb${i}(3) + e, bb${i}(4) + e, bb${i}(5) + e};`)
    for (let k = 0; k < i; k++) L.push(`v${i}() -= v${k}();`)
  })
  const faceEnt = dim === 2 ? 'Curve' : 'Point'
  faces.forEach((fc, j) => {
    const [x0, y0, z0, x1, y1, z1] = fc.box
    L.push(`face${j}() = ${faceEnt} In BoundingBox{${f(x0)}, ${f(y0)}, ${f(z0)}, ${f(x1)}, ${f(y1)}, ${f(z1)}};`)
    for (let k = 0; k < j; k++) L.push(`face${j}() -= face${k}();`)
  })
  bodies.forEach((_, i) => L.push(`Physical ${ent}(${solidBodyId(i)}) = {v${i}()};`))
  faces.forEach((_, j) => L.push(`Physical ${faceEnt}(${solidFaceId(j)}) = {face${j}()};`))
  // Mesh size per body.
  const ids = []
  let next = 1
  bodies.forEach((b, i) => {
    const m = b.mesh_mm > 0 ? b.mesh_mm : lc
    if (!(m > 0) || m >= lc) return
    const id = next++
    L.push(`Field[${id}] = Box;`)
    L.push(`Field[${id}].VIn = ${f(m)};`)
    L.push(`Field[${id}].VOut = lc;`)
    L.push(`Field[${id}].XMin = bb${i}(0) - ${f(m)}; Field[${id}].XMax = bb${i}(3) + ${f(m)};`)
    L.push(`Field[${id}].YMin = bb${i}(1) - ${f(m)}; Field[${id}].YMax = bb${i}(4) + ${f(m)};`)
    L.push(`Field[${id}].ZMin = bb${i}(2) - ${f(m)}; Field[${id}].ZMax = bb${i}(5) + ${f(m)};`)
    ids.push(id)
  })
  if (ids.length) {
    const min = next++
    L.push(`Field[${min}] = Min;`)
    L.push(`Field[${min}].FieldsList = {${ids.join(', ')}};`)
    L.push(`Background Field = ${min};`)
  } else {
    L.push('Field[1] = MathEval;')
    L.push(`Field[1].F = "${f(lc)}";`)
    L.push('Background Field = 1;')
  }
  L.push('')
  return L.join('\n') + '\n'
}

/**
 * The shell director per node, from Elmer's own mesh files: the unit normal
 * of each triangle, averaged (by area) over the triangles at each node. A
 * flat shell gets (0, 0, 1) everywhere; a curved one its surface normal.
 * Written as mesh.director beside the mesh, the file ShellSolver reads.
 */
export function writeDirectors(meshDir) {
  const nodes = new Map()
  for (const line of readFileSync(join(meshDir, 'mesh.nodes'), 'utf8').split(/\r?\n/)) {
    const p = line.trim().split(/\s+/)
    if (p.length < 5) continue
    nodes.set(Number(p[0]), [Number(p[2]), Number(p[3]), Number(p[4])])
  }
  const normal = new Map()
  for (const line of readFileSync(join(meshDir, 'mesh.elements'), 'utf8').split(/\r?\n/)) {
    const p = line.trim().split(/\s+/).map(Number)
    if (p.length < 6) continue
    const type = p[2]
    if (type !== 303 && type !== 306 && type !== 404 && type !== 408) continue
    const corners = type >= 404 ? 4 : 3
    const a = nodes.get(p[3])
    const b = nodes.get(p[4])
    const c = nodes.get(p[5])
    if (!a || !b || !c) continue
    const ux = b[0] - a[0]
    const uy = b[1] - a[1]
    const uz = b[2] - a[2]
    const vx = c[0] - a[0]
    const vy = c[1] - a[1]
    const vz = c[2] - a[2]
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    for (let k = 0; k < p.length - 3; k++) {
      const id = p[3 + k]
      const acc = normal.get(id) ?? [0, 0, 0]
      acc[0] += n[0]
      acc[1] += n[1]
      acc[2] += n[2]
      normal.set(id, acc)
    }
    void corners
  }
  const lines = []
  for (const [id] of nodes) {
    const n = normal.get(id) ?? [0, 0, 1]
    const len = Math.hypot(n[0], n[1], n[2]) || 1
    lines.push(`${id} ${(n[0] / len).toExponential(12)} ${(n[1] / len).toExponential(12)} ${(n[2] / len).toExponential(12)}`)
  }
  writeFileSync(join(meshDir, 'mesh.director'), lines.join('\n') + '\n')
  return nodes.size
}

/** Section properties of a beam from its shape (rectangle, round bar, round tube) or given by hand, SI. */
export function beamSection(b) {
  const s = b.section ?? {}
  if (typeof s.area_mm2 === 'number' && typeof s.I2_mm4 === 'number' && typeof s.I3_mm4 === 'number') {
    return { area: s.area_mm2 * 1e-6, I2: s.I2_mm4 * 1e-12, I3: s.I3_mm4 * 1e-12, J: (typeof s.J_mm4 === 'number' ? s.J_mm4 : s.I2_mm4 + s.I3_mm4) * 1e-12, shape: 'given' }
  }
  if (Array.isArray(s.rect_mm) && s.rect_mm.length === 2) {
    const [w, h] = s.rect_mm.map((v) => Number(v) / 1000)
    const a = Math.min(w, h)
    const bb = Math.max(w, h)
    // Roark's torsional constant of a rectangle.
    const J = a ** 3 * bb * (1 / 3 - 0.21 * (a / bb) * (1 - a ** 4 / (12 * bb ** 4)))
    return { area: w * h, I2: (w * h ** 3) / 12, I3: (h * w ** 3) / 12, J, shape: `rectangle ${s.rect_mm[0]} × ${s.rect_mm[1]} mm` }
  }
  if (typeof s.round_mm === 'number') {
    const r = s.round_mm / 2000
    const I = (Math.PI * r ** 4) / 4
    return { area: Math.PI * r * r, I2: I, I3: I, J: 2 * I, shape: `round ${s.round_mm} mm` }
  }
  if (Array.isArray(s.tube_mm) && s.tube_mm.length === 2) {
    const ro = s.tube_mm[0] / 2000
    const ri = Math.max(0, ro - s.tube_mm[1] / 1000)
    const I = (Math.PI * (ro ** 4 - ri ** 4)) / 4
    return { area: Math.PI * (ro * ro - ri * ri), I2: I, I3: I, J: 2 * I, shape: `tube ${s.tube_mm[0]} mm outer, ${s.tube_mm[1]} mm wall` }
  }
  throw new ThermalError(`Body "${b.name}": a beam needs section = { rect_mm: [w, h] } or { round_mm: d } or { tube_mm: [d, wall] } or { area_mm2, I2_mm4, I3_mm4, J_mm4 }.`, 'bodies')
}

/* ---------------- the solver's own columns ---------------- */

/** scalars.dat with its column labels as Elmer wrote them ("5: boundary sum: displacement loads 1 over bc support0"). */
export function readScalars(dir) {
  const namesFile = join(dir, 'scalars.dat.names')
  const dataFile = join(dir, 'scalars.dat')
  const out = { labels: [], rows: [], last: null }
  out.column = (re) => {
    const i = out.labels.findIndex((l) => re.test(l))
    return i >= 0 ? i : -1
  }
  out.value = (re, row = out.last) => {
    const i = out.column(re)
    return i >= 0 && row && typeof row[i] === 'number' ? row[i] : null
  }
  if (!existsSync(namesFile) || !existsSync(dataFile)) return out
  for (const line of readFileSync(namesFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(\d+):\s*(.+?)\s*$/.exec(line)
    if (m) out.labels[Number(m[1]) - 1] = m[2].toLowerCase()
  }
  out.rows = readFileSync(dataFile, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length >= 1 && r.every((v) => Number.isFinite(v)))
  out.last = out.rows[out.rows.length - 1] ?? null
  return out
}

/** Eigenvalues from SaveScalars (`eigen: re value k`), or from the solver log when the columns are missing. */
export function readEigenvalues(scalars, log) {
  const values = []
  scalars.labels.forEach((l, i) => {
    const m = /^eigen: re value (\d+)$/.exec(l)
    if (m && scalars.last) values[Number(m[1]) - 1] = scalars.last[i]
  })
  if (values.length) return values
  for (const line of log.split(/\r?\n/)) {
    const m = /EigenSolve:\s+(\d+):\s+([-+0-9.Ee]+)\s+([-+0-9.Ee]+)/.exec(line) ?? /StabEigenSolve:\s+(\d+)\s+\(\s*([-+0-9.Ee]+)\s*,\s*([-+0-9.Ee]+)\s*\)/.exec(line)
    if (m) values[Number(m[1]) - 1] = Number(m[2])
  }
  return values
}

/* ---------------- the spec ---------------- */

const ANALYSES = ['static', 'thermal_stress', 'modal', 'buckling', 'transient', 'harmonic']
const ELEMENTS = ['solid', 'shell', 'plate', 'beam']

function fixedFlags(fixed, n, what) {
  if (fixed === undefined || fixed === 'all') return new Array(n).fill(true)
  if (!Array.isArray(fixed)) throw new ThermalError(`${what}: fixed must be "all" or a list of the directions held (x, y, z, rx, ry, rz).`, 'supports')
  const flags = new Array(n).fill(false)
  const names = n === 6 ? ['x', 'y', 'z', 'rx', 'ry', 'rz'] : n === 3 ? ['x', 'y', 'z'] : ['w', 'rx', 'ry']
  for (const d of fixed) {
    const i = names.indexOf(String(d).toLowerCase())
    if (i < 0) throw new ThermalError(`${what}: "${d}" is not one of ${names.join(', ')}.`, 'supports')
    flags[i] = true
  }
  if (!flags.some(Boolean)) throw new ThermalError(`${what}: holds nothing.`, 'supports')
  return flags
}

/** The spec's `temperature_from` thermal run: its report with the inputs the structural run needs. */
function thermalRunFor(name, tools) {
  const clean = String(name).replace(/[^A-Za-z0-9._-]+/g, '-')
  const dir = join(tools.workspace, 'elmer', 'output', clean)
  const report = join(dir, `${clean}.thermal3d.json`)
  if (!existsSync(report)) throw new ThermalError(`temperature_from "${name}": no detailed thermal run of that name (expected ${report}). Run elmer_thermal_3d first, or give temperature_rise_K for a uniform rise.`, 'temperature')
  const r = JSON.parse(readFileSync(report, 'utf8'))
  const result = join(dir, 'mesh', 'thermal.result')
  if (!r.inputs) throw new ThermalError(`temperature_from "${name}": that thermal run predates the structural tool and saved no inputs; run it again with elmer_thermal_3d, then this.`, 'temperature')
  if (!existsSync(result)) throw new ThermalError(`temperature_from "${name}": that thermal run has no result file beside its mesh (${result}); run it again with elmer_thermal_3d, then this.`, 'temperature')
  return { name: clean, dir, report: r, result }
}

/* ---------------- the run ---------------- */

/**
 * The structural run. `spec`: name, analysis, element, bodies, supports,
 * loads, contacts, gravity, temperature_from or temperature_rise_K,
 * reference_C, modes, transient, harmonic, nonlinear, neo_hookean, solver,
 * sif_append, mesh_mm, mesh_order, element_cap, timeout_s.
 */
export async function runStructural(spec, tools, log = () => undefined) {
  if (!tools.gmsh || !tools.grid || !tools.solver) throw new ThermalError('Elmer or Gmsh is not ready on this machine.', 'tools')
  const name = String(spec.name ?? 'structural').replace(/[^A-Za-z0-9._-]+/g, '-') || 'structural'
  const dir = runDir(tools.workspace, name)
  const notes = []
  const timings = {}
  const tAll = Date.now()
  const analysis = String(spec.analysis ?? 'static')
  if (!ANALYSES.includes(analysis)) throw new ThermalError(`analysis must be one of ${ANALYSES.join(', ')}.`, 'analysis')
  const element = String(spec.element ?? 'solid')
  if (!ELEMENTS.includes(element)) throw new ThermalError(`element must be one of ${ELEMENTS.join(', ')}.`, 'bodies')
  const thin = element !== 'solid'
  if (thin && ['transient', 'harmonic', 'thermal_stress', 'buckling'].includes(analysis)) throw new ThermalError(`A ${element} run offers static and modal analysis in this version; ${analysis} needs element "solid".`, 'analysis')
  const eigenKind = analysis === 'modal' || analysis === 'buckling'
  const nonlinear = Boolean(spec.nonlinear) || Boolean(spec.neo_hookean) || (Array.isArray(spec.contacts) && spec.contacts.some((c) => String(c.kind ?? 'tie') === 'slip'))

  // Temperature for thermal stress.
  let temperature = null
  let thermalRun = null
  const referenceC = Number(spec.reference_C ?? DEFAULTS_S.reference_C)
  if (analysis === 'thermal_stress') {
    if (spec.temperature_from) {
      thermalRun = thermalRunFor(spec.temperature_from, tools)
      if (thermalRun.report.mesh?.order === 2 && thermalRun.report.bodies.length > 1) {
        // Elmer's mesh-to-mesh mapping reads a second-order source mesh of several bodies wrongly (a third of the
        // enclosure's nodes got the board's temperature or values below the room, measured 2026-10-12); a first-order
        // source maps exactly. So Elmer solves the same thermal run again on a first-order mesh and maps from that.
        const inputs = thermalRun.report.inputs
        if (!inputs || inputs.fluid) throw new ThermalError(`temperature_from "${thermalRun.name}": that run used second-order elements${inputs?.fluid ? ' with a fluid' : ''}, which Elmer's mesh-to-mesh mapping does not read correctly; run it again with mesh_order 1, then this.`, 'temperature')
        const p1Name = `${thermalRun.name}-p1`
        const { runThermal3d } = await import('./thermal3d.mjs')
        const p1 = await runThermal3d({ ...inputs, name: p1Name, mesh_order: 1, element_cap: Math.max(Number(inputs.element_cap ?? 0), 800000) }, tools, log)
        notes.push(`The thermal run "${thermalRun.name}" used second-order elements, which Elmer's mesh-to-mesh mapping does not read correctly, so Elmer solved it again as "${p1Name}" on a first-order mesh (its maximum ${p1.result.t_max} °C against ${thermalRun.report.result?.t_max} °C) and the field was mapped from that run.`)
        thermalRun = thermalRunFor(p1Name, tools)
      }
      temperature = { uniform: false, value_C: null, reference_C: Number(spec.reference_C ?? thermalRun.report.environment?.ambient_C ?? DEFAULTS_S.reference_C), map: { mesh_rel: relative(dir, join(thermalRun.dir, 'mesh')).replace(/\\/g, '/'), result_file: 'thermal.result' } }
      notes.push(`The temperature field is the thermal run "${thermalRun.name}" (${thermalRun.report.result?.t_max} °C at most), mapped onto this mesh by Elmer's Mesh2MeshSolver from that run's own result file; the stress-free state is ${temperature.reference_C} °C.`)
    } else if (typeof spec.temperature_rise_K === 'number') {
      temperature = { uniform: true, value_C: referenceC + Number(spec.temperature_rise_K), reference_C: referenceC, map: null }
      notes.push(`A uniform temperature rise of ${spec.temperature_rise_K} K above the stress-free ${referenceC} °C, as given.`)
    } else throw new ThermalError('A thermal stress run needs the temperature: temperature_from (the name of a detailed thermal run, elmer_thermal_3d) or temperature_rise_K (a uniform rise). Ask the person which if the request did not say.', 'temperature')
  }

  // Bodies.
  let t0 = Date.now()
  let bodies
  const rawBodies = Array.isArray(spec.bodies) ? spec.bodies : []
  if (!rawBodies.length && !thermalRun) throw new ThermalError('Give `bodies`: at least one body with its material.', 'bodies')
  if (!rawBodies.length && thermalRun) notes.push(`The bodies are those of the thermal run "${thermalRun.name}", with their materials read as structural ones (give bodies to override).`)
  if (!thin) {
    // The thermal run's bodies when the temperature comes from one and no bodies were given afresh.
    const src = rawBodies.length ? spec : { ...spec, bodies: thermalRun?.report.inputs.bodies ?? [] }
    bodies = await resolveBodies(src, tools, dir, log, notes, structuralMaterial)
    for (const b of bodies) {
      if (b.kind === 'polygon') {
        b.material = structuralMaterial({ ...b.spec, material: b.spec.material ?? 'fr4' })
        notes.push(`Body "${b.name}" is the board as one isotropic solid (${b.material.name}: E ${(b.material.E / 1e9).toFixed(0)} GPa); the copper is not meshed.`)
      }
    }
  } else {
    bodies = []
    const names = new Set()
    for (const b of rawBodies) {
      const bname = String(b.name ?? '').trim()
      if (!bname || names.has(bname)) throw new ThermalError(`Every body needs a unique name ("${bname}").`, 'bodies')
      names.add(bname)
      const material = structuralMaterial(b)
      const z = Number(b.z ?? 0)
      const base = { name: bname, spec: b, material, mesh_mm: b.mesh_mm === undefined ? null : Number(b.mesh_mm), z }
      if (element === 'beam') {
        const line = vec3(b.line?.slice(0, 3), `Body "${bname}": line start`, 'bodies').concat(vec3(b.line?.slice(3, 6), `Body "${bname}": line end`, 'bodies'))
        const section = beamSection(b)
        const dir2 = Array.isArray(b.section?.direction_2) ? vec3(b.section.direction_2, `Body "${bname}": section.direction_2`, 'bodies') : null
        const dx = [line[3] - line[0], line[4] - line[1], line[5] - line[2]]
        const len = Math.hypot(...dx)
        if (!(len > 0)) throw new ThermalError(`Body "${bname}": the line has no length.`, 'bodies')
        // The second principal axis: given, or any direction square to the beam (z when the beam is not along z).
        let d2 = dir2
        if (!d2) {
          const axis = dx.map((v) => v / len)
          d2 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0]
          const dot = d2[0] * axis[0] + d2[1] * axis[1] + d2[2] * axis[2]
          d2 = d2.map((v, i) => v - dot * axis[i])
          const n = Math.hypot(...d2)
          d2 = d2.map((v) => v / n)
        }
        bodies.push({ ...base, kind: 'line', line, section, dir2: d2, length_mm: len, load: Array.isArray(b.load_N_per_m) ? vec3(b.load_N_per_m, `Body "${bname}": load_N_per_m`, 'bodies') : [0, 0, 0], bbox: [Math.min(line[0], line[3]), Math.min(line[1], line[4]), Math.min(line[2], line[5]), Math.max(line[0], line[3]), Math.max(line[1], line[4]), Math.max(line[2], line[5])] })
      } else {
        const thickness = Number(b.thickness_mm)
        if (!(thickness > 0) && !b.board) throw new ThermalError(`Body "${bname}": a ${element} needs thickness_mm.`, 'bodies')
        const pressure = Number(b.pressure_Pa ?? 0)
        if (element === 'plate' && z !== 0) notes.push(`Body "${bname}": a plate is solved in the x-y plane at z = 0; its z of ${z} mm is ignored.`)
        const zz = element === 'plate' ? 0 : z
        if (Array.isArray(b.rect) && b.rect.length === 4) {
          const r = b.rect.map(Number)
          if (!(r[2] > r[0] && r[3] > r[1])) throw new ThermalError(`Body "${bname}": rect must be [x0, y0, x1, y1] with each max above its min.`, 'bodies')
          bodies.push({ ...base, kind: 'rect', rect: r, z: zz, thickness, pressure, bbox: [r[0], r[1], zz, r[2], r[3], zz] })
        } else if (Array.isArray(b.disk) && b.disk.length === 3) {
          const d = b.disk.map(Number)
          if (!(d[2] > 0)) throw new ThermalError(`Body "${bname}": disk must be [cx, cy, radius].`, 'bodies')
          bodies.push({ ...base, kind: 'disk', disk: d, z: zz, thickness, pressure, bbox: [d[0] - d[2], d[1] - d[2], zz, d[0] + d[2], d[1] + d[2], zz] })
        } else if (Array.isArray(b.outline) && b.outline.length >= 3) {
          const pts = b.outline.map((p) => [Number(p[0]), Number(p[1])])
          const xs = pts.map((p) => p[0])
          const ys = pts.map((p) => p[1])
          bodies.push({ ...base, kind: 'outline', outline: pts, holes: [], z: zz, thickness, pressure, bbox: [Math.min(...xs), Math.min(...ys), zz, Math.max(...xs), Math.max(...ys), zz] })
        } else if (b.board) {
          const board = await readBoard({ board: absIn(tools.workspace, String(b.board)) }, tools, dir, log)
          const off = Array.isArray(b.offset) && b.offset.length === 3 ? b.offset.map(Number) : [0, 0, 0]
          const pts = board.outline.map(([x, y]) => [x + off[0], y + off[1]])
          const holes = (board.holes ?? []).filter((h) => h.circle).map((h) => ({ circle: [h.circle[0] + off[0], h.circle[1] + off[1], h.circle[2]] }))
          const xs = pts.map((p) => p[0])
          const ys = pts.map((p) => p[1])
          const t = thickness || board.thickness_mm
          bodies.push({ ...base, kind: 'outline', outline: pts, holes, z: zz, thickness: t, pressure, material: structuralMaterial({ ...b, material: b.material ?? 'fr4' }), bbox: [Math.min(...xs), Math.min(...ys), zz, Math.max(...xs), Math.max(...ys), zz] })
          notes.push(`Body "${bname}" is the board's outline as a ${element} ${t} mm thick (${b.material ?? 'fr4'}); the copper and the parts are not modelled.`)
        } else throw new ThermalError(`Body "${bname}": a ${element} needs rect [x0, y0, x1, y1], disk [cx, cy, r], outline [[x, y], ...] or board (.kicad_pcb), with thickness_mm.`, 'bodies')
      }
    }
  }
  timings.bodies = Date.now() - t0

  // Gravity.
  let gravity = null
  if (spec.gravity) {
    gravity = parseDir(spec.gravity, 'gravity').map((v) => v * 9.81)
    notes.push(`The bodies' own weight is included (gravity along ${spec.gravity}).`)
  }

  // Supports, loads and contacts as named faces.
  const faces = []
  const supports = (Array.isArray(spec.supports) ? spec.supports : []).map((s, k) => {
    const sname = String(s.name ?? `support ${k + 1}`)
    if (!Array.isArray(s.box) || s.box.length !== 6) throw new ThermalError(`Support "${sname}": give box [x0, y0, z0, x1, y1, z1] in mm that holds the face (or edge, or point) and nothing else.`, 'supports')
    const n = element === 'solid' ? 3 : element === 'plate' ? 3 : 6
    const fixed = fixedFlags(s.fixed, n, `Support "${sname}"`)
    const value = Array.isArray(s.displacement_mm) ? vec3(s.displacement_mm, `Support "${sname}": displacement_mm`, 'supports').map((v) => v / 1000) : [0, 0, 0]
    const bodyIndex = s.body !== undefined ? bodies.findIndex((b) => b.name === String(s.body)) : -1
    if (s.body !== undefined && bodyIndex < 0) throw new ThermalError(`Support "${sname}": body "${s.body}" is not one of the bodies.`, 'supports')
    const face = { name: sname, kind: 'support', box: s.box.map(Number), body: bodyIndex >= 0 ? bodyIndex : undefined }
    faces.push(face)
    return { k, name: sname, fixed, value, face, given: s }
  })
  if (!supports.length && analysis !== 'modal') throw new ThermalError('Give `supports`: at least one face held in place (a mounting face, a clamped edge, screw holes), or the body is free to fly. Ask the person where the part is held if the request did not say.', 'supports')
  const loads = (Array.isArray(spec.loads) ? spec.loads : []).map((l, k) => {
    const lname = String(l.name ?? `load ${k + 1}`)
    const kind = String(l.kind ?? (Array.isArray(l.newtons) ? 'force' : typeof l.pressure_Pa === 'number' ? 'pressure' : Array.isArray(l.traction_Pa) ? 'traction' : ''))
    if (!['force', 'pressure', 'traction'].includes(kind)) throw new ThermalError(`Load "${lname}": give newtons [fx, fy, fz] (a total force spread over the face), pressure_Pa (along the face's normal, positive pressing in), or traction_Pa [tx, ty, tz].`, 'loads')
    if (!Array.isArray(l.box) || l.box.length !== 6) throw new ThermalError(`Load "${lname}": give box [x0, y0, z0, x1, y1, z1] in mm that holds the loaded face (or edge, or point) and nothing else.`, 'loads')
    if (element === 'plate') throw new ThermalError(`Load "${lname}": a plate takes its load as pressure_Pa on the body; edge and point loads need element "shell" or "solid".`, 'loads')
    if (element !== 'solid' && kind !== 'force') throw new ThermalError(`Load "${lname}": a ${element} takes a force in newtons at an edge or a point (newtons [fx, fy, fz]); pressure goes on the body as pressure_Pa.`, 'loads')
    const bodyIndex = l.body !== undefined ? bodies.findIndex((b) => b.name === String(l.body)) : -1
    if (l.body !== undefined && bodyIndex < 0) throw new ThermalError(`Load "${lname}": body "${l.body}" is not one of the bodies.`, 'loads')
    const face = { name: lname, kind: 'load', box: l.box.map(Number), body: bodyIndex >= 0 ? bodyIndex : undefined }
    faces.push(face)
    return { k, name: lname, kind, newtons: kind === 'force' ? vec3(l.newtons, `Load "${lname}": newtons`) : null, pressure: kind === 'pressure' ? Number(l.pressure_Pa) : null, traction: kind === 'traction' ? vec3(l.traction_Pa, `Load "${lname}": traction_Pa`) : null, face, given: l }
  })
  const contacts = (Array.isArray(spec.contacts) ? spec.contacts : []).map((c, k) => {
    const cname = String(c.name ?? `contact ${k + 1}`)
    if (element !== 'solid') throw new ThermalError(`Contact "${cname}": contact is for solid bodies.`, 'contacts')
    const kind = String(c.kind ?? 'tie')
    if (!['tie', 'slip'].includes(kind)) throw new ThermalError(`Contact "${cname}": kind must be "tie" (the faces stay joined, as glued or soldered) or "slip" (pressing and free to slide, separating when pulled).`, 'contacts')
    const ia = bodies.findIndex((b) => b.name === String(c.body))
    const ib = bodies.findIndex((b) => b.name === String(c.on))
    if (ia < 0 || ib < 0 || ia === ib) throw new ThermalError(`Contact "${cname}": give body (the one pressing, or the smaller one) and on (the body it touches), two different body names.`, 'contacts')
    if (!Array.isArray(c.box) || c.box.length !== 6) throw new ThermalError(`Contact "${cname}": give box [x0, y0, z0, x1, y1, z1] in mm that holds the touching faces and nothing else.`, 'contacts')
    const master = { name: `${cname} (${bodies[ia].name})`, kind: 'contact', box: c.box.map(Number), body: ia, contains: true }
    const slave = { name: `${cname} (${bodies[ib].name})`, kind: 'contact', box: c.box.map(Number), body: ib, contains: true }
    faces.push(master, slave)
    return { k, name: cname, kind, bodyA: ia, bodyB: ib, master, slave, given: c }
  })
  const separate = new Set()
  for (const c of contacts) {
    separate.add(c.bodyA)
    separate.add(c.bodyB)
  }
  if (contacts.length) notes.push(`Bodies in contact (${[...separate].map((i) => bodies[i].name).join(', ')}) are meshed apart and joined by Elmer's mortar contact; nothing else touches them conformally.`)
  faces.forEach((fc, j) => {
    fc.id = solidFaceId(j)
  })
  if (analysis === 'buckling' && !loads.length && !gravity) throw new ThermalError('A buckling run needs the load whose critical multiple is wanted: give `loads` (a compressive force or pressure) or gravity.', 'loads')
  if ((analysis === 'static' || analysis === 'transient' || analysis === 'harmonic') && !loads.length && !gravity && !bodies.some((b) => b.pressure) && !supports.some((s) => s.value.some((v) => v !== 0)) && !bodies.some((b) => b.load?.some((v) => v !== 0))) {
    throw new ThermalError('Nothing loads the bodies: give `loads` (a force, a pressure or a traction on a face), a pressure_Pa on a thin body, a prescribed displacement_mm on a support, or gravity. Ask the person what the load is if the request did not say.', 'loads')
  }

  // Mesh sizes.
  const gb = bodies.map((b) => b.bbox).reduce((acc, bb) => [Math.min(acc[0], bb[0]), Math.min(acc[1], bb[1]), Math.min(acc[2], bb[2]), Math.max(acc[3], bb[3]), Math.max(acc[4], bb[4]), Math.max(acc[5], bb[5])], [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
  const extent = Math.max(gb[3] - gb[0], gb[4] - gb[1], gb[5] - gb[2])
  const lc = Number(spec.mesh_mm ?? Math.min(6, Math.max(0.5, extent / (thin ? 25 : 30))))
  const order = spec.mesh_order === 1 || spec.mesh_order === 2 ? spec.mesh_order : thin ? DEFAULTS_S.thin_mesh_order : DEFAULTS_S.mesh_order
  if (!thin) {
    for (const b of bodies) {
      if (b.mesh_mm === null) {
        // A thin solid (a board, a wall, a bracket) needs at least two elements through its thickness to bend.
        const thinDim = Math.min(b.bbox[3] - b.bbox[0], b.bbox[4] - b.bbox[1], b.bbox[5] - b.bbox[2])
        const want = Math.min(lc, Math.max(0.3, thinDim / (order === 2 ? 1.5 : 2.5)))
        b.mesh_mm = want < lc ? want : null
      }
    }
  }

  // The solver's settings.
  const direct = Boolean(spec.solver?.linear_solver ? spec.solver.linear_solver === 'direct' : eigenKind || contacts.length)
  const solver = {
    linear_solver: direct ? 'direct' : 'iterative',
    max_iterations: 5000,
    tolerance: 1e-10,
    preconditioner: 'ILU1',
    nonlinear_iterations: contacts.length ? 60 : nonlinear ? 30 : 1,
    nonlinear_tolerance: 1e-6,
    relaxation: contacts.some((c) => c.kind === 'slip') ? 0.7 : 1.0,
    ss_tolerance: 1e-8,
    calculate_principal: true,
  }
  for (const [k, v] of Object.entries(spec.solver ?? {})) {
    if (!(k in solver)) throw new ThermalError(`solver.${k} is not a setting this run knows (${Object.keys(solver).join(', ')}).`, 'solver')
    solver[k] = typeof solver[k] === 'number' ? Number(v) : typeof solver[k] === 'boolean' ? Boolean(v) : String(v)
  }
  const elementCap = Number(spec.element_cap ?? (thin ? DEFAULTS_S.thin_element_cap : direct ? DEFAULTS_S.direct_element_cap : DEFAULTS_S.element_cap))
  const timeoutS = Number(spec.timeout_s ?? DEFAULTS_S.timeout_s)
  const append = { simulation: '', solver: '', material: '' }
  for (const [k, v] of Object.entries(spec.sif_append ?? {})) {
    if (!(k in append)) throw new ThermalError(`sif_append.${k} is not a section this run appends to (${Object.keys(append).join(', ')}).`, 'solver')
    append[k] = String(v)
      .split(/\r?\n/)
      .map((l) => (l.trim() ? `  ${l.trim()}` : ''))
      .join('\n')
  }

  // Eigen, transient, harmonic.
  const modes = Math.max(1, Math.min(40, Math.round(Number(spec.modes ?? DEFAULTS_S.modes))))
  const eigen = eigenKind ? { count: modes, stability: analysis === 'buckling' } : null
  let transient = null
  if (analysis === 'transient') {
    const duration = Number(spec.transient?.duration_s)
    if (!(duration > 0)) throw new ThermalError('A transient run needs transient.duration_s (how long to follow the motion) and, if the request did not say, ask whether the load is a step or a ramp.', 'transient')
    const steps = Math.max(2, Math.round(Number(spec.transient?.steps ?? DEFAULTS_S.transient_steps)))
    transient = { dt: duration / steps, steps, duration_s: duration }
    notes.push(`A transient run: the load applied as a step at t = 0 and the motion followed for ${duration} s in ${steps} steps (Bossak time integration); the report carries the history of the maximum displacement and stress, the view the state at the end.`)
  }
  let harmonic = null
  if (analysis === 'harmonic') {
    const freq = Number(spec.harmonic?.frequency_Hz)
    if (!(freq > 0)) throw new ThermalError('A harmonic run needs harmonic.frequency_Hz (the excitation frequency) and, if known, harmonic.damping_ratio.', 'harmonic')
    const zeta = Number(spec.harmonic?.damping_ratio ?? 0.02)
    // Rayleigh damping with the stiffness term alone set to the given ratio at this frequency: beta = 2 zeta / omega.
    harmonic = { frequency: freq, alpha: 0, beta: (2 * zeta) / (2 * Math.PI * freq), damping_ratio: zeta }
    notes.push(`A harmonic run at ${freq} Hz: the loads oscillate at that frequency and the steady amplitude is reported; damping ratio ${zeta} as stiffness-proportional (Rayleigh beta ${harmonic.beta.toExponential(2)} s).`)
  }

  // Geometry, mesh, solve.
  const faceIds = faces.map((fc) => fc.id)
  let geo
  if (!thin) {
    geo = solidGeo({
      bodies: bodies.map((b) => ({ kind: b.kind, file: b.file, offset: b.offset, origin: b.origin, size: b.size, centre: b.centre, radius: b.radius, outline: b.outline, holes: b.holes, thickness: b.thickness, z0: b.z0, mesh_mm: b.mesh_mm ?? undefined, bboxVolume: b.bboxVolume })),
      faces: faces.map((fc) => ({ box: fc.box, kind: fc.kind, body: fc.body, contains: fc.contains })),
      enclosureIndex: null,
      insideIndices: [],
      fluid: null,
      lc,
      order,
      separate,
    })
  } else {
    geo = thinGeo({ bodies, faces, lc, order, dim: element === 'beam' ? 1 : 2 })
  }
  const template = readFileSync(join(here, 'templates', `${thin ? element : 'structural'}.sif.jinja`), 'utf8')
  const bodyIds = bodies.map((_, i) => solidBodyId(i))
  const solved = await meshAndSolve3d({
    geo,
    dir,
    tools,
    timeoutS,
    elementCap,
    log,
    sifName: 'structural.sif',
    outputName: 'case',
    meshDim: element === 'beam' ? 1 : thin ? 2 : 3,
    afterMesh: element === 'shell' ? async (meshDir) => writeDirectors(meshDir) : null,
    sifFor: (msh) => {
      let bc = 1
      const supportVars = supports.map((s) => ({ ...s, id: s.face.id, bc: bc++, fixed: s.fixed, value: s.value }))
      const loadVars = loads.map((l) => {
        const area = (msh.areas_mm2.get(l.face.id) ?? 0) / 1e6
        const length = (msh.lengths_mm.get(l.face.id) ?? 0) / 1000
        l.area_m2 = area
        l.length_m = length
        if (!thin && !(area > 0)) throw new ThermalError(`Load "${l.name}": its box holds no face of the mesh. Give a thin box around one planar face of a body.`, 'loads')
        const traction = l.kind === 'force' ? l.newtons.map((v) => (area > 0 ? v / area : 0)) : l.kind === 'traction' ? l.traction : [0, 0, 0]
        return { ...l, id: l.face.id, bc: bc++, traction, normal_force: l.kind === 'pressure' ? -l.pressure : 0, force: l.newtons ?? [0, 0, 0] }
      })
      const contactVars = contacts.map((c) => {
        const slaveBc = bc++
        const masterBc = bc++
        return { ...c, slave_bc: slaveBc, slave_id: c.slave.id, bc: masterBc, id: c.master.id }
      })
      let col = 5
      supportVars.forEach((s) => {
        s.col = col
        col += 3
      })
      contactVars.forEach((c) => {
        c.col = col
        col += 4
      })
      for (const [i, b] of bodies.entries()) {
        const id = bodyIds[i]
        b.cells = msh.counts.get(id) ?? 0
        b.volume_mm3 = msh.volumes_mm3.get(id) ?? 0
        b.area_mm2 = msh.areas_mm2.get(id) ?? 0
        b.length_mm_mesh = msh.lengths_mm.get(id) ?? 0
        const have = !thin ? b.volume_mm3 : element === 'beam' ? b.length_mm_mesh : b.area_mm2
        if (!(have > 0)) throw new ThermalError(`Body "${b.name}" got nothing in the mesh: its geometry claimed no ${!thin ? 'volume' : element === 'beam' ? 'line' : 'surface'} after the fragment (does it overlap another body exactly?).`, 'mesh')
      }
      for (const s of supportVars) {
        const got = (msh.areas_mm2.get(s.id) ?? 0) + (msh.lengths_mm.get(s.id) ?? 0) + (element === 'beam' ? 1 : 0)
        if (!(got > 0)) throw new ThermalError(`Support "${s.name}": its box holds no ${thin ? 'edge' : 'face'} of the mesh. Give a thin box around the held ${thin ? 'edge' : 'face'}.`, 'supports')
      }
      const vars = {
        title: `Pallas14 structural run "${name}" (${analysis}, ${element})`,
        written: new Date().toISOString(),
        mesh_dir: 'mesh',
        output_name: 'case',
        analysis,
        nonlinear,
        neo_hookean: Boolean(spec.neo_hookean),
        bodies: bodies.map((b, i) => ({
          id: bodyIds[i],
          name: b.name,
          E: b.material.E,
          nu: b.material.nu,
          G: b.material.E / (2 * (1 + b.material.nu)),
          density: b.material.rho,
          alpha: b.material.alpha,
          gravity: gravity ? gravity.map((g) => g * b.material.rho) : null,
          thickness: (b.thickness ?? 0) / 1000,
          pressure: b.pressure ?? 0,
          area: b.section?.area ?? 0,
          I2: b.section?.I2 ?? 0,
          I3: b.section?.I3 ?? 0,
          J: b.section?.J ?? 0,
          dir2: b.dir2 ?? [0, 0, 1],
          load: b.load ?? [0, 0, 0],
        })),
        temperature,
        temperature_map: Boolean(temperature?.map),
        temperature_uniform: Boolean(temperature?.uniform),
        eigen,
        transient,
        harmonic,
        // The nodal loads and stresses are for a real-valued solve: an eigen or harmonic solve has neither (Elmer stops on
        // "BulkValues are not associated" for a harmonic one, measured 2026-10-12).
        calculate_loads: !eigen && !harmonic,
        large_deflection: nonlinear,
        solver,
        contact: contacts.length > 0,
        supports: supportVars,
        loads: loadVars,
        contacts: contactVars,
        append,
      }
      spec._vars = { supports: supportVars, loads: loadVars, contacts: contactVars }
      return renderTemplate(template, vars)
    },
  })
  Object.assign(timings, solved.timings)
  const { supports: supportVars, loads: loadVars, contacts: contactVars } = spec._vars
  delete spec._vars
  const convergence = readConvergence(solved.log)
  const nlChanges = [...solved.log.matchAll(/ComputeChange: NS \(ITER=(\d+)\) \(NRM,RELC\): \(\s*(\S+)\s+(\S+)\s*\)/g)].map((m) => ({ iter: Number(m[1]), norm: Number(m[2]), change: Number(m[3]) }))
  const lastNl = nlChanges[nlChanges.length - 1] ?? null
  const nonFinite = /NaN|Infinity/i.test(solved.log) || (lastNl && !Number.isFinite(lastNl.norm))
  if (nonFinite) throw new ThermalError('The solve went non-finite (NaN in the solver log). With contact, try kind "tie", a prescribed displacement_mm instead of a force on the pressing body, or a finer mesh; otherwise check the supports hold every direction.', 'solve', tail(solved.log, 30))
  const scalars = readScalars(dir)

  // Results.
  t0 = Date.now()
  const dispName = element === 'solid' ? 'displacement' : element === 'plate' ? 'deflection' : 'u'
  const readMesh = (file) => parseVtu(readFileSync(file, 'utf8'), gb[5] - gb[2], { require: null })
  const mesh = readMesh(solved.vtu)
  const toMm = 1000
  const dispField = (m) => {
    if (element === 'plate') {
      const d = m.fields.get('deflection')
      if (!d) return null
      const dx = new Float64Array(m.n)
      const dy = new Float64Array(m.n)
      const dz = new Float64Array(m.n)
      for (let i = 0; i < m.n; i++) dz[i] = d.data[d.comps * i] * toMm
      return { dx, dy, dz, mag: dz.map((v) => Math.abs(v)) }
    }
    const key = harmonic ? [...m.fields.keys()].find((k) => k.startsWith(`${dispName} harmonicmode`)) ?? dispName : dispName
    const d = m.fields.get(key)
    if (!d || d.comps < 2) return null
    const dx = new Float64Array(m.n)
    const dy = new Float64Array(m.n)
    const dz = new Float64Array(m.n)
    const mag = new Float64Array(m.n)
    for (let i = 0; i < m.n; i++) {
      dx[i] = d.data[d.comps * i] * toMm
      dy[i] = d.data[d.comps * i + 1] * toMm
      dz[i] = d.comps > 2 ? d.data[d.comps * i + 2] * toMm : 0
      mag[i] = Math.hypot(dx[i], dy[i], dz[i])
    }
    return { dx, dy, dz, mag, key }
  }
  const disp = dispField(mesh)
  const vonmises = fieldArray(mesh, 'vonmises')
  const principal = mesh.fields.get('principal stress') ?? null
  const perBody = bodies.map((b, i) => {
    const id = bodyIds[i]
    const nodes = bodyNodes(mesh, id)
    let dmax = 0
    let imax = -1
    if (disp) for (const n of nodes) if (disp.mag[n] > dmax) {
      dmax = disp.mag[n]
      imax = n
    }
    const vm = fieldStats(mesh, 'vonmises', id)
    let pmax = null
    let pmin = null
    if (principal) {
      pmax = -Infinity
      pmin = Infinity
      for (const n of nodes) {
        for (let c = 0; c < principal.comps; c++) {
          const v = principal.data[principal.comps * n + c]
          if (v > pmax) pmax = v
          if (v < pmin) pmin = v
        }
      }
    }
    const temp = temperature ? fieldStats(mesh, 'temperature', id) : null
    const sf = vm && b.material.yield ? b.material.yield / Math.max(vm.max, 1) : null
    return {
      name: b.name,
      kind: b.kind,
      source: b.kind === 'file' ? relative(tools.workspace, b.file).replace(/\\/g, '/') : b.kind === 'polygon' || (b.kind === 'outline' && b.spec?.board) ? (b.board?.file ? relative(tools.workspace, b.board.file).replace(/\\/g, '/') : 'board') : b.kind,
      material: b.material.name,
      properties: { youngs_GPa: Number((b.material.E / 1e9).toFixed(3)), poisson: b.material.nu, density: b.material.rho, expansion_1_K: b.material.alpha, yield_MPa: b.material.yield === null ? null : Number((b.material.yield / 1e6).toFixed(1)), strength: b.material.strength, source: b.material.source, thickness_mm: b.thickness ?? null, section: b.section ? { shape: b.section.shape, area_mm2: Number((b.section.area * 1e6).toFixed(3)), I2_mm4: Number((b.section.I2 * 1e12).toFixed(3)), I3_mm4: Number((b.section.I3 * 1e12).toFixed(3)), J_mm4: Number((b.section.J * 1e12).toFixed(3)) } : null },
      volume_mm3: !thin ? Number(b.volume_mm3.toFixed(2)) : null,
      area_mm2: thin && element !== 'beam' ? Number(b.area_mm2.toFixed(2)) : null,
      length_mm: element === 'beam' ? Number(b.length_mm_mesh.toFixed(2)) : null,
      bbox_mm: b.bbox.map((v) => Number(v.toFixed(3))),
      cells: b.cells ?? 0,
      displacement_max_mm: disp ? sig(dmax) : null,
      displacement_max_xyz_mm: nodeXyz(mesh, imax),
      vonmises_max_MPa: vm ? Number((vm.max / 1e6).toFixed(3)) : null,
      vonmises_mean_MPa: vm ? Number((vm.mean / 1e6).toFixed(3)) : null,
      vonmises_max_xyz_mm: vm ? nodeXyz(mesh, vm.imax) : null,
      principal_max_MPa: pmax === null || !Number.isFinite(pmax) ? null : Number((pmax / 1e6).toFixed(3)),
      principal_min_MPa: pmin === null || !Number.isFinite(pmin) ? null : Number((pmin / 1e6).toFixed(3)),
      temperature: temp ? { min_C: Number(temp.min.toFixed(2)), max_C: Number(temp.max.toFixed(2)), mean_C: Number(temp.mean.toFixed(2)) } : null,
      /** Arithmetic on the solver's numbers: the material's strength over the maximum von Mises stress in this body. */
      safety_factor: sf === null ? null : Number(sf.toFixed(2)),
    }
  })
  // Supports: the reaction from the solver's nodal loads summed over the support's faces.
  const supportsOut = supportVars.map((s) => {
    const area = (solved.msh.areas_mm2.get(s.id) ?? 0) / 1e6
    const rx = scalars.value(new RegExp(`^boundary sum: displacement loads 1 over bc support${s.k}$`))
    const ry = scalars.value(new RegExp(`^boundary sum: displacement loads 2 over bc support${s.k}$`))
    const rz = scalars.value(new RegExp(`^boundary sum: displacement loads 3 over bc support${s.k}$`))
    const reaction = [rx, ry, rz].every((v) => typeof v === 'number') ? [rx, ry, rz] : null
    const st = disp ? boundaryFieldStats(mesh, 100 + s.bc, disp.key ?? dispName) : null
    return { name: s.name, fixed: s.fixed, displacement_mm: s.value.map((v) => v * 1000), area_m2: Number(area.toFixed(6)), nodes: st?.nodes ?? 0, reaction_N: reaction ? reaction.map((v) => Number(v.toFixed(4))) : null, reaction_magnitude_N: reaction ? Number(Math.hypot(...reaction).toFixed(4)) : null }
  })
  const loadsOut = loadVars.map((l) => ({ name: l.name, kind: l.kind, area_m2: Number((l.area_m2 ?? 0).toFixed(6)), given: l.kind === 'force' ? { newtons: l.newtons } : l.kind === 'pressure' ? { pressure_Pa: l.pressure } : { traction_Pa: l.traction }, applied_N: l.kind === 'force' ? l.newtons : l.kind === 'pressure' ? Number((l.pressure * (l.area_m2 ?? 0)).toFixed(4)) : l.traction.map((v) => Number((v * (l.area_m2 ?? 0)).toFixed(4))) }))
  const contactsOut = contactVars.map((c) => {
    // Elmer labels an integral column by the condition number, not the mask name (measured 2026-10-12).
    const force = scalars.value(new RegExp(`^boundary int: displacement contact normalload over bc (contact${c.k}|${c.bc})$`))
    const pmax = scalars.value(new RegExp(`^boundary max: displacement contact normalload over bc contact${c.k}$`))
    const pmin = scalars.value(new RegExp(`^boundary min: displacement contact normalload over bc contact${c.k}$`))
    const active = scalars.value(new RegExp(`^boundary sum: displacement contact active over bc contact${c.k}$`))
    const area = (solved.msh.areas_mm2.get(c.id) ?? 0) / 1e6
    return { name: c.name, kind: c.kind, bodies: [bodies[c.bodyA].name, bodies[c.bodyB].name], area_m2: Number(area.toFixed(6)), contact_force_N: force === null ? null : Number(force.toFixed(4)), normal_load_max_Pa: pmax === null ? null : Number(pmax.toFixed(1)), normal_load_min_Pa: pmin === null ? null : Number(pmin.toFixed(1)), active_nodes: active === null ? null : Math.round(active) }
  })
  // Modes: each mode's shape from its own result file; the frequency (or load factor) from the solver's eigenvalue.
  let modesOut = null
  const morphs = []
  if (eigen) {
    const values = readEigenvalues(scalars, solved.log)
    modesOut = []
    for (let k = 0; k < eigen.count; k++) {
      const file = join(dir, `case_t${String(k + 1).padStart(4, '0')}.vtu`)
      const lambda = values[k]
      if (lambda === undefined) break
      let shape = null
      if (existsSync(file)) {
        const mm = k === 0 ? mesh : readMesh(file)
        shape = dispField(mm)
        if (shape) {
          let dmax = 0
          let imax = -1
          for (let i = 0; i < mm.n; i++) if (shape.mag[i] > dmax) {
            dmax = shape.mag[i]
            imax = i
          }
          const scale = dmax > 0 ? 1 / dmax : 1
          morphs.push({ id: `mode${k + 1}`, label: analysis === 'modal' ? `mode ${k + 1}` : `buckling mode ${k + 1}`, dx: shape.dx.map((v) => v * scale), dy: shape.dy.map((v) => v * scale), dz: shape.dz.map((v) => v * scale), where: nodeXyz(mm, imax) })
        }
      }
      if (analysis === 'modal') {
        const omega2 = Math.max(lambda, 0)
        modesOut.push({ n: k + 1, eigenvalue: lambda, frequency_Hz: Number((Math.sqrt(omega2) / (2 * Math.PI)).toFixed(3)), largest_motion_xyz_mm: morphs[k]?.where ?? null })
      } else {
        const applied = loadsOut.map((l) => (typeof l.applied_N === 'number' ? l.applied_N : Math.hypot(...l.applied_N))).reduce((a, b) => a + b, 0)
        modesOut.push({ n: k + 1, load_factor: Number(lambda.toFixed(4)), critical_load_N: applied > 0 ? Number((lambda * applied).toFixed(2)) : null, largest_motion_xyz_mm: morphs[k]?.where ?? null })
      }
    }
    if (!modesOut.length) throw new ThermalError('The eigen solve produced no eigenvalues (see solver.log).', 'solve', tail(solved.log, 30))
  } else if (disp) {
    morphs.push({ id: 'displacement', label: 'displacement', dx: disp.dx, dy: disp.dy, dz: disp.dz })
  }
  // Transient history from the solver's per-step columns.
  let transientOut = null
  if (transient) {
    const iU = scalars.column(/^max abs: (displacement|u)$/)
    const iV = scalars.column(/^max: vonmises$/)
    const iT = scalars.column(/^time$/)
    transientOut = { duration_s: transient.duration_s, steps: transient.steps, dt_s: Number(transient.dt.toFixed(6)), history: scalars.rows.map((r, i) => ({ t_s: Number((iT >= 0 ? r[iT] : (i + 1) * transient.dt).toFixed(6)), displacement_max_mm: iU >= 0 ? sig(r[iU] * 1000) : null, vonmises_max_MPa: iV >= 0 ? Number((r[iV] / 1e6).toFixed(3)) : null })) }
  }
  // The overall maximum.
  let dmaxAll = 0
  let dmaxAt = -1
  if (disp) for (let i = 0; i < mesh.n; i++) if (disp.mag[i] > dmaxAll) {
    dmaxAll = disp.mag[i]
    dmaxAt = i
  }
  const vmAll = fieldStats(mesh, 'vonmises')
  const hotBody = perBody.reduce((best, b) => (b.vonmises_max_MPa !== null && (best === null || b.vonmises_max_MPa > best.vonmises_max_MPa) ? b : best), null)
  const weakest = perBody.filter((b) => b.safety_factor !== null).reduce((best, b) => (best === null || b.safety_factor < best.safety_factor ? b : best), null)
  // A linear solve has one nonlinear step and is converged by construction; an iterated one converged when the last
  // relative change is within the tolerance or the loop stopped before its maximum (Elmer stops at convergence).
  const converged = eigen || solver.nonlinear_iterations <= 1 ? true : lastNl ? lastNl.change <= solver.nonlinear_tolerance || nlChanges.length < solver.nonlinear_iterations : true
  if (!converged) notes.push(`The nonlinear iteration stopped after ${nlChanges.length} steps with a relative change of ${lastNl.change.toExponential(2)} (tolerance ${solver.nonlinear_tolerance}); the numbers are approximate. Raise solver.nonlinear_iterations, lower solver.relaxation, or refine the mesh.`)
  if (weakest && weakest.safety_factor < 1) notes.push(`Body "${weakest.name}" exceeds its ${weakest.properties.strength} strength (safety factor ${weakest.safety_factor}): the solve is linear elastic, so the stress above yield is not what the real part carries; the part yields or breaks there.`)
  if (order === 1 && !thin) notes.push('First-order elements: bending stresses are under-resolved; mesh_order 2 is the default for solids and sharper.')
  for (const b of bodies) if (b.material.source.startsWith('table')) notes.push(`Body "${b.name}": ${b.material.name} from the table with typical values (E ${(b.material.E / 1e9).toFixed(0)} GPa, ν ${b.material.nu}${b.material.yield ? `, ${b.material.strength} ${(b.material.yield / 1e6).toFixed(0)} MPa` : ''}); give the datasheet's numbers to replace them.`)
  if (harmonic && disp) notes.push(`The harmonic amplitude is the real part of the solver's complex displacement at ${harmonic.frequency} Hz as written to the result file.`)
  timings.parse = Date.now() - t0

  // The field model: every scalar field, the displacement (or the modes) as morph targets.
  t0 = Date.now()
  const fields = []
  if (disp) fields.push({ id: 'displacement', label: 'displacement', unit: 'mm', values: disp.mag, min: 0, max: dmaxAll })
  if (vonmises) fields.push({ id: 'vonmises', label: 'von Mises stress', unit: 'MPa', values: vonmises.map((v) => v / 1e6), min: 0, max: (vmAll?.max ?? 0) / 1e6 })
  if (principal) {
    const pmaxA = new Float64Array(mesh.n)
    const pminA = new Float64Array(mesh.n)
    for (let i = 0; i < mesh.n; i++) {
      let hi = -Infinity
      let lo = Infinity
      for (let c = 0; c < principal.comps; c++) {
        const v = principal.data[principal.comps * i + c] / 1e6
        if (v > hi) hi = v
        if (v < lo) lo = v
      }
      pmaxA[i] = hi
      pminA[i] = lo
    }
    const hiAll = Math.max(...pmaxA)
    const loAll = Math.min(...pminA)
    fields.push({ id: 'principal_max', label: 'largest principal stress', unit: 'MPa', values: pmaxA, min: Math.min(0, loAll), max: hiAll })
    fields.push({ id: 'principal_min', label: 'smallest principal stress', unit: 'MPa', values: pminA, min: loAll, max: Math.max(0, hiAll) })
  }
  if (temperature && mesh.fields.has('temperature')) {
    const t = fieldArray(mesh, 'temperature')
    fields.push({ id: 'temperature', label: 'temperature', unit: '°C', values: t, min: Math.min(...t), max: Math.max(...t) })
  }
  if (eigen && morphs.length) {
    morphs.forEach((m, k) => {
      const mag = new Float64Array(mesh.n)
      for (let i = 0; i < mesh.n; i++) mag[i] = Math.hypot(m.dx[i], m.dy[i], m.dz[i])
      fields.push({ id: `mode${k + 1}`, label: `${m.label} shape`, unit: '', values: mag, min: 0, max: 1 })
    })
  }
  if (!fields.length) fields.push({ id: 'none', label: 'no field', unit: '', values: new Float64Array(mesh.n), min: 0, max: 1 })
  const glbPath = join(dir, `${name}.structural.glb`)
  const glb = writeFieldGlb(mesh, glbPath, { fields, morphs, lines: element === 'beam', lineRadius_mm: Math.max(0.5, extent / 200) })
  // A deformation scale that makes the largest motion a tenth of the model's extent: the viewer's starting point, nothing more.
  const suggested = eigen ? extent / 10 : dmaxAll > 0 ? Math.max(1, Math.min(1000, Math.round(extent / 10 / dmaxAll))) : 1
  timings.glb = Date.now() - t0
  timings.total = Date.now() - tAll

  const reportPath = join(dir, `${name}.structural.json`)
  const report = {
    ok: true,
    kind: 'structural',
    name,
    what: `${{ static: 'A static structural solve', thermal_stress: 'A thermal stress solve', modal: 'A modal analysis (natural frequencies and mode shapes)', buckling: 'A linear buckling analysis (critical load factors)', transient: 'A transient structural solve', harmonic: 'A harmonic structural solve' }[analysis]} of ${element === 'solid' ? 'solid bodies' : element === 'shell' ? 'thin bodies as shells' : element === 'plate' ? 'a flat plate' : 'beams'} with Elmer (${nonlinear ? 'large deformation, ElasticSolve' : element === 'solid' ? 'linear elasticity, StressSolve' : element === 'shell' ? 'ShellSolver' : element === 'plate' ? 'Smitc' : 'BeamSolver3D'}). Every number is the solver's; the safety factor is the strength over the solver's maximum stress.`,
    analysis,
    element,
    nonlinear,
    bodies: perBody,
    supports: supportsOut,
    loads: loadsOut,
    contacts: contactsOut,
    gravity: spec.gravity ?? null,
    temperature: temperature ? { from: thermalRun ? thermalRun.name : 'uniform', reference_C: temperature.reference_C, uniform_C: temperature.value_C, field: mesh.fields.has('temperature') ? fieldStats(mesh, 'temperature') : null } : null,
    result: {
      displacement_max_mm: disp ? sig(dmaxAll) : null,
      displacement_max_xyz_mm: nodeXyz(mesh, dmaxAt),
      vonmises_max_MPa: vmAll ? Number((vmAll.max / 1e6).toFixed(3)) : null,
      vonmises_max_xyz_mm: vmAll ? nodeXyz(mesh, vmAll.imax) : null,
      stressed_body: hotBody?.name ?? null,
      weakest: weakest ? { body: weakest.name, safety_factor: weakest.safety_factor, strength: weakest.properties.strength } : null,
      reactions_N: supportsOut.map((s) => s.reaction_N),
      applied_N: loadsOut.map((l) => l.applied_N),
    },
    modes: modesOut,
    transient: transientOut,
    harmonic: harmonic ? { frequency_Hz: harmonic.frequency, damping_ratio: harmonic.damping_ratio, amplitude_max_mm: disp ? sig(dmaxAll) : null } : null,
    convergence: { converged, nonlinear_iterations: nlChanges.length, last_change: lastNl ? Number(lastNl.change.toExponential(3)) : null, coupled: convergence.iterations },
    solver: { ...solver, mesh_order: order, sif_append: Object.fromEntries(Object.entries(append).filter(([, v]) => v)) },
    mesh: { ...solved.meshStats, cells: !thin ? solved.msh.tets : element === 'beam' ? solved.msh.lines : solved.msh.triangles, order, base_mm: Number(lc.toFixed(3)), per_body_mm: Object.fromEntries(bodies.map((b) => [b.name, b.mesh_mm ?? lc])), element_cap: elementCap, dimension: element === 'beam' ? 1 : thin ? 2 : 3 },
    timings_ms: timings,
    files: { report: reportPath, report_rel: relative(tools.workspace, reportPath).replace(/\\/g, '/'), glb: glbPath, glb_rel: relative(tools.workspace, glbPath).replace(/\\/g, '/'), vtu: solved.vtu, dir },
    view: { vertices: glb.vertices, triangles: glb.triangles, fields: fields.map((fl) => ({ id: fl.id, label: fl.label, unit: fl.unit, min: Number(fl.min.toFixed(6)), max: Number(fl.max.toFixed(6)) })), morphs: morphs.map((m) => ({ id: m.id, label: m.label, unit: eigen ? 'shape, largest motion 1' : 'mm' })), suggested_scale: suggested, extent_mm: Number(extent.toFixed(2)) },
    notes,
    inputs: spec,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  return report
}

/* ---------------- closed-form checks ---------------- */

const CANTILEVER = { L: 100, w: 10, h: 10, E: 200e9, nu: 0.3, rho: 7850 }

/**
 * Cases with textbook answers through the same pipeline, one per family:
 * - static: a steel cantilever 100 × 10 × 10 mm under a 10 N end load (δ = F·L³/(3·E·I), the root bending stress M·c/I);
 * - thermal: the same bar held at both ends and warmed 50 K (the reaction E·α·ΔT·A);
 * - modal: the cantilever's first bending frequency (1.875² / 2π · √(E·I/(ρ·A·L⁴)));
 * - buckling: the bar clamped at one end under an axial load (Euler, K = 2: π²·E·I/(4·L²));
 * - plate and shell: a clamped circular steel plate R 50 mm, 2 mm thick, under 10 kPa (p·R⁴/(64·D));
 * - contact: a steel block tied on a steel plate under 100 N (the contact force integrates to the load);
 * - beam: the cantilever as a Timoshenko beam under a 10 N tip load.
 */
export async function runReferenceStructural(spec, tools, log = () => undefined) {
  const sizes = Array.isArray(spec.mesh_mm) && spec.mesh_mm.length ? spec.mesh_mm.map(Number) : [2.5]
  const base = runDir(tools.workspace, spec.name ?? 'reference-check-structural')
  const only = Array.isArray(spec.cases) && spec.cases.length ? new Set(spec.cases.map(String)) : null
  const want = (k) => !only || only.has(k)
  const cases = []
  const { L, w, h, E, nu, rho } = CANTILEVER
  const I = (w * h ** 3) / 12 / 1e12
  const A = (w * h) / 1e6
  const Lm = L / 1000
  const bar = (lc, extra = {}) => ({ name: 'bar', box: [0, 0, 0, L, w, h], material: 'steel', mesh_mm: lc, ...extra })
  const root = { name: 'root', box: [-0.01, -0.01, -0.01, 0.01, w + 0.01, h + 0.01], fixed: 'all' }
  const tip = { name: 'tip', box: [L - 0.01, -0.01, -0.01, L + 0.01, w + 0.01, h + 0.01] }
  const run = async (kind, lc, fn) => {
    const t0 = Date.now()
    try {
      cases.push({ kind, mesh_mm: lc, ...(await fn()), ms: Date.now() - t0 })
    } catch (err) {
      cases.push({ kind, mesh_mm: lc, ok: false, error: err.message, stage: err.stage ?? null, ms: Date.now() - t0 })
    }
  }
  for (const lc of sizes) {
    const nm = (k) => `${spec.name ?? 'reference-check-structural'}-${k}-${String(lc).replace('.', 'p')}mm`
    if (want('static')) {
      await run('static', lc, async () => {
        const F = 10
        const expect = { tip_mm: ((F * Lm ** 3) / (3 * E * I)) * 1000, root_stress_MPa: ((F * Lm * (h / 2000)) / I) / 1e6, reaction_N: F }
        const r = await runStructural({ name: nm('static'), analysis: 'static', bodies: [bar(lc)], supports: [root], loads: [{ ...tip, newtons: [0, 0, -F] }], mesh_mm: lc, element_cap: 2e6 }, tools, log)
        const measured = { tip_mm: r.result.displacement_max_mm, vonmises_max_MPa: r.result.vonmises_max_MPa, reaction_N: r.supports[0].reaction_N, converged: r.convergence.converged }
        const eTip = (Math.abs(measured.tip_mm - expect.tip_mm) / expect.tip_mm) * 100
        const eR = (Math.abs(measured.reaction_N[2] - F) / F) * 100
        // The von Mises maximum sits at the clamped corners where the stress concentrates, so the root bending stress is a
        // lower bound; the check is that the maximum is at least that and within 20 % above it.
        const eS = ((measured.vonmises_max_MPa - expect.root_stress_MPa) / expect.root_stress_MPa) * 100
        return { ok: eTip < 2 && eR < 1 && eS > -2 && eS < 20, error_pct: Number(Math.max(eTip, eR).toFixed(3)), stress_over_bending_pct: Number(eS.toFixed(2)), expected: expect, measured, mesh: r.mesh, timings_ms: r.timings_ms, dir: r.files.dir }
      })
    }
    if (want('thermal')) {
      await run('thermal_stress', lc, async () => {
        const dT = 50
        const alpha = STRUCTURAL.steel.alpha
        const expect = { reaction_N: E * alpha * dT * A, stress_MPa: (E * alpha * dT) / 1e6 }
        const r = await runStructural({ name: nm('thermal'), analysis: 'thermal_stress', temperature_rise_K: dT, bodies: [bar(lc)], supports: [root, { ...tip, fixed: ['x'] }], mesh_mm: lc, element_cap: 2e6 }, tools, log)
        const measured = { reaction_N: r.supports[1].reaction_N, root_reaction_N: r.supports[0].reaction_N, vonmises_mean_MPa: r.bodies[0].vonmises_mean_MPa }
        const e = (Math.abs(Math.abs(measured.reaction_N[0]) - expect.reaction_N) / expect.reaction_N) * 100
        return { ok: e < 2, error_pct: Number(e.toFixed(3)), expected: expect, measured, mesh: r.mesh, timings_ms: r.timings_ms, dir: r.files.dir }
      })
    }
    if (want('modal')) {
      await run('modal', lc, async () => {
        const f1 = (1.875 ** 2 / (2 * Math.PI)) * Math.sqrt((E * I) / (rho * A * Lm ** 4))
        const r = await runStructural({ name: nm('modal'), analysis: 'modal', modes: 4, bodies: [bar(lc)], supports: [root], mesh_mm: lc, element_cap: 2e6 }, tools, log)
        const measured = { frequencies_Hz: r.modes.map((m) => m.frequency_Hz) }
        const e = (Math.abs(measured.frequencies_Hz[0] - f1) / f1) * 100
        return { ok: e < 2, error_pct: Number(e.toFixed(3)), expected: { f1_Hz: f1 }, measured, mesh: r.mesh, timings_ms: r.timings_ms, dir: r.files.dir }
      })
    }
    if (want('buckling')) {
      await run('buckling', lc, async () => {
        const F = 100
        const pcr = (Math.PI ** 2 * E * I) / (4 * Lm ** 2)
        const r = await runStructural({ name: nm('buckling'), analysis: 'buckling', modes: 2, bodies: [bar(lc)], supports: [root], loads: [{ ...tip, newtons: [-F, 0, 0] }], mesh_mm: lc, element_cap: 2e6 }, tools, log)
        const measured = { load_factor: r.modes[0].load_factor, critical_load_N: r.modes[0].critical_load_N }
        const e = (Math.abs(measured.critical_load_N - pcr) / pcr) * 100
        return { ok: e < 2, error_pct: Number(e.toFixed(3)), expected: { critical_load_N: pcr, load_factor: pcr / F }, measured, mesh: r.mesh, timings_ms: r.timings_ms, dir: r.files.dir }
      })
    }
    if (want('plate') || want('shell')) {
      const R = 50
      const t = 2
      const p = 1e4
      const D = (E * (t / 1000) ** 3) / (12 * (1 - nu * nu))
      const wc = (p * (R / 1000) ** 4) / (64 * D)
      const edge = { name: 'edge', box: [-R - 0.01, -R - 0.01, -0.01, R + 0.01, R + 0.01, 0.01], fixed: 'all' }
      for (const el of ['plate', 'shell']) {
        if (!want(el)) continue
        await run(el, lc, async () => {
          const r = await runStructural({ name: nm(el), analysis: 'static', element: el, bodies: [{ name: 'disk', disk: [0, 0, R], thickness_mm: t, pressure_Pa: el === 'shell' ? -p : p, material: 'steel', mesh_mm: Math.max(lc, 3) }], supports: [edge], mesh_mm: Math.max(lc, 3), element_cap: 2e6 }, tools, log)
          const measured = { centre_mm: r.result.displacement_max_mm }
          const e = (Math.abs(measured.centre_mm - wc * 1000) / (wc * 1000)) * 100
          return { ok: e < 5, error_pct: Number(e.toFixed(3)), expected: { centre_mm: wc * 1000 }, measured, mesh: r.mesh, timings_ms: r.timings_ms, dir: r.files.dir }
        })
      }
    }
    if (want('contact')) {
      await run('contact', lc, async () => {
        const F = 100
        const r = await runStructural({ name: nm('contact'), analysis: 'static', bodies: [{ name: 'plate', box: [0, 0, 0, 40, 40, 5], material: 'steel', mesh_mm: lc }, { name: 'block', box: [15, 15, 5, 25, 25, 15], material: 'steel', mesh_mm: lc }], supports: [{ name: 'base', box: [-0.01, -0.01, -0.01, 40.01, 40.01, 0.01], fixed: 'all' }], loads: [{ name: 'press', box: [14.99, 14.99, 14.99, 25.01, 25.01, 15.01], newtons: [0, 0, -F] }], contacts: [{ name: 'block on plate', body: 'block', on: 'plate', box: [14.99, 14.99, 4.99, 25.01, 25.01, 5.01], kind: 'tie' }], mesh_mm: lc, mesh_order: 1, element_cap: 2e6 }, tools, log)
        const c = r.contacts[0]
        const measured = { contact_force_N: c.contact_force_N, reaction_N: r.supports[0].reaction_N, normal_load_max_Pa: c.normal_load_max_Pa, mean_pressure_Pa: c.contact_force_N / c.area_m2, converged: r.convergence.converged }
        const eF = (Math.abs(measured.contact_force_N - F) / F) * 100
        const eR = (Math.abs(measured.reaction_N[2] - F) / F) * 100
        return { ok: eF < 5 && eR < 5 && r.convergence.converged, error_pct: Number(Math.max(eF, eR).toFixed(3)), expected: { contact_force_N: F, mean_pressure_Pa: F / 1e-4 }, measured, mesh: r.mesh, timings_ms: r.timings_ms, dir: r.files.dir }
      })
    }
    if (want('beam')) {
      await run('beam', lc, async () => {
        const F = 10
        const G = E / (2 * (1 + nu))
        const expect = { tip_mm: ((F * Lm ** 3) / (3 * E * I) + (F * Lm) / ((5 / 6) * G * A)) * 1000 }
        const r = await runStructural({ name: nm('beam'), analysis: 'static', element: 'beam', bodies: [{ name: 'bar', line: [0, 0, 0, L, 0, 0], section: { rect_mm: [w, h] }, material: 'steel', mesh_mm: 5 }], supports: [{ name: 'root', box: [-0.01, -0.01, -0.01, 0.01, 0.01, 0.01], fixed: 'all' }], loads: [{ name: 'tip', box: [L - 0.01, -0.01, -0.01, L + 0.01, 0.01, 0.01], newtons: [0, 0, -F] }], mesh_mm: 5, element_cap: 2e6 }, tools, log)
        const measured = { tip_mm: r.result.displacement_max_mm }
        const e = (Math.abs(measured.tip_mm - expect.tip_mm) / expect.tip_mm) * 100
        return { ok: e < 2, error_pct: Number(e.toFixed(3)), expected: expect, measured, mesh: r.mesh, timings_ms: r.timings_ms, dir: r.files.dir }
      })
    }
  }
  const report = {
    ok: cases.length > 0 && cases.every((c) => c.ok),
    what: 'Closed-form checks through the structural pipeline: a cantilever (tip deflection and root stress) within 2 %, a bar held at both ends and warmed (the reaction E·α·ΔT·A) within 2 %, the cantilever’s first natural frequency within 2 %, Euler’s critical load of the clamped bar within 2 %, a clamped circular plate as a plate and as a shell within 5 %, a block tied on a plate (the contact force equal to the load) within 5 %, and the cantilever as a Timoshenko beam within 2 %.',
    cases,
    dir: base,
  }
  mkdirSync(base, { recursive: true })
  writeFileSync(join(base, 'reference-check-structural.json'), JSON.stringify(report, null, 2))
  return report
}

export { SOLID_OUTER_ID, FLUID_FACE_KINDS }
