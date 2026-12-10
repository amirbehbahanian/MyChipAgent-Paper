/**
 * The general-geometry bridge (phase 4′): a Gmsh `.geo` script for a set of
 * solid bodies solved together: STEP or BREP files, boxes, spheres, and a
 * board slab from its outline; and, when the person asked for the air to be
 * modelled, one fluid region cut around them.
 *
 * - Every body is imported or built, then all of them are fragmented into
 *   one conformal set, so bodies that touch share faces and heat crosses
 *   between them.
 * - After the fragment each solid claims the volumes inside its own bounding
 *   box (taken before the fragment), smallest box first, so a part inside an
 *   enclosure is claimed before the enclosure claims the rest. Physical
 *   volume i+1 is body i. The fluid, when there is one, is every volume no
 *   solid claimed, and is the last body.
 * - Surfaces: the solid skin (physical 1) is the combined boundary of all
 *   volumes minus the fluid's exposed faces; inside a named enclosure with
 *   no fluid in it, the cavity's surfaces are physical 2; the faces where
 *   the fluid touches a solid are physical 3 (no-slip walls); named faces
 *   are picked by a bounding box and get physical 10+j, a fluid-kind face
 *   keeping only fluid surfaces and a solid-kind face only solid surfaces.
 * - A box mesh-size field per body gives each its own element size; with a
 *   fluid, each solid's field reaches a margin into the fluid so the layer
 *   next to the walls is resolved.
 */

/** Elmer's body id for body index i (0-based) in a solid run. */
export function solidBodyId(i) {
  return i + 1
}

/** The boundary id of the outer surfaces (everything not claimed by a named face or the inside of an enclosure). */
export const SOLID_OUTER_ID = 1
/** The boundary id of the surfaces inside a closed enclosure body (the cavity walls and the bodies in it). */
export const SOLID_INSIDE_ID = 2
/** The boundary id of the faces where the fluid touches a solid (no-slip walls, heat continuous). */
export const FLUID_WALL_ID = 3
/** The boundary id of named face j (0-based). */
export function solidFaceId(j) {
  return 10 + j
}

/** Face kinds that live on the fluid's exposed surfaces; every other kind lives on a solid's surface. */
export const FLUID_FACE_KINDS = new Set(['inlet', 'outlet', 'open', 'far', 'slip', 'wall', 'pressure_inlet', 'piston'])
/** The boundary id of the fluid walls that belong to solid body i (phase 4′′b, `wallsPerBody`): the forces per body. */
export function wallIdForBody(i) {
  return 200 + i
}

function f(v) {
  return Number(v).toFixed(4)
}

/**
 * @param {object} g
 * @param {Array<object>} g.bodies each {kind:'file'|'box'|'sphere'|'polygon', ...} with an optional mesh_mm and bboxVolume (for the claim order)
 * @param {Array<{box:number[], kind:string}>} g.faces named faces by bounding box [x0,y0,z0,x1,y1,z1]
 * @param {number|null} g.enclosureIndex the body that is a closed enclosure, or null
 * @param {number[]|null} g.insideIndices with an enclosure and no fluid in it: the bodies whose surfaces are inside it
 * @param {null|{box:number[], mesh_mm:number, margin_mm:number}} g.fluid the fluid region (a box, cut around every solid), or null
 * @param {number} g.lc base element size in mm
 * @param {1|2} g.order
 */
