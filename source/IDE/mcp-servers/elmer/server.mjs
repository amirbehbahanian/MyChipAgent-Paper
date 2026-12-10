/**
 * The IDE's own Elmer FEM MCP server (phase 4). Three file-based tools, every
 * file under `elmer/output/<run>/` in the workspace:
 *
 * - `elmer_board_geometry`: what a thermal model needs from a KiCAD board
 *   (outline, thickness, copper coverage per layer, every part with its pad
 *   area and side), read with KiCAD's own Python, saved as board.json.
 * - `elmer_thermal_run`: the whole pipeline. Gmsh meshes the board slab with a
 *   heat-source patch under each powered part, ElmerGrid converts the mesh,
 *   the Jinja template becomes the solver input, ElmerSolver runs, and the
 *   VTU result is read back into one report the window opens as a heat map.
 * - `elmer_reference_check`: two closed-form cases through the same pipeline
 *   at several mesh sizes, reporting the error against the analytic answer.
 *
 * Gmsh, ElmerGrid and ElmerSolver run as separate processes, never linked.
 * Both vendor harnesses spawn this server beside the KiCAD, plan and ngspice
 * servers, under Electron as Node from the IDE folder, so
 * `@modelcontextprotocol/sdk` resolves from the IDE's node_modules.
 */
import { existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { DEFAULTS, ThermalError, absIn, readBoard, runDir, runReference, runThermal, toolsFromEnv } from './thermal.mjs'
import { FLUIDS, SOLIDS, runReference3d, runThermal3d } from './thermal3d.mjs'
import { STRUCTURAL, runReferenceStructural, runStructural } from './structural.mjs'
import { runFlow, runReferenceFlow } from './flow.mjs'
import { runRaw } from './raw.mjs'
import { runCoupled } from './coupled.mjs'

const tools = toolsFromEnv()
const server = new McpServer({ name: 'pallas_elmer', version: '0.1.0' })

function log(line) {
  process.stderr.write(`${line}\n`)
}

function ok(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] }
}

function fail(err) {
  const e = err instanceof ThermalError ? err : null
  const text = e ? `${e.message}${e.output ? `\n\nLast output:\n${e.output}` : ''}` : err instanceof Error ? err.message : String(err)
  return { content: [{ type: 'text', text: JSON.stringify({ ok: false, stage: e?.stage ?? 'unknown', error: text }, null, 2) }], isError: true }
}

const refName = z.string().min(1).max(40).describe('The run name; files go to elmer/output/<name>/ in the workspace')

server.registerTool(
  'elmer_board_geometry',
  {
    title: 'Read a KiCAD board for thermal analysis',
    description:
      'Read what a thermal model needs from a KiCAD board, with KiCAD’s own Python: the outline and holes (board mm, x right, y up, origin at the lower-left corner), the thickness, each copper layer’s thickness and the share of the board it covers (filled zones, tracks and pads), and every part with its reference, value, footprint, side, centre and the size of its pad area, plus a power in watts when the footprint carries a Power, Dissipation or Pd field. Saves board.json in the run folder; elmer_thermal_run can take that file or the board directly. Read it first to see which parts exist, then decide each part’s power.',
    inputSchema: {
      board: z.string().describe('Path of the .kicad_pcb (absolute, or relative to the workspace)'),
      name: refName.optional().describe('Run name (default: the board’s file name)'),
    },
  },
  async ({ board, name }) => {
    try {
      const file = absIn(tools.workspace, board)
      const run = name ?? file.replace(/\\/g, '/').split('/').pop().replace(/\.kicad_pcb$/i, '')
      const dir = runDir(tools.workspace, run)
      const b = await readBoard({ board: file }, tools, dir, log)
      const out = join(dir, 'board.json')
      const powered = b.components.filter((c) => typeof c.power_W === 'number')
      return ok({
        ok: true,
        board_json: out,
        board_json_rel: relative(tools.workspace, out).replace(/\\/g, '/'),
        bbox_mm: b.bbox_mm,
        area_mm2: b.area_mm2,
        thickness_mm: b.thickness_mm,
        outline_points: b.outline.length,
        holes: b.holes.length,
        copper_layers: b.copper_layers,
        components: b.components.map((c) => ({ ref: c.ref, value: c.value, footprint: c.footprint, side: c.side, x: c.x, y: c.y, w: c.w, h: c.h, power_W: c.power_W })),
        parts_with_power_field: powered.map((c) => c.ref),
        skipped: b.skipped,
        note: b.note ?? null,
        next: powered.length ? 'Parts with a power field are heat sources already; add or override with `power` in elmer_thermal_run.' : 'No footprint carries a power field. Decide the dissipation of each part that heats (regulators, drivers, processors, power diodes) and pass them as `power` to elmer_thermal_run; say in your report where each number came from.',
      })
    } catch (err) {
      return fail(err)
    }
  },
)

const powerItem = z.object({
  ref: z.string().min(1).describe('The part’s reference, e.g. "U2"'),
  watts: z.number().min(0).describe('Steady dissipation in watts'),
  into_board: z.number().min(0).max(1).optional().describe('Share of that power entering the board through the pads (default 1.0, the conservative case; 0.6 to 0.8 for a part with a large exposed top)'),
})

const enclosureSpec = z
  .object({
    // Fixed-length arrays, not tuples: Codex drops a tool whose schema has a tuple (`items` as a list), measured 2026-10-11.
    file: z.string().optional().describe('The enclosure FreeCAD saved (STEP or FCStd, absolute or relative to the workspace, usually under freecad/output/): the IDE measures its outer size and wall thickness with FreeCAD, so the hand-off is the file. Give this, or outer_mm'),
    object: z.string().optional().describe('With an FCStd file: the object Name or Label to use'),
    is_cavity: z.boolean().optional().describe('With file: true when the file holds the empty space, not the walls'),
    outer_mm: z.array(z.number().positive()).length(3).optional().describe('Outer length, width and height of the box in mm, three numbers; measured from `file` when that is given instead'),
    wall_mm: z.number().positive().optional().describe('Wall thickness (measured from `file` when given; otherwise default 2)'),
    material: z.enum(['abs', 'pla', 'pc', 'nylon', 'aluminium', 'aluminum', 'steel', 'fr4']).optional().describe('Wall material (default abs); or give k_wall'),
    k_wall: z.number().positive().optional().describe('Wall conductivity in W/(m·K), instead of material'),
    vented: z.boolean().optional().describe('Slots or holes let the inside air move (default false)'),
    h_inside: z.number().positive().optional().describe(`Heat transfer coefficient the board sees inside, W/(m²·K) (default ${DEFAULTS.h_in_box}, ${DEFAULTS.h_in_vented_box} when vented)`),
    h_outside: z.number().positive().optional().describe(`Outside wall to the room (default ${DEFAULTS.h_wall_outside})`),
  })
  .describe('The phase 2 enclosure as a lumped step: the power lifts the air inside the box, and the board is solved against that warmer air with a lower h. Give the enclosure file FreeCAD saved (`file`) and its size and wall are measured from it; or give outer_mm and wall_mm by hand. Leave it out for a bare board in still room air.')

