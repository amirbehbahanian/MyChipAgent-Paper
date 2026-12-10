/** Types for structural.mjs (phase 4′′a), as the main process imports it for the gate. */
import type { Thermal3dTools, Reference3dReport } from './thermal3d.d.mts'
import type { StructuralReport } from './types'

export const STRUCTURAL: Record<string, { E: number; nu: number; rho: number; alpha: number; yield: number; strength: string }>
export function runStructural(spec: Record<string, unknown>, tools: Thermal3dTools, log?: (line: string) => void): Promise<StructuralReport>
export function runReferenceStructural(spec: { name?: string; mesh_mm?: number[]; cases?: string[] }, tools: Thermal3dTools, log?: (line: string) => void): Promise<Reference3dReport>
