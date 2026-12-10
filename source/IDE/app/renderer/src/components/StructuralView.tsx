/**
 * The structural view (phase 4′′a): a structural run's report beside its
 * field model.
 *
 * - The model is the GLB the server wrote, coloured by the field chosen here
 *   (displacement, von Mises, the principal stresses, the temperature of a
 *   thermal stress run, a mode's shape), deformed by the solver's displacement
 *   at the scale chosen here, or by a chosen mode, animated.
 * - A colour scale from the field's minimum to its maximum, with the unit.
 * - Beside it: the maximum displacement and stress with where, the weakest
 *   body's safety factor, each body with its material, stresses and factor,
 *   the supports with their reaction forces, the loads, the contacts, the
 *   modes (frequencies or load factors), the transient's history, the
 *   convergence, the mesh and the server's notes.
 *
 * Nothing here is computed: every number is read from the report.
 */
import { useState } from 'react'
import type { FilePreview } from '../../../preload/api'
import { FIELD_SCALE_CSS, FieldModel } from './FieldModel'
import { fmtSize } from './SideBar'

type Props = { p: Extract<FilePreview, { kind: 'structural' }> }

function fmt(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '?'
  const a = Math.abs(v)
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(2)
  return v.toFixed(a >= 100 ? 1 : digits)
}

function vec(v: number[] | null | undefined, digits = 2): string {
  return v ? `(${v.map((x) => fmt(x, digits)).join(', ')})` : '?'
}

/** The maximum displacement over time as a small line, drawn from the report's history. */
function History({ h }: { h: NonNullable<Props['p']['report']['transient']> }) {
  const w = 260
  const ht = 70
  const ys = h.history.map((r) => r.displacement_max_mm ?? 0)
  const x1 = Math.max(...h.history.map((r) => r.t_s), 1e-9)
  const y1 = Math.max(...ys, 1e-9)
  const px = (x: number) => 4 + (x / x1) * (w - 8)
  const py = (y: number) => ht - 4 - (y / y1) * (ht - 8)
  const d = h.history.map((r, i) => `${i === 0 ? 'M' : 'L'}${px(r.t_s).toFixed(1)},${py(r.displacement_max_mm ?? 0).toFixed(1)}`).join(' ')
  return (
    <div className="thermalhistory">
      <svg viewBox={`0 0 ${w} ${ht}`} width="100%" height={ht}>
        <path d={d} fill="none" stroke="#ffb27a" strokeWidth={1.5} />
      </svg>
      <div className="ticks">
        <span>0 s</span>
        <span>
          {h.duration_s} s · up to {fmt(y1, 4)} mm
        </span>
      </div>
    </div>
  )
}

