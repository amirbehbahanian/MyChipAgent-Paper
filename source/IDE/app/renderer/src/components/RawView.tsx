/**
 * The raw-run view (phase 4′′d): what the person's own Elmer input saved.
 *
 * - The model is the result's surface coloured by any point field the file
 *   wrote (chosen in the tab strip), when a field was written.
 * - Beside it: every column SaveScalars wrote with its last value, every
 *   field with its range, the mesh and how its bodies and boundaries are
 *   numbered, the convergence and the server's notes.
 *
 * Nothing here is computed or interpreted: the numbers are the file's.
 */
import { useState } from 'react'
import type { FilePreview } from '../../../preload/api'
import { FIELD_SCALE_CSS, FieldModel } from './FieldModel'
import { fmtSize } from './SideBar'

type Props = { p: Extract<FilePreview, { kind: 'raw' }> }

function fmt(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '?'
  const a = Math.abs(v)
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(3)
  return v.toPrecision(5).replace(/\.?0+$/, '')
}

export function RawView({ p }: Props) {
  const r = p.report
  const fields = r.view?.fields ?? []
  const [fieldId, setFieldId] = useState(fields[0]?.id ?? 'none')
  const field = fields.find((f) => f.id === fieldId) ?? fields[0]
  const ticks = field ? [0, 0.25, 0.5, 0.75, 1].map((f) => field.min + (field.max - field.min) * f) : []
  return (
    <div className="docview thermal thermal3d raw">
      <div className="thermalmap">
        {fields.length > 0 && (
          <div className="wavetabs">
            {fields.map((f) => (
              <button key={f.id} className={f.id === fieldId ? 'on' : ''} onClick={() => setFieldId(f.id)} title={`${f.label}: ${fmt(f.min)} to ${fmt(f.max)}`}>
                {f.label}
              </button>
            ))}
          </div>
        )}
        <div className="pane" style={{ minHeight: 320 }}>
          {p.glbUrl && r.view ? (
            <FieldModel url={p.glbUrl} fields={fields} fieldId={fieldId} morph={null} scale={0} animate={false} caption={`${r.view.triangles} triangles · ${field?.label ?? ''}`} />
          ) : (
            <div className="empty veil">
              <div className="t">The file wrote no point field, so there is no model; the saved columns are beside this.</div>
            </div>
          )}
        </div>
        {field && (
          <div className="thermalscale">
            <div className="bar" style={{ background: FIELD_SCALE_CSS }} />
            <div className="ticks">
              {ticks.map((t, i) => (
                <span key={i}>{fmt(t)}</span>
              ))}
            </div>
          </div>
        )}
      </div>
      <aside className="thermalside">
        <div className="sbtitle static">SAVED COLUMNS</div>
        {r.scalars.last ? (
          <dl className="kv">
            {Object.entries(r.scalars.last).map(([k, v]) => (
              <>
                <dt key={`${k}-t`}>{k}</dt>
                <dd key={`${k}-d`}>
                  {fmt(v)}
                  {r.scalars.row_count > 1 ? <span className="dim"> · last of {r.scalars.row_count} rows</span> : null}
                </dd>
              </>
            ))}
          </dl>
        ) : (
          <div className="thermalnotes">The file saved no scalars (no SaveScalars solver).</div>
        )}
        {Object.keys(r.other_scalars).length > 0 && (
          <dl className="kv">
            {Object.entries(r.other_scalars).map(([file, s]) => (
              <>
                <dt key={`${file}-t`}>{file}</dt>
                <dd key={`${file}-d`}>
                  {s.columns.join(', ')} · {s.row_count} rows
                </dd>
              </>
            ))}
          </dl>
        )}
        <div className="sbtitle static">FIELDS</div>
        <table className="thermaltable">
          <thead>
            <tr>
              <th>Field</th>
              <th>Min</th>
              <th>Max</th>
              <th>Mean</th>
            </tr>
          </thead>
          <tbody>
            {r.fields.map((f) => (
              <tr key={f.name}>
                <td>
                  {f.name}
                  {f.components > 1 ? <span className="dim"> ×{f.components}</span> : null}
                </td>
                <td>{fmt(f.min)}</td>
                <td>{fmt(f.max)}</td>
                <td>{fmt(f.mean)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="sbtitle static">MESH AND SOLVE</div>
        <dl className="kv">
          <dt>Mesh</dt>
          <dd>
            {r.mesh.elements.toLocaleString()} elements, {r.mesh.nodes.toLocaleString()} nodes, from {String(r.mesh_source.kind)}
          </dd>
          <dt>Solve</dt>
          <dd>
            {((r.timings_ms.solve ?? 0) / 1000).toFixed(1)} s, {r.convergence.coupled_iterations} coupled iterations{r.convergence.non_finite ? ' · went non-finite' : ''}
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
