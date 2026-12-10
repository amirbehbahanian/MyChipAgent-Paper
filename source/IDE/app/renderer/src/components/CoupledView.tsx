/**
 * The fluid-structure view (phase 4′′c): a coupled run's report beside its
 * field model.
 *
 * - The model is the fluid's surfaces and the flexible bodies from the GLB the
 *   server wrote, coloured by the field chosen here (displacement, speed,
 *   pressure) and deformed by the displacement at the end of the run, scaled.
 * - Beside it: the largest displacement, the fluid's force on each body against
 *   the reaction at its support (both the solvers' own sums), the regime, the
 *   history over the steps, the solve and the server's notes.
 *
 * Nothing here is computed: every number is read from the report.
 */
import { useState } from 'react'
import type { FilePreview } from '../../../preload/api'
import type { CoupledMotion } from '../../../../mcp-servers/elmer/types'
import { FIELD_SCALE_CSS, FieldModel } from './FieldModel'
import { fmtSize } from './SideBar'

type Props = { p: Extract<FilePreview, { kind: 'coupled' }> }

function fmt(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '?'
  const a = Math.abs(v)
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(2)
  return v.toFixed(a >= 100 ? 1 : digits)
}

function vec(v: number[] | null | undefined, digits = 3): string {
  return v ? `(${v.map((x) => fmt(x, digits)).join(', ')})` : '?'
}

function describeMotion(m: CoupledMotion): string {
  return m.kind === 'sine' ? `${m.amplitude_mm} mm at ${m.frequency_Hz} Hz along ${m.axis}` : `${m.speed_m_s} m/s along ${m.axis}`
}

/** The largest displacement over the steps, from the report's history. */
function History({ h, duration }: { h: Props['p']['report']['transient']['history']; duration: number }) {
  const w = 260
  const ht = 70
  const pts = h.filter((r) => r.displacement_max_mm !== null)
  if (pts.length < 2) return null
  const ys = pts.map((r) => r.displacement_max_mm as number)
  const y1 = Math.max(...ys, 1e-9)
  const px = (t: number) => 4 + (t / duration) * (w - 8)
  const py = (y: number) => ht - 4 - (y / y1) * (ht - 8)
  const d = pts.map((r, i) => `${i === 0 ? 'M' : 'L'}${px(r.t_s).toFixed(1)},${py(r.displacement_max_mm as number).toFixed(1)}`).join(' ')
  return (
    <div className="thermalhistory">
      <svg viewBox={`0 0 ${w} ${ht}`} width="100%" height={ht}>
        <path d={d} fill="none" stroke="#7ab8ff" strokeWidth={1.5} />
      </svg>
      <div className="ticks">
        <span>0 s</span>
        <span>largest {fmt(y1)} mm</span>
        <span>{duration} s</span>
      </div>
    </div>
  )
}

