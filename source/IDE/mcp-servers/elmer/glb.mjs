/**
 * The field model (phase 4′′): one binary glTF carrying the result's surface
 * with every scalar field the person may want to colour it by, and the
 * displacement (or each eigenmode) as a morph target, so the view in the IDE
 * can switch field, scale the deformation and animate a mode without another
 * file from the server.
 *
 * - `POSITION` is the undeformed surface (mm, glTF's y up: (x, y, z) becomes
 *   (x, z, -y) as the thermal model did).
 * - `COLOR_0` is the first field coloured on the shared scale, so any plain
 *   GLB viewer shows something sensible.
 * - `_F0`, `_F1`, ... are the fields as one float per vertex; `view.fields`
 *   in the report names them, with their unit and range. three.js keeps
 *   custom attributes under their lower-cased name (`_f0`).
 * - Morph targets hold the displacement in mm (one per mode for eigenmodes);
 *   the viewer sets their influence to the scale the person chooses.
 * - A second mesh named `cut` (optional) is the result's volume sliced on one
 *   plane: every tetrahedron the plane crosses gives one or two triangles whose
 *   corners sit on the element edges, with the fields and the morphs
 *   interpolated linearly along those edges. The viewer clips the surface on
 *   one side of the same plane so the inside shows.
 *
 * Nothing here is computed from the physics: the positions and fields are the
 * solver's own node values, a morph target is the solver's displacement at
 * each node, and a cut vertex is a linear interpolation along one element edge.
 */
import { writeFileSync } from 'node:fs'
import { ThermalError } from './thermal.mjs'

const STOPS = [
  [0, [38, 70, 160]],
  [0.25, [40, 140, 190]],
  [0.5, [230, 200, 60]],
  [0.75, [235, 120, 40]],
  [1, [190, 30, 30]],
]

export function colourOf(t) {
  const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0))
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

function pad4(n) {
  return (n + 3) & ~3
}

const AXIS = { x: 0, y: 1, z: 2 }

/**
 * Slice the volume cells on the plane `axis = at` (mm). Returns the cut's own
 * vertex arrays (positions in mesh coordinates, one value per field, one
 * displacement per morph) and its triangles, or null when the plane crosses
 * no cell.
 */
export function cutPlane(mesh, { axis, at_mm }, fields, morphs, keepTet = null) {
  const ax = AXIS[axis]
  if (ax === undefined || !Number.isFinite(at_mm) || !mesh.tets?.length) return null
  const coord = [mesh.x, mesh.y, mesh.z][ax]
  const px = []
  const py = []
  const pz = []
  const fv = fields.map(() => [])
  const mv = morphs.map(() => [[], [], []])
  const tris = []
  const edgeIndex = new Map()
  const vertexOn = (i, j) => {
    const key = i < j ? `${i}:${j}` : `${j}:${i}`
    let k = edgeIndex.get(key)
    if (k !== undefined) return k
    const si = coord[i] - at_mm
    const sj = coord[j] - at_mm
    const t = si / (si - sj)
    k = px.length
    px.push(mesh.x[i] + t * (mesh.x[j] - mesh.x[i]))
    py.push(mesh.y[i] + t * (mesh.y[j] - mesh.y[i]))
    pz.push(mesh.z[i] + t * (mesh.z[j] - mesh.z[i]))
    fields.forEach((f, q) => fv[q].push(f.values[i] + t * (f.values[j] - f.values[i])))
    morphs.forEach((m, q) => {
      mv[q][0].push(m.dx[i] + t * (m.dx[j] - m.dx[i]))
      mv[q][1].push(m.dy[i] + t * (m.dy[j] - m.dy[i]))
      mv[q][2].push(m.dz[i] + t * (m.dz[j] - m.dz[i]))
    })
    edgeIndex.set(key, k)
    return k
  }
  const EPS = 1e-9
  for (const t of mesh.tets) {
    if (keepTet && !keepTet(t)) continue
    const n = [t.a, t.b, t.c, t.d]
    const s = n.map((i) => {
      const v = coord[i] - at_mm
      return Math.abs(v) < EPS ? EPS : v
    })
    const pos = []
    const neg = []
    for (let k = 0; k < 4; k++) (s[k] > 0 ? pos : neg).push(n[k])
    if (!pos.length || !neg.length) continue
    if (pos.length === 1 || neg.length === 1) {
      const [one, rest] = pos.length === 1 ? [pos[0], neg] : [neg[0], pos]
      tris.push([vertexOn(one, rest[0]), vertexOn(one, rest[1]), vertexOn(one, rest[2])])
    } else {
      // Two nodes each side: the four crossing edges make a quad, walked around so the two triangles share its diagonal.
      const [a, b] = pos
      const [c, d] = neg
      const v0 = vertexOn(a, c)
      const v1 = vertexOn(a, d)
      const v2 = vertexOn(b, d)
      const v3 = vertexOn(b, c)
      tris.push([v0, v1, v2], [v0, v2, v3])
    }
  }
  if (!tris.length) return null
  return { n: px.length, x: px, y: py, z: pz, fieldValues: fv, morphValues: mv, tris }
}

