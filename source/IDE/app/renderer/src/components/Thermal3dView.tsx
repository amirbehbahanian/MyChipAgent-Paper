/**
 * The detailed thermal view (phase 4′): a 3D run's report beside its coloured
 * surface model.
 *
 * - The model is the GLB the server wrote (one colour per vertex, unlit), shown
 *   with the same viewer as any board model; drag to orbit, scroll to zoom.
 *   When the run had an enclosure, a second model without it shows the bodies
 *   inside, and a toggle switches between the two.
 * - A colour scale from the run's minimum to its maximum, with the numbers on
 *   it, so the colours read as temperatures.
 * - Beside it: the maximum and the body it is in, each body with its material,
 *   its watts and its maximum and mean, the fluid when the air was meshed (its
 *   flow, speeds, regime and whether the wall layer was resolved), the inside
 *   air when an enclosure was named, the outer skin, the energy check with its
 *   parts, the convergence, the history of a transient run, the mesh, and the
 *   server's notes.
 *
 * Nothing here is computed: every number is read from the report.
 */
import { useState } from 'react'
import type { FilePreview } from '../../../preload/api'
import { Board3D } from './Board3D'
import { fmtSize } from './SideBar'

type Props = { p: Extract<FilePreview, { kind: 'thermal3d' }> }

/** The same stops the server coloured the model with (blue, teal, yellow, orange, red). */
const SCALE = 'linear-gradient(to right, rgb(38,70,160), rgb(40,140,190), rgb(230,200,60), rgb(235,120,40), rgb(190,30,30))'

function sci(v: number | null): string {
  if (v === null) return ''
  return v >= 1e4 || v < 1e-2 ? v.toExponential(1) : v.toFixed(2)
}

/** The maximum over time as a small line, drawn from the report's history. */
function History({ h }: { h: NonNullable<Props['p']['report']['transient']> }) {
  const w = 260
  const ht = 70
  const xs = h.history.map((r) => r.t_s)
  const ys = h.history.map((r) => r.t_max)
  const x0 = 0
  const x1 = Math.max(...xs, 1e-9)
  const y0 = Math.min(h.start_C, ...ys)
  const y1 = Math.max(...ys, y0 + 1e-9)
  const px = (x: number) => 4 + ((x - x0) / (x1 - x0)) * (w - 8)
  const py = (y: number) => ht - 4 - ((y - y0) / (y1 - y0)) * (ht - 8)
  const d = h.history.map((r, i) => `${i === 0 ? 'M' : 'L'}${px(r.t_s).toFixed(1)},${py(r.t_max).toFixed(1)}`).join(' ')
  return (
    <div className="thermalhistory">
      <svg viewBox={`0 0 ${w} ${ht}`} width="100%" height={ht}>
        <path d={d} fill="none" stroke="#ffb27a" strokeWidth={1.5} />
      </svg>
      <div className="ticks">
        <span>0 s · {h.start_C.toFixed(1)} °C</span>
        <span>
          {h.duration_s} s · {ys[ys.length - 1]?.toFixed(1)} °C
        </span>
      </div>
    </div>
  )
}

