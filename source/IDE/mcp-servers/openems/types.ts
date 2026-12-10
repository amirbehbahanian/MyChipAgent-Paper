/**
 * The S-parameter report the openEMS server writes (phase 5), shared by the
 * server, the main process and the renderer. No Node imports here, so the
 * browser bundle can use it.
 *
 * `run_ems.py` writes one `<name>.sparams.json` per run with everything the
 * view needs: the S-parameters in dB and degrees, the impedance seen at each
 * excited port, the trace delays, the line's characteristic impedance against
 * the textbook microstrip value, the power-balance check and what the solver
 * said about convergence. The server adds `files` and the board facts.
 */

export interface SparamCurve {
  from_port: number
  to_port: number
  mag_dB: number[]
  phase_deg: number[]
}

export interface SparamKey {
  min_dB: number
  max_dB: number
  at_start_dB: number
  at_stop_dB: number
}

export interface ImpedanceKey {
  median_ohm: number
  at_start_ohm: number
  at_stop_ohm: number
  at_best_match_ohm: number
  best_match_Hz: number
  min_ohm: number
  max_ohm: number
}

export interface PortCheck {
  name: string
  inside_region: boolean
  copper_on_layer: number | null
  copper_on_plane: number | null
  problems: string[]
}

export interface LineParameters {
  method?: string
  note?: string
  z0_ohm?: { median: number; spread_ohm: number; band_Hz: [number, number]; whole_band_min: number; whole_band_max: number }
  z0_vs_f?: { f_Hz: number[]; ohm: number[] }
  reference_impedance_ohm?: number
  length_mm?: number
  eps_eff?: { median: number; min: number; max: number }
  delay_ps_per_mm?: { median: number; min: number; max: number }
  microstrip_reference?: { z0_ohm: number; eps_eff: number; w_mm: number; h_mm: number; er: number; formula: string }
  z0_vs_reference_pct?: number
  eps_eff_vs_reference_pct?: number
}

export interface PowerCheck {
  ok: boolean
  worst_power_sum: number
  at_Hz: number | null
  ports: Record<string, { max_power_sum: number; at_Hz: number; median_power_sum: number }>
  note: string
}

export interface SparamReport {
  ok: boolean
  name: string
  ports: { index: number; name: string; excite: boolean; impedance: number; layer: number; plane: number }[]
  frequency_Hz: { start: number; stop: number }
  /** Thinned to about 400 points for display; the CSV files hold all 1001. */
  frequencies_Hz?: number[]
  s: Record<string, SparamCurve>
  z: Record<string, { port: number; abs_ohm: number[]; arg_deg: number[] }>
  delay: Record<string, { from_port: number; to_port: number; ns: number[]; median_ns: number; min_ns: number; max_ns: number }>
  key: Record<string, SparamKey | ImpedanceKey>
  line?: LineParameters
  power_check?: PowerCheck | null
  convergence: { settled: boolean; note: string }
  solver?: { iterations: number; cells: number; seconds: number; mcells_per_s: number | null }
  slice?: {
    region_mm: [number, number, number, number]
    region_size_mm: [number, number]
    pixel_um: number
    copper_layers: string[]
    copper_coverage: Record<string, number>
    port_checks: PortCheck[]
    stackup_source: string
    notes: string[]
  }
  /** Added by the server: where the files are. */
  files: Record<string, string>
  timings_s: Record<string, number>
  notes: string[]
  log?: string
  /** Added by the server: the board and the ports as the agent gave them (board frame, mm). */
  board?: { file: string; bbox_mm: [number, number]; thickness_mm: number; copper_layers: string[] }
  ports_in?: { name: string; x: number; y: number; rot: number; layer: number; plane: number; width_mm: number; impedance: number; excite: boolean }[]
  port_kind?: 'lumped' | 'msl'
  /** Phase 4′′′c: the walls as given, and the slice's far field through the solver's own transform, when asked for. */
  walls?: string[]
  far_field?: { source: string; frequencies_Hz: number[]; theta_deg: number[]; phi_deg: number[]; Dmax_dBi: (number | null)[]; Dmax: number[]; Prad_W: number[]; cuts: { f_Hz: number; phi_deg: number; dBi: number[] }[]; note: string }
}

/* ---------------- phase 4′′′: the general field run ---------------- */

export type FieldKind = 'antenna' | 'transmission_line' | 'waveguide' | 'filter' | 'shielding' | 'scattering' | 'absorption' | 'custom' | 'raw'

/** One scalar field the field model carries (`_F<k>` in the GLB), as the Elmer server's viewer reads it. */
export interface FieldViewField {
  id: string
  label: string
  unit: string
  min: number
  max: number
}

/** What a field report tells the viewer: the same shape as the Elmer server's FieldModelView, so the one viewer serves both. */
export interface FieldView {
  vertices: number
  triangles: number
  fields: FieldViewField[]
  morphs: { id: string; label: string; unit: string }[]
  suggested_scale: number
  extent_mm: number
  cut?: { axis: 'x' | 'y' | 'z'; at_mm: number; vertices: number; triangles: number } | null
}