/** One glTF primitive's arrays from vertex positions (mesh coordinates), field values and morphs. */
function primitiveArrays(nv, getXyz, fieldValues, morphXyz, f0, lo, span, triIndex) {
  const pos = new Float32Array(nv * 3)
  const col = new Float32Array(nv * 3)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let k = 0; k < nv; k++) {
    const [x, y, z] = getXyz(k)
    const p = [x, z, -y]
    for (let a = 0; a < 3; a++) {
      pos[3 * k + a] = p[a]
      if (p[a] < min[a]) min[a] = p[a]
      if (p[a] > max[a]) max[a] = p[a]
    }
    const c = colourOf(f0 ? (f0[k] - lo) / span : 0)
    col[3 * k] = c[0]
    col[3 * k + 1] = c[1]
    col[3 * k + 2] = c[2]
  }
  if (!nv) {
    min.fill(0)
    max.fill(0)
  }
  const fieldArrays = fieldValues.map((vals) => Float32Array.from({ length: nv }, (_, k) => vals[k]))
  const morphArrays = morphXyz.map(([dx, dy, dz]) => {
    const a = new Float32Array(nv * 3)
    const mn = [Infinity, Infinity, Infinity]
    const mx = [-Infinity, -Infinity, -Infinity]
    for (let k = 0; k < nv; k++) {
      const d = [dx[k], dz[k], -dy[k]]
      for (let c = 0; c < 3; c++) {
        a[3 * k + c] = d[c]
        if (d[c] < mn[c]) mn[c] = d[c]
        if (d[c] > mx[c]) mx[c] = d[c]
      }
    }
    if (!nv) {
      mn.fill(0)
      mx.fill(0)
    }
    return { a, mn, mx }
  })
  const idx = new Uint32Array(triIndex.length * 3)
  triIndex.forEach((t, k) => {
    idx[3 * k] = t[0]
    idx[3 * k + 1] = t[1]
    idx[3 * k + 2] = t[2]
  })
  return { nv, pos, col, min, max, fieldArrays, morphArrays, idx }
}

/**
 * @param {object} mesh the parsed VTU (x, y, z per node; tris; tets; lines)
 * @param {string} path where to write
 * @param {object} o
 * @param {Array<{id:string, label:string, unit:string, values:Float64Array, min?:number, max?:number}>} o.fields one float per node each
 * @param {Array<{id:string, label:string, dx:Float64Array, dy:Float64Array, dz:Float64Array}>} o.morphs displacement per node in mm
 * @param {(t:object, i:number)=>boolean|null} o.keep which triangles to keep (default all)
 * @param {boolean} o.lines draw the mesh's line cells instead of triangles (a beam run)
 * @param {number} o.lineRadius_mm when drawing lines: the half-width of the ribbon each line becomes
 * @param {{axis:'x'|'y'|'z', at_mm:number}|null} o.cut slice the volume on this plane into a second mesh
 * @param {(t:object)=>boolean|null} o.cutKeep which volume cells the cut may cross (default all)
 */
