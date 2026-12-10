/**
 * Waveform shapes shared by the ngspice server, the main process and the
 * renderer. No Node imports here, so the browser bundle can use them.
 */

/** What kind of analysis a raw-file plot came from, read off its Plotname line. */
export type PlotKind = 'tran' | 'ac' | 'dc' | 'op' | 'noise' | 'other'

export interface WaveformVector {
  name: string
  /** ngspice's type word: voltage, current, time, frequency, ... */
  type: string
  /** Real samples; for a complex plot the magnitude in dB when `db` is set, else the real part. */
  values: number[]
  /** Phase in degrees, present only for complex (AC) vectors. */
  phase?: number[]
  /** Set when `values` carries 20·log10|x| instead of the raw real part. */
  db?: boolean
}

export interface WaveformPlot {
  title: string
  plotname: string
  kind: PlotKind
  /** The x axis: time, frequency or the swept variable. */
  scale: WaveformVector
  vectors: WaveformVector[]
  /** Points in the file; `scale.values.length` is the displayed count after downsampling. */
  points: number
  complex: boolean
  date: string
}

/** The editor's view of a raw file: every plot in it, downsampled for display. */
export interface WaveformData {
  plots: WaveformPlot[]
  /** Points kept per plot when the file held more. */
  downsampledTo: number | null
}
