/** Types for experience.mjs: the IDE's per-tool experience repo under its own data folder. */

export interface LedgerRow {
  number: number
  date: string
  asked: string
  outcome: string
  writeUp: string
  note: string
}

export interface ExperienceFile {
  /** Relative to the tool's folder, '/' separated. */
  name: string
  size: number
  mtime: number
}

export interface ExperienceSummary {
  tool: string
  /** The tool's folder, absolute. */
  dir: string
  files: ExperienceFile[]
  runs: number
  outcomes: Record<string, number>
  rules: number
}

export function toolDir(root: string, tool: string): string
export function ensureExperience(root: string, tool: string, legacyNotes?: string | null): string
export function resolveFile(root: string, tool: string, file: string): { abs: string; rel: string }
export function listFiles(root: string, tool: string): ExperienceFile[]
export function readFile(root: string, tool: string, file: string): string
export function writeFile(root: string, tool: string, file: string, content: string): string
export function editFile(root: string, tool: string, file: string, find: string, replace: string): string
export function ruleCount(text: string): number
export function addRules(root: string, tool: string, lessons: { evidence?: string; rule: string }[]): number[]
export function readLedger(root: string, tool: string): LedgerRow[]
export function summary(root: string, tool: string): ExperienceSummary
export const RULES_PROMPT_MAX_CHARS: number
export function promptSection(root: string, tool: string, toolName: string, maxChars?: number): string
