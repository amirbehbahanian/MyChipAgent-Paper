/**
 * The waveform view (phase 3): an ngspice raw file as plots.
 *
 * - A transient run: traces against time, one panel per vector type
 *   (voltages, currents), so each panel has one axis.
 * - An AC run: a Bode pair, magnitude in dB and phase in degrees, on a log
 *   frequency axis.
 * - A DC sweep: traces against the swept value.
 * - An operating point: a table.
 *
 * Plain SVG, no chart library. Traces can be hidden from the legend; a
 * crosshair follows the pointer and reads every visible trace at that x.
 * The data arrives already thinned by the main process (peaks kept) and the
 * footer says so. The six trace colours were checked for colour-blind
 * readers against this surface (OKLab, worst adjacent pair ΔE 8.4); a seventh
 * trace and beyond are grey and dashed rather than a new hue.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { WaveformPlot, WaveformVector } from '../../../../mcp-servers/ngspice/types'
import type { FilePreview } from '../../../preload/api'
import { fmtSize } from './SideBar'

const SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9']
const EXTRA = '#7a8797'
const INK = '#c4d0de'
const DIM = '#59677a'
const GRID = '#161e29'
const AXIS = '#2a3546'

type Props = { p: Extract<FilePreview, { kind: 'waveform' }> }

export function WaveformView({ p }: Props) {
  const plots = p.data.plots
  const [plotIdx, setPlotIdx] = useState(0)
  const plot = plots[Math.min(plotIdx, plots.length - 1)]
  return (
    <div className="docview wave">
      {plots.length > 1 && (
        <div className="wavetabs">
          {plots.map((pl, i) => (
            <button key={i} className={i === plotIdx ? 'on' : ''} onClick={() => setPlotIdx(i)}>
              {pl.plotname}
            </button>
          ))}
        </div>
      )}
      <PlotView key={plotIdx} plot={plot} />
      <div className="fmeta">
        {p.path} · {fmtSize(p.size)} · {plot.plotname}
        {plot.title ? ` · "${plot.title}"` : ''} · {plot.points} points
        {p.data.downsampledTo ? ` in the file, thinned to ${plot.scale.values.length} for display (peaks kept)` : ''}
      </div>
    </div>
  )
}

function PlotView({ plot }: { plot: WaveformPlot }) {
  const [hidden, setHidden] = useState<Set<string>>(() => {
    // Voltages are what a person usually came for; currents and sources start hidden when there are many traces.
    const h = new Set<string>()
    if (plot.vectors.length > 4) for (const v of plot.vectors) if (v.type !== 'voltage') h.add(v.name)
    // A trace that is zero everywhere (a DC supply in an AC run, an unused node) says nothing; it can be shown by hand.
    for (const v of plot.vectors) if (v.values.every((x) => (v.db ? x <= -390 : x === 0))) h.add(v.name)
    return h
  })
  const toggle = (name: string) =>
    setHidden((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  const colorOf = useMemo(() => {
    const m = new Map<string, { color: string; dashed: boolean }>()
    plot.vectors.forEach((v, i) => m.set(v.name, i < SERIES.length ? { color: SERIES[i], dashed: false } : { color: EXTRA, dashed: true }))
    return m
  }, [plot])

  if (plot.kind === 'op' || plot.scale.values.length < 2) {
    return (
      <div className="wavebody">
        <table className="optable">
          <thead>
            <tr>
              <th>Vector</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {[plot.scale, ...plot.vectors].map((v) => (
              <tr key={v.name}>
                <td className="mono">{v.name}</td>
                <td className="mono">{si(v.values[0], unitOf(v.type))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  const visible = plot.vectors.filter((v) => !hidden.has(v.name))
  const logX = plot.kind === 'ac'
  const groups: { key: string; label: string; vectors: WaveformVector[]; values: (v: WaveformVector) => number[]; unit: string }[] = []
  if (plot.kind === 'ac') {
    for (const type of uniqueTypes(visible)) {
      const of = visible.filter((v) => v.type === type)
      groups.push({ key: `${type}-db`, label: `${typeLabel(type)}, magnitude`, vectors: of, values: (v) => v.values, unit: 'dB' })
    }
    if (visible.length) groups.push({ key: 'phase', label: 'phase', vectors: visible, values: (v) => v.phase ?? v.values.map(() => 0), unit: '°' })
  } else {
    for (const type of uniqueTypes(visible)) {
      const of = visible.filter((v) => v.type === type)
      groups.push({ key: type, label: typeLabel(type), vectors: of, values: (v) => v.values, unit: unitOf(type) })
    }
  }
  const xUnit = plot.kind === 'tran' ? 's' : plot.kind === 'ac' ? 'Hz' : unitOf(plot.scale.type)

  return (
    <div className="wavebody">
      <div className="wavelegend" role="list">
        {plot.vectors.map((v) => {
          const c = colorOf.get(v.name)!
          const off = hidden.has(v.name)
          return (
            <button key={v.name} role="listitem" className={`trace ${off ? 'off' : ''}`} onClick={() => toggle(v.name)} title={off ? `Show ${v.name}` : `Hide ${v.name}`}>
              <span className="sw" style={{ background: off ? 'transparent' : c.color, borderColor: c.color, borderStyle: c.dashed ? 'dashed' : 'solid' }} />
              <span className="mono">{v.name}</span>
            </button>
          )
        })}
      </div>
      {groups.length === 0 && <div className="empty">Every trace is hidden. Pick one above.</div>}
      {groups.map((g) => (
        <Panel key={g.key} label={g.label} x={plot.scale.values} xUnit={xUnit} logX={logX} yUnit={g.unit} series={g.vectors.map((v) => ({ name: v.name, values: g.values(v), ...colorOf.get(v.name)! }))} />
      ))}
    </div>
  )
}

export interface Series {
  name: string
  values: number[]
  color: string
  dashed: boolean
}

export const SERIES_COLOURS = SERIES

export function Panel({ label, x, xUnit, logX, yUnit, series }: { label: string; x: number[]; xUnit: string; logX: boolean; yUnit: string; series: Series[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w) setWidth(Math.max(240, Math.floor(w)))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const height = 220
  const m = { l: 62, r: 16, t: 14, b: 30 }
  const iw = width - m.l - m.r
  const ih = height - m.t - m.b

  const xs = logX ? x.map((v) => Math.log10(Math.max(v, 1e-300))) : x
  const xMin = Math.min(...xs)
  const xMax = Math.max(...xs)
  let yMin = Infinity
  let yMax = -Infinity
  for (const s of series) for (const v of s.values) if (Number.isFinite(v)) (yMin = Math.min(yMin, v)), (yMax = Math.max(yMax, v))
  if (!Number.isFinite(yMin)) (yMin = 0), (yMax = 1)
  // A magnitude axis stays within 160 dB of its top: a zero response (-400 dB) would otherwise flatten every real trace.
  if (yUnit === 'dB' && yMax - yMin > 160) yMin = yMax - 160
  if (yMax === yMin) (yMin -= 1), (yMax += 1)
  const pad = (yMax - yMin) * 0.06
  const y0 = yMin - pad
  const y1 = yMax + pad
  const sx = (v: number) => m.l + ((v - xMin) / (xMax - xMin || 1)) * iw
  const sy = (v: number) => m.t + ih - ((v - y0) / (y1 - y0)) * ih

  const xTicks = logX ? logTicks(xMin, xMax) : niceTicks(xMin, xMax, Math.max(3, Math.floor(iw / 90)))
  const yTicks = niceTicks(y0, y1, 5)

  const [hover, setHover] = useState<number | null>(null)
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    if (px < m.l || px > width - m.r) return setHover(null)
    const xv = xMin + ((px - m.l) / iw) * (xMax - xMin)
    // Nearest sample on the x axis (the arrays are sorted by x).
    let lo = 0
    let hi = xs.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (xs[mid] < xv) lo = mid
      else hi = mid
    }
    setHover(Math.abs(xs[lo] - xv) <= Math.abs(xs[hi] - xv) ? lo : hi)
  }

  const paths = series.map((s) => {
    let d = ''
    let pen = false
    for (let i = 0; i < xs.length; i++) {
      const v = s.values[i]
      if (!Number.isFinite(v)) {
        pen = false
        continue
      }
      d += `${pen ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${sy(v).toFixed(1)}`
      pen = true
    }
    return d
  })
  const direct = series.length <= 4
  // Direct labels sit at each trace's last value; two traces ending together get their labels pushed apart.
  const labelY: number[] = []
  if (direct) {
    const placed: number[] = []
    for (const s of series) {
      const last = lastFinite(s.values)
      let y = last === -1 ? NaN : sy(s.values[last]) + 3
      if (Number.isFinite(y)) {
        for (const p of placed) if (Math.abs(p - y) < 11) y = p + 11
        placed.push(y)
      }
      labelY.push(y)
    }
  }

  return (
    <div className="wavepanel" ref={ref}>
      <div className="wavetitle">
        {label} <span className="dim">({yUnit || 'unitless'} against {xUnit ? `${xUnit}` : 'x'}{logX ? ', log' : ''})</span>
      </div>
      <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label={`${label}: ${series.map((s) => s.name).join(', ')}`}>
        <defs>
          <clipPath id={`clip-${label.replace(/[^a-z0-9]/gi, '')}`}>
            <rect x={m.l} y={m.t} width={iw} height={ih} />
          </clipPath>
        </defs>
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={m.l} x2={width - m.r} y1={sy(t)} y2={sy(t)} stroke={GRID} />
            <text x={m.l - 6} y={sy(t) + 3.5} fontSize="10" fill={DIM} textAnchor="end" fontFamily="var(--mono)">
              {si(t, yUnit)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <g key={`x${t}`}>
            <line x1={sx(t)} x2={sx(t)} y1={m.t} y2={m.t + ih} stroke={GRID} />
            <text x={sx(t)} y={height - m.b + 14} fontSize="10" fill={DIM} textAnchor="middle" fontFamily="var(--mono)">
              {si(logX ? Math.pow(10, t) : t, xUnit)}
            </text>
          </g>
        ))}
        <line x1={m.l} x2={width - m.r} y1={m.t + ih} y2={m.t + ih} stroke={AXIS} />
        <line x1={m.l} x2={m.l} y1={m.t} y2={m.t + ih} stroke={AXIS} />
        {y0 < 0 && y1 > 0 && <line x1={m.l} x2={width - m.r} y1={sy(0)} y2={sy(0)} stroke={AXIS} strokeDasharray="3 3" />}
        <g clipPath={`url(#clip-${label.replace(/[^a-z0-9]/gi, '')})`}>
          {paths.map((d, i) => (
            <path key={series[i].name} d={d} fill="none" stroke={series[i].color} strokeWidth={1.8} strokeDasharray={series[i].dashed ? '5 3' : undefined} strokeLinejoin="round" />
          ))}
        </g>
        {direct &&
          series.map((s, i) => {
            const last = lastFinite(s.values)
            if (last === -1 || !Number.isFinite(labelY[i])) return null
            return (
              <text key={`lbl${i}`} x={Math.min(sx(xs[last]) + 4, width - m.r - 2)} y={labelY[i]} fontSize="10" fill={INK} textAnchor={sx(xs[last]) + 40 > width - m.r ? 'end' : 'start'} fontFamily="var(--mono)">
                {s.name}
              </text>
            )
          })}
        {hover !== null && (
          <g>
            <line x1={sx(xs[hover])} x2={sx(xs[hover])} y1={m.t} y2={m.t + ih} stroke={INK} strokeOpacity={0.5} />
            {series.map((s) => (Number.isFinite(s.values[hover]) ? <circle key={s.name} cx={sx(xs[hover])} cy={sy(s.values[hover])} r={3.5} fill={s.color} stroke="#0a0f17" strokeWidth={1.5} /> : null))}
          </g>
        )}
      </svg>
      <div className="wavereadout mono">
        {hover === null ? (
          <span className="dim">move over the plot to read values</span>
        ) : (
          <>
            <span>
              {xUnit === 's' ? 't' : xUnit === 'Hz' ? 'f' : 'x'} = {si(x[hover], xUnit)}
            </span>
            {series.map((s) => (
              <span key={s.name}>
                <i style={{ background: s.color }} />
                {s.name} = {si(s.values[hover], yUnit)}
              </span>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

/* ---------------- helpers ---------------- */

