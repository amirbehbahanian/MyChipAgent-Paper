/**
 * The flow view (phase 4′′b): a flow run's report beside its field model.
 *
 * - The model is the fluid's surfaces (its walls and openings) from the GLB
 *   the server wrote, coloured by the field chosen here (speed, pressure,
 *   shear rate, the turbulence quantities, each species).
 * - Beside it: the pressure drop, the fastest point, the regime, each opening
 *   with its mean pressure and flow, each wall with the force on it and its
 *   shear, the species, the samples along the line, the transient history,
 *   the solve and the server's notes.
 *
 * Nothing here is computed: every number is read from the report.
 */
import { useState } from 'react'
import type { FilePreview } from '../../../preload/api'
import { FIELD_SCALE_CSS, FieldModel } from './FieldModel'
import { fmtSize } from './SideBar'

type Props = { p: Extract<FilePreview, { kind: 'flow' }> }

function fmt(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '?'
  const a = Math.abs(v)
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(2)
  return v.toFixed(a >= 100 ? 1 : digits)
}

function vec(v: number[] | null | undefined, digits = 3): string {
  return v ? `(${v.map((x) => fmt(x, digits)).join(', ')})` : '?'
}

/** The pressure along the sampled line, from the report. */
function Samples({ s }: { s: NonNullable<Props['p']['report']['samples']> }) {
  const w = 260
  const ht = 70
  const pts = s.points.filter((p) => p.pressure_Pa !== null)
  if (pts.length < 2) return null
  const ys = pts.map((p) => p.pressure_Pa as number)
  const y0 = Math.min(...ys)
  const y1 = Math.max(...ys, y0 + 1e-9)
  const px = (i: number) => 4 + (i / (pts.length - 1)) * (w - 8)
  const py = (y: number) => ht - 4 - ((y - y0) / (y1 - y0)) * (ht - 8)
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${px(i).toFixed(1)},${py(p.pressure_Pa as number).toFixed(1)}`).join(' ')
  return (
    <div className="thermalhistory">
      <svg viewBox={`0 0 ${w} ${ht}`} width="100%" height={ht}>
        <path d={d} fill="none" stroke="#7ab8ff" strokeWidth={1.5} />
      </svg>
      <div className="ticks">
        <span>
          {vec(s.from, 0)} mm · {fmt(ys[0])} Pa
        </span>
        <span>
          {vec(s.to, 0)} mm · {fmt(ys[ys.length - 1])} Pa
        </span>
      </div>
    </div>
  )
}

export function FlowView({ p }: Props) {
  const r = p.report
  const fields = r.view.fields
  const [fieldId, setFieldId] = useState(fields[0]?.id ?? 'none')
  const [cutOn, setCutOn] = useState(true)
  const field = fields.find((f) => f.id === fieldId) ?? fields[0]
  const ticks = field ? [0, 0.25, 0.5, 0.75, 1].map((f) => field.min + (field.max - field.min) * f) : []
  const cut = r.view.cut ?? null
  return (
    <div className="docview thermal thermal3d flow">
      <div className="thermalmap">
        <div className="wavetabs">
          {fields.map((f) => (
            <button key={f.id} className={f.id === fieldId ? 'on' : ''} onClick={() => setFieldId(f.id)} title={`${f.label}: ${fmt(f.min)} to ${fmt(f.max)} ${f.unit}`}>
              {f.label}
            </button>
          ))}
          {cut && (
            <button className={cutOn ? 'on' : ''} onClick={() => setCutOn((v) => !v)} title={`Slice the fluid on ${cut.axis} = ${fmt(cut.at_mm, 2)} mm and hide the surface beyond it`}>
              cut {cut.axis} = {fmt(cut.at_mm, 1)}
            </button>
          )}
        </div>
        <div className="pane" style={{ minHeight: 320 }}>
          {p.glbUrl ? (
            <FieldModel url={p.glbUrl} fields={fields} fieldId={fieldId} morph={null} scale={0} animate={false} cut={cut ? { axis: cut.axis, at_mm: cut.at_mm, on: cutOn } : null} caption={`${r.view.triangles} triangles · ${field?.label ?? ''}${cut && cutOn ? ' · cut' : ''}`} />
          ) : (
            <div className="empty veil">
              <div className="t">The model file beside this report is missing ({r.files.glb_rel}).</div>
            </div>
          )}
        </div>
        <div className="thermalscale">
          <div className="bar" style={{ background: FIELD_SCALE_CSS }} />
          <div className="ticks">
            {ticks.map((t, i) => (
              <span key={i}>
                {fmt(t)} {field?.unit}
              </span>
            ))}
          </div>
        </div>
      </div>
      <aside className="thermalside">
        <div className="sbtitle static">RESULT</div>
        <dl className="kv">
          <dt>Flow</dt>
          <dd>
            {r.flow_kind} {r.fluid.name}
            {r.regime.turbulence ? `, ${r.regime.turbulence.model}` : ''}
            {r.regime.viscosity_model ? `, ${String(r.regime.viscosity_model.model)} viscosity` : ''}
            {r.regime.creeping ? ' (no inertia)' : ''}
            {r.convergence.converged ? '' : ' · not converged'}
          </dd>
          <dt>Pressure drop</dt>
          <dd>
            <b>{fmt(r.result.pressure_drop_Pa)} Pa</b> (the first inlet’s mean minus the first outlet’s, from the solver’s integrals)
          </dd>
          <dt>Fastest</dt>
          <dd>
            {fmt(r.result.speed_max_m_s)} m/s at {vec(r.result.speed_max_xyz_mm, 1)} mm
          </dd>
          <dt>Regime</dt>
          <dd className={!r.regime.laminar && r.flow_kind !== 'turbulent' ? 'bad' : ''}>
            Reynolds {fmt(r.regime.reynolds, 0)} over {fmt(r.regime.length_m * 1000, 1)} mm, {r.flow_kind === 'turbulent' ? 'modelled as turbulent' : r.regime.laminar ? 'laminar (as modelled)' : 'beyond laminar: a laminar solve under-mixes'}
          </dd>
          <dt>Through</dt>
          <dd>
            in {fmt(r.result.inflow_m3_s * 60000, 3)} l/min, out {fmt(r.result.outflow_m3_s * 60000, 3)} l/min
          </dd>
        </dl>
        <div className="sbtitle static">OPENINGS AND WALLS</div>
        <table className="thermaltable">
          <thead>
            <tr>
              <th>Face</th>
              <th>Kind</th>
              <th>Mean Pa</th>
              <th>l/min</th>
              <th>Shear 1/s</th>
            </tr>
          </thead>
          <tbody>
            {r.faces.map((f) => (
              <tr key={f.name}>
                <td title={`${fmt(f.area_m2 * 1e6, 1)} mm² across ${f.axis}`}>{f.name}</td>
                <td>{f.kind}</td>
                <td>{fmt(f.pressure_mean_Pa)}</td>
                <td>{f.flow_l_min === null ? '' : fmt(f.flow_l_min, 3)}</td>
                <td title={f.y_plus_mean !== null ? `y+ about ${fmt(f.y_plus_mean, 1)}` : ''}>{f.shear_rate_mean_1_s === null ? '' : fmt(f.shear_rate_mean_1_s, 1)}</td>
              </tr>
            ))}
            {r.walls.map((w) => (
              <tr key={w.name}>
                <td title={`${fmt(w.area_m2 * 1e6, 1)} mm²`}>{w.name}</td>
                <td>wall{w.force_magnitude_N !== null ? `, force ${fmt(w.force_magnitude_N, 4)} N ${vec(w.force_N, 4)}` : ''}</td>
                <td></td>
                <td></td>
                <td title={w.y_plus_mean !== null ? `y+ about ${fmt(w.y_plus_mean, 1)}` : ''}>{w.shear_rate_mean_1_s === null ? '' : fmt(w.shear_rate_mean_1_s, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {r.species.length > 0 && (
          <>
            <div className="sbtitle static">SPECIES</div>
            <dl className="kv">
              {r.species.map((s) => (
                <>
                  <dt key={`${s.name}-t`}>{s.name}</dt>
                  <dd key={`${s.name}-d`}>
                    in at {s.inlet}, from {s.initial}: now {fmt(s.min)} to {fmt(s.max)}, mean {fmt(s.mean)} (diffusivity {s.diffusivity_m2_s.toExponential(1)} m²/s)
                  </dd>
                </>
              ))}
            </dl>
          </>
        )}
        {r.samples && (
          <>
            <div className="sbtitle static">ALONG THE LINE</div>
            <Samples s={r.samples} />
          </>
        )}
        {r.transient && (
          <>
            <div className="sbtitle static">OVER TIME</div>
            <dl className="kv">
              <dt>Run</dt>
              <dd>
                {r.transient.steps} steps of {fmt(r.transient.dt_s, 4)} s to {r.transient.duration_s} s; the fastest point ended at {fmt(r.transient.history[r.transient.history.length - 1]?.speed_max_m_s)} m/s
              </dd>
            </dl>
          </>
        )}
        <div className="sbtitle static">SOLVE</div>
        <dl className="kv">
          <dt>Mesh</dt>
          <dd>
            {r.mesh.cells.toLocaleString()} tetrahedra, order {r.mesh.order}, {r.mesh.wall_mm} mm at the walls{r.mesh.layer_estimate_mm !== null ? ` (layer about ${fmt(r.mesh.layer_estimate_mm, 2)} mm)` : ''} · solved in {((r.timings_ms.solve ?? 0) / 1000).toFixed(1)} s
          </dd>
          <dt>Loop</dt>
          <dd>
            {r.convergence.coupled_iterations} coupled iterations, {r.convergence.converged ? 'converged' : 'not converged'}
          </dd>
        </dl>
        {r.notes.length > 0 && (
          <>
            <div className="sbtitle static">NOTES</div>
            <ul className="thermalnotes">
              {r.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </>
        )}
        <div className="meta">
          {r.files.report_rel} · {fmtSize(p.size)}
        </div>
      </aside>
    </div>
  )
}
