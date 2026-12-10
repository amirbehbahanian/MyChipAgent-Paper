/**
 * Fluid-structure interaction (phase 4′′c), on request only: a flexible body
 * in a stream, with Elmer's Navier-Stokes solver on the fluid, ElasticSolve
 * (large deformation) on the body and MeshSolve carrying the body's motion
 * into the fluid mesh, coupled through Elmer's FSI condition on the body's
 * wetted surface and marched in time.
 *
 * - The fluid region is a box with the solid bodies cut out (solidgeo.mjs,
 *   the walls split per body so the fluid's force on each body is its own
 *   sum); the stream enters across the box; one or more bodies are
 *   `flexible` with a structural material, the rest are rigid.
 * - The steady coupled loop diverges on this build (measured 2026-10-12, a
 *   soft and a stiff flap alike); a transient with the elasticity relaxed
 *   holds, so every run is a transient and the report carries the history.
 * - Every number is the solver's: the fluid's force on the body and the
 *   body's reaction at its support are both SaveScalars sums of the two
 *   solvers' nodal loads, and their agreement is the run's own check.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cutPlaneFor, writeFieldGlb } from './glb.mjs'
import { renderTemplate } from './jinja.mjs'
import { FLUID_WALL_ID, solidBodyId, solidFaceId, solidGeo, wallIdForBody } from './solidgeo.mjs'
import { readScalars, structuralMaterial } from './structural.mjs'
import { ThermalError, runDir } from './thermal.mjs'
import { FLUIDS, meshAndSolve3d, resolveBodies, tail } from './thermal3d.mjs'
import { bodyNodes, fieldArray, fieldStats, nodeXyz, parseVtu, triangleBodies } from './vtu.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const AXES = { x: 0, y: 1, z: 2 }

function sig(v, n = 5) {
  if (v === null || v === undefined || !Number.isFinite(v)) return v ?? null
  if (v === 0) return 0
  return Number(v.toPrecision(n))
}

/**
 * `spec`: name, medium, properties, box, velocity_m_s, direction, sides,
 * bodies (with `flexible` and a structural material on the flexible ones),
 * supports, transient {duration_s, steps}, solver, sif_append, mesh_mm,
 * wall_mesh_mm, margin_mm, element_cap, timeout_s.
 */