server.registerTool(
  'elmer_thermal_run',
  {
    title: 'Board-level thermal analysis with Elmer',
    description:
      'Solve the steady temperature of a circuit board with Elmer FEM: the board is one slab whose in-plane conductivity carries the copper pour read from the board and whose through-plane conductivity is the laminate’s; each powered part is a heat flux over its pad area on its side of the board; every free face convects (and radiates, linearised) to the surrounding air, or to the air inside the enclosure after a lumped step. Gmsh meshes it, ElmerGrid converts, ElmerSolver solves, and the result comes back as the maximum temperature and where it is, the temperature under each powered part, the hotspots, an energy-balance check against P/(hA), and a report file the IDE opens as a heat map of both faces. Give the board and the power per part; everything else has a stated default that is echoed back. Runs in seconds for a typical board.',
    inputSchema: {
      name: refName,
      board: z.string().optional().describe('The .kicad_pcb, or the board.json from elmer_board_geometry (absolute, or relative to the workspace)'),
      rectangle_mm: z.array(z.number().positive()).length(2).optional().describe('Instead of a board file: a plain rectangular board of this width and height in mm (two numbers), with `parts` placed by hand'),
      thickness_mm: z.number().positive().optional().describe('With rectangle_mm: board thickness (default 1.6)'),
      copper_layers: z.number().int().min(1).max(16).optional().describe('With rectangle_mm: number of copper layers (default 2)'),
      copper_coverage: z.number().min(0).max(1).optional().describe('With rectangle_mm: share of each layer that is copper (default 0.5)'),
      parts: z
        .array(z.object({ ref: z.string(), x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive(), side: z.enum(['top', 'bottom']).optional(), watts: z.number().min(0).optional(), value: z.string().optional() }))
        .optional()
        .describe('With rectangle_mm: the parts as rectangles (centre and size in mm, y up) with their power'),
      power: z.array(powerItem).optional().describe('Dissipation per part by reference; overrides any power field on the board. At least one part must have power'),
      ambient_C: z.number().optional().describe(`Room temperature (default ${DEFAULTS.ambient_C})`),
      h_W_m2K: z.number().min(0).optional().describe(`Heat transfer coefficient on both faces, convection plus radiation (default ${DEFAULTS.h_free_air} in free air; inside an enclosure the enclosure sets it)`),
      h_sides_W_m2K: z.number().min(0).optional().describe('The same for the board’s edges (default: as the faces; 0 insulates them)'),
      enclosure: enclosureSpec.optional(),
      copper_um: z.number().positive().optional().describe(`Copper thickness for layers whose stackup does not say (default ${DEFAULTS.copper_um}, which is 1 oz)`),
      mesh_mm: z.number().positive().optional().describe('Base element size in mm (default: board diagonal / 35, between 1 and 4)'),
      patch_mesh_mm: z.number().positive().optional().describe('Element size under the powered parts (default: mesh_mm / 2.5, between 0.4 and 1.5)'),
      mesh_order: z.union([z.literal(1), z.literal(2)]).optional().describe(`Element order (default ${DEFAULTS.mesh_order}; 1 is faster and coarser)`),
      min_patch_mm: z.number().positive().optional().describe('Smallest heat-patch side; a tiny part’s pads are grown to this (default 1.0)'),
      timeout_s: z.number().positive().max(3600).optional().describe(`Solver budget in seconds (default ${DEFAULTS.timeout_s})`),
    },
  },
  async (args) => {
    try {
      const report = await runThermal(args, tools, log)
      const { rasters, ...rest } = report
      return ok({
        ...rest,
        components: rest.components.filter((c) => c.watts > 0),
        unpowered_parts: rest.components.filter((c) => c.watts <= 0).length,
        rasters: { top: `${rasters.top.nx}×${rasters.top.ny} cells, ${rasters.top.min} to ${rasters.top.max} °C`, bottom: `${rasters.bottom.nx}×${rasters.bottom.ny} cells, ${rasters.bottom.min} to ${rasters.bottom.max} °C` },
        open: 'The IDE opens the report as a heat map of both faces; the person sees it beside this conversation.',
      })
    } catch (err) {
      return fail(err)
    }
  },
)

server.registerTool(
  'elmer_reference_check',
  {
    title: 'Check the thermal pipeline against closed-form cases',
    description:
      'Run two cases with known answers through the same mesher, template and solver as a board: one-dimensional conduction through a slab (flux on top, convection below, edges insulated; T_top = T_ext + q/h + q·t/k) and a nearly isothermal copper plate with a 1 W patch (T = T_ext + P/(h·A)). Each runs at every mesh size given and reports the error in percent against the analytic answer, the mesh counts and the time. Use it when a board result looks odd, when the mesh size is in question, or when the person asks how far the numbers can be trusted; quote the measured margins, not a guess.',
    inputSchema: {
      mesh_mm: z.array(z.number().positive()).min(1).max(6).optional().describe('Element sizes to try (default [2, 1, 0.5])'),
      mesh_order: z.union([z.literal(1), z.literal(2)]).optional().describe('Element order (default 2)'),
      name: refName.optional().describe('Run name (default reference-check)'),
      detailed: z.boolean().optional().describe('Check the detailed 3D pipeline (elmer_thermal_3d) instead: a uniformly heated sphere against q·R²/6k and the energy balance, and a copper block on a copper plate against Q/(h·A), at each mesh size (default [2, 1])'),
      flow: z.boolean().optional().describe('Check the detailed pipeline with the air meshed: an aluminium plate carrying 1 W in a 1 m/s stream against the laminar flat-plate correlation (within 25 %, the energy balance within 10 %); about a minute per mesh size. May be combined with detailed'),
      flow_mesh_mm: z.array(z.number().positive()).min(1).max(4).optional().describe('With flow: the air element size next to the plate to try (default [1])'),
      phase_change: z.boolean().optional().describe('Check melting in the detailed pipeline: the Stefan problem, a wax-like bar from 48 °C with one end held at 80 °C for 6000 s, the solidus front against 2·λ·√(α·t) within 10 %; about four minutes'),
      joule: z.boolean().optional().describe('Check Joule heating in the detailed pipeline: a copper bar at 10 mV across its ends against V²·σ·A/L (5.8 W, 580 A) and the skin against P/(h·A), within 2 %. May be combined with detailed'),
      structural: z.boolean().optional().describe('Check the structural pipeline (elmer_structural_run) instead: a steel cantilever’s tip deflection and root stress, a bar held at both ends and warmed (the reaction E·α·ΔT·A), the cantilever’s first natural frequency, Euler’s critical load, a clamped circular plate as a plate and as a shell, a block tied on a plate (the contact force against the load) and the cantilever as a Timoshenko beam; each against the textbook formula, within 2 % (5 % for the plate, shell and contact). About 20 s in all'),
      cases: z.array(z.enum(['static', 'thermal', 'modal', 'buckling', 'plate', 'shell', 'contact', 'beam'])).optional().describe('With structural: which of the checks to run (default all)'),
      flow_checks: z.array(z.enum(['laminar', 'creeping', 'power_law', 'porous', 'species', 'turbulent'])).optional().describe('Check the flow pipeline (elmer_flow_run) instead, with these cases: plane Poiseuille flow (the pressure gradient 12·μ·U/H²) within 5 %, Stokes drag on a sphere within 10 %, a power-law fluid between plates (the centre-to-mean speed) within 5 %, Darcy flow through a porous zone within 5 %, a species step carried along a channel within 5 %, and a turbulent channel against Dean’s correlation within 10 % (slow: several minutes). About a minute each for the first five'),
    },
  },
  async (args) => {
    try {
      if (args.flow_checks?.length) return ok(await runReferenceFlow({ ...args, name: args.name ?? 'reference-check-flow', cases: args.flow_checks }, tools, log))
      if (args.structural) return ok(await runReferenceStructural({ ...args, name: args.name ?? 'reference-check-structural', mesh_mm: args.mesh_mm ?? [2.5] }, tools, log))
      if (args.detailed || args.flow || args.joule || args.phase_change) return ok(await runReference3d({ ...args, name: args.name ?? 'reference-check-3d' }, tools, log))
      return ok(await runReference(args, tools, log))
    } catch (err) {
      return fail(err)
    }
  },
)

/* ---------------- phase 4′: the detailed 3D run, on request only ---------------- */

