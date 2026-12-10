/**
 * The IDE's own openEMS MCP server (phase 5). Three file-based tools, every
 * file under `openems/output/<run>/` in the workspace:
 *
 * - `openems_board_ports`: what a signal-integrity run needs from a KiCAD
 *   board, read with KiCAD's own Python: the nets with their track ends (where
 *   a port can go, with the trace width and the direction a port should point),
 *   the stackup, and any Simulation_Port footprints already on the board.
 * - `openems_simulate`: the whole pipeline. A region of the board is cut out
 *   with its copper rasterised per layer, each port is checked to sit on a
 *   trace over a solid reference plane, gerber2ems builds the geometry and the
 *   mesh, openEMS solves the fields, and the result comes back as S-parameters,
 *   the impedance the line shows, its characteristic impedance against the
 *   textbook microstrip value, a power-balance check and the report file the
 *   window opens as plots.
 * - `openems_results`: a finished run's report, read back.
 *
 * KiCAD's Python, kicad-cli and the IDE's own Python run as separate
 * processes, never linked. Both vendor harnesses spawn this server beside the
 * KiCAD, plan, ngspice and Elmer servers, under Electron as Node from the IDE
 * folder, so `@modelcontextprotocol/sdk` resolves from the IDE's node_modules.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { DEFAULTS_F, KINDS, briefField, readFieldRun, runFieldRun, runGeometry, runRaw } from './field.mjs'
import { MATERIAL_NAMES } from './materials.mjs'
import { DEFAULTS, OpenemsError, brief, inspectBoard, readRun, runDir, simulate, toolsFromEnv } from './pipeline.mjs'
import { REFERENCE_CASES, runReferenceField } from './reference.mjs'

const tools = toolsFromEnv()
const server = new McpServer({ name: 'pallas_openems', version: '0.1.0' })

function log(line) {
  process.stderr.write(`${line}\n`)
}

function ok(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] }
}

function fail(err) {
  const e = err instanceof OpenemsError ? err : null
  const text = e ? `${e.message}${e.output ? `\n\nLast output:\n${e.output}` : ''}` : err instanceof Error ? err.message : String(err)
  return { content: [{ type: 'text', text: JSON.stringify({ ok: false, stage: e?.stage ?? 'unknown', error: text }, null, 2) }], isError: true }
}

const runName = z.string().min(1).max(40).describe('The run name; files go to openems/output/<name>/ in the workspace')

server.registerTool(
  'openems_board_ports',
  {
    title: 'Read a KiCAD board for a signal-integrity run',
    description:
      'Read what a field simulation needs from a KiCAD board, with KiCAD’s own Python: the board frame (mm, x right, y up, origin at the outline’s lower-left corner), the copper layers in stackup order (index 0 is the top), the dielectrics (from the board’s stackup, or a stated default from its thickness), every net that has tracks with its length per layer and its ends (each end with the layer, the track width, the pad it sits on and the rotation a port there should have to point along the track), and any Simulation_Port footprints already placed. Saves board.json in the run folder. Read it first, then choose two ports on the trace you want: its two ends, or two points on a straight segment, both on the same layer over a solid reference plane.',
    inputSchema: {
      board: z.string().describe('Path of the .kicad_pcb (absolute, or relative to the workspace)'),
      name: runName.optional().describe('Run name (default: the board’s file name)'),
    },
  },
  async ({ board, name }) => {
    try {
      const run = name ?? board.replace(/\\/g, '/').split('/').pop().replace(/\.kicad_pcb$/i, '')
      const { dir, name: clean } = runDir(tools.workspace, run)
      const b = await inspectBoard({ board }, tools, dir, log)
      const nets = (b.nets ?? []).map((n) => ({ net: n.net, length_mm: n.length_mm, segments: n.segments, vias: n.vias, ends: (n.ends ?? []).slice(0, 8), ends_total: n.ends_total }))
      return ok({
        ok: true,
        run: clean,
        board_json: join(dir, 'board.json'),
        frame: b.frame,
        bbox_mm: b.bbox_mm,
        thickness_mm: b.thickness_mm,
        copper_layers: b.copper_layers,
        stackup: b.stackup,
        stackup_source: b.stackup_source,
        zones: b.zones,
        simulation_ports: b.simulation_ports,
        nets,
        nets_total: b.nets_total,
        notes: b.notes,
        next:
          b.zones === 0
            ? 'This board has no copper pours, so there is no reference plane under any trace: a microstrip simulation needs one. Say so; add a ground pour under the trace in KiCAD before simulating.'
            : 'Pick the trace and two points on it (its ends, or two points on one straight segment, with the port rotation pointing along the trace towards the other port), then call openems_simulate with those ports. Each port must sit over a solid plane on its reference layer; the run checks and refuses otherwise.',
      })
    } catch (err) {
      return fail(err)
    }
  },
)

const port = z.object({
  name: z.string().max(24).optional().describe('A label for the port in the report (e.g. "TX at J2"); the solver’s own port names are always SP1, SP2, … in the order given'),
  x: z.number().describe('Position in board mm (x right)'),
  y: z.number().describe('Position in board mm (y up)'),
  rot: z.number().optional().describe('Where the port points along the trace, towards the other port: 0 is +y, 90 is -x, 180 is -y, 270 is +x. Read from the track end when the port sits on one (port_rot_along_track)'),
  layer: z.number().int().min(0).optional().describe('Copper layer index of the trace (default 0, the top)'),
  plane: z.number().int().min(0).optional().describe('Copper layer index of the reference plane under it (default 1)'),
  width_mm: z.number().positive().optional().describe('Trace width at the port (default: the track end’s width, else 0.25)'),
  impedance: z.number().positive().optional().describe(`Port impedance in ohm (default ${DEFAULTS.impedance})`),
  excite: z.boolean().optional().describe('Drive this port (default: only the first port; S-parameters come from driven ports)'),
})

server.registerTool(
  'openems_simulate',
  {
    title: 'Simulate a trace with openEMS',
    description:
      'Run a signal-integrity simulation of one trace (or a few ports) on a KiCAD board with openEMS’s FDTD solver, through gerber2ems. A region around the ports is cut out of the board (the copper of every layer rasterised from the board file, the trace cut at each port, 1.5 mm of board kept behind it), each port is checked to sit on the trace over a solid reference plane, a lumped port of the port impedance is placed between the trace end and the plane, and the fields are solved over the sweep. Back come the S-parameters in dB, the impedance seen at each driven port, the trace delay, the line’s characteristic impedance and effective permittivity against the closed-form microstrip value for the same width, height and permittivity, a power-balance check (reflected plus transmitted power must not exceed the input, or the result is not to be trusted), the solver’s convergence note, and the report file the IDE opens as plots. Runs in seconds for a short trace at the defaults; a long trace or a fine mesh takes minutes.',
    inputSchema: {
      name: runName,
      board: z.string().describe('Path of the .kicad_pcb (absolute, or relative to the workspace)'),
      ports: z.array(port).min(1).max(8).describe('The ports, in board mm. Two ports at the ends of a trace is the usual run'),
      region_mm: z.array(z.number()).length(4).optional().describe('The slice of the board to simulate, [x0, y0, x1, y1] in board mm (default: around the ports, with lead_mm behind each and margin_mm around)'),
      lead_mm: z.number().positive().optional().describe(`Board kept behind each port when the region is chosen automatically (default ${DEFAULTS.lead_mm})`),
      margin_mm: z.number().positive().optional().describe(`Board kept around the ports when the region is chosen automatically (default ${DEFAULTS.margin_mm})`),
      f_start_Hz: z.number().positive().optional().describe(`Sweep start (default ${DEFAULTS.f_start_Hz / 1e6} MHz)`),
      f_stop_Hz: z.number().positive().optional().describe(`Sweep stop (default ${DEFAULTS.f_stop_Hz / 1e9} GHz)`),
      max_steps: z.number().int().positive().optional().describe(`Solver step budget (default ${DEFAULTS.max_steps}); the solver stops earlier once the field energy has decayed`),
      pixel_um: z.number().positive().optional().describe(`Raster pixel in µm (default ${DEFAULTS.pixel_um}; raised when the region is large)`),
      cell_um: z.number().positive().optional().describe(`Finest mesh cell near the traces in µm (default ${DEFAULTS.cell_um}; about a fifth of the trace width is right)`),
      inter_layers: z.number().int().min(2).max(40).optional().describe(`Mesh cells across each dielectric (default ${DEFAULTS.inter_layers})`),
      traces: z.array(z.array(z.number().int().min(0)).length(2)).optional().describe('Port pairs that form one trace each, as [from, to] indexes (default: [0, 1] when there are two ports)'),
      differential_pairs: z.array(z.array(z.number().int().min(0)).length(4)).optional().describe('Differential pairs as [start_p, stop_p, start_n, stop_n] port indexes'),
      excite_all: z.boolean().optional().describe('Drive every port in turn for the full S-matrix (default: only the first port, one solve)'),
      port_kind: z.enum(['lumped', 'msl']).optional().describe('lumped (default; works on any stackup) or msl, gerber2ems’s own microstrip port, which holds only on thin dielectrics'),
      force: z.boolean().optional().describe('Run even when a port check fails (the result is then unreliable and says so)'),
      timeout_s: z.number().positive().max(7200).optional().describe(`Solver budget in seconds (default ${DEFAULTS.timeout_s})`),
      walls: z.union([z.enum(['open', 'mur', 'metal', 'magnetic']), z.array(z.string()).length(6)]).optional().describe('The six walls of the slice’s box (x min, x max, y min, y max, z min, z max): open (absorbing), mur (gerber2ems’s default), metal or magnetic; one word for all or a list of six'),
      far_field: z.boolean().optional().describe('Also record the slice’s far field through the solver’s own transform: the radiated power and directivity with the port driving the trace (the board’s own radiation), in the report’s far_field'),
      far_field_Hz: z.array(z.number().positive()).max(8).optional().describe('With far_field: the frequencies to read it at (default: the band centre)'),
    },
  },
  async (args) => {
    try {
      const report = await simulate(args, tools, log)
      return ok({ ...brief(report), open: 'The IDE opens the report as S-parameter and impedance plots; the person sees it beside this conversation.' })
    } catch (err) {
      return fail(err)
    }
  },
)

server.registerTool(
  'openems_results',
  {
    title: 'Read a finished openEMS run',
    description: 'Read back the report of a finished run by name: the S-parameters’ key numbers, the impedance, the line parameters, the power check and the files, without re-solving.',
    inputSchema: { name: runName },
  },
  async ({ name }) => {
    try {
      return ok(brief(readRun(tools, name)))
    } catch (err) {
      return fail(err)
    }
  },
)

/* ---------------- phase 4′′′: the general field run, on request only ---------------- */

