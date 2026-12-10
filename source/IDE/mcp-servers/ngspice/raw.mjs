/**
 * ngspice's output files, read by the IDE's own code (phase 3). Nothing here
 * links against ngspice; the formats are the ones its manual documents.
 *
 * - The raw file (chapter "Rawfile format" of the manual): a plain-text
 *   header per plot (`Title`, `Date`, `Plotname`, `Flags`, `No. Variables`,
 *   `No. Points`, `Variables:` with one tab-separated line per vector), then
 *   either `Values:` with ASCII rows or `Binary:` with little-endian doubles
 *   (two per sample when the plot is complex). One file can hold several
 *   plots back to back; `write` in a control block writes one.
 * - `wrdata` output: space-separated columns, the scale repeated before each
 *   vector, with a header line when `set wr_vecnames` was given.
 * - The log of a batch run: `meas` results come out as `name = value` lines,
 *   with `targ=`, `trig=` or `at=` after them.
 *
 * The named measurements at the end are computed from the vectors here,
 * each with a one-line account of how, so the agent and the person see the
 * same number with the same meaning.
 */

/* ---------------- raw file ---------------- */

/** Every plot in a raw file (ASCII or binary). `buf` is a Buffer or Uint8Array. */
export function parseRaw(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  const plots = []
  let pos = 0
  while (pos < bytes.length) {
    const h = readHeader(bytes, pos)
    if (!h) break
    const { header, bodyStart, mode } = h
    const complex = /complex/i.test(header.flags ?? '')
    const nVars = Number(header.nvars)
    const nPoints = Number(header.npoints)
    const vars = header.vars
    if (!Number.isFinite(nVars) || vars.length !== nVars) throw new Error(`raw file header lists ${vars.length} variables but says ${header.nvars}`)
    const cols = vars.map(() => [])
    const phases = complex ? vars.map(() => []) : null
    let next = bodyStart
    if (mode === 'binary') {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const per = nVars * (complex ? 16 : 8)
      const count = Number.isFinite(nPoints) && nPoints > 0 ? nPoints : Math.floor((bytes.length - bodyStart) / per)
      let p = bodyStart
      for (let i = 0; i < count && p + per <= bytes.length; i++) {
        for (let v = 0; v < nVars; v++) {
          if (complex) {
            const re = view.getFloat64(p, true)
            const im = view.getFloat64(p + 8, true)
            p += 16
            cols[v].push(re)
            phases[v].push(im)
          } else {
            cols[v].push(view.getFloat64(p, true))
            p += 8
          }
        }
      }
      next = p
    } else {
      // ASCII: each point is `index<tab>value` then one value per line; complex values are `re,im`.
      const text = latin1(bytes, bodyStart, bytes.length)
      const lines = text.split(/\r?\n/)
      let li = 0
      let consumed = bodyStart
      let v = 0
      let got = 0
      while (li < lines.length) {
        const line = lines[li]
        const lineBytes = line.length + 1
        if (/^(Title|Plotname):/.test(line) && got > 0) break
        li++
        consumed += lineBytes
        const t = line.trim()
        if (!t) continue
        const parts = t.split(/\s+/)
        // The first value of a point is preceded by its index.
        const val = v === 0 && parts.length > 1 ? parts[1] : parts[parts.length - 1]
        if (complex) {
          const [re, im] = val.split(',').map(Number)
          cols[v].push(re)
          phases[v].push(im)
        } else cols[v].push(Number(val))
        v++
        if (v === nVars) {
          v = 0
          got++
          if (Number.isFinite(nPoints) && nPoints > 0 && got >= nPoints) break
        }
      }
      next = consumed
    }
    const vectors = vars.map((vr, i) => ({ name: vr.name, type: vr.type, re: cols[i], im: phases ? phases[i] : null }))
    plots.push({
      title: header.title ?? '',
      date: header.date ?? '',
      plotname: header.plotname ?? '',
      kind: plotKind(header.plotname ?? ''),
      complex,
      points: cols[0]?.length ?? 0,
      vectors,
    })
    pos = next
    // Skip blank bytes between plots.
    while (pos < bytes.length && (bytes[pos] === 10 || bytes[pos] === 13 || bytes[pos] === 32)) pos++
  }
  if (plots.length === 0) throw new Error('no plot found in the raw file')
  return plots
}

