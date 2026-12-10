/**
 * Thermal result shapes shared by the Elmer server, the main process and the
 * renderer. No Node imports here, so the browser bundle can use them.
 *
 * The server writes one `<name>.thermal.json` per run with everything the
 * view needs: the board outline, the components with their power, the
 * temperatures on both faces as rasters, and the hotspots. The VTU result
 * stays beside it for other tools; the window never parses it.
 */

export interface ThermalRaster {
  /** Cells across (x) and down (y); temperatures in `values`, row-major from y min, -1 outside the board. */
  nx: number
  ny: number
  /** Board-space origin and cell size in mm, so the raster maps onto the outline. */
  x0: number
  y0: number
  cell: number
  /** Temperature in °C per cell; null where the cell is outside the board. */
  values: (number | null)[]
  min: number
  max: number
}

export interface ThermalComponent {
  ref: string
  value: string
  footprint: string
  side: 'top' | 'bottom'
  /** Centre and size of the heat-source patch in board mm. */
  x: number
  y: number
  w: number
  h: number
  /** Power the agent gave; 0 for a part that only sits there. */
  watts: number
  /** Share of that power entering the board (the rest leaves the package top directly). */
  into_board: number
  /** Temperatures under the patch from the solve; null for an unpowered part that was not meshed as a patch. */
  t_max: number | null
  t_mean: number | null
}

export interface ThermalHotspot {
  /** Board mm and which face. */
  x: number
  y: number
  side: 'top' | 'bottom'
  t: number
  /** The powered component whose patch covers or is nearest this spot. */
  nearest: string | null
}

export interface ThermalReport {
  ok: boolean
  name: string
  board: {
    file: string
    outline: [number, number][]
    holes: [number, number][][]
    thickness_mm: number
    copper_layers: { name: string; thickness_um: number; coverage: number }[]
    /** The effective conductivities the homogenised slab was solved with, W/(m·K). */
    k_inplane: number
    k_through: number
  }
  environment: {
    ambient_C: number
    /** The heat transfer coefficient on the board's faces, W/(m²·K), convection and radiation together. */
    h_W_m2K: number
    /** The temperature the board faces see: the room, or the air inside the enclosure after the lumped step. */
    external_C: number
    /** The same for the board's edges; 0 means insulated. */
    h_sides_W_m2K: number
    enclosure: null | {
      outer_mm: [number, number, number]
      wall_mm: number
      material: string
      k_wall: number
      vented: boolean
      h_inside: number
      h_outside: number
      /** The lumped resistances that lifted the air inside, K/W. */
      r_wall_in: number
      r_wall_cond: number
      r_wall_out: number
      air_rise_K: number
      /** Phase 6: the enclosure file the size was measured from (FreeCAD's STEP or FCStd), or null when the numbers were given by hand. */
      file: string | null
      /** Where the wall thickness came from: given by hand, the closed cavity of the file, the solid's volume (an open box), or the default. */
      wall_from: 'given' | 'cavity' | 'volume' | 'default'
      measured: null | {
        file: string
        outer_mm: [number, number, number]
        wall_mm: number | null
        wall_from: 'given' | 'cavity' | 'volume' | 'default'
        outer_from: 'given' | 'file'
        closed: boolean | null
        cavity_mm: [number, number, number] | null
        volume_mm3: number
        note: string
      }
    }
  }
  power: {
    total_W: number
    into_board_W: number
  }
  mesh: {
    size_mm: number
    patch_size_mm: number
    order: 1 | 2
    nodes: number
    elements: number
    boundary_elements: number
  }
  result: {
    t_max: number
    t_min: number
    t_mean: number
    /** Location of the maximum, board mm and face. */
    hot_x: number
    hot_y: number
    hot_side: 'top' | 'bottom'
    hot_component: string | null
    hotspots: ThermalHotspot[]
    /**
     * The energy balance: the heat leaving through every convecting face, integrated over the
     * result (h·(T−T_ext)·area), against the power put in. A ratio near 1 means the solve
     * conserved energy. `lumped_rise_K` is P/(hA), what a uniform plate would rise.
     */
    check: { power_in_W: number; power_out_W: number; ratio: number; mean_face_rise_K: number; lumped_rise_K: number; spreading: number; note: string }
    /** Elmer's own max, min and node-mean from SaveScalars, for cross-checking the parser. */
    scalars: { max: number; min: number; mean: number } | null
  }
  components: ThermalComponent[]
  rasters: { top: ThermalRaster; bottom: ThermalRaster }
  timings_ms: { geometry: number; mesh: number; convert: number; solve: number; parse: number; total: number }
  files: Record<string, string>
  /** Warnings worth telling the person: parts without power, a coarse mesh, an enclosure guessed from defaults. */
  notes: string[]
}

