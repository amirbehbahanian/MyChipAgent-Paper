/**
 * The expert tier (phase 4′′d): the person's own Elmer solver input file run
 * unchanged on a mesh the IDE makes or on a mesh they bring. This is the
 * literal full coverage of the 139 modules in this Elmer build, for someone
 * who writes Elmer input.
 *
 * - The mesh is one of: the body list of the other tools (meshed by
 *   solidgeo.mjs: physical volume i+1 is body i, the outer skin boundary 1,
 *   named faces 10+j, as the thermal and structural runs number them), the
 *   mesh folder of an earlier run by its name, or a folder of Elmer mesh
 *   files (mesh.header and friends) the person points at.
 * - The input file is the person's text with two substitutions and nothing
 *   else: `{{mesh}}` becomes the mesh folder, `{{output}}` the output name.
 *   When the file has no ResultOutput solver, one is appended so the result
 *   can be read; when it has none of its own, a SaveScalars with the same
 *   name is not added (the person decides what to save).
 * - The server reads back whatever SaveScalars and the VTU hold: every scalar
 *   column by its label, every point field with its range, and the field
 *   model of the surface; it interprets nothing.
 *
 * Amir's rules (2026-10-12) hold: the server sets up, runs and reads.
 */
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { writeFieldGlb } from './glb.mjs'
import { solidFaceId, solidGeo } from './solidgeo.mjs'
import { readScalars } from './structural.mjs'
import { ThermalError, absIn, runDir, runProcess } from './thermal.mjs'
import { meshAndSolve3d, readConvergence, resolveBodies, tail } from './thermal3d.mjs'
import { fieldArray, fieldStats, parseVtu } from './vtu.mjs'

const DEFAULTS_R = { element_cap: 400000, timeout_s: 1800 }

function sig(v, n = 6) {
  if (v === null || v === undefined || !Number.isFinite(v)) return v ?? null
  if (v === 0) return 0
  return Number(v.toPrecision(n))
}

/** Run the person's solver input in `dir` on the mesh folder `meshDir` (already there). */
async function solveRaw({ sif, dir, tools, timeoutS, outputName, log }) {
  writeFileSync(join(dir, 'raw.sif'), sif)
  writeFileSync(join(dir, 'ELMERSOLVER_STARTINFO'), 'raw.sif\n1\n')
  for (const f of readdirSync(dir)) if (/\.dat(\.names)?$/.test(f) || /^.*_t\d+\.vtu$/.test(f)) writeFileSync(join(dir, f), '')
  const t0 = Date.now()
  const s = await runProcess(tools.solver, ['raw.sif'], { cwd: dir, env: { ELMER_HOME: tools.home }, timeoutS, onLine: log })
  writeFileSync(join(dir, 'solver.log'), s.out)
  const errors = s.out
    .split(/\r?\n/)
    .filter((l) => /ERROR|Fatal/i.test(l))
    .slice(0, 8)
  const vtus = readdirSync(dir).filter((f) => f.startsWith(`${outputName}_t`) && f.endsWith('.vtu')).sort()
  if (s.code !== 0 || errors.length) throw new ThermalError(`ElmerSolver did not finish (${s.error ?? (s.killed ? `timed out after ${timeoutS} s` : `exit code ${s.code}`)}). ${errors.join(' | ') || tail(s.out, 6)}`, 'solve', tail(s.out, 40))
  return { ms: Date.now() - t0, vtus, log: s.out }
}

/**
 * `spec`: name, sif (the text) or sif_file, mesh ({bodies, faces, mesh_mm,
 * mesh_order} | {run} | {folder}), output_name, element_cap, timeout_s.
 */
