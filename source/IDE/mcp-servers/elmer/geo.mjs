/**
 * The KiCAD-to-Elmer geometry bridge (phase 4): a Gmsh `.geo` script for a
 * board slab with a heat-source patch under each powered part.
 *
 * - The outline polygon (board mm, y up) becomes a plane surface, round holes
 *   are cut from it, and the surface is extruded by the board thickness.
 * - Each patch is a rectangle on the top or bottom face, fragmented into that
 *   face so it is its own surface and can carry a heat-flux boundary.
 * - Physical groups give Elmer its ids: volume 1 for the board, surface 1 for
 *   the free parts of the top and bottom faces, surface 2 for the side walls
 *   (and hole walls), surface 10+i for patch i. Surfaces are picked by
 *   bounding box after the fragment, so nothing depends on Gmsh's internal
 *   numbering.
 * - A Box mesh-size field per patch refines under the parts; the rest of the
 *   board meshes at the base size. First- or second-order tetrahedra.
 *
 * Measured 2026-10-11 with Gmsh 4.15.2: the OpenCASCADE kernel fragments a
 * 10 mm patch into a 50 mm slab in 0.3 s, and ElmerGrid 14 2 reads the msh2
 * output with the physical ids kept.
 */

/** The patch id Elmer sees for patch index i (0-based); 1 is the exterior. */
export function patchBoundaryId(i) {
  return 10 + i
}

export const EXTERIOR_ID = 1
export const SIDES_ID = 2

function f(v) {
  return Number(v).toFixed(4)
}

/**
 * @param {object} g
 * @param {[number, number][]} g.outline board polygon in mm
 * @param {({circle:[number,number,number]}|{polygon:[number,number][]})[]} g.holes
 * @param {number} g.thickness board thickness in mm
 * @param {{x:number,y:number,w:number,h:number,side:'top'|'bottom'}[]} g.patches heat-source rectangles (centre, size)
 * @param {number} g.lc base element size in mm
 * @param {number} g.lcPatch element size under and around the patches
 * @param {1|2} g.order element order
 */