/** One body of a detailed 3D run (phase 4′). */
export interface Thermal3dBody {
  name: string
  kind: 'file' | 'polygon' | 'box' | 'sphere'
  source: string
  material: string
  k_W_mK: number | { in_plane: number; through: number }
  watts: number
  volume_mm3: number
  bbox_mm: [number, number, number, number, number, number]
  cells: number
  t_max: number | null
  t_mean: number | null
  t_min: number | null
  hot_xyz_mm: [number, number, number] | null
}

/** The kinds a named face can have: on a solid, or on the fluid's exposed surface. */
export type Thermal3dFaceKind = 'fixed' | 'flux' | 'convection' | 'inlet' | 'outlet' | 'open' | 'far' | 'slip'

/** The fluid of a detailed run that meshed the air (or water), when the person asked for it. */
export interface Thermal3dFluid {
  medium: string
  name: string
  region: 'enclosure' | 'box'
  box_mm: [number, number, number, number, number, number]
  flow: 'natural' | 'forced'
  inlet: null | { velocity_m_s: number; direction: string; temperature_C: number }
  properties: { density: number; viscosity: number; conductivity: number; heat_capacity: number; expansion: number }
  volume_mm3: number
  cells: number
  wall_mesh_mm: number
  t_mean: number | null
  t_max: number | null
  speed_max_m_s: number | null
  speed_mean_m_s: number | null
  fastest_xyz_mm: [number, number, number] | null
  /** The solver's own flux through the fluid's walls: the heat the solids conduct into the fluid (first-order on a first-order mesh). */
  heat_into_fluid_W: number
  /** Whether the fluid has exposed faces (a box region, or vents); a sealed cavity has none. */
  openings: boolean
  regime: { length_m: number; rayleigh: number | null; reynolds: number | null; laminar: boolean; note: string }
  boundary_layer_mm: number | null
  layer_resolved: boolean | null
}

/** The report `elmer_thermal_3d` writes as `<name>.thermal3d.json`, shown beside a coloured GLB of the surface. */
export interface Thermal3dReport {
  ok: boolean
  kind: 'thermal3d'
  name: string
  what: string
  /** How the equations were marched: a steady loop, a false transient (pseudo time, buoyancy's robust path), or a real transient. */
  scheme: 'steady' | 'false_transient' | 'transient'
  bodies: Thermal3dBody[]
  fluid: Thermal3dFluid | null
  enclosure: null | {
    body: string
    /** The lumped inside air; null when the cavity's air was meshed instead (`meshed_air`). */
    inside_air_C: number | null
    air_rise_K: number | null
    h_inside: number | null
    wall_mm: number | null
    meshed_air: boolean
    inside_surface: null | { t_min: number; t_max: number; t_mean: number }
  }
  faces: { name: string; kind: Thermal3dFaceKind; auto: boolean; t_min: number | null; t_max: number | null; t_mean: number | null; nodes: number; area_m2: number; flux_W: number }[]
  environment: {
    ambient_C: number
    h_outer_W_m2K: number
    outer_surface: null | { t_min: number; t_max: number; t_mean: number; area_m2: number }
  }
  power: { total_W: number; per_body: Record<string, number>; from_field_W?: number | null }
  /** Phase 4′′′c: a heat source mapped from a field run's own absorption field, if any. */
  heat_sources?: { kind: 'field'; run: string; file: string; variable: string; unit: string; frequency_Hz: number | null; peak_W_kg: number | null; absorbed_W_source: number | null; heat_leaving_W: number; bodies: string[]; note: string }[]
  result: {
    t_max: number
    t_min: number
    hot_body: string | null
    hot_xyz_mm: [number, number, number]
    check: {
      power_in_W: number
      power_out_W: number
      ratio: number
      ok: boolean | null
      /** The relative margin the ratio was judged against (3 % for solids, wider when a gradient flux is in the sum). */
      tolerance: number
      /** Every way heat leaves, all from the solver's integrals: convection on the skin, to the lumped inside air, on convecting faces; conduction through held faces; and the flux into the fluid through its walls (counted only when the fluid has openings). */
      parts: { skin_W: number; inside_W: number; faces_W: number; held_W: number; fluid_W: number | null }
      note: string
    }
  }
  convergence: { converged: boolean; scheme: 'steady' | 'false_transient' | 'transient'; coupled_iterations: number; last_change: Record<string, number>; settled: null | { ok: boolean; drift_pct_per_step: number } }
  /** A real transient: the history of the extremes per step; null for a steady or false-transient run. */
  transient: null | { duration_s: number; steps: number; dt_s: number; start_C: number; history: { t_s: number; t_max: number; t_min: number; t_mean: number }[] }
  solver: Record<string, unknown>
  mesh: { nodes: number; elements: number; boundary_elements: number; tetrahedra: number; order: 1 | 2; base_mm: number; per_body_mm: Record<string, number>; element_cap: number }
  timings_ms: Record<string, number>
  files: { report: string; report_rel: string; glb: string; glb_rel: string; glb_inside: string | null; glb_inside_rel: string | null; vtu: string; dir: string }
  view: { vertices: number; triangles: number; t_min: number; t_max: number; inside: null | { vertices: number; triangles: number } }
  notes: string[]
  /** The input as given (phase 4′′), so a structural run can take `temperature_from` this run. */
  inputs?: Record<string, unknown>
}