const mm3 = (what) => z.array(z.number()).length(3).describe(what)

const fieldBody = z
  .object({
    name: z.string().min(1).max(40),
    material: z.string().optional().describe(`A table material (${MATERIAL_NAMES.join(', ')}; metals are perfect conductors unless thickness_um or sheet is given) or "custom" with the values below (default pec)`),
    epsilon: z.number().min(1).optional().describe('Relative permittivity of a dielectric (overrides the table)'),
    kappa_S_m: z.number().min(0).optional().describe('Conductivity of a lossy dielectric in S/m, the solver’s own loss input (a loss tangent is yours to convert, κ = tan δ · 2π · f · ε0 · εr, and to say so)'),
    mue: z.number().min(1).optional().describe('Relative permeability (default 1)'),
    density: z.number().positive().optional().describe('Density in kg/m³ (needed for an absorption readout)'),
    conductivity_S_m: z.number().positive().optional().describe('Conductivity of a metal in S/m, for a conducting sheet with loss'),
    thickness_um: z.number().positive().optional().describe('Thickness of a conducting sheet in µm (makes a table metal a lossy sheet instead of a perfect conductor)'),
    sheet: z.boolean().optional().describe('Model a table metal as a conducting sheet with its loss (35 µm unless thickness_um says otherwise)'),
    poles: z.array(z.object({ eps_delta: z.number().optional(), relax_s: z.number().optional(), eps_plasma_Hz: z.number().optional(), pole_Hz: z.number().optional() })).max(8).optional().describe('Dispersive poles: Debye {eps_delta, relax_s} or Lorentz {eps_plasma_Hz, pole_Hz, relax_s}'),
    voxel_file: z.string().optional().describe('A voxel material file (HDF5) in place of a shape and material: the solver’s own phantom format'),
    voxel_scale: z.number().positive().optional(),
    box: z.array(z.number()).length(6).optional().describe('[x0, y0, z0, x1, y1, z1] in mm; a zero-thickness box is a sheet or a line of metal'),
    sphere: z.array(z.number()).length(4).optional().describe('[x, y, z, radius] in mm'),
    shell_mm: z.number().positive().optional().describe('With sphere: a spherical shell of this thickness instead of a solid sphere'),
    cylinder: z.object({ start: mm3('Axis start [x, y, z] mm'), stop: mm3('Axis end [x, y, z] mm'), radius: z.number().positive(), shell_mm: z.number().positive().optional().describe('A cylindrical shell of this thickness instead of a solid cylinder') }).optional(),
    polygon: z.object({ points: z.array(z.array(z.number()).length(2)).min(3).max(4000).describe('[[u, v], ...] in the plane normal to axis'), axis: z.enum(['x', 'y', 'z']).optional().describe('The extrusion axis (default z)'), z: z.number().optional().describe('Where the polygon sits on its axis (default 0)'), thickness: z.number().min(0).optional().describe('Extruded this far along the axis; 0 for a flat sheet') }).optional(),
    wire: z.object({ points: z.array(mm3('[x, y, z] mm')).min(2).max(2000), radius: z.number().min(0).optional().describe('Wire radius in mm; 0 for a one-cell line') }).optional(),
    file: z.string().optional().describe('A STEP, BREP, IGES, STL or PLY file (STEP through Gmsh, which needs Elmer installed); absolute, or relative to the workspace'),
    board: z.string().optional().describe('A .kicad_pcb: its copper as polygons at the stackup heights and its outline as one dielectric slab'),
    board_layers: z.array(z.string()).optional().describe('With board: only these copper layers (default all)'),
    board_region_mm: z.array(z.number()).length(4).optional().describe('With board: only the copper inside [x0, y0, x1, y1] in the board frame'),
    offset: mm3('[dx, dy, dz] mm added to the body’s position').optional(),
    rotate: z.object({ axis: z.enum(['x', 'y', 'z']), degrees: z.number() }).optional().describe('Rotate about the origin before the offset'),
    scale: mm3('[sx, sy, sz] about the origin').optional(),
    priority: z.number().int().optional().describe('Where bodies overlap the higher priority wins (default 10 for metals, 1 for dielectrics)'),
    mesh_mm: z.number().positive().optional().describe('Finest mesh cell inside or around this body'),
    mesh_across: z.number().int().min(2).max(40).optional().describe('Cells across the thinnest side of a dielectric slab (default 4 for a board)'),
    mesh_edges: z.string().optional().describe('For a flat metal: the axes to apply the metal-edge rule on (default: the sheet’s own axes)'),
  })
  .describe('One body: a name, a material, and exactly one of box, sphere, cylinder, polygon, wire, file or board')

