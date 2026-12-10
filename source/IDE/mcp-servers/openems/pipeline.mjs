/**
 * The signal-integrity pipeline (phase 5), as plain functions the MCP server
 * and the headless checks both call:
 *
 *   board (.kicad_pcb)
 *     -> board_rf.py inspect (KiCAD's Python): nets, track ends, stackup, any
 *        Simulation_Port footprints, in the board frame (mm, y up, origin at
 *        the outline's lower-left corner)
 *     -> board_rf.py slice (KiCAD's Python): a region of the board cut out,
 *        copper rasters per layer, gerbers and drills through kicad-cli, the
 *        stackup, the ports, and a check that each port sits on a trace over
 *        a solid reference plane
 *     -> simulation.json (written here from the tool's arguments)
 *     -> run_ems.py (the IDE's own Python): gerber2ems with its gerbv step
 *        replaced by the rasters, lumped ports, openEMS's FDTD solve, then
 *        <name>.sparams.json, the report the window opens
 *
 * Every external program runs as a separate process in the run's folder.
 * Nothing is linked: openEMS stays GPL code in its own process, as Elmer does.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** Defaults the agent can override; every one of them is echoed in the report. */
export const DEFAULTS = {
  f_start_Hz: 5e7,
  f_stop_Hz: 5e9,
  max_steps: 40000,
  pixel_um: 10,
  /** The finest mesh cell near the traces, in µm, and how many cells across each dielectric. */
  cell_um: 50,
  inter_layers: 8,
  /** Board kept behind each port and beside the ports when no region is given, mm. */
  lead_mm: 1.5,
  margin_mm: 3,
  port_width_mm: 0.25,
  port_length_um: 750,
  impedance: 50,
  timeout_s: 1800,
  /** The raster's longest side, in pixels; the pixel size grows for a larger region. */
  max_raster_px: 4000,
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

export function tail(text, n = 20) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/memory leak of type/.test(l))
    .slice(-n)
    .join('\n')
}

export class OpenemsError extends Error {
  constructor(message, stage, output = null) {
    super(message)
    this.name = 'OpenemsError'
    this.stage = stage
    this.output = output
  }
}

/** The tools the pipeline needs, from the environment the launch recipe set. */
export function toolsFromEnv(env = process.env) {
  return {
    openemsDir: env.PALLAS_OPENEMS_DIR || null,
    python: env.PALLAS_OPENEMS_PYTHON || null,
    kicadPython: env.PALLAS_KICAD_PYTHON || null,
    kicadSite: env.PALLAS_KICAD_SITE || null,
    kicadCli: env.PALLAS_KICAD_CLI || null,
    workspace: env.PALLAS_WORKSPACE || process.cwd(),
    /** A folder the plotting library may write its font cache to (the vendor sandbox forbids the home folder). */
    mplDir: env.PALLAS_MPL_DIR || null,
    /** Gmsh (installed with Elmer), which turns a STEP body into the surface mesh the field solver reads (phase 4′′′). */
    gmsh: env.PALLAS_GMSH_EXE || null,
  }
}

