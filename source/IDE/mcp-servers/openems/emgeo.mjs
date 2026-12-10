/**
 * The bodies of a general openEMS field run (phase 4′′′), from the agent's
 * list to the shapes `field_spec.json` carries: boxes, cylinders, spheres and
 * their shells, extruded polygons, wires, any STEP (through Gmsh, which writes
 * an STL the solver reads as a polyhedron), and a KiCAD board's copper (read by
 * KiCAD's own Python as polygons per layer, with the board's dielectric as a
 * slab). Every body gets a material (materials.mjs), a priority and a bounding
 * box the mesh and the box are built from.
 *
 * Gmsh and KiCAD's Python run as separate processes in the run's folder, as
 * every other external program does here.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { emMaterialFor } from './materials.mjs'
import { OpenemsError, absIn, kicadEnv, runProcess } from './pipeline.mjs'

const here = dirname(fileURLToPath(import.meta.url))

function tail(text, n = 20) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-n)
    .join('\n')
}

function num3(v, what, name) {
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => !Number.isFinite(Number(x)))) throw new OpenemsError(`Body "${name}": ${what} must be [x, y, z] in mm.`, 'bodies')
  return v.map(Number)
}

function bboxOfPoints(pts) {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const p of pts) for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], p[a])), (hi[a] = Math.max(hi[a], p[a]))
  return [...lo, ...hi]
}

function corners(bbox) {
  const out = []
  for (const x of [bbox[0], bbox[3]]) for (const y of [bbox[1], bbox[4]]) for (const z of [bbox[2], bbox[5]]) out.push([x, y, z])
  return out
}

/** Apply the body's transforms (in CSXCAD's order: scale, rotate, then translate) to a bounding box, as the box of its corners. */
function transformBbox(bbox, transform) {
  let pts = corners(bbox)
  for (const t of transform) {
    if (t.op === 'Scale') pts = pts.map((p) => p.map((v, i) => v * t.args[i]))
    else if (t.op === 'Translate') pts = pts.map((p) => p.map((v, i) => v + t.args[i]))
    else if (t.op === 'RotateAxis') {
      const ax = 'xyz'.indexOf(t.args[0])
      const a = (Number(t.args[1]) * Math.PI) / 180
      const [i, j] = [0, 1, 2].filter((k) => k !== ax)
      pts = pts.map((p) => {
        const q = [...p]
        q[i] = Math.cos(a) * p[i] - Math.sin(a) * p[j]
        q[j] = Math.sin(a) * p[i] + Math.cos(a) * p[j]
        return q
      })
    }
  }
  return bboxOfPoints(pts)
}

/** STEP, BREP or IGES to a binary STL in the run folder through Gmsh, with the file's bounding box and solid count. */
export async function stepToStl(file, index, dir, tools, log, clmaxMm) {
  if (!tools.gmsh) throw new OpenemsError('A STEP body needs Gmsh (installed with Elmer), which is not on this machine. Give the body as a box, cylinder, sphere or polygon instead, or install Elmer from its tab.', 'bodies')
  const stl = join(dir, `body_${index}.stl`)
  const geo = join(dir, `body_${index}.geo`)
  const bboxFile = join(dir, `body_${index}.bbox.txt`).replace(/\\/g, '/')
  const L = ['SetFactory("OpenCASCADE");', 'Geometry.OCCTargetUnit = "MM";', `v() = ShapeFromFile("${file.replace(/\\/g, '/')}");`, 'bb() = BoundingBox Volume{v()};', `Printf("body %g %g %g %g %g %g %g", #v(), bb(0), bb(1), bb(2), bb(3), bb(4), bb(5)) > "${bboxFile}";`, 'Mesh.Binary = 1;']
  writeFileSync(geo, L.join('\n') + '\n')
  const g = await runProcess(tools.gmsh, [geo, '-2', '-format', 'stl', '-o', stl, '-v', '2', '-clmax', String(clmaxMm)], { cwd: dir, env: {}, timeoutS: 600, onLine: log })
  const text = existsSync(bboxFile) ? readFileSync(bboxFile, 'utf8') : ''
  const m = /^body (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+)/m.exec(text)
  if (g.code !== 0 || !existsSync(stl) || !m || !(Number(m[1]) > 0)) {
    throw new OpenemsError(`Gmsh could not turn ${file} into a surface mesh (${g.code === 0 ? 'no solid in the file' : g.error ?? `exit code ${g.code}`}).`, 'bodies', tail(g.out))
  }
  return { stl, solids: Number(m[1]), bbox: m.slice(2, 8).map(Number) }
}