const fieldPort = z.object({
  kind: z.enum(['lumped', 'msl', 'stripline', 'cpw', 'rect_wg', 'circ_wg', 'coax', 'curve']).describe('lumped (a resistor across a gap, any structure), msl (microstrip), stripline, cpw (coplanar), rect_wg and circ_wg (waveguide modes), coax, curve (a lumped port along a path)'),
  start: mm3('One corner of the port box [x, y, z] mm (a lumped port spans the gap from start to stop)'),
  stop: mm3('The other corner [x, y, z] mm'),
  direction: z.enum(['x', 'y', 'z']).optional().describe('lumped: the axis the voltage is across; lines, coax and waveguides: the axis the wave travels along'),
  excite_dir: z.enum(['x', 'y', 'z']).optional().describe('msl, stripline, cpw: the axis from the line to its reference plane'),
  impedance: z.number().positive().optional().describe('lumped and curve: the resistor in ohm (default 50)'),
  ref_impedance: z.number().positive().optional().describe('Reference impedance for the S-parameters of a line or waveguide port (default: the port’s own, extracted from its fields)'),
  excite: z.boolean().optional().describe('Drive this port (default: the first port only; excite_all drives each in turn)'),
  label: z.string().max(24).optional(),
  metal: z.string().optional().describe('msl, stripline, cpw, coax: the name of the conductor body the port belongs to'),
  dielectric: z.string().optional().describe('coax: the name of the dielectric body between the conductors'),
  height_mm: z.number().positive().optional().describe('stripline: strip to each ground plane'),
  gap_width_mm: z.number().positive().optional().describe('cpw: the gap beside the centre strip'),
  a_mm: z.number().positive().optional().describe('rect_wg: the guide’s inner width'),
  b_mm: z.number().positive().optional().describe('rect_wg: the guide’s inner height'),
  radius_mm: z.number().positive().optional().describe('circ_wg: the guide’s inner radius'),
  mode: z.string().optional().describe('rect_wg: TE10 (default) or another TEmn; circ_wg: TE11 (default)'),
  pol_ang_deg: z.number().optional(),
  r_i_mm: z.number().positive().optional().describe('coax: inner conductor radius'),
  r_o_mm: z.number().positive().optional().describe('coax: inside radius of the shield'),
  r_os_mm: z.number().positive().optional().describe('coax: outside radius of the shield'),
  feed_shift_mm: z.number().optional().describe('Lines and coax: move the feed this far behind the measurement plane'),
  meas_plane_shift_mm: z.number().optional(),
  priority: z.number().int().optional(),
})