/* ---------------- phase 4′′: the field model and the structural report ---------------- */

/** One scalar field the field model carries (`_F<k>` in the GLB), with its range for the colour scale. */
export interface FieldModelField {
  id: string
  label: string
  unit: string
  min: number
  max: number
}

/** What a field-model report tells the viewer: the fields, the morph targets (the displacement, or each mode) and a starting deformation scale. */
export interface FieldModelView {
  vertices: number
  triangles: number
  fields: FieldModelField[]
  morphs: { id: string; label: string; unit: string }[]
  suggested_scale: number
  extent_mm: number
  /** The plane the model's `cut` mesh slices the volume on (flow and coupled runs), or absent. */
  cut?: { axis: 'x' | 'y' | 'z'; at_mm: number; vertices: number; triangles: number } | null
}

export type StructuralAnalysis = 'static' | 'thermal_stress' | 'modal' | 'buckling' | 'transient' | 'harmonic'
export type StructuralElement = 'solid' | 'shell' | 'plate' | 'beam'

export interface StructuralBody {
  name: string
  kind: string
  source: string
  material: string
  properties: {
    youngs_GPa: number
    poisson: number
    density: number
    expansion_1_K: number
    yield_MPa: number | null
    strength: string | null
    source: string
    thickness_mm: number | null
    section: null | { shape: string; area_mm2: number; I2_mm4: number; I3_mm4: number; J_mm4: number }
  }
  volume_mm3: number | null
  area_mm2: number | null
  length_mm: number | null
  bbox_mm: number[]
  cells: number
  displacement_max_mm: number | null
  displacement_max_xyz_mm: number[] | null
  vonmises_max_MPa: number | null
  vonmises_mean_MPa: number | null
  vonmises_max_xyz_mm: number[] | null
  principal_max_MPa: number | null
  principal_min_MPa: number | null
  temperature: null | { min_C: number; max_C: number; mean_C: number }
  /** Arithmetic on the solver's numbers: the material's strength over the body's maximum von Mises stress. */
  safety_factor: number | null
}