export function Thermal3dView({ p }: Props) {
  const r = p.report
  const [inside, setInside] = useState(false)
  const lo = r.view.t_min
  const hi = r.view.t_max
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + (hi - lo) * f)
  const url = inside && p.glbInsideUrl ? p.glbInsideUrl : p.glbUrl
  const tri = inside && r.view.inside ? r.view.inside.triangles : r.view.triangles
  const fl = r.fluid
  return (
    <div className="docview thermal thermal3d">
      <div className="thermalmap">
        {p.glbInsideUrl && (
          <div className="wavetabs">
            <button className={inside ? '' : 'on'} onClick={() => setInside(false)}>
              Outside
            </button>
            <button className={inside ? 'on' : ''} onClick={() => setInside(true)}>
              Inside {r.enclosure ? `(without ${r.enclosure.body})` : ''}
            </button>
          </div>
        )}
        <div className="pane" style={{ minHeight: 320 }}>
          {url ? <Board3D url={url} caption={`${tri} triangles · ${r.view.t_min.toFixed(1)} to ${r.view.t_max.toFixed(1)} °C`} /> : <div className="empty veil"><div className="t">The model file beside this report is missing ({r.files.glb_rel}).</div></div>}
        </div>
        <div className="thermalscale">
          <div className="bar" style={{ background: SCALE }} />
          <div className="ticks">
            {ticks.map((t) => (
              <span key={t}>{t.toFixed(1)} °C</span>
            ))}
          </div>
        </div>
      </div>
      <aside className="thermalside">
        <div className="sbtitle static">RESULT</div>
        <dl className="kv">
          <dt>Maximum</dt>
          <dd>
            <b>{r.result.t_max.toFixed(1)} °C</b> in {r.result.hot_body ?? 'no body'} at ({r.result.hot_xyz_mm.map((v) => v.toFixed(1)).join(', ')}) mm
          </dd>
          <dt>Minimum</dt>
          <dd>{r.result.t_min.toFixed(1)} °C</dd>
          <dt>Energy</dt>
          <dd className={r.result.check.ok === false ? 'bad' : ''}>
            {r.result.check.ok === null ? 'not a balance' : r.result.check.ok ? 'conserved' : 'not conserved'} · {r.result.check.power_out_W.toFixed(3)} W out of {r.result.check.power_in_W.toFixed(3)} W (ratio {r.result.check.ratio.toFixed(3)})
            {r.result.check.parts && (
              <span className="dim">
                {' '}
                · skin {r.result.check.parts.skin_W.toFixed(3)}
                {r.result.check.parts.inside_W ? `, inside air ${r.result.check.parts.inside_W.toFixed(3)}` : ''}
                {r.result.check.parts.faces_W ? `, faces ${r.result.check.parts.faces_W.toFixed(3)}` : ''}
                {r.result.check.parts.held_W ? `, held faces ${r.result.check.parts.held_W.toFixed(3)}` : ''}
                {r.result.check.parts.fluid_W !== null ? `, into the fluid ${r.result.check.parts.fluid_W.toFixed(3)}` : ''} W, judged within {Math.round(r.result.check.tolerance * 100)} %
              </span>
            )}
          </dd>
          <dt>Solve</dt>
          <dd className={r.convergence && !r.convergence.converged ? 'bad' : ''}>
            {r.scheme === 'false_transient' ? 'false transient' : r.scheme === 'transient' ? 'transient' : 'steady'}
            {r.convergence ? (r.convergence.converged ? ', converged' : ', not converged') : ''}
            {r.convergence?.coupled_iterations ? ` · ${r.convergence.coupled_iterations} coupled iterations` : ''}
            {r.convergence?.settled ? ` · drift ${r.convergence.settled.drift_pct_per_step.toFixed(3)} % per step` : ''}
          </dd>
        </dl>
        <div className="sbtitle static">BODIES</div>
        <table className="thermaltable">
          <thead>
            <tr>
              <th>Body</th>
              <th>Material</th>
              <th>W</th>
              <th>Max °C</th>
              <th>Mean °C</th>
            </tr>
          </thead>
          <tbody>
            {r.bodies.map((b) => (
              <tr key={b.name} className={b.name === r.result.hot_body ? 'hot' : ''}>
                <td title={`${b.source} · ${b.cells} cells · ${b.volume_mm3} mm³`}>{b.name}</td>
                <td>{b.material}</td>
                <td>{b.watts ? b.watts.toFixed(2) : ''}</td>
                <td>{b.t_max === null ? '' : b.t_max.toFixed(1)}</td>
                <td>{b.t_mean === null ? '' : b.t_mean.toFixed(1)}</td>
              </tr>
            ))}
            {fl && (
              <tr>
                <td title={`${fl.cells} cells · ${fl.volume_mm3} mm³`}>{fl.name} (fluid)</td>
                <td>{fl.medium}</td>
                <td></td>
                <td>{fl.t_max === null ? '' : fl.t_max.toFixed(1)}</td>
                <td>{fl.t_mean === null ? '' : fl.t_mean.toFixed(1)}</td>
              </tr>
            )}
          </tbody>
        </table>
        {fl && (
          <>
            <div className="sbtitle static">FLUID</div>
            <dl className="kv">
              <dt>Flow</dt>
              <dd>
                {fl.flow === 'natural' ? 'natural convection, buoyancy alone' : `forced, ${fl.inlet?.velocity_m_s} m/s along ${fl.inlet?.direction} entering at ${fl.inlet?.temperature_C} °C`} in {fl.region === 'enclosure' ? 'the enclosure cavity' : 'a box around the solids'}
              </dd>
              <dt>Speed</dt>
              <dd>
                up to {fl.speed_max_m_s === null ? '?' : fl.speed_max_m_s.toFixed(3)} m/s{fl.fastest_xyz_mm ? ` at (${fl.fastest_xyz_mm.map((v) => v.toFixed(0)).join(', ')}) mm` : ''}, mean {fl.speed_mean_m_s === null ? '?' : fl.speed_mean_m_s.toFixed(3)} m/s
                {`; ${fl.heat_into_fluid_W.toFixed(3)} W conducted into it by the solids${fl.openings ? ', carried out through the openings' : ' (net, sealed)'}`}
              </dd>
              <dt>Regime</dt>
              <dd className={fl.regime.laminar ? '' : 'bad'}>
                {fl.regime.rayleigh !== null ? `Rayleigh ${sci(fl.regime.rayleigh)}` : `Reynolds ${sci(fl.regime.reynolds)}`} over {(fl.regime.length_m * 1000).toFixed(0)} mm, {fl.regime.laminar ? 'laminar (as modelled)' : 'beyond laminar: an upper estimate'}
              </dd>
              <dt>Wall layer</dt>
              <dd className={fl.layer_resolved === false ? 'bad' : ''}>
                about {fl.boundary_layer_mm === null ? '?' : fl.boundary_layer_mm.toFixed(1)} mm thick, mesh {fl.wall_mesh_mm.toFixed(2)} mm there: {fl.layer_resolved === null ? 'unknown' : fl.layer_resolved ? 'resolved' : 'under-resolved (solids come out warmer)'}
              </dd>
            </dl>
          </>
        )}
        {r.transient && (
          <>
            <div className="sbtitle static">OVER TIME</div>
            <History h={r.transient} />
          </>
        )}
        <div className="sbtitle static">ENVIRONMENT</div>
        <dl className="kv">
          <dt>Room</dt>
          <dd>
            {r.environment.ambient_C} °C, h {r.environment.h_outer_W_m2K} W/(m²·K) on the outer skin
            {r.environment.outer_surface ? ` (skin ${r.environment.outer_surface.t_min.toFixed(1)} to ${r.environment.outer_surface.t_max.toFixed(1)} °C, mean ${r.environment.outer_surface.t_mean.toFixed(1)})` : ''}
          </dd>
          {r.enclosure && (
            <>
              <dt>Inside</dt>
              <dd>
                {r.enclosure.meshed_air || r.enclosure.inside_air_C === null
                  ? `the air in ${r.enclosure.body} is meshed and solved (see the fluid)`
                  : `air in ${r.enclosure.body} at ${r.enclosure.inside_air_C.toFixed(1)} °C (up ${(r.enclosure.air_rise_K ?? 0).toFixed(1)} K, lumped, ${r.enclosure.wall_mm} mm wall), h ${r.enclosure.h_inside}`}
                {r.enclosure.inside_surface ? `; inside surfaces ${r.enclosure.inside_surface.t_min.toFixed(1)} to ${r.enclosure.inside_surface.t_max.toFixed(1)} °C` : ''}
              </dd>
            </>
          )}
          {r.faces.filter((fc) => !fc.auto).length > 0 && (
            <>
              <dt>Faces</dt>
              <dd>{r.faces.filter((fc) => !fc.auto).map((fc) => `${fc.name} (${fc.kind}${fc.t_mean === null ? ', no cells' : `, mean ${fc.t_mean.toFixed(1)} °C`})`).join('; ')}</dd>
            </>
          )}
          <dt>Mesh</dt>
          <dd>
            {r.mesh.tetrahedra.toLocaleString()} tetrahedra, order {r.mesh.order}, base {r.mesh.base_mm} mm · solved in {((r.timings_ms.solve ?? 0) / 1000).toFixed(1)} s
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
