/**
 * The detailed 3D thermal run (phase 4′): several solid bodies meshed as one
 * conformal set and solved together with Elmer, on request only, as deep as
 * the person asked for.
 *
 * - Bodies come from STEP or BREP files (the enclosure FreeCAD saved, a
 *   heatsink, any solid), from a KiCAD board (its outline extruded, with the
 *   phase 4 homogenised conductivities), or as plain boxes and spheres (a
 *   part as a lumped block). Each has a material and, when it heats, a power
 *   spread over its volume.
 * - Gmsh imports and fragments them (solidgeo.mjs), ElmerGrid converts, the
 *   3D template becomes the solver input, ElmerSolver runs, and the VTU is
 *   read back per body and per boundary. The outer surface convects; inside a
 *   named enclosure body the surfaces see the still, warmer air of the phase 4
 *   lumped balance; named faces can be held at a temperature, given a flux or
 *   convect on their own.
 * - When the person asked for the air (or another fluid) to be modelled, one
 *   more body is the fluid: the cavity of the enclosure, or a box around the
 *   solids, cut around them and meshed with them. Elmer's Navier-Stokes
 *   solver runs on it, laminar, with buoyancy (natural convection) or a
 *   stream from an inlet (forced), and the heat equation carries the
 *   convection. Natural convection runs as a false transient (the robust
 *   path, measured 2026-10-12); forced flow as a steady coupled loop.
 * - A transient run (a warm-up, "after ten minutes") steps the real heat
 *   capacities in time and reports the history of the maximum.
 * - Someone who knows the solver can set its iterations, tolerances,
 *   relaxation, element order and scheme, and append raw Elmer input.
 * - The result is a report the window shows beside a coloured 3D model (a GLB
 *   with one colour per vertex, written here with no library; a second one
 *   without the enclosure when there is one), with an element cap and an
 *   energy balance so a bad mesh is refused and a bad solve is flagged, never
 *   quoted. Every report says what was lumped and what the flow model is not.
 *
 * Board-level questions stay with the slab of thermal.mjs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderTemplate } from './jinja.mjs'
import { FLUID_FACE_KINDS, FLUID_WALL_ID, SOLID_INSIDE_ID, SOLID_OUTER_ID, solidBodyId, solidFaceId, solidGeo } from './solidgeo.mjs'
import { DEFAULTS, MATERIALS, ThermalError, absIn, effectiveSlab, enclosureStep, readBoard, readScalarsNamed, robinHeat, runDir, runProcess } from './thermal.mjs'
import { bodyStats, boundaryStats, fluidStats, parseVtu, triangleBodies, vtuIdForBc } from './vtu.mjs'

const here = dirname(fileURLToPath(import.meta.url))

/** Solid materials for the detailed run, SI: conductivity W/(m·K), density kg/m³, heat capacity J/(kg·K). */
export const SOLIDS = {
  copper: { k: 385, rho: 8960, cp: 385 },
  aluminium: { k: 200, rho: 2700, cp: 900 },
  aluminum: { k: 200, rho: 2700, cp: 900 },
  steel: { k: 45, rho: 7850, cp: 490 },
  brass: { k: 110, rho: 8500, cp: 380 },
  silicon: { k: 148, rho: 2330, cp: 700 },
  /** A plastic-packaged part as one lumped block. */
  mould_compound: { k: 0.9, rho: 1900, cp: 900 },
  epoxy: { k: 0.3, rho: 1200, cp: 1000 },
  thermal_pad: { k: 3, rho: 2500, cp: 1000 },
  abs: { k: 0.17, rho: 1040, cp: 1400 },
  pla: { k: 0.13, rho: 1240, cp: 1800 },
  pc: { k: 0.2, rho: 1200, cp: 1200 },
  nylon: { k: 0.25, rho: 1140, cp: 1700 },
  /** The laminate alone; a board body from a .kicad_pcb gets the homogenised, anisotropic values instead. */
  fr4: { k: 0.3, rho: 1850, cp: 1100 },
  glass: { k: 1.0, rho: 2500, cp: 840 },
  ceramic: { k: 25, rho: 3900, cp: 880 },
}

/** Fluids the detailed run can mesh, SI at about 25 °C: density, dynamic viscosity, conductivity, heat capacity, thermal expansion 1/K. */
export const FLUIDS = {
  air: { density: 1.16, viscosity: 1.85e-5, conductivity: 0.026, heat_capacity: 1005, expansion: 3.4e-3 },
  water: { density: 997, viscosity: 8.9e-4, conductivity: 0.6, heat_capacity: 4180, expansion: 2.1e-4 },
}

/** Electric conductivity in S/m for a body that carries current (phase 4′′c, Joule heating); a value by hand overrides it. */
export const ELECTRIC_CONDUCTIVITY = { copper: 5.8e7, aluminium: 3.5e7, aluminum: 3.5e7, brass: 1.5e7, steel: 1.4e6, stainless: 1.4e6, solder: 7e6, silicon: 1e-3 }

/** A column of scalars.dat by its label in scalars.dat.names (the solver's own "res:" results among them). */
function scalarByLabel(dir, re) {
  const namesFile = join(dir, 'scalars.dat.names')
  const dataFile = join(dir, 'scalars.dat')
  if (!existsSync(namesFile) || !existsSync(dataFile)) return null
  let index = -1
  for (const line of readFileSync(namesFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(\d+):\s*(.+?)\s*$/.exec(line)
    if (m && re.test(m[2].toLowerCase())) index = Number(m[1]) - 1
  }
  if (index < 0) return null
  const rows = readFileSync(dataFile, 'utf8').split(/\r?\n/).filter((l) => l.trim())
  const last = rows[rows.length - 1]?.trim().split(/\s+/).map(Number)
  return last && Number.isFinite(last[index]) ? last[index] : null
}

const DEFAULTS_3D = {
  element_cap: 400000,
  mesh_order: 2,
  timeout_s: 900,
  /** With a fluid: first-order elements (a quarter of the flow unknowns), a longer budget, and the solver settings measured on 2026-10-12. */
  fluid_mesh_order: 1,
  fluid_timeout_s: 2400,
  fluid_element_cap: 300000,
  /** 60 steps of 1 s: 40 of 0.5 s left the phase 6 board in its box still drifting 0.19 % per step (measured 2026-10-12). */
  pseudo_steps: 60,
  pseudo_dt_s: 1.0,
  /** The solids' heat capacity is scaled by this in a false transient so they settle within the pseudo time. */
  pseudo_damping: 0.01,
  transient_steps: 40,
}

/** The solver knobs an expert may set; the defaults are what converged in the spike (natural: 15 flow iterations with Newton in a steady loop diverged with 3; the false transient with 3 held). */
function solverDefaults(fluid, scheme) {
  const forced = fluid?.flow === 'forced'
  return {
    ss_max_iterations: fluid ? (scheme === 'steady' ? 60 : 1) : 1,
    ss_tolerance: fluid ? 1e-4 : 1e-6,
    flow_nonlinear_iterations: scheme === 'steady' ? (forced ? 3 : 15) : 3,
    flow_nonlinear_tolerance: 1e-5,
    flow_relaxation: 0.8,
    heat_relaxation: fluid ? 0.8 : 1.0,
    newton_after_iterations: forced ? 2 : 3,
    newton_after_tolerance: 1e-2,
    linear_max_iterations: 2000,
    linear_tolerance: 1e-8,
    preconditioner: 'ILU1',
    stabilize: true,
  }
}

function tail(text, n = 20) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-n)
    .join('\n')
}

/* ---------------- the msh file: the volume of each body, the area of each surface ---------------- */

/**
 * Read a Gmsh msh2 file for the volume of each physical volume (summing the
 * tetrahedra's volumes from their four corners), the area of each physical
 * surface, and the element counts.
 */
export function mshVolumes(text) {
  const nodes = new Map()
  const nodeBlock = /\$Nodes\s+(\d+)\s+([\s\S]*?)\$EndNodes/.exec(text)
  if (!nodeBlock) throw new ThermalError('The mesh file has no nodes.', 'mesh')
  for (const line of nodeBlock[2].split(/\r?\n/)) {
    const p = line.trim().split(/\s+/)
    if (p.length < 4) continue
    nodes.set(Number(p[0]), [Number(p[1]), Number(p[2]), Number(p[3])])
  }
  const elBlock = /\$Elements\s+(\d+)\s+([\s\S]*?)\$EndElements/.exec(text)
  if (!elBlock) throw new ThermalError('The mesh file has no elements.', 'mesh')
  const volumes = new Map()
  const areas = new Map()
  const lengths = new Map()
  const counts = new Map()
  let tets = 0
  let triangles = 0
  let lineCount = 0
  for (const line of elBlock[2].split(/\r?\n/)) {
    const p = line.trim().split(/\s+/).map(Number)
    if (p.length < 4) continue
    const type = p[1]
    const ntags = p[2]
    const phys = p[3]
    const n0 = 3 + ntags
    if (type === 1 || type === 8) {
      // A line (a beam element, or the edge of a shell): its length per physical group (phase 4′′).
      const a = nodes.get(p[n0])
      const b = nodes.get(p[n0 + 1])
      if (!a || !b) continue
      lengths.set(phys, (lengths.get(phys) ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]))
      lineCount++
      continue
    }
    if (type === 2 || type === 9) {
      triangles++
      const a = nodes.get(p[n0])
      const b = nodes.get(p[n0 + 1])
      const c = nodes.get(p[n0 + 2])
      if (!a || !b || !c) continue
      const ux = b[0] - a[0]
      const uy = b[1] - a[1]
      const uz = b[2] - a[2]
      const vx = c[0] - a[0]
      const vy = c[1] - a[1]
      const vz = c[2] - a[2]
      const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
      areas.set(phys, (areas.get(phys) ?? 0) + area)
      continue
    }
    if (type === 3 || type === 16 || type === 10) {
      // A quadrilateral (a structured mesh's boundary, phase 4′′b): its area as two triangles.
      triangles++
      const q = [0, 1, 2, 3].map((k) => nodes.get(p[n0 + k]))
      if (q.some((x) => !x)) continue
      const tri = (a, b, c) => 0.5 * Math.hypot((b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
      areas.set(phys, (areas.get(phys) ?? 0) + tri(q[0], q[1], q[2]) + tri(q[0], q[2], q[3]))
      continue
    }
    if (type === 5 || type === 17 || type === 12) {
      // A hexahedron: its volume as the six tetrahedra on its body diagonal, counted as one cell.
      const h = Array.from({ length: 8 }, (_, k) => nodes.get(p[n0 + k]))
      if (h.some((x) => !x)) continue
      const tetv = (a, b, c, d) => Math.abs((b[0] - a[0]) * ((c[1] - a[1]) * (d[2] - a[2]) - (c[2] - a[2]) * (d[1] - a[1])) - (b[1] - a[1]) * ((c[0] - a[0]) * (d[2] - a[2]) - (c[2] - a[2]) * (d[0] - a[0])) + (b[2] - a[2]) * ((c[0] - a[0]) * (d[1] - a[1]) - (c[1] - a[1]) * (d[0] - a[0]))) / 6
      let v = 0
      for (const [a, b, c, d] of [[0, 1, 3, 6], [0, 1, 6, 5], [0, 5, 6, 4], [0, 3, 2, 6], [0, 2, 7, 6], [0, 7, 4, 6]]) v += tetv(h[a], h[b], h[c], h[d])
      volumes.set(phys, (volumes.get(phys) ?? 0) + v)
      counts.set(phys, (counts.get(phys) ?? 0) + 1)
      tets++
      continue
    }
    if (type !== 4 && type !== 11) continue
    const a = nodes.get(p[n0])
    const b = nodes.get(p[n0 + 1])
    const c = nodes.get(p[n0 + 2])
    const d = nodes.get(p[n0 + 3])
    if (!a || !b || !c || !d) continue
    const ax = b[0] - a[0]
    const ay = b[1] - a[1]
    const az = b[2] - a[2]
    const bx = c[0] - a[0]
    const by = c[1] - a[1]
    const bz = c[2] - a[2]
    const cx = d[0] - a[0]
    const cy = d[1] - a[1]
    const cz = d[2] - a[2]
    const v = Math.abs(ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
    volumes.set(phys, (volumes.get(phys) ?? 0) + v)
    counts.set(phys, (counts.get(phys) ?? 0) + 1)
    tets++
  }
  return { volumes_mm3: volumes, areas_mm2: areas, lengths_mm: lengths, counts, tets, triangles, lines: lineCount, nodes: nodes.size }
}

export { tail }

/* ---------------- the bodies ---------------- */

/** A material from the solids table or a conductivity given by hand. */
function materialFor(b) {
  if (typeof b.k === 'number' && b.k > 0) return { name: b.material ? String(b.material) : 'custom', k: b.k, rho: Number(b.density ?? 2000), cp: Number(b.heat_capacity ?? 1000), anisotropic: false }
  const key = String(b.material ?? '').toLowerCase().replace(/[\s-]+/g, '_')
  const m = SOLIDS[key]
  if (!m) throw new ThermalError(`Body "${b.name}": unknown material "${b.material ?? ''}". Give one of ${Object.keys(SOLIDS).join(', ')}, or k in W/(m·K).`, 'bodies')
  return { name: key, k: m.k, rho: m.rho, cp: m.cp, anisotropic: false }
}

/**
 * Gmsh's own view of the file bodies before anything is meshed: how many
 * solids each file holds and its bounding box. A short Gmsh run that parses
 * the files, prints and exits (-0), so the claim order and the report know
 * each body's extent.
 */
async function probeFiles(fileBodies, dir, tools, log) {
  if (!fileBodies.length) return new Map()
  const L = ['SetFactory("OpenCASCADE");', 'Geometry.OCCTargetUnit = "MM";']
  const out = join(dir, 'bodies.txt').replace(/\\/g, '/')
  L.push(`Printf("start") > "${out}";`)
  fileBodies.forEach((b, i) => {
    L.push(`b${i}() = ShapeFromFile("${b.file.replace(/\\/g, '/')}");`)
    L.push(`bb${i}() = BoundingBox Volume{b${i}()};`)
    L.push(`Printf("body ${i} %g %g %g %g %g %g %g", #b${i}(), bb${i}(0), bb${i}(1), bb${i}(2), bb${i}(3), bb${i}(4), bb${i}(5)) >> "${out}";`)
  })
  writeFileSync(join(dir, 'probe.geo'), L.join('\n') + '\n')
  const g = await runProcess(tools.gmsh, ['probe.geo', '-0', '-v', '2'], { cwd: dir, env: {}, timeoutS: 300, onLine: log })
  const text = existsSync(join(dir, 'bodies.txt')) ? readFileSync(join(dir, 'bodies.txt'), 'utf8') : ''
  const found = new Map()
  for (const line of text.split(/\r?\n/)) {
    const m = /^body (\d+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+)/.exec(line.trim())
    if (m) found.set(Number(m[1]), { solids: Number(m[2]), bbox: [Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7]), Number(m[8])] })
  }
  fileBodies.forEach((b, i) => {
    const r = found.get(i)
    if (!r || !(r.solids > 0)) throw new ThermalError(`Gmsh could not read a solid from ${b.file} for body "${b.name}" (${g.code === 0 ? 'no volume in the file' : g.error ?? `exit code ${g.code}`}).`, 'bodies', tail(g.out))
  })
  return found
}