/** The report `elmer_structural_run` writes as `<name>.structural.json`, shown beside its field model. */
export interface StructuralReport {
  ok: boolean
  kind: 'structural'
  name: string
  what: string
  analysis: StructuralAnalysis
  element: StructuralElement
  nonlinear: boolean
  bodies: StructuralBody[]
  supports: { name: string; fixed: boolean[]; displacement_mm: number[]; area_m2: number; nodes: number; reaction_N: number[] | null; reaction_magnitude_N: number | null }[]
  loads: { name: string; kind: 'force' | 'pressure' | 'traction'; area_m2: number; given: Record<string, unknown>; applied_N: number | number[] }[]
  contacts: { name: string; kind: 'tie' | 'slip'; bodies: string[]; area_m2: number; contact_force_N: number | null; normal_load_max_Pa: number | null; normal_load_min_Pa: number | null; active_nodes: number | null }[]
  gravity: string | null
  temperature: null | { from: string; reference_C: number; uniform_C: number | null; field: null | { min: number; max: number; mean: number } }
  result: {
    displacement_max_mm: number | null
    displacement_max_xyz_mm: number[] | null
    vonmises_max_MPa: number | null
    vonmises_max_xyz_mm: number[] | null
    stressed_body: string | null
    weakest: null | { body: string; safety_factor: number; strength: string | null }
    reactions_N: (number[] | null)[]
    applied_N: (number | number[])[]
  }
  modes: null | { n: number; eigenvalue?: number; frequency_Hz?: number; load_factor?: number; critical_load_N?: number | null; largest_motion_xyz_mm: number[] | null }[]
  transient: null | { duration_s: number; steps: number; dt_s: number; history: { t_s: number; displacement_max_mm: number | null; vonmises_max_MPa: number | null }[] }
  harmonic: null | { frequency_Hz: number; damping_ratio: number; amplitude_max_mm: number | null }
  convergence: { converged: boolean; nonlinear_iterations: number; last_change: number | null; coupled: number }
  solver: Record<string, unknown>
  mesh: { nodes: number; elements: number; boundary_elements: number; cells: number; order: 1 | 2; base_mm: number; per_body_mm: Record<string, number>; element_cap: number; dimension: 1 | 2 | 3 }
  timings_ms: Record<string, number>
  files: { report: string; report_rel: string; glb: string; glb_rel: string; vtu: string; dir: string }
  view: FieldModelView
  notes: string[]
  inputs?: Record<string, unknown>
}

/** The report `elmer_raw_run` writes as `<name>.raw.json` (phase 4′′d): whatever the person's file saved. */
export interface RawReport {
  ok: boolean
  kind: 'raw'
  name: string
  what: string
  mesh_source: Record<string, unknown>
  mesh: { nodes: number; elements: number; boundary_elements: number; cells: number }
  scalars: { columns: string[]; rows: number[][]; row_count: number; last: Record<string, number | null> | null }
  other_scalars: Record<string, { columns: string[]; rows: number[][]; row_count: number }>
  fields: { name: string; components: number; min: number | null; max: number | null; mean: number | null }[]
  result_files: string[]
  convergence: { coupled_iterations: number; last_change: Record<string, number>; non_finite: boolean }
  added_output_solver: boolean
  timings_ms: Record<string, number>
  files: { report: string; report_rel: string; glb: string | null; glb_rel: string | null; sif: string; log: string; dir: string }
  view: FieldModelView | null
  notes: string[]
  inputs?: Record<string, unknown>
}

/** A prescribed path (phase 4′′c, kind motion): a steady speed or a sine along one axis, and the travel at the end of the run. */
export interface CoupledMotion {
  kind: 'linear' | 'sine'
  axis: string
  speed_m_s: number | null
  amplitude_mm: number | null
  frequency_Hz: number | null
  prescribed_travel_mm: number
}

/** The report `elmer_coupled_run` writes as `<name>.coupled.json` (phase 4′′c): a flexible body in a stream or a body on a prescribed path, marched in time. */
export interface CoupledReport {
  ok: boolean
  kind: 'coupled'
  name: string
  what: string
  /** fsi: a flexible body in a stream; motion: a body or a piston moved on a prescribed path, the mesh following. */
  coupling: 'fsi' | 'motion'
  /** motion: the region's upstream face moving on this path, or null. */
  piston: null | CoupledMotion
  fluid: { medium: string; name: string; properties: { density: number; viscosity: number }; box_mm: number[]; cells: number; stream: { velocity_m_s: number; direction: string; sides: string } }
  regime: { reynolds: number; length_m: number; speed_m_s: number; laminar: boolean }
  bodies: { name: string; flexible: boolean; motion: null | (CoupledMotion & { fluid_force_N: number[] | null }); material: string; properties: null | { youngs_GPa: number; poisson: number; density: number }; cells: number; volume_mm3: number; bbox_mm: number[]; displacement_max_mm: number | null; displacement_max_xyz_mm: number[] | null }[]
  supports: { name: string; body: string; reaction_N: number[] | null }[]
  /**
   * fsi: the fluid's force on each flexible body against its support's reaction, both the solvers' own sums.
   * motion: the mesh solver's travel of each moving body against the path prescribed, with the fluid's force on it.
   */
  checks: ({ body: string; fluid_force_N: number[] | null; reaction_N: number[] | null; ratio: number | null; note: string } | { body: string; prescribed_travel_mm: number; mesh_travel_mm: number | null; ratio: number | null; fluid_force_N: number[] | null; note: string })[]
  result: { displacement_max_mm: number; displacement_max_body: string | null; speed_max_m_s: number | null; pressure_max_Pa: number | null; settled: null | { ok: boolean; drift_pct_per_step: number } }
  transient: { duration_s: number; steps: number; dt_s: number; history: { t_s: number; displacement_max_mm: number | null; speed_max_m_s: number | null; fluid_force_N: Record<string, number[]>; reaction_N: Record<string, number[]> }[] }
  solver: Record<string, unknown>
  mesh: { nodes: number; elements: number; boundary_elements: number; cells: number; order: 1; base_mm: number; wall_mm: number; margin_mm: number; per_body_mm: Record<string, number>; element_cap: number }
  timings_ms: Record<string, number>
  files: { report: string; report_rel: string; glb: string; glb_rel: string; vtu: string; dir: string }
  view: FieldModelView
  notes: string[]
  inputs?: Record<string, unknown>
}