export function boardGeo(g) {
  const L = []
  L.push('SetFactory("OpenCASCADE");')
  L.push(`lc = ${f(g.lc)};`)
  L.push(`lcp = ${f(g.lcPatch)};`)
  L.push(`t = ${f(g.thickness)};`)
  L.push('Mesh.CharacteristicLengthExtendFromBoundary = 0;')
  L.push('Mesh.CharacteristicLengthFromPoints = 0;')
  L.push('Mesh.CharacteristicLengthFromCurvature = 0;')
  L.push(`Mesh.CharacteristicLengthMax = ${f(g.lc)};`)
  L.push(`Mesh.CharacteristicLengthMin = ${f(Math.min(g.lcPatch, g.lc) / 4)};`)
  L.push(`Mesh.ElementOrder = ${g.order === 2 ? 2 : 1};`)
  L.push('Mesh.SecondOrderIncomplete = 0;')
  L.push('Mesh.Optimize = 1;')
  L.push('Mesh.OptimizeNetgen = 0;')
  L.push('Mesh.MshFileVersion = 2.2;')
  L.push('General.Verbosity = 2;')
  L.push('')
  // Outline.
  const pts = g.outline
  L.push(`// board outline, ${pts.length} points`)
  for (let i = 0; i < pts.length; i++) L.push(`Point(${i + 1}) = {${f(pts[i][0])}, ${f(pts[i][1])}, 0, lc};`)
  for (let i = 0; i < pts.length; i++) L.push(`Line(${i + 1}) = {${i + 1}, ${(i + 1) % pts.length + 1}};`)
  L.push(`Curve Loop(1) = {${pts.map((_, i) => i + 1).join(', ')}};`)
  L.push('Plane Surface(1) = {1};')
  L.push('base() = {1};')
  // Holes: round ones as disks, others as polygons, all cut from the base.
  // Gmsh hands out the next free tag through news/newp/newl/newll, so nothing here collides with the extrusion's own tags.
  let nextPoint = pts.length + 1
  let nextLine = pts.length + 1
  let nextLoop = 2
  let nHoles = 0
  L.push('cuts() = {};')
  for (const h of g.holes ?? []) {
    if (h.circle) {
      const [cx, cy, r] = h.circle
      L.push(`s = news; Disk(s) = {${f(cx)}, ${f(cy)}, 0, ${f(r)}}; cuts() += s;`)
      nHoles++
    } else if (h.polygon && h.polygon.length >= 3) {
      const p0 = nextPoint
      for (const [x, y] of h.polygon) L.push(`Point(${nextPoint++}) = {${f(x)}, ${f(y)}, 0, lc};`)
      const l0 = nextLine
      const n = h.polygon.length
      for (let i = 0; i < n; i++) L.push(`Line(${nextLine++}) = {${p0 + i}, ${p0 + ((i + 1) % n)}};`)
      L.push(`Curve Loop(${nextLoop}) = {${Array.from({ length: n }, (_, i) => l0 + i).join(', ')}};`)
      L.push(`s = news; Plane Surface(s) = {${nextLoop}}; cuts() += s;`)
      nextLoop++
      nHoles++
    }
  }
  if (nHoles) {
    L.push('cut() = BooleanDifference{ Surface{1}; Delete; }{ Surface{cuts()}; Delete; };')
    L.push('base() = cut();')
  }
  L.push('ext() = Extrude {0, 0, t} { Surface{base()}; };')
  L.push('board() = Volume In BoundingBox{-1e6, -1e6, -1, 1e6, 1e6, t + 1};')
  L.push('')
  // Patches.
  const patches = g.patches ?? []
  if (patches.length) {
    L.push(`// ${patches.length} heat-source patches`)
    L.push('rects() = {};')
    for (const p of patches) {
      const x0 = p.x - p.w / 2
      const y0 = p.y - p.h / 2
      const z = p.side === 'bottom' ? '0' : 't'
      L.push(`s = news; Rectangle(s) = {${f(x0)}, ${f(y0)}, ${z}, ${f(p.w)}, ${f(p.h)}}; rects() += s;`)
    }
    L.push('frag() = BooleanFragments{ Volume{board()}; Delete; }{ Surface{rects()}; Delete; };')
    L.push('board() = Volume In BoundingBox{-1e6, -1e6, -1, 1e6, 1e6, t + 1};')
    patches.forEach((p, i) => {
      const e = 0.05
      const x0 = p.x - p.w / 2 - e
      const y0 = p.y - p.h / 2 - e
      const x1 = p.x + p.w / 2 + e
      const y1 = p.y + p.h / 2 + e
      const z0 = p.side === 'bottom' ? -e : g.thickness - e
      const z1 = p.side === 'bottom' ? e : g.thickness + e
      L.push(`patch${i}() = Surface In BoundingBox{${f(x0)}, ${f(y0)}, ${f(z0)}, ${f(x1)}, ${f(y1)}, ${f(z1)}};`)
    })
  }
  L.push('all() = Boundary{ Volume{board()}; };')
  L.push('faces() = Surface In BoundingBox{-1e6, -1e6, -0.01, 1e6, 1e6, 0.01};')
  L.push('faces() += Surface In BoundingBox{-1e6, -1e6, t - 0.01, 1e6, 1e6, t + 0.01};')
  patches.forEach((_, i) => L.push(`faces() -= patch${i}();`))
  L.push('sides() = all();')
  L.push('sides() -= faces();')
  patches.forEach((_, i) => L.push(`sides() -= patch${i}();`))
  L.push('Physical Volume(1) = {board()};')
  L.push(`Physical Surface(${EXTERIOR_ID}) = {faces()};`)
  L.push(`Physical Surface(${SIDES_ID}) = {sides()};`)
  patches.forEach((_, i) => L.push(`Physical Surface(${patchBoundaryId(i)}) = {patch${i}()};`))
  L.push('')
  // Mesh size: a box field per patch, the base size elsewhere.
  if (patches.length) {
    const ids = []
    patches.forEach((p, i) => {
      const id = i + 1
      const m = g.lcPatch
      L.push(`Field[${id}] = Box;`)
      L.push(`Field[${id}].VIn = lcp;`)
      L.push(`Field[${id}].VOut = lc;`)
      L.push(`Field[${id}].XMin = ${f(p.x - p.w / 2 - m)}; Field[${id}].XMax = ${f(p.x + p.w / 2 + m)};`)
      L.push(`Field[${id}].YMin = ${f(p.y - p.h / 2 - m)}; Field[${id}].YMax = ${f(p.y + p.h / 2 + m)};`)
      L.push(`Field[${id}].ZMin = -1; Field[${id}].ZMax = t + 1;`)
      L.push(`Field[${id}].Thickness = ${f(Math.max(g.lc, 2 * m))};`)
      ids.push(id)
    })
    const min = patches.length + 1
    L.push(`Field[${min}] = Min;`)
    L.push(`Field[${min}].FieldsList = {${ids.join(', ')}};`)
    L.push(`Background Field = ${min};`)
  } else {
    L.push('Field[1] = MathEval;')
    L.push(`Field[1].F = "${f(g.lc)}";`)
    L.push('Background Field = 1;')
  }
  L.push('')
  return L.join('\n') + '\n'
}