export async function runCoupled(spec, tools, log = () => undefined) {
  if (!tools.gmsh || !tools.grid || !tools.solver) throw new ThermalError('Elmer or Gmsh is not ready on this machine.', 'tools')
  const name = String(spec.name ?? 'coupled').replace(/[^A-Za-z0-9._-]+/g, '-') || 'coupled'
  const dir = runDir(tools.workspace, name)
  const notes = []
  const timings = {}
  const tAll = Date.now()
  const rawBodies = Array.isArray(spec.bodies) ? spec.bodies : []
  const anyFlexible = rawBodies.some((b) => b.flexible)
  const anyMotion = rawBodies.some((b) => b.motion) || Boolean(spec.piston)
  const kind = String(spec.kind ?? (anyFlexible ? 'fsi' : anyMotion ? 'motion' : 'fsi'))
  if (kind !== 'fsi' && kind !== 'motion') throw new ThermalError('kind must be "fsi" (a flexible body in a stream) or "motion" (a body or a piston moved on a prescribed path).', 'kind')
  if (kind === 'fsi' && anyMotion) throw new ThermalError('A flexible body and a prescribed motion in one run are not wired: run the moving body as kind "motion" with rigid bodies, or the flexible body as "fsi" with a stream.', 'kind')

  // The fluid.
  const medium = String(spec.medium ?? 'water').toLowerCase()
  const base = medium === 'custom' ? null : FLUIDS[medium]
  if (medium !== 'custom' && !base) throw new ThermalError(`medium "${spec.medium}" is not one of ${Object.keys(FLUIDS).join(', ')} or custom (with properties).`, 'fluid')
  const props = { ...(base ?? {}), ...(spec.properties ?? {}) }
  for (const key of ['density', 'viscosity']) {
    if (!(Number(props[key]) > 0)) throw new ThermalError(`properties.${key} is needed for a custom medium (a positive number, SI).`, 'fluid')
    props[key] = Number(props[key])
  }
  const fluidName = medium === 'custom' ? String(spec.properties?.name ?? 'fluid') : medium

  // Bodies: the flexible ones with a structural material, the rest rigid.
  let t0 = Date.now()
  const raw = Array.isArray(spec.bodies) ? spec.bodies : []
  if (!raw.length) throw new ThermalError('Give `bodies`: at least one body with flexible true (the one that bends) and a material.', 'bodies')
  const bodies = await resolveBodies({ bodies: raw }, tools, dir, log, notes, (b) => (b.flexible ? structuralMaterial(b) : { name: b.material ? String(b.material) : 'rigid', k: 1, rho: 1000, cp: 1000, anisotropic: false, E: 0, nu: 0, yield: null }))
  const flexible = bodies.map((b, i) => (b.spec.flexible ? i : -1)).filter((i) => i >= 0)
  if (kind === 'fsi' && !flexible.length) throw new ThermalError('No body is flexible: mark the one that bends with flexible true and give its material (or youngs_GPa, poisson and density).', 'bodies')
  // Prescribed motions (kind motion): each moving body's path as a MATC expression of time, in metres, for Elmer's mesh solver.
  const motionOf = (m, who) => {
    const ax = AXES[String(m.axis ?? '').toLowerCase()]
    if (ax === undefined) throw new ThermalError(`${who}: motion.axis must be "x", "y" or "z".`, 'motion')
    const mk = String(m.kind ?? (m.frequency_Hz !== undefined ? 'sine' : 'linear'))
    if (mk === 'linear') {
      const v = Number(m.speed_m_s)
      if (!Number.isFinite(v) || v === 0) throw new ThermalError(`${who}: a linear motion needs speed_m_s (signed, along the axis). Ask the person for it.`, 'motion')
      return { axis: ax, axis1: ax + 1, rows: [1, 2, 3].map((a) => ({ ax: a, moving: a === ax + 1 })), kind: 'linear', speed_m_s: v, expr: `${v}*tx`, peak_m_s: Math.abs(v), travel_m: (t) => v * t, describe: `${v} m/s along ${m.axis}` }
    }
    if (mk === 'sine') {
      const A = Number(m.amplitude_mm) / 1000
      const f = Number(m.frequency_Hz)
      if (!(A > 0) || !(f > 0)) throw new ThermalError(`${who}: a sine motion needs amplitude_mm and frequency_Hz. Ask the person for them.`, 'motion')
      const w = 2 * Math.PI * f
      return { axis: ax, axis1: ax + 1, rows: [1, 2, 3].map((a) => ({ ax: a, moving: a === ax + 1 })), kind: 'sine', amplitude_mm: A * 1000, frequency_Hz: f, expr: `${A}*sin(${w}*tx)`, peak_m_s: A * w, travel_m: (t) => A * Math.sin(w * t), describe: `${A * 1000} mm at ${f} Hz along ${m.axis}` }
    }
    throw new ThermalError(`${who}: motion.kind must be "linear" (speed_m_s) or "sine" (amplitude_mm, frequency_Hz).`, 'motion')
  }
  const moving = bodies.map((b, i) => (b.spec.motion ? i : -1)).filter((i) => i >= 0)
  for (const i of moving) bodies[i].motion = motionOf(bodies[i].spec.motion, `Body "${bodies[i].name}"`)
  const piston = spec.piston ? motionOf(spec.piston, 'piston') : null
  if (kind === 'motion' && !moving.length && !piston) throw new ThermalError('kind motion needs a body with `motion` (a prescribed path) or a `piston` (the region face at the upstream end moving).', 'motion')
  timings.bodies = Date.now() - t0

  // The region and the stream.
  if (!Array.isArray(spec.box) || spec.box.length !== 6) throw new ThermalError('Give box = [x0, y0, z0, x1, y1, z1] in mm: the fluid region around the bodies, with room upstream and downstream.', 'fluid')
  const box = spec.box.map(Number)
  if (box.some((v) => !Number.isFinite(v)) || !(box[3] > box[0] && box[4] > box[1] && box[5] > box[2])) throw new ThermalError('box must be [x0, y0, z0, x1, y1, z1] with each max above its min.', 'fluid')
  // The stream: its speed and direction; with a piston the stream is the piston's own motion and the speed may be left out.
  const U = spec.velocity_m_s === undefined ? 0 : Number(spec.velocity_m_s)
  if (!(U >= 0) || (U === 0 && !piston && !moving.length)) throw new ThermalError('velocity_m_s must be the positive speed of the stream. Ask the person for it rather than assuming one.', 'faces')
  const defaultDir = piston ? ['+x', '+y', '+z'][piston.axis] : moving.length ? ['+x', '+y', '+z'][bodies[moving[0]].motion.axis] : ''
  const m = /^\s*([-+])?\s*([xyzXYZ])\s*$/.exec(String(spec.direction ?? defaultDir))
  if (!m) throw new ThermalError('direction: give "+x", "-x", "+y", "-y", "+z" or "-z", the way the stream travels.', 'faces')
  const axis = AXES[m[2].toLowerCase()]
  const sign = m[1] === '-' ? -1 : 1
  if (piston && piston.axis !== axis) throw new ThermalError('piston: its axis must be the stream direction (the piston is the region face at the upstream end, moving along the stream).', 'motion')
  const e = 1e-3
  const names = ['x', 'y', 'z']
  const plane = (ax, atMin) => {
    const lo = [box[0] - e, box[1] - e, box[2] - e]
    const hi = [box[3] + e, box[4] + e, box[5] + e]
    const at = atMin ? box[ax] : box[ax + 3]
    lo[ax] = at - e
    hi[ax] = at + e
    return [...lo, ...hi]
  }
  const velocity = [0, 0, 0]
  velocity[axis] = sign * U
  const faces = [
    piston
      ? { name: `piston (${names[axis]} ${sign > 0 ? 'min' : 'max'} face)`, kind: 'piston', box: plane(axis, sign > 0), velocity: [0, 0, 0], axis: axis + 1, pressure: 0, motion: piston }
      : U > 0
        ? { name: `inlet (${names[axis]} ${sign > 0 ? 'min' : 'max'} face)`, kind: 'inlet', box: plane(axis, sign > 0), velocity, axis: axis + 1, pressure: 0 }
        : { name: `wall (${names[axis]} ${sign > 0 ? 'min' : 'max'} face)`, kind: 'wall', box: plane(axis, sign > 0), velocity: [0, 0, 0], axis: axis + 1, pressure: 0 },
    { name: `outlet (${names[axis]} ${sign > 0 ? 'max' : 'min'} face)`, kind: 'outlet', box: plane(axis, sign < 0), velocity: [0, 0, 0], axis: axis + 1, pressure: 0 },
  ]
  const sides = String(spec.sides ?? 'slip')
  for (let ax = 0; ax < 3; ax++) {
    if (ax === axis) continue
    faces.push({ name: `${sides} (${names[ax]} min face)`, kind: sides, box: plane(ax, true), velocity: [0, 0, 0], axis: ax + 1, pressure: 0 })
    faces.push({ name: `${sides} (${names[ax]} max face)`, kind: sides, box: plane(ax, false), velocity: [0, 0, 0], axis: ax + 1, pressure: 0 })
  }
  // Supports on the flexible bodies.
  const supports = (Array.isArray(spec.supports) ? spec.supports : []).map((s, k) => {
    const sname = String(s.name ?? `support ${k + 1}`)
    if (!Array.isArray(s.box) || s.box.length !== 6) throw new ThermalError(`Support "${sname}": give box [x0, y0, z0, x1, y1, z1] in mm around the held face.`, 'supports')
    const bi = s.body !== undefined ? bodies.findIndex((b) => b.name === String(s.body)) : flexible[0]
    if (bi < 0) throw new ThermalError(`Support "${sname}": body "${s.body}" is not one of the bodies.`, 'supports')
    return { k, name: sname, box: s.box.map(Number), body: bi }
  })
  if (!supports.length && flexible.length) throw new ThermalError('Give `supports`: where the flexible body is held (its root, its mount), as a thin box around that face; without one it is carried away by the stream. Ask the person if the request did not say.', 'supports')
  const allFaces = [...faces.map((fc) => ({ box: fc.box, kind: fc.kind })), ...supports.map((s) => ({ box: s.box, kind: 'anchor', body: s.body })), { kind: 'open', leftover: true }]

  // Time.
  const duration = Number(spec.transient?.duration_s)
  if (!(duration > 0)) throw new ThermalError('A coupled run is marched in time: give transient.duration_s (how long to follow the motion; a few passes of the stream over the body, or the stroke) and steps (default 60). Ask the person how long if the request did not say.', 'transient')
  // A prescribed travel must stay inside the fluid: the mesh between the moving face and the far wall is squeezed by it.
  for (const mo of [...moving.map((i) => ({ who: `Body "${bodies[i].name}"`, m: bodies[i].motion, lo: bodies[i].bbox[bodies[i].motion.axis], hi: bodies[i].bbox[bodies[i].motion.axis + 3] })), ...(piston ? [{ who: 'The piston', piston: true, m: piston, lo: sign > 0 ? box[axis] : box[axis + 3], hi: sign > 0 ? box[axis] : box[axis + 3] }] : [])]) {
    const far = Math.max(...[0, 0.25, 0.5, 0.75, 1].map((f) => mo.m.travel_m(duration * f) * 1000))
    const near = Math.min(...[0, 0.25, 0.5, 0.75, 1].map((f) => mo.m.travel_m(duration * f) * 1000))
    const room = [box[mo.m.axis + 3] - mo.hi, mo.lo - box[mo.m.axis]]
    // A piston pulling back stretches the mesh, which is fine; a body or a piston pushing into the far wall squeezes it.
    if (far >= room[0] * 0.9 || (!mo.piston && -near >= room[1] * 0.9)) throw new ThermalError(`${mo.who} travels ${near.toFixed(2)} to ${far.toFixed(2)} mm along ${names[mo.m.axis]} within ${duration} s, but the fluid has only ${room[1].toFixed(1)} mm behind it and ${room[0].toFixed(1)} mm ahead of it; the mesh between would be squeezed flat. Shorten duration_s, slow the motion, or give the box more room.`, 'motion')
  }
  const steps = Math.max(5, Math.round(Number(spec.transient?.steps ?? 60)))
  const transient = { dt: duration / steps, steps, duration_s: duration }

  // Solver settings: the recipe that held on 2026-10-12.
  const solver = { coupled_iterations: 8, ss_tolerance: 1e-4, flow_nonlinear_iterations: 3, flow_relaxation: 0.8, elastic_relaxation: 0.7, elastic_nonlinear_iterations: 10, linear_max_iterations: 2000, linear_tolerance: 1e-8 }
  for (const [k, v] of Object.entries(spec.solver ?? {})) {
    if (!(k in solver)) throw new ThermalError(`solver.${k} is not a setting this run knows (${Object.keys(solver).join(', ')}).`, 'solver')
    solver[k] = Number(v)
  }
  const append = { simulation: '', flow_solver: '', elastic_solver: '' }
  for (const [k, v] of Object.entries(spec.sif_append ?? {})) {
    if (!(k in append)) throw new ThermalError(`sif_append.${k} is not a section this run appends to (${Object.keys(append).join(', ')}).`, 'solver')
    append[k] = String(v).split(/\r?\n/).map((l) => (l.trim() ? `  ${l.trim()}` : '')).join('\n')
  }

  // Mesh sizes.
  const extent = Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2])
  const lc = Number(spec.mesh_mm ?? Math.min(6, Math.max(0.5, extent / 30)))
  const nu = props.viscosity / props.density
  const keyBodies = flexible.length ? flexible : moving.length ? moving : bodies.map((_, i) => i)
  const crossExtents = [0, 1, 2].filter((a) => a !== axis).map((a) => box[a + 3] - box[a])
  const L = (bodies.length ? Math.max(...keyBodies.map((i) => bodies[i].bbox[3 + axis] - bodies[i].bbox[axis])) : Math.min(...crossExtents)) / 1000
  const Uref = Math.max(U, ...moving.map((i) => bodies[i].motion.peak_m_s), piston ? piston.peak_m_s : 0)
  const Re = (Uref * Math.max(L, 1e-4)) / nu
  const layer = (5 * Math.max(L, 1e-4) * 1000) / Math.sqrt(Math.max(Re, 1))
  const wallMm = Number(spec.wall_mesh_mm ?? Math.min(lc, Math.max(0.3, layer / 3)))
  const marginMm = Number(spec.margin_mm ?? Math.max(layer, 2 * wallMm))
  for (const b of bodies) {
    if (b.mesh_mm === null) {
      const thin = Math.min(b.bbox[3] - b.bbox[0], b.bbox[4] - b.bbox[1], b.bbox[5] - b.bbox[2])
      const want = Math.min(lc, Math.max(0.25, thin / 2))
      b.mesh_mm = want < lc ? want : null
    }
  }
  if (Re > 2300) notes.push(`The Reynolds number of ${Re.toExponential(2)} on the ${kind === 'motion' ? 'moving part' : 'flexible body'}'s length is beyond the laminar range the flow solver models; the fluid force is an estimate.`)
  const elementCap = Number(spec.element_cap ?? 250000)
  const timeoutS = Number(spec.timeout_s ?? 3600)
  const fluidIndex = bodies.length
  const geo = solidGeo({
    bodies: bodies.map((b) => ({ kind: b.kind, file: b.file, offset: b.offset, origin: b.origin, size: b.size, centre: b.centre, radius: b.radius, outline: b.outline, holes: b.holes, thickness: b.thickness, z0: b.z0, mesh_mm: b.mesh_mm ?? undefined, bboxVolume: b.bboxVolume })),
    faces: allFaces,
    enclosureIndex: null,
    insideIndices: [],
    fluid: { box, mesh_mm: wallMm, margin_mm: marginMm, insideEnclosure: false },
    lc,
    order: 1,
    wallsPerBody: true,
  })
  const template = readFileSync(join(here, 'templates', 'coupled.sif.jinja'), 'utf8')
  let vars = null
  const solved = await meshAndSolve3d({
    geo,
    dir,
    tools,
    timeoutS,
    elementCap,
    log,
    sifName: 'coupled.sif',
    outputName: 'case',
    meshDim: 3,
    sifFor: (msh) => {
      const fid = solidBodyId(fluidIndex)
      if (!((msh.volumes_mm3.get(fid) ?? 0) > 0)) throw new ThermalError('The fluid got no volume in the mesh: the bodies fill the box.', 'mesh')
      for (const [i, b] of bodies.entries()) {
        b.cells = msh.counts.get(solidBodyId(i)) ?? 0
        b.volume_mm3 = msh.volumes_mm3.get(solidBodyId(i)) ?? 0
        if (!(b.volume_mm3 > 0)) throw new ThermalError(`Body "${b.name}" got no volume in the mesh.`, 'mesh')
      }
      let bc = 1
      const walls = bodies.map((b, i) => ({ k: i, name: `wetted surface of ${b.name}`, id: wallIdForBody(i), body: i, flexible: Boolean(b.spec.flexible), motion: b.motion ?? null, area_m2: (msh.areas_mm2.get(wallIdForBody(i)) ?? 0) / 1e6 })).filter((w) => w.area_m2 > 0)
      if ((msh.areas_mm2.get(FLUID_WALL_ID) ?? 0) > 0) walls.push({ k: walls.length, name: 'other walls', id: FLUID_WALL_ID, body: null, flexible: false, motion: null, area_m2: (msh.areas_mm2.get(FLUID_WALL_ID) ?? 0) / 1e6 })
      const wallVars = walls.map((w) => ({ ...w, bc: bc++ }))
      const faceVars = faces.map((fc, j) => ({ ...fc, id: solidFaceId(j), bc: bc++ }))
      const leftoverId = solidFaceId(faces.length + supports.length)
      if ((msh.areas_mm2.get(leftoverId) ?? 0) > 0) faceVars.push({ name: 'other openings', kind: 'open', id: leftoverId, bc: bc++, velocity: [0, 0, 0], axis: 1, pressure: 0 })
      const supportVars = supports.map((s, j) => {
        const id = solidFaceId(faces.length + j)
        if (!((msh.areas_mm2.get(id) ?? 0) > 0)) throw new ThermalError(`Support "${s.name}": its box holds no face of body "${bodies[s.body].name}".`, 'supports')
        return { ...s, id, bc: bc++ }
      })
      let col = 6
      wallVars.forEach((w) => {
        w.col = col
        col += 3
      })
      supportVars.forEach((s) => {
        s.col = col
        col += 3
      })
      vars = {
        title: `Pallas14 fluid-structure run "${name}"`,
        written: new Date().toISOString(),
        mesh_dir: 'mesh',
        output_name: 'case',
        fluid: { density: props.density, viscosity: props.viscosity },
        bodies: [...bodies.map((b, i) => ({ id: solidBodyId(i), name: b.name, fluid: false, flexible: Boolean(b.spec.flexible), moving: Boolean(b.motion), E: b.material.E || 1e9, nu: b.material.nu || 0.3, density: b.material.rho })), { id: fid, name: fluidName, fluid: true, flexible: false, moving: false, E: 1, nu: 0.3, density: props.density }],
        transient,
        solver,
        elastic: { exec: flexible.length ? 'Always' : 'Never' },
        initial_velocity: velocity,
        walls: wallVars,
        faces: faceVars,
        supports: supportVars,
        append,
      }
      return renderTemplate(template, vars)
    },
  })
  Object.assign(timings, solved.timings)
  if (/NaN|Infinity/i.test(solved.log)) throw new ThermalError('The coupled solve went non-finite: the coupling diverged. Lower velocity_m_s, shorten the time step (more steps), lower solver.elastic_relaxation, or stiffen the body.', 'solve', tail(solved.log, 30))
  const scalars = readScalars(dir)
  const { walls: wallVars, supports: supportVars } = vars

  // The history: per step, the largest displacement, the fluid's force on each body, each support's reaction.
  t0 = Date.now()
  const column = (op, variable, mask, bc) => scalars.column(new RegExp(`^${op}: ${variable} over bc (${mask}|${bc})$`))
  const iT = scalars.column(/^time$/)
  const dispVar = kind === 'motion' ? 'mesh update' : 'displacement'
  const iD = scalars.column(new RegExp('^max abs: ' + dispVar + '$'))
  const iV = scalars.column(/^max abs: velocity$/)
  const history = scalars.rows.map((r, i) => {
    const row = { t_s: sig(iT >= 0 ? r[iT] : (i + 1) * transient.dt, 6), displacement_max_mm: iD >= 0 ? sig(r[iD] * 1000) : null, speed_max_m_s: iV >= 0 ? sig(r[iV]) : null, fluid_force_N: {}, reaction_N: {} }
    for (const w of wallVars) {
      const c = [1, 2, 3].map((k) => column('boundary sum', `flow solution loads ${k}`, `wall${w.k}`, w.bc))
      if (c.every((x) => x >= 0)) row.fluid_force_N[w.body === null ? 'other walls' : bodies[w.body].name] = c.map((x) => sig(r[x]))
    }
    for (const s of supportVars) {
      const c = [1, 2, 3].map((k) => column('boundary sum', `displacement loads ${k}`, `support${s.k}`, s.bc))
      if (c.every((x) => x >= 0)) row.reaction_N[s.name] = c.map((x) => sig(r[x]))
    }
    return row
  })
  const last = history[history.length - 1] ?? null
  const mesh0 = parseVtu(readFileSync(solved.vtu, 'utf8'), box[5] - box[2], { require: null })
  // The run's own check: the fluid's force on the flexible body against the reaction at its support, both the solvers' sums.
  // For a prescribed motion the check is the mesh's own travel against the path given: the mesh solver's largest mesh update on the body at the end.
  const motionChecks = moving.map((i) => {
    const b = bodies[i]
    const want = b.motion.travel_m(duration) * 1000
    const coord = [mesh0.x, mesh0.y, mesh0.z][b.motion.axis]
    let lo = Infinity
    let hi = -Infinity
    for (const n of bodyNodes(mesh0, solidBodyId(i))) {
      if (coord[n] < lo) lo = coord[n]
      if (coord[n] > hi) hi = coord[n]
    }
    const got = Number.isFinite(lo) ? ((lo - b.bbox[b.motion.axis]) + (hi - b.bbox[b.motion.axis + 3])) / 2 : null
    return { body: b.name, prescribed_travel_mm: sig(want), mesh_travel_mm: got === null ? null : sig(got), ratio: got !== null && want !== 0 ? sig(got / want, 4) : null, fluid_force_N: last?.fluid_force_N[b.name] ?? null, note: 'The travel the mesh solver gave the body (where its nodes sit in the result against where they started) against the path prescribed; 1 when the mesh followed the path. The fluid’s force on the body is the flow solver’s sum over its wetted surface.' }
  })
  const checks = kind === 'motion' ? motionChecks : flexible.map((i) => {
    const b = bodies[i]
    const f = last?.fluid_force_N[b.name] ?? null
    const sup = supportVars.filter((s) => s.body === i)
    const rSum = sup.length && last ? sup.reduce((acc, s) => acc.map((v, k) => v + (last.reaction_N[s.name]?.[k] ?? 0)), [0, 0, 0]) : null
    const fm = f ? Math.hypot(...f) : null
    const rm = rSum ? Math.hypot(...rSum) : null
    return { body: b.name, fluid_force_N: f, reaction_N: rSum ? rSum.map((v) => sig(v)) : null, ratio: fm && rm ? sig(rm / fm, 4) : null, note: 'The fluid’s force on the body (the flow solver’s nodal loads summed over its wetted surface) against the body’s reaction at its support (the elasticity solver’s nodal loads summed); near 1 when the coupling has settled, apart from the body’s own inertia while it still moves.' }
  })
  const mesh = mesh0
  const fid = solidBodyId(fluidIndex)
  const disp = mesh.fields.get(dispVar)
  const dmag = fieldArray(mesh, dispVar)
  const perBody = bodies.map((b, i) => {
    const st = fieldStats(mesh, dispVar, solidBodyId(i))
    return { name: b.name, flexible: Boolean(b.spec.flexible), motion: b.motion ? { kind: b.motion.kind, axis: names[b.motion.axis], speed_m_s: b.motion.speed_m_s ?? null, amplitude_mm: b.motion.amplitude_mm ?? null, frequency_Hz: b.motion.frequency_Hz ?? null, prescribed_travel_mm: sig(b.motion.travel_m(duration) * 1000), fluid_force_N: last?.fluid_force_N[b.name] ?? null } : null, material: b.material.name, properties: b.spec.flexible ? { youngs_GPa: sig(b.material.E / 1e9), poisson: b.material.nu, density: b.material.rho } : null, cells: b.cells ?? 0, volume_mm3: sig(b.volume_mm3 ?? 0, 6), bbox_mm: b.bbox.map((v) => sig(v, 6)), displacement_max_mm: st ? sig(st.max * 1000) : null, displacement_max_xyz_mm: st ? nodeXyz(mesh, st.imax) : null }
  })
  const speedStats = fieldStats(mesh, 'velocity', fid)
  const pressureStats = fieldStats(mesh, 'pressure', fid)
  const settled = kind === 'motion' ? null : history.length >= 5 ? (() => {
    const n = Math.max(2, Math.floor(history.length / 5))
    const a = history[history.length - 1 - n].displacement_max_mm ?? 0
    const b = history[history.length - 1].displacement_max_mm ?? 0
    const drift = Math.abs(b - a) / n / Math.max(Math.abs(b), 1e-9) * 100
    return { ok: drift < 1, drift_pct_per_step: sig(drift, 3) }
  })() : null
  if (settled && !settled.ok) notes.push(`At ${duration} s the body was still moving ${settled.drift_pct_per_step} % per step: the run ended before the motion settled (or the body oscillates). A longer duration_s shows the end state; the history shows the swing.`)
  if (kind === 'motion' && !dmag) notes.push('The field model shows the mesh where the solver moved it at the end of the run (Elmer writes the moved coordinates rather than a displacement field for a mesh update); the history carries the travel per step.')
  timings.parse = Date.now() - t0

  // The field model: the fluid's surfaces and the bodies coloured by speed, pressure and displacement; the displacement as the morph target.
  t0 = Date.now()
  const triBodies = triangleBodies(mesh)
  const speed = fieldArray(mesh, 'velocity')
  const pressure = fieldArray(mesh, 'pressure')
  const fields = []
  if (dmag) fields.push({ id: 'displacement', label: 'displacement', unit: 'mm', values: dmag.map((v) => v * 1000), min: 0, max: Math.max(...dmag) * 1000 })
  if (speed) fields.push({ id: 'speed', label: 'speed', unit: 'm/s', values: speed, min: 0, max: speedStats?.max ?? 1 })
  if (pressure) fields.push({ id: 'pressure', label: 'pressure', unit: 'Pa', values: pressure, min: pressureStats?.min ?? 0, max: pressureStats?.max ?? 1 })
  const morphs = []
  if (disp && disp.comps >= 3) {
    const dx = new Float64Array(mesh.n)
    const dy = new Float64Array(mesh.n)
    const dz = new Float64Array(mesh.n)
    for (let i = 0; i < mesh.n; i++) {
      dx[i] = disp.data[3 * i] * 1000
      dy[i] = disp.data[3 * i + 1] * 1000
      dz[i] = disp.data[3 * i + 2] * 1000
    }
    morphs.push({ id: 'displacement', label: 'displacement', dx, dy, dz })
  }
  const glbPath = join(dir, `${name}.coupled.glb`)
  const cut = cutPlaneFor(spec, box)
  const glb = writeFieldGlb(mesh, glbPath, { fields, morphs, keep: (t, i) => triBodies[i].includes(fid) || triBodies[i].some((id) => flexible.includes(id - 1) || moving.includes(id - 1)), cut, cutKeep: (t) => t.id === fid || flexible.includes(t.id - 1) || moving.includes(t.id - 1) })
  const dmaxAll = dmag ? Math.max(...dmag) * 1000 : kind === 'motion' ? (last?.displacement_max_mm ?? 0) : 0
  timings.glb = Date.now() - t0
  timings.total = Date.now() - tAll

  const reportPath = join(dir, `${name}.coupled.json`)
  const report = {
    ok: true,
    kind: 'coupled',
    name,
    what:
      kind === 'motion'
        ? `A prescribed-motion run: ${[...moving.map((i) => `"${bodies[i].name}" moved ${bodies[i].motion.describe}`), ...(piston ? [`the piston face moved ${piston.describe}`] : [])].join(', ')} through ${fluidName}${U > 0 ? ` with a stream at ${U} m/s` : ''}, with Elmer's mesh-update solver carrying the path into the fluid mesh and its flow solver seeing the moving walls, marched for ${duration} s in ${steps} steps. The fluid's force on each body is the flow solver's own sum; the field model shows the end state with the mesh moved.`
        : `A fluid-structure run: ${fluidName} at ${U} m/s past ${flexible.map((i) => `"${bodies[i].name}"`).join(', ')} (flexible, large deformation) with Elmer's flow, elasticity and mesh-update solvers coupled through its FSI condition, marched for ${duration} s in ${steps} steps. The fluid's force on the body and the body's reaction are both the solvers' own sums; the field model shows the end state.`,
    coupling: kind,
    piston: piston ? { kind: piston.kind, axis: names[piston.axis], speed_m_s: piston.speed_m_s ?? null, amplitude_mm: piston.amplitude_mm ?? null, frequency_Hz: piston.frequency_Hz ?? null, prescribed_travel_mm: sig(piston.travel_m(duration) * 1000) } : null,
    fluid: { medium, name: fluidName, properties: { density: props.density, viscosity: props.viscosity }, box_mm: box.map((v) => sig(v, 6)), cells: solved.msh.counts.get(fid) ?? 0, stream: { velocity_m_s: U, direction: `${sign > 0 ? '+' : '-'}${names[axis]}`, sides } },
    regime: { reynolds: sig(Re, 4), length_m: sig(L, 5), speed_m_s: sig(Uref), laminar: Re < 2300 },
    bodies: perBody,
    supports: supportVars.map((s) => ({ name: s.name, body: bodies[s.body].name, reaction_N: last?.reaction_N[s.name] ?? null })),
    checks,
    result: { displacement_max_mm: sig(dmaxAll), displacement_max_body: kind === 'motion' && !dmag ? [...moving.map((i) => bodies[i].name), ...(piston ? ['the piston face'] : [])].join(', ') : perBody.filter((b) => b.flexible || b.motion).reduce((best, b) => (best === null || (b.displacement_max_mm ?? 0) > (best.displacement_max_mm ?? 0) ? b : best), null)?.name ?? null, speed_max_m_s: speedStats ? sig(speedStats.max) : null, pressure_max_Pa: pressureStats ? sig(pressureStats.max, 6) : null, settled },
    transient: { duration_s: duration, steps, dt_s: sig(transient.dt, 6), history },
    solver: { ...solver, mesh_order: 1, sif_append: Object.fromEntries(Object.entries(append).filter(([, v]) => v)) },
    mesh: { ...solved.meshStats, cells: solved.msh.tets, order: 1, base_mm: sig(lc, 4), wall_mm: sig(wallMm, 4), margin_mm: sig(marginMm, 4), per_body_mm: Object.fromEntries(bodies.map((b) => [b.name, b.mesh_mm ?? lc])), element_cap: elementCap },
    timings_ms: timings,
    files: { report: reportPath, report_rel: relative(tools.workspace, reportPath).replace(/\\/g, '/'), glb: glbPath, glb_rel: relative(tools.workspace, glbPath).replace(/\\/g, '/'), vtu: solved.vtu, dir },
    view: { vertices: glb.vertices, triangles: glb.triangles, fields: fields.map((fl) => ({ id: fl.id, label: fl.label, unit: fl.unit, min: Number(fl.min.toFixed(6)), max: Number(fl.max.toFixed(6)) })), morphs: morphs.map((mo) => ({ id: mo.id, label: mo.label, unit: 'mm' })), suggested_scale: dmaxAll > 0 ? Math.max(1, Math.min(1000, Math.round(extent / 10 / dmaxAll))) : 1, extent_mm: sig(extent, 5), cut: glb.cut },
    notes,
    inputs: spec,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  return report
}