export function CoupledView({ p }: Props) {
  const r = p.report
  const fields = r.view.fields
  const [fieldId, setFieldId] = useState(fields[0]?.id ?? 'none')
  const [scale, setScale] = useState(r.view.suggested_scale)
  const [cutOn, setCutOn] = useState(true)
  const field = fields.find((f) => f.id === fieldId) ?? fields[0]
  const ticks = field ? [0, 0.25, 0.5, 0.75, 1].map((f) => field.min + (field.max - field.min) * f) : []
  const morph = r.view.morphs.length ? 0 : null
  const cut = r.view.cut ?? null
  const last = r.transient.history[r.transient.history.length - 1]
  return (
    <div className="docview thermal thermal3d flow coupled">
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
          {morph !== null && (
            <label className="fieldcontrols">
              deformed ×
              <input type="number" min={0} max={10000} step={1} value={scale} onChange={(e) => setScale(Math.max(0, Number(e.target.value) || 0))} />
            </label>
          )}
        </div>
        <div className="pane" style={{ minHeight: 320 }}>
          {p.glbUrl ? (
            <FieldModel url={p.glbUrl} fields={fields} fieldId={fieldId} morph={morph} scale={scale} animate={false} cut={cut ? { axis: cut.axis, at_mm: cut.at_mm, on: cutOn } : null} caption={`${r.view.triangles} triangles · ${field?.label ?? ''} at ${r.transient.duration_s} s`} />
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
          <dt>Coupling</dt>
          <dd>
            {r.coupling === 'motion'
              ? `${[...r.bodies.filter((b) => b.motion).map((b) => `${b.name} moved ${describeMotion(b.motion!)}`), ...(r.piston ? [`the piston face moved ${describeMotion(r.piston)}`] : [])].join(', ')} through ${r.fluid.name}${r.fluid.stream.velocity_m_s > 0 ? ` with a stream at ${r.fluid.stream.velocity_m_s} m/s` : ''}; Elmer’s mesh-update solver carries the path, its flow solver sees the moving walls`
              : `${r.fluid.name} at ${r.fluid.stream.velocity_m_s} m/s along ${r.fluid.stream.direction}, the flexible ${r.bodies.filter((b) => b.flexible).map((b) => b.name).join(', ')} following; Elmer’s flow, elasticity and mesh-update solvers through its FSI condition`}
          </dd>
          <dt>Largest displacement</dt>
          <dd>
            <b>{fmt(r.result.displacement_max_mm)} mm</b> on {r.result.displacement_max_body ?? '?'} at {r.transient.duration_s} s{r.result.settled ? (r.result.settled.ok ? ', settled' : `, still moving ${fmt(r.result.settled.drift_pct_per_step, 2)} % per step`) : ''}
          </dd>
          <dt>Fastest</dt>
          <dd>{fmt(r.result.speed_max_m_s)} m/s; the highest pressure {fmt(r.result.pressure_max_Pa)} Pa</dd>
          <dt>Regime</dt>
          <dd className={r.regime.laminar ? '' : 'bad'}>
            Reynolds {fmt(r.regime.reynolds, 0)} over {fmt(r.regime.length_m * 1000, 1)} mm, {r.regime.laminar ? 'laminar (as modelled)' : 'beyond laminar: a laminar solve under-mixes'}
          </dd>
        </dl>
        <div className="sbtitle static">{r.coupling === 'motion' ? 'TRAVEL AGAINST THE PATH' : 'FORCE AGAINST REACTION'}</div>
        <table className="thermaltable">
          <thead>
            <tr>
              <th>Body</th>
              <th>Fluid force N</th>
              <th>{r.coupling === 'motion' ? 'Travel mm (mesh / path)' : 'Reaction N'}</th>
              <th>Ratio</th>
            </tr>
          </thead>
          <tbody>
            {r.checks.map((c) => (
              <tr key={c.body} title={c.note}>
                <td>{c.body}</td>
                <td>{vec(c.fluid_force_N, 4)}</td>
                <td>{'reaction_N' in c ? vec(c.reaction_N, 4) : `${fmt(c.mesh_travel_mm, 3)} / ${fmt(c.prescribed_travel_mm, 3)}`}</td>
                <td>{fmt(c.ratio, 3)}</td>
              </tr>
            ))}
            {r.piston && (
              <tr title="The region’s upstream face, moved on the path given; the fluid it pushes is in the field model.">
                <td>piston face</td>
                <td></td>
                <td>path {fmt(r.piston.prescribed_travel_mm, 3)}</td>
                <td></td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="sbtitle static">BODIES</div>
        <table className="thermaltable">
          <thead>
            <tr>
              <th>Body</th>
              <th>Material</th>
              <th>Max mm</th>
              <th>Cells</th>
            </tr>
          </thead>
          <tbody>
            {r.bodies.map((b) => (
              <tr key={b.name}>
                <td>{b.name}</td>
                <td>{b.flexible ? `${b.material}, E ${fmt(b.properties?.youngs_GPa, 3)} GPa` : b.motion ? `rigid, moved ${describeMotion(b.motion)}` : 'rigid'}</td>
                <td>{b.displacement_max_mm === null ? '' : fmt(b.displacement_max_mm, 4)}</td>
                <td>{b.cells.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="sbtitle static">OVER TIME</div>
        <History h={r.transient.history} duration={r.transient.duration_s} />
        <dl className="kv">
          <dt>Run</dt>
          <dd>
            {r.transient.steps} steps of {fmt(r.transient.dt_s, 4)} s to {r.transient.duration_s} s; at the end the fastest point {fmt(last?.speed_max_m_s)} m/s
          </dd>
        </dl>
        <div className="sbtitle static">SOLVE</div>
        <dl className="kv">
          <dt>Mesh</dt>
          <dd>
            {r.mesh.cells.toLocaleString()} tetrahedra, order {r.mesh.order}, {r.mesh.wall_mm} mm at the walls · solved in {((r.timings_ms.solve ?? 0) / 1000).toFixed(1)} s
          </dd>
          <dt>Loop</dt>
          <dd>
            up to {String(r.solver.coupled_iterations)} coupled iterations per step, the elasticity relaxed by {String(r.solver.elastic_relaxation)}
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