/**
 * Turn the agent's body list into geometry builders with materials, bounding
 * boxes and heat. `materialFn` (phase 4′′) replaces the thermal material lookup
 * for the structural run, whose bodies carry elastic constants instead.
 */
export async function resolveBodies(spec, tools, dir, log, notes, materialFn = materialFor) {
  const raw = Array.isArray(spec.bodies) ? spec.bodies : []
  if (!raw.length) throw new ThermalError('Give `bodies`: at least one solid (a file, a board, a box or a sphere) with its material.', 'bodies')
  if (raw.length > 24) throw new ThermalError('At most 24 bodies in one run; merge the small ones or leave them out.', 'bodies')
  const names = new Set()
  const bodies = []
  for (const b of raw) {
    const name = String(b.name ?? '').trim()
    if (!name) throw new ThermalError('Every body needs a name.', 'bodies')
    if (names.has(name)) throw new ThermalError(`Two bodies are named "${name}".`, 'bodies')
    if (name.toLowerCase() === 'fluid' || name.toLowerCase() === 'air') throw new ThermalError(`"${name}" is the name the fluid takes; name the solid body something else.`, 'bodies')
    names.add(name)
    const watts = Number(b.watts ?? 0)
    if (!(watts >= 0)) throw new ThermalError(`Body "${name}": watts must be a number of at least 0.`, 'bodies')
    const meshMm = b.mesh_mm === undefined ? null : Number(b.mesh_mm)
    // An offset moves the body into the frame the others use: a board body starts at its outline's lower-left
    // corner, while a STEP from FreeCAD sits where FreeCAD put it (KiCAD's page frame, plus what the fit-check centred).
    const off = Array.isArray(b.offset) && b.offset.length === 3 ? b.offset.map(Number) : [0, 0, 0]
    if (off.some((v) => !Number.isFinite(v))) throw new ThermalError(`Body "${name}": offset must be [dx, dy, dz] in mm.`, 'bodies')
    const base = { name, watts, mesh_mm: meshMm, offset: off, spec: b, joule: Boolean(b.joule) }
    if (b.file) {
      const file = absIn(tools.workspace, String(b.file))
      if (!existsSync(file)) throw new ThermalError(`Body "${name}": the file ${file} does not exist.`, 'bodies')
      if (!/\.(step|stp|brep|brp|iges|igs)$/i.test(file)) throw new ThermalError(`Body "${name}": ${file} is not a STEP, BREP or IGES file (save the FreeCAD document as STEP first).`, 'bodies')
      bodies.push({ ...base, kind: 'file', file, material: materialFn(b) })
    } else if (b.board) {
      const board = await readBoard({ board: absIn(tools.workspace, String(b.board)) }, tools, dir, log)
      const slab = effectiveSlab(board, Number(b.copper_um ?? DEFAULTS.copper_um))
      const z0 = Number(b.z0 ?? 0) + off[2]
      const shift = (pts) => pts.map(([x, y]) => [x + off[0], y + off[1]])
      bodies.push({
        ...base,
        kind: 'polygon',
        outline: shift(board.outline),
        holes: (board.holes ?? []).map((hh) => (hh.circle ? { circle: [hh.circle[0] + off[0], hh.circle[1] + off[1], hh.circle[2]] } : hh.polygon ? { polygon: shift(hh.polygon) } : hh)),
        thickness: board.thickness_mm,
        z0,
        board: { file: board.file, bbox_mm: board.bbox_mm, thickness_mm: board.thickness_mm, layers: slab.layers.length },
        material: { name: 'board, homogenised FR4 and copper', anisotropic: true, k_inplane: slab.k_inplane, k_through: slab.k_through, rho: slab.density, cp: slab.heat_capacity },
        bbox: [off[0], off[1], z0, off[0] + board.bbox_mm[0], off[1] + board.bbox_mm[1], z0 + board.thickness_mm],
      })
      notes.push(`Body "${name}" is the board as one homogenised slab (k ${slab.k_inplane.toFixed(1)} in-plane, ${slab.k_through.toFixed(2)} through, from its copper coverage); the copper is not meshed.`)
    } else if (Array.isArray(b.box) && b.box.length === 6) {
      const [x0, y0, z0, x1, y1, z1] = b.box.map((v, i) => Number(v) + off[i % 3])
      if (!(x1 > x0 && y1 > y0 && z1 > z0)) throw new ThermalError(`Body "${name}": box must be [x0, y0, z0, x1, y1, z1] with each max above its min.`, 'bodies')
      bodies.push({ ...base, kind: 'box', origin: [x0, y0, z0], size: [x1 - x0, y1 - y0, z1 - z0], material: materialFn(b), bbox: [x0, y0, z0, x1, y1, z1] })
    } else if (Array.isArray(b.sphere) && b.sphere.length === 4) {
      const [x, y, z, r] = [Number(b.sphere[0]) + off[0], Number(b.sphere[1]) + off[1], Number(b.sphere[2]) + off[2], Number(b.sphere[3])]
      if (!(r > 0)) throw new ThermalError(`Body "${name}": sphere needs [x, y, z, radius] with a radius above 0.`, 'bodies')
      bodies.push({ ...base, kind: 'sphere', centre: [x, y, z], radius: r, material: materialFn(b), bbox: [x - r, y - r, z - r, x + r, y + r, z + r] })
    } else {
      throw new ThermalError(`Body "${name}": give one of file (STEP), board (.kicad_pcb), box [x0, y0, z0, x1, y1, z1] or sphere [x, y, z, r].`, 'bodies')
    }
  }
  // File bodies: ask Gmsh for their solids and bounding boxes.
  const fileBodies = bodies.filter((b) => b.kind === 'file')
  const probed = await probeFiles(fileBodies, dir, tools, log)
  fileBodies.forEach((b, i) => {
    const r = probed.get(i)
    b.bbox = r.bbox.map((v, k) => v + b.offset[k % 3])
    b.solids = r.solids
    if (r.solids > 1) notes.push(`Body "${b.name}" holds ${r.solids} solids in its file; they are one body with one material here.`)
  })
  for (const b of bodies) {
    const [x0, y0, z0, x1, y1, z1] = b.bbox
    b.bboxVolume = (x1 - x0) * (y1 - y0) * (z1 - z0)
  }
  return bodies
}

/* ---------------- the fluid ---------------- */

const AXES = { x: 0, y: 1, z: 2 }

/** "+x", "-z" and the like into an axis index and a sign. */
function parseDirection(s, what) {
  const m = /^\s*([-+])?\s*([xyzXYZ])\s*$/.exec(String(s ?? ''))
  if (!m) throw new ThermalError(`${what}: give a direction as "+x", "-x", "+y", "-y", "+z" or "-z".`, 'fluid')
  return { axis: AXES[m[2].toLowerCase()], sign: m[1] === '-' ? -1 : 1 }
}

/**
 * The fluid section of the tool's input resolved against the bodies: the
 * region (a box, or the cavity of the enclosure body), the medium's
 * properties, the flow (buoyancy, or a stream), and the faces the run adds
 * on the fluid's exposed surfaces. Throws a question-shaped error when an
 * input the person must supply is missing, so the agent asks rather than
 * guesses.
 */
function resolveFluid(spec, bodies, enclosureIndex, ambient, notes) {
  const fs = spec.fluid
  if (!fs) return null
  const medium = String(fs.medium ?? 'air').toLowerCase()
  const base = medium === 'custom' ? null : FLUIDS[medium]
  if (medium !== 'custom' && !base) throw new ThermalError(`fluid.medium "${fs.medium}" is not one of ${Object.keys(FLUIDS).join(', ')} or custom (with properties).`, 'fluid')
  const props = { ...(base ?? {}), ...(fs.properties ?? {}) }
  for (const key of ['density', 'viscosity', 'conductivity', 'heat_capacity', 'expansion']) {
    if (!(Number(props[key]) > 0)) throw new ThermalError(`fluid.properties.${key} is needed for a custom medium (a positive number, SI).`, 'fluid')
    props[key] = Number(props[key])
  }
  const region = String(fs.region ?? (enclosureIndex !== null ? 'enclosure' : 'box'))
  let box
  if (region === 'enclosure') {
    if (enclosureIndex === null) throw new ThermalError('fluid.region is "enclosure" but no body is named in `enclosure`: name the closed body whose cavity holds the fluid, or give fluid.region "box" with fluid.box.', 'fluid')
    box = bodies[enclosureIndex].bbox.slice()
  } else if (region === 'box') {
    if (!Array.isArray(fs.box) || fs.box.length !== 6) throw new ThermalError('fluid.region "box" needs fluid.box = [x0, y0, z0, x1, y1, z1] in mm, the air around the solids (several body sizes larger than them; a stream needs room upstream and downstream).', 'fluid')
    box = fs.box.map(Number)
    if (box.some((v) => !Number.isFinite(v)) || !(box[3] > box[0] && box[4] > box[1] && box[5] > box[2])) throw new ThermalError('fluid.box must be [x0, y0, z0, x1, y1, z1] with each max above its min.', 'fluid')
  } else throw new ThermalError(`fluid.region "${region}" is not "enclosure" or "box".`, 'fluid')
  const flow = String(fs.flow ?? '')
  if (flow !== 'natural' && flow !== 'forced') throw new ThermalError('fluid.flow must be "natural" (still surroundings, the fluid moves by buoyancy alone) or "forced" (a fan, a pump, a stream, with velocity_m_s and direction). Ask the person which, if the request did not say.', 'fluid')
  const gravity = parseDirection(fs.gravity ?? '-z', 'fluid.gravity')
  const gravityDir = [0, 0, 0]
  gravityDir[gravity.axis] = gravity.sign
  let forced = null
  if (flow === 'forced') {
    const v = Number(fs.velocity_m_s)
    if (!(v > 0)) throw new ThermalError('A forced flow needs fluid.velocity_m_s, the speed of the incoming stream (from the fan or pump flow rate divided by the opening area, or the stated air speed). Ask the person for it rather than assuming one.', 'fluid')
    const dir = parseDirection(fs.direction, 'A forced flow needs fluid.direction, the way the stream travels')
    const inletC = typeof fs.inlet_C === 'number' ? fs.inlet_C : ambient
    forced = { velocity: v, axis: dir.axis, sign: dir.sign, inlet_C: inletC }
    if (region === 'enclosure' && !(Array.isArray(spec.faces) && spec.faces.some((fc) => fc.kind === 'inlet'))) throw new ThermalError('A forced flow through an enclosure needs the openings as named faces: at least one face of kind "inlet" (the vent or fan opening the stream enters, a thin box around it) and one "outlet". Ask the person where the air enters and leaves if the request did not say.', 'fluid')
  }
  const vel = [0, 0, 0]
  if (forced) vel[forced.axis] = forced.sign * forced.velocity
  const refC = forced ? forced.inlet_C : ambient
  const meshMm = fs.mesh_mm === undefined ? null : Number(fs.mesh_mm)
  const marginMm = fs.margin_mm === undefined ? null : Number(fs.margin_mm)
  return {
    medium,
    props,
    region,
    box,
    flow,
    forced,
    gravityDir,
    gravityAxis: gravity.axis,
    initialVelocity: vel,
    referenceC: refC,
    buoyancy: flow === 'natural' || fs.buoyancy === true,
    mesh_mm: meshMm,
    margin_mm: marginMm,
    insideEnclosure: region === 'enclosure',
    name: medium === 'custom' ? 'fluid' : medium,
  }
}

