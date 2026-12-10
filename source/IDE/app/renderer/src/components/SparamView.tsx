/**
 * The S-parameter view (phase 5): an openEMS run's report as plots.
 *
 * - Panels: every S-parameter in dB against frequency, the impedance seen at
 *   each driven port, and the line's characteristic impedance against
 *   frequency with the textbook value drawn beside it.
 * - Beside the plots: the characteristic impedance with its spread and the
 *   closed-form comparison, the power-balance verdict, the solver's
 *   convergence note, the ports with their checks, and the notes the server
 *   left.
 *
 * The panel is the waveform view's. Nothing here is computed: every number is
 * read from the report the server wrote.
 */
import { useMemo, useState } from 'react'
import type { SparamReport } from '../../../../mcp-servers/openems/types'
import type { FilePreview } from '../../../preload/api'
import { fmtSize } from './SideBar'
import { Panel, SERIES_COLOURS, type Series } from './WaveformView'

type Props = { p: Extract<FilePreview, { kind: 'sparams' }> }

const REF = '#7a8797'

export function SparamView({ p }: Props) {
  const r = p.report
  const [tab, setTab] = useState<'s' | 'z' | 'line'>('s')
  const f = r.frequencies_Hz ?? []
  const sSeries = useMemo<Series[]>(() => Object.entries(r.s).map(([name, c], i) => ({ name, values: c.mag_dB, color: SERIES_COLOURS[i % SERIES_COLOURS.length], dashed: i >= SERIES_COLOURS.length })), [r.s])
  const phaseSeries = useMemo<Series[]>(() => Object.entries(r.s).map(([name, c], i) => ({ name, values: c.phase_deg, color: SERIES_COLOURS[i % SERIES_COLOURS.length], dashed: i >= SERIES_COLOURS.length })), [r.s])
  const zSeries = useMemo<Series[]>(() => Object.entries(r.z).map(([name, c], i) => ({ name: `|${name}|`, values: c.abs_ohm, color: SERIES_COLOURS[i % SERIES_COLOURS.length], dashed: false })), [r.z])
  const line = r.line
  const z0f = line?.z0_vs_f
  const lineSeries = useMemo<Series[]>(() => {
    if (!z0f) return []
    const out: Series[] = [{ name: 'Z0', values: z0f.ohm, color: SERIES_COLOURS[0], dashed: false }]
    if (line?.microstrip_reference) out.push({ name: 'textbook', values: z0f.ohm.map(() => line.microstrip_reference!.z0_ohm), color: REF, dashed: true })
    return out
  }, [z0f, line])
  const solveS = r.timings_s?.solve ?? r.timings_s?.total
  return (
    <div className="docview sparams">
      <div className="wavetabs">
        <button className={tab === 's' ? 'on' : ''} onClick={() => setTab('s')}>
          S-parameters
        </button>
        <button className={tab === 'z' ? 'on' : ''} onClick={() => setTab('z')}>
          impedance at the ports
        </button>
        <button className={tab === 'line' ? 'on' : ''} onClick={() => setTab('line')} disabled={!z0f}>
          characteristic impedance
        </button>
      </div>
      <div className="sparamsbody">
        <div className="sparamsplots">
          {tab === 's' && f.length > 1 && (
            <>
              <Panel label="S-parameters, magnitude" x={f} xUnit="Hz" logX={false} yUnit="dB" series={sSeries} />
              <Panel label="S-parameters, phase" x={f} xUnit="Hz" logX={false} yUnit="°" series={phaseSeries} />
            </>
          )}
          {tab === 'z' && f.length > 1 && <Panel label="impedance seen at each driven port, into the port's own reference" x={f} xUnit="Hz" logX={false} yUnit="Ω" series={zSeries} />}
          {tab === 'line' && z0f && <Panel label="characteristic impedance of the line between the ports" x={z0f.f_Hz} xUnit="Hz" logX={false} yUnit="Ω" series={lineSeries} />}
          {f.length < 2 && <div className="empty">The report holds no frequency points.</div>}
        </div>
        <Summary report={r} />
      </div>
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)} · run "{r.name}" · {r.ports.length} ports, {r.port_kind ?? 'lumped'} · {r.solver ? `${r.solver.iterations.toLocaleString()} steps over ${Math.round(r.solver.cells).toLocaleString()} cells` : ''}
        {solveS !== undefined ? ` · solved in ${solveS.toFixed(1)} s` : ''}
      </div>
    </div>
  )
}

