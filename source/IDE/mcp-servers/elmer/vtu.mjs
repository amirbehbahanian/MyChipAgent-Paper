/**
 * Read Elmer's VTU result (phase 4). The server asks ResultOutputSolve for
 * ASCII output with geometry ids, so the file is plain XML with
 * whitespace-separated numbers: points, the temperature per point, the cell
 * connectivity, and one geometry id per cell (the body id for volume cells,
 * the boundary id for the surface cells Elmer writes beside them).
 *
 * From that this module gives: the extremes and mean over the nodes; the
 * extremes and mean over each boundary id (one per heat-source patch); a
 * raster of each face (top, bottom) for the window, interpolated inside the
 * surface triangles; and the local maxima on each face, which are the
 * hotspots. No VTK or pyvista is linked: the file format is documented and
 * small, and this keeps the server a plain Node process like the ngspice one.
 *
 * Coordinates come back in metres when the solver scaled the mesh, so they
 * are put back to millimetres by the extent of the board.
 *
 * Measured 2026-10-11 (Elmer 9.0, release 26.1): the geometry id Elmer writes
 * for a surface cell is 100 plus the number of the Boundary Condition that
 * claimed it, not the mesh's own boundary tag (body cells keep the body id).
 * The template numbers its conditions in a fixed order, so `vtuIdForBc`
 * turns a condition number into the id to look for.
 */

/** The GeometryIds value of the surface cells that Boundary Condition n (1-based, in .sif order) claimed. */
export function vtuIdForBc(n) {
  return 100 + n
}

const VTK_LINE = 3
const VTK_QUADRATIC_EDGE = 21
const VTK_TRIANGLE = 5
const VTK_QUADRATIC_TRIANGLE = 22
const VTK_TETRA = 10
const VTK_QUADRATIC_TETRA = 24
const VTK_QUAD = 9
const VTK_QUADRATIC_QUAD = 23
const VTK_BIQUADRATIC_QUAD = 28
const VTK_HEXAHEDRON = 12
const VTK_QUADRATIC_HEXAHEDRON = 25
const VTK_TRIQUADRATIC_HEXAHEDRON = 29
// A hexahedron's corners split into six tetrahedra that share its body diagonal (0, 6): the statistics, the cut
// plane and the surface writer then see a structured mesh (phase 4′′b, the turbulent channel) as they see any other.
const HEX_TETS = [[0, 1, 3, 6], [0, 1, 6, 5], [0, 5, 6, 4], [0, 3, 2, 6], [0, 2, 7, 6], [0, 7, 4, 6]]

function arrayText(xml, name, attrs = '') {
  const re = new RegExp(`<DataArray[^>]*${attrs}[^>]*Name="${name}"[^>]*>([\\s\\S]*?)</DataArray>`, 'i')
  const m = re.exec(xml)
  return m ? m[1] : null
}

function numbers(text) {
  const out = []
  const re = /[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(Number(m[0]))
  return out
}

/**
 * Every point-data array in the VTU (phase 4′′): name (as Elmer wrote it,
 * lower case), the number of components, and the values as one flat array.
 * Elmer names the fields after its variables: `temperature`, `displacement`
 * (3), `vonmises`, `principal stress` (3), `stress_xx` and the rest, `velocity`
 * (padded to 3), `pressure`, `displacement loads` (3), `u` and `dnu` for a
 * shell, `deflection` for a plate, `kinetic energy` and so on.
 */
export function parsePointFields(xml, n) {
  const fields = new Map()
  const block = /<PointData[^>]*>([\s\S]*?)<\/PointData>/i.exec(xml)
  if (!block) return fields
  const re = /<DataArray([^>]*)>([\s\S]*?)<\/DataArray>/gi
  for (let m = re.exec(block[1]); m; m = re.exec(block[1])) {
    const name = /Name="([^"]*)"/i.exec(m[1])?.[1]
    if (!name) continue
    const comps = Number(/NumberOfComponents="(\d+)"/i.exec(m[1])?.[1] ?? 1)
    const data = numbers(m[2])
    if (data.length !== n * comps) continue
    fields.set(name.toLowerCase(), { comps, data: Float64Array.from(data) })
  }
  return fields
}

