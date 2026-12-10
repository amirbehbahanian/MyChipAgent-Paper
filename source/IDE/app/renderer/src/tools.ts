/**
 * The tools the IDE drives, one entry per MCP server in the plan (§2), in
 * the plan's order: cheapest packaging risk first, openEMS last. Each owns
 * one folder in the workspace with input/ and output/ inside.
 *
 * Only KiCAD is wired in phase 0. The others say which phase brings them.
 */
export type ToolId = 'kicad' | 'freecad' | 'ngspice' | 'elmer' | 'openems'

export interface ToolDef {
  id: ToolId
  name: string
  folder: string
  role: string
  /** Which phase wires this tool into the IDE. */
  phase: number
}

export const TOOLS: ToolDef[] = [
  { id: 'kicad', name: 'KiCAD', folder: 'kicad', role: 'Circuit board design: schematic, layout, routing and manufacturing files.', phase: 0 },
  { id: 'freecad', name: 'FreeCAD', folder: 'freecad', role: 'Mechanical CAD: enclosure design and fit-check against the routed board.', phase: 2 },
  { id: 'ngspice', name: 'ngspice', folder: 'ngspice', role: 'Circuit simulation, straight from the schematic netlist.', phase: 3 },
  { id: 'elmer', name: 'Elmer FEM', folder: 'elmer', role: 'Thermal analysis of the board and its enclosure.', phase: 4 },
  { id: 'openems', name: 'openEMS', folder: 'openems', role: 'Signal integrity and radio: field simulation of the routed traces.', phase: 5 },
]

export function toolById(id: string | null | undefined): ToolDef | null {
  if (!id) return null
  return TOOLS.find((t) => t.id === id) ?? null
}

/**
 * One readable line for a tool result (phase 6). The IDE's own servers reply
 * in JSON, so the first line of a refusal is "{" and the person learned
 * nothing from the card. A refusal shows the server's stage and error; a good
 * result shows its first few scalar fields (a pass, a maximum, a name).
 */
export function resultHeadline(content: string, isError: boolean, max = 160): string {
  const first = content.split('\n')[0].trim()
  if (!/^[{[]/.test(first)) return first.slice(0, max)
  try {
    const v: unknown = JSON.parse(content)
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>
      if (isError || o.ok === false || o.pass === false || o.success === false) {
        const reasons = Array.isArray(o.reasons) ? o.reasons.filter((r) => typeof r === 'string').join('; ') : undefined
        const problems = Array.isArray(o.problems) && typeof o.problems[0] === 'string' ? o.problems[0] : undefined
        const msg = [o.error, o.message, o.reason, reasons, problems].find((m) => typeof m === 'string' && m.length > 0) as string | undefined
        if (msg) return `${typeof o.stage === 'string' ? `${o.stage}: ` : ''}${msg.split('\n')[0]}`.slice(0, max)
      }
      const parts: string[] = []
      for (const [k, val] of Object.entries(o)) {
        if (k === 'ok' || k === 'open' || k === 'next') continue
        if (typeof val === 'string' && val.length) parts.push(`${k} ${val.split('\n')[0].slice(0, 60)}`)
        else if (typeof val === 'number' || typeof val === 'boolean') parts.push(`${k} ${String(val)}`)
        if (parts.length >= 4) break
      }
      if (parts.length) return parts.join(' · ').slice(0, max)
    }
  } catch {
    /* not JSON after all */
  }
  return first.slice(0, max)
}
