/**
 * The thermal pipeline (phase 4), as plain functions the MCP server and the
 * headless checks both call:
 *
 *   board (KiCAD file, a board JSON, or a rectangle)
 *     -> geometry (board_thermal.py on KiCAD's Python, or the JSON as given)
 *     -> Gmsh .geo (geo.mjs) -> gmsh -3 -> board.msh
 *     -> ElmerGrid 14 2 -> mesh/
 *     -> thermal.sif (templates/thermal.sif.jinja through jinja.mjs)
 *     -> ElmerSolver -> case_t0001.vtu + scalars.dat
 *     -> vtu.mjs -> <name>.thermal.json (the report the window opens)
 *
 * Every external program runs as a separate process in the run's folder with
 * relative file names, so paths with spaces never reach the solvers. Nothing
 * is linked: Elmer stays GPL code in its own process.
 *
 * The board is homogenised: one slab whose in-plane conductivity carries the
 * copper pour (coverage per layer from the board) and whose through-plane
 * conductivity is the laminate's. Copper traces are not meshed one by one;
 * that is what makes the mesh robust at via and pour geometry (plan §2.5's
 * flagged risk) and it is the standard board-level approximation. Each
 * powered part is a heat-flux patch over its pads on the face it sits on.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXTERIOR_ID, SIDES_ID, boardGeo, patchBoundaryId, slabGeo, tidyPatches } from './geo.mjs'
import { renderTemplate } from './jinja.mjs'
import { boundaryStats, faceHotspots, parseVtu, rasterFace, vtuIdForBc } from './vtu.mjs'

/** The template's boundary conditions in order: 1 the faces, 2 the edges, then one per patch. */
const BC_FACES = 1
const BC_SIDES = 2
const bcForPatch = (i) => 3 + i

const here = dirname(fileURLToPath(import.meta.url))

/** Material facts the homogenisation uses, SI. */
export const MATERIALS = {
  copper: { k: 385, rho: 8960, cp: 385 },
  // FR4 conducts better along the glass weave than through it.
  fr4: { k_inplane: 0.8, k_through: 0.3, rho: 1850, cp: 1100 },
  /** Enclosure walls, W/(m·K). */
  walls: { abs: 0.17, pla: 0.13, pc: 0.2, nylon: 0.25, aluminium: 200, aluminum: 200, steel: 45, fr4: 0.3 },
}

/** Defaults the agent can override; every one of them is echoed in the report. */
export const DEFAULTS = {
  ambient_C: 25,
  /** Natural convection plus linearised radiation from a board in still room air, both faces. */
  h_free_air: 10,
  /** The same for a board inside a closed box, where the air moves less and the walls are warm. */
  h_in_box: 6,
  h_in_vented_box: 8,
  /** Inside wall of the box to its air, and outside wall to the room. */
  h_wall_inside: 5,
  h_wall_outside: 10,
  copper_um: 35,
  into_board: 1.0,
  mesh_order: 2,
  timeout_s: 600,
}

/* ---------------- processes ---------------- */

export function runProcess(cmd, args, { cwd, env, timeoutS, onLine }) {
  return new Promise((resolveRun) => {
    const t0 = Date.now()
    let out = ''
    let killed = false
    let child
    try {
      child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolveRun({ code: null, out: `could not start ${cmd}: ${err.message}`, ms: 0, killed: false, error: err.message })
      return
    }
    const timer = setTimeout(() => {
      killed = true
      child.kill()
    }, timeoutS * 1000)
    const take = (d) => {
      const s = d.toString('utf8')
      out += s
      if (onLine) for (const l of s.split(/\r?\n/)) if (l.trim()) onLine(l)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    child.on('error', (err) => {
      clearTimeout(timer)
      resolveRun({ code: null, out, ms: Date.now() - t0, killed, error: err.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ code, out, ms: Date.now() - t0, killed, error: null })
    })
  })
}

function tail(text, n = 20) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-n)
    .join('\n')
}

/**
 * The solver's own numbers: what SaveScalars wrote, by the column names in
 * scalars.dat.names ("4: boundary int: temperature over bc 1") and the rows
 * (one per time step). `perBc` maps a boundary-condition number to its
 * temperature integral, its area and the heat conducted through it (Elmer's
 * sign: negative leaves the body behind the face), from the last row. The
 * server computes no integral of its own; it reads these.
 */