/**
 * Parse the VTU into points (mm), the fields per point, and the surface
 * triangles and tetrahedra with their geometry ids. `temperature` is the
 * temperature field when the file holds one (phase 4), else null (a
 * structural or flow run of phase 4′′); `require` names a field that must be
 * there (the thermal pipelines pass 'temperature').
 */
export function parseVtu(xml, thicknessMm, { require = 'temperature' } = {}) {
  if (!/<VTKFile[^>]*UnstructuredGrid/i.test(xml)) throw new Error('not a VTK unstructured grid file')
  const pointsBlock = /<Points>([\s\S]*?)<\/Points>/i.exec(xml)
  if (!pointsBlock) throw new Error('no <Points> in the VTU')
  const coordsText = /<DataArray[^>]*>([\s\S]*?)<\/DataArray>/i.exec(pointsBlock[1])
  if (!coordsText) throw new Error('no coordinate array in the VTU')
  if (/format="(binary|appended)"/i.test(coordsText[0])) throw new Error('the VTU is binary; the server asks Elmer for ASCII output')
  const coords = numbers(coordsText[1])
  const n = Math.floor(coords.length / 3)
  const fields = parsePointFields(xml, n)
  if (require && !fields.has(require)) throw new Error(`no "${require}" array in the VTU (it holds ${[...fields.keys()].join(', ') || 'no point fields'})`)
  const temperature = fields.has('temperature') ? fields.get('temperature').data : null
  const connectivity = numbers(arrayText(xml, 'connectivity') ?? '')
  const offsets = numbers(arrayText(xml, 'offsets') ?? '')
  const types = numbers(arrayText(xml, 'types') ?? '')
  const ids = numbers(arrayText(xml, 'GeometryIds') ?? '')
  if (!types.length) throw new Error('no cells in the VTU')
  // A flow run (phase 4′, the fluid) also writes the velocity per point; Elmer pads it to three components.
  let velocity = null
  const vf = fields.get('velocity')
  if (vf && vf.comps >= 2) {
    velocity = new Float64Array(n * 3)
    for (let i = 0; i < n; i++) {
      velocity[3 * i] = vf.data[vf.comps * i]
      velocity[3 * i + 1] = vf.data[vf.comps * i + 1]
      velocity[3 * i + 2] = vf.comps > 2 ? vf.data[vf.comps * i + 2] : 0
    }
  }

  // Scale: Elmer writes metres after Coordinate Scaling; put the mesh back to mm.
  let maxExtent = 0
  for (let i = 0; i < coords.length; i++) maxExtent = Math.max(maxExtent, Math.abs(coords[i]))
  const scale = maxExtent < 5 ? 1000 : 1
  const x = new Float64Array(n)
  const y = new Float64Array(n)
  const z = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    x[i] = coords[3 * i] * scale
    y[i] = coords[3 * i + 1] * scale
    z[i] = coords[3 * i + 2] * scale
  }
  // Surface triangles (first three corners of a quadratic triangle are its vertices), and the volume
  // tetrahedra with their body id (phase 4′: per-body statistics on a general mesh). A shell or plate
  // run (phase 4′′) has triangles as its body cells and lines as its boundary cells; a beam run has lines
  // as its body cells: both are kept so the view can draw them and the statistics find their nodes.
  const tris = []
  const tets = []
  const lines = []
  let start = 0
  for (let c = 0; c < types.length; c++) {
    const end = offsets[c]
    // `all` keeps every node of the cell (the mid-edge nodes of a second-order element too) for the statistics.
    if (types[c] === VTK_TRIANGLE || types[c] === VTK_QUADRATIC_TRIANGLE) {
      tris.push({ a: connectivity[start], b: connectivity[start + 1], c: connectivity[start + 2], id: ids[c] ?? 0, all: connectivity.slice(start, end) })
    } else if (types[c] === VTK_TETRA || types[c] === VTK_QUADRATIC_TETRA) {
      tets.push({ a: connectivity[start], b: connectivity[start + 1], c: connectivity[start + 2], d: connectivity[start + 3], id: ids[c] ?? 0, all: connectivity.slice(start, end) })
    } else if (types[c] === VTK_LINE || types[c] === VTK_QUADRATIC_EDGE) {
      lines.push({ a: connectivity[start], b: connectivity[start + 1], id: ids[c] ?? 0, all: connectivity.slice(start, end) })
    } else if (types[c] === VTK_QUAD || types[c] === VTK_QUADRATIC_QUAD || types[c] === VTK_BIQUADRATIC_QUAD) {
      const all = connectivity.slice(start, end)
      const q = [connectivity[start], connectivity[start + 1], connectivity[start + 2], connectivity[start + 3]]
      tris.push({ a: q[0], b: q[1], c: q[2], id: ids[c] ?? 0, all })
      tris.push({ a: q[0], b: q[2], c: q[3], id: ids[c] ?? 0, all })
    } else if (types[c] === VTK_HEXAHEDRON || types[c] === VTK_QUADRATIC_HEXAHEDRON || types[c] === VTK_TRIQUADRATIC_HEXAHEDRON) {
      const all = connectivity.slice(start, end)
      const h = Array.from({ length: 8 }, (_, k) => connectivity[start + k])
      for (const [a, b, cc, d] of HEX_TETS) tets.push({ a: h[a], b: h[b], c: h[cc], d: h[d], id: ids[c] ?? 0, all })
    }
    start = end
  }
  let tmin = Infinity
  let tmax = -Infinity
  let sum = 0
  let imax = 0
  if (temperature) {
    for (let i = 0; i < n; i++) {
      const t = temperature[i]
      if (t < tmin) tmin = t
      if (t > tmax) {
        tmax = t
        imax = i
      }
      sum += t
    }
  } else {
    tmin = NaN
    tmax = NaN
    sum = NaN
  }
  const zTop = thicknessMm
  return { n, x, y, z, temperature, velocity, fields, tris, tets, lines, tmin, tmax, tmean: sum / n, imax, zTop }
}

