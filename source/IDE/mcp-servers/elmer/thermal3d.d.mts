/** Types for thermal3d.mjs (phase 4′), as the main process imports it for the gate. */
import type { Thermal3dReport } from './types'

export interface Thermal3dTools {
  solver: string | null
  grid: string | null
  home: string | null
  gmsh: string | null
  kicadPython: string | null
  kicadSite: string | null
  freecadCmd: string | null
  workspace: string
}

export interface Reference3dCase {
  kind: string
  mesh_mm: number
  ok: boolean
  error_pct?: number
  expected?: Record<string, number>
  measured?: Record<string, unknown>
  error?: string
  stage?: string | null
  dir?: string
}

export interface Reference3dReport {
  ok: boolean
  what: string
  cases: Reference3dCase[]
  dir: string
}

export const SOLIDS: Record<string, { k: number; rho: number; cp: number }>
export function runThermal3d(spec: Record<string, unknown>, tools: Thermal3dTools, log?: (line: string) => void): Promise<Thermal3dReport>
export function runReference3d(spec: { name?: string; mesh_mm?: number[]; detailed?: boolean; flow?: boolean; flow_mesh_mm?: number[] }, tools: Thermal3dTools, log?: (line: string) => void, runSlab?: unknown): Promise<Reference3dReport>
export function mshVolumes(text: string): { volumes_mm3: Map<number, number>; counts: Map<number, number>; tets: number; nodes: number }