function latin1(bytes, from, to) {
  let s = ''
  const CH = 8192
  for (let i = from; i < to; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(to, i + CH)))
  return s
}

/** The header of the plot starting at `pos`: its fields, where the body starts, and whether the body is ASCII or binary. */
function readHeader(bytes, pos) {
  const header = { vars: [] }
  let p = pos
  let sawAny = false
  while (p < bytes.length) {
    let e = p
    while (e < bytes.length && bytes[e] !== 10) e++
    const line = latin1(bytes, p, e).replace(/\r$/, '')
    p = e + 1
    if (!line.trim()) {
      if (sawAny) continue
      continue
    }
    sawAny = true
    if (line === 'Values:') return { header, bodyStart: p, mode: 'ascii' }
    if (line === 'Binary:') return { header, bodyStart: p, mode: 'binary' }
    const m = /^([A-Za-z. ]+):\s*(.*)$/.exec(line)
    if (m) {
      const key = m[1].trim().toLowerCase()
      const val = m[2].trim()
      if (key === 'title') header.title = val
      else if (key === 'date') header.date = val
      else if (key === 'plotname') header.plotname = val
      else if (key === 'flags') header.flags = val
      else if (key === 'no. variables') header.nvars = val
      else if (key === 'no. points') header.npoints = val
      else if (key === 'variables') {
        // Variable lines follow: index, name, type, then options such as grid=3.
        for (;;) {
          if (p >= bytes.length) break
          let e2 = p
          while (e2 < bytes.length && bytes[e2] !== 10) e2++
          const vl = latin1(bytes, p, e2).replace(/\r$/, '')
          if (!/^\s/.test(vl)) break
          p = e2 + 1
          const parts = vl.trim().split(/\s+/)
          if (parts.length >= 3) header.vars.push({ name: parts[1], type: parts[2] })
        }
      }
    } else if (header.vars.length === 0 && !header.title && !header.plotname) {
      // Noise before the first header (a stray line): skip it.
      continue
    }
  }
  return null
}

/** The analysis a plot came from, from its Plotname. */
export function plotKind(plotname) {
  const p = plotname.toLowerCase()
  if (p.includes('transient')) return 'tran'
  if (p.includes('ac analysis') || p.startsWith('ac ')) return 'ac'
  if (p.includes('dc transfer') || p.includes('dc analysis')) return 'dc'
  if (p.includes('operating point')) return 'op'
  if (p.includes('noise')) return 'noise'
  return 'other'
}

/* ---------------- wrdata ---------------- */

/**
 * `wrdata file vec1 vec2 ...` writes the scale and each vector as column pairs.
 * Returns the columns by name (the header line needs `set wr_vecnames`; without
 * it the columns are named col1, col2, ...). A complex vector written this way
 * takes three columns (scale, real, imaginary); callers see them as given.
 */
export function parseWrdata(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length === 0) return { columns: [] }
  const first = lines[0].trim().split(/\s+/)
  const named = first.some((t) => !/^[-+]?[\d.]+(e[-+]?\d+)?$/i.test(t))
  const names = named ? first : first.map((_, i) => `col${i + 1}`)
  const columns = names.map((name) => ({ name, values: [] }))
  for (const line of lines.slice(named ? 1 : 0)) {
    const parts = line.trim().split(/\s+/)
    for (let i = 0; i < columns.length && i < parts.length; i++) columns[i].values.push(Number(parts[i]))
  }
  return { columns }
}

/* ---------------- the log ---------------- */

/** `meas` results from a batch log: `name = value targ= ... trig= ...` or `name = value at= ...`. */
export function parseMeasLog(text) {
  const out = []
  const re = /^\s*([A-Za-z_][\w]*)\s*=\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(.*)$/i
  for (const line of text.split(/\r?\n/)) {
    const m = re.exec(line)
    if (!m) continue
    const extra = {}
    for (const kv of m[3].matchAll(/(targ|trig|at|from|to)\s*=\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/gi)) extra[kv[1].toLowerCase()] = Number(kv[2])
    out.push({ name: m[1], value: Number(m[2]), ...extra })
  }
  // A `meas` that failed prints "measure ... failed" or no line at all; both show as absence here.
  return out
}