export function writeFieldGlb(mesh, path, { fields, morphs = [], keep = null, lines = false, lineRadius_mm = 0.5, cut = null, cutKeep = null }) {
  let tris = keep ? mesh.tris.filter((t, i) => keep(t, i)) : mesh.tris
  // Node positions as the viewer sees them; a line mesh becomes thin ribbons (two triangles per line) so it draws.
  let px = mesh.x
  let py = mesh.y
  let pz = mesh.z
  let nodeOf = (i) => i
  if (lines && mesh.lines.length) {
    const n = mesh.n
    const r = lineRadius_mm
    px = new Float64Array(n * 2)
    py = new Float64Array(n * 2)
    pz = new Float64Array(n * 2)
    for (let i = 0; i < n; i++) {
      px[i] = mesh.x[i]
      py[i] = mesh.y[i]
      pz[i] = mesh.z[i]
      px[n + i] = mesh.x[i]
      py[n + i] = mesh.y[i] + r
      pz[n + i] = mesh.z[i]
    }
    tris = []
    for (const l of mesh.lines) {
      tris.push({ a: l.a, b: l.b, c: n + l.b, id: l.id })
      tris.push({ a: l.a, b: n + l.b, c: n + l.a, id: l.id })
    }
    nodeOf = (i) => (i >= n ? i - n : i)
  }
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
  const f0 = fields[0]
  const lo = f0?.min ?? 0
  const hi = f0?.max ?? 1
  const span = hi - lo || 1
  const surface = primitiveArrays(
    order.length,
    (k) => [px[order[k]], py[order[k]], pz[order[k]]],
    fields.map((f) => order.map((i) => f.values[nodeOf(i)])),
    morphs.map((m) => [order.map((i) => m.dx[nodeOf(i)]), order.map((i) => m.dy[nodeOf(i)]), order.map((i) => m.dz[nodeOf(i)])]),
    f0 ? order.map((i) => f0.values[nodeOf(i)]) : null,
    lo,
    span,
    tris.map((t) => [used.get(t.a), used.get(t.b), used.get(t.c)]),
  )
  const sliced = cut ? cutPlane(mesh, cut, fields, morphs, cutKeep) : null
  const cutPrim = sliced ? primitiveArrays(sliced.n, (k) => [sliced.x[k], sliced.y[k], sliced.z[k]], sliced.fieldValues, sliced.morphValues, f0 ? sliced.fieldValues[0] : null, lo, span, sliced.tris) : null
  // Lay the buffer out, one primitive after the other: positions, colours, each field, each morph, the indices.
  const chunks = []
  const prims = []
  for (const [name, p] of [
    ['field', surface],
    ['cut', cutPrim],
  ]) {
    if (!p) continue
    const first = chunks.length
    chunks.push(p.pos, p.col, ...p.fieldArrays, ...p.morphArrays.map((m) => m.a), p.idx)
    prims.push({ name, p, first })
  }
  const offsets = []
  let at = 0
  for (const c of chunks) {
    offsets.push(at)
    at += pad4(c.byteLength)
  }
  const bin = Buffer.alloc(at)
  chunks.forEach((c, k) => Buffer.from(c.buffer, c.byteOffset, c.byteLength).copy(bin, offsets[k]))
  const indexChunks = new Set(prims.map(({ p, first }) => first + 2 + p.fieldArrays.length + p.morphArrays.length))
  const bufferViews = chunks.map((c, k) => ({ buffer: 0, byteOffset: offsets[k], byteLength: c.byteLength, target: indexChunks.has(k) ? 34963 : 34962 }))
  const accessors = []
  const meshes = []
  const nodes = []
  for (const { name, p, first } of prims) {
    accessors.push({ bufferView: first, componentType: 5126, count: p.nv, type: 'VEC3', min: p.min, max: p.max })
    const attributes = { POSITION: accessors.length - 1 }
    accessors.push({ bufferView: first + 1, componentType: 5126, count: p.nv, type: 'VEC3' })
    attributes.COLOR_0 = accessors.length - 1
    fields.forEach((f, k) => {
      accessors.push({ bufferView: first + 2 + k, componentType: 5126, count: p.nv, type: 'SCALAR' })
      attributes[`_F${k}`] = accessors.length - 1
    })
    const targets = p.morphArrays.map((m, k) => {
      accessors.push({ bufferView: first + 2 + fields.length + k, componentType: 5126, count: p.nv, type: 'VEC3', min: m.mn, max: m.mx })
      return { POSITION: accessors.length - 1 }
    })
    accessors.push({ bufferView: first + 2 + fields.length + p.morphArrays.length, componentType: 5125, count: p.idx.length, type: 'SCALAR' })
    const primitive = { attributes, indices: accessors.length - 1, material: 0, mode: 4 }
    if (targets.length) primitive.targets = targets
    meshes.push({ name, primitives: [primitive], ...(targets.length ? { weights: targets.map(() => 0), extras: { targetNames: morphs.map((m) => m.id) } } : {}), extras: { fields: fields.map((f) => f.id) } })
    nodes.push({ mesh: meshes.length - 1, name })
  }
  const json = {
    asset: { version: '2.0', generator: 'Pallas14 Elmer server (phase 4 prime prime)' },
    extensionsUsed: ['KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials: [{ name: 'field', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true, extensions: { KHR_materials_unlit: {} } }],
    buffers: [{ byteLength: at }],
    bufferViews,
    accessors,
  }
  let jsonText = JSON.stringify(json)
  while (jsonText.length % 4) jsonText += ' '
  const jsonBuf = Buffer.from(jsonText, 'utf8')
  const total = 12 + 8 + jsonBuf.length + 8 + at
  const out = Buffer.alloc(total)
  out.write('glTF', 0, 'ascii')
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(total, 8)
  out.writeUInt32LE(jsonBuf.length, 12)
  out.writeUInt32LE(0x4e4f534a, 16)
  jsonBuf.copy(out, 20)
  const binAt = 20 + jsonBuf.length
  out.writeUInt32LE(at, binAt)
  out.writeUInt32LE(0x004e4942, binAt + 4)
  bin.copy(out, binAt + 8)
  writeFileSync(path, out)
  return { vertices: surface.nv, triangles: tris.length, bytes: total, fields: fields.map((f) => f.id), morphs: morphs.map((m) => m.id), cut: sliced ? { axis: cut.axis, at_mm: cut.at_mm, vertices: sliced.n, triangles: sliced.tris.length } : null }
}

/** The cut plane through the fluid for the view: the person's `cut` ({axis, at_mm}; false for none), else the box's thinnest direction through its middle. */
export function cutPlaneFor(spec, box) {
  if (spec.cut === false) return null
  if (spec.cut && typeof spec.cut === 'object') {
    const axis = String(spec.cut.axis ?? '').toLowerCase()
    const at = Number(spec.cut.at_mm)
    if (!['x', 'y', 'z'].includes(axis) || !Number.isFinite(at)) throw new ThermalError('cut: give axis ("x", "y" or "z") and at_mm, the plane the view slices the fluid on; or false for no cut.', 'view')
    return { axis, at_mm: at }
  }
  const ext = [box[3] - box[0], box[4] - box[1], box[5] - box[2]]
  const ax = ext.indexOf(Math.min(...ext))
  return { axis: ['x', 'y', 'z'][ax], at_mm: (box[ax] + box[ax + 3]) / 2 }
}