export function solidGeo(g) {
  const L = []
  const hasEnclosure = g.enclosureIndex !== null && g.enclosureIndex !== undefined
  const fluid = g.fluid ?? null
  const nSolid = g.bodies.length
  const fluidIndex = fluid ? nSolid : null
  const lumpedInside = hasEnclosure && !fluid?.insideEnclosure
  L.push('SetFactory("OpenCASCADE");')
  L.push('Geometry.OCCTargetUnit = "MM";')
  L.push(`lc = ${f(g.lc)};`)
  L.push('Mesh.CharacteristicLengthExtendFromBoundary = 0;')
  L.push('Mesh.CharacteristicLengthFromPoints = 0;')
  L.push('Mesh.CharacteristicLengthFromCurvature = 0;')
  L.push(`Mesh.CharacteristicLengthMax = ${f(g.lc)};`)
  const smallest = Math.min(g.lc, ...g.bodies.map((b) => (b.mesh_mm > 0 ? b.mesh_mm : g.lc)), fluid?.mesh_mm > 0 ? fluid.mesh_mm : g.lc)
  L.push(`Mesh.CharacteristicLengthMin = ${f(smallest / 4)};`)
  L.push(`Mesh.ElementOrder = ${g.order === 2 ? 2 : 1};`)
  L.push('Mesh.SecondOrderIncomplete = 0;')
  // Straight-sided second-order elements (the mid-edge nodes at the edge midpoints, not on the curved surface):
  // Elmer's mesh-to-mesh mapping (the thermal field onto a structural mesh, phase 4′′) locates points in
  // straight-sided elements only; curved ones left a third of the enclosure's nodes with garbage (measured 2026-10-12).
  if (g.straightEdges) L.push('Mesh.SecondOrderLinear = 1;')
  L.push('Mesh.Optimize = 1;')
  L.push('Mesh.OptimizeNetgen = 0;')
  L.push('Mesh.MshFileVersion = 2.2;')
  L.push('General.Verbosity = 2;')
  L.push('')
  // 1. Each solid body, with its bounding box taken before the fragment.
  g.bodies.forEach((b, i) => {
    L.push(`// body ${i}: ${b.kind}`)
    if (b.kind === 'file') {
      L.push(`b${i}() = ShapeFromFile("${String(b.file).replace(/\\/g, '/')}");`)
      const off = Array.isArray(b.offset) ? b.offset : [0, 0, 0]
      if (off.some((v) => v !== 0)) L.push(`Translate {${f(off[0])}, ${f(off[1])}, ${f(off[2])}} { Volume{b${i}()}; }`)
    } else if (b.kind === 'box') {
      const [x, y, z] = b.origin
      const [dx, dy, dz] = b.size
      L.push(`t = newv; Box(t) = {${f(x)}, ${f(y)}, ${f(z)}, ${f(dx)}, ${f(dy)}, ${f(dz)}}; b${i}() = {t};`)
    } else if (b.kind === 'sphere') {
      const [x, y, z] = b.centre
      L.push(`t = newv; Sphere(t) = {${f(x)}, ${f(y)}, ${f(z)}, ${f(b.radius)}}; b${i}() = {t};`)
    } else if (b.kind === 'polygon') {
      const pts = b.outline
      const z0 = b.z0 ?? 0
      L.push(`p${i}() = {};`)
      for (const [x, y] of pts) L.push(`p = newp; Point(p) = {${f(x)}, ${f(y)}, ${f(z0)}, lc}; p${i}() += p;`)
      L.push(`l${i}() = {};`)
      for (let k = 0; k < pts.length; k++) L.push(`l = newl; Line(l) = {p${i}(${k}), p${i}(${(k + 1) % pts.length})}; l${i}() += l;`)
      L.push(`cl = newll; Curve Loop(cl) = {l${i}()};`)
      L.push(`s = news; Plane Surface(s) = {cl}; base${i}() = {s};`)
      const circles = (b.holes ?? []).filter((h) => h.circle)
      if (circles.length) {
        L.push(`cuts${i}() = {};`)
        for (const h of circles) {
          const [cx, cy, r] = h.circle
          L.push(`s = news; Disk(s) = {${f(cx)}, ${f(cy)}, ${f(z0)}, ${f(r)}}; cuts${i}() += s;`)
        }
        L.push(`cut${i}() = BooleanDifference{ Surface{base${i}()}; Delete; }{ Surface{cuts${i}()}; Delete; };`)
        L.push(`base${i}() = cut${i}();`)
      }
      L.push(`e${i}() = Extrude {0, 0, ${f(b.thickness)}} { Surface{base${i}()}; };`)
      L.push(`b${i}() = Volume In BoundingBox{-1e9, -1e9, ${f(z0 - 1e-3)}, 1e9, 1e9, ${f(z0 + b.thickness + 1e-3)}};`)
      for (let k = 0; k < i; k++) L.push(`b${i}() -= b${k}();`)
    }
    L.push(`bb${i}() = BoundingBox Volume{b${i}()};`)
    if (fluid) {
      // With a fluid, a solid is claimed by its mass as well as its box (the fragment never changes a solid's volume,
      // only the fluid's): a hollow body's box holds the fluid in its cavity too (measured 2026-10-12).
      L.push(`mb${i}() = {};`)
      L.push(`For k In {0:#b${i}()-1}`)
      L.push(`  mb${i}() += Mass Volume{b${i}(k)};`)
      L.push('EndFor')
    }
    L.push('')
  })
  // 1b. The fluid: its box with every solid cut out of it (the solids stay).
  if (fluid) {
    const [x0, y0, z0, x1, y1, z1] = fluid.box
    L.push('// the fluid region, cut around the solids')
    L.push(`t = newv; Box(t) = {${f(x0)}, ${f(y0)}, ${f(z0)}, ${f(x1 - x0)}, ${f(y1 - y0)}, ${f(z1 - z0)}}; fl() = {t};`)
    if (nSolid) L.push(`fl() = BooleanDifference{ Volume{fl()}; Delete; }{ Volume{${g.bodies.map((_, i) => `b${i}()`).join(', ')}}; };`)
    L.push('')
  }
  // 2. One conformal set. Bodies in `separate` (phase 4′′: the two sides of a contact) stay out of the fragment,
  // so where they touch each keeps its own face and the solver's contact condition joins them.
  const separate = g.separate instanceof Set ? g.separate : new Set(g.separate ?? [])
  const fragged = g.bodies.map((_, i) => i).filter((i) => !separate.has(i))
  const all = [...fragged.map((i) => `b${i}()`), ...(fluid ? ['fl()'] : [])].join(', ')
  if (fragged.length + (fluid ? 1 : 0) > 1) L.push(`frag() = BooleanFragments{ Volume{${all}}; Delete; }{};`)
  L.push('')
  // 3. Claim the volumes per solid, smallest bounding box first; the fluid takes what is left.
  const order = g.bodies
    .map((b, i) => ({ i, vol: b.bboxVolume ?? 0 }))
    .sort((a, b) => a.vol - b.vol)
    .map((o) => o.i)
  L.push('claimed() = {};')
  L.push('e = 1e-3;')
  for (const i of order) {
    if (separate.has(i)) {
      L.push(`v${i}() = b${i}();`)
    } else if (fluid) {
      L.push(`cand${i}() = Volume In BoundingBox{bb${i}(0) - e, bb${i}(1) - e, bb${i}(2) - e, bb${i}(3) + e, bb${i}(4) + e, bb${i}(5) + e};`)
      L.push(`cand${i}() -= claimed();`)
      L.push(`v${i}() = {};`)
      L.push(`For k In {0:#cand${i}()-1}`)
      L.push(`  m = Mass Volume{cand${i}(k)};`)
      L.push(`  For j In {0:#mb${i}()-1}`)
      L.push(`    If (Fabs(m - mb${i}(j)) < 0.002 * mb${i}(j) + 1e-6)`)
      L.push(`      v${i}() += cand${i}(k);`)
      L.push('    EndIf')
      L.push('  EndFor')
      L.push('EndFor')
    } else {
      L.push(`v${i}() = Volume In BoundingBox{bb${i}(0) - e, bb${i}(1) - e, bb${i}(2) - e, bb${i}(3) + e, bb${i}(4) + e, bb${i}(5) + e};`)
      L.push(`v${i}() -= claimed();`)
    }
    L.push(`claimed() += v${i}();`)
  }
  if (fluid) {
    L.push(`v${fluidIndex}() = Volume{:};`)
    L.push(`v${fluidIndex}() -= claimed();`)
    L.push(`claimed() += v${fluidIndex}();`)
  }
  L.push('')
  // 4. Boundaries.
  L.push('outer() = CombinedBoundary{ Volume{claimed()}; };')
  L.push('gb() = BoundingBox Volume{claimed()};')
  const fluidLike = g.fluidLike instanceof Set ? g.fluidLike : new Set(g.fluidLike ?? [])
  if (fluid) {
    // The fluid's faces: those not on the combined boundary touch a solid (walls); the rest are exposed (openings).
    L.push(`ff() = Boundary{ Volume{v${fluidIndex}()}; };`)
    // A body that is fluid too (phase 4′′b: a porous zone) is fluid for the boundaries: its outer faces are exposed
    // fluid faces the named faces may claim, and its faces against the fluid are internal, neither walls nor
    // openings. Measured 2026-10-12: left in the solid skin with no condition, the zone's side faces let the
    // inflow out at zero stress and the Darcy check lost its flow.
    // Added without duplicates: the faces the zone shares with the fluid are in ff() already, and a surface listed
    // twice survives one subtraction and lands in the walls.
    for (const i of fluidLike) {
      L.push(`pb${i}() = Boundary{ Volume{v${i}()}; };`)
      L.push(`pb${i}() -= ff();`)
      L.push(`ff() += pb${i}();`)
    }
    L.push('fwall() = ff();')
    L.push('fwall() -= outer();')
    for (const i of fluidLike) L.push(`fwall() -= Boundary{ Volume{v${i}()}; };`)
    L.push('fopen() = ff();')
    L.push('fopen() -= fwall();')
    for (const i of fluidLike) {
      L.push(`pint${i}() = Boundary{ Volume{v${i}()}; };`)
      L.push(`pint${i}() -= outer();`)
      L.push(`fopen() -= pint${i}();`)
    }
    L.push('skin() = outer();')
    L.push('skin() -= fopen();')
  } else {
    L.push('skin() = outer();')
    L.push('fopen() = {};')
    L.push('fwall() = {};')
  }
  if (lumpedInside) {
    // The enclosure's own surfaces and those of the bodies inside it, minus the faces on the enclosure's bounding-box planes, are the cavity.
    const ei = g.enclosureIndex
    const inner = [ei, ...(g.insideIndices ?? [])].map((i) => `v${i}()`).join(', ')
    L.push(`innerb() = CombinedBoundary{ Volume{${inner}}; };`)
    L.push('ext() = {};')
    L.push(`ext() += Surface In BoundingBox{bb${ei}(0) - e, bb${ei}(1) - e, bb${ei}(2) - e, bb${ei}(0) + e, bb${ei}(4) + e, bb${ei}(5) + e};`)
    L.push(`ext() += Surface In BoundingBox{bb${ei}(3) - e, bb${ei}(1) - e, bb${ei}(2) - e, bb${ei}(3) + e, bb${ei}(4) + e, bb${ei}(5) + e};`)
    L.push(`ext() += Surface In BoundingBox{bb${ei}(0) - e, bb${ei}(1) - e, bb${ei}(2) - e, bb${ei}(3) + e, bb${ei}(1) + e, bb${ei}(5) + e};`)
    L.push(`ext() += Surface In BoundingBox{bb${ei}(0) - e, bb${ei}(4) - e, bb${ei}(2) - e, bb${ei}(3) + e, bb${ei}(4) + e, bb${ei}(5) + e};`)
    L.push(`ext() += Surface In BoundingBox{bb${ei}(0) - e, bb${ei}(1) - e, bb${ei}(2) - e, bb${ei}(3) + e, bb${ei}(4) + e, bb${ei}(2) + e};`)
    L.push(`ext() += Surface In BoundingBox{bb${ei}(0) - e, bb${ei}(1) - e, bb${ei}(5) - e, bb${ei}(3) + e, bb${ei}(4) + e, bb${ei}(5) + e};`)
    L.push('inside() = innerb();')
    L.push('inside() -= ext();')
    L.push('inside() -= fwall();')
    L.push('inside() -= fopen();')
    L.push('skin() -= inside();')
  }
  const faces = g.faces ?? []
  faces.forEach((fc, j) => {
    if (fc.leftover) {
      // The exposed fluid faces no named face claimed (the pipeline appends this face last).
      L.push(`face${j}() = fopen();`)
    } else if (fc.contains && Number.isInteger(fc.body)) {
      // The surfaces of one body whose own bounding box holds the given box (phase 4′′: the side of a contact that is
      // larger than the touching region, such as the top of a plate a block stands on).
      const [x0, y0, z0, x1, y1, z1] = fc.box
      // The box is a thin slab around the touching region: shrink it by half its thinnest span (plus a hair), so a
      // planar face at the slab's mid-plane counts as holding it.
      const tol = Math.min(x1 - x0, y1 - y0, z1 - z0) / 2 + 1e-3
      L.push(`sb${j}() = Boundary{ Volume{v${fc.body}()}; };`)
      L.push(`face${j}() = {};`)
      L.push(`For k In {0:#sb${j}()-1}`)
      L.push(`  cb() = BoundingBox Surface{sb${j}(k)};`)
      L.push(`  If (cb(0) <= ${f(x0 + tol)} && cb(3) >= ${f(x1 - tol)} && cb(1) <= ${f(y0 + tol)} && cb(4) >= ${f(y1 - tol)} && cb(2) <= ${f(z0 + tol)} && cb(5) >= ${f(z1 - tol)})`)
      L.push(`    face${j}() += sb${j}(k);`)
      L.push('  EndIf')
      L.push('EndFor')
    } else {
      const [x0, y0, z0, x1, y1, z1] = fc.box
      L.push(`face${j}() = Surface In BoundingBox{${f(x0)}, ${f(y0)}, ${f(z0)}, ${f(x1)}, ${f(y1)}, ${f(z1)}};`)
      if (Number.isInteger(fc.body)) {
        // Only the surfaces of one body (phase 4′′: the two coincident faces of a contact pair sit in the same box).
        L.push(`bnd${j}() = Boundary{ Volume{v${fc.body}()}; };`)
        L.push(`drop${j}() = face${j}();`)
        L.push(`drop${j}() -= bnd${j}();`)
        L.push(`face${j}() -= drop${j}();`)
      }
    }
    if (FLUID_FACE_KINDS.has(fc.kind)) {
      // A fluid-kind face keeps only the fluid's exposed surfaces.
      L.push(`keep${j}() = face${j}();`)
      L.push(`keep${j}() -= fopen();`)
      L.push(`face${j}() -= keep${j}();`)
    } else if (fc.kind === 'anchor') {
      // An anchor (phase 4′′c: where a flexible body is held) keeps every surface of its body in the box, wetted or not: a
      // flap clamped at a wall is held on the face the fluid washes, and that face leaves the fluid walls below.
    } else {
      // A solid-kind face keeps only solid surfaces (never a fluid face).
      if (fluid) L.push(`face${j}() -= ff();`)
    }
    // A face claimed by an earlier named face is not claimed twice.
    for (let k = 0; k < j; k++) L.push(`face${j}() -= face${k}();`)
    L.push(`skin() -= face${j}();`)
    L.push(`fopen() -= face${j}();`)
    L.push(`fwall() -= face${j}();`)
    if (lumpedInside) L.push(`inside() -= face${j}();`)
  })
  // Every wall of the fluid, kept for the mesh-size field below before the list is split per body.
  if (fluid) {
    L.push('fwallall() = fwall();')
    faces.forEach((fc, j) => {
      if (fc.kind === 'wall') L.push(`fwallall() += face${j}();`)
    })
  }
  // The fluid walls split per solid body (phase 4′′b): the force the fluid puts on each body is summed over its own group.
  if (fluid && g.wallsPerBody) {
    g.bodies.forEach((_, i) => {
      if (fluidLike.has(i)) return
      L.push(`wb${i}() = Boundary{ Volume{v${i}()}; };`)
      L.push(`wall${i}() = fwall();`)
      L.push(`wdrop${i}() = wall${i}();`)
      L.push(`wdrop${i}() -= wb${i}();`)
      L.push(`wall${i}() -= wdrop${i}();`)
      L.push(`fwall() -= wall${i}();`)
    })
  }
  g.bodies.forEach((_, i) => L.push(`Physical Volume(${solidBodyId(i)}) = {v${i}()};`))
  if (fluid) L.push(`Physical Volume(${solidBodyId(fluidIndex)}) = {v${fluidIndex}()};`)
  L.push(`Physical Surface(${SOLID_OUTER_ID}) = {skin()};`)
  if (lumpedInside) L.push(`Physical Surface(${SOLID_INSIDE_ID}) = {inside()};`)
  if (fluid) L.push(`Physical Surface(${FLUID_WALL_ID}) = {fwall()};`)
  if (fluid && g.wallsPerBody) g.bodies.forEach((_, i) => !fluidLike.has(i) && L.push(`Physical Surface(${wallIdForBody(i)}) = {wall${i}()};`))
  faces.forEach((_, j) => L.push(`Physical Surface(${solidFaceId(j)}) = {face${j}()};`))
  L.push('')
  // 5. Mesh size per body. Without a fluid: a box field over each body's bounding box. With a fluid, a box would
  // fill a hollow body's cavity with fine fluid elements (measured 2026-10-12: 537k elements for the phase 6
  // board in its box), so each thin body's size is a distance field from its own surfaces in a tight band, and
  // the fluid's wall size is a distance field from every fluid-solid face reaching a margin into the fluid.
  const ids = []
  let next = 1
  if (!fluid) {
    g.bodies.forEach((b, i) => {
      const m = b.mesh_mm > 0 ? b.mesh_mm : g.lc
      if (!(m > 0) || m >= g.lc) return
      const id = next++
      L.push(`Field[${id}] = Box;`)
      L.push(`Field[${id}].VIn = ${f(m)};`)
      L.push(`Field[${id}].VOut = lc;`)
      L.push(`Field[${id}].XMin = bb${i}(0) - ${f(m)}; Field[${id}].XMax = bb${i}(3) + ${f(m)};`)
      L.push(`Field[${id}].YMin = bb${i}(1) - ${f(m)}; Field[${id}].YMax = bb${i}(4) + ${f(m)};`)
      L.push(`Field[${id}].ZMin = bb${i}(2) - ${f(m)}; Field[${id}].ZMax = bb${i}(5) + ${f(m)};`)
      L.push(`Field[${id}].Thickness = ${f(Math.max(g.lc, 2 * m))};`)
      ids.push(id)
    })
  } else {
    const margin = Math.max(0, Number(fluid.margin_mm) || 0)
    g.bodies.forEach((b, i) => {
      const m = b.mesh_mm > 0 ? b.mesh_mm : g.lc
      if (!(m > 0) || m >= g.lc) return
      const d = next++
      const t = next++
      L.push(`fs${i}() = Boundary{ Volume{v${i}()}; };`)
      L.push(`Field[${d}] = Distance;`)
      L.push(`Field[${d}].SurfacesList = {fs${i}()};`)
      L.push(`Field[${d}].Sampling = 30;`)
      L.push(`Field[${t}] = Threshold;`)
      L.push(`Field[${t}].InField = ${d};`)
      L.push(`Field[${t}].SizeMin = ${f(m)};`)
      L.push(`Field[${t}].SizeMax = lc;`)
      L.push(`Field[${t}].DistMin = ${f(m)};`)
      L.push(`Field[${t}].DistMax = ${f(Math.max(2 * m, 1.5 * m))};`)
      ids.push(t)
    })
    const wall = fluid.mesh_mm > 0 ? fluid.mesh_mm : g.lc
    if (wall < g.lc) {
      const d = next++
      const t = next++
      L.push(`Field[${d}] = Distance;`)
      L.push(`Field[${d}].SurfacesList = {fwallall()};`)
      L.push(`Field[${d}].Sampling = 30;`)
      L.push(`Field[${t}] = Threshold;`)
      L.push(`Field[${t}].InField = ${d};`)
      // The fine size holds through the whole layer and ramps to the base size over as much again (ramping from the
      // wall itself cost 10 points of the plate-in-stream check, measured 2026-10-12).
      const reach = Math.max(margin, 2 * wall)
      L.push(`Field[${t}].SizeMin = ${f(wall)};`)
      L.push(`Field[${t}].SizeMax = lc;`)
      L.push(`Field[${t}].DistMin = ${f(reach)};`)
      L.push(`Field[${t}].DistMax = ${f(2 * reach)};`)
      ids.push(t)
    }
  }
  if (ids.length) {
    const min = next++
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
 * A structured brick-cell mesh of one box of fluid with no bodies in it (phase 4′′b, the turbulent kind): Elmer's
 * turbulence equations never settled on the tool's tetrahedra, and converged on hexahedra (measured 2026-10-12). The
 * physical ids are the ones `solidGeo` would give: the fluid is body `solidBodyId(0)`, face j is `solidFaceId(j)`,
 * and a face flagged `leftover` takes whatever the named faces did not claim.
 *
 * @param {object} g
 * @param {number[]} g.box [x0, y0, z0, x1, y1, z1] in mm
 * @param {Array<{box?:number[], leftover?:boolean}>} g.faces the named faces, by bounding box
 * @param {number[]} g.cells cells along x, y and z
 * @param {1|2} g.order element order
 */
export function hexBoxGeo(g) {
  const [x0, y0, z0, x1, y1, z1] = g.box.map(Number)
  const f = (v) => Number(v).toFixed(4)
  const L = []
  L.push('// Pallas14: a structured brick-cell box for a turbulent flow run (solidgeo.mjs, hexBoxGeo).')
  L.push('SetFactory("OpenCASCADE");')
  L.push(`Mesh.ElementOrder = ${g.order === 2 ? 2 : 1};`)
  L.push('e = 0.001;')
  L.push(`Box(1) = {${f(x0)}, ${f(y0)}, ${f(z0)}, ${f(x1 - x0)}, ${f(y1 - y0)}, ${f(z1 - z0)}};`)
  // The twelve edges sorted by direction through their own bounding boxes, each given its cell count.
  L.push('cx() = Curve In BoundingBox{' + [x0, y0, z0, x1, y1, z1].map((v, i) => (i < 3 ? `${f(v)} - e` : `${f(v)} + e`)).join(', ') + '};')
  L.push('ex() = {}; ey() = {}; ez() = {};')
  L.push('For k In {0:#cx()-1}')
  L.push('  bb() = BoundingBox Curve{cx(k)};')
  L.push('  dx = bb(3) - bb(0); dy = bb(4) - bb(1); dz = bb(5) - bb(2);')
  L.push('  If (dx > dy && dx > dz) ex() += cx(k); EndIf')
  L.push('  If (dy > dx && dy > dz) ey() += cx(k); EndIf')
  L.push('  If (dz > dx && dz > dy) ez() += cx(k); EndIf')
  L.push('EndFor')
  L.push(`Transfinite Curve{ex()} = ${Math.max(2, Math.round(g.cells[0])) + 1};`)
  L.push(`Transfinite Curve{ey()} = ${Math.max(2, Math.round(g.cells[1])) + 1};`)
  L.push(`Transfinite Curve{ez()} = ${Math.max(2, Math.round(g.cells[2])) + 1};`)
  L.push('Transfinite Surface{:};')
  L.push('Recombine Surface{:};')
  L.push('Transfinite Volume{:};')
  L.push(`Physical Volume(${solidBodyId(0)}) = {1};`)
  L.push('ff() = Boundary{ Volume{1}; };')
  const faces = g.faces ?? []
  faces.forEach((fc, j) => {
    if (fc.leftover) {
      L.push(`face${j}() = ff();`)
    } else {
      const [a, b, c, d, e2, h] = fc.box
      L.push(`face${j}() = Surface In BoundingBox{${f(a)}, ${f(b)}, ${f(c)}, ${f(d)}, ${f(e2)}, ${f(h)}};`)
      for (let k = 0; k < j; k++) L.push(`face${j}() -= face${k}();`)
    }
    L.push(`ff() -= face${j}();`)
    L.push(`If (#face${j}() > 0)`)
    L.push(`  Physical Surface(${solidFaceId(j)}) = {face${j}()};`)
    L.push('EndIf')
  })
  return L.join('\n') + '\n'
}