const fieldRunSchema = {
  name: runName,
  kind: z.enum(KINDS).describe('What the run answers: antenna (feed, pattern, gain), transmission_line (a line’s impedance and loss), waveguide (modes, cutoff), filter (two-port response), shielding (a probe inside a shield against a reference), scattering (a plane wave on a body), absorption (the rate in a lossy body), custom (anything else)'),
  f_start_Hz: z.number().positive().describe('Sweep start'),
  f_stop_Hz: z.number().positive().describe('Sweep stop; the mesh is sized to the wavelength here'),
  f_interest_Hz: z.array(z.number().positive()).max(8).optional().describe('Frequencies the far field, the fields and the absorption are read at (default: the best match of S11, else the band centre)'),
  points: z.number().int().min(51).max(4001).optional().describe(`Frequency points read out over the band (default ${DEFAULTS_F.points})`),
  bodies: z.array(fieldBody).min(1).max(40),
  ports: z.array(fieldPort).max(16).optional(),
  excite_all: z.boolean().optional().describe('Drive every port in turn, one solve each, for the full S-matrix'),
  wave: z.object({ direction: mm3('Propagation direction [kx, ky, kz]'), polarisation: mm3('Electric field direction [Ex, Ey, Ez], perpendicular to the direction'), f0_Hz: z.number().positive().optional().describe('The wave’s frequency (default: the frequency of interest)'), box_mm: z.array(z.number()).length(6).optional().describe('The total-field box the wave is injected in (default: the bodies plus a quarter wavelength)') }).optional().describe('A plane wave source'),
  parts: z.array(z.object({ name: z.string().max(24).optional(), start: mm3('[x, y, z] mm'), stop: mm3('[x, y, z] mm'), axis: z.enum(['x', 'y', 'z']).describe('The direction the part conducts along'), R: z.number().optional(), L: z.number().optional(), C: z.number().optional(), series: z.boolean().optional().describe('R, L and C in series (default parallel)'), caps: z.boolean().optional() })).max(16).optional().describe('Lumped resistors, inductors and capacitors across a gap'),
  walls: z.union([z.enum(['open', 'metal', 'magnetic', 'mur', 'pec_except_ports']), z.array(z.string()).length(6)]).optional().describe('The six walls (x min, x max, y min, y max, z min, z max): open (absorbing), metal, magnetic (a symmetry plane) or mur, one word for all or a list of six (the solver’s PEC, PMC, MUR, PML_8 also work). Default per kind: open; a waveguide gets metal walls with absorbers on the port axis'),
  box_mm: z.array(z.number()).length(6).optional().describe('The simulated box [x0, y0, z0, x1, y1, z1] (default: the structure plus margin_wavelengths and the absorber on each open face)'),
  margin_wavelengths: z.number().min(0).optional().describe(`Air kept around the structure on an open face, in wavelengths at the band centre (default ${DEFAULTS_F.margin_wavelengths})`),
  pml_cells: z.number().int().min(4).max(20).optional().describe(`Depth of the absorbing walls in cells (default ${DEFAULTS_F.pml_cells})`),
  mesh: z.object({ cells_per_wavelength: z.number().min(6).max(80).optional().describe('Cells per wavelength at f_stop in air (default 20; 30 for waveguides and filters); finer inside dielectrics by √εr'), ratio: z.number().min(1.05).max(2).optional().describe('Largest growth between neighbouring cells (default 1.4)'), max_res_mm: z.number().positive().optional().describe('Cap on the coarsest cell in mm'), metal_edge: z.boolean().optional().describe('The thirds rule at flat metal edges (default on)'), lines: z.object({ x: z.array(z.number()).optional(), y: z.array(z.number()).optional(), z: z.array(z.number()).optional() }).optional().describe('Mesh lines an expert adds, in mm') }).optional(),
  probes: z.array(z.object({ name: z.string().max(24).optional(), kind: z.enum(['voltage', 'current', 'E', 'H']).optional().describe('default E'), at_mm: mm3('A point [x, y, z] mm').optional(), start: mm3('Or a box from start').optional(), stop: mm3('to stop').optional(), axis: z.enum(['x', 'y', 'z']).optional().describe('current: the axis the current is counted through') })).max(16).optional().describe('Field, voltage or current probes, read against time and frequency'),
  fields: z.union([z.boolean(), z.literal('auto'), z.array(z.object({ name: z.string().max(24).optional(), field: z.enum(['E', 'H', 'J', 'rotH', 'sar_local', 'sar_1g', 'sar_10g']).optional(), axis: z.enum(['x', 'y', 'z']), at_mm: z.number(), frequency_Hz: z.number().positive().optional() }))]).optional().describe('Field planes for the model: "auto" (default: three planes through the structure at the frequency of interest), false for none, or a list'),
  far_field: z.union([z.boolean(), z.object({ frequencies_Hz: z.array(z.number().positive()).max(8).optional(), theta_step_deg: z.number().positive().optional(), phi_deg: z.array(z.number()).max(8).optional().describe('The cut planes (default 0 and 90)'), center_mm: mm3('The phase centre (default: the structure’s centre)').optional() })]).optional().describe('The far field through the solver’s near-to-far-field transform: gain, directivity, radiated power, efficiency, the pattern (default on for antenna and scattering)'),
  absorption: z.object({ mass_g: z.number().min(0).optional().describe('Averaging mass: 10 (default), 1, or 0 for the local rate'), frequency_Hz: z.number().positive().optional(), method: z.string().optional(), box_mm: z.array(z.number()).length(6).optional() }).optional().describe('The specific absorption rate in the lossy bodies with a density, through the solver’s own calculator'),
  reference_run: runName.optional().describe('shielding: the name of a finished run with the same source and probes and no shield; the report then sets each probe’s reading beside the reference’s (both the solver’s own), and the attenuation between them is yours to state'),
  loss_to_elmer: z.boolean().optional().describe('Write the solver’s local absorption field over the lossy bodies (those with a density and a conductivity) as an Elmer mesh and result file under loss/ in the run folder, so elmer_thermal_3d can take it as its heat source with heat_from: {run: this run’s name}; conductor loss is not in it'),
  pulse: z.object({ type: z.enum(['gauss', 'sinus', 'dirac', 'step', 'custom']).optional(), f0_Hz: z.number().positive().optional(), fc_Hz: z.number().positive().optional(), f_max_Hz: z.number().positive().optional(), expr: z.string().optional() }).optional().describe('The excitation waveform (default: a Gaussian pulse covering the band)'),
  solver: z.object({ max_steps: z.number().int().positive().optional().describe(`Step budget per solve (default ${DEFAULTS_F.max_steps}); the solver stops earlier once the energy has decayed`), end_dB: z.number().optional().describe('Stop when the field energy has decayed this far (default 40 dB)'), end_criteria: z.number().positive().optional(), threads: z.number().int().min(0).optional().describe('Solver threads (default: all)'), oversampling: z.number().int().positive().optional(), timestep_factor: z.number().positive().max(1).optional(), timestep_method: z.union([z.literal(1), z.literal(3)]).optional().describe('1 the CFL criterion, 3 the Rennings criterion (the solver’s default)'), timestep_s: z.number().positive().optional().describe('Force the time step (the solver advises against it)'), cell_constant_material: z.boolean().optional(), max_time_s: z.number().positive().optional().describe('Simulated time to stop at'), coordinate_system: z.enum(['cartesian', 'cylindrical']).optional(), multigrid: z.array(z.number().positive()).optional().describe('With cylindrical: the multi-grid radii') }).optional().describe('The solver’s own settings, for an expert; everyone else keeps the defaults'),
  background: z.object({ epsilon: z.number().min(1).optional(), mue: z.number().min(1).optional(), kappa: z.number().min(0).optional().describe('S/m'), sigma: z.number().min(0).optional().describe('magnetic conductivity, ohm/m') }).optional().describe('The background material’s constants, through the solver’s own setters (vacuum by default): the space the bodies sit in'),
  api_calls: z.array(z.object({ on: z.enum(['fdtd', 'csx', 'grid', 'background', 'nf2ff']).optional().describe('What the method is called on: the solver (default), the structure, its mesh grid, the background material or the far-field box'), method: z.string().max(60).describe('The method’s name in the solver’s Python API, e.g. SetOverSampling, SetCellConstantMaterial, SmoothMeshLines, SetDeltaUnit'), args: z.array(z.union([z.number(), z.string(), z.boolean(), z.array(z.number())])).optional(), kwargs: z.record(z.union([z.number(), z.string(), z.boolean(), z.array(z.number())])).optional() })).max(32).optional().describe('For an expert: any other setting the software’s own API has, called by name with its arguments after everything else is built, untouched; the report lists each call'),
  budget_s: z.number().positive().optional().describe(`Refuse a run whose worst-case solve time is above this (default ${DEFAULTS_F.budget_s} s); the estimate is from the solver’s own setup`),
  cell_cap: z.number().positive().optional().describe(`Refuse a mesh above this many cells (default ${DEFAULTS_F.cell_cap.toExponential(0)})`),
  estimate: z.boolean().optional().describe('Return the cell count and the time estimate without solving'),
  timeout_s: z.number().positive().max(14400).optional(),
}