/* ---------------- phase 4′′: any field, per body or boundary ---------------- */

/** The value of a field at node i: the component asked for, or the magnitude of a vector when comp is 'mag'. */
export function fieldValue(field, i, comp = 'mag') {
  if (field.comps === 1) return field.data[i]
  if (comp === 'mag') {
    let s = 0
    for (let k = 0; k < field.comps; k++) s += field.data[field.comps * i + k] ** 2
    return Math.sqrt(s)
  }
  return field.data[field.comps * i + comp]
}

/** A flat per-node array of one field (its magnitude, or one component), for colouring and statistics. */
export function fieldArray(mesh, name, comp = 'mag') {
  const f = mesh.fields.get(name)
  if (!f) return null
  const out = new Float64Array(mesh.n)
  for (let i = 0; i < mesh.n; i++) out[i] = fieldValue(f, i, comp)
  return out
}

/** The nodes that belong to one body id (its tetrahedra, triangles or lines), or to every cell when id is null. */
export function bodyNodes(mesh, id) {
  const seen = new Set()
  const take = (cells) => {
    for (const c of cells) {
      if (id !== null && c.id !== id) continue
      for (const n of c.all) seen.add(n)
    }
  }
  take(mesh.tets)
  if (!mesh.tets.length || id === null) take(mesh.tris)
  if (!mesh.tets.length && !mesh.tris.length) take(mesh.lines)
  return seen
}