function Summary({ report: r }: { report: SparamReport }) {
  const line = r.line
  const z0 = line?.z0_ohm
  const ref = line?.microstrip_reference
  const pc = r.power_check
  const s11 = r.key.S11 as { min_dB: number; at_start_dB: number } | undefined
  const s21 = r.key.S21 as { min_dB: number; at_start_dB: number; at_stop_dB: number } | undefined
  return (
    <aside className="sparamsside">
      <div className="hot">
        {z0 ? (
          <>
            <div className="big">{z0.median.toFixed(1)} Ω</div>
            <div className="sub">
              characteristic impedance of the line between the ports, read from {(z0.band_Hz[0] / 1e6).toFixed(0)} to {(z0.band_Hz[1] / 1e6).toFixed(0)} MHz (spread ±{(z0.spread_ohm / 2).toFixed(1)} Ω)
            </div>
            {ref && line?.z0_vs_reference_pct !== undefined && (
              <div className="sub">
                textbook microstrip {ref.z0_ohm.toFixed(1)} Ω for a {ref.w_mm} mm trace over {ref.h_mm} mm of εr {ref.er}: {line.z0_vs_reference_pct >= 0 ? '+' : ''}
                {line.z0_vs_reference_pct.toFixed(1)} %
              </div>
            )}
            {line?.eps_eff && line.delay_ps_per_mm && (
              <div className="sub">
                effective permittivity {line.eps_eff.median.toFixed(2)} · delay {line.delay_ps_per_mm.median.toFixed(2)} ps/mm over {line.length_mm?.toFixed(2)} mm, including the two port feeds
              </div>
            )}
          </>
        ) : (
          <>
            <div className="big">{s11 ? `${s11.at_start_dB.toFixed(1)} dB` : '–'}</div>
            <div className="sub">S11 at the start of the band{s21 ? `; S21 ${s21.at_start_dB.toFixed(2)} dB at the start, ${s21.at_stop_dB.toFixed(2)} dB at the stop` : ''}</div>
            {line?.note && <div className="sub">{line.note}</div>}
          </>
        )}
      </div>
      {pc && <div className={`verdict ${pc.ok ? 'ok' : 'bad'}`}>{pc.note}</div>}
      <div className={`verdict ${r.convergence.settled ? 'ok' : 'bad'}`}>{r.convergence.note}</div>
      <div className="sbtitle static">PORTS</div>
      <table className="thermaltable">
        <thead>
          <tr>
            <th>Port</th>
            <th>at (mm)</th>
            <th>Ω</th>
            <th>plane</th>
          </tr>
        </thead>
        <tbody>
          {(r.ports_in ?? []).map((q, i) => {
            const chk = r.slice?.port_checks?.[i]
            return (
              <tr key={q.name}>
                <td>
                  {q.name}
                  {q.excite ? <span className="dim">driven</span> : null}
                </td>
                <td>
                  {q.x.toFixed(2)}, {q.y.toFixed(2)}
                </td>
                <td>{q.impedance}</td>
                <td>{chk ? (chk.problems.length ? '⚠ ' : '') + (chk.copper_on_plane !== null ? `${Math.round(chk.copper_on_plane * 100)} %` : '–') : '–'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="sbtitle static">RUN</div>
      <dl className="kv">
        <dt>Sweep</dt>
        <dd>
          {(r.frequency_Hz.start / 1e6).toFixed(0)} MHz to {(r.frequency_Hz.stop / 1e9).toFixed(2)} GHz
        </dd>
        {r.slice && (
          <>
            <dt>Slice</dt>
            <dd>
              {r.slice.region_size_mm[0].toFixed(2)} by {r.slice.region_size_mm[1].toFixed(2)} mm at {r.slice.pixel_um} µm · {r.slice.copper_layers.join(', ')} · stackup from {r.slice.stackup_source}
            </dd>
          </>
        )}
        {s11 && s21 && (
          <>
            <dt>S21</dt>
            <dd>
              {s21.at_start_dB.toFixed(2)} dB at the start, {s21.at_stop_dB.toFixed(2)} dB at the stop, {s21.min_dB.toFixed(1)} dB at worst
            </dd>
          </>
        )}
        {Object.entries(r.delay).map(([k, d]) => (
          <>
            <dt key={`dt${k}`}>Delay {k}</dt>
            <dd key={`dd${k}`}>{d.median_ns.toFixed(3)} ns median</dd>
          </>
        ))}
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
    </aside>
  )
}