/** The faces the run adds on the fluid's exposed surfaces for a box region: an inlet and an outlet across the stream, slip on the sides; or the room all round. */
function autoFluidFaces(fluid, ambient) {
  if (!fluid || fluid.region !== 'box') return []
  const [x0, y0, z0, x1, y1, z1] = fluid.box
  const e = 1e-3
  const plane = (axis, atMin) => {
    const lo = [x0 - e, y0 - e, z0 - e]
    const hi = [x1 + e, y1 + e, z1 + e]
    const at = atMin ? [x0, y0, z0][axis] : [x1, y1, z1][axis]
    lo[axis] = at - e
    hi[axis] = at + e
    return [...lo, ...hi]
  }
  if (!fluid.forced) return []
  const names = ['x', 'y', 'z']
  const faces = []
  const a = fluid.forced.axis
  const inletAtMin = fluid.forced.sign > 0
  faces.push({ name: `inlet (${names[a]} ${inletAtMin ? 'min' : 'max'} face)`, kind: 'inlet', box: plane(a, inletAtMin), velocity: fluid.initialVelocity, temperature_C: fluid.forced.inlet_C, auto: true })
  faces.push({ name: `outlet (${names[a]} ${inletAtMin ? 'max' : 'min'} face)`, kind: 'outlet', box: plane(a, !inletAtMin), auto: true })
  for (let ax = 0; ax < 3; ax++) {
    if (ax === a) continue
    faces.push({ name: `slip (${names[ax]} min face)`, kind: 'slip', box: plane(ax, true), axis: ax + 1, auto: true })
    faces.push({ name: `slip (${names[ax]} max face)`, kind: 'slip', box: plane(ax, false), axis: ax + 1, auto: true })
  }
  void ambient
  return faces
}

/* ---------------- the GLB with a colour per vertex ---------------- */

const STOPS = [
  [0, [38, 70, 160]],
  [0.25, [40, 140, 190]],
  [0.5, [230, 200, 60]],
  [0.75, [235, 120, 40]],
  [1, [190, 30, 30]],
]

function colourOf(t) {
  const x = Math.max(0, Math.min(1, t))
  for (let i = 1; i < STOPS.length; i++) {
    if (x <= STOPS[i][0]) {
      const [a, ca] = STOPS[i - 1]
      const [b, cb] = STOPS[i]
      const f = (x - a) / (b - a)
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f].map((v) => v / 255)
    }
  }
  return STOPS[STOPS.length - 1][1].map((v) => v / 255)
}

/**
 * The surface of the result as a binary glTF: the surface triangles the
 * solver wrote that `keep` accepts (by default all of them), one position
 * and one colour per used node, an unlit material so the colours read as
 * the scale and not as shading. The viewer in the IDE reads it like any GLB.
 */
export function writeGlb(mesh, path, { tmin, tmax, keep = null }) {
  const tris = keep ? mesh.tris.filter((t, i) => keep(t, i)) : mesh.tris
  const used = new Map()
  const order = []
  for (const t of tris) {
    for (const i of [t.a, t.b, t.c]) {
      if (!used.has(i)) {
        used.set(i, order.length)
        order.push(i)
      }
    }
  }
  const nv = order.length
  const pos = new Float32Array(nv * 3)
  const col = new Float32Array(nv * 3)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  const span = tmax - tmin || 1
  order.forEach((i, k) => {
    // glTF is y-up; the board's z (thickness) goes up on screen, so (x, y, z) becomes (x, z, -y).
    const p = [mesh.x[i], mesh.z[i], -mesh.y[i]]
    for (let a = 0; a < 3; a++) {
      pos[3 * k + a] = p[a]
      if (p[a] < min[a]) min[a] = p[a]
      if (p[a] > max[a]) max[a] = p[a]
    }
    const c = colourOf((mesh.temperature[i] - tmin) / span)
    col[3 * k] = c[0]
    col[3 * k + 1] = c[1]
    col[3 * k + 2] = c[2]
  })
  if (!nv) {
    min.fill(0)
    max.fill(0)
  }
  const idx = new Uint32Array(tris.length * 3)
  tris.forEach((t, k) => {
    idx[3 * k] = used.get(t.a)
    idx[3 * k + 1] = used.get(t.b)
    idx[3 * k + 2] = used.get(t.c)
  })
  const pad4 = (n) => (n + 3) & ~3
  const posBytes = pos.byteLength
  const colBytes = col.byteLength
  const idxBytes = idx.byteLength
  const binLen = pad4(posBytes) + pad4(colBytes) + pad4(idxBytes)
  const bin = Buffer.alloc(binLen)
  Buffer.from(pos.buffer).copy(bin, 0)
  Buffer.from(col.buffer).copy(bin, pad4(posBytes))
  Buffer.from(idx.buffer).copy(bin, pad4(posBytes) + pad4(colBytes))
  const json = {
    asset: { version: '2.0', generator: 'Pallas14 Elmer server (phase 4 prime)' },
    extensionsUsed: ['KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'temperature' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0, mode: 4 }] }],
    materials: [{ name: 'temperature', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true, extensions: { KHR_materials_unlit: {} } }],
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes), byteLength: colBytes, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes) + pad4(colBytes), byteLength: idxBytes, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: nv, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nv, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: idx.length, type: 'SCALAR' },
    ],
  }
  let jsonText = JSON.stringify(json)
  while (jsonText.length % 4) jsonText += ' '
  const jsonBuf = Buffer.from(jsonText, 'utf8')
  const total = 12 + 8 + jsonBuf.length + 8 + binLen
  const out = Buffer.alloc(total)
  out.write('glTF', 0, 'ascii')
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(total, 8)
  out.writeUInt32LE(jsonBuf.length, 12)
  out.writeUInt32LE(0x4e4f534a, 16)
  jsonBuf.copy(out, 20)
  const binAt = 20 + jsonBuf.length
  out.writeUInt32LE(binLen, binAt)
  out.writeUInt32LE(0x004e4942, binAt + 4)
  bin.copy(out, binAt + 8)
  writeFileSync(path, out)
  return { vertices: nv, triangles: tris.length, bytes: total }
}

/* ---------------- the solver's own account of the run ---------------- */

/**
 * What ElmerSolver's log says about convergence: the last relative change of
 * each equation in the coupled loop, how many coupled iterations ran, and
 * whether anything went non-finite.
 */
export function readConvergence(log) {
  const last = new Map()
  let iterations = 0
  for (const line of log.split(/\r?\n/)) {
    const m = /ComputeChange: SS \(ITER=(\d+)\) \(NRM,RELC\): \(\s*(\S+)\s+(\S+)\s*\) :: (.+)$/.exec(line)
    if (!m) continue
    iterations = Math.max(iterations, Number(m[1]))
    last.set(m[4].trim(), { norm: Number(m[2]), change: Number(m[3]) })
  }
  const nonFinite = /NaN|Infinity/i.test(log) || [...last.values()].some((v) => !Number.isFinite(v.norm) || !Number.isFinite(v.change))
  return { iterations, last: Object.fromEntries(last), nonFinite }
}

/** The rows SaveScalars wrote (one per time step): max, min and mean temperature. */
function historyRows(named) {
  return named.rows.map((r) => ({ t_max: r[0], t_min: r[1], t_mean: r[2] }))
}

/* ---------------- the run ---------------- */

function sif3d(vars) {
  const template = readFileSync(join(here, 'templates', 'thermal3d.sif.jinja'), 'utf8')
  return renderTemplate(template, { written: new Date().toISOString(), max_iterations: 5000, tolerance: 1e-10, output_name: 'case', mesh_dir: 'mesh', ...vars })
}

/**
 * Mesh, convert and solve a general run in `dir`. Refuses a mesh above the
 * element cap before the solver is started. The structural, flow and raw
 * runs of phase 4′′ reuse it with their own sif name, mesh dimension (3 for
 * solids, 2 for a shell or plate surface, 1 for beams), output name and the
 * hook `afterMesh` (which writes a shell's director file beside the mesh).
 */
export async function meshAndSolve3d({ geo, dir, tools, timeoutS, elementCap, log, sifFor, sifName = 'thermal3d.sif', outputName = 'case', meshDim = 3, afterMesh = null, gmshExtra = [] }) {
  const t = {}
  writeFileSync(join(dir, 'solid.geo'), geo)
  let t0 = Date.now()
  const g = await runProcess(tools.gmsh, ['solid.geo', `-${meshDim}`, '-format', 'msh2', '-o', 'solid.msh', '-v', '2', ...gmshExtra], { cwd: dir, env: {}, timeoutS: 900, onLine: log })
  t.mesh = Date.now() - t0
  if (g.code !== 0 || !existsSync(join(dir, 'solid.msh'))) throw new ThermalError(`Gmsh could not mesh the bodies (${g.error ?? (g.killed ? 'timed out' : `exit code ${g.code}`)}). ${tail(g.out, 8)}`, 'mesh', tail(g.out, 40))
  const msh = mshVolumes(readFileSync(join(dir, 'solid.msh'), 'utf8'))
  const count = meshDim === 3 ? msh.tets : meshDim === 2 ? msh.triangles : msh.lines
  if (count > elementCap) throw new ThermalError(`The mesh has ${count} elements, above the cap of ${elementCap}. Raise mesh_mm (or the bodies' and the fluid's mesh_mm), shrink the fluid box, drop bodies that do not matter, or raise element_cap if you accept the solve time.`, 'mesh')
  t0 = Date.now()
  const c = await runProcess(tools.grid, ['14', '2', 'solid.msh', '-out', 'mesh'], { cwd: dir, env: { ELMER_HOME: tools.home }, timeoutS: 600, onLine: log })
  t.convert = Date.now() - t0
  if (c.code !== 0 || !existsSync(join(dir, 'mesh', 'mesh.header'))) throw new ThermalError(`ElmerGrid could not convert the mesh (${c.error ?? (c.killed ? 'timed out' : `exit code ${c.code}`)}). ${tail(c.out, 6)}`, 'convert', tail(c.out))
  const header = readFileSync(join(dir, 'mesh', 'mesh.header'), 'utf8').trim().split(/\s+/).map(Number)
  const meshStats = { nodes: header[0] || 0, elements: header[1] || 0, boundary_elements: header[2] || 0 }
  if (afterMesh) await afterMesh(join(dir, 'mesh'), msh)
  const sif = sifFor(msh)
  writeFileSync(join(dir, sifName), sif)
  writeFileSync(join(dir, 'ELMERSOLVER_STARTINFO'), `${sifName}\n1\n`)
  const old = join(dir, 'scalars.dat')
  if (existsSync(old)) writeFileSync(old, '')
  t0 = Date.now()
  const s = await runProcess(tools.solver, [sifName], { cwd: dir, env: { ELMER_HOME: tools.home }, timeoutS, onLine: log })
  t.solve = Date.now() - t0
  writeFileSync(join(dir, 'solver.log'), s.out)
  const vtu = join(dir, `${outputName}_t0001.vtu`)
  const errors = s.out
    .split(/\r?\n/)
    .filter((l) => /ERROR|Fatal|not converged/i.test(l))
    .slice(0, 6)
  if (s.code !== 0 || !existsSync(vtu) || errors.length) {
    throw new ThermalError(`ElmerSolver did not finish (${s.error ?? (s.killed ? `timed out after ${timeoutS} s` : `exit code ${s.code}`)}). ${errors.join(' | ') || tail(s.out, 6)}`, 'solve', tail(s.out, 30))
  }
  return { meshStats, msh, timings: t, vtu, log: s.out }
}

/**
 * The detailed run. `spec` is the tool's input: name, bodies, faces,
 * enclosure (the name of a closed body), fluid, transient, solver,
 * sif_append, ambient_C, h, mesh_mm, mesh_order, element_cap, timeout_s.
 * Returns the report and writes it, the GLBs and the solver files under
 * elmer/output/<name>/.
 */