/** The lines of a batch log that mean trouble, so a run never reports success over a failed analysis. */
export function logProblems(text) {
  const problems = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    if (/^Error(\s+on\s+line|:)/i.test(t) || /Simulation interrupted/i.test(t) || /doAnalyses: /i.test(t) || /timestep too small/i.test(t) || /singular matrix/i.test(t) || /no such vector/i.test(t) || /unknown (subckt|device|model)/i.test(t) || /could not find a valid modelname/i.test(t) || /Too many iterations/i.test(t) || /Gmin stepping failed|source stepping failed/i.test(t) || /^warning/i.test(t) && /can't find model|no model/i.test(t)) {
      problems.push(t)
    }
  }
  return problems
}

/* ---------------- display shapes ---------------- */

const DISPLAY_POINTS = 4000

/**
 * The editor's view of a raw file: every plot, complex vectors turned into
 * magnitude in dB plus phase in degrees, and long vectors thinned to at most
 * `maxPoints` samples (min/max preserving, so spikes survive).
 */
export function waveformData(plots, maxPoints = DISPLAY_POINTS) {
  let downsampledTo = null
  const out = plots.map((p) => {
    const scaleIdx = scaleIndex(p)
    const n = p.points
    const keep = n > maxPoints ? pickIndices(n, maxPoints, p.vectors.filter((_, i) => i !== scaleIdx).map((v) => v.re)) : null
    if (keep) downsampledTo = maxPoints
    const take = (arr) => (keep ? keep.map((i) => arr[i]) : arr)
    const toVec = (v) => {
      if (p.complex && v.im) {
        // A source with no AC component is exactly zero; -400 dB stands in for minus infinity.
        const mag = v.re.map((re, i) => 20 * Math.log10(Math.max(Math.hypot(re, v.im[i]), 1e-20)))
        const ph = v.re.map((re, i) => (Math.atan2(v.im[i], re) * 180) / Math.PI)
        return { name: v.name, type: v.type, values: take(mag), phase: take(ph), db: true }
      }
      return { name: v.name, type: v.type, values: take(v.re) }
    }
    const scaleVec = p.vectors[scaleIdx]
    const scale = { name: scaleVec.name, type: scaleVec.type, values: take(scaleVec.re) }
    return {
      title: p.title,
      plotname: p.plotname,
      kind: p.kind,
      scale,
      vectors: p.vectors.filter((_, i) => i !== scaleIdx).map(toVec),
      points: n,
      complex: p.complex,
      date: p.date,
    }
  })
  return { plots: out, downsampledTo }
}

/** The index of the plot's scale vector: time, frequency, or whatever ngspice listed first. */
export function scaleIndex(plot) {
  const i = plot.vectors.findIndex((v) => v.type === 'time' || v.type === 'frequency')
  return i === -1 ? 0 : i
}

/** Indices to keep: an even spread plus, per bucket, the extreme of every vector, so peaks survive thinning. */
function pickIndices(n, max, columns) {
  const buckets = Math.max(1, Math.floor(max / 3))
  const per = n / buckets
  const keep = new Set([0, n - 1])
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * per)
    const to = Math.min(n, Math.floor((b + 1) * per))
    if (to <= from) continue
    keep.add(from)
    for (const col of columns) {
      let lo = from
      let hi = from
      for (let i = from; i < to; i++) {
        if (col[i] < col[lo]) lo = i
        if (col[i] > col[hi]) hi = i
      }
      keep.add(lo)
      keep.add(hi)
    }
  }
  return [...keep].sort((a, b) => a - b)
}

/* ---------------- vectors by name ---------------- */

/** Find a vector by name, tolerant of `v(out)` versus `out` and of case. */
export function findVector(plot, name) {
  const want = norm(name)
  return plot.vectors.find((v) => norm(v.name) === want) ?? plot.vectors.find((v) => norm(v.name) === `v(${want})`) ?? plot.vectors.find((v) => `v(${norm(v.name)})` === want) ?? null
}