export function readScalarsNamed(dir) {
  const namesFile = join(dir, 'scalars.dat.names')
  const dataFile = join(dir, 'scalars.dat')
  const out = { columns: [], rows: [], last: null, perBc: new Map() }
  if (!existsSync(namesFile) || !existsSync(dataFile)) return out
  for (const line of readFileSync(namesFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(\d+):\s*([a-z ]+?):\s*(\w*)\s*(?:over bc (\d+))?\s*$/i.exec(line)
    if (m) out.columns.push({ index: Number(m[1]) - 1, op: m[2].trim().toLowerCase(), variable: m[3], bc: m[4] ? Number(m[4]) : null })
  }
  out.rows = readFileSync(dataFile, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length >= 3 && r.every((v) => Number.isFinite(v)))
  out.last = out.rows[out.rows.length - 1] ?? null
  if (out.last) {
    for (const c of out.columns) {
      if (c.bc === null) continue
      const e = out.perBc.get(c.bc) ?? { int: 0, area: 0, flux: 0 }
      if (c.op === 'boundary int') e.int = out.last[c.index] ?? 0
      else if (c.op === 'area') e.area = out.last[c.index] ?? 0
      else if (c.op === 'diffusive flux') e.flux = out.last[c.index] ?? 0
      out.perBc.set(c.bc, e)
    }
  }
  return out
}

/** A convecting boundary's heat from the solver's integrals: h times (the temperature integral minus the external temperature times the area). */
export function robinHeat(scalars, bc, h, externalC) {
  const e = scalars.perBc.get(bc) ?? { int: 0, area: 0, flux: 0 }
  return { watts: h * (e.int - externalC * e.area), area_m2: e.area, t_mean: e.area > 0 ? e.int / e.area : NaN, flux_W: e.flux }
}

export class ThermalError extends Error {
  constructor(message, stage, output = null) {
    super(message)
    this.name = 'ThermalError'
    this.stage = stage
    this.output = output
  }
}

/* ---------------- the board ---------------- */

/**
 * The tools the pipeline needs, from the environment the launch recipe set.
 */
export function toolsFromEnv(env = process.env) {
  return {
    solver: env.PALLAS_ELMER_SOLVER || null,
    grid: env.PALLAS_ELMER_GRID || null,
    home: env.PALLAS_ELMER_HOME || null,
    gmsh: env.PALLAS_GMSH_EXE || null,
    kicadPython: env.PALLAS_KICAD_PYTHON || null,
    kicadSite: env.PALLAS_KICAD_SITE || null,
    // FreeCADCmd (phase 6): measures the enclosure file FreeCAD produced, so the hand-off is the file, not numbers retyped.
    freecadCmd: env.PALLAS_FREECAD_CMD || null,
    workspace: env.PALLAS_WORKSPACE || process.cwd(),
  }
}

export function absIn(workspace, p) {
  return isAbsolute(p) ? p : resolve(workspace, p)
}

/** `elmer/output/<name>` in the workspace, made if missing. */
export function runDir(workspace, name) {
  const clean = String(name).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'thermal'
  const dir = join(workspace, 'elmer', 'output', clean)
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * Read the board for the model. `spec.board` is a `.kicad_pcb` (needs
 * KiCAD's Python), a `.json` written earlier by the geometry tool, or absent
 * with `spec.rectangle_mm` = [w, h] and `spec.thickness_mm`.
 */
export async function readBoard(spec, tools, outDir, log) {
  if (spec.board) {
    const file = absIn(tools.workspace, spec.board)
    if (!existsSync(file)) throw new ThermalError(`The board file ${file} does not exist.`, 'geometry')
    if (/\.json$/i.test(file)) {
      const b = JSON.parse(readFileSync(file, 'utf8'))
      if (!Array.isArray(b.outline) || !b.thickness_mm) throw new ThermalError(`${file} is not a board JSON from elmer_board_geometry (no outline or thickness).`, 'geometry')
      return b
    }
    if (!/\.kicad_pcb$/i.test(file)) throw new ThermalError(`${file} is neither a .kicad_pcb nor a board JSON.`, 'geometry')
    if (!tools.kicadPython) throw new ThermalError('Reading a KiCAD board needs KiCAD’s Python, and KiCAD is not ready on this machine. Give a board JSON or a rectangle instead.', 'geometry')
    const out = join(outDir, 'board.json')
    const env = { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
    if (tools.kicadSite) env.PYTHONPATH = tools.kicadSite
    const r = await runProcess(tools.kicadPython, [join(here, 'board_thermal.py'), file, out], { cwd: outDir, env, timeoutS: 300, onLine: log })
    const errLine = r.out.split(/\r?\n/).find((l) => l.startsWith('BOARD_THERMAL_ERROR'))
    if (r.code !== 0 || errLine || !existsSync(out)) {
      throw new ThermalError(`KiCAD’s Python could not read the board: ${errLine ? errLine.slice('BOARD_THERMAL_ERROR '.length) : r.error ?? `exit code ${r.code}`}`, 'geometry', tail(r.out))
    }
    return JSON.parse(readFileSync(out, 'utf8'))
  }
  if (Array.isArray(spec.rectangle_mm) && spec.rectangle_mm.length === 2) {
    const [w, h] = spec.rectangle_mm.map(Number)
    const t = Number(spec.thickness_mm ?? 1.6)
    const layers = Number(spec.copper_layers ?? 2)
    const coverage = Number(spec.copper_coverage ?? 0.5)
    return {
      file: null,
      outline: [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ],
      holes: [],
      bbox_mm: [w, h],
      area_mm2: w * h,
      thickness_mm: t,
      copper_layers: Array.from({ length: layers }, (_, i) => ({ name: i === 0 ? 'F.Cu' : i === layers - 1 ? 'B.Cu' : `In${i}.Cu`, thickness_um: DEFAULTS.copper_um, coverage })),
      components: (spec.parts ?? []).map((p) => ({ ref: p.ref, value: p.value ?? '', footprint: p.footprint ?? '', side: p.side ?? 'top', x: p.x, y: p.y, w: p.w, h: p.h, pads: 0, power_W: p.watts ?? null })),
      skipped: [],
    }
  }
  throw new ThermalError('Give a board: a .kicad_pcb path, a board JSON from elmer_board_geometry, or rectangle_mm with thickness_mm.', 'geometry')
}

/* ---------------- homogenisation ---------------- */

export function effectiveSlab(board, copperUm = DEFAULTS.copper_um) {
  const T = board.thickness_mm / 1000
  const cu = MATERIALS.copper
  const fr = MATERIALS.fr4
  let tCu = 0
  let numIn = 0
  let denThrough = 0
  let massCu = 0
  const layers = (board.copper_layers ?? []).map((l) => ({ name: l.name, thickness_um: Number(l.thickness_um || copperUm), coverage: Math.max(0, Math.min(1, Number(l.coverage ?? 0))) }))
  for (const l of layers) {
    const t = l.thickness_um / 1e6
    tCu += t
    numIn += t * (l.coverage * cu.k + (1 - l.coverage) * fr.k_inplane)
    denThrough += t / (l.coverage * cu.k + (1 - l.coverage) * fr.k_through)
    massCu += t * l.coverage * cu.rho
  }
  const tFr = Math.max(0, T - tCu)
  const k_inplane = (numIn + tFr * fr.k_inplane) / T
  const k_through = T / (denThrough + tFr / fr.k_through)
  const density = (massCu + tFr * fr.rho + (tCu - massCu / cu.rho) * fr.rho) / T
  return { layers, k_inplane, k_through, density, heat_capacity: fr.cp }
}

/* ---------------- the enclosure as a lumped step ---------------- */

/**
 * The phase 6 hand-off: when `spec.enclosure.file` names the enclosure FreeCAD
 * saved (STEP or FCStd under freecad/output/), FreeCADCmd measures it and the
 * outer size and wall thickness come from the file. Numbers the agent gives
 * beside the file win over the measurement, and the result says which was
 * used. Without FreeCAD the file cannot be measured, and the run says so
 * instead of guessing a box.
 */
export async function measureEnclosure(spec, tools, dir, log) {
  if (!spec || !spec.file) return spec ?? null
  const file = absIn(tools.workspace, spec.file)
  if (!existsSync(file)) throw new ThermalError(`The enclosure file ${file} does not exist. Build and save the enclosure in FreeCAD first, or leave \`enclosure\` out for a board in free air.`, 'environment')
  if (!/\.(step|stp|brep|brp|iges|igs|fcstd)$/i.test(file)) throw new ThermalError(`${file} is not an enclosure model (STEP, BREP, IGES or FCStd).`, 'environment')
  if (!tools.freecadCmd) throw new ThermalError(`FreeCAD is not available on this machine, so the enclosure file ${file} cannot be measured. Give enclosure.outer_mm and wall_mm instead, or leave \`enclosure\` out for free air.`, 'environment')
  mkdirSync(dir, { recursive: true })
  const specFile = join(dir, 'enclosure-spec.json')
  writeFileSync(specFile, JSON.stringify({ file, object: spec.object, is_cavity: Boolean(spec.is_cavity) }))
  const script = join(here, 'enclosure_measure.py').replace(/\\/g, '/')
  const code = `exec(open(${JSON.stringify(script)}, encoding='utf-8').read())`
  const r = await runProcess(tools.freecadCmd, ['-c', code], { cwd: dir, env: { PALLAS_SPEC: specFile, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }, timeoutS: 300, onLine: log })
  const line = r.out.split(/\r?\n/).find((l) => l.startsWith('PALLAS_RESULT '))
  let m = null
  if (line) {
    try {
      m = JSON.parse(line.slice('PALLAS_RESULT '.length))
    } catch {
      m = null
    }
  }
  if (!m) throw new ThermalError(`FreeCADCmd could not measure the enclosure ${file}: ${r.error ?? (r.killed ? 'timed out' : `exit code ${r.code}`)}.`, 'environment', tail(r.out))
  if (!m.ok) throw new ThermalError(`FreeCADCmd could not measure the enclosure ${file}: ${m.error}`, 'environment', m.traceback ?? null)
  const outerGiven = Array.isArray(spec.outer_mm) && spec.outer_mm.length === 3
  const wallGiven = typeof spec.wall_mm === 'number'
  const out = { ...spec }
  if (!outerGiven) out.outer_mm = m.outer_mm
  if (!wallGiven && typeof m.wall_mm === 'number' && m.wall_mm > 0) out.wall_mm = m.wall_mm
  out.measured = {
    file,
    outer_mm: m.outer_mm,
    wall_mm: m.wall_mm,
    wall_from: wallGiven ? 'given' : typeof m.wall_mm === 'number' && m.wall_mm > 0 ? m.wall_from : 'default',
    outer_from: outerGiven ? 'given' : 'file',
    closed: m.closed,
    cavity_mm: m.cavity_bbox ? m.cavity_bbox.size : null,
    volume_mm3: m.volume_mm3,
    note: m.note,
  }
  return out
}

export function enclosureStep(spec, totalW) {
  if (!spec) return null
  const outer = (spec.outer_mm ?? []).map(Number)
  if (outer.length !== 3 || outer.some((v) => !(v > 0))) throw new ThermalError('enclosure.outer_mm must be [length, width, height] in mm, or give enclosure.file (the STEP or FCStd FreeCAD saved) and the size is measured from it.', 'environment')
  const wall = Number(spec.wall_mm ?? 2)
  const kWall = typeof spec.k_wall === 'number' ? spec.k_wall : MATERIALS.walls[String(spec.material ?? 'abs').toLowerCase()]
  if (!(kWall > 0)) throw new ThermalError(`Unknown enclosure material "${spec.material}"; give k_wall in W/(m·K) or one of ${Object.keys(MATERIALS.walls).join(', ')}.`, 'environment')
  const [L, W, H] = outer.map((v) => v / 1000)
  const t = wall / 1000
  const aOut = 2 * (L * W + L * H + W * H)
  const li = Math.max(L - 2 * t, 1e-3)
  const wi = Math.max(W - 2 * t, 1e-3)
  const hi = Math.max(H - 2 * t, 1e-3)
  const aIn = 2 * (li * wi + li * hi + wi * hi)
  const hInside = Number(spec.h_wall_inside ?? DEFAULTS.h_wall_inside)
  const hOutside = Number(spec.h_outside ?? DEFAULTS.h_wall_outside)
  const rIn = spec.vented ? 0.5 / (hInside * aIn) : 1 / (hInside * aIn)
  const rCond = t / (kWall * ((aOut + aIn) / 2))
  const rOut = 1 / (hOutside * aOut)
  const rise = totalW * (rIn + rCond + rOut)
  const hBoard = Number(spec.h_inside ?? (spec.vented ? DEFAULTS.h_in_vented_box : DEFAULTS.h_in_box))
  return {
    outer_mm: outer,
    wall_mm: wall,
    k_wall: kWall,
    material: typeof spec.k_wall === 'number' ? 'custom' : String(spec.material ?? 'abs'),
    vented: Boolean(spec.vented),
    h_inside: hBoard,
    h_outside: hOutside,
    h_wall_inside: hInside,
    area_out_m2: aOut,
    area_in_m2: aIn,
    r_wall_in: rIn,
    r_wall_cond: rCond,
    r_wall_out: rOut,
    air_rise_K: rise,
    measured: spec.measured ?? null,
  }
}

/* ---------------- mesh sizing ---------------- */

export function meshSizes(board, patches, spec) {
  const [bw, bh] = board.bbox_mm
  const diag = Math.hypot(bw, bh)
  let lc = Number(spec.mesh_mm) || Math.min(4, Math.max(1, diag / 35))
  lc = Math.min(lc, Math.max(0.5, Math.min(bw, bh) / 6))
  const smallest = patches.length ? Math.min(...patches.map((p) => Math.min(p.w, p.h))) : lc
  let lcPatch = Number(spec.patch_mesh_mm) || Math.max(0.4, Math.min(1.5, lc / 2.5))
  lcPatch = Math.min(lcPatch, Math.max(0.3, smallest / 2))
  const order = spec.mesh_order === 1 ? 1 : 2
  return { lc, lcPatch, order }
}

/* ---------------- the run ---------------- */

async function meshAndSolve({ geo, sif, dir, tools, timeoutS, log }) {
  const t = {}
  writeFileSync(join(dir, 'board.geo'), geo)
  let t0 = Date.now()
  const g = await runProcess(tools.gmsh, ['board.geo', '-3', '-format', 'msh2', '-o', 'board.msh', '-v', '2'], { cwd: dir, env: {}, timeoutS: 600, onLine: log })
  t.mesh = Date.now() - t0
  if (g.code !== 0 || !existsSync(join(dir, 'board.msh'))) throw new ThermalError(`Gmsh could not mesh the board (${g.error ?? (g.killed ? 'timed out' : `exit code ${g.code}`)}). ${tail(g.out, 6)}`, 'mesh', tail(g.out))
  t0 = Date.now()
  const c = await runProcess(tools.grid, ['14', '2', 'board.msh', '-out', 'mesh'], { cwd: dir, env: { ELMER_HOME: tools.home }, timeoutS: 300, onLine: log })
  t.convert = Date.now() - t0
  if (c.code !== 0 || !existsSync(join(dir, 'mesh', 'mesh.header'))) throw new ThermalError(`ElmerGrid could not convert the mesh (${c.error ?? (c.killed ? 'timed out' : `exit code ${c.code}`)}). ${tail(c.out, 6)}`, 'convert', tail(c.out))
  const header = readFileSync(join(dir, 'mesh', 'mesh.header'), 'utf8').trim().split(/\s+/).map(Number)
  const meshStats = { nodes: header[0] || 0, elements: header[1] || 0, boundary_elements: header[2] || 0 }
  writeFileSync(join(dir, 'thermal.sif'), sif)
  writeFileSync(join(dir, 'ELMERSOLVER_STARTINFO'), 'thermal.sif\n1\n')
  t0 = Date.now()
  const s = await runProcess(tools.solver, ['thermal.sif'], { cwd: dir, env: { ELMER_HOME: tools.home }, timeoutS, onLine: log })
  t.solve = Date.now() - t0
  writeFileSync(join(dir, 'solver.log'), s.out)
  const vtu = join(dir, 'case_t0001.vtu')
  const errors = s.out
    .split(/\r?\n/)
    .filter((l) => /ERROR|Fatal|not converged/i.test(l))
    .slice(0, 6)
  if (s.code !== 0 || !existsSync(vtu) || errors.length) {
    throw new ThermalError(`ElmerSolver did not finish (${s.error ?? (s.killed ? `timed out after ${timeoutS} s` : `exit code ${s.code}`)}). ${errors.join(' | ') || tail(s.out, 6)}`, 'solve', tail(s.out, 30))
  }
  const named = readScalarsNamed(dir)
  return { meshStats, timings: t, vtu, scalars: named.last ?? [], named }
}

function sifFor(vars) {
  const template = readFileSync(join(here, 'templates', 'thermal.sif.jinja'), 'utf8')
  return renderTemplate(template, { written: new Date().toISOString(), max_iterations: 3000, tolerance: 1e-10, output_name: 'case', mesh_dir: 'mesh', exterior_id: EXTERIOR_ID, sides_id: SIDES_ID, ...vars })
}

function nearestPatch(patches, x, y, side) {
  let best = null
  let bestD = Infinity
  for (const p of patches) {
    if (p.side !== side) continue
    const dx = Math.max(p.x - p.w / 2 - x, 0, x - (p.x + p.w / 2))
    const dy = Math.max(p.y - p.h / 2 - y, 0, y - (p.y + p.h / 2))
    const d = Math.hypot(dx, dy)
    if (d < bestD) {
      bestD = d
      best = p
    }
  }
  return best && bestD < 15 ? best.ref : null
}

/**
 * One thermal run. Returns the report written to `<dir>/<name>.thermal.json`.
 * `spec` is the tool's input (see server.mjs for the fields).
 */
export async function runThermal(spec, tools, log = () => undefined) {
  for (const [k, v] of Object.entries({ ElmerSolver: tools.solver, ElmerGrid: tools.grid, Gmsh: tools.gmsh })) {
    if (!v) throw new ThermalError(`${k} is not available to the server (the install was not handed over).`, 'setup')
  }
  const tAll = Date.now()
  const name = String(spec.name ?? 'thermal')
  const dir = runDir(tools.workspace, name)
  const notes = []
  let t0 = Date.now()
  const board = await readBoard(spec, tools, dir, log)
  const timings = { geometry: Date.now() - t0 }

  // Power per part, from the call first, then from the board's own fields.
  const given = new Map()
  for (const p of spec.power ?? []) {
    if (!p || !p.ref) continue
    given.set(String(p.ref).toUpperCase(), { watts: Number(p.watts ?? p.W ?? 0), into: p.into_board === undefined ? DEFAULTS.into_board : Math.max(0, Math.min(1, Number(p.into_board))) })
  }
  const comps = (board.components ?? []).map((c) => {
    const g = given.get(String(c.ref).toUpperCase())
    const watts = g ? g.watts : typeof c.power_W === 'number' ? c.power_W : 0
    const into = g ? g.into : DEFAULTS.into_board
    return { ref: c.ref, value: c.value ?? '', footprint: c.footprint ?? '', side: c.side === 'bottom' ? 'bottom' : 'top', x: Number(c.x), y: Number(c.y), w: Number(c.w), h: Number(c.h), watts, into_board: into, t_max: null, t_mean: null }
  })
  for (const ref of given.keys()) if (!comps.some((c) => c.ref.toUpperCase() === ref)) notes.push(`Power was given for ${ref}, which is not on the board; it was ignored.`)
  const powered = comps.filter((c) => c.watts > 0)
  if (!powered.length) throw new ThermalError('No part has power. Give `power` as [{ref, watts}] for the parts that dissipate heat.', 'power')
  const totalW = powered.reduce((s, c) => s + c.watts, 0)
  const intoBoardW = powered.reduce((s, c) => s + c.watts * c.into_board, 0)
  const unpowered = comps.length - powered.length
  if (unpowered) notes.push(`${unpowered} part(s) have no power and are not heat sources; say so if one of them should be.`)

  // Patches: the powered parts' pad areas, kept inside the board and apart.
  const minPatch = Number(spec.min_patch_mm ?? 1.0)
  const rawPatches = powered.map((c) => ({ ref: c.ref, side: c.side, x: c.x, y: c.y, w: Math.max(minPatch, c.w), h: Math.max(minPatch, c.h) }))
  const patches = tidyPatches(rawPatches, board.bbox_mm)
  patches.forEach((p, i) => {
    const c = comps.find((k) => k.ref === p.ref)
    if (c && (Math.abs(c.w - p.w) > 0.01 || Math.abs(c.h - p.h) > 0.01)) notes.push(`${p.ref}'s heat patch was trimmed to ${p.w.toFixed(1)}×${p.h.toFixed(1)} mm to stay on the board and clear its neighbours.`)
    void i
  })

  // Environment.
  const ambient = Number(spec.ambient_C ?? DEFAULTS.ambient_C)
  const enclosureSpec = await measureEnclosure(spec.enclosure, tools, dir, log)
  const enclosure = enclosureStep(enclosureSpec, totalW)
  if (enclosure?.measured) {
    const m = enclosure.measured
    const wallWord = m.wall_from === 'given' ? `wall ${enclosure.wall_mm} mm as given` : m.wall_from === 'default' ? `wall ${enclosure.wall_mm} mm by default (the file gave no usable wall)` : `wall ${enclosure.wall_mm} mm from the ${m.wall_from === 'cavity' ? 'cavity' : 'volume'}`
    notes.push(`The enclosure was measured from ${relative(tools.workspace, m.file).replace(/\\/g, '/')}: outer ${enclosure.outer_mm.map((v) => v.toFixed(1)).join(' × ')} mm${m.outer_from === 'given' ? ' (as given)' : ''}, ${wallWord}${m.closed === false ? '; the box has no closed cavity' : ''}.`)
  }
  const h = Number(spec.h_W_m2K ?? (enclosure ? enclosure.h_inside : DEFAULTS.h_free_air))
  const hSides = spec.h_sides_W_m2K === undefined ? h : Number(spec.h_sides_W_m2K)
  const external = ambient + (enclosure ? enclosure.air_rise_K : 0)
  if (enclosure) notes.push(`The enclosure is a lumped step: ${totalW.toFixed(2)} W through ${enclosure.material} walls lifts the air inside by ${enclosure.air_rise_K.toFixed(1)} K to ${external.toFixed(1)} °C; the board then sees h = ${h} W/(m²·K).`)
  else if (spec.h_W_m2K === undefined) notes.push(`Free air assumed: h = ${h} W/(m²·K) on both faces (natural convection plus radiation) at ${ambient} °C.`)

  // Material.
  const slab = effectiveSlab(board, Number(spec.copper_um ?? DEFAULTS.copper_um))
  const { lc, lcPatch, order } = meshSizes(board, patches, spec)

  // Geometry and solver input.
  const geo = boardGeo({ outline: board.outline, holes: board.holes ?? [], thickness: board.thickness_mm, patches, lc, lcPatch, order })
  const sifPatches = patches.map((p, i) => {
    const c = powered.find((k) => k.ref === p.ref)
    const area = (p.w / 1000) * (p.h / 1000)
    return { id: patchBoundaryId(i), ref: p.ref, flux: (c.watts * c.into_board) / area }
  })
  const sif = sifFor({ title: `Pallas14 thermal run "${name}"`, k_inplane: slab.k_inplane, k_through: slab.k_through, density: slab.density, heat_capacity: slab.heat_capacity, h, h_sides: hSides, external_C: external, patches: sifPatches })
  const solved = await meshAndSolve({ geo, sif, dir, tools, timeoutS: Number(spec.timeout_s ?? DEFAULTS.timeout_s), log })
  Object.assign(timings, solved.timings)

  // Results.
  t0 = Date.now()
  const mesh = parseVtu(readFileSync(solved.vtu, 'utf8'), board.thickness_mm)
  patches.forEach((p, i) => {
    const st = boundaryStats(mesh, vtuIdForBc(bcForPatch(i)))
    const c = comps.find((k) => k.ref === p.ref)
    if (c && st) {
      c.t_max = Number(st.t_max.toFixed(2))
      c.t_mean = Number(st.t_mean.toFixed(2))
    }
  })
  const cell = Math.max(0.25, Math.min(1, Math.max(board.bbox_mm[0], board.bbox_mm[1]) / 240))
  const top = rasterFace(mesh, 'top', board.bbox_mm, cell)
  const bottom = rasterFace(mesh, 'bottom', board.bbox_mm, cell)
  const hot = [...faceHotspots(mesh, 'top', 5), ...faceHotspots(mesh, 'bottom', 5)].sort((a, b) => b.t - a.t).map((s) => ({ ...s, nearest: nearestPatch(patches, s.x, s.y, s.side) }))
  const hotSide = mesh.z[mesh.imax] > board.thickness_mm / 2 ? 'top' : 'bottom'
  const hotX = mesh.x[mesh.imax]
  const hotY = mesh.y[mesh.imax]
  // Energy balance: the heat leaving through the convecting faces, from the solver's own integrals over them, against the power put in.
  const faces = robinHeat(solved.named, BC_FACES, h, external)
  const sides = robinHeat(solved.named, BC_SIDES, hSides, external)
  const powerOut = faces.watts + sides.watts
  const ratio = intoBoardW > 0 ? powerOut / intoBoardW : 0
  const aConv = faces.area_m2 + (hSides > 0 ? sides.area_m2 : 0)
  const lumped = intoBoardW / (h * faces.area_m2 + hSides * sides.area_m2 || 1)
  const meanFaceRise = (faces.t_mean * faces.area_m2 + (hSides > 0 && Number.isFinite(sides.t_mean) ? sides.t_mean * sides.area_m2 : 0)) / (aConv || 1) - external
  const spreading = lumped > 0 ? (mesh.tmax - external) / lumped : 0
  const checkNote =
    ratio > 0.97 && ratio < 1.03
      ? `The heat leaving the faces (${powerOut.toFixed(3)} W) matches the power put in (${intoBoardW.toFixed(3)} W), so the solve conserved energy. The hottest point sits ${spreading.toFixed(1)}× the rise a uniform plate would have.`
      : `The heat leaving the faces (${powerOut.toFixed(3)} W) does not match the power put in (${intoBoardW.toFixed(3)} W); the mesh is too coarse to carry the fluxes, or a patch lies off the board. Refine mesh_mm and run again.`
  timings.parse = Date.now() - t0
  timings.total = Date.now() - tAll

  const reportPath = join(dir, `${name}.thermal.json`)
  const report = {
    ok: true,
    name,
    board: {
      file: board.file ?? null,
      outline: board.outline,
      holes: (board.holes ?? []).map((hh) => (hh.circle ? circlePoly(hh.circle) : hh.polygon)),
      thickness_mm: board.thickness_mm,
      copper_layers: slab.layers,
      k_inplane: Number(slab.k_inplane.toFixed(3)),
      k_through: Number(slab.k_through.toFixed(4)),
    },
    environment: {
      ambient_C: ambient,
      h_W_m2K: h,
      h_sides_W_m2K: hSides,
      external_C: Number(external.toFixed(2)),
      enclosure: enclosure
        ? {
            outer_mm: enclosure.outer_mm,
            wall_mm: enclosure.wall_mm,
            material: enclosure.material,
            k_wall: enclosure.k_wall,
            vented: enclosure.vented,
            h_inside: enclosure.h_inside,
            h_outside: enclosure.h_outside,
            r_wall_in: Number(enclosure.r_wall_in.toFixed(3)),
            r_wall_cond: Number(enclosure.r_wall_cond.toFixed(4)),
            r_wall_out: Number(enclosure.r_wall_out.toFixed(3)),
            air_rise_K: Number(enclosure.air_rise_K.toFixed(2)),
            file: enclosure.measured?.file ?? null,
            wall_from: enclosure.measured?.wall_from ?? 'given',
            measured: enclosure.measured,
          }
        : null,
    },
    power: { total_W: Number(totalW.toFixed(4)), into_board_W: Number(intoBoardW.toFixed(4)) },
    mesh: { size_mm: Number(lc.toFixed(3)), patch_size_mm: Number(lcPatch.toFixed(3)), order, ...solved.meshStats },
    result: {
      t_max: Number(mesh.tmax.toFixed(2)),
      t_min: Number(mesh.tmin.toFixed(2)),
      t_mean: Number(mesh.tmean.toFixed(2)),
      hot_x: Number(hotX.toFixed(2)),
      hot_y: Number(hotY.toFixed(2)),
      hot_side: hotSide,
      hot_component: nearestPatch(patches, hotX, hotY, hotSide),
      hotspots: hot.slice(0, 8),
      check: { power_in_W: Number(intoBoardW.toFixed(4)), power_out_W: Number(powerOut.toFixed(4)), ratio: Number(ratio.toFixed(3)), mean_face_rise_K: Number(meanFaceRise.toFixed(2)), lumped_rise_K: Number(lumped.toFixed(2)), spreading: Number(spreading.toFixed(2)), note: checkNote },
      scalars: solved.scalars.length >= 3 ? { max: solved.scalars[0], min: solved.scalars[1], mean: solved.scalars[2] } : null,
    },
    components: comps,
    rasters: { top, bottom },
    timings_ms: timings,
    files: {
      report: reportPath,
      report_rel: relative(tools.workspace, reportPath).replace(/\\/g, '/'),
      geo: join(dir, 'board.geo'),
      msh: join(dir, 'board.msh'),
      mesh_dir: join(dir, 'mesh'),
      sif: join(dir, 'thermal.sif'),
      vtu: solved.vtu,
      scalars: join(dir, 'scalars.dat'),
      solver_log: join(dir, 'solver.log'),
      board_json: board.file && /\.kicad_pcb$/i.test(board.file) ? join(dir, 'board.json') : null,
    },
    notes,
  }
  writeFileSync(reportPath, JSON.stringify(report))
  return report
}

function circlePoly(c, n = 24) {
  const [cx, cy, r] = c
  return Array.from({ length: n }, (_, i) => [Number((cx + r * Math.cos((2 * Math.PI * i) / n)).toFixed(3)), Number((cy + r * Math.sin((2 * Math.PI * i) / n)).toFixed(3))])
}

/* ---------------- the reference checks ---------------- */

/**
 * Two cases with closed-form answers, run through the same geometry writer,
 * template and solver as a board, at each mesh size asked for. The margins
 * they report are the documented accuracy of the pipeline on this machine.
 *
 * 1. Through-thickness conduction: a 20×20×2 mm slab, flux q on the whole
 *    top, convection h on the bottom, edges insulated. Exactly one-dimensional:
 *    T_bottom = T_ext + q/h, T_top = T_bottom + q·t/k.
 * 2. Spreading plate: a 40×40×1.6 mm copper-like plate (k = 385, so the
 *    plate is nearly isothermal), 1 W over a 10×10 mm patch, convection h on
 *    the bottom and on the top outside the patch, edges insulated. The lumped
 *    balance gives the plate temperature T = T_ext + P/(h·A_free); the finite
 *    k makes the patch a little warmer, within a known Biot margin.
 */
export async function runReference(spec, tools, log = () => undefined) {
  const sizes = Array.isArray(spec.mesh_mm) && spec.mesh_mm.length ? spec.mesh_mm.map(Number) : [2, 1, 0.5]
  const order = spec.mesh_order === 1 ? 1 : 2
  const base = runDir(tools.workspace, spec.name ?? 'reference-check')
  const cases = []
  for (const lc of sizes) {
    for (const kind of ['conduction', 'spreading']) {
      const dir = join(base, `${kind}-${String(lc).replace('.', 'p')}mm`)
      mkdirSync(dir, { recursive: true })
      const t0 = Date.now()
      let geo
      let vars
      let expect
      if (kind === 'conduction') {
        const q = 1500
        const h = 20
        const t = 2
        const k = 0.3
        geo = slabGeo(20, 20, t, lc, order, 1)
        // The whole top is the patch; only the bottom face is free, and it convects. Edges are insulated.
        vars = { title: 'reference: 1D conduction', k_inplane: k, k_through: k, density: 1850, heat_capacity: 1100, h, h_sides: 0, external_C: 20, patches: [{ id: patchBoundaryId(0), ref: 'top', flux: q }] }
        const tb = 20 + q / h
        expect = { t_bottom: tb, t_top: tb + (q * (t / 1000)) / k }
      } else {
        const P = 1
        const h = 15
        const w = 40
        geo = slabGeo(w, w, 1.6, lc, order, 0.25)
        const k = 385
        vars = { title: 'reference: spreading plate', k_inplane: k, k_through: k, density: 8960, heat_capacity: 385, h, h_sides: 0, external_C: 20, patches: [{ id: patchBoundaryId(0), ref: 'patch', flux: P / ((10 / 1000) * (10 / 1000)) }] }
        // Every free face convects: the bottom and the top outside the patch. The patch runs warmer by roughly q·t/k over the thickness (0.04 K here).
        const aFree = 2 * (w / 1000) * (w / 1000) - 1e-4
        expect = { t_plate: 20 + P / (h * aFree), t_top_patch_at_most: 20 + P / (h * aFree) + ((P / 1e-4) * (1.6 / 1000)) / k + 0.5 }
      }
      const sif = sifFor(vars)
      try {
        const solved = await meshAndSolve({ geo, sif, dir, tools, timeoutS: 600, log })
        const mesh = parseVtu(readFileSync(solved.vtu, 'utf8'), kind === 'conduction' ? 2 : 1.6)
        const topStats = boundaryStats(mesh, vtuIdForBc(bcForPatch(0)))
        const bottomStats = boundaryStats(mesh, vtuIdForBc(BC_FACES))
        if (!topStats || !bottomStats) throw new ThermalError('The VTU has no surface cells for the patch or the free faces; the geometry ids did not come through.', 'parse')
        void BC_SIDES
        let error_pct
        let measured
        if (kind === 'conduction') {
          measured = { t_top: Number(topStats.t_mean.toFixed(4)), t_bottom: Number(bottomStats.t_mean.toFixed(4)), t_max: Number(mesh.tmax.toFixed(4)) }
          const rise = measured.t_top - 20
          error_pct = Number((Math.abs(rise - (expect.t_top - 20)) / (expect.t_top - 20) * 100).toFixed(3))
        } else {
          measured = { t_mean: Number(mesh.tmean.toFixed(4)), t_patch: Number(topStats.t_mean.toFixed(4)), t_max: Number(mesh.tmax.toFixed(4)) }
          const rise = measured.t_mean - 20
          error_pct = Number((Math.abs(rise - (expect.t_plate - 20)) / (expect.t_plate - 20) * 100).toFixed(3))
        }
        cases.push({ kind, mesh_mm: lc, order, ok: error_pct < (kind === 'conduction' ? 1 : 3), error_pct, expected: expect, measured, mesh: solved.meshStats, timings_ms: { ...solved.timings, total: Date.now() - t0 }, dir })
      } catch (err) {
        cases.push({ kind, mesh_mm: lc, order, ok: false, error: err.message, stage: err.stage ?? null, dir })
      }
    }
  }
  const report = {
    ok: cases.length > 0 && cases.every((c) => c.ok),
    what: 'Two closed-form cases through the same mesher, template and solver as a board run. Case 1 is exactly one-dimensional and must land within 1 %; case 2 is a nearly isothermal plate and must land within 3 % of the lumped balance.',
    cases,
    dir: base,
  }
  writeFileSync(join(base, 'reference-check.json'), JSON.stringify(report, null, 2))
  return report
}