const bodySpec = z
  .object({
    name: z.string().min(1).max(40).describe('A short name, unique in the run (e.g. "enclosure", "board", "U1")'),
    file: z.string().optional().describe('A STEP, BREP or IGES file (the enclosure FreeCAD saved under freecad/output/, a heatsink, any solid); every solid in the file is one body with one material'),
    board: z.string().optional().describe('A .kicad_pcb: the board becomes one slab body (its outline extruded by its thickness) with the phase 4 homogenised conductivities from its copper coverage'),
    box: z.array(z.number()).length(6).optional().describe('A plain box [x0, y0, z0, x1, y1, z1] in mm: a part as a lumped block, a heatsink base, a cold plate'),
    sphere: z.array(z.number()).length(4).optional().describe('A sphere [x, y, z, radius] in mm'),
    offset: z.array(z.number()).length(3).optional().describe('Move this body by [dx, dy, dz] mm into the frame the others use. A board body starts at its outline’s lower-left corner at z = 0, while FreeCAD’s STEP sits where the fit-check placed it: give the board (and the blocks on it) the offset that puts it there (the fit-check report’s board_bbox x_min, y_min, z_min)'),
    material: z.string().optional().describe(`One of ${Object.keys(SOLIDS).join(', ')} (a board body gets its own homogenised values; mould_compound is a plastic-packaged part as one block)`),
    k: z.number().positive().optional().describe('Conductivity in W/(m·K) by hand, instead of material'),
    density: z.number().positive().optional().describe('With k: density, kg/m³ (default 2000)'),
    heat_capacity: z.number().positive().optional().describe('With k: heat capacity, J/(kg·K) (default 1000)'),
    watts: z.number().min(0).optional().describe('Heat dissipated in this body, spread over its volume (default 0)'),
    phase_change: z.object({ melt_C: z.number(), range_K: z.number().positive().optional(), latent_J_kg: z.number().positive() }).optional().describe('This body melts or solidifies (a phase-change material, solder, wax, ice): the melting point, the melting range (default 1 K) and the latent heat; Elmer’s enthalpy phase-change model, in a transient run only, with the body’s material or k, density and heat_capacity. The report gives the share of the body above the liquidus and below the solidus'),
    joule: z.boolean().optional().describe('This body carries current (a bus bar, a trace as a body, a heater): Elmer’s current solver computes the Joule heat from the potentials on two faces of kind "potential" and the power is read from its own total. Needs an electric conductivity (from the material, or conductivity_S_m)'),
    conductivity_S_m: z.number().positive().optional().describe('With joule: the electric conductivity in S/m (copper 5.8e7, aluminium 3.5e7, brass 1.5e7, steel 1.4e6, solder 7e6 are known by material name)'),
    mesh_mm: z.number().positive().optional().describe('Element size in and around this body (default: the run’s base size, or finer for a thin body so it gets two elements through its thickness)'),
    z0: z.number().optional().describe('With board: the z of the board’s bottom face before the offset (default 0)'),
    copper_um: z.number().positive().optional().describe('With board: copper thickness for layers whose stackup does not say (default 35)'),
  })
  .describe('One solid body: give exactly one of file, board, box or sphere, plus a material (or k) and the watts it dissipates')

const faceSpec = z.object({
  name: z.string().min(1).max(40),
  box: z.array(z.number()).length(6).describe('A bounding box [x0, y0, z0, x1, y1, z1] in mm that holds this face and no other: a thin slab around a planar face (e.g. the underside of a cold plate, a vent in a wall, one face of the fluid box)'),
  kind: z.enum(['fixed', 'flux', 'convection', 'potential', 'inlet', 'outlet', 'open', 'far', 'slip']).describe('On a solid: fixed holds the face at temperature_C (a cold plate, a heatsink base at a known temperature); flux puts watts through it; convection gives it its own h and air temperature; potential sets the face’s voltage (volts) as a terminal of a body that carries current (joule). On the fluid’s exposed surface (needs `fluid`): inlet brings the stream in at velocity_m_s along direction at temperature_C; outlet lets it out at zero pressure; open is a vent that lets the fluid in or out by itself; far is open to the room at its temperature; slip is a wall with no flow through it and no heat through it'),
  temperature_C: z.number().optional(),
  watts: z.number().optional(),
  volts: z.number().optional().describe('potential: the terminal’s voltage'),
  h_W_m2K: z.number().positive().optional(),
  external_C: z.number().optional(),
  velocity_m_s: z.number().positive().optional().describe('inlet: the speed (default fluid.velocity_m_s)'),
  direction: z.string().optional().describe('inlet: "+x", "-x", "+y", "-y", "+z" or "-z", the way the stream travels (default fluid.direction)'),
})

const fluidSpec = z
  .object({
    medium: z.enum(['air', 'water', 'custom']).optional().describe(`The fluid (default air); custom needs properties. Built in: ${Object.keys(FLUIDS).join(', ')}`),
    properties: z
      .object({ density: z.number().positive().optional(), viscosity: z.number().positive().optional(), conductivity: z.number().positive().optional(), heat_capacity: z.number().positive().optional(), expansion: z.number().positive().optional() })
      .optional()
      .describe('SI overrides: density kg/m³, dynamic viscosity Pa·s, conductivity W/(m·K), heat capacity J/(kg·K), thermal expansion 1/K'),
    region: z.enum(['enclosure', 'box']).optional().describe('Where the fluid is: "enclosure" fills the cavity of the body named in `enclosure` (vents in its walls become openings); "box" is a volume around the solids given by `box` (default: enclosure when one is named, else box)'),
    box: z.array(z.number()).length(6).optional().describe('With region box: [x0, y0, z0, x1, y1, z1] in mm, the fluid around the solids, cut around them. Make it several body sizes larger than the solids, with room upstream and downstream for a stream'),
    flow: z.enum(['natural', 'forced']).describe('natural: the fluid moves by buoyancy alone (still surroundings, a sealed or vented box); forced: a fan, a pump or a wind drives a stream (give velocity_m_s and direction; a box region gets its inlet and outlet across the stream and slip walls on the sides, an enclosure needs inlet and outlet faces at its vents)'),
    velocity_m_s: z.number().positive().optional().describe('forced: the speed of the incoming stream (a fan’s flow rate over its opening area, or the stated speed)'),
    direction: z.string().optional().describe('forced: "+x", "-x", "+y", "-y", "+z" or "-z", the way the stream travels'),
    inlet_C: z.number().optional().describe('forced: the temperature of the incoming fluid (default the room)'),
    buoyancy: z.boolean().optional().describe('forced: also include buoyancy (default false; natural always has it)'),
    gravity: z.string().optional().describe('Which way is down, as "-z" (default), "+z", "-y" and so on, in the bodies’ frame'),
    mesh_mm: z.number().positive().optional().describe('Element size in the fluid next to the solids, where the boundary layer is (default: the base size / 2.5, between 0.4 and 1.5). The result says how thick that layer is and whether this resolves it'),
    margin_mm: z.number().positive().optional().describe('How far from each solid the fine fluid size reaches (default 3 × mesh_mm)'),
  })
  .describe('Mesh the air (or another fluid) and solve its laminar flow together with the heat, instead of a convection coefficient: only when the person asked for the air, the airflow, a fan, a stream, or convection to be modelled. Slower (a minute to tens of minutes) and it needs the flow stated: natural or forced, and for forced the speed, the direction and where the stream enters and leaves. No turbulence model and no radiation between surfaces; the result says so and gives the Rayleigh or Reynolds number so the regime can be judged')

const transientSpec = z
  .object({
    duration_s: z.number().positive().describe('How long the run covers, in seconds'),
    steps: z.number().int().min(2).max(2000).optional().describe('Time steps (default 40)'),
    start_C: z.number().optional().describe('Temperature everything starts at (default the room)'),
    bdf_order: z.union([z.literal(1), z.literal(2)]).optional().describe('Time integration order (default 2; 1 with a fluid)'),
  })
  .describe('Step the real heat capacities in time instead of solving the steady state: a warm-up, "after ten minutes", "how long until". The report carries the history of the maximum and the view shows the final state. Only when the person asked about time')

