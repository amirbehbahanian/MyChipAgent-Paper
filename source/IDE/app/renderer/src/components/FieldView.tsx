/**
 * The field-run view (phase 4′′′): a general openEMS run's report.
 *
 * - Tabs: the S-parameters and the impedance at the ports (the waveform
 *   view's panel, as the trace view uses it), the far field as polar cuts
 *   and as a 3D pattern model, the probes against time and frequency, the
 *   field planes as a coloured model, the absorption, and the bodies.
 * - Beside them: the headline for the run's kind (gain and radiated power,
 *   a line's impedance, a waveguide's reading, the peak absorption), the two
 *   verdicts (the power check, the convergence), the estimate against the
 *   actual solve, the ports, the walls and the box, the bodies with their
 *   materials and sources, and the notes the server left.
 *
 * Nothing here is computed: every number is read from the report the server
 * wrote, and the report says which of its figures are the solver's own and
 * which are labelled arithmetic on them.
 */
import { useMemo, useState } from 'react'
import type { FieldReport } from '../../../../mcp-servers/openems/types'
import type { FilePreview } from '../../../preload/api'
import { FIELD_SCALE_CSS, FieldModel } from './FieldModel'
import { PolarPlot } from './PolarPlot'
import { fmtSize } from './SideBar'
import { Panel, SERIES_COLOURS, type Series } from './WaveformView'

type Props = { p: Extract<FilePreview, { kind: 'field' }> }
type Tab = 's' | 'z' | 'far' | 'pattern' | 'probes' | 'fields' | 'sar' | 'bodies'

function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '?'
  const a = Math.abs(v)
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(Math.max(1, digits - 2))
  return v.toPrecision(digits).replace(/\.?0+$/, '')
}

function ghz(v: number | null | undefined): string {
  return v === null || v === undefined ? '?' : `${(v / 1e9).toFixed(3)} GHz`
}