export function StructuralView({ p }: Props) {
  const r = p.report
  const fields = r.view.fields
  const morphs = r.view.morphs
  const isModes = r.modes !== null && morphs.length > 0 && morphs[0].id.startsWith('mode')
  const [fieldId, setFieldId] = useState(fields[0]?.id ?? 'none')
  const [scale, setScale] = useState(isModes ? r.view.extent_mm / 10 : r.view.suggested_scale)
  const [morph, setMorph] = useState<number | null>(morphs.length ? 0 : null)
  const [animate, setAnimate] = useState(isModes)
  const field = fields.find((f) => f.id === fieldId) ?? fields[0]
  const ticks = field ? [0, 0.25, 0.5, 0.75, 1].map((f) => field.min + (field.max - field.min) * f) : []
  const onMode = (k: number) => {
    setMorph(k)
    const f = fields.find((fl) => fl.id === `mode${k + 1}`)
    if (f) setFieldId(f.id)
  }
  return (
    <div className="docview thermal thermal3d structural">
      <div className="thermalmap">
        <div className="wavetabs">
          {fields.map((f) => (
            <button key={f.id} className={f.id === fieldId ? 'on' : ''} onClick={() => setFieldId(f.id)} title={`${f.label}: ${fmt(f.min)} to ${fmt(f.max)} ${f.unit}`}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="pane" style={{ minHeight: 320 }}>
          {p.glbUrl ? (
            <FieldModel url={p.glbUrl} fields={fields} fieldId={fieldId} morph={morph} scale={morph === null ? 0 : scale} animate={animate} caption={`${r.view.triangles} triangles · ${field?.label ?? ''}`} />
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
        {morphs.length > 0 && (
          <div className="wavereadout fieldcontrols">
            {isModes ? (
              <>
                <label>
                  mode{' '}
                  <select value={morph ?? 0} onChange={(e) => onMode(Number(e.target.value))}>
                    {morphs.map((m, k) => (
                      <option key={m.id} value={k}>
                        {m.label}
                        {r.modes?.[k]?.frequency_Hz !== undefined ? ` · ${fmt(r.modes[k].frequency_Hz, 1)} Hz` : r.modes?.[k]?.load_factor !== undefined ? ` · ×${fmt(r.modes[k].load_factor, 2)}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  amplitude {fmt(scale, 1)} mm <input type="range" min={0} max={r.view.extent_mm / 3} step={r.view.extent_mm / 300} value={scale} onChange={(e) => setScale(Number(e.target.value))} />
                </label>
                <label>
                  <input type="checkbox" checked={animate} onChange={(e) => setAnimate(e.target.checked)} /> animate
                </label>
              </>
            ) : (
              <>
                <label>
                  <input type="checkbox" checked={morph !== null} onChange={(e) => setMorph(e.target.checked ? 0 : null)} /> deformed
                </label>
                <label>
                  × {fmt(scale, 0)} <input type="range" min={0} max={Math.max(10, r.view.suggested_scale * 4)} step={1} value={scale} onChange={(e) => setScale(Number(e.target.value))} />
                </label>
                <label>
                  <input type="checkbox" checked={animate} onChange={(e) => setAnimate(e.target.checked)} /> oscillate
                </label>
              </>
            )}
          </div>
        )}
      </div>
      <aside className="thermalside">
        <div className="sbtitle static">RESULT</div>
        <dl className="kv">
          <dt>Analysis</dt>
          <dd>
            {r.analysis.replace('_', ' ')}, {r.element} elements{r.nonlinear ? ', large deformation' : ''}
            {r.convergence.converged ? '' : ' · not converged'}
          </dd>
          {r.result.displacement_max_mm !== null && (
            <>
              <dt>Displacement</dt>
              <dd>
                <b>{fmt(r.result.displacement_max_mm, 4)} mm</b> at most, at {vec(r.result.displacement_max_xyz_mm, 1)} mm
              </dd>
            </>
          )}
          {r.result.vonmises_max_MPa !== null && (
            <>
              <dt>Stress</dt>
              <dd>
                <b>{fmt(r.result.vonmises_max_MPa)} MPa</b> von Mises at most, in {r.result.stressed_body ?? '?'} at {vec(r.result.vonmises_max_xyz_mm, 1)} mm
              </dd>
            </>
          )}
          {r.result.weakest && (
            <>
              <dt>Safety</dt>
              <dd className={r.result.weakest.safety_factor < 1 ? 'bad' : ''}>
                factor {fmt(r.result.weakest.safety_factor, 2)} on {r.result.weakest.body} ({r.result.weakest.strength ?? 'strength'} over the solver’s stress)
              </dd>
            </>
          )}
          {r.harmonic && (
            <>
              <dt>Harmonic</dt>
              <dd>
                {r.harmonic.frequency_Hz} Hz, damping ratio {r.harmonic.damping_ratio}: amplitude {fmt(r.harmonic.amplitude_max_mm, 4)} mm
              </dd>
            </>
          )}
          {r.temperature && (
            <>
              <dt>Temperature</dt>
              <dd>
                {r.temperature.from === 'uniform' ? `uniform ${fmt(r.temperature.uniform_C, 1)} °C` : `from the thermal run ${r.temperature.from}${r.temperature.field ? `: ${fmt(r.temperature.field.min, 1)} to ${fmt(r.temperature.field.max, 1)} °C` : ''}`}, stress-free at {r.temperature.reference_C} °C
              </dd>
            </>
          )}
        </dl>
        {r.modes && (
          <>
            <div className="sbtitle static">{r.analysis === 'buckling' ? 'BUCKLING' : 'MODES'}</div>
            <table className="thermaltable">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{r.analysis === 'buckling' ? 'Load factor' : 'Frequency'}</th>
                  <th>{r.analysis === 'buckling' ? 'Critical load' : 'Largest motion at'}</th>
                </tr>
              </thead>
              <tbody>
                {r.modes.map((m) => (
                  <tr key={m.n} className={morph === m.n - 1 ? 'hot' : ''} onClick={() => onMode(m.n - 1)} style={{ cursor: 'pointer' }}>
                    <td>{m.n}</td>
                    <td>{m.frequency_Hz !== undefined ? `${fmt(m.frequency_Hz, 2)} Hz` : `× ${fmt(m.load_factor, 3)}`}</td>
                    <td>{m.critical_load_N !== undefined ? (m.critical_load_N === null ? '' : `${fmt(m.critical_load_N, 1)} N`) : vec(m.largest_motion_xyz_mm, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <div className="sbtitle static">BODIES</div>
        <table className="thermaltable">
          <thead>
            <tr>
              <th>Body</th>
              <th>Material</th>
              <th>Max mm</th>
              <th>Max MPa</th>
              <th>Safety</th>
            </tr>
          </thead>
          <tbody>
            {r.bodies.map((b) => (
              <tr key={b.name} className={b.name === r.result.stressed_body ? 'hot' : ''}>
                <td title={`${b.source} · ${b.cells} cells`}>{b.name}</td>
                <td title={`E ${b.properties.youngs_GPa} GPa, ν ${b.properties.poisson}, ${b.properties.density} kg/m³ (${b.properties.source})`}>{b.material}</td>
                <td>{b.displacement_max_mm === null ? '' : fmt(b.displacement_max_mm, 4)}</td>
                <td>{b.vonmises_max_MPa === null ? '' : fmt(b.vonmises_max_MPa)}</td>
                <td className={b.safety_factor !== null && b.safety_factor < 1 ? 'bad' : ''}>{b.safety_factor === null ? '' : fmt(b.safety_factor, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {(r.supports.length > 0 || r.loads.length > 0 || r.contacts.length > 0) && (
          <>
            <div className="sbtitle static">SUPPORTS, LOADS AND CONTACTS</div>
            <dl className="kv">
              {r.supports.map((s) => (
                <>
                  <dt key={`${s.name}-t`}>{s.name}</dt>
                  <dd key={`${s.name}-d`}>
                    held {s.fixed.every(Boolean) ? 'in every direction' : s.fixed.map((f, i) => (f ? ['x', 'y', 'z', 'rx', 'ry', 'rz'][i] : null)).filter(Boolean).join(', ')}
                    {s.displacement_mm.some((v) => v !== 0) ? `, moved ${vec(s.displacement_mm, 4)} mm` : ''}
                    {s.reaction_N ? `; reaction ${vec(s.reaction_N, 2)} N, ${fmt(s.reaction_magnitude_N, 2)} N in all` : ''}
                  </dd>
                </>
              ))}
              {r.loads.map((l) => (
                <>
                  <dt key={`${l.name}-t`}>{l.name}</dt>
                  <dd key={`${l.name}-d`}>
                    {l.kind}: {typeof l.applied_N === 'number' ? `${fmt(l.applied_N, 3)} N` : `${vec(l.applied_N, 3)} N`} over {fmt(l.area_m2 * 1e6, 1)} mm²
                  </dd>
                </>
              ))}
              {r.contacts.map((c) => (
                <>
                  <dt key={`${c.name}-t`}>{c.name}</dt>
                  <dd key={`${c.name}-d`}>
                    {c.kind} contact of {c.bodies.join(' on ')}: {c.contact_force_N === null ? 'no force read' : `${fmt(c.contact_force_N, 2)} N`}
                    {c.normal_load_max_Pa !== null ? `, up to ${fmt(c.normal_load_max_Pa / 1e6, 3)} MPa` : ''}
                    {c.active_nodes !== null ? `, ${c.active_nodes} nodes in contact` : ''}
                  </dd>
                </>
              ))}
            </dl>
          </>
        )}
        {r.transient && (
          <>
            <div className="sbtitle static">OVER TIME</div>
            <History h={r.transient} />
          </>
        )}
        <div className="sbtitle static">SOLVE</div>
        <dl className="kv">
          <dt>Mesh</dt>
          <dd>
            {r.mesh.cells.toLocaleString()} {r.mesh.dimension === 3 ? 'tetrahedra' : r.mesh.dimension === 2 ? 'triangles' : 'line elements'}, order {r.mesh.order}, base {r.mesh.base_mm} mm · solved in {((r.timings_ms.solve ?? 0) / 1000).toFixed(1)} s
          </dd>
          <dt>Solver</dt>
          <dd>
            {String(r.solver.linear_solver)} linear solver, {r.convergence.nonlinear_iterations} nonlinear {r.convergence.nonlinear_iterations === 1 ? 'step' : 'steps'}
            {r.convergence.last_change !== null ? `, last change ${r.convergence.last_change.toExponential(1)}` : ''}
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