function uniqueTypes(vs: WaveformVector[]): string[] {
  const out: string[] = []
  for (const v of vs) if (!out.includes(v.type)) out.push(v.type)
  return out
}

function typeLabel(type: string): string {
  return type === 'voltage' ? 'voltages' : type === 'current' ? 'currents' : type
}

function unitOf(type: string): string {
  return type === 'voltage' ? 'V' : type === 'current' ? 'A' : type === 'time' ? 's' : type === 'frequency' ? 'Hz' : ''
}

function lastFinite(a: number[]): number {
  for (let i = a.length - 1; i >= 0; i--) if (Number.isFinite(a[i])) return i
  return -1
}

/** Ticks at round numbers (1, 2, 5 steps) across [lo, hi]. */
function niceTicks(lo: number, hi: number, count: number): number[] {
  const span = hi - lo
  if (!(span > 0) || !Number.isFinite(span)) return [lo]
  const rough = span / count
  const mag = Math.pow(10, Math.floor(Math.log10(rough)))
  const norm = rough / mag
  const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag
  const out: number[] = []
  for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-9; t += step) out.push(Math.abs(t) < step * 1e-9 ? 0 : t)
  return out
}

/** Decade ticks for a log axis given log10 bounds; every decade, thinned when there are many. */
function logTicks(lo: number, hi: number): number[] {
  const out: number[] = []
  const every = hi - lo > 9 ? 2 : 1
  for (let d = Math.ceil(lo); d <= Math.floor(hi); d += every) out.push(d)
  return out.length ? out : [lo, hi]
}

/** Engineering notation with an SI prefix. Degrees and dB get plain numbers. */
export function si(x: number, unit = ''): string {
  if (!Number.isFinite(x)) return String(x)
  if (unit === 'dB' || unit === '°') return `${Number(x.toPrecision(4))} ${unit}`
  if (x === 0) return `0${unit ? ' ' + unit : ''}`
  const prefixes: [number, string][] = [
    [1e12, 'T'],
    [1e9, 'G'],
    [1e6, 'M'],
    [1e3, 'k'],
    [1, ''],
    [1e-3, 'm'],
    [1e-6, 'µ'],
    [1e-9, 'n'],
    [1e-12, 'p'],
    [1e-15, 'f'],
  ]
  const a = Math.abs(x)
  for (const [m, p] of prefixes) if (a >= m * 0.9999) return `${Number((x / m).toPrecision(4))} ${p}${unit}`.trim()
  return `${x.toExponential(2)} ${unit}`.trim()
}
