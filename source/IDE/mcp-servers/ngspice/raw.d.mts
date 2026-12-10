/** Types for raw.mjs: ngspice's raw file, wrdata output and batch log, read by the IDE's own code. */
import type { PlotKind, WaveformData } from './types'

export interface RawVector {
  name: string
  type: string
  re: number[]
  /** Imaginary parts for a complex plot; null otherwise. */
  im: number[] | null
}

export interface RawPlot {
  title: string
  date: string
  plotname: string
  kind: PlotKind
  complex: boolean
  points: number
  vectors: RawVector[]
}

export interface MeasResult {
  name: string
  value: number
  targ?: number
  trig?: number
  at?: number
  from?: number
  to?: number
}

export interface MeasurementSpec {
  name?: string
  kind: string
  vector?: string
  reference?: string
  at?: number
  level?: number
  from?: number
  to?: number
  direction?: 'rise' | 'fall'
  output_direction?: 'rise' | 'fall'
  occurrence?: number
  low_fraction?: number
  high_fraction?: number
  target?: number
  tolerance?: number
  cycles?: number
  reference_db?: number
}

export interface Measurement {
  name: string
  kind: string
  value: number | null
  unit: string | null
  /** One line saying how the number was computed, or why it could not be. */
  how: string
}

export const MEASUREMENT_KINDS: string[]

export function parseRaw(buf: Uint8Array | Buffer): RawPlot[]
export function plotKind(plotname: string): PlotKind
export function parseWrdata(text: string): { columns: { name: string; values: number[] }[] }
export function parseMeasLog(text: string): MeasResult[]
export function logProblems(text: string): string[]
export function waveformData(plots: RawPlot[], maxPoints?: number): WaveformData
export function scaleIndex(plot: RawPlot): number
export function findVector(plot: RawPlot, name: string): RawVector | null
export function magnitudeDb(v: RawVector): number[]
export function phaseDeg(v: RawVector): number[]
export function measure(plot: RawPlot, spec: MeasurementSpec): Measurement
export function fmt(x: number | null | undefined): string
export function si(x: number, unit?: string): string