function norm(s) {
  return String(s).trim().toLowerCase().replace(/\s+/g, '')
}

/** 20·log10 of the magnitude of a complex vector, or of |x| for a real one; zero reads as -400 dB. */
export function magnitudeDb(v) {
  return v.re.map((re, i) => 20 * Math.log10(Math.max(Math.hypot(re, v.im ? v.im[i] : 0), 1e-20)))
}

/** Phase in degrees of a complex vector; zeros for a real one. */
export function phaseDeg(v) {
  return v.re.map((re, i) => (v.im ? (Math.atan2(v.im[i], re) * 180) / Math.PI : 0))
}

/* ---------------- named measurements ---------------- */

/**
 * The measurements the server computes from a plot. Each spec is
 * `{ name, kind, vector, ... }`; the result is `{ name, kind, value, unit, how }`
 * or `{ name, kind, value: null, how }` when the data does not support it.
 *
 * Transient and DC kinds: peak, min, peak_to_peak, average, rms, final_value,
 *   rise_time, fall_time, settling_time, frequency, period, duty_cycle, delay,
 *   value_at, crossing_time.
 * AC kinds: dc_gain_db, peak_gain_db, bandwidth_3db, gain_at, phase_at,
 *   unity_gain_frequency, phase_margin, gain_margin, low_cutoff_3db.
 */
export const MEASUREMENT_KINDS = [
  'peak',
  'min',
  'peak_to_peak',
  'average',
  'rms',
  'final_value',
  'rise_time',
  'fall_time',
  'settling_time',
  'frequency',
  'period',
  'duty_cycle',
  'delay',
  'value_at',
  'crossing_time',
  'dc_gain_db',
  'peak_gain_db',
  'bandwidth_3db',
  'low_cutoff_3db',
  'gain_at',
  'phase_at',
  'unity_gain_frequency',
  'phase_margin',
  'gain_margin',
]

