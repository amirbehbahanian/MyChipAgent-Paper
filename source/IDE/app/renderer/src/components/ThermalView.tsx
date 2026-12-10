/**
 * The thermal view (phase 4): an Elmer run's report as a heat map.
 *
 * - One panel per face (top, bottom), the board outline drawn over a raster
 *   of temperature, the powered parts outlined with their reference and
 *   temperature, and the hotspots marked.
 * - A shared colour scale from the run's minimum to its maximum, with the
 *   numbers on it, so the two faces compare.
 * - A readout follows the pointer and gives the temperature under it.
 * - Beside the map: the maximum and where it is, the energy-balance check,
 *   the environment the run assumed, and the notes the server left.
 *
 * Plain SVG and one canvas for the raster, no chart library. Nothing here is
 * computed: every number is read from the report the server wrote.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ThermalRaster, ThermalReport } from '../../../../mcp-servers/elmer/types'
import type { FilePreview } from '../../../preload/api'
import { fmtSize } from './SideBar'

type Props = { p: Extract<FilePreview, { kind: 'thermal' }> }

/** Cool to hot, perceptually ordered, readable for colour-blind readers (blue, teal, yellow, orange, red: no green-red pair). */
const STOPS: [number, [number, number, number]][] = [
  [0, [38, 70, 160]],
  [0.25, [40, 140, 190]],
  [0.5, [230, 200, 60]],
  [0.75, [235, 120, 40]],
  [1, [190, 30, 30]],
]

function colour(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t))
  for (let i = 1; i < STOPS.length; i++) {
    if (x <= STOPS[i][0]) {
      const [a, ca] = STOPS[i - 1]
      const [b, cb] = STOPS[i]
      const f = (x - a) / (b - a)
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f]
    }
  }
  return STOPS[STOPS.length - 1][1]
}

function css(c: [number, number, number]) {
  return `rgb(${c.map((v) => Math.round(v)).join(',')})`
}

export function ThermalView({ p }: Props) {
  const r = p.report
  const [side, setSide] = useState<'top' | 'bottom'>(r.result.hot_side)
  const lo = Math.min(r.rasters.top.min, r.rasters.bottom.min)
  const hi = Math.max(r.rasters.top.max, r.rasters.bottom.max)
  const raster = r.rasters[side]
  return (
    <div className="docview thermal">
      <div className="wavetabs">
        <button className={side === 'top' ? 'on' : ''} onClick={() => setSide('top')}>
          top face · {r.rasters.top.max.toFixed(1)} °C max
        </button>
        <button className={side === 'bottom' ? 'on' : ''} onClick={() => setSide('bottom')}>
          bottom face · {r.rasters.bottom.max.toFixed(1)} °C max
        </button>
      </div>
      <div className="thermalbody">
        <FaceMap key={side} report={r} raster={raster} side={side} lo={lo} hi={hi} />
        <Summary report={r} />
      </div>
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)} · run "{r.name}" · {r.mesh.nodes.toLocaleString()} nodes, order {r.mesh.order} · solved in {(r.timings_ms.solve / 1000).toFixed(1)} s
      </div>
    </div>
  )
}