/** A KiCAD board's copper polygons per layer and its dielectric layers, through KiCAD's Python. */
export async function boardCopper(board, index, dir, tools, log, { region = null, layers = null } = {}) {
  if (!tools.kicadPython) throw new OpenemsError('A board body needs KiCAD’s Python, and KiCAD is not ready on this machine.', 'bodies')
  const file = absIn(tools.workspace, board)
  if (!existsSync(file)) throw new OpenemsError(`The board file ${file} does not exist.`, 'bodies')
  const out = join(dir, `board_${index}.polygons.json`)
  const args = [join(here, 'board_rf.py'), 'polygons', file, out]
  if (region) args.push('--region', ...region.map(String))
  if (layers) args.push('--layers', layers.join(','))
  const r = await runProcess(tools.kicadPython, args, { cwd: dir, env: kicadEnv(tools), timeoutS: 600, onLine: (l) => (/memory leak of type/.test(l) ? null : log(l)) })
  const errLine = r.out.split(/\r?\n/).find((l) => l.startsWith('BOARD_RF_ERROR'))
  if (r.code !== 0 || errLine || !existsSync(out)) throw new OpenemsError(`KiCAD’s Python could not read the board’s copper: ${errLine ? errLine.slice('BOARD_RF_ERROR '.length) : r.error ?? `exit code ${r.code}`}`, 'bodies', tail(r.out))
  return { file, data: JSON.parse(readFileSync(out, 'utf8')) }
}

/**
 * The agent's bodies into spec bodies and the materials they use.
 * Returns { bodies, materials, notes } where each body is
 * {name, material (id), priority, shape, bbox, transform, mesh_edges, mesh_across, mesh_mm, source}.
 */