export function FieldView({ p }: Props) {
  const r = p.report
  const hasS = Object.keys(r.s ?? {}).length > 0
  const tabs: [Tab, string, boolean][] = [
    ['s', 'S-parameters', hasS],
    ['z', 'impedance at the ports', Object.keys(r.z ?? {}).length > 0],
    ['far', 'far field', Boolean(r.far_field)],
    ['pattern', '3D pattern', Boolean(r.pattern_view && p.patternGlbUrl)],
    ['probes', 'probes', (r.probes ?? []).length > 0],
    ['fields', 'fields', Boolean(r.view && p.glbUrl)],
    ['sar', 'absorption', Boolean(r.sar)],
    ['bodies', 'bodies', Boolean(r.preview_view && p.previewGlbUrl)],
  ]
  const first = tabs.find((t) => t[2])?.[0] ?? 'bodies'
  const [tab, setTab] = useState<Tab>(first)
  const f = r.frequencies_Hz ?? []
  const sSeries = useMemo<Series[]>(() => Object.entries(r.s ?? {}).map(([name, c], i) => ({ name, values: c.mag_dB, color: SERIES_COLOURS[i % SERIES_COLOURS.length], dashed: i >= SERIES_COLOURS.length })), [r.s])
  const phaseSeries = useMemo<Series[]>(() => Object.entries(r.s ?? {}).map(([name, c], i) => ({ name, values: c.phase_deg, color: SERIES_COLOURS[i % SERIES_COLOURS.length], dashed: i >= SERIES_COLOURS.length })), [r.s])
  const zSeries = useMemo<Series[]>(() => Object.entries(r.z ?? {}).flatMap(([name, c], i) => [{ name: `Re ${name}`, values: c.re_ohm ?? c.abs_ohm, color: SERIES_COLOURS[(2 * i) % SERIES_COLOURS.length], dashed: false }, ...(c.im_ohm ? [{ name: `Im ${name}`, values: c.im_ohm, color: SERIES_COLOURS[(2 * i + 1) % SERIES_COLOURS.length], dashed: true }] : [])]), [r.z])
  const zRefSeries = useMemo<Series[]>(() => Object.entries(r.z_ref ?? {}).filter(([, v]) => v.values).map(([name, v], i) => ({ name: `${name} reference (the port's own)`, values: v.values as number[], color: SERIES_COLOURS[i % SERIES_COLOURS.length], dashed: false })), [r.z_ref])
  const fields = r.view?.fields ?? []
  const [fieldId, setFieldId] = useState(fields[0]?.id ?? 'none')
  const field = fields.find((x) => x.id === fieldId) ?? fields[0]
  const ticks = field ? [0, 0.25, 0.5, 0.75, 1].map((k) => field.min + (field.max - field.min) * k) : []
  const ff = r.far_field
  const cuts = (ff?.cuts ?? []).map((c, i) => ({ label: `φ = ${c.phi_deg}°, ${ghz(c.f_Hz)}`, dBi: c.dBi, color: SERIES_COLOURS[i % SERIES_COLOURS.length] }))
  const patternFields = r.pattern_view?.fields ?? []
  const previewFields = r.preview_view?.fields ?? []
  const solveS = r.timings_s?.total ?? r.timings_s?.python
  return (
    <div className="docview sparams field">
      <div className="wavetabs">
        {tabs.map(([id, label, on]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)} disabled={!on}>
            {label}
          </button>
        ))}
      </div>
      <div className="sparamsbody">
        <div className="sparamsplots">
          {tab === 's' && f.length > 1 && (
            <>
              <Panel label="S-parameters, magnitude (the solver's ports)" x={f} xUnit="Hz" logX={false} yUnit="dB" series={sSeries} />
              <Panel label="S-parameters, phase" x={f} xUnit="Hz" logX={false} yUnit="°" series={phaseSeries} />
            </>
          )}
          {tab === 'z' && f.length > 1 && (
            <>
              <Panel label="impedance seen at each driven port" x={f} xUnit="Hz" logX={false} yUnit="Ω" series={zSeries} />
              {zRefSeries.length > 0 && <Panel label="the port's own reference impedance, extracted from its fields" x={f} xUnit="Hz" logX={false} yUnit="Ω" series={zRefSeries} />}
            </>
          )}
          {tab === 'far' && ff && (
            <div className="fieldfar">
              <PolarPlot theta_deg={ff.theta_deg} cuts={cuts} floor_dB={ff.pattern_floor_dBi} size={360} />
              <div className="thermalnotes">{ff.note}</div>
            </div>
          )}
          {tab === 'pattern' && r.pattern_view && p.patternGlbUrl && (
            <div className="pane" style={{ minHeight: 360 }}>
              <FieldModel url={p.patternGlbUrl} fields={patternFields} fieldId={patternFields[0]?.id ?? 'dBi'} morph={null} scale={0} animate={false} caption={`directivity, ${ghz(ff?.frequencies_Hz?.[0])} · radius follows dBi above ${fmt(ff?.pattern_floor_dBi, 3)} dBi`} />
            </div>
          )}
          {tab === 'probes' &&
            (r.probes ?? []).map((pr) => (
              <div key={pr.name}>
                <Panel label={`${pr.name} (${pr.kind}, driven by port ${pr.driven_by}) against time`} x={pr.t_s} xUnit="s" logX={false} yUnit={pr.unit} series={[{ name: pr.name, values: pr.values, color: SERIES_COLOURS[0], dashed: false }]} />
                <Panel label={`${pr.name} against frequency`} x={pr.f_Hz} xUnit="Hz" logX={false} yUnit={pr.unit} series={[{ name: `|${pr.name}|`, values: pr.mag, color: SERIES_COLOURS[1], dashed: false }]} />
              </div>
            ))}
          {tab === 'fields' && r.view && p.glbUrl && (
            <div className="thermal thermal3d">
              <div className="wavetabs">
                {fields.map((x) => (
                  <button key={x.id} className={x.id === fieldId ? 'on' : ''} onClick={() => setFieldId(x.id)} title={`${x.label}: ${fmt(x.min)} to ${fmt(x.max)} ${x.unit}`}>
                    {x.label}
                  </button>
                ))}
              </div>
              <div className="pane" style={{ minHeight: 360 }}>
                <FieldModel url={p.glbUrl} fields={fields} fieldId={fieldId} morph={null} scale={0} animate={false} caption={`${r.view.triangles} triangles · ${field?.label ?? ''}`} />
              </div>
              {field && (
                <div className="thermalscale">
                  <div className="bar" style={{ background: FIELD_SCALE_CSS }} />
                  <div className="ticks">
                    {ticks.map((t, i) => (
                      <span key={i}>
                        {fmt(t)} {field.unit}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          {tab === 'sar' && r.sar && (
            <dl className="kv">
              <dt>Peak</dt>
              <dd>
                {fmt(r.sar.peak_W_kg)} W/kg ({r.sar.mass_g > 0 ? `${r.sar.mass_g} g average` : 'local'}) at {r.sar.peak_at_mm.map((v) => v.toFixed(1)).join(', ')} mm, {ghz(r.sar.frequency_Hz)}
              </dd>
              <dt>Absorbed</dt>
              <dd>
                {fmt(r.sar.absorbed_W)} W in {fmt(r.sar.exposed_mass_kg, 3)} kg; the port accepted {fmt(r.sar.accepted_W)} W ({r.sar.note})
              </dd>
              <dt>Source</dt>
              <dd>{r.sar.source}</dd>
            </dl>
          )}
          {tab === 'bodies' && r.preview_view && p.previewGlbUrl && (
            <div className="pane" style={{ minHeight: 360 }}>
              <FieldModel url={p.previewGlbUrl} fields={previewFields} fieldId={previewFields[0]?.id ?? 'body'} morph={null} scale={0} animate={false} caption={`${r.bodies.length} bodies, coloured by index`} />
            </div>
          )}
          {f.length < 2 && tab === 's' && <div className="empty">The report holds no frequency points.</div>}
        </div>
        <Summary report={r} />
      </div>
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)} · run "{r.name}" ({r.field_kind}) · {r.ports.length} ports · {r.solver ? `${r.solver.iterations.toLocaleString()} steps over ${Math.round(r.solver.cells).toLocaleString()} cells at ${fmt(r.solver.mcells_per_s, 3)} Mcells/s` : ''}
        {solveS !== undefined ? ` · ${solveS.toFixed(1)} s in all` : ''}
      </div>
    </div>
  )
}

function Headline({ r }: { r: FieldReport }) {
  const ff = r.far_field
  const first = r.ports[0]?.index ?? 1
  const z = r.key[`Z${first}`] as { median_ohm?: number } | undefined
  const zr = r.z_ref?.[`Z${first}`]
  const s11 = r.key[`S${first}${first}`] as { min_dB?: number; min_at_Hz?: number } | undefined
  if (r.sar) {
    return (
      <>
        <div className="big">{fmt(r.sar.peak_W_kg, 3)} W/kg</div>
        <div className="sub">
          peak absorption ({r.sar.mass_g > 0 ? `${r.sar.mass_g} g average` : 'local'}) at {ghz(r.sar.frequency_Hz)}, from the solver's own calculator; {fmt(r.sar.absorbed_W, 3)} W absorbed in {fmt(r.sar.exposed_mass_kg, 3)} kg
        </div>
      </>
    )
  }
  if (ff && ff.Dmax_dBi.length) {
    return (
      <>
        <div className="big">{fmt(ff.Dmax_dBi[0], 3)} dBi</div>
        <div className="sub">
          directivity at {ghz(ff.frequencies_Hz[0])} from the solver's near-to-far-field transform; radiated {fmt(ff.Prad_W[0], 3)} W, the port accepted {fmt(ff.P_acc_W[0], 3)} W (both the solver's; the ratio is not worked out here)
        </div>
        {s11 && s11.min_dB !== undefined && (
          <div className="sub">
            best match S{first}
            {first} {s11.min_dB.toFixed(1)} dB at {ghz(s11.min_at_Hz)}
          </div>
        )}
      </>
    )
  }
  if (zr?.median_ohm) {
    return (
      <>
        <div className="big">{fmt(zr.median_ohm, 4)} Ω</div>
        <div className="sub">the port's own reference impedance, extracted from its fields ({zr.source})</div>
        {s11 && s11.min_dB !== undefined && (
          <div className="sub">
            best match S{first}
            {first} {s11.min_dB.toFixed(1)} dB at {ghz(s11.min_at_Hz)}
          </div>
        )}
      </>
    )
  }
  return (
    <>
      <div className="big">{z?.median_ohm !== undefined ? `${fmt(z.median_ohm, 4)} Ω` : s11?.min_dB !== undefined ? `${s11.min_dB.toFixed(1)} dB` : '–'}</div>
      <div className="sub">
        {z?.median_ohm !== undefined ? `median impedance at port ${first}` : `best match of S${first}${first}`}
      </div>
    </>
  )
}

function Summary({ report: r }: { report: FieldReport }) {
  const pc = r.power_check
  const est = r.estimate
  return (
    <aside className="sparamsside">
      <div className="hot">
        <Headline r={r} />
      </div>
      {pc && <div className={`verdict ${pc.ok ? 'ok' : 'bad'}`}>{pc.note}</div>}
      <div className={`verdict ${r.convergence.settled ? 'ok' : 'bad'}`}>{r.convergence.note}</div>
      <div className="sbtitle static">PORTS</div>
      <table className="thermaltable">
        <thead>
          <tr>
            <th>Port</th>
            <th>kind</th>
            <th>at (mm)</th>
            <th>Ω</th>
          </tr>
        </thead>
        <tbody>
          {r.ports.map((q) => (
            <tr key={q.index}>
              <td>
                {q.label ?? q.name}
                {q.excite ? <span className="dim"> driven</span> : null}
              </td>
              <td>{q.kind}</td>
              <td>{q.start_mm.map((v) => v.toFixed(1)).join(', ')}</td>
              <td>{q.impedance ?? (r.z_ref?.[`Z${q.index}`]?.median_ohm !== undefined ? fmt(r.z_ref[`Z${q.index}`].median_ohm, 3) : '–')}</td>
            </tr>
          ))}
          {r.wave && (
            <tr>
              <td>plane wave</td>
              <td>k {r.wave.k_dir.map((v) => v.toFixed(2)).join(', ')}</td>
              <td>E {r.wave.E_dir.map((v) => v.toFixed(2)).join(', ')}</td>
              <td>{ghz(r.wave.f0_Hz)}</td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="sbtitle static">RUN</div>
      <dl className="kv">
        <dt>Band</dt>
        <dd>
          {ghz(r.frequency_Hz.start)} to {ghz(r.frequency_Hz.stop)}
        </dd>
        <dt>Mesh</dt>
        <dd>
          {r.mesh.lines ? `${r.mesh.lines.join(' × ')} lines, ` : ''}
          {r.mesh.cells?.toLocaleString()} cells · {r.mesh.cells_per_wavelength} per wavelength ({fmt(r.mesh.res_air_mm, 3)} mm in air{r.mesh.res_fine_mm ? `, ${fmt(r.mesh.res_fine_mm, 3)} mm finest` : ''})
        </dd>
        <dt>Walls</dt>
        <dd>{r.walls.join(' · ')}</dd>
        <dt>Box</dt>
        <dd>
          {r.box.start.map((v) => v.toFixed(1)).join(', ')} to {r.box.stop.map((v) => v.toFixed(1)).join(', ')} mm ({r.box.source})
        </dd>
        {est && (
          <>
            <dt>Estimate</dt>
            <dd>
              up to {Math.round(est.seconds_worst)} s at {est.mcells_per_s_assumed.toFixed(1)} Mcells/s ({est.speed_source}); actual {r.solver ? `${r.solver.seconds.toFixed(1)} s for ${r.solver.iterations.toLocaleString()} of ${est.max_steps} steps` : 'not solved'}
            </dd>
          </>
        )}
      </dl>
      <div className="sbtitle static">BODIES</div>
      <table className="thermaltable">
        <thead>
          <tr>
            <th>Body</th>
            <th>shape</th>
            <th>material</th>
          </tr>
        </thead>
        <tbody>
          {r.bodies.map((b) => (
            <tr key={b.name} title={`${b.source}; material: ${b.material.source}`}>
              <td>{b.name}</td>
              <td>{String(b.shape.kind)}</td>
              <td>
                {b.material.id}
                {b.material.epsilon !== null && b.material.epsilon !== undefined ? <span className="dim"> εr {fmt(b.material.epsilon, 3)}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
      <div className="thermalnotes dim">{r.what}</div>
    </aside>
  )
}