server.registerTool(
  'openems_geometry',
  {
    title: 'Resolve and preview the bodies of a field run',
    description:
      'Turn a list of bodies (boxes, spheres, cylinders, polygons, wires, any STEP file through Gmsh, a KiCAD board’s copper through KiCAD’s Python) into what a field run needs, without solving: each body’s material with its source, its bounding box, the whole structure’s size, the wavelength each material allows at the top of the band (so the mesh and the cost can be judged), and a preview model the IDE opens. Use it before a large or unfamiliar run, or to check that a STEP or a board came through; openems_field_run resolves the same bodies itself.',
    inputSchema: { name: runName, bodies: z.array(fieldBody).min(1).max(40), f_start_Hz: z.number().positive().optional(), f_stop_Hz: z.number().positive().optional().describe('The top of the band the run will use (default 1 GHz), for the wavelengths and the STEP surface resolution'), mesh: z.object({ cells_per_wavelength: z.number().optional() }).optional() },
  },
  async (args) => {
    try {
      const r = await runGeometry(args, tools, log)
      const { view, ...rest } = r
      return ok({ ...rest, view: view ? { vertices: view.vertices, triangles: view.triangles } : null })
    } catch (err) {
      return fail(err)
    }
  },
)

server.registerTool(
  'openems_field_run',
  {
    title: 'A general openEMS field run: antennas, lines, waveguides, filters, shielding, scattering, absorption',
    description:
      `Run openEMS’s FDTD solver on any structure, when the person asks for something the board-trace tool cannot express (an antenna’s pattern or gain, a coax or stripline’s impedance, a waveguide’s cutoff, a filter’s response, whether an enclosure shields, a plane wave on a body, the absorption in tissue). Bodies are boxes, spheres, cylinders, polygons, wires, STEP files or a board’s copper, each with a material (${MATERIAL_NAMES.length} in the table, or values given). Ports of every kind the solver has (lumped, microstrip, stripline, coplanar, rectangular and circular waveguide, coax), a plane wave, lumped parts, the six walls, probes, field planes, the far field and the absorption rate. The tool builds the mesh from the band (cells per wavelength, the thirds rule at metal edges), runs the solver’s own setup to count the cells and the time step, states the estimate, and refuses a run above the time budget (default ${DEFAULTS_F.budget_s} s) or the cell cap with the knobs to raise; \`estimate: true\` returns the estimate alone. Every number in the report is the solver’s own (its port classes, its near-to-far-field transform, its SAR calculator); the server works out nothing else, so an efficiency, a gain or a per-watt figure is yours to state from the reported radiated, accepted and absorbed powers, saying so. A missing input (the band, the feed, a waveguide’s size, a wave’s direction, the absorbing body’s density) is refused with the question to ask the person; never assume it. The report opens in the IDE as S-parameter, impedance, far-field and probe plots with the field model. Runs take from seconds to many minutes: say the estimate before a long one.`,
    inputSchema: fieldRunSchema,
  },
  async (args) => {
    try {
      const report = await runFieldRun(args, tools, log)
      const b = briefField(report)
      return ok(report.estimate_only ? b : { ...b, open: 'The IDE opens the report beside this conversation: S-parameters and impedance, the far field, the probes, and the field model.' })
    } catch (err) {
      return fail(err)
    }
  },
)