const solverSpec = z
  .object({
    scheme: z.enum(['steady', 'false_transient', 'transient']).optional().describe('How the equations are marched: steady (coupled iterations; the default without a fluid and for a forced stream), false_transient (pseudo time steps with the solids damped; the default for natural convection, the robust path), transient (needs `transient`)'),
    ss_max_iterations: z.number().int().positive().optional().describe('Coupled flow-and-heat iterations in a steady scheme (default 60 with a fluid)'),
    ss_tolerance: z.number().positive().optional().describe('Relative change at which the coupled loop stops (default 1e-4 with a fluid, 1e-6 without)'),
    flow_nonlinear_iterations: z.number().int().positive().optional().describe('Navier-Stokes nonlinear iterations per coupled step (default 3 for a stream or a false transient, 15 for a steady natural run)'),
    flow_nonlinear_tolerance: z.number().positive().optional(),
    flow_relaxation: z.number().positive().max(1).optional().describe('Under-relaxation of the flow (default 0.8)'),
    heat_relaxation: z.number().positive().max(1).optional().describe('Under-relaxation of the heat equation (default 0.8 with a fluid, 1 without)'),
    newton_after_iterations: z.number().int().min(0).optional(),
    newton_after_tolerance: z.number().positive().optional(),
    linear_max_iterations: z.number().int().positive().optional(),
    linear_tolerance: z.number().positive().optional(),
    preconditioner: z.enum(['ILU0', 'ILU1', 'ILU2', 'ILUT', 'None']).optional(),
    stabilize: z.boolean().optional().describe('Stabilised formulation for the flow (default true; false uses bubbles, first-order elements only)'),
    pseudo_steps: z.number().int().min(5).max(1000).optional().describe('false_transient: pseudo time steps (default 40)'),
    pseudo_dt_s: z.number().positive().optional().describe('false_transient: pseudo step length (default 0.5 s)'),
    pseudo_damping: z.number().positive().max(1).optional().describe('false_transient: the factor the solids’ heat capacity is scaled by (default 0.01)'),
  })
  .describe('For someone who knows the solver: Elmer’s own settings. Leave it out otherwise; every default is measured and echoed back in the report')

server.registerTool(
  'elmer_thermal_3d',
  {
    title: 'Detailed 3D thermal analysis of real geometry (on request)',
    description:
      'Mesh several solid bodies as one conformal set and solve their temperature field together with Elmer, as deep as the person asked: the enclosure FreeCAD saved (STEP), the board as a slab body from its .kicad_pcb, parts as lumped blocks, heatsinks, cold plates, fins. Each body has a material and the watts it dissipates (spread over its volume); the outer skin convects and radiates (linearised) to the room; inside a named enclosure body the surfaces see the still, warmer air of the phase 4 lumped balance; named faces can be held at a temperature, given a flux, or convect on their own. Three deeper levels, each only when asked for: `fluid` meshes the air (or water) in the enclosure’s cavity or in a box around the solids and solves its laminar flow with the heat (natural convection by buoyancy, or a forced stream from a fan or a wind with inlets and outlets); `transient` steps the real heat capacities in time for a warm-up or "after N minutes"; `solver` and `sif_append` give someone who knows Elmer its own settings and raw input lines. Back come the maximum and which body it is in, each body’s maximum and mean, the fluid’s speeds, temperatures, flow regime (Rayleigh or Reynolds number) and boundary-layer resolution, the inside-air rise or the cavity flow, the enclosure skin, the convergence, an energy balance over every way heat leaves, the mesh counts, and a coloured 3D model of the surface (plus one without the enclosure) the IDE opens beside the numbers. A mesh over the element cap is refused with the count; an input the person must supply (which flow, the fan speed, where the air enters) is refused with the question to ask. Use this only when the person asks for a full or detailed thermal analysis, the enclosure wall, a heatsink or fin, a part modelled as a body, the air or a flow modelled, or a result over time; for "what gets hot on this board" use elmer_thermal_run, the board-level slab. Solids alone take seconds; with a fluid, one to tens of minutes. Cannot do: turbulence models, radiation between surfaces, moving parts or a moving mesh (a flexible part in a stream is elmer_coupled_run), remeshing during a run, humidity, temperature-dependent properties.',
    inputSchema: {
      name: refName,
      bodies: z.array(bodySpec).min(1).max(24),
      enclosure: z.string().optional().describe('The name of the body that is a closed enclosure: its inside surfaces, and every body inside it, see the lumped inside air instead of the room (or, with fluid.region "enclosure", the meshed fluid in its cavity)'),
      wall_mm: z.number().positive().optional().describe('With enclosure: the wall thickness for the lumped air balance (default 2; measure it with elmer_thermal_run’s enclosure.file when unsure)'),
      vented: z.boolean().optional().describe('With enclosure: slots or holes let the inside air move (default false)'),
      inside_air_C: z.number().optional().describe('With enclosure: the inside air temperature by hand, instead of the lumped balance'),
      h_inside_W_m2K: z.number().positive().optional().describe(`With enclosure: h the inside surfaces see (default ${DEFAULTS.h_in_box})`),
      heat_from: z.object({ run: z.string().min(1).max(40).describe('The name of an openems_field_run run made with loss_to_elmer: true') }).optional().describe('Take the heat from a field run (phase 4′′′c): the field solver’s own local absorption field (W/kg) on its grid, which Elmer maps onto this mesh itself (Mesh2MeshSolver) and takes as its per-mass heat source in every body that overlaps it, multiplying by that body’s density; the bodies must sit where the field run’s lossy bodies sat. The power put in is then the field solver’s own absorbed power; conductor loss is not in it. Bodies may still carry watts of their own'),
      fluid: fluidSpec.optional(),
      transient: transientSpec.optional(),
      solver: solverSpec.optional(),
      sif_append: z
        .object({ simulation: z.string().optional(), constants: z.string().optional(), flow_solver: z.string().optional(), heat_solver: z.string().optional(), fluid_material: z.string().optional() })
        .optional()
        .describe('For someone who knows Elmer: raw lines appended to the named sections of the solver input (one keyword per line). The run reports them; a line Elmer rejects fails the run with its message'),
      faces: z.array(faceSpec).max(24).optional(),
      ambient_C: z.number().optional().describe(`Room temperature (default ${DEFAULTS.ambient_C})`),
      h_W_m2K: z.number().min(0).optional().describe(`Heat transfer coefficient on the outer skin, convection plus radiation (default ${DEFAULTS.h_free_air})`),
      mesh_mm: z.number().positive().optional().describe('Base element size in mm (default: the largest extent / 30, between 1 and 6)'),
      mesh_order: z.union([z.literal(1), z.literal(2)]).optional().describe('Element order (default 2 for solids alone, 1 with a fluid)'),
      element_cap: z.number().int().positive().optional().describe('Refuse a mesh above this many elements (default 400000 for solids, 300000 with a fluid; about a minute to solve for solids, tens of minutes with a fluid)'),
      timeout_s: z.number().positive().max(7200).optional().describe('Solver budget in seconds (default 900; 2400 with a fluid)'),
    },
  },
  async (args) => {
    try {
      const report = await runThermal3d(args, tools, log)
      return ok({ ...report, open: `The IDE opens the report as a coloured 3D model with the numbers beside it${report.files.glb_inside ? ' (with an inside view without the enclosure)' : ''}; the person sees it beside this conversation.` })
    } catch (err) {
      return fail(err)
    }
  },
)

/* ---------------- phase 4′′a: structural analysis, on request only ---------------- */