export function measure(plot, spec) {
  const name = spec.name ?? `${spec.kind}(${spec.vector ?? ''})`
  const miss = (how) => ({ name, kind: spec.kind, value: null, unit: null, how })
  const vec = spec.vector ? findVector(plot, spec.vector) : null
  if (spec.vector && !vec) return miss(`no vector named ${spec.vector} in the ${plot.plotname} plot (have ${plot.vectors.map((v) => v.name).join(', ')})`)
  const scale = plot.vectors[scaleIndex(plot)].re
  const x0 = typeof spec.from === 'number' ? spec.from : -Infinity
  const x1 = typeof spec.to === 'number' ? spec.to : Infinity
  const idx = []
  for (let i = 0; i < scale.length; i++) if (scale[i] >= x0 && scale[i] <= x1) idx.push(i)
  const unitOf = (v) => (v?.type === 'voltage' ? 'V' : v?.type === 'current' || /^i\(/i.test(v?.name ?? '') ? 'A' : v?.type === 'notype' ? '' : v?.type ?? '')
  // An operating point is one row (phase 6, measured 2026-10-12: both agents named measurements on an op and were
  // refused here and by ngspice's own meas). A value-like kind on a single point is simply that value.
  if (idx.length === 1 && vec && ['final_value', 'peak', 'min', 'average', 'rms', 'value_at'].includes(spec.kind)) {
    const y = vec.re[idx[0]]
    return { name, kind: spec.kind, value: y, unit: unitOf(vec), how: `${vec.name} at the single point of the ${plot.plotname} plot (an operating point has one row, so ${spec.kind} is that value)` }
  }
  if (idx.length < 2 && spec.kind !== 'value_at') return miss(idx.length === 1 ? `one point in the window: ${spec.kind} needs a sweep (use final_value, peak, min, average or rms on an operating point)` : 'fewer than two points in the window')
  const xs = idx.map((i) => scale[i])
  const xUnit = plot.kind === 'tran' ? 's' : plot.kind === 'ac' ? 'Hz' : plot.vectors[scaleIndex(plot)].type
  const ok = (value, unit, how) => ({ name, kind: spec.kind, value, unit, how })

  if (plot.kind === 'ac' || /^(dc_gain_db|peak_gain_db|bandwidth_3db|low_cutoff_3db|gain_at|phase_at|unity_gain_frequency|phase_margin|gain_margin)$/.test(spec.kind)) {
    if (!vec) return miss('an AC measurement needs a vector')
    if (plot.kind !== 'ac') return miss(`${spec.kind} needs an AC plot; this is ${plot.plotname}`)
    const db = magnitudeDb(vec)
    const ph = unwrap(phaseDeg(vec))
    const f = xs
    const g = idx.map((i) => db[i])
    const p = idx.map((i) => ph[i])
    switch (spec.kind) {
      case 'dc_gain_db':
        return ok(g[0], 'dB', `|${vec.name}| in dB at the lowest frequency, ${fmt(f[0])} Hz`)
      case 'peak_gain_db': {
        let k = 0
        for (let i = 1; i < g.length; i++) if (g[i] > g[k]) k = i
        return ok(g[k], 'dB', `maximum of |${vec.name}| in dB, at ${fmt(f[k])} Hz`)
      }
      case 'bandwidth_3db': {
        const ref = typeof spec.reference_db === 'number' ? spec.reference_db : g[0]
        const x = crossing(f, g, ref - 3, 'fall')
        return x === null ? miss(`|${vec.name}| never falls 3 dB below ${fmt(ref)} dB in the sweep`) : ok(x, 'Hz', `first frequency where |${vec.name}| falls 3 dB below ${fmt(ref)} dB (${spec.reference_db === undefined ? 'its low-frequency value' : 'the given reference'}), linear interpolation`)
      }
      case 'low_cutoff_3db': {
        const ref = typeof spec.reference_db === 'number' ? spec.reference_db : Math.max(...g)
        const x = crossing(f, g, ref - 3, 'rise')
        return x === null ? miss(`|${vec.name}| never rises to 3 dB below ${fmt(ref)} dB`) : ok(x, 'Hz', `first frequency where |${vec.name}| rises to 3 dB below ${fmt(ref)} dB (${spec.reference_db === undefined ? 'its peak' : 'the given reference'})`)
      }
      case 'gain_at':
      case 'phase_at': {
        if (typeof spec.at !== 'number') return miss(`${spec.kind} needs "at", a frequency in Hz`)
        const ys = spec.kind === 'gain_at' ? g : p
        const y = interp(f, ys, spec.at)
        return y === null ? miss(`${fmt(spec.at)} Hz is outside the sweep (${fmt(f[0])} to ${fmt(f[f.length - 1])} Hz)`) : ok(y, spec.kind === 'gain_at' ? 'dB' : 'deg', `${spec.kind === 'gain_at' ? `|${vec.name}| in dB` : `phase of ${vec.name}`} at ${fmt(spec.at)} Hz, interpolated in log frequency`)
      }
      case 'unity_gain_frequency': {
        const x = crossing(f, g, 0, 'fall')
        return x === null ? miss(`|${vec.name}| never crosses 0 dB falling`) : ok(x, 'Hz', `frequency where |${vec.name}| falls through 0 dB`)
      }
      case 'phase_margin': {
        const fu = crossing(f, g, 0, 'fall')
        if (fu === null) return miss(`|${vec.name}| never crosses 0 dB, so there is no unity-gain frequency`)
        const phu = interp(f, p, fu)
        return ok(180 + phu, 'deg', `180 + phase of ${vec.name} (${fmt(phu)} deg) at the unity-gain frequency ${fmt(fu)} Hz; treat ${vec.name} as the loop gain`)
      }
      case 'gain_margin': {
        const f180 = crossing(f, p, -180, 'fall')
        if (f180 === null) return miss(`phase of ${vec.name} never reaches -180 deg`)
        const gm = -interp(f, g, f180)
        return ok(gm, 'dB', `minus |${vec.name}| in dB at ${fmt(f180)} Hz, where its phase crosses -180 deg`)
      }
      default:
        return miss(`${spec.kind} is not an AC measurement`)
    }
  }

  // Real-valued plots: transient and DC sweeps.
  const ys = vec ? idx.map((i) => vec.re[i]) : null
  const yUnit = unitOf(vec)
  switch (spec.kind) {
    case 'peak': {
      const k = argmax(ys)
      return ok(ys[k], yUnit, `maximum of ${vec.name} over ${fmt(xs[0])} to ${fmt(xs[xs.length - 1])} ${xUnit}, at ${fmt(xs[k])} ${xUnit}`)
    }
    case 'min': {
      const k = argmin(ys)
      return ok(ys[k], yUnit, `minimum of ${vec.name}, at ${fmt(xs[k])} ${xUnit}`)
    }
    case 'peak_to_peak':
      return ok(ys[argmax(ys)] - ys[argmin(ys)], yUnit, `max minus min of ${vec.name} over the window`)
    case 'average':
      return ok(trapz(xs, ys) / (xs[xs.length - 1] - xs[0]), yUnit, `time-weighted mean of ${vec.name} (trapezoidal) over ${fmt(xs[0])} to ${fmt(xs[xs.length - 1])} ${xUnit}`)
    case 'rms':
      return ok(Math.sqrt(trapz(xs, ys.map((y) => y * y)) / (xs[xs.length - 1] - xs[0])), yUnit, `root of the time-weighted mean square of ${vec.name} over the window`)
    case 'final_value':
      return ok(ys[ys.length - 1], yUnit, `${vec.name} at the last point, ${fmt(xs[xs.length - 1])} ${xUnit}`)
    case 'value_at': {
      if (typeof spec.at !== 'number') return miss('value_at needs "at", a point on the x axis')
      const y = interp(scale, vec.re, spec.at)
      return y === null ? miss(`${fmt(spec.at)} is outside the data`) : ok(y, yUnit, `${vec.name} at ${fmt(spec.at)} ${xUnit}, linear interpolation`)
    }
    case 'crossing_time': {
      if (typeof spec.level !== 'number') return miss('crossing_time needs "level"')
      const dir = spec.direction === 'fall' ? 'fall' : 'rise'
      const n = Math.max(1, Math.floor(spec.occurrence ?? 1))
      const x = nthCrossing(xs, ys, spec.level, dir, n)
      return x === null ? miss(`${vec.name} does not cross ${fmt(spec.level)} ${yUnit} ${dir === 'rise' ? 'rising' : 'falling'} ${n} time(s)`) : ok(x, xUnit, `${dir === 'rise' ? 'rising' : 'falling'} crossing number ${n} of ${vec.name} through ${fmt(spec.level)} ${yUnit}`)
    }
    case 'rise_time':
    case 'fall_time': {
      const lo = ys[argmin(ys)]
      const hi = ys[argmax(ys)]
      const span = hi - lo
      if (span <= 0) return miss(`${vec.name} is flat`)
      const lowFrac = typeof spec.low_fraction === 'number' ? spec.low_fraction : 0.1
      const highFrac = typeof spec.high_fraction === 'number' ? spec.high_fraction : 0.9
      const a = lo + lowFrac * span
      const b = lo + highFrac * span
      const n = Math.max(1, Math.floor(spec.occurrence ?? 1))
      if (spec.kind === 'rise_time') {
        const ta = nthCrossing(xs, ys, a, 'rise', n)
        const tb = ta === null ? null : crossingAfter(xs, ys, b, 'rise', ta)
        return ta === null || tb === null ? miss(`${vec.name} does not rise from ${fmt(a)} to ${fmt(b)} ${yUnit}`) : ok(tb - ta, xUnit, `${Math.round(lowFrac * 100)} to ${Math.round(highFrac * 100)} percent rise of ${vec.name} (${fmt(a)} to ${fmt(b)} ${yUnit}, swing ${fmt(lo)} to ${fmt(hi)}), edge ${n}: ${fmt(ta)} to ${fmt(tb)} ${xUnit}`)
      }
      const ta = nthCrossing(xs, ys, b, 'fall', n)
      const tb = ta === null ? null : crossingAfter(xs, ys, a, 'fall', ta)
      return ta === null || tb === null ? miss(`${vec.name} does not fall from ${fmt(b)} to ${fmt(a)} ${yUnit}`) : ok(tb - ta, xUnit, `${Math.round(highFrac * 100)} to ${Math.round(lowFrac * 100)} percent fall of ${vec.name} (${fmt(b)} to ${fmt(a)} ${yUnit}), edge ${n}: ${fmt(ta)} to ${fmt(tb)} ${xUnit}`)
    }
    case 'settling_time': {
      const target = typeof spec.target === 'number' ? spec.target : ys[ys.length - 1]
      const tol = typeof spec.tolerance === 'number' ? spec.tolerance : 0.02
      const band = Math.abs(target) * tol || tol
      let last = -1
      for (let i = 0; i < ys.length; i++) if (Math.abs(ys[i] - target) > band) last = i
      if (last === ys.length - 1) return miss(`${vec.name} is still outside ±${fmt(band)} ${yUnit} of ${fmt(target)} at the end`)
      const t = last === -1 ? xs[0] : xs[last + 1]
      return ok(t - xs[0], xUnit, `time after ${fmt(xs[0])} ${xUnit} until ${vec.name} stays within ±${Math.round(tol * 100)} percent (±${fmt(band)} ${yUnit}) of ${spec.target === undefined ? 'its final value' : 'the target'} ${fmt(target)} ${yUnit}`)
    }
    case 'frequency':
    case 'period':
    case 'duty_cycle': {
      const mid = typeof spec.level === 'number' ? spec.level : (ys[argmax(ys)] + ys[argmin(ys)]) / 2
      const rises = allCrossings(xs, ys, mid, 'rise')
      const falls = allCrossings(xs, ys, mid, 'fall')
      if (rises.length < 2) return miss(`${vec.name} crosses ${fmt(mid)} ${yUnit} rising fewer than twice`)
      // Use the last full cycles, where a circuit has usually settled.
      const periods = []
      for (let i = 1; i < rises.length; i++) periods.push(rises[i] - rises[i - 1])
      const lastN = periods.slice(-Math.min(periods.length, Math.max(1, Math.floor(spec.cycles ?? 3))))
      const period = lastN.reduce((a, b) => a + b, 0) / lastN.length
      if (spec.kind === 'period') return ok(period, xUnit, `mean of the last ${lastN.length} period(s) between rising crossings of ${vec.name} through ${fmt(mid)} ${yUnit}`)
      if (spec.kind === 'frequency') return ok(1 / period, 'Hz', `1 over the mean of the last ${lastN.length} period(s) between rising crossings of ${vec.name} through ${fmt(mid)} ${yUnit}`)
      // Duty: high time within the last full cycle.
      const r0 = rises[rises.length - 2]
      const r1 = rises[rises.length - 1]
      const f = falls.find((t) => t > r0 && t < r1)
      if (f === undefined) return miss(`no falling crossing between the last two rising crossings of ${vec.name}`)
      return ok(((f - r0) / (r1 - r0)) * 100, '%', `high time over the last full cycle of ${vec.name} about ${fmt(mid)} ${yUnit}`)
    }
    case 'delay': {
      if (!spec.reference) return miss('delay needs "reference", the vector the edge is measured from')
      const ref = findVector(plot, spec.reference)
      if (!ref) return miss(`no vector named ${spec.reference}`)
      const rys = idx.map((i) => ref.re[i])
      const dir = spec.direction === 'fall' ? 'fall' : 'rise'
      const n = Math.max(1, Math.floor(spec.occurrence ?? 1))
      const lvlRef = (rys[argmax(rys)] + rys[argmin(rys)]) / 2
      const lvlOut = (ys[argmax(ys)] + ys[argmin(ys)]) / 2
      const t0 = nthCrossing(xs, rys, lvlRef, dir, n)
      const t1 = t0 === null ? null : crossingAfter(xs, ys, lvlOut, spec.output_direction === 'fall' ? 'fall' : spec.output_direction === 'rise' ? 'rise' : dir, t0)
      return t0 === null || t1 === null ? miss(`no matching edges of ${ref.name} and ${vec.name}`) : ok(t1 - t0, xUnit, `50 percent edge of ${vec.name} after the ${dir === 'rise' ? 'rising' : 'falling'} 50 percent edge number ${n} of ${ref.name} at ${fmt(t0)} ${xUnit}`)
    }
    default:
      return miss(`unknown measurement kind ${spec.kind}; known kinds: ${MEASUREMENT_KINDS.join(', ')}`)
  }
}

/* ---------------- numeric helpers ---------------- */

function argmax(a) {
  let k = 0
  for (let i = 1; i < a.length; i++) if (a[i] > a[k]) k = i
  return k
}

function argmin(a) {
  let k = 0
  for (let i = 1; i < a.length; i++) if (a[i] < a[k]) k = i
  return k
}

function trapz(xs, ys) {
  let s = 0
  for (let i = 1; i < xs.length; i++) s += ((ys[i] + ys[i - 1]) / 2) * (xs[i] - xs[i - 1])
  return s
}

/** Linear interpolation of y at x; in log x when the scale is a frequency sweep (detected by positive, ratio-spaced x). */
function interp(xs, ys, x) {
  if (x < xs[0] || x > xs[xs.length - 1]) return null
  const logx = xs[0] > 0 && xs.length > 2 && Math.abs(xs[2] / xs[1] - xs[1] / xs[0]) < 1e-6 * (xs[1] / xs[0])
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i]) {
      const a = logx ? Math.log(xs[i - 1]) : xs[i - 1]
      const b = logx ? Math.log(xs[i]) : xs[i]
      const t = b === a ? 0 : ((logx ? Math.log(x) : x) - a) / (b - a)
      return ys[i - 1] + t * (ys[i] - ys[i - 1])
    }
  }
  return ys[ys.length - 1]
}