server.registerTool(
  'openems_field_results',
  {
    title: 'Read a finished field run',
    description: 'Read back the report of a finished openems_field_run by name: the key numbers, the far field, the probes, the absorption, the estimate against the actual time, and the files, without re-solving.',
    inputSchema: { name: runName },
  },
  async ({ name }) => {
    try {
      return ok(briefField(readFieldRun(tools, name)))
    } catch (err) {
      return fail(err)
    }
  },
)

server.registerTool(
  'openems_raw_run',
  {
    title: 'Run the person’s own openEMS Python script unchanged (the expert tier)',
    description:
      'For someone who writes openEMS Python themselves: their complete script run unchanged on the IDE’s Python in the run’s folder. Arranged around it and not in it: the temporary folder is redirected into the run folder (a script that builds its path from tempfile lands here), the plotting backend has no window and plt.show saves the figures, the solver’s own viewer is not launched, and the solver’s Run is guarded by the time budget (the cell count and the time step are read from the script’s own mesh before it starts; a run over budget_s or cell_cap is refused with the estimate). Afterwards what the script left is read back through the solver’s own readers: every port object (S-parameters against the first driven port, the impedance), every far-field result, the probe and dump files, the figures, and the plain numbers and small arrays in the script’s namespace. That is the literal full coverage of the solver, for a person who asks for it or shows they write openEMS; never write a script on their behalf to fill a gap in the structured tools without saying so, and never present its output as more than what their script computed. The report says the script ran unchanged and names its hash.',
    inputSchema: {
      name: runName,
      script: z.string().max(200000).optional().describe('The script’s text, as given'),
      script_file: z.string().optional().describe('Or its path (absolute, or relative to the workspace)'),
      budget_s: z.number().positive().optional().describe(`Refuse a solve whose worst case is above this (default ${DEFAULTS_F.budget_s} s)`),
      cell_cap: z.number().positive().optional(),
      max_steps_assumed: z.number().int().positive().optional().describe(`The step count the worst case assumes, since the script’s own limit is not readable from the solver object (default ${DEFAULTS_F.max_steps})`),
      timeout_s: z.number().positive().max(14400).optional(),
    },
  },
  async (args) => {
    try {
      const report = await runRaw(args, tools, log)
      const { inputs, namespace, s, z, ...rest } = report
      return ok({ ...rest, namespace_keys: Object.keys(namespace ?? {}), namespace_scalars: Object.fromEntries(Object.entries(namespace ?? {}).filter(([, v]) => typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean').slice(0, 60)), curves: Object.keys(s ?? {}), open: 'The IDE opens the report beside this conversation.' })
    } catch (err) {
      return fail(err)
    }
  },
)

server.registerTool(
  'openems_reference_check',
  {
    title: 'Check the field run against closed-form cases',
    description:
      'Run cases with textbook answers through the same pipeline as a real run and report the solver’s number against the closed form, in percent: a thin half-wave dipole (directivity 2.15 dBi within 5 %, resonance within 10 %), the solver’s own patch tutorial against the transmission-line model (within 5 %), a WR-42 guide’s TE10 cutoff (within 2 %), a PTFE coax’s impedance (within 3 %), and a stripline against Cohn (within 5 %). About one to three minutes each at the default mesh. Use it when a result looks odd, when the mesh is in question, or when the person asks how far the numbers can be trusted; quote the measured margins, not a guess.',
    inputSchema: {
      name: runName.optional().describe('Run name (default reference-check-field)'),
      cases: z.array(z.enum(REFERENCE_CASES)).optional().describe('Which cases (default: dipole, patch, rect_waveguide, coax, stripline)'),
      mesh: z.object({ cells_per_wavelength: z.number().optional() }).optional().describe('Try a different mesh density'),
    },
  },
  async (args) => {
    try {
      return ok(await runReferenceField(args, tools, log))
    } catch (err) {
      return fail(err)
    }
  },
)

for (const f of ['board_rf.py', 'run_ems.py', 'field_run.py', 'geometry.py', 'results.py']) {
  if (!existsSync(join(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), f))) log(`openems server: ${f} is missing beside server.mjs`)
}

await server.connect(new StdioServerTransport())