/** The report `elmer_flow_run` writes as `<name>.flow.json` (phase 4′′b), shown beside its field model. */
export interface FlowReport {
  ok: boolean
  kind: 'flow'
  name: string
  what: string
  flow_kind: 'laminar' | 'creeping' | 'turbulent' | 'compressible'
  fluid: { medium: string; name: string; properties: { density: number; viscosity: number }; region: 'box' | 'enclosure'; box_mm: number[]; volume_mm3: number; cells: number }
  regime: {
    reynolds: number
    length_m: number
    hydraulic_diameter_m: number
    laminar: boolean
    turbulence: null | { model: string; intensity: number; inlet_k: number; inlet_dissipation: number; walls: string }
    compressible: null | Record<string, number>
    viscosity_model: null | Record<string, unknown>
    creeping: boolean
  }
  bodies: { name: string; kind: string; porous: number[] | null; volume_mm3: number; cells: number; bbox_mm: number[] }[]
  faces: {
    name: string
    kind: string
    auto: boolean
    axis: string
    area_m2: number
    pressure_mean_Pa: number | null
    flow_m3_s: number | null
    flow_l_min: number | null
    speed_mean_m_s: number | null
    shear_rate_max_1_s: number | null
    shear_rate_mean_1_s: number | null
    wall_shear_mean_Pa: number | null
    y_plus_mean: number | null
    given: Record<string, unknown> | null
  }[]
  walls: { name: string; body: string | null; area_m2: number; force_N: number[] | null; force_magnitude_N: number | null; shear_rate_max_1_s: number | null; shear_rate_mean_1_s: number | null; wall_shear_mean_Pa: number | null; y_plus_mean: number | null }[]
  species: { name: string; diffusivity_m2_s: number; inlet: number; initial: number; min: number | null; max: number | null; mean: number | null }[]
  result: {
    speed_max_m_s: number | null
    speed_max_xyz_mm: number[] | null
    pressure_max_Pa: number | null
    pressure_min_Pa: number | null
    pressure_drop_Pa: number | null
    inflow_m3_s: number
    outflow_m3_s: number
    forces_N: { body: string | null; force_N: number[] | null }[]
  }
  samples: null | { from: number[]; to: number[]; points: { xyz_mm: (number | null)[]; pressure_Pa: number | null; velocity_m_s: number[] | null; speed_m_s: number | null; species: Record<string, number | null> }[] }
  transient: null | { duration_s: number; steps: number; dt_s: number; history: { t_s: number; speed_max_m_s: number | null; faces: Record<string, { pressure_mean_Pa: number | null; flow_m3_s: number | null }> }[] }
  convergence: { converged: boolean; coupled_iterations: number; last_change: Record<string, number> }
  solver: Record<string, unknown>
  mesh: { nodes: number; elements: number; boundary_elements: number; cells: number; order: 1 | 2; base_mm: number; wall_mm: number; margin_mm: number; layer_estimate_mm: number | null; per_body_mm: Record<string, number>; element_cap: number }
  timings_ms: Record<string, number>
  files: { report: string; report_rel: string; glb: string; glb_rel: string; vtu: string; dir: string }
  view: FieldModelView
  notes: string[]
  inputs?: Record<string, unknown>
}