/** The environment the IDE's own Python runs in: the solver's DLLs on the path, no user site-packages, a plotting backend with no window. */
export function pythonEnv(tools, extra = {}) {
  // PYTHONNOUSERSITE keeps the person's own user site-packages (%APPDATA%\Python) out of the IDE's Python (measured 2026-10-12: it shadowed the IDE's numpy).
  const env = { PALLAS_OPENEMS_DIR: tools.openemsDir, MPLBACKEND: 'Agg', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', PATH: `${tools.openemsDir};${process.env.PATH ?? ''}`, ...extra }
  if (tools.mplDir) {
    mkdirSync(tools.mplDir, { recursive: true })
    env.MPLCONFIGDIR = tools.mplDir
  }
  return env
}

export function absIn(workspace, p) {
  return isAbsolute(p) ? p : resolve(workspace, p)
}

/** `openems/output/<name>` in the workspace, made if missing. */
export function runDir(workspace, name) {
  const clean = String(name).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'signal'
  const dir = join(workspace, 'openems', 'output', clean)
  mkdirSync(dir, { recursive: true })
  return { dir, name: clean }
}

export function kicadEnv(tools) {
  const env = { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
  if (tools.kicadSite) env.PYTHONPATH = tools.kicadSite
  return env
}

/* ---------------- the board ---------------- */

/** What the agent needs to choose ports: nets with their ends, the stackup, existing port footprints. Writes board.json. */
export async function inspectBoard(spec, tools, dir, log) {
  const file = absIn(tools.workspace, spec.board)
  if (!existsSync(file)) throw new OpenemsError(`The board file ${file} does not exist.`, 'board')
  if (!/\.kicad_pcb$/i.test(file)) throw new OpenemsError(`${file} is not a .kicad_pcb.`, 'board')
  if (!tools.kicadPython) throw new OpenemsError('Reading a KiCAD board needs KiCAD’s Python, and KiCAD is not ready on this machine.', 'board')
  const out = join(dir, 'board.json')
  const r = await runProcess(tools.kicadPython, [join(here, 'board_rf.py'), 'inspect', file, out], { cwd: dir, env: kicadEnv(tools), timeoutS: 300, onLine: log })
  const errLine = r.out.split(/\r?\n/).find((l) => l.startsWith('BOARD_RF_ERROR'))
  if (r.code !== 0 || errLine || !existsSync(out)) {
    throw new OpenemsError(`KiCAD’s Python could not read the board: ${errLine ? errLine.slice('BOARD_RF_ERROR '.length) : r.error ?? `exit code ${r.code}`}`, 'board', tail(r.out))
  }
  return JSON.parse(readFileSync(out, 'utf8'))
}

/* ---------------- ports and the region ---------------- */

const ROTS = [0, 90, 180, 270]

/** Fill in what a port left out from the board: the track width at that point and the direction the track leaves it. */
function completePort(p, i, board, notes) {
  // The solver's port is always SP<n> in the order given: gerber2ems reads the number out of the name, and a name like "TX_IN" stopped a run (measured 2026-10-12). The agent's own name stays as the label.
  const port = { name: `SP${i + 1}`, label: p.name && p.name !== `SP${i + 1}` ? String(p.name) : null, x: Number(p.x), y: Number(p.y), rot: p.rot === undefined || p.rot === null ? null : ((Math.round(Number(p.rot) / 90) * 90) % 360 + 360) % 360, layer: Number(p.layer ?? 0), plane: Number(p.plane ?? 1), width_mm: p.width_mm === undefined ? null : Number(p.width_mm), impedance: Number(p.impedance ?? DEFAULTS.impedance), excite: Boolean(p.excite) }
  if (!Number.isFinite(port.x) || !Number.isFinite(port.y)) throw new OpenemsError(`Port ${port.name} needs x and y in board mm.`, 'ports')
  const layers = board.copper_layers ?? []
  if (port.layer < 0 || port.layer >= layers.length) throw new OpenemsError(`Port ${port.name}: layer ${port.layer} is not one of the board's ${layers.length} copper layers (0 is ${layers[0]}).`, 'ports')
  if (port.plane < 0 || port.plane >= layers.length || port.plane === port.layer) throw new OpenemsError(`Port ${port.name}: plane ${port.plane} must be another copper layer than layer ${port.layer}.`, 'ports')
  // A track end within 0.1 mm on the port's layer gives the width and the direction.
  const lname = layers[port.layer]
  let best = null
  for (const net of board.nets ?? []) {
    for (const e of net.ends ?? []) {
      if (e.layer !== lname) continue
      const d = Math.hypot(e.x - port.x, e.y - port.y)
      if (d <= 0.1 && (!best || d < best.d)) best = { d, e, net: net.net }
    }
  }
  if (best) {
    port.net = best.net
    if (port.width_mm === null) port.width_mm = best.e.width_mm
    if (port.rot === null) port.rot = best.e.port_rot_along_track
  }
  if (port.width_mm === null) {
    port.width_mm = DEFAULTS.port_width_mm
    notes.push(`port ${port.name}: no track end within 0.1 mm on ${lname}, so the port is ${DEFAULTS.port_width_mm} mm wide; give width_mm for the trace's real width`)
  }
  if (port.rot === null) throw new OpenemsError(`Port ${port.name}: give rot (0, 90, 180 or 270: the direction the port points along the trace), or place it on a track end so it can be read from the board.`, 'ports')
  if (!ROTS.includes(port.rot)) throw new OpenemsError(`Port ${port.name}: rot must be 0, 90, 180 or 270.`, 'ports')
  return port
}

/** The region: the ports' bounding box, grown by the lead behind each port and the margin elsewhere, clamped to the board. */
function regionFor(ports, board, spec, notes) {
  const [bw, bh] = board.bbox_mm
  if (Array.isArray(spec.region_mm) && spec.region_mm.length === 4) {
    const r = spec.region_mm.map(Number)
    return [Math.max(0, Math.min(r[0], r[2])), Math.max(0, Math.min(r[1], r[3])), Math.min(bw, Math.max(r[0], r[2])), Math.min(bh, Math.max(r[1], r[3]))]
  }
  const lead = Number(spec.lead_mm ?? DEFAULTS.lead_mm)
  const margin = Number(spec.margin_mm ?? DEFAULTS.margin_mm)
  let x0 = Math.min(...ports.map((p) => p.x)) - margin
  let x1 = Math.max(...ports.map((p) => p.x)) + margin
  let y0 = Math.min(...ports.map((p) => p.y)) - margin
  let y1 = Math.max(...ports.map((p) => p.y)) + margin
  for (const p of ports) {
    // Behind the port is opposite to where it points: rot 270 points +x, so behind is -x.
    if (p.rot === 270) x0 = Math.min(x0, p.x - lead)
    if (p.rot === 90) x1 = Math.max(x1, p.x + lead)
    if (p.rot === 0) y0 = Math.min(y0, p.y - lead)
    if (p.rot === 180) y1 = Math.max(y1, p.y + lead)
  }
  const r = [Math.max(0, x0), Math.max(0, y0), Math.min(bw, x1), Math.min(bh, y1)]
  notes.push(`region chosen from the ports: ${r.map((v) => v.toFixed(2)).join(', ')} mm (lead ${lead} mm behind each port, ${margin} mm around); give region_mm to set it yourself`)
  return r
}

/* ---------------- the run ---------------- */

/**
 * The whole pipeline. `args` as the tool receives them: name, board, ports,
 * and the optional region, sweep, mesh and port settings.
 */
export async function simulate(args, tools, log) {
  if (!tools.python || !tools.openemsDir) throw new OpenemsError('openEMS and the IDE’s Python for it are not ready on this machine.', 'setup')
  const { dir, name } = runDir(tools.workspace, args.name)
  const notes = []
  const t = {}
  let t0 = Date.now()
  const board = await inspectBoard({ board: args.board }, tools, dir, log)
  t.inspect = Date.now() - t0
  if (!Array.isArray(args.ports) || args.ports.length === 0) throw new OpenemsError('Give at least one port: {x, y, rot, layer, plane} in board mm.', 'ports')
  if (args.ports.length > 8) throw new OpenemsError('At most 8 ports in one run.', 'ports')
  const ports = args.ports.map((p, i) => completePort(p, i, board, notes))
  if (!ports.some((p) => p.excite)) {
    ports[0].excite = true
    if (args.excite_all) for (const p of ports) p.excite = true
  }
  const region = regionFor(ports, board, args, notes)
  const regionW = region[2] - region[0]
  const regionH = region[3] - region[1]
  if (!(regionW > 0.5) || !(regionH > 0.5)) throw new OpenemsError(`The region ${region.join(', ')} mm is too small or outside the board (${board.bbox_mm.join(' by ')} mm).`, 'ports')
  let pixel = Number(args.pixel_um ?? DEFAULTS.pixel_um)
  const minPixel = (Math.max(regionW, regionH) * 1000) / DEFAULTS.max_raster_px
  if (pixel < minPixel) {
    pixel = Math.ceil(minPixel)
    notes.push(`pixel size raised to ${pixel} µm so the raster stays within ${DEFAULTS.max_raster_px} pixels`)
  }
  const portLengthUm = Number(args.port_length_um ?? DEFAULTS.port_length_um)

  // 1. The slice: rasters, gerbers, drills, the stackup and the port positions, with the port checks.
  const spec = {
    name,
    kicad_cli: tools.kicadCli,
    pixel_um: pixel,
    region_mm: region,
    cut_behind_ports: args.port_kind !== 'msl',
    ports: ports.map((p) => ({ name: p.name, x: p.x, y: p.y, rot: p.rot, layer: p.layer, plane: p.plane, width_um: p.width_mm * 1000, length_um: portLengthUm })),
  }
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec, null, 1))
  t0 = Date.now()
  const boardFile = absIn(tools.workspace, args.board)
  const s = await runProcess(tools.kicadPython, [join(here, 'board_rf.py'), 'slice', boardFile, dir, join(dir, 'spec.json')], { cwd: dir, env: kicadEnv(tools), timeoutS: 600, onLine: (l) => (/memory leak of type/.test(l) ? null : log(l)) })
  t.slice = Date.now() - t0
  const sliceErr = s.out.split(/\r?\n/).find((l) => l.startsWith('BOARD_RF_ERROR'))
  if (s.code !== 0 || sliceErr || !existsSync(join(dir, 'slice.json'))) {
    throw new OpenemsError(`KiCAD’s Python could not cut the slice: ${sliceErr ? sliceErr.slice('BOARD_RF_ERROR '.length) : s.error ?? `exit code ${s.code}`}`, 'slice', tail(s.out))
  }
  const slice = JSON.parse(readFileSync(join(dir, 'slice.json'), 'utf8'))
  for (const n of slice.notes ?? []) notes.push(n)
  const problems = (slice.port_checks ?? []).flatMap((c) => c.problems.map((p) => `${c.name}: ${p}`))
  if (problems.length && !args.force) {
    throw new OpenemsError(`The ports are not usable as placed: ${problems.join('; ')}. Move the port (the reference plane must be solid under it and it must sit on the trace), or pass force: true to run anyway and read the result as unreliable.`, 'ports')
  }
  if (problems.length) notes.push(`run forced despite port problems: ${problems.join('; ')}`)
  const fabFiles = readdirSync(join(dir, 'fab'))
  if (!fabFiles.some((f) => /Edge_Cuts\.gbr$/.test(f)) || !fabFiles.some((f) => /-PTH\.drl$/.test(f))) {
    throw new OpenemsError(`kicad-cli did not export the gerbers or the drill file into ${join(dir, 'fab')} (${fabFiles.join(', ') || 'empty'}).`, 'slice', JSON.stringify(slice.exports ?? {}).slice(0, 1200))
  }

  // 2. The solver's configuration, from the arguments.
  const fStart = Number(args.f_start_Hz ?? DEFAULTS.f_start_Hz)
  const fStop = Number(args.f_stop_Hz ?? DEFAULTS.f_stop_Hz)
  if (!(fStart > 0) || !(fStop > fStart)) throw new OpenemsError('f_start_Hz and f_stop_Hz must be positive with stop above start.', 'config')
  const cell = Number(args.cell_um ?? DEFAULTS.cell_um)
  const config = {
    format_version: '1.3',
    frequency: { start: fStart, stop: fStop },
    max_steps: Number(args.max_steps ?? DEFAULTS.max_steps),
    pixel_size: pixel,
    ports: ports.map((p) => ({ name: p.name, label: p.label, width: p.width_mm * 1000, length: portLengthUm, impedance: p.impedance, layer: p.layer, plane: p.plane, excite: p.excite })),
    traces: [],
    differential_pairs: [],
    grid: {
      inter_layers: Number(args.inter_layers ?? DEFAULTS.inter_layers),
      optimal: cell,
      diagonal: cell,
      perpendicular: Math.max(cell, 200),
      max: 500,
      margin: { xy: 1500, z: 2000, from_trace: false },
      cell_ratio: { xy: 1.2, z: 1.5 },
    },
  }
  if (Array.isArray(args.traces) && args.traces.length) {
    config.traces = args.traces.map((pair) => ({ start: Number(pair[0]), stop: Number(pair[1]), nets: ports[Number(pair[0])]?.net ? [ports[Number(pair[0])].net] : [] }))
  } else if (ports.length === 2) config.traces = [{ start: 0, stop: 1, nets: ports[0].net ? [ports[0].net] : [] }]
  if (Array.isArray(args.differential_pairs) && args.differential_pairs.length) {
    config.differential_pairs = args.differential_pairs.map((q) => ({ start_p: Number(q[0]), stop_p: Number(q[1]), start_n: Number(q[2]), stop_n: Number(q[3]) }))
  }
  for (const tr of config.traces) if (tr.start >= ports.length || tr.stop >= ports.length) throw new OpenemsError(`traces name port ${Math.max(tr.start, tr.stop)}, but there are ${ports.length} ports.`, 'config')
  writeFileSync(join(dir, 'simulation.json'), JSON.stringify(config, null, 1))

  // 3. The solve, on the IDE's own Python.
  const kind = args.port_kind === 'msl' ? 'msl' : 'lumped'
  // Phase 4′′′c: the walls and a far-field box, applied to gerber2ems's own run by run_ems.py just before the solve.
  const extras = {}
  if (args.walls) {
    const words = { open: 'PML_8', absorbing: 'PML_8', pml: 'PML_8', mur: 'MUR', metal: 'PEC', pec: 'PEC', magnetic: 'PMC', pmc: 'PMC' }
    const list = Array.isArray(args.walls) ? args.walls : Array(6).fill(args.walls)
    if (list.length !== 6) throw new OpenemsError('walls as a list needs six entries: x min, x max, y min, y max, z min, z max.', 'config')
    extras.walls = list.map((w) => {
      const s = String(w).trim()
      if (/^PML_\d+$/i.test(s) || /^(PEC|PMC|MUR)$/i.test(s)) return s.toUpperCase()
      if (!words[s.toLowerCase()]) throw new OpenemsError(`walls: "${s}" is not a wall (open, mur, metal, magnetic, or the solver's PEC, PMC, MUR, PML_8).`, 'config')
      return words[s.toLowerCase()]
    })
    notes.push(`walls ${extras.walls.join('/')} (given; gerber2ems's default is Mur on every face)`)
  }
  if (args.far_field) {
    extras.far_field = { frequencies_Hz: Array.isArray(args.far_field_Hz) && args.far_field_Hz.length ? args.far_field_Hz.map(Number) : [(fStart + fStop) / 2] }
    // The recording box needs cells between the slice and the absorber (measured 2026-11-06: gerber2ems's 2 mm margin left "not enough lines in some direction"), so the margins grow.
    config.grid.margin = { xy: Math.max(config.grid.margin.xy, 6000), z: Math.max(config.grid.margin.z, 8000), from_trace: false }
    writeFileSync(join(dir, 'simulation.json'), JSON.stringify(config, null, 1))
    notes.push(`the far field of the slice is read through the solver's own transform at ${extras.far_field.frequencies_Hz.map((v) => `${(v / 1e9).toFixed(3)} GHz`).join(', ')}: the radiated power with the port driving the trace; the air around the slice grew to 6 mm beside and 8 mm above and below for the recording box, at the trace's own fine cells (measured 2026-11-06: 1.8 million cells and more than 30 minutes on a 9 mm trace), so the time budget is an hour here; for a board's radiation the field run with the board as a body is the cheaper path`)
  }
  const env = pythonEnv(tools, { PALLAS_PORT_KIND: kind, ...(Object.keys(extras).length ? { PALLAS_EMS_EXTRAS: JSON.stringify(extras) } : {}) })
  const timeoutS = Number(args.timeout_s ?? (extras.far_field ? 3600 : DEFAULTS.timeout_s))
  t0 = Date.now()
  const r = await runProcess(tools.python, [join(here, 'run_ems.py'), dir, name], { cwd: dir, env, timeoutS, onLine: (l) => (/Timestep:|RUN_EMS|ERRO|Error|Warning: Max|Grid line count|Time for/.test(l) ? log(l) : null) })
  t.solve = Date.now() - t0
  const okLine = r.out.split(/\r?\n/).find((l) => l.startsWith('RUN_EMS_OK '))
  const errLine = r.out.split(/\r?\n/).find((l) => l.startsWith('RUN_EMS_ERROR'))
  const reportFile = join(dir, `${name}.sparams.json`)
  if (!okLine || errLine || r.code !== 0 || !existsSync(reportFile)) {
    const why = errLine ? errLine.slice('RUN_EMS_ERROR '.length) : r.killed ? `timed out after ${timeoutS} s` : r.error ?? `exit code ${r.code}`
    throw new OpenemsError(`The field solve did not finish: ${why}`, 'solve', tail(r.out, 30))
  }
  const report = JSON.parse(readFileSync(reportFile, 'utf8'))
  report.name = name
  report.port_kind = kind
  report.board = { file: boardFile, bbox_mm: board.bbox_mm, thickness_mm: board.thickness_mm, copper_layers: board.copper_layers }
  report.ports_in = ports
  report.timings_s = { ...(report.timings_s ?? {}), inspect: t.inspect / 1000, slice: t.slice / 1000, solve: t.solve / 1000 }
  report.notes = [...notes, ...(report.notes ?? [])]
  const files = { report: reportFile, report_rel: relative(tools.workspace, reportFile).replace(/\\/g, '/'), slice: join(dir, 'slice.json'), config: join(dir, 'simulation.json'), fab: join(dir, 'fab') }
  const results = join(dir, 'ems', 'results')
  if (existsSync(results)) for (const f of readdirSync(results)) files[f] = join(results, f)
  if (existsSync(join(dir, 'ems', 'openems.log'))) files.log = join(dir, 'ems', 'openems.log')
  report.files = files
  writeFileSync(reportFile, JSON.stringify(report))
  return report
}