/** Extremes, mean and where the extremes sit for one field over the nodes of one body (or all nodes with id null). */
export function fieldStats(mesh, name, id = null, comp = 'mag') {
  const f = mesh.fields.get(name)
  if (!f) return null
  const nodes = id === null ? null : bodyNodes(mesh, id)
  let min = Infinity
  let max = -Infinity
  let imin = -1
  let imax = -1
  let sum = 0
  let count = 0
  const visit = (i) => {
    const v = fieldValue(f, i, comp)
    if (!Number.isFinite(v)) return
    if (v < min) {
      min = v
      imin = i
    }
    if (v > max) {
      max = v
      imax = i
    }
    sum += v
    count++
  }
  if (nodes) for (const i of nodes) visit(i)
  else for (let i = 0; i < mesh.n; i++) visit(i)
  if (!count) return null
  return { min, max, mean: sum / count, imin, imax, nodes: count }
}

/** The same over the nodes of every surface triangle (or line) with one geometry id. */
export function boundaryFieldStats(mesh, id, name, comp = 'mag') {
  const f = mesh.fields.get(name)
  if (!f) return null
  const seen = new Set()
  for (const t of mesh.tris) if (t.id === id) for (const i of t.all) seen.add(i)
  for (const l of mesh.lines) if (l.id === id) for (const i of l.all) seen.add(i)
  if (!seen.size) return null
  let min = Infinity
  let max = -Infinity
  let sum = 0
  for (const i of seen) {
    const v = fieldValue(f, i, comp)
    if (v < min) min = v
    if (v > max) max = v
    sum += v
  }
  return { min, max, mean: sum / seen.size, nodes: seen.size }
}

/** The coordinates of node i in mm, rounded for a report. */
export function nodeXyz(mesh, i) {
  return i >= 0 ? [Number(mesh.x[i].toFixed(2)), Number(mesh.y[i].toFixed(2)), Number(mesh.z[i].toFixed(2))] : null
}

/* ---------------- phase 4′: faces, parents, gradients ---------------- */

function faceKey(a, b, c) {
  const s = [a, b, c].sort((p, q) => p - q)
  return `${s[0]},${s[1]},${s[2]}`
}

/**
 * Which tetrahedra each surface triangle belongs to: one parent on the outer
 * skin, two on a face between bodies. Built once per mesh and cached on it.
 */
export function faceParents(mesh) {
  if (mesh._parents) return mesh._parents
  const byFace = new Map()
  mesh.tets.forEach((t, k) => {
    for (const key of [faceKey(t.a, t.b, t.c), faceKey(t.a, t.b, t.d), faceKey(t.a, t.c, t.d), faceKey(t.b, t.c, t.d)]) {
      let list = byFace.get(key)
      if (!list) byFace.set(key, (list = []))
      list.push(k)
    }
  })
  const parents = mesh.tris.map((t) => byFace.get(faceKey(t.a, t.b, t.c)) ?? [])
  mesh._parents = parents
  return parents
}

/** The body ids on either side of each surface triangle (one or two). */
export function triangleBodies(mesh) {
  return faceParents(mesh).map((ps) => ps.map((k) => mesh.tets[k].id))
}