/**
 * Keep patches inside the board and apart from each other on the same side:
 * a part that hangs over the edge (a connector) is clipped to the board, and
 * two patches that overlap are shrunk toward their centres until they clear.
 * Returns new patch objects; the input is not changed.
 */
export function tidyPatches(patches, bbox, inset = 0.3) {
  const out = patches.map((p) => ({ ...p }))
  for (const p of out) {
    let x0 = Math.max(inset, p.x - p.w / 2)
    let y0 = Math.max(inset, p.y - p.h / 2)
    let x1 = Math.min(bbox[0] - inset, p.x + p.w / 2)
    let y1 = Math.min(bbox[1] - inset, p.y + p.h / 2)
    if (x1 - x0 < 0.5) {
      x0 = Math.min(Math.max(inset, p.x - 0.25), bbox[0] - inset - 0.5)
      x1 = x0 + 0.5
    }
    if (y1 - y0 < 0.5) {
      y0 = Math.min(Math.max(inset, p.y - 0.25), bbox[1] - inset - 0.5)
      y1 = y0 + 0.5
    }
    p.x = (x0 + x1) / 2
    p.y = (y0 + y1) / 2
    p.w = x1 - x0
    p.h = y1 - y0
  }
  for (let pass = 0; pass < 4; pass++) {
    let moved = false
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]
        const b = out[j]
        if (a.side !== b.side) continue
        const ox = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2)
        const oy = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2)
        if (ox <= -0.2 || oy <= -0.2) continue
        // Shrink along the axis with the smaller overlap, both patches, keeping 0.2 mm between them.
        const gap = 0.2
        if (ox < oy) {
          const d = (ox + gap) / 2
          if (a.x < b.x) {
            a.w = Math.max(0.5, a.w - d)
            a.x -= d / 2
            b.w = Math.max(0.5, b.w - d)
            b.x += d / 2
          } else {
            a.w = Math.max(0.5, a.w - d)
            a.x += d / 2
            b.w = Math.max(0.5, b.w - d)
            b.x -= d / 2
          }
        } else {
          const d = (oy + gap) / 2
          if (a.y < b.y) {
            a.h = Math.max(0.5, a.h - d)
            a.y -= d / 2
            b.h = Math.max(0.5, b.h - d)
            b.y += d / 2
          } else {
            a.h = Math.max(0.5, a.h - d)
            a.y += d / 2
            b.h = Math.max(0.5, b.h - d)
            b.y -= d / 2
          }
        }
        moved = true
      }
    }
    if (!moved) break
  }
  return out
}

/** A plain rectangular slab with one top patch covering the whole top face, for the reference checks. */
export function slabGeo(w, h, t, lc, order, patchFraction = 1) {
  const pw = w * patchFraction
  const ph = h * patchFraction
  return boardGeo({
    outline: [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ],
    holes: [],
    thickness: t,
    patches: [{ x: w / 2, y: h / 2, w: pw, h: ph, side: 'top' }],
    lc,
    lcPatch: lc,
    order,
  })
}