export async function runThermal3d(spec, tools, log = () => undefined) {
  if (!tools.gmsh || !tools.grid || !tools.solver) throw new ThermalError('Elmer or Gmsh is not ready on this machine.', 'tools')
  const name = String(spec.name ?? 'thermal3d').replace(/[^A-Za-z0-9._-]+/g, '-') || 'thermal3d'
  const dir = runDir(tools.workspace, name)
  const notes = []
  const timings = {}
  const tAll = Date.now()
  let t0 = Date.now()
  const bodies = await resolveBodies(spec, tools, dir, log, notes)
  timings.bodies = Date.now() - t0
  const totalW = bodies.reduce((s, b) => s + b.watts, 0)
  const jouleBodies = bodies.filter((b) => b.joule)
  const heatedFaces = (Array.isArray(spec.faces) ? spec.faces : []).some((fc) => fc.kind === 'fixed' || fc.kind === 'flux')
  // A heat source from a field run (phase 4′′′c): openEMS's own local absorption field (W/kg) on its grid, written by
  // that run as an Elmer mesh and result file; Elmer maps it onto this mesh itself and takes it as its per-mass
  // Heat Source, multiplying by its own density. The server converts nothing.
  let heatMap = null
  if (spec.heat_from && typeof spec.heat_from === 'object' && spec.heat_from.run) {
    const runName = String(spec.heat_from.run).replace(/[^A-Za-z0-9._-]+/g, '-')
    const lossDir = join(tools.workspace, 'openems', 'output', runName, 'loss')
    const lossJson = join(lossDir, 'loss.json')
    if (!existsSync(lossJson) || !existsSync(join(lossDir, 'mesh', 'loss.result'))) throw new ThermalError(`heat_from names the field run "${runName}", but it wrote no loss (no ${lossJson}). Run openems_field_run with loss_to_elmer: true first, under that name.`, 'power')
    const info = JSON.parse(readFileSync(lossJson, 'utf8'))
    const lb = info.bbox_mm
    const covered = bodies.filter((b) => !(b.bbox[3] < lb[0] || b.bbox[0] > lb[3] || b.bbox[4] < lb[1] || b.bbox[1] > lb[4] || b.bbox[5] < lb[2] || b.bbox[2] > lb[5]))
    if (!covered.length) throw new ThermalError(`The field run's loss covers ${lb.map((v) => v.toFixed(1)).join(', ')} mm, and no body here overlaps it: the bodies must sit where the field run's lossy bodies sat (same frame, same offsets).`, 'power')
    for (const b of covered) b.heat_map = true
    heatMap = { run: runName, file: lossJson, mesh_rel: relative(dir, join(lossDir, 'mesh')).replace(/\\/g, '/'), result_file: info.result_file ?? 'loss.result', variable: info.variable ?? 'sar', absorbed_W: typeof info.absorbed_W === 'number' ? info.absorbed_W : null, peak_W_kg: info.peak_W_kg ?? null, frequency_Hz: info.frequency_Hz ?? null, bodies: covered.map((b) => b.name) }
    notes.push(`The heat source is the field run "${runName}"'s own local absorption field (${info.unit ?? 'W/kg'} at ${((info.frequency_Hz ?? 0) / 1e9).toFixed(3)} GHz, peak ${Number(info.peak_W_kg ?? 0).toPrecision(3)} W/kg${heatMap.absorbed_W !== null ? `, ${heatMap.absorbed_W.toPrecision(3)} W absorbed by the field solver's own calculator` : ''}): Elmer maps it from that run's grid onto this mesh itself (Mesh2MeshSolver) and multiplies by each body's density; it applies in ${covered.map((b) => b.name).join(', ')}. Conductor loss is not in it.`)
  }
  if (!(totalW > 0) && !jouleBodies.length && !heatedFaces && !heatMap) throw new ThermalError('No body has power. Give watts on the bodies that heat, mark a body that carries current with joule (and two potential faces), hold a face at a temperature or give it a flux, or take the heat from a field run with heat_from.', 'power')
  for (const b of jouleBodies) {
    const key = String(b.material.name ?? '').toLowerCase()
    const sigma = typeof b.spec.conductivity_S_m === 'number' ? b.spec.conductivity_S_m : ELECTRIC_CONDUCTIVITY[key]
    if (!(sigma > 0)) throw new ThermalError(`Body "${b.name}" carries current but has no electric conductivity: give conductivity_S_m, or a material of ${Object.keys(ELECTRIC_CONDUCTIVITY).join(', ')}.`, 'bodies')
    b.electric_conductivity = sigma
    const terminals = (Array.isArray(spec.faces) ? spec.faces : []).filter((fc) => fc.kind === 'potential')
    if (terminals.length < 2) throw new ThermalError(`Body "${b.name}" carries current: give two faces of kind "potential" with volts (its terminals) in faces.`, 'faces')
    notes.push(`Body "${b.name}" carries current between its potential faces (${terminals.map((fc) => `${fc.name} at ${fc.volts} V`).join(', ')}) with an electric conductivity of ${sigma.toExponential(2)} S/m; Elmer's current solver gives the Joule heat, and the power is read from its own total.`)
  }
  if (jouleBodies.length && spec.enclosure && typeof spec.inside_air_C !== 'number' && !spec.fluid) throw new ThermalError('A body that carries current inside a lumped enclosure: the lumped air balance needs the power before the solve, which only Elmer knows after it. Give inside_air_C, or model the air with fluid.', 'bodies')
  const ambient = Number(spec.ambient_C ?? DEFAULTS.ambient_C)
  const hOuter = Number(spec.h_W_m2K ?? DEFAULTS.h_free_air)

  // The enclosure, when a body is one.
  let enclosureIndex = null
  if (spec.enclosure) {
    const encName = String(spec.enclosure)
    enclosureIndex = bodies.findIndex((b) => b.name === encName)
    if (enclosureIndex < 0) throw new ThermalError(`enclosure names "${encName}", which is not one of the bodies (${bodies.map((b) => b.name).join(', ')}).`, 'bodies')
  }
  const enc = enclosureIndex !== null ? bodies[enclosureIndex] : null
  const insideBox = (b) => Boolean(enc) && !(b.bbox[3] < enc.bbox[0] || b.bbox[0] > enc.bbox[3] || b.bbox[4] < enc.bbox[1] || b.bbox[1] > enc.bbox[4] || b.bbox[5] < enc.bbox[2] || b.bbox[2] > enc.bbox[5])
  if (enc) {
    // A body wholly outside the enclosure's bounding box is almost always a frame mistake (a board at its own origin beside a box placed by FreeCAD): say so.
    bodies.forEach((b, i) => {
      if (i === enclosureIndex || insideBox(b)) return
      notes.push(`Body "${b.name}" lies entirely outside "${enc.name}" (its box ${b.bbox.map((v) => v.toFixed(1)).join(', ')} against the enclosure's ${enc.bbox.map((v) => v.toFixed(1)).join(', ')} mm). If it should be inside, give it the offset that puts it there (the fit-check report's board_bbox minimum corner); as solved, it sits in the room beside the box.`)
    })
  }

  // The fluid, when the person asked for it.
  const phaseBodies = []
  for (const b of bodies) {
    const pc = b.spec?.phase_change
    if (!pc) continue
    const melt = Number(pc.melt_C)
    const range = Math.max(0.1, Number(pc.range_K ?? 1))
    const latent = Number(pc.latent_J_kg)
    if (!Number.isFinite(melt) || !(latent > 0)) throw new ThermalError(`Body "${b.name}": phase_change needs melt_C (the melting point) and latent_J_kg (the latent heat), and range_K for the melting range (default 1 K).`, 'bodies')
    if (!spec.transient) throw new ThermalError(`Body "${b.name}" melts or solidifies: that needs a run over time (transient with duration_s, steps and the start_C below or above the melting point). Ask the person how long and from what temperature if the request did not say.`, 'transient')
    if (b.material.anisotropic) throw new ThermalError(`Body "${b.name}": phase change is for a body with one conductivity (a material or k), not the homogenised board.`, 'bodies')
    const rho = b.material.rho
    const cp = b.material.cp
    const t1 = melt - range / 2
    const t2 = melt + range / 2
    // Elmer reads the enthalpy per unit volume (measured 2026-10-12: a per-mass curve left the body with no heat capacity).
    b.phase_change = { melt_C: melt, range_K: range, latent_J_kg: latent, t1, t2, h_cold: rho * cp * -273, h1: rho * cp * t1, h2: rho * cp * t2 + rho * latent, h_hot: rho * cp * 3000 + rho * latent }
    phaseBodies.push(b)
    notes.push(`Body "${b.name}" melts at ${melt} °C over ${range} K with a latent heat of ${latent} J/kg: Elmer's enthalpy phase-change model (spatial), with the enthalpy curve from its density, heat capacity and latent heat. The melt front is where the temperature crosses ${t1} °C (solid below it); a run starting inside the melting range is already part molten.`)
  }
  const fluid = resolveFluid(spec, bodies, enclosureIndex, ambient, notes)
  const lumped = enc && !fluid?.insideEnclosure
  let inside = null
  if (lumped) {
    const [x0, y0, z0, x1, y1, z1] = enc.bbox
    const wall = Number(spec.wall_mm ?? 2)
    const step = enclosureStep({ outer_mm: [x1 - x0, y1 - y0, z1 - z0], wall_mm: wall, material: enc.material.name in MATERIALS.walls ? enc.material.name : undefined, k_wall: enc.material.name in MATERIALS.walls ? undefined : enc.material.k, vented: Boolean(spec.vented), h_inside: spec.h_inside_W_m2K }, totalW)
    const insideC = typeof spec.inside_air_C === 'number' ? spec.inside_air_C : ambient + step.air_rise_K
    inside = { id: SOLID_INSIDE_ID, h: step.h_inside, external_C: insideC, air_rise_K: step.air_rise_K, wall_mm: wall, lumped: step }
    notes.push(`The air inside "${enc.name}" is not meshed: its surfaces and everything inside see still air at ${insideC.toFixed(1)} °C (${typeof spec.inside_air_C === 'number' ? 'as given' : `the room plus ${step.air_rise_K.toFixed(1)} K from the lumped balance for ${totalW.toFixed(2)} W through ${wall} mm walls`}) with h = ${step.h_inside} W/(m²·K). Ask for the air to be modelled (fluid) for a flow solve of the cavity.`)
  }
  if (fluid) {
    const where = fluid.region === 'enclosure' ? `the cavity of "${enc.name}"` : `a box ${fluid.box.map((v) => v.toFixed(1)).join(', ')} mm`
    notes.push(
      fluid.flow === 'natural'
        ? `The ${fluid.name} in ${where} is meshed and solved as a laminar flow driven by buoyancy alone (Boussinesq, gravity along ${['x', 'y', 'z'][fluid.gravityAxis]}${fluid.gravityDir[fluid.gravityAxis] < 0 ? ' downward' : ' upward'}); no turbulence model, no radiation between surfaces.`
        : `The ${fluid.name} in ${where} is meshed and solved as a laminar stream of ${fluid.forced.velocity} m/s along ${fluid.forced.sign > 0 ? '+' : '-'}${['x', 'y', 'z'][fluid.forced.axis]} entering at ${fluid.forced.inlet_C} °C${fluid.buoyancy ? ' with buoyancy' : ''}; no turbulence model, no radiation between surfaces.`,
    )
    if (fluid.region === 'box' && !fluid.forced) notes.push('The faces of the fluid box are open to the room at its temperature (pressure 0, temperature fixed), so the box should be several body sizes larger than the solids; a solid face lying on the box boundary is adiabatic.')
    else if (fluid.region === 'box') notes.push('The four side faces of the fluid box are slip walls (no flow through them, no heat through them); the inlet face carries the stream in, the outlet lets it out at zero pressure. A solid face lying on the box boundary is adiabatic.')
  } else notes.push(`Every outer surface convects to the room at ${ambient} °C with h = ${hOuter} W/(m²·K) (natural convection plus radiation, linearised); the ${fluid ? 'rest of the ' : ''}air is not meshed.`)

  // The scheme: a false transient for buoyancy, a steady loop for a stream, a real transient when asked; an expert may override.
  const transientSpec = spec.transient ?? null
  let scheme = transientSpec ? 'transient' : fluid ? (fluid.flow === 'natural' ? 'false_transient' : 'steady') : 'steady'
  if (spec.solver?.scheme) {
    const s = String(spec.solver.scheme)
    if (!['steady', 'false_transient', 'transient'].includes(s)) throw new ThermalError('solver.scheme must be steady, false_transient or transient.', 'solver')
    if (s === 'transient' && !transientSpec) throw new ThermalError('solver.scheme "transient" needs `transient` with duration_s.', 'solver')
    scheme = s
  }
  const solver = { ...solverDefaults(fluid, scheme) }
  for (const [k, v] of Object.entries(spec.solver ?? {})) {
    if (k === 'scheme' || k === 'pseudo_steps' || k === 'pseudo_dt_s' || k === 'pseudo_damping') continue
    if (!(k in solver)) throw new ThermalError(`solver.${k} is not a setting this run knows (${Object.keys(solver).join(', ')}, scheme, pseudo_steps, pseudo_dt_s, pseudo_damping).`, 'solver')
    solver[k] = typeof solver[k] === 'number' ? Number(v) : typeof solver[k] === 'boolean' ? Boolean(v) : String(v)
  }
  let transient = null
  let damping = 1
  if (scheme === 'transient') {
    const duration = Number(transientSpec.duration_s)
    if (!(duration > 0)) throw new ThermalError('transient.duration_s must be a positive number of seconds: how long the run should cover. Ask the person for it if the request did not say.', 'transient')
    const steps = Math.max(2, Math.round(Number(transientSpec.steps ?? DEFAULTS_3D.transient_steps)))
    transient = { dt: duration / steps, steps, bdf_order: fluid ? 1 : Number(transientSpec.bdf_order ?? 2), start_C: Number(transientSpec.start_C ?? ambient), duration_s: duration }
    notes.push(`A transient run: ${steps} steps of ${(duration / steps).toFixed(3)} s from ${transient.start_C} °C, the real heat capacities; the view shows the state at ${duration} s and the report the history of the maximum.`)
  } else if (scheme === 'false_transient') {
    const steps = Math.max(5, Math.round(Number(spec.solver?.pseudo_steps ?? DEFAULTS_3D.pseudo_steps)))
    const dt = Number(spec.solver?.pseudo_dt_s ?? DEFAULTS_3D.pseudo_dt_s)
    damping = Number(spec.solver?.pseudo_damping ?? DEFAULTS_3D.pseudo_damping)
    transient = { dt, steps, bdf_order: 1, start_C: ambient, duration_s: dt * steps, pseudo: true }
    notes.push(`Solved as a false transient (${steps} pseudo steps of ${dt} s with the solids' heat capacity scaled by ${damping}), the robust path for buoyancy; the time axis has no physical meaning and only the settled state is reported.`)
  }

  // Named faces, plus the ones the fluid adds; the leftover exposed fluid faces last.
  const faceSpecs = Array.isArray(spec.faces) ? spec.faces : []
  const faces = faceSpecs.map((fc, j) => {
    const fname = String(fc.name ?? `face ${j + 1}`)
    if (!Array.isArray(fc.box) || fc.box.length !== 6) throw new ThermalError(`Face "${fname}": give box [x0, y0, z0, x1, y1, z1] in mm that holds the face and nothing else.`, 'faces')
    const kind = ['fixed', 'flux', 'convection', 'inlet', 'outlet', 'open', 'far', 'slip', 'potential'].includes(fc.kind) ? fc.kind : null
    if (!kind) throw new ThermalError(`Face "${fname}": kind must be fixed, flux, convection or potential (on a solid), or inlet, outlet, open, far or slip (on the fluid's exposed surface).`, 'faces')
    if (kind === 'potential' && typeof fc.volts !== 'number') throw new ThermalError(`Face "${fname}": a potential face needs volts (the terminal's voltage; two such faces on a body that carries current, the difference between them driving it).`, 'faces')
    if (FLUID_FACE_KINDS.has(kind) && !fluid) throw new ThermalError(`Face "${fname}" is of kind ${kind}, which needs a fluid: give \`fluid\`.`, 'faces')
    if (kind === 'fixed' && typeof fc.temperature_C !== 'number') throw new ThermalError(`Face "${fname}": a fixed face needs temperature_C.`, 'faces')
    if (kind === 'flux' && typeof fc.watts !== 'number') throw new ThermalError(`Face "${fname}": a flux face needs watts (spread over the face's area).`, 'faces')
    const out = { name: fname, kind, box: fc.box.map(Number), temperature_C: fc.temperature_C, watts: fc.watts, h: Number(fc.h_W_m2K ?? hOuter), external_C: Number(fc.external_C ?? ambient), auto: false, volts: Number(fc.volts ?? 0) }
    if (kind === 'inlet') {
      const v = Number(fc.velocity_m_s ?? fluid?.forced?.velocity)
      if (!(v > 0)) throw new ThermalError(`Face "${fname}": an inlet needs velocity_m_s (or fluid.velocity_m_s) and direction.`, 'faces')
      const dir = parseDirection(fc.direction ?? (fluid?.forced ? `${fluid.forced.sign > 0 ? '+' : '-'}${['x', 'y', 'z'][fluid.forced.axis]}` : ''), `Face "${fname}": an inlet needs direction, the way the stream travels`)
      out.velocity = [0, 0, 0]
      out.velocity[dir.axis] = dir.sign * v
      out.temperature_C = typeof fc.temperature_C === 'number' ? fc.temperature_C : fluid?.forced?.inlet_C ?? ambient
    }
    if (kind === 'far') out.temperature_C = typeof fc.temperature_C === 'number' ? fc.temperature_C : ambient
    if (kind === 'slip') {
      const [x0, y0, z0, x1, y1, z1] = out.box
      const spans = [x1 - x0, y1 - y0, z1 - z0]
      out.axis = spans.indexOf(Math.min(...spans)) + 1
    }
    return out
  })
  for (const fc of autoFluidFaces(fluid, ambient)) faces.push(fc)
  if (fluid) faces.push({ name: fluid.region === 'box' && !fluid.forced ? 'open to the room' : 'openings', kind: fluid.region === 'box' && !fluid.forced ? 'far' : 'open', temperature_C: ambient, leftover: true, auto: true })
  if (faces.length > 60) throw new ThermalError('At most 60 faces in one run.', 'faces')
  let bc = 2
  if (inside) inside.bc = bc++
  const walls = fluid ? { id: FLUID_WALL_ID, bc: bc++ } : null
  faces.forEach((fc, j) => {
    fc.id = solidFaceId(j)
    fc.bc = bc++
  })

  // Mesh sizes: a base from the largest extent, finer per body when asked, finer in the fluid next to the walls.
  const gb = [...bodies.map((b) => b.bbox), ...(fluid ? [fluid.box] : [])].reduce((acc, bb) => [Math.min(acc[0], bb[0]), Math.min(acc[1], bb[1]), Math.min(acc[2], bb[2]), Math.max(acc[3], bb[3]), Math.max(acc[4], bb[4]), Math.max(acc[5], bb[5])], [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
  const extent = Math.max(gb[3] - gb[0], gb[4] - gb[1], gb[5] - gb[2])
  const lc = Number(spec.mesh_mm ?? Math.min(6, Math.max(1, extent / 30)))
  const order = spec.mesh_order === 1 || spec.mesh_order === 2 ? spec.mesh_order : fluid ? DEFAULTS_3D.fluid_mesh_order : DEFAULTS_3D.mesh_order
  const elementCap = Number(spec.element_cap ?? (fluid ? DEFAULTS_3D.fluid_element_cap : DEFAULTS_3D.element_cap))
  for (const b of bodies) {
    if (b.mesh_mm === null) {
      // A thin body (a board, a wall) needs at least two elements through its thickness.
      const thin = Math.min(b.bbox[3] - b.bbox[0], b.bbox[4] - b.bbox[1], b.bbox[5] - b.bbox[2])
      const want = Math.min(lc, Math.max(0.3, thin / 1.5))
      b.mesh_mm = want < lc ? want : null
    }
  }
  if (fluid) {
    // The wall size from the physics: a third of the estimated boundary layer (a stream: 5·L/√Re on the solids' length along it;
    // buoyancy: 5·L·Ra^-1/4 on the fluid's height with a 30 K rise assumed), never below 0.4 mm or above the base size.
    const nu = fluid.props.viscosity / fluid.props.density
    const alpha = fluid.props.conductivity / (fluid.props.density * fluid.props.heat_capacity)
    let layer
    if (fluid.forced) {
      const L = Math.max(1e-3, ...bodies.map((b) => b.bbox[3 + fluid.forced.axis] - b.bbox[fluid.forced.axis])) / 1000
      layer = (5 * L * 1000) / Math.sqrt((fluid.forced.velocity * L) / nu)
    } else {
      const L = (fluid.box[3 + fluid.gravityAxis] - fluid.box[fluid.gravityAxis]) / 1000
      const Ra = (9.81 * fluid.props.expansion * 30 * Math.pow(L, 3)) / (nu * alpha)
      layer = 5 * L * 1000 * Math.pow(Math.max(Ra, 1), -0.25)
    }
    fluid.layer_estimate_mm = layer
    if (fluid.mesh_mm === null) fluid.mesh_mm = Math.min(lc, Math.max(0.4, layer / 3))
    if (fluid.margin_mm === null) fluid.margin_mm = Math.max(layer, 2 * fluid.mesh_mm)
  }
  const fluidIndex = fluid ? bodies.length : null

  // Geometry and solve.
  const geo = solidGeo({
    bodies: bodies.map((b) => ({ kind: b.kind, file: b.file, offset: b.offset, origin: b.origin, size: b.size, centre: b.centre, radius: b.radius, outline: b.outline, holes: b.holes, thickness: b.thickness, z0: b.z0, mesh_mm: b.mesh_mm ?? undefined, bboxVolume: b.bboxVolume })),
    faces: faces.map((fc) => ({ box: fc.box, kind: fc.kind, leftover: Boolean(fc.leftover) })),
    enclosureIndex,
    insideIndices: enc ? bodies.map((b, i) => i).filter((i) => i !== enclosureIndex && insideBox(bodies[i])) : [],
    fluid: fluid ? { box: fluid.box, mesh_mm: fluid.mesh_mm, margin_mm: fluid.margin_mm, insideEnclosure: fluid.insideEnclosure } : null,
    lc,
    order,
  })
  const timeoutS = Number(spec.timeout_s ?? (fluid ? DEFAULTS_3D.fluid_timeout_s : DEFAULTS_3D.timeout_s))
  const append = { simulation: '', constants: '', flow_solver: '', heat_solver: '', fluid_material: '' }
  for (const [k, v] of Object.entries(spec.sif_append ?? {})) {
    if (!(k in append)) throw new ThermalError(`sif_append.${k} is not a section this run appends to (${Object.keys(append).join(', ')}).`, 'solver')
    append[k] = String(v)
      .split(/\r?\n/)
      .map((l) => (l.trim() ? `  ${l.trim()}` : ''))
      .join('\n')
  }
  const solved = await meshAndSolve3d({
    geo,
    dir,
    tools,
    timeoutS,
    elementCap,
    log,
    sifFor: (msh) => {
      const vars = {
        title: `Pallas14 detailed thermal run "${name}"`,
        bodies: bodies.map((b, i) => {
          const id = solidBodyId(i)
          const vol = msh.volumes_mm3.get(id) ?? 0
          if (!(vol > 0)) throw new ThermalError(`Body "${b.name}" got no volume in the mesh: its bounding box claimed nothing after the fragment (does it overlap another body exactly?).`, 'mesh')
          b.volume_mm3 = vol
          b.cells = msh.counts.get(id) ?? 0
          const q = b.watts > 0 ? b.watts / (vol * 1e-9) : 0
          return { id, name: b.name, fluid: false, joule: Boolean(b.joule), heat_map: Boolean(b.heat_map), electric_conductivity: b.electric_conductivity ?? 0, phase_change: b.phase_change ?? null, anisotropic: Boolean(b.material.anisotropic), k: b.material.k ?? 0, k_inplane: b.material.k_inplane ?? 0, k_through: b.material.k_through ?? 0, density: b.material.rho, heat_capacity: b.material.cp * damping, watts: b.watts, q_volumetric: q }
        }),
        fluid: null,
        joule: jouleBodies.length ? { solver: fluid ? 5 : 4, equation: fluid ? 3 : 2 } : null,
        heat_map: heatMap ? { solver: (fluid ? 4 : 3) + 1 + (jouleBodies.length ? 1 : 0), mesh_rel: heatMap.mesh_rel, result_file: heatMap.result_file, variable: heatMap.variable } : null,
        phase: phaseBodies.length ? { equation: 1 + (fluid ? 1 : 0) + (jouleBodies.length ? 1 : 0) + 1 } : null,
        transient,
        initial_C: transient ? transient.start_C : ambient,
        solver,
        outer: { id: SOLID_OUTER_ID, h: hOuter, external_C: ambient },
        inside: inside ? { id: inside.id, bc: inside.bc, h: inside.h, external_C: inside.external_C } : null,
        walls,
        faces: faces.map((fc) => {
          const area = (msh.areas_mm2.get(fc.id) ?? 0) / 1e6
          fc.area_m2 = area
          return { ...fc, flux: fc.kind === 'flux' ? (area > 0 ? fc.watts / area : 0) : 0, velocity: fc.velocity ?? [0, 0, 0], temperature_C: fc.temperature_C ?? 0, axis: fc.axis ?? 1, volts: fc.volts ?? 0 }
        }),
        append,
      }
      if (fluid) {
        const id = solidBodyId(fluidIndex)
        const vol = msh.volumes_mm3.get(id) ?? 0
        if (!(vol > 0)) throw new ThermalError('The fluid got no volume in the mesh: the solids fill its region, or the enclosure has no cavity. Give a larger fluid.box, or check the enclosure file.', 'mesh')
        fluid.volume_mm3 = vol
        fluid.cells = msh.counts.get(id) ?? 0
        vars.bodies.push({ id, name: fluid.name, fluid: true, anisotropic: false, k: fluid.props.conductivity, k_inplane: 0, k_through: 0, density: fluid.props.density, heat_capacity: fluid.props.heat_capacity, watts: 0, q_volumetric: 0 })
        vars.fluid = { id, density: fluid.props.density, viscosity: fluid.props.viscosity, conductivity: fluid.props.conductivity, heat_capacity: fluid.props.heat_capacity, expansion: fluid.props.expansion, reference_C: fluid.referenceC, buoyancy: fluid.buoyancy, gravity_dir: fluid.gravityDir, initial_velocity: fluid.initialVelocity }
        const wallArea = (msh.areas_mm2.get(FLUID_WALL_ID) ?? 0) / 1e6
        if (!(wallArea > 0)) throw new ThermalError('The fluid touches no solid: its region holds none of the bodies. Give a fluid.box around them, or the enclosure that holds them.', 'mesh')
      }
      return sif3d(vars)
    },
  })
  Object.assign(timings, solved.timings)
  const convergence = readConvergence(solved.log)
  const named = readScalarsNamed(dir)
  const scalars = historyRows(named)
  if (convergence.nonFinite) throw new ThermalError('The solve went non-finite (NaN in the solver log): the flow diverged. Try solver.scheme "false_transient" with more pseudo_steps, a smaller pseudo_dt_s, a finer fluid.mesh_mm, or a lower velocity.', 'solve', tail(solved.log, 30))

  // Results.
  t0 = Date.now()
  const mesh = parseVtu(readFileSync(solved.vtu, 'utf8'), gb[5] - gb[2])
  const triBodies = triangleBodies(mesh)
  const perBody = bodies.map((b, i) => {
    const st = bodyStats(mesh, solidBodyId(i))
    return {
      name: b.name,
      kind: b.kind,
      source: b.kind === 'file' ? relative(tools.workspace, b.file).replace(/\\/g, '/') : b.kind === 'polygon' ? (b.board?.file ? relative(tools.workspace, b.board.file).replace(/\\/g, '/') : 'board') : b.kind,
      material: b.material.name,
      k_W_mK: b.material.anisotropic ? { in_plane: Number(b.material.k_inplane.toFixed(3)), through: Number(b.material.k_through.toFixed(4)) } : b.material.k,
      watts: b.watts,
      volume_mm3: Number((b.volume_mm3 ?? 0).toFixed(2)),
      bbox_mm: b.bbox.map((v) => Number(v.toFixed(3))),
      cells: b.cells ?? 0,
      t_max: st ? Number(st.t_max.toFixed(2)) : null,
      t_mean: st ? Number(st.t_mean_volume.toFixed(2)) : null,
      t_min: st ? Number(st.t_min.toFixed(2)) : null,
      hot_xyz_mm: st && st.imax >= 0 ? [Number(mesh.x[st.imax].toFixed(2)), Number(mesh.y[st.imax].toFixed(2)), Number(mesh.z[st.imax].toFixed(2))] : null,
      phase_change: b.phase_change ? moltenShare(mesh, solidBodyId(i), b.phase_change) : null,
    }
  })
  const hottest = perBody.reduce((best, b) => (b.t_max !== null && (best === null || b.t_max > best.t_max) ? b : best), null)
  // Boundaries: the solid skin, the inside, the faces. Extremes from the nodes of the result; means, areas and
  // fluxes from the solver's own integrals (SaveScalars, one set per boundary condition).
  const outerStats = boundaryStats(mesh, vtuIdForBc(1))
  const insideStats = inside ? boundaryStats(mesh, vtuIdForBc(inside.bc)) : null
  const faceStats = faces.map((fc) => {
    const own = robinHeat(named, fc.bc, 0, 0)
    return { name: fc.name, kind: fc.kind, auto: fc.auto, ...(boundaryStats(mesh, vtuIdForBc(fc.bc)) ?? { t_min: null, t_max: null, t_mean: null, nodes: 0 }), t_mean: Number.isFinite(own.t_mean) ? own.t_mean : null, area_m2: Number(own.area_m2.toFixed(6)), flux_W: Number((-own.flux_W).toFixed(4)) }
  })
  // Energy: every way heat leaves, against the power put in, all from the solver's integrals. Convection on the solid
  // skin, the inside and the convecting faces as h times the excess over the external temperature; the heat conducted
  // out through faces held at a temperature (Elmer's diffusive flux, negative when leaving the body behind the face);
  // and, when the fluid has openings, the heat the solids conduct into the fluid through its walls, which the stream
  // then carries out (a sealed cavity hands that heat on to the enclosure, so its net is near zero and the skin
  // carries the balance).
  const outHeat = robinHeat(named, 1, hOuter, ambient)
  const inHeat = inside ? robinHeat(named, inside.bc, inside.h, inside.external_C) : { watts: 0, area_m2: 0, t_mean: NaN }
  const faceHeat = faces.filter((fc) => fc.kind === 'convection').reduce((s, fc) => s + robinHeat(named, fc.bc, fc.h, fc.external_C).watts, 0)
  const held = faces.filter((fc) => fc.kind === 'fixed').reduce((s, fc) => s - robinHeat(named, fc.bc, 0, 0).flux_W, 0)
  const wallFlux = walls ? robinHeat(named, walls.bc, 0, 0).flux_W : 0
  const openings = Boolean(fluid) && faces.some((fc) => FLUID_FACE_KINDS.has(fc.kind) && fc.kind !== 'slip' && (named.perBc.get(fc.bc)?.area ?? 0) > 0)
  const fluidOut = openings ? wallFlux : 0
  const jouleW = jouleBodies.length ? scalarByLabel(dir, /^res: total joule heating$/) : null
  const jouleR = jouleBodies.length ? scalarByLabel(dir, /^res: effective resistance$/) : null
  if (jouleBodies.length && jouleW === null) throw new ThermalError('The current solver wrote no total Joule heating; see solver.log.', 'solve', tail(solved.log, 30))
  // With a mapped field source, the power put in is what the field solver's own calculator said was absorbed.
  const powerIn = totalW + (jouleW ?? 0) + (heatMap?.absorbed_W ?? 0)
  const powerOut = outHeat.watts + inHeat.watts + faceHeat + held + fluidOut
  const ratio = powerIn > 0 ? powerOut / powerIn : 0
  // The gradient flux through a face is the solver's own but it is first-order on a first-order mesh (measured 2026-10-12: 1.25 W
  // for 1 W through a plate's walls at order 1; 0.3 % on a sphere's skin at order 2), so the tolerance follows the terms in use.
  const gradientTerms = held !== 0 || fluidOut !== 0
  const tolerance = gradientTerms ? (order === 1 ? 0.35 : 0.1) : fluid ? 0.1 : 0.03
  const settled = scheme === 'false_transient' || scheme === 'transient' ? settledFrom(scalars, ambient) : null
  // A steady solve of solids alone is linear and converges in its one coupled step (the first step always reports a relative change of 2); only a coupled loop (a fluid, or more steps asked for) is judged by its last change.
  const converged = scheme === 'steady' ? (!fluid && solver.ss_max_iterations <= 1) || Object.values(convergence.last).every((v) => v.change <= solver.ss_tolerance) : scheme === 'false_transient' ? Boolean(settled?.ok) : true
  const realTransient = scheme === 'transient'
  const check = {
    power_in_W: Number(powerIn.toFixed(4)),
    power_out_W: Number(powerOut.toFixed(4)),
    ratio: Number(ratio.toFixed(4)),
    ok: realTransient ? null : ratio > 1 - tolerance && ratio < 1 + tolerance,
    tolerance,
    parts: { skin_W: Number(outHeat.watts.toFixed(4)), inside_W: Number(inHeat.watts.toFixed(4)), faces_W: Number(faceHeat.toFixed(4)), held_W: Number(held.toFixed(4)), fluid_W: fluid ? Number(wallFlux.toFixed(4)) : null },
    note: realTransient
      ? `A transient run stores heat in the bodies, so this is not a balance: at ${transient.duration_s} s, ${(ratio * 100).toFixed(0)} % of the power put in already leaves (${powerOut.toFixed(3)} of ${powerIn.toFixed(3)} W) and the rest is still warming the solids${settled?.ok ? '; the maximum had stopped moving, so the end state is near steady' : `; the maximum was still rising ${(settled?.drift_pct ?? 0).toFixed(2)} % per step at the end, so the steady state lies further on`}.`
      : ratio > 1 - tolerance && ratio < 1 + tolerance
        ? `The heat leaving (${powerOut.toFixed(3)} W: ${outHeat.watts.toFixed(3)} through the skin${inside ? `, ${inHeat.watts.toFixed(3)} to the inside air` : ''}${held ? `, ${held.toFixed(3)} through held faces` : ''}${openings ? `, ${wallFlux.toFixed(3)} into the ${fluid.name} and out through its openings` : ''}) matches the power put in (${powerIn.toFixed(3)} W${jouleW !== null ? `, ${jouleW.toFixed(3)} of it Joule heat from the solver` : ''}) within ${Math.round(tolerance * 100)} %, so the solve conserved energy.${gradientTerms && order === 1 ? ' The flux through a face is the solver’s gradient integral, first-order on this mesh; mesh_order 2 tightens it.' : ''}${fluid && !openings ? ` The sealed ${fluid.name} is not in the sum: it hands the heat on to the enclosure, whose skin carries it (the solver's gradient flux through the fluid's walls, ${wallFlux.toFixed(3)} W net, is first-order on this mesh and only reported).` : ''}`
        : `The heat leaving (${powerOut.toFixed(3)} W) does not match the power put in (${powerIn.toFixed(3)} W) within ${Math.round(tolerance * 100)} %: the mesh is too coarse for the fluxes, the run has not settled, or a body claimed the wrong volumes. Refine the mesh (and, with a fluid, raise pseudo_steps) and run again; do not quote these numbers.`,
  }
  if (!converged) notes.push(scheme === 'steady' ? `The coupled loop stopped after ${convergence.iterations} iterations above its tolerance (${Object.entries(convergence.last).map(([k, v]) => `${k}: ${v.change.toExponential(1)}`).join(', ')}); treat the numbers as approximate, or raise solver.ss_max_iterations.` : `The false transient had not settled after ${transient.steps} steps (the maximum still moving ${(settled?.drift_pct ?? 0).toFixed(2)} % per step); raise solver.pseudo_steps and run again before quoting the numbers.`)
  if (realTransient && settled && !settled.ok) notes.push(`At ${transient.duration_s} s the maximum was still rising ${settled.drift_pct.toFixed(2)} % per step: the run ended before the steady state. Quote the temperatures as the state at ${transient.duration_s} s; a longer duration_s (or a steady run) gives the end point.`)
  if (mesh.tmin < Math.min(ambient, fluid?.referenceC ?? ambient) - 0.5) notes.push(`The minimum (${mesh.tmin.toFixed(1)} °C) sits below the coldest temperature put in: a numerical undershoot of the stabilised convection on a coarse mesh, ${(Math.min(ambient, fluid?.referenceC ?? ambient) - mesh.tmin).toFixed(1)} K wide; it is not physical.`)

  // The fluid's own numbers.
  let fluidReport = null
  if (fluid) {
    const fid = solidBodyId(fluidIndex)
    const st = bodyStats(mesh, fid)
    const sp = fluidStats(mesh, fid)
    const L = fluid.forced ? Math.max(1e-3, ...bodies.map((b) => b.bbox[3 + fluid.forced.axis] - b.bbox[fluid.forced.axis])) / 1000 : (fluid.box[3 + fluid.gravityAxis] - fluid.box[fluid.gravityAxis]) / 1000
    const nu = fluid.props.viscosity / fluid.props.density
    const alpha = fluid.props.conductivity / (fluid.props.density * fluid.props.heat_capacity)
    const dT = Math.max(0, mesh.tmax - fluid.referenceC)
    const Ra = (9.81 * fluid.props.expansion * dT * Math.pow(L, 3)) / (nu * alpha)
    const Re = fluid.forced ? (fluid.forced.velocity * L) / nu : null
    const laminar = fluid.forced ? Re < 5e5 : Ra < 1e9
    const layerMm = fluid.forced ? (Re > 0 ? (5 * L * 1000) / Math.sqrt(Re) : null) : Ra > 0 ? 5 * L * 1000 * Math.pow(Ra, -0.25) : null
    fluidReport = {
      medium: fluid.medium,
      name: fluid.name,
      region: fluid.region,
      box_mm: fluid.box.map((v) => Number(v.toFixed(3))),
      flow: fluid.flow,
      inlet: fluid.forced ? { velocity_m_s: fluid.forced.velocity, direction: `${fluid.forced.sign > 0 ? '+' : '-'}${['x', 'y', 'z'][fluid.forced.axis]}`, temperature_C: fluid.forced.inlet_C } : null,
      properties: fluid.props,
      volume_mm3: Number((fluid.volume_mm3 ?? 0).toFixed(1)),
      cells: fluid.cells ?? 0,
      wall_mesh_mm: Number(fluid.mesh_mm.toFixed(3)),
      t_mean: st ? Number(st.t_mean_volume.toFixed(2)) : null,
      t_max: st ? Number(st.t_max.toFixed(2)) : null,
      speed_max_m_s: sp ? Number(sp.speed_max.toFixed(4)) : null,
      speed_mean_m_s: sp ? Number(sp.speed_mean.toFixed(4)) : null,
      fastest_xyz_mm: sp && sp.imax >= 0 ? [Number(mesh.x[sp.imax].toFixed(2)), Number(mesh.y[sp.imax].toFixed(2)), Number(mesh.z[sp.imax].toFixed(2))] : null,
      heat_into_fluid_W: Number(wallFlux.toFixed(4)),
      openings,
      regime: { length_m: Number(L.toFixed(4)), rayleigh: fluid.forced ? null : Number(Ra.toExponential(2)), reynolds: Re === null ? null : Number(Re.toExponential(2)), laminar, note: laminar ? 'Within the laminar range the solver models.' : `Beyond the laminar range (${fluid.forced ? `Re ${Re.toExponential(1)} above 5e5` : `Ra ${Ra.toExponential(1)} above 1e9`}): the real flow is turbulent and mixes better, so the solved temperatures are an upper estimate; no turbulence model runs in this version.` },
      boundary_layer_mm: layerMm === null ? null : Number(layerMm.toFixed(2)),
      layer_resolved: layerMm === null ? null : fluid.mesh_mm <= layerMm / 2,
    }
    if (layerMm !== null && fluid.mesh_mm > layerMm / 2) notes.push(`The layer of ${fluid.name} next to the walls is about ${layerMm.toFixed(1)} mm thick and the mesh there is ${fluid.mesh_mm.toFixed(2)} mm, so the heat transfer at the walls is under-resolved (the solids come out warmer than they would with a finer mesh). Set fluid.mesh_mm below ${(layerMm / 2).toFixed(2)} mm for a sharper answer, at the cost of a bigger mesh.`)
    if (!laminar) notes.push(fluidReport.regime.note)
  }

  timings.parse = Date.now() - t0
  // The GLBs: the solids' surfaces (never the fluid's exposed faces), and a second one without the enclosure when there is one.
  t0 = Date.now()
  const exposedIds = new Set(faces.filter((fc) => FLUID_FACE_KINDS.has(fc.kind)).map((fc) => vtuIdForBc(fc.bc)))
  const glbPath = join(dir, `${name}.thermal3d.glb`)
  const glb = writeGlb(mesh, glbPath, { tmin: mesh.tmin, tmax: mesh.tmax, keep: (t) => !exposedIds.has(t.id) })
  let glbInside = null
  let glbInsidePath = null
  if (enc) {
    const encId = solidBodyId(enclosureIndex)
    glbInsidePath = join(dir, `${name}.thermal3d.inside.glb`)
    glbInside = writeGlb(mesh, glbInsidePath, { tmin: mesh.tmin, tmax: mesh.tmax, keep: (t, i) => !exposedIds.has(t.id) && !triBodies[i].includes(encId) })
  }
  timings.glb = Date.now() - t0
  timings.total = Date.now() - tAll

  const reportPath = join(dir, `${name}.thermal3d.json`)
  const report = {
    ok: true,
    kind: 'thermal3d',
    name,
    what: fluid
      ? `A detailed thermal solve of real 3D geometry with the ${fluid.name} meshed: every body and the fluid solved together, laminar flow ${fluid.flow === 'natural' ? 'by buoyancy' : 'from a stream'}, heat spread over the bodies that dissipate, convection on the solid skin. No turbulence model, no surface-to-surface radiation.`
      : 'A detailed steady thermal solve of real 3D geometry: every body meshed and solved together, heat spread over the bodies that dissipate, convection on the outer skin. The air is not meshed.',
    scheme,
    bodies: perBody,
    fluid: fluidReport,
    enclosure: enc ? { body: enc.name, inside_air_C: inside ? Number(inside.external_C.toFixed(2)) : null, air_rise_K: inside ? Number(inside.air_rise_K.toFixed(2)) : null, h_inside: inside ? inside.h : null, wall_mm: inside ? inside.wall_mm : null, meshed_air: Boolean(fluid?.insideEnclosure), inside_surface: insideStats ? { t_min: Number(insideStats.t_min.toFixed(2)), t_max: Number(insideStats.t_max.toFixed(2)), t_mean: Number(insideStats.t_mean.toFixed(2)) } : null } : null,
    faces: faceStats.map((fc) => ({ ...fc, t_min: fc.t_min === null ? null : Number(fc.t_min.toFixed(2)), t_max: fc.t_max === null ? null : Number(fc.t_max.toFixed(2)), t_mean: fc.t_mean === null ? null : Number(fc.t_mean.toFixed(2)) })),
    environment: { ambient_C: ambient, h_outer_W_m2K: hOuter, outer_surface: outerStats ? { t_min: Number(outerStats.t_min.toFixed(2)), t_max: Number(outerStats.t_max.toFixed(2)), t_mean: Number((Number.isFinite(outHeat.t_mean) ? outHeat.t_mean : outerStats.t_mean).toFixed(2)), area_m2: Number(outHeat.area_m2.toFixed(6)) } : null },
    power: { total_W: Number(powerIn.toFixed(4)), per_body: Object.fromEntries(bodies.filter((b) => b.watts > 0).map((b) => [b.name, b.watts])), joule: jouleBodies.length ? { bodies: jouleBodies.map((b) => b.name), power_W: Number(jouleW.toFixed(4)), resistance_ohm: jouleR === null ? null : Number(jouleR.toPrecision(5)), current_A: jouleR ? Number(Math.sqrt(jouleW / jouleR).toPrecision(5)) : null, note: 'Elmer’s current solver: the total Joule heating and the effective resistance are its own results; the current is the square root of their ratio.' } : null, from_field_W: heatMap?.absorbed_W ?? null },
    heat_sources: heatMap ? [{ kind: 'field', run: heatMap.run, file: heatMap.file, variable: heatMap.variable, unit: 'W/kg', frequency_Hz: heatMap.frequency_Hz, peak_W_kg: heatMap.peak_W_kg, absorbed_W_source: heatMap.absorbed_W, heat_leaving_W: Number(powerOut.toFixed(4)), bodies: heatMap.bodies, note: 'the field solver’s own absorption field, mapped by Elmer onto this mesh (Mesh2MeshSolver) and taken as its per-mass heat source; absorbed_W_source is the field solver’s calculator, heat_leaving_W Elmer’s own boundary integrals' }] : [],
    result: {
      t_max: Number(mesh.tmax.toFixed(2)),
      t_min: Number(mesh.tmin.toFixed(2)),
      hot_body: hottest?.name ?? null,
      hot_xyz_mm: [Number(mesh.x[mesh.imax].toFixed(2)), Number(mesh.y[mesh.imax].toFixed(2)), Number(mesh.z[mesh.imax].toFixed(2))],
      check,
    },
    convergence: { converged, scheme, coupled_iterations: convergence.iterations, last_change: Object.fromEntries(Object.entries(convergence.last).map(([k, v]) => [k, Number(v.change.toExponential(3))])), settled: settled ? { ok: settled.ok, drift_pct_per_step: Number(settled.drift_pct.toFixed(4)) } : null },
    transient: transient && !transient.pseudo ? { duration_s: transient.duration_s, steps: transient.steps, dt_s: Number(transient.dt.toFixed(4)), start_C: transient.start_C, history: scalars.map((r, i) => ({ t_s: Number(((i + 1) * transient.dt).toFixed(3)), t_max: Number(r.t_max.toFixed(2)), t_min: Number(r.t_min.toFixed(2)), t_mean: Number(r.t_mean.toFixed(2)) })) } : null,
    solver: { ...solver, mesh_order: order, pseudo: transient?.pseudo ? { steps: transient.steps, dt_s: transient.dt, damping } : null, sif_append: Object.fromEntries(Object.entries(append).filter(([, v]) => v)) },
    mesh: { ...solved.meshStats, tetrahedra: solved.msh.tets, order, base_mm: Number(lc.toFixed(3)), per_body_mm: Object.fromEntries([...bodies.map((b) => [b.name, b.mesh_mm ?? lc]), ...(fluid ? [[fluid.name, fluid.mesh_mm]] : [])]), element_cap: elementCap },
    timings_ms: timings,
    files: { report: reportPath, report_rel: relative(tools.workspace, reportPath).replace(/\\/g, '/'), glb: glbPath, glb_rel: relative(tools.workspace, glbPath).replace(/\\/g, '/'), glb_inside: glbInsidePath, glb_inside_rel: glbInsidePath ? relative(tools.workspace, glbInsidePath).replace(/\\/g, '/') : null, vtu: solved.vtu, dir },
    view: { vertices: glb.vertices, triangles: glb.triangles, t_min: Number(mesh.tmin.toFixed(2)), t_max: Number(mesh.tmax.toFixed(2)), inside: glbInside ? { vertices: glbInside.vertices, triangles: glbInside.triangles } : null },
    notes,
    // The input as given (phase 4′′): a structural run that takes `temperature_from` this run reads the bodies and
    // the frame from here, and Elmer maps the temperature from this run's own result file onto the new mesh.
    inputs: spec,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  return report
}

/** The share of a phase-change body's nodes above its liquidus and below its solidus, read from the result (phase 4′′c). */
function moltenShare(mesh, id, pc) {
  let molten = 0
  let solid = 0
  let n = 0
  const seen = new Set()
  for (const t of mesh.tets) {
    if (t.id !== id) continue
    for (const k of t.all ?? [t.a, t.b, t.c, t.d]) {
      if (seen.has(k)) continue
      seen.add(k)
      n++
      const T = mesh.temperature[k]
      if (T >= pc.t2) molten++
      else if (T <= pc.t1) solid++
    }
  }
  return { melt_C: pc.melt_C, range_K: pc.range_K, latent_J_kg: pc.latent_J_kg, molten_share_of_nodes: n ? Number((molten / n).toFixed(3)) : null, solid_share_of_nodes: n ? Number((solid / n).toFixed(3)) : null, note: 'The share of the body’s nodes above the liquidus and below the solidus, counted in the result; the rest are in the melting range.' }
}

/** Whether a stepped run has stopped moving: the maximum's change over the last fifth of the steps, per step, against the rise above ambient. */
function settledFrom(rows, ambient) {
  if (rows.length < 3) return { ok: false, drift_pct: NaN }
  const n = Math.max(2, Math.floor(rows.length / 5))
  const a = rows[rows.length - 1 - n].t_max
  const b = rows[rows.length - 1].t_max
  const rise = Math.max(1e-6, b - ambient)
  const drift = (Math.abs(b - a) / n / rise) * 100
  return { ok: drift < 0.1, drift_pct: drift }
}

/* ---------------- closed-form checks ---------------- */

/**
 * Cases with known answers through the same pipeline:
 * 1. A solid sphere with uniform heating and convection on its surface: the
 *    surface sits at T_ext + Q/(h·A) and the centre is q·R²/(6k) above it.
 * 2. A copper plate with a copper block on top carrying 1 W, against the
 *    phase 4 slab with a flux patch of the same footprint: the two pipelines
 *    must agree on the maximum within a few percent.
 * 3. With `flow`: an aluminium plate carrying 1 W in a 1 m/s stream of air,
 *    against the laminar flat-plate correlation (Pohlhausen, both faces and
 *    the edges), within 25 %, with the energy balance closed within 10 %.
 */
export async function runReference3d(spec, tools, log = () => undefined, runSlab = null) {
  const sizes = Array.isArray(spec.mesh_mm) && spec.mesh_mm.length ? spec.mesh_mm.map(Number) : [2, 1]
  const base = runDir(tools.workspace, spec.name ?? 'reference-check-3d')
  const cases = []
  const flowOnly = spec.flow === true && spec.detailed !== true
  for (const lc of sizes) {
    if (flowOnly) break
    // Case 1: the sphere.
    {
      const R = 10
      const k = 1
      const h = 10
      const tExt = 20
      const q = 2e5
      const vol = (4 / 3) * Math.PI * Math.pow(R / 1000, 3)
      const area = 4 * Math.PI * Math.pow(R / 1000, 2)
      const Q = q * vol
      const expect = { t_surface: tExt + Q / (h * area), centre_minus_surface: (q * Math.pow(R / 1000, 2)) / (6 * k) }
      const t0 = Date.now()
      try {
        const r = await runThermal3d({ name: `${spec.name ?? 'reference-check-3d'}-sphere-${String(lc).replace('.', 'p')}mm`, bodies: [{ name: 'sphere', sphere: [0, 0, 0, R], k, density: 1000, heat_capacity: 1000, watts: Q, mesh_mm: lc }], ambient_C: tExt, h_W_m2K: h, mesh_mm: lc, element_cap: 2e6 }, tools, log)
        const surface = r.environment.outer_surface.t_mean
        const centre = r.result.t_max
        const measured = { t_surface: surface, centre_minus_surface: centre - surface, t_max: centre, ratio: r.result.check.ratio }
        const e1 = (Math.abs(measured.t_surface - expect.t_surface) / (expect.t_surface - tExt)) * 100
        const e2 = (Math.abs(measured.centre_minus_surface - expect.centre_minus_surface) / expect.centre_minus_surface) * 100
        const error_pct = Number(Math.max(e1, e2).toFixed(3))
        cases.push({ kind: 'sphere', mesh_mm: lc, ok: error_pct < 2, error_pct, expected: expect, measured, mesh: r.mesh, timings_ms: { ...r.timings_ms, total: Date.now() - t0 }, dir: r.files.dir })
      } catch (err) {
        cases.push({ kind: 'sphere', mesh_mm: lc, ok: false, error: err.message, stage: err.stage ?? null })
      }
    }
    // Case 2: two bodies that touch. A copper block on a copper plate, 1 W in the block: the pair is nearly
    // isothermal, so its outer surface sits at T_ext + Q/(h·A) with A the skin the mesh reports. This is the
    // check on the fragment (the shared face) and on the claim of volumes per body, with a known answer.
    {
      const t0 = Date.now()
      try {
        const w = 40
        const h = 15
        const r3 = await runThermal3d({ name: `${spec.name ?? 'reference-check-3d'}-plate-${String(lc).replace('.', 'p')}mm`, bodies: [{ name: 'plate', box: [0, 0, 0, w, w, 1.6], material: 'copper', mesh_mm: lc }, { name: 'block', box: [15, 15, 1.6, 25, 25, 2.6], material: 'copper', watts: 1, mesh_mm: Math.min(lc, 1) }], ambient_C: 20, h_W_m2K: h, mesh_mm: lc, element_cap: 2e6 }, tools, log)
        const area = r3.environment.outer_surface.area_m2
        const areaExpected = (2 * w * w + 4 * w * 1.6 - 100 + 100 + 4 * 10 * 1) / 1e6
        const expect = { t_surface: 20 + 1 / (h * areaExpected), area_m2: areaExpected }
        const measured = { t_surface: r3.environment.outer_surface.t_mean, t_max: r3.result.t_max, area_m2: area, ratio: r3.result.check.ratio, hot_body: r3.result.hot_body, cells: Object.fromEntries(r3.bodies.map((b) => [b.name, b.cells])) }
        const eT = (Math.abs(measured.t_surface - expect.t_surface) / (expect.t_surface - 20)) * 100
        const eA = (Math.abs(area - areaExpected) / areaExpected) * 100
        const error_pct = Number(Math.max(eT, eA).toFixed(3))
        const bothMeshed = r3.bodies.every((b) => b.cells > 0)
        cases.push({ kind: 'block_on_plate', mesh_mm: lc, ok: error_pct < 3 && bothMeshed && measured.hot_body === 'block', error_pct, expected: expect, measured, mesh: r3.mesh, timings_ms: { ...r3.timings_ms, total: Date.now() - t0 }, dir: r3.files.dir })
      } catch (err) {
        cases.push({ kind: 'block_on_plate', mesh_mm: lc, ok: false, error: err.message, stage: err.stage ?? null })
      }
    }
    void runSlab
  }
  if (spec.flow === true) {
    // Case 3: a plate in a stream. 30 × 2 × 20 mm aluminium, 1 W, floating in an 80 × 30 × 40 mm box of air at
    // 1 m/s along x. Laminar flat plate: Nu = 0.664·Re^0.5·Pr^(1/3) on the length along the stream.
    const wallSizes = Array.isArray(spec.flow_mesh_mm) && spec.flow_mesh_mm.length ? spec.flow_mesh_mm.map(Number) : [1]
    for (const wall of wallSizes) {
      const t0 = Date.now()
      const U = 1
      const L = 0.03
      const air = FLUIDS.air
      const nu = air.viscosity / air.density
      const Re = (U * L) / nu
      const Pr = (air.viscosity * air.heat_capacity) / air.conductivity
      const Nu = 0.664 * Math.sqrt(Re) * Math.cbrt(Pr)
      const h = (Nu * air.conductivity) / L
      const area = (2 * 30 * 20 + 2 * 2 * 20 + 2 * 2 * 30) / 1e6
      const expect = { h_W_m2K: h, rise_K: 1 / (h * area), t_plate: 25 + 1 / (h * area), reynolds: Re }
      try {
        const r = await runThermal3d({ name: `${spec.name ?? 'reference-check-3d'}-stream-${String(wall).replace('.', 'p')}mm`, bodies: [{ name: 'plate', box: [25, 14, 10, 55, 16, 30], material: 'aluminium', watts: 1 }], fluid: { medium: 'air', region: 'box', box: [0, 0, 0, 80, 30, 40], flow: 'forced', velocity_m_s: U, direction: '+x', inlet_C: 25, mesh_mm: wall }, ambient_C: 25, mesh_mm: 2.5, element_cap: 2e6 }, tools, log)
        const plate = r.bodies.find((b) => b.name === 'plate')
        const measured = { t_plate: plate?.t_mean ?? null, rise_K: (plate?.t_mean ?? NaN) - 25, ratio: r.result.check.ratio, converged: r.convergence.converged, speed_max_m_s: r.fluid?.speed_max_m_s ?? null, heat_into_fluid_W: r.fluid?.heat_into_fluid_W ?? null }
        const error_pct = Number(((Math.abs(measured.rise_K - expect.rise_K) / expect.rise_K) * 100).toFixed(2))
        cases.push({ kind: 'plate_in_stream', mesh_mm: wall, ok: error_pct < 25 && r.result.check.ok === true && r.convergence.converged, error_pct, expected: expect, measured, mesh: r.mesh, timings_ms: { ...r.timings_ms, total: Date.now() - t0 }, dir: r.files.dir })
      } catch (err) {
        cases.push({ kind: 'plate_in_stream', mesh_mm: wall, ok: false, error: err.message, stage: err.stage ?? null })
      }
    }
  }
  if (spec.joule === true) {
    // Case 4 (phase 4′′c): a copper bar 100 × 10 × 10 mm at 10 mV across its ends: P = V²·σ·A/L = 5.8 W, I = 580 A, and the
    // skin at T_ext + P/(h·A) with the ends adiabatic (the potential faces carry no heat condition).
    const t0 = Date.now()
    const V = 0.01
    const sigma = 5.8e7
    const P = (V * V * sigma * 1e-4) / 0.1
    const expect = { power_W: P, current_A: P / V, resistance_ohm: V / (P / V), t_skin: 25 + P / (10 * 4e-3) }
    try {
      const r = await runThermal3d({ name: `${spec.name ?? 'reference-check-3d'}-joule`, bodies: [{ name: 'bar', box: [0, 0, 0, 100, 10, 10], material: 'copper', joule: true, mesh_mm: 2.5 }], faces: [{ name: 'a', box: [-0.01, -0.01, -0.01, 0.01, 10.01, 10.01], kind: 'potential', volts: 0 }, { name: 'b', box: [99.99, -0.01, -0.01, 100.01, 10.01, 10.01], kind: 'potential', volts: V }], ambient_C: 25, h_W_m2K: 10, mesh_mm: 2.5, element_cap: 2e6 }, tools, log)
      const measured = { power_W: r.power.joule?.power_W ?? null, current_A: r.power.joule?.current_A ?? null, resistance_ohm: r.power.joule?.resistance_ohm ?? null, t_skin: r.environment.outer_surface?.t_mean ?? null, t_max: r.result.t_max, ratio: r.result.check.ratio }
      const eP = measured.power_W === null ? 100 : (Math.abs(measured.power_W - P) / P) * 100
      const eT = measured.t_skin === null ? 100 : (Math.abs(measured.t_skin - expect.t_skin) / (expect.t_skin - 25)) * 100
      const error_pct = Number(Math.max(eP, eT).toFixed(3))
      cases.push({ kind: 'joule', mesh_mm: 2.5, ok: error_pct < 2 && r.result.check.ok === true, error_pct, expected: expect, measured, mesh: r.mesh, timings_ms: { ...r.timings_ms, total: Date.now() - t0 }, dir: r.files.dir })
    } catch (err) {
      cases.push({ kind: 'joule', mesh_mm: 2.5, ok: false, error: err.message, stage: err.stage ?? null })
    }
  }
  if (spec.phase_change === true) {
    // Case 5 (phase 4′′c): the Stefan melting problem. A bar of a wax-like material (k 0.25, rho 800, cp 2000, L 200 kJ/kg,
    // melting at 50 °C over 1 K) from 48 °C with one end held at 80 °C for 6000 s: the solidus front at 2·λ·sqrt(α·t) with λ
    // from λ·exp(λ²)·erf(λ) = St/sqrt(π), St = cp·ΔT/L = 0.3 (the 2 K of subcooling is small against the 30 K of superheat).
    const t0 = Date.now()
    const erf = (x) => {
      const t = 1 / (1 + 0.3275911 * x)
      return 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x))
    }
    let lo = 0.01
    let hi = 2
    for (let k = 0; k < 60; k++) {
      const m = (lo + hi) / 2
      if (m * Math.exp(m * m) * erf(m) < 0.3 / Math.sqrt(Math.PI)) lo = m
      else hi = m
    }
    const lambda = (lo + hi) / 2
    const alpha = 0.25 / (800 * 2000)
    const expect = { front_mm: 2 * lambda * Math.sqrt(alpha * 6000) * 1000, lambda }
    try {
      const r = await runThermal3d({ name: `${spec.name ?? 'reference-check-3d'}-stefan`, bodies: [{ name: 'wax', box: [0, 0, 0, 100, 10, 10], k: 0.25, density: 800, heat_capacity: 2000, phase_change: { melt_C: 50, range_K: 1, latent_J_kg: 200000 }, mesh_mm: 2.5 }], faces: [{ name: 'hot end', box: [-0.01, -0.01, -0.01, 0.01, 10.01, 10.01], kind: 'fixed', temperature_C: 80 }], h_W_m2K: 0, ambient_C: 48, transient: { duration_s: 6000, steps: 300, start_C: 48, bdf_order: 1 }, mesh_mm: 2.5, element_cap: 2e6 }, tools, log)
      const mesh = parseVtu(readFileSync(r.files.vtu, 'utf8'), 10)
      const axis = []
      for (let i = 0; i < mesh.n; i++) if (Math.abs(mesh.y[i] - 5) < 1.3 && Math.abs(mesh.z[i] - 5) < 1.3) axis.push([mesh.x[i], mesh.temperature[i]])
      axis.sort((a, b) => a[0] - b[0])
      let front = null
      for (let i = 1; i < axis.length; i++) {
        if (axis[i - 1][1] >= 49.5 && axis[i][1] < 49.5) {
          const f = (axis[i - 1][1] - 49.5) / (axis[i - 1][1] - axis[i][1])
          front = axis[i - 1][0] + f * (axis[i][0] - axis[i - 1][0])
          break
        }
      }
      const measured = { front_mm: front, molten_share: r.bodies[0].phase_change?.molten_share_of_nodes ?? null, t_max: r.result.t_max }
      const error_pct = front === null ? 100 : Number((Math.abs(front - expect.front_mm) / expect.front_mm * 100).toFixed(2))
      cases.push({ kind: 'stefan', mesh_mm: 2.5, ok: error_pct < 10, error_pct, expected: expect, measured, mesh: r.mesh, timings_ms: { ...r.timings_ms, total: Date.now() - t0 }, dir: r.files.dir })
    } catch (err) {
      cases.push({ kind: 'stefan', mesh_mm: 2.5, ok: false, error: err.message, stage: err.stage ?? null })
    }
  }
  const report = {
    ok: cases.length > 0 && cases.every((c) => c.ok),
    what: 'Closed-form checks through the detailed 3D pipeline: a uniformly heated sphere (surface from the energy balance, centre from q·R²/6k) within 2 %, a copper plate with a heated block against the skin balance within 3 %, with flow an aluminium plate in a 1 m/s stream against the laminar flat-plate correlation within 25 % with the energy balance closed, and with joule a copper bar at 10 mV against V²·σ·A/L and P/(h·A) within 2 %.',
    cases,
    dir: base,
  }
  mkdirSync(base, { recursive: true })
  writeFileSync(join(base, 'reference-check-3d.json'), JSON.stringify(report, null, 2))
  return report
}