const structuralBody = z
  .object({
    name: z.string().min(1).max(40).describe('A short name, unique in the run'),
    file: z.string().optional().describe('Solid: a STEP, BREP or IGES file (an enclosure, a bracket, a heatsink, any solid)'),
    board: z.string().optional().describe('Solid: a .kicad_pcb as one isotropic slab body (fr4 by default); shell or plate: the board’s outline as a thin body of its thickness'),
    box: z.array(z.number()).length(6).optional().describe('Solid: a plain box [x0, y0, z0, x1, y1, z1] in mm'),
    sphere: z.array(z.number()).length(4).optional().describe('Solid: a sphere [x, y, z, radius] in mm'),
    offset: z.array(z.number()).length(3).optional().describe('Move this body by [dx, dy, dz] mm into the frame the others use (a board body starts at its outline’s lower-left corner at z = 0)'),
    rect: z.array(z.number()).length(4).optional().describe('Shell or plate: a rectangle [x0, y0, x1, y1] in mm'),
    disk: z.array(z.number()).length(3).optional().describe('Shell or plate: a disk [cx, cy, radius] in mm'),
    outline: z.array(z.array(z.number()).length(2)).min(3).optional().describe('Shell or plate: a polygon [[x, y], ...] in mm'),
    z: z.number().optional().describe('Shell: the height of the surface in mm (default 0; a plate is always at 0)'),
    thickness_mm: z.number().positive().optional().describe('Shell or plate: its thickness (a board body takes the board’s)'),
    pressure_Pa: z.number().optional().describe('Shell or plate: a pressure over the whole body in Pa (positive presses a plate down; for a shell, along its normal)'),
    line: z.array(z.number()).length(6).optional().describe('Beam: from [x0, y0, z0] to [x1, y1, z1] in mm'),
    section: z
      .object({ rect_mm: z.array(z.number().positive()).length(2).optional(), round_mm: z.number().positive().optional(), tube_mm: z.array(z.number().positive()).length(2).optional(), area_mm2: z.number().positive().optional(), I2_mm4: z.number().positive().optional(), I3_mm4: z.number().positive().optional(), J_mm4: z.number().positive().optional(), direction_2: z.array(z.number()).length(3).optional() })
      .optional()
      .describe('Beam: its cross section as rect_mm [w, h], round_mm d, tube_mm [d, wall], or the properties by hand; direction_2 is the section’s second principal axis (default: square to the beam)'),
    load_N_per_m: z.array(z.number()).length(3).optional().describe('Beam: a load per length along the whole beam, N/m, as [fx, fy, fz]'),
    material: z.string().optional().describe(`One of ${Object.keys(STRUCTURAL).join(', ')} (typical textbook values, named in the report), or give the constants`),
    youngs_GPa: z.number().positive().optional().describe('Young’s modulus in GPa, instead of or over the table'),
    poisson: z.number().min(0).max(0.499).optional(),
    density: z.number().positive().optional().describe('kg/m³ (for weight, modes and transients)'),
    expansion_1_K: z.number().optional().describe('Thermal expansion per kelvin (thermal stress)'),
    yield_MPa: z.number().positive().optional().describe('The strength the safety factor is judged against, MPa'),
    mesh_mm: z.number().positive().optional().describe('Element size in and around this body (default: the run’s base size, finer for a thin solid so it bends)'),
  })
  .describe('One body: a solid (file, board, box or sphere), a shell or plate (rect, disk, outline or board, with thickness_mm), or a beam (line with section), plus its material')

const faceBox = z.array(z.number()).length(6).describe('A bounding box [x0, y0, z0, x1, y1, z1] in mm that holds the face (an edge for a shell or plate, a point for a beam) and nothing else: a thin slab around a planar face')

const supportSpec = z.object({
  name: z.string().min(1).max(40),
  box: faceBox,
  body: z.string().optional().describe('Only this body’s face inside the box (when two bodies share the box)'),
  fixed: z.union([z.literal('all'), z.array(z.string())]).optional().describe('"all" (default) holds every direction; or a list: x, y, z (and for a shell or beam the rotations rx, ry, rz; for a plate w, rx, ry)'),
  displacement_mm: z.array(z.number()).length(3).optional().describe('A prescribed displacement [dx, dy, dz] in mm instead of zero (a press, a shim, an interference)'),
})

const loadSpec = z.object({
  name: z.string().min(1).max(40),
  box: faceBox,
  body: z.string().optional().describe('Only this body’s face inside the box'),
  newtons: z.array(z.number()).length(3).optional().describe('A total force [fx, fy, fz] in N, spread over the face (at a point for a beam, along an edge for a shell)'),
  pressure_Pa: z.number().optional().describe('Solid: a pressure in Pa along the face’s normal, positive pressing in'),
  traction_Pa: z.array(z.number()).length(3).optional().describe('Solid: a traction [tx, ty, tz] in Pa over the face'),
})

const contactSpec = z.object({
  name: z.string().min(1).max(40),
  body: z.string().describe('The body pressing (or the smaller one)'),
  on: z.string().describe('The body it touches'),
  box: faceBox.describe('A thin box around the touching region'),
  kind: z.enum(['tie', 'slip']).optional().describe('tie (default): the faces stay joined, as glued, soldered or bolted; slip: pressing and free to slide, parting when pulled (needs a prescribed displacement or a well-held pressing body to converge)'),
})

server.registerTool(
  'elmer_structural_run',
  {
    title: 'Structural analysis with Elmer (on request)',
    description:
      'Solve the mechanics of parts with Elmer, when and only when the person asks a structural question: the stress and deflection under a load, the safety factor, whether it resonates (natural frequencies and mode shapes), whether it buckles (the critical load), the thermal stress from a temperature (a uniform rise, or the field of a detailed thermal run mapped onto this mesh by Elmer itself), the motion after a step load (transient) or under a vibrating one (harmonic), large deformation, and two parts in contact (tied, or pressing and sliding). Bodies are solids (STEP files, the board as a slab, boxes, spheres), or thin bodies as shells, a plate or beams, each with a material from the table (typical values, named) or its own constants. Supports and loads go on faces named by a bounding box; a thermal stress run can take the thermal run’s bodies as they are. Back come each body’s maximum displacement and von Mises stress with where, the principal stresses, a safety factor (the strength over the solver’s stress, labelled as arithmetic), the reaction force at every support and the contact force at every contact (the solver’s own sums), the frequencies or load factors with mode shapes, the history of a transient, the convergence, the mesh, and a field model the IDE opens (colour by displacement, stress or temperature; the deformed shape at a chosen scale; modes animated). An input the person must supply (where it is held, what loads it, which temperature) is refused with the question to ask. Seconds for a part, a minute for a large one; modal, buckling and contact use a direct solver and a lower element cap. Cannot do: fatigue, creep, plasticity (the solve is elastic; a safety factor below 1 means the part yields), welding, fracture growth, assemblies in motion, parts that touch without a named contact, or a load from a flow (use elmer_coupled_run for a part bending in a stream).',
    inputSchema: {
      name: refName,
      analysis: z.enum(['static', 'thermal_stress', 'modal', 'buckling', 'transient', 'harmonic']).optional().describe('static (default): deflection and stress under the loads; thermal_stress: the same from a temperature (temperature_from or temperature_rise_K); modal: natural frequencies and mode shapes (no load); buckling: the multiple of the given load at which it buckles; transient: the motion after the load is applied as a step (transient.duration_s); harmonic: the amplitude under the load oscillating at harmonic.frequency_Hz'),
      element: z.enum(['solid', 'shell', 'plate', 'beam']).optional().describe('solid (default): 3D bodies; shell: thin bodies as surfaces with a thickness (an enclosure wall, a bracket, the board); plate: one flat plate in the x-y plane under pressure; beam: lines with a section (a frame, a pin). Shells, plates and beams offer static and modal analysis'),
      bodies: z.array(structuralBody).min(1).max(24).optional().describe('The bodies (may be left out for thermal_stress with temperature_from: the thermal run’s bodies are taken)'),
      supports: z.array(supportSpec).max(24).optional().describe('Where the parts are held: at least one, or the part is free (modal may be free-free)'),
      loads: z.array(loadSpec).max(24).optional(),
      contacts: z.array(contactSpec).max(8).optional().describe('Pairs of solid bodies that touch: meshed apart and joined by Elmer’s mortar contact'),
      gravity: z.string().optional().describe('Include the bodies’ own weight, with "-z" (or "+z", "-y", ...) as down'),
      temperature_from: z.string().optional().describe('thermal_stress: the run name of a detailed thermal run (elmer_thermal_3d); Elmer maps its temperature field onto this mesh from that run’s own result file'),
      temperature_rise_K: z.number().optional().describe('thermal_stress: a uniform rise above reference_C instead'),
      reference_C: z.number().optional().describe('thermal_stress: the stress-free temperature (default: the thermal run’s room, or 20)'),
      modes: z.number().int().min(1).max(40).optional().describe('modal or buckling: how many modes (default 6)'),
      transient: z.object({ duration_s: z.number().positive(), steps: z.number().int().min(2).max(2000).optional() }).optional().describe('transient: how long to follow the motion after the step, and in how many steps (default 40)'),
      harmonic: z.object({ frequency_Hz: z.number().positive(), damping_ratio: z.number().min(0).max(1).optional() }).optional().describe('harmonic: the excitation frequency and the damping ratio (default 0.02)'),
      nonlinear: z.boolean().optional().describe('Large deformation (ElasticSolve) instead of linear elasticity: when the deflection is not small against the part, or for a slip contact'),
      neo_hookean: z.boolean().optional().describe('With nonlinear: a Neo-Hookean material (rubber-like) instead of St. Venant-Kirchhoff'),
      solver: z
        .object({ linear_solver: z.enum(['iterative', 'direct']).optional(), max_iterations: z.number().int().positive().optional(), tolerance: z.number().positive().optional(), preconditioner: z.enum(['ILU0', 'ILU1', 'ILU2', 'None']).optional(), nonlinear_iterations: z.number().int().positive().optional(), nonlinear_tolerance: z.number().positive().optional(), relaxation: z.number().positive().max(1).optional(), ss_tolerance: z.number().positive().optional(), calculate_principal: z.boolean().optional() })
        .optional()
        .describe('For someone who knows the solver: Elmer’s own settings (defaults: iterative BiCGStabl with ILU1, direct umfpack for modal, buckling and contact)'),
      sif_append: z.object({ simulation: z.string().optional(), solver: z.string().optional(), material: z.string().optional() }).optional().describe('For someone who knows Elmer: raw lines appended to the named sections of the solver input'),
      mesh_mm: z.number().positive().optional().describe('Base element size in mm (default: the largest extent / 30, between 0.5 and 6)'),
      mesh_order: z.union([z.literal(1), z.literal(2)]).optional().describe('Element order (default 2 for solids, which bending needs; 1 for shells, plates and beams)'),
      element_cap: z.number().int().positive().optional().describe('Refuse a mesh above this many elements (default 400000; 120000 with a direct solver)'),
      timeout_s: z.number().positive().max(7200).optional().describe('Solver budget in seconds (default 1800)'),
    },
  },
  async (args) => {
    try {
      const report = await runStructural(args, tools, log)
      const { inputs, ...rest } = report
      return ok({ ...rest, open: 'The IDE opens the report as a field model (colour by field, the deformed shape, the modes animated) with the numbers beside it; the person sees it beside this conversation.' })
    } catch (err) {
      return fail(err)
    }
  },
)