/** Speed statistics over one fluid body: the maximum, the volume-weighted mean, and where the maximum is. */
export function fluidStats(mesh, id) {
  if (!mesh.velocity) return null
  let vmax = 0
  let imax = -1
  let vol = 0
  let vVol = 0
  const seen = new Set()
  for (const t of mesh.tets) {
    if (t.id !== id) continue
    const ax = mesh.x[t.b] - mesh.x[t.a]
    const ay = mesh.y[t.b] - mesh.y[t.a]
    const az = mesh.z[t.b] - mesh.z[t.a]
    const bx = mesh.x[t.c] - mesh.x[t.a]
    const by = mesh.y[t.c] - mesh.y[t.a]
    const bz = mesh.z[t.c] - mesh.z[t.a]
    const cx = mesh.x[t.d] - mesh.x[t.a]
    const cy = mesh.y[t.d] - mesh.y[t.a]
    const cz = mesh.z[t.d] - mesh.z[t.a]
    const v = Math.abs(ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
    let s4 = 0
    for (const i of [t.a, t.b, t.c, t.d]) {
      const s = Math.hypot(mesh.velocity[3 * i], mesh.velocity[3 * i + 1], mesh.velocity[3 * i + 2])
      s4 += s / 4
      if (!seen.has(i)) {
        seen.add(i)
        if (s > vmax) {
          vmax = s
          imax = i
        }
      }
    }
    vol += v
    vVol += v * s4
  }
  if (!seen.size) return null
  return { speed_max: vmax, speed_mean: vol > 0 ? vVol / vol : 0, imax }
}

/** Extremes, mean and volume over the tetrahedra of one body id (phase 4′); null when the body has no cells. */
export function bodyStats(mesh, id) {
  const seen = new Set()
  let tmin = Infinity
  let tmax = -Infinity
  let imax = -1
  let sum = 0
  let volume = 0
  let tVol = 0
  for (const t of mesh.tets) {
    if (t.id !== id) continue
    const ax = mesh.x[t.b] - mesh.x[t.a]
    const ay = mesh.y[t.b] - mesh.y[t.a]
    const az = mesh.z[t.b] - mesh.z[t.a]
    const bx = mesh.x[t.c] - mesh.x[t.a]
    const by = mesh.y[t.c] - mesh.y[t.a]
    const bz = mesh.z[t.c] - mesh.z[t.a]
    const cx = mesh.x[t.d] - mesh.x[t.a]
    const cy = mesh.y[t.d] - mesh.y[t.a]
    const cz = mesh.z[t.d] - mesh.z[t.a]
    const v = Math.abs(ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
    volume += v
    tVol += (v * (mesh.temperature[t.a] + mesh.temperature[t.b] + mesh.temperature[t.c] + mesh.temperature[t.d])) / 4
    for (const i of [t.a, t.b, t.c, t.d]) {
      if (seen.has(i)) continue
      seen.add(i)
      const tv = mesh.temperature[i]
      if (tv < tmin) tmin = tv
      if (tv > tmax) {
        tmax = tv
        imax = i
      }
      sum += tv
    }
  }
  if (!seen.size) return null
  return { t_min: tmin, t_max: tmax, t_mean: sum / seen.size, t_mean_volume: volume > 0 ? tVol / volume : NaN, imax, nodes: seen.size, volume_mm3: volume, cells: mesh.tets.filter((t) => t.id === id).length }
}

/** Extremes and mean over the nodes of every surface triangle with one geometry id. */
export function boundaryStats(mesh, id) {
  const seen = new Set()
  let tmin = Infinity
  let tmax = -Infinity
  let sum = 0
  for (const t of mesh.tris) {
    if (t.id !== id) continue
    for (const i of [t.a, t.b, t.c]) {
      if (seen.has(i)) continue
      seen.add(i)
      const v = mesh.temperature[i]
      if (v < tmin) tmin = v
      if (v > tmax) tmax = v
      sum += v
    }
  }
  if (!seen.size) return null
  return { t_min: tmin, t_max: tmax, t_mean: sum / seen.size, nodes: seen.size }
}

/** The triangles lying on one face (all three corners at z ≈ zFace). */
function faceTriangles(mesh, zFace, tol = 1e-3) {
  const out = []
  for (const t of mesh.tris) {
    if (Math.abs(mesh.z[t.a] - zFace) < tol && Math.abs(mesh.z[t.b] - zFace) < tol && Math.abs(mesh.z[t.c] - zFace) < tol) out.push(t)
  }
  return out
}

/**
 * Rasterise one face: `cell` mm per pixel over the board's bounding box,
 * barycentric interpolation inside the face triangles, null outside the board.
 */
export function rasterFace(mesh, side, bbox, cell) {
  const zFace = side === 'top' ? mesh.zTop : 0
  const tris = faceTriangles(mesh, zFace)
  const nx = Math.max(1, Math.ceil(bbox[0] / cell))
  const ny = Math.max(1, Math.ceil(bbox[1] / cell))
  // Bucket triangles by the raster cells their bounding boxes cover.
  const buckets = new Map()
  for (const t of tris) {
    const xs = [mesh.x[t.a], mesh.x[t.b], mesh.x[t.c]]
    const ys = [mesh.y[t.a], mesh.y[t.b], mesh.y[t.c]]
    const i0 = Math.max(0, Math.floor(Math.min(...xs) / cell))
    const i1 = Math.min(nx - 1, Math.floor(Math.max(...xs) / cell))
    const j0 = Math.max(0, Math.floor(Math.min(...ys) / cell))
    const j1 = Math.min(ny - 1, Math.floor(Math.max(...ys) / cell))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * nx + i
        let b = buckets.get(k)
        if (!b) buckets.set(k, (b = []))
        b.push(t)
      }
  }
  const values = new Array(nx * ny).fill(null)
  let min = Infinity
  let max = -Infinity
  for (let j = 0; j < ny; j++) {
    const py = (j + 0.5) * cell
    for (let i = 0; i < nx; i++) {
      const px = (i + 0.5) * cell
      const b = buckets.get(j * nx + i)
      if (!b) continue
      for (const t of b) {
        const x1 = mesh.x[t.a]
        const y1 = mesh.y[t.a]
        const x2 = mesh.x[t.b]
        const y2 = mesh.y[t.b]
        const x3 = mesh.x[t.c]
        const y3 = mesh.y[t.c]
        const det = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3)
        if (Math.abs(det) < 1e-12) continue
        const l1 = ((y2 - y3) * (px - x3) + (x3 - x2) * (py - y3)) / det
        const l2 = ((y3 - y1) * (px - x3) + (x1 - x3) * (py - y3)) / det
        const l3 = 1 - l1 - l2
        const eps = -1e-6
        if (l1 < eps || l2 < eps || l3 < eps) continue
        const v = l1 * mesh.temperature[t.a] + l2 * mesh.temperature[t.b] + l3 * mesh.temperature[t.c]
        values[j * nx + i] = Number(v.toFixed(3))
        if (v < min) min = v
        if (v > max) max = v
        break
      }
    }
  }
  if (!Number.isFinite(min)) {
    min = 0
    max = 0
  }
  return { nx, ny, x0: 0, y0: 0, cell, values, min: Number(min.toFixed(3)), max: Number(max.toFixed(3)) }
}

