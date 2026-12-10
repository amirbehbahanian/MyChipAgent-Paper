/**
 * A polar plot of far-field cuts (phase 4′′′): directivity in dBi against
 * theta, one trace per cut plane, rings every 10 dB down from the maximum.
 * Theta is measured from +z, drawn with 0° at the top. Nothing is computed:
 * the values are the solver's own transform, as the report holds them.
 */
export interface PolarCut {
  label: string
  dBi: number[]
  color: string
}

export function PolarPlot({ theta_deg, cuts, floor_dB, size = 300 }: { theta_deg: number[]; cuts: PolarCut[]; floor_dB?: number; size?: number }) {
  const all = cuts.flatMap((c) => c.dBi).filter((v) => Number.isFinite(v))
  const max = all.length ? Math.max(...all) : 0
  const floor = floor_dB ?? Math.max(max - 40, all.length ? Math.min(...all) : max - 40)
  const span = Math.max(1e-6, max - floor)
  const R = size / 2 - 22
  const cx = size / 2
  const cy = size / 2
  const rOf = (v: number) => (Math.max(Math.min(v, max), floor) - floor) / span * R
  const rings: number[] = []
  for (let v = max; v > floor - 1e-9; v -= 10) rings.push(v)
  const path = (c: PolarCut) =>
    theta_deg
      .map((t, i) => {
        const v = c.dBi[i]
        if (!Number.isFinite(v)) return null
        const r = rOf(v)
        const a = (t * Math.PI) / 180
        return `${i === 0 ? 'M' : 'L'}${(cx + r * Math.sin(a)).toFixed(1)},${(cy - r * Math.cos(a)).toFixed(1)}`
      })
      .filter(Boolean)
      .join(' ') + ' Z'
  return (
    <svg className="polar" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="far-field pattern">
      {rings.map((v, i) => (
        <g key={i}>
          <circle cx={cx} cy={cy} r={rOf(v)} fill="none" stroke="#243043" strokeWidth={1} />
          <text x={cx + 3} y={cy - rOf(v) + 10} fontSize={9} fill="#7a8797">
            {v.toFixed(0)} dBi
          </text>
        </g>
      ))}
      {[0, 45, 90, 135, 180, 225, 270, 315].map((d) => {
        const a = (d * Math.PI) / 180
        return <line key={d} x1={cx} y1={cy} x2={cx + R * Math.sin(a)} y2={cy - R * Math.cos(a)} stroke="#1b2432" strokeWidth={1} />
      })}
      {[0, 90, 180, 270].map((d) => {
        const a = (d * Math.PI) / 180
        return (
          <text key={d} x={cx + (R + 12) * Math.sin(a)} y={cy - (R + 12) * Math.cos(a) + 3} fontSize={10} fill="#a9b6c6" textAnchor="middle">
            {d === 180 ? '±180°' : `${d}°`}
          </text>
        )
      })}
      {cuts.map((c) => (
        <path key={c.label} d={path(c)} fill="none" stroke={c.color} strokeWidth={1.8} />
      ))}
      {cuts.map((c, i) => (
        <text key={c.label} x={8} y={size - 8 - i * 13} fontSize={10.5} fill={c.color}>
          {c.label}
        </text>
      ))}
    </svg>
  )
}