/* ---------------- phase 4′′b: flow without a thermal question, on request only ---------------- */

const flowBody = z
  .object({
    name: z.string().min(1).max(40),
    file: z.string().optional().describe('A STEP, BREP or IGES file: a solid in the flow (an enclosure with vents, a fin, a part), or a porous zone when `porous` is given'),
    board: z.string().optional().describe('A .kicad_pcb as a slab body in the flow'),
    box: z.array(z.number()).length(6).optional().describe('A plain box [x0, y0, z0, x1, y1, z1] in mm'),
    sphere: z.array(z.number()).length(4).optional().describe('A sphere [x, y, z, radius] in mm'),
    offset: z.array(z.number()).length(3).optional(),
    porous: z.object({ resistivity: z.union([z.number().min(0), z.array(z.number().min(0)).length(3)]).optional(), permeability_m2: z.number().positive().optional() }).optional().describe('Make this body a porous zone instead of a solid: fluid with a Darcy resistivity in Pa·s/m² (one number, or [rx, ry, rz]), or a permeability in m² (the resistivity is the viscosity over it)'),
    mesh_mm: z.number().positive().optional(),
  })
  .describe('A solid in the flow (file, board, box or sphere), or a porous zone')

const flowFace = z.object({
  name: z.string().min(1).max(40),
  box: z.array(z.number()).length(6).describe('A thin bounding box around one planar opening or face of the fluid region'),
  kind: z.enum(['inlet', 'pressure_inlet', 'outlet', 'open', 'slip', 'wall']).describe('inlet: the fluid enters at velocity_m_s along direction (or at flow_rate_m3_s or flow_rate_l_min over the opening); pressure_inlet: enters at pressure_Pa; outlet or open: leaves at pressure_Pa (default 0); slip: no flow through, no friction; wall: a no-slip wall on the region’s own boundary (a duct’s wall)'),
  velocity_m_s: z.number().positive().optional(),
  direction: z.string().optional().describe('"+x", "-x", "+y", "-y", "+z" or "-z"'),
  flow_rate_m3_s: z.number().positive().optional(),
  flow_rate_l_min: z.number().positive().optional(),
  profile: z.enum(['uniform', 'developed']).optional().describe('inlet: uniform (default), or a developed profile across the walled directions (parabolic for laminar, the one-seventh power for turbulent) with the same mean'),
  pressure_Pa: z.number().optional(),
  temperature_C: z.number().optional().describe('compressible: the gas temperature at this inlet'),
  species: z.record(z.string(), z.number()).optional().describe('inlet: the value of each species entering here, by name (default: the species’ inlet value)'),
})