export async function resolveFieldBodies(raw, tools, dir, log, notes, f0Hz, resAirMm) {
  if (!Array.isArray(raw) || !raw.length) throw new OpenemsError('Give `bodies`: at least one shape (a box, cylinder, sphere, polygon, wire, STEP file or board) with its material. Ask the person what the structure is rather than assuming one.', 'bodies')
  if (raw.length > 40) throw new OpenemsError('At most 40 bodies in one run; merge the small ones or leave them out.', 'bodies')
  const materials = {}
  const bodies = []
  const names = new Set()
  const useMaterial = (m) => {
    if (!materials[m.id]) materials[m.id] = { ...m }
    return m.id
  }
  let fileIndex = 0
  for (const b of raw) {
    const name = String(b.name ?? '').trim()
    if (!name) throw new OpenemsError('Every body needs a name.', 'bodies')
    if (names.has(name)) throw new OpenemsError(`Two bodies are named "${name}".`, 'bodies')
    names.add(name)
    const transform = []
    if (Array.isArray(b.scale) && b.scale.length === 3) transform.push({ op: 'Scale', args: num3(b.scale, 'scale', name) })
    if (b.rotate && typeof b.rotate === 'object') {
      const axis = String(b.rotate.axis ?? 'z').toLowerCase()
      if (!'xyz'.includes(axis) || !Number.isFinite(Number(b.rotate.degrees))) throw new OpenemsError(`Body "${name}": rotate needs {axis: "x"|"y"|"z", degrees}.`, 'bodies')
      transform.push({ op: 'RotateAxis', args: [axis, Number(b.rotate.degrees)] })
    }
    const off = Array.isArray(b.offset) && b.offset.length === 3 ? num3(b.offset, 'offset', name) : null
    const priority = Number(b.priority ?? (b.material === undefined || /pec|metal|copper|aluminium|aluminum|brass|steel|gold|silver|solder/i.test(String(b.material)) ? 10 : 1))
    const base = { name, priority, transform, mesh_mm: b.mesh_mm === undefined ? null : Number(b.mesh_mm), mesh_across: b.mesh_across === undefined ? null : Number(b.mesh_across), mesh_edges: b.mesh_edges ? String(b.mesh_edges) : null }
    const mat = b.board ? null : emMaterialFor({ ...b, material: b.material ?? 'pec' }, f0Hz)
    const pushShape = (shape, bbox, extra = {}) => {
      // An offset is folded into the shape when it is a plain box or sphere (cheaper for the solver); others carry a Translate.
      const tr = [...transform]
      if (off) tr.push({ op: 'Translate', args: off })
      bodies.push({ ...base, ...extra, material: extra.material ?? useMaterial(mat), shape, transform: tr, bbox: transformBbox(bbox, tr) })
    }
    if (Array.isArray(b.box) && b.box.length === 6) {
      const v = b.box.map(Number)
      if (v.some((x) => !Number.isFinite(x))) throw new OpenemsError(`Body "${name}": box must be [x0, y0, z0, x1, y1, z1] in mm.`, 'bodies')
      const start = [Math.min(v[0], v[3]), Math.min(v[1], v[4]), Math.min(v[2], v[5])]
      const stop = [Math.max(v[0], v[3]), Math.max(v[1], v[4]), Math.max(v[2], v[5])]
      pushShape({ kind: 'box', start, stop }, [...start, ...stop], { source: 'box' })
    } else if (Array.isArray(b.sphere) && b.sphere.length === 4) {
      const [x, y, z, r] = b.sphere.map(Number)
      if (!(r > 0)) throw new OpenemsError(`Body "${name}": sphere needs [x, y, z, radius] with a radius above 0.`, 'bodies')
      const shell = b.shell_mm === undefined ? null : Number(b.shell_mm)
      if (shell !== null && !(shell > 0 && shell < r)) throw new OpenemsError(`Body "${name}": shell_mm must be above 0 and below the radius (the radius is the outer radius, shell_mm the wall thickness).`, 'bodies')
      pushShape(shell ? { kind: 'spherical_shell', center: [x, y, z], radius: r - shell / 2, shell_width: shell, outer_radius: r } : { kind: 'sphere', center: [x, y, z], radius: r }, [x - r, y - r, z - r, x + r, y + r, z + r], { source: shell ? 'spherical shell' : 'sphere' })
    } else if (b.cylinder && typeof b.cylinder === 'object') {
      const start = num3(b.cylinder.start, 'cylinder.start', name)
      const stop = num3(b.cylinder.stop, 'cylinder.stop', name)
      const r = Number(b.cylinder.radius)
      if (!(r > 0)) throw new OpenemsError(`Body "${name}": cylinder needs start, stop and a radius above 0.`, 'bodies')
      const shell = b.cylinder.shell_mm === undefined ? null : Number(b.cylinder.shell_mm)
      if (shell !== null && !(shell > 0 && shell < r)) throw new OpenemsError(`Body "${name}": cylinder.shell_mm must be above 0 and below the radius (the radius is the outer radius, shell_mm the wall thickness).`, 'bodies')
      // The box grows by the radius across the axis only, when the axis lies along x, y or z; an oblique cylinder takes the radius on every side.
      const along = [0, 1, 2].filter((a) => start[a] !== stop[a])
      const axisAligned = along.length === 1
      const bbox = [0, 1, 2].map((a) => Math.min(start[a], stop[a]) - (axisAligned && along[0] === a ? 0 : r)).concat([0, 1, 2].map((a) => Math.max(start[a], stop[a]) + (axisAligned && along[0] === a ? 0 : r)))
      // The solver's shell primitive is centred on its radius: the outer radius given here becomes radius - shell/2.
      pushShape(shell ? { kind: 'cylindrical_shell', start, stop, radius: r - shell / 2, shell_width: shell, outer_radius: r } : { kind: 'cylinder', start, stop, radius: r }, bbox, { source: shell ? 'cylindrical shell' : 'cylinder' })
    } else if (b.polygon && typeof b.polygon === 'object') {
      const pts = Array.isArray(b.polygon.points) ? b.polygon.points.map((p) => [Number(p[0]), Number(p[1])]) : []
      if (pts.length < 3 || pts.some((p) => p.some((v) => !Number.isFinite(v)))) throw new OpenemsError(`Body "${name}": polygon needs points [[x, y], ...] (at least three) in mm.`, 'bodies')
      const axis = String(b.polygon.axis ?? 'z').toLowerCase()
      if (!'xyz'.includes(axis)) throw new OpenemsError(`Body "${name}": polygon.axis must be x, y or z (the direction the polygon is extruded in).`, 'bodies')
      const elev = Number(b.polygon.z ?? b.polygon.elevation ?? 0)
      const t = Number(b.polygon.thickness ?? 0)
      const xs = pts.map((p) => p[0])
      const ys = pts.map((p) => p[1])
      const ai = 'xyz'.indexOf(axis)
      const others = [0, 1, 2].filter((k) => k !== ai)
      const lo = [0, 0, 0]
      const hi = [0, 0, 0]
      lo[others[0]] = Math.min(...xs)
      hi[others[0]] = Math.max(...xs)
      lo[others[1]] = Math.min(...ys)
      hi[others[1]] = Math.max(...ys)
      lo[ai] = elev
      hi[ai] = elev + t
      pushShape(t > 0 ? { kind: 'linpoly', points: [xs, ys], norm_dir: axis, elevation: elev, length: t } : { kind: 'polygon', points: [xs, ys], norm_dir: axis, elevation: elev }, [...lo, ...hi], { source: t > 0 ? 'extruded polygon' : 'flat polygon' })
    } else if (b.wire && typeof b.wire === 'object') {
      const pts = Array.isArray(b.wire.points) ? b.wire.points.map((p) => num3(p, 'wire point', name)) : []
      const r = Number(b.wire.radius ?? 0)
      if (pts.length < 2) throw new OpenemsError(`Body "${name}": wire needs points [[x, y, z], ...] (at least two) and a radius.`, 'bodies')
      const bb = bboxOfPoints(pts).map((v, i) => (i < 3 ? v - r : v + r))
      pushShape(r > 0 ? { kind: 'wire', points: pts, radius: r } : { kind: 'curve', points: pts }, bb, { source: r > 0 ? 'wire' : 'curve (a line of cells)' })
    } else if (b.file) {
      const file = absIn(tools.workspace, String(b.file))
      if (!existsSync(file)) throw new OpenemsError(`Body "${name}": the file ${file} does not exist.`, 'bodies')
      let stl
      let bbox
      let solids = 1
      if (/\.(stl|ply)$/i.test(file)) {
        stl = file
        bbox = null
      } else if (/\.(step|stp|brep|brp|iges|igs)$/i.test(file)) {
        const r = await stepToStl(file, fileIndex++, dir, tools, log, Math.max(0.5, resAirMm / 2))
        stl = r.stl
        bbox = r.bbox
        solids = r.solids
        if (solids > 1) notes.push(`Body "${name}" holds ${solids} solids in its file; they are one body with one material here.`)
      } else {
        throw new OpenemsError(`Body "${name}": ${file} is not a STEP, BREP, IGES, STL or PLY file.`, 'bodies')
      }
      if (!bbox) {
        // An STL given directly: its bounding box from the file.
        bbox = stlBbox(stl)
      }
      const tr = [...transform]
      if (off) tr.push({ op: 'Translate', args: off })
      bodies.push({ ...base, material: useMaterial(mat), shape: { kind: 'stl', file: stl, source_file: file }, transform: tr, bbox: transformBbox(bbox, tr), source: `file ${file}${solids > 1 ? ` (${solids} solids)` : ''}` })
    } else if (b.board) {
      const region = Array.isArray(b.board_region_mm) && b.board_region_mm.length === 4 ? b.board_region_mm.map(Number) : null
      const layers = Array.isArray(b.board_layers) && b.board_layers.length ? b.board_layers.map(String) : null
      const { file, data } = await boardCopper(String(b.board), fileIndex++, dir, tools, log, { region, layers })
      for (const n of data.notes ?? []) notes.push(`board ${name}: ${n}`)
      const dx = off ? off[0] : 0
      const dy = off ? off[1] : 0
      const dz = off ? off[2] : 0
      const shift = (ring) => ring.map(([x, y]) => [x + dx, y + dy])
      // The dielectric as one slab per stackup layer, the outline extruded; then the copper, holes cut by the slab's material.
      const diels = data.dielectrics ?? []
      const er = diels.length ? diels.reduce((s, d) => s + Number(d.epsilon), 0) / diels.length : 4.5
      const tand = diels.length ? diels.reduce((s, d) => s + Number(d.loss_tangent ?? 0), 0) / diels.length : null
      // The board's dielectric: the stackup's permittivity, and its loss as the solver takes it (a conductivity): given as kappa_S_m, else the table's value for the named material, else the FR4 table row; the stackup's loss tangent is reported, not converted.
      const stackMaterial = String(diels[0]?.material ?? 'FR4').toLowerCase().replace(/[\s-]+/g, '_')
      const dielMat = emMaterialFor({ name: `${name}_dielectric`, material: b.dielectric ?? (b.kappa_S_m !== undefined ? 'custom' : /fr4|fr-4/.test(stackMaterial) ? 'fr4' : stackMaterial), epsilon: b.epsilon ?? er, kappa_S_m: b.kappa_S_m }, f0Hz, 'board dielectric')
      if (tand !== null && b.kappa_S_m === undefined) notes.push(`Body "${name}": the stackup states a loss tangent of ${tand} for its dielectric; the solver takes a conductivity, so the ${dielMat.source}; give kappa_S_m (κ = tan δ · 2π · f · ε0 · εr at the frequency of interest, worked out and stated) to use the stackup's own loss`)
      const dielId = useMaterial(dielMat)
      const outline = shift(data.outline)
      const xs = outline.map((p) => p[0])
      const ys = outline.map((p) => p[1])
      const z0 = dz
      const T = Number(data.thickness_mm)
      const slabBbox = [Math.min(...xs), Math.min(...ys), z0, Math.max(...xs), Math.max(...ys), z0 + T]
      bodies.push({ ...base, name: `${name}_dielectric`, material: dielId, priority: 1, shape: { kind: 'linpoly', points: [xs, ys], norm_dir: 'z', elevation: z0, length: T }, transform: [...transform], bbox: transformBbox(slabBbox, transform), mesh_across: base.mesh_across ?? 4, source: `board ${file}: the dielectric as one slab (${diels.length} stackup layer${diels.length === 1 ? '' : 's'}, εr ${er.toFixed(2)} averaged, from ${data.stackup_source})` })
      names.add(`${name}_dielectric`)
      const cuMat = emMaterialFor({ ...b, name, material: b.material ?? 'copper' }, f0Hz)
      const cuId = useMaterial(cuMat)
      const layersOut = (data.layers ?? []).map((l) => ({ name: l.name, z: Number(l.z) + dz, thickness: Number(l.thickness), rings: l.rings.map(shift), holes: (l.holes ?? []).map(shift) }))
      const cuBbox = [slabBbox[0], slabBbox[1], Math.min(...layersOut.map((l) => l.z)), slabBbox[3], slabBbox[4], Math.max(...layersOut.map((l) => l.z + l.thickness))]
      bodies.push({ ...base, material: cuId, priority: base.priority ?? 10, shape: { kind: 'copper', layers: layersOut, hole_material: dielId }, transform: [...transform], bbox: transformBbox(cuBbox, transform), source: `board ${file}: the copper of ${layersOut.map((l) => l.name).join(', ')} as ${layersOut.reduce((s, l) => s + l.rings.length, 0)} polygons${region ? ` within ${region.join(', ')} mm` : ''}` })
      notes.push(`Body "${name}" is the board ${file}: its outline extruded as one dielectric slab and every copper polygon of ${layersOut.map((l) => l.name).join(', ')} at its stackup height; components are not modelled.`)
    } else {
      throw new OpenemsError(`Body "${name}": give one of box [x0, y0, z0, x1, y1, z1], sphere [x, y, z, r], cylinder {start, stop, radius}, polygon {points, z, thickness}, wire {points, radius}, file (STEP or STL) or board (.kicad_pcb).`, 'bodies')
    }
  }
  return { bodies, materials }
}