/** A finished run's report, by name. */
export function readRun(tools, name) {
  const { dir, name: clean } = runDir(tools.workspace, name)
  const file = join(dir, `${clean}.sparams.json`)
  if (!existsSync(file)) throw new OpenemsError(`There is no finished run named "${clean}" (no ${file}).`, 'read')
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** What the agent gets back: the report without its curves, which the window draws. */
export function brief(report) {
  const { s, z, delay, frequencies_Hz, line, power_check, far_field, ...rest } = report
  const curves = Object.keys(s ?? {})
  const lineBrief = line ? Object.fromEntries(Object.entries(line).filter(([k]) => k !== 'z0_vs_f')) : undefined
  const pc = power_check ? Object.fromEntries(Object.entries(power_check).filter(([k]) => k !== 'ports')) : null
  const ff = far_field ? { ...far_field, cuts: (far_field.cuts ?? []).map((c) => ({ f_Hz: c.f_Hz, phi_deg: c.phi_deg, max_dBi: Math.max(...c.dBi) })), theta_deg: undefined } : undefined
  return { ...rest, line: lineBrief, power_check: pc, far_field: ff, curves, delays: Object.fromEntries(Object.entries(delay ?? {}).map(([k, v]) => [k, { median_ns: v.median_ns, min_ns: v.min_ns, max_ns: v.max_ns }])) }
}