server.registerTool(
  'elmer_flow_run',
  {
    title: 'Flow analysis with Elmer (on request)',
    description:
      'Solve a flow with Elmer’s Navier-Stokes solver when, and only when, the person asks a flow question without a thermal one: the pressure drop through a duct, a vent or a filter, how the flow splits between openings, the force or the drag on a body, the wall shear, how fast a dissolved species reaches an outlet. The fluid fills a box (a duct, a channel, the space around bodies) or the cavity of an enclosure body, with solids cut out; openings are named faces (inlets with a speed or a flow rate, outlets at a pressure, open faces, slip faces, no-slip walls). Kinds: laminar (default; second-order elements, which the pressure needs), creeping (Stokes, for thick fluids and tiny parts), turbulent (k-epsilon by default; on a plain box region with no bodies a structured brick-cell mesh with Elmer’s wall law, where the turbulence equations settle in tens of iterations and a channel lands within a tenth of Dean’s friction; with bodies in the region, resolved no-slip walls on tetrahedra, where they converge slowly or not at all, which the report says; k-omega SST and Spalart-Allmaras as options) and compressible (a perfect gas, experimental, low Mach only). Options: a non-Newtonian viscosity (power law, Carreau, Cross), porous zones (bodies with a Darcy resistivity), species carried by the flow, a transient run, samples along a line read by Elmer’s own SaveLine. Back come each opening’s mean pressure and flow (the solver’s integrals), the pressure drop (inlet mean minus outlet mean, arithmetic), the force on each body and the wall shear (the solver’s sums and its shear-rate field), the Reynolds number and the regime, y+ on the walls for a turbulent run, the convergence, the samples, the history of a transient, and a field model (speed, pressure, shear rate, the turbulence quantities, each species) the IDE opens. A missing inlet speed or flow rate, or a region with no outlet, is refused with the question to ask. Cannot do: free surfaces and two-phase flow, particles, rotating parts, fans as geometry (a fan is an inlet speed), a body that bends with the flow (use elmer_coupled_run), heat (use elmer_thermal_3d with fluid for a flow with heat).',
    inputSchema: {
      name: refName,
      kind: z.enum(['laminar', 'creeping', 'turbulent', 'compressible']).optional(),
      medium: z.enum(['air', 'water', 'custom']).optional().describe(`The fluid (default air). Built in: ${Object.keys(FLUIDS).join(', ')}; custom needs properties`),
      properties: z.object({ density: z.number().positive().optional(), viscosity: z.number().positive().optional(), name: z.string().optional() }).optional().describe('SI overrides: density kg/m³, dynamic viscosity Pa·s'),
      region: z.enum(['box', 'enclosure']).optional(),
      box: z.array(z.number()).length(6).optional().describe('region box: [x0, y0, z0, x1, y1, z1] in mm, the fluid region'),
      enclosure: z.string().optional().describe('region enclosure: the body whose cavity holds the fluid; its vents become openings (name them as faces)'),
      bodies: z.array(flowBody).max(24).optional(),
      faces: z.array(flowFace).max(24).optional(),
      velocity_m_s: z.number().positive().optional().describe('A stream through a box region: its speed; the box gets an inlet and an outlet across the stream by itself'),
      direction: z.string().optional().describe('With velocity_m_s: the way the stream travels'),
      sides: z.enum(['slip', 'wall']).optional().describe('With a stream through a box: the four side faces as slip faces (default, a stream past the bodies) or no-slip walls (a duct)'),
      profile: z.enum(['uniform', 'developed']).optional().describe('The stream inlet’s profile (see faces)'),
      turbulence: z.object({ model: z.enum(['k-epsilon', 'sst', 'spalart-allmaras']).optional(), intensity: z.number().positive().max(1).optional() }).optional().describe('kind turbulent: the model (default k-epsilon) and the inlet turbulence intensity (default 0.05)'),
      viscosity_model: z.object({ model: z.enum(['power_law', 'carreau', 'cross', 'powell_eyring']), exponent: z.number().optional(), nominal_shear_rate: z.number().positive().optional(), critical_shear_rate: z.number().positive().optional(), viscosity_difference: z.number().optional(), transition: z.number().positive().optional() }).optional().describe('A non-Newtonian viscosity on the base viscosity: power law (exponent n, nominal shear rate), Carreau or Cross (viscosity difference, transition time, exponent)'),
      compressible: z.object({ temperature_C: z.number().optional(), pressure_Pa: z.number().positive().optional(), specific_heat_ratio: z.number().positive().optional(), heat_capacity: z.number().positive().optional(), conductivity: z.number().positive().optional() }).optional(),
      species: z.array(z.object({ name: z.string().min(1).max(20), diffusivity_m2_s: z.number().positive(), initial: z.number().optional(), inlet: z.number().optional(), unit: z.string().optional() })).max(6).optional().describe('Species carried by the flow (a dye, a salt, a gas): one advection-diffusion equation each'),
      transient: z.object({ duration_s: z.number().positive(), steps: z.number().int().min(2).max(2000).optional(), bdf_order: z.union([z.literal(1), z.literal(2)]).optional() }).optional(),
      samples: z.object({ from: z.array(z.number()).length(3), to: z.array(z.number()).length(3), divisions: z.number().int().min(2).max(400).optional() }).optional().describe('A line in mm along which Elmer samples pressure, velocity and the species (SaveLine)'),
      solver: z
        .object({ ss_max_iterations: z.number().int().positive().optional(), ss_tolerance: z.number().positive().optional(), nonlinear_iterations: z.number().int().positive().optional(), nonlinear_tolerance: z.number().positive().optional(), relaxation: z.number().positive().max(1).optional(), newton_after_iterations: z.number().int().min(0).optional(), newton_after_tolerance: z.number().positive().optional(), linear_max_iterations: z.number().int().positive().optional(), linear_tolerance: z.number().positive().optional(), preconditioner: z.enum(['ILU0', 'ILU1', 'ILU2', 'None']).optional(), stabilize: z.boolean().optional(), turbulence_relaxation: z.number().positive().max(1).optional(), turbulence_direct: z.boolean().optional() })
        .optional()
        .describe('For someone who knows the solver: Elmer’s own settings'),
      sif_append: z.object({ simulation: z.string().optional(), constants: z.string().optional(), flow_solver: z.string().optional(), material: z.string().optional() }).optional(),
      cut: z.union([z.object({ axis: z.enum(['x', 'y', 'z']), at_mm: z.number() }), z.literal(false)]).optional().describe('The plane the view slices the fluid on to show the inside (default: across the region’s thinnest direction through its middle; false for none)'),
      mesh_mm: z.number().positive().optional().describe('Base element size (default: the region’s largest extent / 30, between 0.5 and 6)'),
      wall_mesh_mm: z.number().positive().optional().describe('Element size next to the walls (default from the estimated boundary layer, or the y+ 30 cell for a turbulent run)'),
      margin_mm: z.number().positive().optional(),
      mesh_order: z.union([z.literal(1), z.literal(2)]).optional().describe('Element order (default 2; 1 for turbulent)'),
      structured: z.boolean().optional().describe('A turbulent run on a plain box region with no bodies takes a structured brick-cell mesh with Elmer’s wall law on its walls (the turbulence equations settle on it where they do not on tetrahedra); false keeps the tetrahedra'),
      element_cap: z.number().int().positive().optional().describe('Refuse a mesh above this many elements (default 300000)'),
      timeout_s: z.number().positive().max(7200).optional().describe('Solver budget in seconds (default 2400)'),
    },
  },
  async (args) => {
    try {
      const report = await runFlow(args, tools, log)
      const { inputs, ...rest } = report
      return ok({ ...rest, open: 'The IDE opens the report as a field model (speed, pressure, shear rate, the species) with the numbers beside it; the person sees it beside this conversation.' })
    } catch (err) {
      return fail(err)
    }
  },
)

/* ---------------- phase 4′′c: fluid-structure interaction ---------------- */

const motionSpec = z.object({
  axis: z.enum(['x', 'y', 'z']),
  kind: z.enum(['linear', 'sine']).optional().describe('linear (default with speed_m_s): a steady speed along the axis; sine: an oscillation'),
  speed_m_s: z.number().optional().describe('linear: the signed speed along the axis'),
  amplitude_mm: z.number().positive().optional().describe('sine: the amplitude'),
  frequency_Hz: z.number().positive().optional().describe('sine: the frequency'),
})

const coupledBody = z
  .object({
    name: z.string().min(1).max(40).describe('A short name, unique in the run'),
    file: z.string().optional().describe('A STEP, BREP or IGES file'),
    box: z.array(z.number()).length(6).optional().describe('A plain box [x0, y0, z0, x1, y1, z1] in mm'),
    sphere: z.array(z.number()).length(4).optional().describe('A sphere [x, y, z, radius] in mm'),
    offset: z.array(z.number()).length(3).optional(),
    flexible: z.boolean().optional().describe('This body bends with the flow (large deformation); needs a material or the constants. A body without it is rigid and only shapes the flow'),
    motion: motionSpec.optional().describe('kind motion: this rigid body is moved on this path and the fluid mesh follows it (a plunger, a valve, an oscillating part)'),
    material: z.string().optional().describe(`flexible: one of ${Object.keys(STRUCTURAL).join(', ')}, or give the constants`),
    youngs_GPa: z.number().positive().optional(),
    poisson: z.number().min(0).max(0.499).optional(),
    density: z.number().positive().optional().describe('kg/m³'),
    mesh_mm: z.number().positive().optional(),
  })
  .describe('One body in the stream: a file, a box or a sphere; flexible with a material, or rigid')