function FaceMap({ report: r, raster, side, lo, hi }: { report: ThermalReport; raster: ThermalRaster; side: 'top' | 'bottom'; lo: number; hi: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [read, setRead] = useState<{ x: number; y: number; t: number | null } | null>(null)
  const W = raster.nx * raster.cell
  const H = raster.ny * raster.cell
  const span = hi - lo || 1
  // The raster, one pixel per cell, drawn once and scaled by CSS; the SVG above it carries the outline, parts and marks.
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    c.width = raster.nx
    c.height = raster.ny
    const ctx = c.getContext('2d')
    if (!ctx) return
    const img = ctx.createImageData(raster.nx, raster.ny)
    for (let j = 0; j < raster.ny; j++) {
      for (let i = 0; i < raster.nx; i++) {
        const v = raster.values[j * raster.nx + i]
        // Row 0 of the raster is y = 0 (the bottom of the board); the image's row 0 is the top.
        const k = ((raster.ny - 1 - j) * raster.nx + i) * 4
        if (v === null || v === undefined) {
          img.data[k + 3] = 0
          continue
        }
        const [cr, cg, cb] = colour((v - lo) / span)
        img.data[k] = cr
        img.data[k + 1] = cg
        img.data[k + 2] = cb
        img.data[k + 3] = 255
      }
    }
    ctx.putImageData(img, 0, 0)
  }, [raster, lo, span])
  const outline = r.board.outline.map(([x, y]) => `${x},${H - y}`).join(' ')
  const parts = r.components.filter((c) => c.watts > 0 && c.side === side)
  const spots = r.result.hotspots.filter((s) => s.side === side).slice(0, 4)
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * W
    const y = H - ((e.clientY - box.top) / box.height) * H
    const i = Math.floor(x / raster.cell)
    const j = Math.floor(y / raster.cell)
    const v = i >= 0 && j >= 0 && i < raster.nx && j < raster.ny ? raster.values[j * raster.nx + i] : null
    setRead({ x, y, t: v ?? null })
  }
  // Labels scale with the board so a 30 mm board and a 300 mm board both read.
  const fs = Math.max(1.6, Math.min(W, H) / 28)
  return (
    <div className="thermalmap">
      <div className="thermalframe" style={{ aspectRatio: `${W} / ${H}` }}>
        <canvas ref={canvas} className="thermalraster" />
        <svg viewBox={`0 0 ${W} ${H}`} className="thermaloverlay" onMouseMove={onMove} onMouseLeave={() => setRead(null)}>
          <polygon points={outline} fill="none" stroke="#e6edf5" strokeWidth={fs * 0.12} />
          {r.board.holes.map((h, i) => (
            <polygon key={i} points={h.map(([x, y]) => `${x},${H - y}`).join(' ')} fill="#0a0f17" stroke="#e6edf5" strokeWidth={fs * 0.1} />
          ))}
          {parts.map((c) => (
            <g key={c.ref}>
              <rect x={c.x - c.w / 2} y={H - c.y - c.h / 2} width={c.w} height={c.h} fill="none" stroke="#ffffff" strokeWidth={fs * 0.1} strokeDasharray={`${fs * 0.3} ${fs * 0.2}`} />
              <text x={c.x} y={H - c.y - c.h / 2 - fs * 0.3} fontSize={fs} fill="#ffffff" textAnchor="middle" stroke="#000" strokeWidth={fs * 0.12} paintOrder="stroke">
                {c.ref} {c.t_max !== null ? `${c.t_max.toFixed(0)}°` : ''}
              </text>
            </g>
          ))}
          {spots.map((s, i) => (
            <g key={i}>
              <circle cx={s.x} cy={H - s.y} r={fs * 0.55} fill="none" stroke="#fff" strokeWidth={fs * 0.12} />
              <circle cx={s.x} cy={H - s.y} r={fs * 0.12} fill="#fff" />
            </g>
          ))}
          {read && read.t !== null && (
            <g>
              <circle cx={read.x} cy={H - read.y} r={fs * 0.35} fill="none" stroke="#fff" strokeWidth={fs * 0.08} />
            </g>
          )}
        </svg>
      </div>
      <div className="thermalscale">
        <div className="bar" style={{ background: `linear-gradient(to right, ${STOPS.map(([t, c]) => `${css(c)} ${t * 100}%`).join(', ')})` }} />
        <div className="ticks">
          <span>{lo.toFixed(1)} °C</span>
          <span>{((lo + hi) / 2).toFixed(1)} °C</span>
          <span>{hi.toFixed(1)} °C</span>
        </div>
      </div>
      <div className="wavereadout">
        {read && read.t !== null ? (
          <span>
            x {read.x.toFixed(1)} mm · y {read.y.toFixed(1)} mm · <b>{read.t.toFixed(1)} °C</b>
          </span>
        ) : (
          <span className="dim">move over the board to read a temperature · dashed boxes are the powered parts · circles are the warmest spots</span>
        )}
      </div>
    </div>
  )
}