/**
 * Local maxima of the temperature on one face: nodes warmer than every
 * neighbour on that face, at least `minSeparation` mm apart, warmest first.
 */
export function faceHotspots(mesh, side, count = 5, minSeparation = 6) {
  const zFace = side === 'top' ? mesh.zTop : 0
  const tris = faceTriangles(mesh, zFace)
  const neighbours = new Map()
  const link = (a, b) => {
    let s = neighbours.get(a)
    if (!s) neighbours.set(a, (s = new Set()))
    s.add(b)
  }
  for (const t of tris) {
    link(t.a, t.b)
    link(t.a, t.c)
    link(t.b, t.a)
    link(t.b, t.c)
    link(t.c, t.a)
    link(t.c, t.b)
  }
  const peaks = []
  for (const [i, ns] of neighbours) {
    const ti = mesh.temperature[i]
    let top = true
    for (const j of ns)
      if (mesh.temperature[j] > ti) {
        top = false
        break
      }
    if (top) peaks.push(i)
  }
  peaks.sort((a, b) => mesh.temperature[b] - mesh.temperature[a])
  const out = []
  for (const i of peaks) {
    const px = mesh.x[i]
    const py = mesh.y[i]
    if (out.some((o) => Math.hypot(o.x - px, o.y - py) < minSeparation)) continue
    out.push({ x: Number(px.toFixed(2)), y: Number(py.toFixed(2)), side, t: Number(mesh.temperature[i].toFixed(3)) })
    if (out.length >= count) break
  }
  return out
}