server.registerTool(
  'elmer_coupled_run',
  {
    title: 'Fluid-structure interaction and prescribed motion with Elmer (on request)',
    description:
      'Solve a flexible body in a stream (kind fsi), or a body or a piston moved on a prescribed path through the fluid (kind motion), when and only when the person asks how a part bends, flutters or is loaded by a flow, or what a moving part does to the fluid: a flap or a fin in a channel, a thin wall under a stream, a reed or a membrane; a plunger, a valve, an oscillating part, a piston at the region’s upstream end. Elmer’s Navier-Stokes solver on the fluid, its large-deformation elasticity solver on the body and its mesh-update solver carrying the body’s motion into the fluid mesh, coupled through Elmer’s own FSI condition on the body’s wetted surface, marched in time (the coupled loop is unstable as a steady run on this build, so every run is a transient). The fluid fills a box with the bodies cut out; the stream enters across the box at velocity_m_s along direction and leaves at the far side; the flexible body is held at its supports (thin boxes around the held faces). Back come the body’s largest displacement, the fluid’s force on each body and the reaction at each support (both the solvers’ own sums over the surfaces, whose agreement is the run’s check), the fastest point and the highest pressure, the step-by-step history (displacement, force, reaction) and whether the motion had settled by the end, and a field model (displacement as a morph target, speed, pressure) the IDE opens. Laminar flow only; a missing speed, duration or support is refused with the question to ask. Prescribed motion (kind motion): a rigid body with `motion` (linear at a speed, or a sine at an amplitude and frequency, along one axis) or the region face at the upstream end as a `piston`; Elmer’s mesh-update solver carries the path into the fluid mesh and its flow solver sees the moving wall; the travel must fit inside the box, since the mesh between the moving face and the far wall is squeezed; back come the fluid’s force on each body and the mesh’s own travel against the path. Cannot do: a flexible body and a prescribed motion in one run, a body moving more than most of the room ahead of it (a new run from the moved geometry), turbulence, free surfaces, contact between the body and a wall, heat (use elmer_thermal_3d with fluid for a flow with heat), a steady answer directly (read the end of the history).',
    inputSchema: {
      name: refName,
      kind: z.enum(['fsi', 'motion']).optional().describe('fsi (a flexible body in a stream, the default when a body is flexible) or motion (a body or a piston on a prescribed path; the default when one is given)'),
      medium: z.enum(['air', 'water', 'custom']).optional().describe(`The fluid (default water). Built in: ${Object.keys(FLUIDS).join(', ')}; custom needs properties`),
      properties: z.object({ density: z.number().positive().optional(), viscosity: z.number().positive().optional(), name: z.string().optional() }).optional(),
      box: z.array(z.number()).length(6).describe('[x0, y0, z0, x1, y1, z1] in mm: the fluid region around the bodies, with room upstream and downstream'),
      velocity_m_s: z.number().positive().optional().describe('The stream’s speed (needed for fsi; optional for motion, where the moving part may be the only thing stirring the fluid)'),
      direction: z.string().optional().describe('"+x", "-x", "+y", "-y", "+z" or "-z": the way the stream travels (default for motion: the motion’s axis)'),
      piston: motionSpec.optional().describe('kind motion: the region face at the upstream end of direction moves on this path and pushes the fluid (its axis must be the stream direction)'),
      sides: z.enum(['slip', 'wall']).optional().describe('The four side faces: slip (default, a body in a wide stream) or no-slip walls (a channel)'),
      bodies: z.array(coupledBody).min(1).max(24),
      supports: z.array(z.object({ name: z.string().min(1).max(40), box: z.array(z.number()).length(6), body: z.string().optional() })).max(12).optional().describe('Where each flexible body is held: a thin box around the held face (its root, its mount), with the body’s name when there are several'),
      transient: z.object({ duration_s: z.number().positive(), steps: z.number().int().min(5).max(2000).optional() }).describe('How long to follow the motion (a few passes of the stream over the body) and in how many steps (default 60)'),
      solver: z
        .object({ coupled_iterations: z.number().int().positive().optional(), ss_tolerance: z.number().positive().optional(), flow_nonlinear_iterations: z.number().int().positive().optional(), flow_relaxation: z.number().positive().max(1).optional(), elastic_relaxation: z.number().positive().max(1).optional(), elastic_nonlinear_iterations: z.number().int().positive().optional(), linear_max_iterations: z.number().int().positive().optional(), linear_tolerance: z.number().positive().optional() })
        .optional()
        .describe('For someone who knows the solver: the coupled iterations per step (default 8), the elasticity relaxation (default 0.7), the flow relaxation (default 0.8)'),
      sif_append: z.object({ simulation: z.string().optional(), flow_solver: z.string().optional(), elastic_solver: z.string().optional() }).optional(),
      cut: z.union([z.object({ axis: z.enum(['x', 'y', 'z']), at_mm: z.number() }), z.literal(false)]).optional().describe('The plane the view slices the fluid on to show the inside (default: across the region’s thinnest direction through its middle; false for none)'),
      mesh_mm: z.number().positive().optional(),
      wall_mesh_mm: z.number().positive().optional(),
      margin_mm: z.number().positive().optional(),
      element_cap: z.number().int().positive().optional().describe('Refuse a mesh above this many elements (default 250000)'),
      timeout_s: z.number().positive().max(7200).optional().describe('Solver budget in seconds (default 3600)'),
    },
  },
  async (args) => {
    try {
      const report = await runCoupled(args, tools, log)
      const { inputs, ...rest } = report
      return ok({ ...rest, open: 'The IDE opens the report as a field model (the displacement as the deformation, the speed and the pressure) with the history beside it; the person sees it beside this conversation.' })
    } catch (err) {
      return fail(err)
    }
  },
)

/* ---------------- phase 4′′d: the expert tier, the person's own Elmer input ---------------- */

server.registerTool(
  'elmer_raw_run',
  {
    title: 'Run your own Elmer solver input (expert)',
    description:
      'Run a complete Elmer solver input file (.sif) written by the person, unchanged, on a mesh the IDE makes from the same bodies the other tools take (physical volume i+1 is body i, the outer skin is boundary 1, named faces are boundaries 10, 11, ...), on the mesh of an earlier run by its name, or on a folder of Elmer mesh files of their own. Two substitutions only: {{mesh}} becomes the mesh folder and {{output}} the output file name; a result-output solver is appended when the file has none. This reaches every one of the 139 solver modules in this Elmer build (electrostatics, magnetodynamics, acoustics, the solvers the structured tools do not wrap, and any setting of the ones they do). Back come every column the file’s SaveScalars wrote (by label), every point field in the result with its range, the convergence from the log, and a field model the IDE opens. Only for someone who writes Elmer input themselves: never to fill a gap in the structured tools without saying so, and never with an input written on their behalf without their asking for it. A failing input fails the run with Elmer’s own message.',
    inputSchema: {
      name: refName,
      sif: z.string().max(200000).optional().describe('The solver input text'),
      sif_file: z.string().optional().describe('Or a .sif file (absolute, or relative to the workspace)'),
      mesh: z
        .object({
          bodies: z.array(bodySpec).max(24).optional().describe('Mesh these bodies (as elmer_thermal_3d numbers them: body i+1, outer skin 1); material and watts are ignored here, the file sets everything'),
          faces: z.array(z.object({ name: z.string(), box: z.array(z.number()).length(6), body: z.string().optional() })).max(24).optional().describe('Named faces by bounding box: boundary 10, 11, ... in the order given'),
          mesh_mm: z.number().positive().optional(),
          mesh_order: z.union([z.literal(1), z.literal(2)]).optional(),
          run: z.string().optional().describe('Or reuse the mesh of an earlier Elmer run by its name (its report says how the bodies and boundaries are numbered)'),
          folder: z.string().optional().describe('Or a folder holding mesh.header, mesh.nodes, mesh.elements and mesh.boundary'),
        })
        .describe('Where the mesh comes from: bodies, an earlier run, or a folder'),
      output_name: z.string().max(40).optional().describe('The output file name {{output}} stands for (default case)'),
      element_cap: z.number().int().positive().optional(),
      timeout_s: z.number().positive().max(7200).optional().describe('Solver budget in seconds (default 1800)'),
    },
  },
  async (args) => {
    try {
      const report = await runRaw(args, tools, log)
      const { inputs, ...rest } = report
      return ok({ ...rest, open: rest.view ? 'The IDE opens the report as a field model with every saved column beside it; the person sees it beside this conversation.' : 'No field was written; the saved columns are in the report.' })
    } catch (err) {
      return fail(err)
    }
  },
)

// A probe the health check and the gate use: the files the server stands on.
if (!existsSync(join(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'templates', 'thermal.sif.jinja'))) {
  log('elmer server: the thermal template is missing beside server.mjs')
}

await server.connect(new StdioServerTransport())