function Summary({ report: r }: { report: ThermalReport }) {
  const env = r.environment
  const parts = useMemo(() => [...r.components].filter((c) => c.watts > 0).sort((a, b) => (b.t_max ?? 0) - (a.t_max ?? 0)), [r.components])
  return (
    <aside className="thermalside">
      <div className="hot">
        <div className="big">{r.result.t_max.toFixed(1)} °C</div>
        <div className="sub">
          hottest, {r.result.hot_side} face at x {r.result.hot_x.toFixed(1)}, y {r.result.hot_y.toFixed(1)} mm
          {r.result.hot_component ? `, at ${r.result.hot_component}` : ''}
        </div>
        <div className="sub">
          {(r.result.t_max - env.external_C).toFixed(1)} K above the air it sees · mean {r.result.t_mean.toFixed(1)} °C · coolest {r.result.t_min.toFixed(1)} °C
        </div>
      </div>
      <div className="sbtitle static">POWERED PARTS</div>
      <table className="thermaltable">
        <thead>
          <tr>
            <th>Part</th>
            <th>W</th>
            <th>max °C</th>
            <th>mean °C</th>
          </tr>
        </thead>
        <tbody>
          {parts.map((c) => (
            <tr key={c.ref}>
              <td>
                {c.ref} <span className="dim">{c.value}</span>
              </td>
              <td>{c.watts.toFixed(2)}</td>
              <td>{c.t_max?.toFixed(1) ?? '–'}</td>
              <td>{c.t_mean?.toFixed(1) ?? '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="sbtitle static">ENVIRONMENT</div>
      <dl className="kv">
        <dt>Power</dt>
        <dd>
          {r.power.total_W.toFixed(2)} W total, {r.power.into_board_W.toFixed(2)} W into the board
        </dd>
        <dt>Air</dt>
        <dd>
          {env.enclosure ? `${env.external_C.toFixed(1)} °C inside the enclosure (room ${env.ambient_C} °C, air lifted ${env.enclosure.air_rise_K.toFixed(1)} K)` : `${env.ambient_C} °C, free air`}
        </dd>
        <dt>h</dt>
        <dd>
          {env.h_W_m2K} W/(m²·K) on the faces{env.enclosure ? `, ${env.enclosure.material} walls ${env.enclosure.wall_mm} mm` : ''}
        </dd>
        {env.enclosure && (
          <>
            <dt>Enclosure</dt>
            <dd>
              {env.enclosure.outer_mm.map((v) => v.toFixed(1)).join(' × ')} mm outside
              {env.enclosure.file ? `, measured from ${env.enclosure.file.replace(/\\/g, '/').split('/').pop()} (wall from the ${env.enclosure.wall_from === 'cavity' ? 'cavity' : env.enclosure.wall_from === 'volume' ? 'volume, an open box' : env.enclosure.wall_from === 'given' ? 'numbers given' : 'default'})` : ', given by hand'}
            </dd>
          </>
        )}
        <dt>Board</dt>
        <dd>
          {r.board.thickness_mm} mm, {r.board.copper_layers.length} copper layers ({r.board.copper_layers.map((l) => `${Math.round(l.coverage * 100)}%`).join(', ')} covered) · k {r.board.k_inplane.toFixed(1)} in-plane, {r.board.k_through.toFixed(2)} through
        </dd>
        <dt>Check</dt>
        <dd>
          {r.result.check.power_out_W.toFixed(2)} W leaves the faces for {r.result.check.power_in_W.toFixed(2)} W put in (ratio {r.result.check.ratio.toFixed(2)}) · a uniform plate would rise {r.result.check.lumped_rise_K.toFixed(1)} K, the hottest point rises {r.result.check.spreading.toFixed(1)}× that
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
    </aside>
  )
}