export interface FieldPort {
  index: number
  name: string
  label: string | null
  kind: string
  excite: boolean
  impedance: number | null
  start_mm: [number, number, number]
  stop_mm: [number, number, number]
}

export interface FieldEstimate {
  cells: number
  lines: [number, number, number]
  dt_s: number
  max_steps: number
  solves: number
  seconds_worst: number
  mcells_per_s_assumed: number
  speed_source: string
  budget_s: number
  cell_cap: number
  res_air_mm: number
  res_fine_mm: number
  simulated_time_worst_s: number
}

export interface FarField {
  source: string
  frequencies_Hz: number[]
  theta_deg: number[]
  phi_deg: number[]
  Dmax_dBi: (number | null)[]
  Dmax: number[]
  Prad_W: number[]
  /** The driven port's accepted power at each far-field frequency, from its port class. */
  P_acc_W: (number | null)[]
  cuts: { f_Hz: number; phi_deg: number; dBi: number[] }[]
  /** Where S11 of the driven port is lowest, when below -6 dB: the frequency the far field is read at by default. */
  s11_min_Hz: number | null
  note?: string
  pattern_floor_dBi?: number
  pattern_Dmax_dBi?: number
}

export interface ProbeTrace {
  name: string
  kind: 'voltage' | 'current' | 'E' | 'H'
  unit: string
  driven_by: number
  t_s: number[]
  values: number[]
  f_Hz: number[]
  mag: number[]
  phase_deg: number[]
  max: number | null
  at_s: number | null
}

export interface SarResult {
  source: string
  method: string
  mass_g: number
  frequency_Hz: number
  peak_W_kg: number
  peak_at_mm: [number, number, number]
  absorbed_W: number | null
  exposed_mass_kg: number | null
  accepted_W: number | null
  note: string
  file: string
}

export interface FieldBody {
  name: string
  shape: Record<string, unknown> & { kind: string }
  material: { id: string; kind: string; epsilon: number | null; kappa_S_m: number | null; conductivity_S_m: number | null; density: number | null; source: string }
  bbox_mm: [number, number, number, number, number, number]
  priority: number
  source: string
}

/** `<name>.field.json`: a general field run's report (phase 4′′′), or the raw tier's (`field_kind` "raw"). */
export interface FieldReport {
  ok: boolean
  kind: 'field'
  field_kind: FieldKind
  name: string
  what: string
  ports: FieldPort[]
  frequency_Hz: { start: number; stop: number }
  frequencies_Hz: number[]
  s: Record<string, SparamCurve>
  z: Record<string, { port: number; abs_ohm: number[]; arg_deg: number[]; re_ohm?: number[]; im_ohm?: number[] }>
  z_ref: Record<string, { median_ohm: number | null; values: number[] | null; source: string }>
  delay: Record<string, { from_port: number; to_port: number; ns: number[]; median_ns: number; min_ns: number; max_ns: number }>
  key: Record<string, (SparamKey & { min_at_Hz?: number }) | ImpedanceKey>
  power_check: PowerCheck | null
  convergence: { settled: boolean; note: string }
  solver: { iterations: number; cells: number; seconds: number; mcells_per_s: number | null } | null
  estimate: FieldEstimate | null
  far_field: FarField | null
  probes: ProbeTrace[]
  sar: SarResult | null
  wave: { E_dir: number[]; k_dir: number[]; f0_Hz: number; incident_amplitude?: number[]; f_Hz?: number[]; source: string } | null
  shielding?: { probe: string; with_dB: number[]; reference_run: string | null } | null
  planes: { name: string; plane: { axis: 'x' | 'y' | 'z'; at_mm: number }; at_mm: number }[]
  bodies: FieldBody[]
  walls: string[]
  box: { start: [number, number, number]; stop: [number, number, number]; source: string }
  mesh: { cells_per_wavelength: number; res_air_mm: number; res_fine_mm: number | null; lines: [number, number, number] | null; cells: number | null; wavelength_mm: number }
  inputs?: Record<string, unknown> & { sources: Record<string, unknown> }
  view: FieldView | null
  pattern_view: FieldView | null
  preview_view: FieldView | null
  files: Record<string, string>
  timings_s: Record<string, number>
  notes: string[]
  /** The raw tier: the script and what it left in its namespace. */
  script?: { file: string; sha256: string; lines: number }
  figures?: string[]
  namespace?: Record<string, unknown>
}

/** `<name>.geometry.json`: the bodies resolved and previewed, nothing solved. */
export interface GeometryReport {
  ok: boolean
  kind: 'geometry'
  name: string
  what: string
  bodies: FieldBody[]
  bbox_mm: [number, number, number, number, number, number]
  size_mm: [number, number, number]
  wavelengths_mm_at_f_stop: Record<string, { epsilon: number; wavelength_mm: number }>
  mesh_hint: { res_air_mm: number; cells_per_wavelength: number; f_stop_Hz: number }
  view: FieldView | null
  files: { dir: string; spec: string; glb: string | null; glb_rel: string | null }
  notes: string[]
}