function stlBbox(path) {
  const buf = readFileSync(path)
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  const take = (x, y, z) => {
    lo[0] = Math.min(lo[0], x)
    lo[1] = Math.min(lo[1], y)
    lo[2] = Math.min(lo[2], z)
    hi[0] = Math.max(hi[0], x)
    hi[1] = Math.max(hi[1], y)
    hi[2] = Math.max(hi[2], z)
  }
  const head = buf.subarray(0, 5).toString('ascii')
  if (head === 'solid' && !/facet/.test(buf.subarray(0, 400).toString('ascii')) === false) {
    for (const m of buf.toString('ascii').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) take(Number(m[1]), Number(m[2]), Number(m[3]))
  } else {
    const n = buf.readUInt32LE(80)
    for (let i = 0; i < n; i++) {
      const at = 84 + i * 50
      if (at + 50 > buf.length) break
      for (let k = 0; k < 3; k++) take(buf.readFloatLE(at + 12 + k * 12), buf.readFloatLE(at + 16 + k * 12), buf.readFloatLE(at + 20 + k * 12))
    }
  }
  if (lo.some((v) => !Number.isFinite(v))) throw new OpenemsError(`${path} holds no triangles.`, 'bodies')
  return [...lo, ...hi]
}

/** The bodies' overall bounding box. */
export function bodiesBbox(bodies) {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const b of bodies) for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], b.bbox[a])), (hi[a] = Math.max(hi[a], b.bbox[a + 3]))
  return [...lo, ...hi]
}