/** The first x where ys crosses `level` in `dir`; linear in x (log x for ratio-spaced sweeps). */
function crossing(xs, ys, level, dir) {
  return nthCrossing(xs, ys, level, dir, 1)
}

function allCrossings(xs, ys, level, dir) {
  const out = []
  const logx = xs[0] > 0 && xs.length > 2 && Math.abs(xs[2] / xs[1] - xs[1] / xs[0]) < 1e-6 * (xs[1] / xs[0])
  for (let i = 1; i < xs.length; i++) {
    const a = ys[i - 1] - level
    const b = ys[i] - level
    const hit = dir === 'rise' ? a < 0 && b >= 0 : a > 0 && b <= 0
    if (!hit) continue
    const t = b === a ? 0 : a / (a - b)
    if (logx) out.push(Math.exp(Math.log(xs[i - 1]) + t * (Math.log(xs[i]) - Math.log(xs[i - 1]))))
    else out.push(xs[i - 1] + t * (xs[i] - xs[i - 1]))
  }
  return out
}

function nthCrossing(xs, ys, level, dir, n) {
  const all = allCrossings(xs, ys, level, dir)
  return all.length >= n ? all[n - 1] : null
}

function crossingAfter(xs, ys, level, dir, after) {
  return allCrossings(xs, ys, level, dir).find((t) => t >= after) ?? null
}

/** Unwrap a phase in degrees so a Bode phase reads continuously past ±180. */
function unwrap(deg) {
  const out = [...deg]
  for (let i = 1; i < out.length; i++) {
    let d = out[i] - out[i - 1]
    while (d > 180) {
      out[i] -= 360
      d -= 360
    }
    while (d < -180) {
      out[i] += 360
      d += 360
    }
  }
  return out
}

/** A number for a sentence: engineering notation with 4 significant digits. */
export function fmt(x) {
  if (x === null || x === undefined || !Number.isFinite(x)) return String(x)
  if (x === 0) return '0'
  const a = Math.abs(x)
  if (a >= 1e-3 && a < 1e6) return Number(x.toPrecision(4)).toString()
  return x.toExponential(3)
}

/** Engineering notation with an SI prefix, for labels: 1.2m, 4.7k, 150n. */
export function si(x, unit = '') {
  if (!Number.isFinite(x)) return String(x)
  if (x === 0) return `0${unit ? ' ' + unit : ''}`
  const prefixes = [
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
  for (const [m, p] of prefixes) {
    if (a >= m * 0.9999) return `${Number((x / m).toPrecision(4))} ${p}${unit}`.trim()
  }
  return `${x.toExponential(2)} ${unit}`.trim()
}