export async function runRaw(spec, tools, log = () => undefined) {
  if (!tools.grid || !tools.solver) throw new ThermalError('Elmer is not ready on this machine.', 'tools')
  const name = String(spec.name ?? 'raw').replace(/[^A-Za-z0-9._-]+/g, '-') || 'raw'
  const dir = runDir(tools.workspace, name)
  const notes = []
  const timings = {}
  const tAll = Date.now()
  let sif = typeof spec.sif === 'string' ? spec.sif : null
  if (!sif && spec.sif_file) {
    const f = absIn(tools.workspace, String(spec.sif_file))
    if (!existsSync(f)) throw new ThermalError(`sif_file ${f} does not exist.`, 'input')
    sif = readFileSync(f, 'utf8')
  }
  if (!sif || !/\bSolver\s+\d+\b/i.test(sif) || !/\bSimulation\b/i.test(sif)) throw new ThermalError('Give the solver input as `sif` (the text) or `sif_file`: a complete Elmer input with Header, Simulation, Body, Equation, Solver, Material and Boundary Condition sections. Use {{mesh}} where the mesh folder goes and {{output}} for the output file name.', 'input')
  const outputName = String(spec.output_name ?? 'case').replace(/[^A-Za-z0-9._-]+/g, '-') || 'case'

  // The mesh.
  const meshSpec = spec.mesh ?? {}
  let meshSource
  let t0 = Date.now()
  let bodies = []
  let geoMsh = null
  if (Array.isArray(meshSpec.bodies) && meshSpec.bodies.length) {
    bodies = await resolveBodies({ bodies: meshSpec.bodies }, tools, dir, log, notes, (b) => ({ name: b.material ? String(b.material) : 'body', k: 1, rho: 1000, cp: 1000, anisotropic: false }))
    const faces = (Array.isArray(meshSpec.faces) ? meshSpec.faces : []).map((fc, j) => {
      if (!Array.isArray(fc.box) || fc.box.length !== 6) throw new ThermalError(`mesh.faces[${j}]: give box [x0, y0, z0, x1, y1, z1] in mm.`, 'mesh')
      return { name: String(fc.name ?? `face ${j + 1}`), box: fc.box.map(Number), kind: 'fixed', body: fc.body !== undefined ? bodies.findIndex((b) => b.name === String(fc.body)) : undefined }
    })
    const gb = bodies.map((b) => b.bbox).reduce((acc, bb) => [Math.min(acc[0], bb[0]), Math.min(acc[1], bb[1]), Math.min(acc[2], bb[2]), Math.max(acc[3], bb[3]), Math.max(acc[4], bb[4]), Math.max(acc[5], bb[5])], [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
    const extent = Math.max(gb[3] - gb[0], gb[4] - gb[1], gb[5] - gb[2])
    const lc = Number(meshSpec.mesh_mm ?? Math.min(6, Math.max(0.5, extent / 30)))
    const order = meshSpec.mesh_order === 1 ? 1 : 2
    const geo = solidGeo({ bodies: bodies.map((b) => ({ kind: b.kind, file: b.file, offset: b.offset, origin: b.origin, size: b.size, centre: b.centre, radius: b.radius, outline: b.outline, holes: b.holes, thickness: b.thickness, z0: b.z0, mesh_mm: b.mesh_mm ?? undefined, bboxVolume: b.bboxVolume })), faces: faces.map((fc) => ({ box: fc.box, kind: fc.kind, body: fc.body >= 0 ? fc.body : undefined })), enclosureIndex: null, insideIndices: [], fluid: null, lc, order })
    // Mesh and convert only: the solve below runs the person's file.
    let captured = null
    try {
      await meshAndSolve3d({ geo, dir, tools, timeoutS: 1, elementCap: Number(spec.element_cap ?? DEFAULTS_R.element_cap), log, sifName: 'probe.sif', outputName: 'probe', sifFor: (msh) => {
        captured = msh
        throw new ThermalError('meshed', 'meshed')
      } })
    } catch (err) {
      if (err.stage !== 'meshed') throw err
    }
    geoMsh = captured
    meshSource = { kind: 'bodies', folder: join(dir, 'mesh'), bodies: bodies.map((b, i) => ({ name: b.name, body_id: i + 1, cells: captured?.counts.get(i + 1) ?? 0 })), faces: faces.map((fc, j) => ({ name: fc.name, boundary_id: solidFaceId(j) })), outer_boundary_id: 1 }
    notes.push(`The mesh was made from the bodies: ${bodies.map((b, i) => `"${b.name}" is body ${i + 1}`).join(', ')}; the outer skin is boundary 1${faces.length ? `; ${faces.map((fc, j) => `"${fc.name}" is boundary ${solidFaceId(j)}`).join(', ')}` : ''}.`)
  } else if (meshSpec.run) {
    const other = runDir(tools.workspace, String(meshSpec.run))
    const src = join(other, 'mesh')
    if (!existsSync(join(src, 'mesh.header'))) throw new ThermalError(`mesh.run "${meshSpec.run}": no mesh folder in that run (${src}).`, 'mesh')
    cpSync(src, join(dir, 'mesh'), { recursive: true })
    meshSource = { kind: 'run', folder: join(dir, 'mesh'), from: src }
    notes.push(`The mesh is a copy of the run "${meshSpec.run}"'s mesh, with that run's body and boundary numbering (see its report).`)
  } else if (meshSpec.folder) {
    const src = absIn(tools.workspace, String(meshSpec.folder))
    if (!existsSync(join(src, 'mesh.header'))) throw new ThermalError(`mesh.folder ${src} holds no Elmer mesh (mesh.header, mesh.nodes, mesh.elements, mesh.boundary). Convert it with ElmerGrid first, or give bodies.`, 'mesh')
    cpSync(src, join(dir, 'mesh'), { recursive: true })
    meshSource = { kind: 'folder', folder: join(dir, 'mesh'), from: src }
    notes.push(`The mesh is a copy of ${src}, with its own numbering.`)
  } else throw new ThermalError('Give mesh: { bodies: [...] } to mesh the bodies as the other tools do, { run: "<name>" } to reuse an earlier run’s mesh, or { folder: "<path>" } for Elmer mesh files of your own.', 'mesh')
  timings.mesh = Date.now() - t0
  const header = readFileSync(join(dir, 'mesh', 'mesh.header'), 'utf8').trim().split(/\s+/).map(Number)
  const meshStats = { nodes: header[0] || 0, elements: header[1] || 0, boundary_elements: header[2] || 0 }

  // The substitutions, and a result-output solver when the file has none.
  let text = sif.replace(/\{\{\s*mesh\s*\}\}/g, 'mesh').replace(/\{\{\s*output\s*\}\}/g, outputName)
  const hasMesh = /Mesh DB/i.test(text)
  if (!hasMesh) {
    text = text.replace(/\bHeader\b([\s\S]*?)\bEnd\b/i, (m, body) => `Header${body}  Mesh DB "." "mesh"\nEnd`)
    notes.push('The Header had no Mesh DB line; one was added for the mesh folder.')
  }
  let addedOutput = false
  if (!/ResultOutputSolve/i.test(text)) {
    const solverNumbers = [...text.matchAll(/^\s*Solver\s+(\d+)/gim)].map((m) => Number(m[1]))
    const next = (solverNumbers.length ? Math.max(...solverNumbers) : 0) + 1
    text += `\n\n! Added by Pallas14 so the result can be read back; the person's own solvers are untouched.\nSolver ${next}\n  Exec Solver = After Simulation\n  Equation = ResultOutput\n  Procedure = "ResultOutputSolve" "ResultOutputSolver"\n  Output File Name = "${outputName}"\n  Output Directory = "."\n  Output Format = vtu\n  Ascii Output = True\n  Save Geometry Ids = True\nEnd\n`
    addedOutput = true
    notes.push(`A ResultOutput solver (number ${next}) was appended so the fields can be read; nothing else in the file was changed. It runs after the simulation whether or not an Equation lists it.`)
  } else if (!/Ascii Output\s*=\s*(True|Logical True)/i.test(text)) {
    text = text.replace(/(Procedure\s*=\s*"ResultOutputSolve"\s*"ResultOutputSolver")/i, '$1\n  Ascii Output = True\n  Save Geometry Ids = True')
    notes.push('The file’s own ResultOutput solver was given Ascii Output and Save Geometry Ids so the result can be read; nothing else was changed.')
  }
  const timeoutS = Number(spec.timeout_s ?? DEFAULTS_R.timeout_s)
  t0 = Date.now()
  const solved = await solveRaw({ sif: text, dir, tools, timeoutS, outputName, log })
  timings.solve = Date.now() - t0
  const convergence = readConvergence(solved.log)

  // Read back everything the file saved.
  t0 = Date.now()
  const scalars = readScalars(dir)
  const scalarFiles = readdirSync(dir).filter((f) => f.endsWith('.dat.names') && f !== 'scalars.dat.names')
  const otherScalars = {}
  for (const nf of scalarFiles) {
    const labels = []
    for (const line of readFileSync(join(dir, nf), 'utf8').split(/\r?\n/)) {
      const m = /^\s*(\d+):\s*(.+?)\s*$/.exec(line)
      if (m) labels[Number(m[1]) - 1] = m[2]
    }
    const df = join(dir, nf.replace(/\.names$/, ''))
    const rows = existsSync(df) ? readFileSync(df, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => l.trim().split(/\s+/).map(Number)) : []
    otherScalars[nf.replace(/\.names$/, '')] = { columns: labels, rows: rows.slice(-50), row_count: rows.length }
  }
  let mesh = null
  let fieldsOut = []
  let glb = null
  let glbPath = null
  const lastVtu = solved.vtus[solved.vtus.length - 1]
  if (lastVtu) {
    mesh = parseVtu(readFileSync(join(dir, lastVtu), 'utf8'), 1, { require: null })
    const fields = []
    for (const [key, f] of mesh.fields) {
      const arr = fieldArray(mesh, key)
      const st = fieldStats(mesh, key)
      if (!arr || !st) continue
      fieldsOut.push({ name: key, components: f.comps, min: sig(st.min), max: sig(st.max), mean: sig(st.mean) })
      fields.push({ id: key.replace(/\s+/g, '_'), label: key + (f.comps > 1 ? ' (magnitude)' : ''), unit: '', values: arr, min: st.min, max: st.max })
    }
    if (fields.length && (mesh.tris.length || mesh.lines.length)) {
      glbPath = join(dir, `${name}.raw.glb`)
      glb = writeFieldGlb(mesh, glbPath, { fields, morphs: [], lines: !mesh.tris.length })
    }
  }
  timings.parse = Date.now() - t0
  timings.total = Date.now() - tAll
  const reportPath = join(dir, `${name}.raw.json`)
  const report = {
    ok: true,
    kind: 'raw',
    name,
    what: 'The person’s own Elmer solver input run unchanged (two substitutions: the mesh folder and the output name; a result-output solver appended when the file had none). Every number below is what the file told Elmer to save; the server interprets nothing.',
    mesh_source: meshSource,
    mesh: { ...meshStats, cells: geoMsh?.tets ?? meshStats.elements },
    scalars: { columns: scalars.labels, rows: scalars.rows.slice(-50), row_count: scalars.rows.length, last: scalars.last ? Object.fromEntries(scalars.labels.map((l, i) => [l, sig(scalars.last[i])])) : null },
    other_scalars: otherScalars,
    fields: fieldsOut,
    result_files: solved.vtus,
    convergence: { coupled_iterations: convergence.iterations, last_change: Object.fromEntries(Object.entries(convergence.last).map(([k, v]) => [k, Number(v.change.toExponential(3))])), non_finite: convergence.nonFinite },
    added_output_solver: addedOutput,
    timings_ms: timings,
    files: { report: reportPath, report_rel: relative(tools.workspace, reportPath).replace(/\\/g, '/'), glb: glbPath, glb_rel: glbPath ? relative(tools.workspace, glbPath).replace(/\\/g, '/') : null, sif: join(dir, 'raw.sif'), log: join(dir, 'solver.log'), dir },
    view: glb ? { vertices: glb.vertices, triangles: glb.triangles, fields: fieldsOut.map((f) => ({ id: f.name.replace(/\s+/g, '_'), label: f.name, unit: '', min: f.min, max: f.max })), morphs: [], suggested_scale: 1, extent_mm: 0 } : null,
    notes,
    inputs: { ...spec, sif: sif.length > 4000 ? sif.slice(0, 4000) + '\n! (cut here in the report; the full file is raw.sif in the run folder)' : sif },
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  return report
}
