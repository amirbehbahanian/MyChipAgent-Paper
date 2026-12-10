/**
 * The IDE's own ngspice MCP server (phase 3). Five file-based tools:
 *
 * - `ngspice_write_netlist`: an agent-authored netlist, checked and summarised.
 * - `ngspice_netlist_from_schematic`: the KiCAD hand-off, through kicad-cli,
 *   with a list of what the netlist still needs before it can simulate.
 * - `ngspice_run`: DC, AC, transient and operating-point analyses in one
 *   batch run, one raw file per analysis, named measurements both from
 *   ngspice's own `meas` and from the IDE's parser.
 * - `ngspice_vectors`: named vectors from a raw file, thinned, with extremes.
 * - `ngspice_measure`: named measurements on a raw file that already exists.
 *
 * ngspice runs as a separate process (`ngspice_con.exe -b`), never linked.
 * Measured on 2026-10-11: `-b -r out.raw` refuses `.meas` ("No .measure
 * possible in batch mode (-b) with -r rawfile set"), so the server drives
 * every run through a `.control` block it writes itself: one analysis
 * command, one `write`, its `meas` lines, then the next analysis, then `quit`.
 * The process runs in the run's output folder so every file name in the deck
 * is relative, which keeps spaces and backslashes out of ngspice's parser.
 *
 * Both vendor harnesses spawn this server beside the KiCAD and plan servers,
 * under Electron as Node from the IDE folder, so `@modelcontextprotocol/sdk`
 * resolves from the IDE's node_modules.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import * as raw from './raw.mjs'
import { substituteStubs } from './models.mjs'

const exe = process.env.PALLAS_NGSPICE_EXE || null
const workspace = process.env.PALLAS_WORKSPACE || process.cwd()
const kicadCli = process.env.PALLAS_KICAD_CLI || null
const outRoot = join(workspace, 'ngspice', 'output')
const inputDir = join(workspace, 'ngspice', 'input')

const server = new McpServer({ name: 'pallas_ngspice', version: '0.1.0' })

/* ---------------- helpers ---------------- */

/** Workspace-relative paths resolve against the workspace; absolute paths pass through. */
function abs(p) {
  return isAbsolute(p) ? p : resolve(workspace, p)
}

function rel(p) {
  const r = relative(workspace, p)
  return r.startsWith('..') || isAbsolute(r) ? p : r.split(sep).join('/')
}

function text(obj, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], isError }
}

function fail(message, extra = {}) {
  return text({ ok: false, error: message, ...extra }, true)
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/
const ANALYSES = ['op', 'dc', 'ac', 'tran', 'noise', 'tf', 'pz', 'disto', 'sens']

/** Join SPICE continuation lines (a leading `+`) and drop a BOM and trailing whitespace. */
function logicalLines(src) {
  const out = []
  for (const rawLine of src.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '')
    if (/^\s*\+/.test(line) && out.length) out[out.length - 1] += ' ' + line.replace(/^\s*\+\s*/, '')
    else out.push(line)
  }
  return out
}

const NODE_COUNT = { r: 2, c: 2, l: 2, v: 2, i: 2, d: 2, b: 2, k: 0, q: 3, j: 3, z: 3, m: 4, e: 4, g: 4, f: 2, h: 2, s: 4, w: 2, t: 4, u: 3, a: 0, x: 0, o: 4, p: 0, y: 0, n: 0 }

/**
 * What a netlist contains and what it still needs: elements by type, models
 * and subcircuits defined and referenced, included files, analyses, nodes,
 * and plain-English warnings. Heuristic by design (SPICE has no grammar a
 * regular expression captures); it is a summary for the agent, not a parser
 * ngspice relies on.
 */
export function inspectNetlist(src, dir) {
  const lines = logicalLines(src)
  const title = lines[0]?.trim() ?? ''
  const warnings = []
  const elements = {}
  const refs = []
  const models = new Set()
  const subckts = new Set()
  const includes = []
  const analyses = []
  const measLines = []
  const nodes = new Set()
  const needsModel = []
  const placeholders = []
  let inControl = false
  let controlBlocks = 0
  let hasEnd = false
  let depth = 0
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t || t.startsWith('*')) continue
    const low = t.toLowerCase()
    if (low === '.control') {
      inControl = true
      controlBlocks++
      continue
    }
    if (low === '.endc') {
      inControl = false
      continue
    }
    if (inControl) continue
    if (low === '.end') {
      hasEnd = true
      break
    }
    if (low.startsWith('.subckt')) {
      depth++
      const n = t.split(/\s+/)[1]
      if (n) subckts.add(n.toLowerCase())
      continue
    }
    if (low.startsWith('.ends')) {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (low.startsWith('.model')) {
      const n = t.split(/\s+/)[1]
      if (n) models.add(n.toLowerCase())
      continue
    }
    if (low.startsWith('.include') || low.startsWith('.inc ') || low.startsWith('.lib')) {
      const m = /^\.(?:include|inc|lib)\s+"?([^"\s]+)"?/i.exec(t)
      if (m) {
        const p = isAbsolute(m[1]) ? m[1] : resolve(dir, m[1])
        includes.push({ file: m[1], exists: existsSync(p) })
      }
      continue
    }
    if (low.startsWith('.meas')) {
      measLines.push(t)
      continue
    }
    const dot = /^\.(\w+)/.exec(low)
    if (dot) {
      if (ANALYSES.includes(dot[1])) analyses.push(t)
      continue
    }
    if (depth > 0) continue
    const type = low[0]
    if (!/[a-z]/.test(type)) continue
    elements[type] = (elements[type] ?? 0) + 1
    const tokens = t.split(/\s+/)
    if (tokens.length === 2 && tokens[1].startsWith('__')) {
      // KiCAD writes `D1 __D1` for a symbol with no simulation model: no pins, no model (measured on a phase 1 schematic, 2026-10-11).
      placeholders.push(tokens[0])
      continue
    }
    const nodeN = NODE_COUNT[type] ?? 0
    for (let k = 1; k <= nodeN && k < tokens.length; k++) if (!tokens[k].includes('=')) nodes.add(tokens[k].toLowerCase())
    if ('dqmjzx'.includes(type)) {
      // After the nodes, the model (or subcircuit) is the last token that is neither a
      // parameter (key=value), a number (area, multiplier) nor a keyword such as `off`.
      const rest = tokens.slice(1 + nodeN).filter((x) => !x.includes('=') && !/^[-+]?(\d|\.\d)/.test(x) && !/^(off|ic|temp|area|m|thermal)$/i.test(x))
      if (type === 'x') {
        const name = rest[rest.length - 1]
        if (name) refs.push({ element: tokens[0], kind: 'subckt', name: name.toLowerCase() })
        for (const n of rest.slice(0, -1)) nodes.add(n.toLowerCase())
      } else {
        const name = rest[rest.length - 1]
        if (name) refs.push({ element: tokens[0], kind: 'model', name: name.toLowerCase() })
        else needsModel.push(tokens[0])
      }
    }
  }
  const unresolved = refs.filter((r) => (r.kind === 'model' ? !models.has(r.name) : !subckts.has(r.name)))
  const includedOk = includes.some((i) => i.exists)
  const needs = []
  if (!title) warnings.push('The first line of a netlist is its title and is not parsed as a component; this one is empty.')
  if (!hasEnd) warnings.push('No .end line; the server appends one when it runs the deck.')
  if (controlBlocks) warnings.push(`${controlBlocks} .control block(s) found; the server removes them and writes its own, so pass analyses and measurements as tool arguments instead.`)
  if (nodes.size && !nodes.has('0') && !nodes.has('gnd')) needs.push('No ground node: ngspice needs node 0 (or gnd) somewhere in the circuit.')
  for (const u of unresolved) needs.push(`${u.element} uses ${u.kind} "${u.name}", which is not defined in this file${includedOk ? ' (it may come from an included file)' : ''}.`)
  for (const e of needsModel) needs.push(`${e} names no model after its nodes; a diode, transistor or MOSFET line ends with a model name defined by a .model line.`)
  if (placeholders.length) needs.push(`${placeholders.join(', ')}: KiCAD exported no pins and no model for ${placeholders.length === 1 ? 'this symbol' : 'these symbols'} (a line like "${placeholders[0]} __${placeholders[0]}"). Give the symbol its simulation fields in KiCAD (Sim.Device, Sim.Type, Sim.Pins, or a Sim.Library and Sim.Name pointing at a model file), or replace the line by hand with the pins and a .model or .subckt; a connector can simply be deleted.`)
  for (const inc of includes) if (!inc.exists) needs.push(`.include/.lib file not found: ${inc.file}`)
  if (Object.keys(elements).length === 0) needs.push('No circuit elements found.')
  return {
    title,
    elements,
    element_count: Object.values(elements).reduce((a, b) => a + b, 0),
    nodes: [...nodes].slice(0, 60),
    node_count: nodes.size,
    models_defined: [...models],
    subckts_defined: [...subckts],
    includes,
    analyses_in_netlist: analyses,
    meas_in_netlist: measLines,
    has_end: hasEnd,
    needs,
    warnings,
    lines: lines.length,
  }
}

/** The netlist without .control blocks, .end and .meas lines, ready for the server's own control block. */
function bodyOf(src) {
  const lines = logicalLines(src)
  const out = []
  const meas = []
  let inControl = false
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    const low = t.toLowerCase()
    if (i > 0) {
      if (low === '.control') {
        inControl = true
        continue
      }
      if (low === '.endc') {
        inControl = false
        continue
      }
      if (inControl) continue
      if (low === '.end') break
      if (low.startsWith('.meas')) {
        meas.push(t)
        continue
      }
    }
    out.push(lines[i])
  }
  return { body: out.join('\n'), meas }
}

/** `tran 1u 5m`, `.tran 1u 5m` or `{type, args}` become one control command. */
function analysisCommand(a) {
  const s = typeof a === 'string' ? a.trim() : `${a.type} ${a.args ?? ''}`.trim()
  const cmd = s.replace(/^\./, '')
  const type = cmd.split(/\s+/)[0].toLowerCase()
  if (!ANALYSES.includes(type)) throw new Error(`"${s}" is not an analysis; use one of ${ANALYSES.join(', ')} with its arguments, e.g. "tran 1u 5m" or "ac dec 20 1 1meg"`)
  return { type, command: cmd }
}

/** `.meas tran x ...` and `meas tran x ...` become `meas tran x ...`; the analysis type routes the line. */
function measCommand(m) {
  const cmd = m.trim().replace(/^\.?meas(ure)?\s+/i, 'meas ')
  const type = cmd.split(/\s+/)[1]?.toLowerCase() ?? ''
  if (!/^meas\s/.test(cmd)) throw new Error(`"${m}" is not a meas statement`)
  return { type, command: cmd }
}

/** Run ngspice in `cwd` on `deckFile`; resolve with the exit code, the combined output and the time. */
function runNgspice(cwd, deckFile, logFile, timeoutS, defines = []) {
  return new Promise((resolveRun) => {
    const started = Date.now()
    // `-D var=value` sets a variable before the netlist is read, which is when ngbehavior must be known.
    const args = ['-b', '-o', logFile, ...defines.flatMap((d) => ['-D', d]), deckFile]
    const child = spawn(exe, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } })
    let out = ''
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      child.kill()
    }, timeoutS * 1000)
    child.stdout.on('data', (d) => (out += d.toString('utf8')))
    child.stderr.on('data', (d) => (out += d.toString('utf8')))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolveRun({ code: null, out, error: `ngspice could not be started: ${err.message}`, killed, ms: Date.now() - started })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ code, out, error: null, killed, ms: Date.now() - started })
    })
  })
}

const measurementSpec = z.object({
  name: z.string().max(60).optional().describe('A label for the result (default: kind(vector))'),
  kind: z.enum(raw.MEASUREMENT_KINDS).describe('What to compute. Transient/DC: peak, min, peak_to_peak, average, rms, final_value, rise_time, fall_time, settling_time, frequency, period, duty_cycle, delay, value_at, crossing_time. AC: dc_gain_db, peak_gain_db, bandwidth_3db, low_cutoff_3db, gain_at, phase_at, unity_gain_frequency, phase_margin, gain_margin'),
  vector: z.string().max(80).optional().describe('The vector, e.g. "v(out)" or "out" or "i(v1)"'),
  analysis: z.string().max(20).optional().describe('Which plot to measure when the run has several: tran, ac, dc or op (default: the one that fits the kind)'),
  reference: z.string().max(80).optional().describe('For delay: the vector whose edge starts the clock'),
  at: z.number().optional().describe('For value_at, gain_at, phase_at: the x value (time or frequency)'),
  level: z.number().optional().describe('For crossing_time, frequency, period, duty_cycle: the threshold (default: mid-swing)'),
  from: z.number().optional().describe('Window start on the x axis'),
  to: z.number().optional().describe('Window end on the x axis'),
  direction: z.enum(['rise', 'fall']).optional(),
  output_direction: z.enum(['rise', 'fall']).optional(),
  occurrence: z.number().int().positive().optional().describe('Which edge or crossing (default 1)'),
  low_fraction: z.number().min(0).max(1).optional().describe('rise_time/fall_time lower level as a fraction of the swing (default 0.1)'),
  high_fraction: z.number().min(0).max(1).optional().describe('rise_time/fall_time upper level (default 0.9)'),
  target: z.number().optional().describe('settling_time: the value to settle to (default: the final value)'),
  tolerance: z.number().positive().optional().describe('settling_time: band as a fraction (default 0.02)'),
  cycles: z.number().int().positive().optional().describe('frequency/period: how many of the last cycles to average (default 3)'),
  reference_db: z.number().optional().describe('bandwidth_3db/low_cutoff_3db: the 0 dB reference (default: the low-frequency or peak gain)'),
})

/** Pick the plot a measurement applies to: the named analysis, else the kind's natural plot, else the first. */
function plotFor(plots, spec) {
  if (spec.analysis) {
    const want = spec.analysis.toLowerCase().replace(/^\./, '')
    const p = plots.find((x) => x.plot.kind === want || x.type === want)
    if (!p) throw new Error(`no ${spec.analysis} analysis in this run (have ${plots.map((x) => x.type).join(', ')})`)
    return p
  }
  const acKind = /^(dc_gain_db|peak_gain_db|bandwidth_3db|low_cutoff_3db|gain_at|phase_at|unity_gain_frequency|phase_margin|gain_margin)$/.test(spec.kind)
  return plots.find((x) => (acKind ? x.plot.kind === 'ac' : x.plot.kind === 'tran')) ?? plots.find((x) => (acKind ? x.plot.complex : !x.plot.complex)) ?? plots[0]
}

function vectorSummary(plot) {
  const sIdx = raw.scaleIndex(plot)
  const scale = plot.vectors[sIdx]
  return {
    points: plot.points,
    scale: { name: scale.name, type: scale.type, from: scale.re[0], to: scale.re[scale.re.length - 1] },
    vectors: plot.vectors.filter((_, i) => i !== sIdx).map((v) => v.name),
  }
}

/* ---------------- tools ---------------- */

server.registerTool(
  'ngspice_write_netlist',
  {
    title: 'Write a SPICE netlist',
    description:
      'Save a netlist you wrote to ngspice/output/<name>/<name>.cir in the workspace and check it: elements by type, nodes, models and subcircuits defined and referenced, analyses found, and a "needs" list of what stops it simulating (no ground, a model that is not defined, a missing .include). The first line is the title. Leave out .control blocks: ngspice_run writes its own. Analyses (.tran, .ac, .dc, .op) may stay in the netlist or be given to ngspice_run.',
    inputSchema: {
      name: z.string().regex(NAME_RE).describe('Run folder and file name, e.g. "rc-lowpass"'),
      netlist: z.string().min(1).max(200000).describe('The whole netlist, title line first'),
    },
  },
  async ({ name, netlist }) => {
    const dir = join(outRoot, name)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${name}.cir`)
    const existed = existsSync(file)
    writeFileSync(file, netlist.replace(/\r\n/g, '\n').replace(/\n*$/, '\n'))
    const info = inspectNetlist(netlist, dir)
    return text({ ok: info.needs.length === 0, netlist: file, netlist_rel: rel(file), overwritten: existed, ...info })
  },
)

server.registerTool(
  'ngspice_netlist_from_schematic',
  {
    title: 'SPICE netlist from a KiCAD schematic',
    description:
      'Export a SPICE netlist from a KiCAD schematic with kicad-cli into ngspice/output/<name>/<name>.cir, supply models for the symbols KiCAD exported without one, then check it the way ngspice_write_netlist does. KiCAD writes a device line only for a symbol that carries simulation fields (Sim.Device, Sim.Pins, Sim.Params or Sim.Library and Sim.Name); for the rest it writes a stub, and this tool replaces each stub using the schematic’s pins and nets: a model from a file in ngspice/input/ whose .subckt or .model name equals the part’s value, else a generic one (diodes, LEDs, Zeners, NPN and PNP, N and P MOSFETs, the 555, single, dual and quad op-amps, fixed linear regulators). Connectors and mechanical parts are dropped. Every substitution is named in "substitutions" with the model, its source and the pin-to-net mapping, and a generic model is a stand-in: say so when you report, and prefer the real part’s model when the result matters. Anything still unmodelled is in "needs". KiCAD’s own export is kept beside the result as <name>.kicad-export.cir. Flat schematics with common parts are the supported scope.',
    inputSchema: {
      schematic: z.string().describe('Path of the .kicad_sch file (absolute, or relative to the workspace)'),
      name: z.string().regex(NAME_RE).describe('Run folder and file name for the netlist'),
    },
  },
  async ({ schematic, name }) => {
    if (!kicadCli) return fail('KiCAD is not ready on this machine, so kicad-cli cannot export a netlist. Write the netlist yourself with ngspice_write_netlist.')
    const sch = abs(schematic)
    if (!existsSync(sch)) return fail(`Schematic not found: ${sch}`)
    const dir = join(outRoot, name)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${name}.cir`)
    const exported = join(dir, `${name}.kicad-export.cir`)
    const xmlFile = join(dir, `${name}.kicad-netlist.xml`)
    const run = (format, output) =>
      new Promise((res) => {
        const child = spawn(kicadCli, ['sch', 'export', 'netlist', '--format', format, '--output', output, sch], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        const timer = setTimeout(() => child.kill(), 120000)
        child.stdout.on('data', (d) => (out += d.toString('utf8')))
        child.stderr.on('data', (d) => (out += d.toString('utf8')))
        child.on('error', (err) => {
          clearTimeout(timer)
          res({ code: null, out: err.message })
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          res({ code, out })
        })
      })
    const r = await run('spice', exported)
    if (r.code !== 0 || !existsSync(exported)) return fail(`kicad-cli could not export the netlist (exit ${r.code}): ${r.out.trim().split(/\r?\n/).slice(-3).join(' | ')}`)
    // The XML netlist carries what the SPICE stubs lack: each symbol's pins and nets (phase 3 prime).
    const x = await run('kicadxml', xmlFile)
    const kicadWarnings = r.out.trim().split(/\r?\n/).filter((l) => l.trim())
    let src = readFileSync(exported, 'utf8')
    // A Sim.Library path with backslashes comes out of KiCAD as-is, and ngspice reads them as escapes (an agent lost three
    // export calls to it on 2026-10-12). Forward slashes work on Windows, so every .include and .lib path gets them.
    src = src.replace(/^(\s*\.(?:include|lib)\s+"?)([^"\r\n]+?)("?\s*)$/gim, (_m, head, path, tail) => `${head}${path.replace(/\\/g, '/')}${tail}`)
    let adapted = { substitutions: [], removed: [], needs: [], warnings: [] }
    if (x.code === 0 && existsSync(xmlFile)) {
      try {
        adapted = substituteStubs(src, readFileSync(xmlFile, 'utf8'), inputDir)
        src = adapted.netlist
      } catch (err) {
        adapted.needs.push(`The stubs could not be replaced (${err instanceof Error ? err.message : String(err)}); the netlist is KiCAD's export as written.`)
      }
    } else {
      adapted.needs.push(`kicad-cli could not export the XML netlist (exit ${x.code}), so the stubs could not be replaced.`)
    }
    writeFileSync(file, src)
    const info = inspectNetlist(src, dir)
    const needs = [...adapted.needs, ...info.needs]
    if (info.analyses_in_netlist.length === 0) needs.push('No analysis line: give ngspice_run an analysis such as "tran 1u 10m" or "ac dec 20 1 1meg".')
    const head = src.split(/\r?\n/).slice(0, 100)
    return text({
      ok: needs.length === 0,
      netlist: file,
      netlist_rel: rel(file),
      kicad_export: exported,
      schematic: sch,
      substitutions: adapted.substitutions,
      removed: adapted.removed,
      ...info,
      needs,
      warnings: [...(adapted.warnings ?? []), ...info.warnings],
      kicad_warnings: kicadWarnings,
      netlist_head: head,
      netlist_truncated: head.length < src.split(/\r?\n/).length,
    })
  },
)

server.registerTool(
  'ngspice_run',
  {
    title: 'Run ngspice',
    description:
      'Simulate a netlist with ngspice in batch mode: one or more analyses (op, dc, ac, tran), one raw file per analysis, and named measurements. ngspice runs as a separate process in the run folder; the deck it ran (run.cir), its log (ngspice.log), the raw files and result.json are written beside the netlist. Measurements come two ways: "meas" lines ngspice evaluates itself (".meas tran trise TRIG v(out) VAL=0.1 RISE=1 TARG v(out) VAL=0.9 RISE=1"), and "measurements" the IDE computes from the raw vectors (rise_time, bandwidth_3db, phase_margin, ...), each with a line saying how. Vectors are not returned here; use ngspice_vectors on a raw file. The person sees every raw file as a waveform in the IDE.',
    inputSchema: {
      netlist: z.string().describe('Path of the netlist (.cir/.sp/.net), absolute or relative to the workspace; usually the one ngspice_write_netlist returned'),
      analyses: z
        .array(z.union([z.string().max(200), z.object({ type: z.enum(ANALYSES), args: z.string().max(200).optional() })]))
        .max(8)
        .optional()
        .describe('Analyses to run in order, as ngspice commands: "op", "dc V1 0 5 0.1", "ac dec 20 1 1meg", "tran 1u 5m" (optionally "tran 1u 5m 0 100n uic"). Default: the .tran/.ac/.dc/.op lines found in the netlist'),
      meas: z.array(z.string().max(300)).max(40).optional().describe('ngspice meas statements, e.g. ".meas tran trise TRIG v(out) VAL=0.1 RISE=1 TARG v(out) VAL=0.9 RISE=1" or ".meas ac f3db WHEN vdb(out)=-3 FALL=1"; each runs after its analysis type'),
      measurements: z.array(measurementSpec).max(40).optional().describe('Measurements the IDE computes from the raw vectors'),
      save: z.array(z.string().max(80)).max(60).optional().describe('Vectors to keep in the raw files, e.g. ["v(out)", "v(in)"]; default: all node voltages and source currents'),
      raw_format: z.enum(['ascii', 'binary']).optional().describe('Raw file format (default ascii)'),
      options: z.array(z.string().max(120)).max(20).optional().describe('ngspice .option lines to add, e.g. "reltol=1e-4", "method=gear", "abstol=1e-10"'),
      compat: z.enum(['ps', 'lt', 'ltps', 'hs', 'spice3', 'all']).optional().describe('ngspice compatibility mode for the netlist dialect (ngbehavior): "lt" for LTspice syntax, "ps" for PSpice, "ltps" for both, "hs" for HSPICE. Default: ngspice’s own'),
      timeout_s: z.number().positive().max(3600).optional().describe('Kill the run after this many seconds (default 300)'),
      run_name: z.string().regex(NAME_RE).optional().describe('Folder name for this run’s files under ngspice/output (default: the netlist’s folder)'),
    },
  },
  async (args) => {
    if (!exe) return fail('ngspice is not ready on this machine.')
    const netlistPath = abs(args.netlist)
    if (!existsSync(netlistPath)) return fail(`Netlist not found: ${netlistPath}`)
    const src = readFileSync(netlistPath, 'utf8')
    const dir = args.run_name ? join(outRoot, args.run_name) : dirname(netlistPath)
    mkdirSync(dir, { recursive: true })
    const info = inspectNetlist(src, dirname(netlistPath))
    const { body, meas: netlistMeas } = bodyOf(src)
    const warnings = [...info.warnings]

    let analyses
    try {
      const given = args.analyses?.length ? args.analyses : info.analyses_in_netlist
      if (!given.length) return fail('No analysis to run: give "analyses" (e.g. ["tran 1u 5m"]) or put a .tran/.ac/.dc/.op line in the netlist.', { needs: info.needs })
      analyses = given.map(analysisCommand)
    } catch (err) {
      return fail(err.message)
    }
    if (args.analyses?.length && info.analyses_in_netlist.length) warnings.push(`The netlist's own analysis lines (${info.analyses_in_netlist.join('; ')}) were left in place but only the analyses given here were run.`)

    const measByType = {}
    const measErrors = []
    for (const m of [...netlistMeas, ...(args.meas ?? [])]) {
      try {
        const mc = measCommand(m)
        ;(measByType[mc.type] ??= []).push(mc.command)
      } catch (err) {
        measErrors.push(err.message)
      }
    }

    // One raw file per analysis: tran.raw, ac.raw, dc.raw, op.raw, then tran2.raw for a repeat.
    const seen = {}
    const plan = analyses.map((a) => {
      seen[a.type] = (seen[a.type] ?? 0) + 1
      return { ...a, rawFile: `${a.type}${seen[a.type] > 1 ? seen[a.type] : ''}.raw` }
    })
    const control = ['.control', `set filetype=${args.raw_format ?? 'ascii'}`, 'set noaskquit']
    for (const p of plan) {
      control.push(p.command)
      control.push(args.save?.length ? `write ${p.rawFile} ${args.save.join(' ')}` : `write ${p.rawFile}`)
      for (const m of measByType[p.type] ?? []) control.push(m)
      delete measByType[p.type]
    }
    for (const [type, list] of Object.entries(measByType)) {
      warnings.push(`meas lines for "${type}" had no matching analysis in this run and were skipped: ${list.join(' | ')}`)
    }
    control.push('quit', '.endc')
    const optionLines = (args.options ?? []).map((o) => (o.trim().toLowerCase().startsWith('.option') ? o.trim() : `.option ${o.trim()}`))
    const deck = [body.replace(/\s*$/, ''), ...optionLines, ...control, '.end', ''].join('\n')
    const deckFile = join(dir, 'run.cir')
    const logFile = 'ngspice.log'
    writeFileSync(deckFile, deck)
    for (const p of plan) {
      try {
        if (existsSync(join(dir, p.rawFile))) writeFileSync(join(dir, p.rawFile), '')
      } catch {
        /* a stale raw from an earlier run; the new write replaces it */
      }
    }

    const r = await runNgspice(dir, 'run.cir', logFile, args.timeout_s ?? 300, args.compat ? [`ngbehavior=${args.compat}`] : [])
    let log = ''
    try {
      log = readFileSync(join(dir, logFile), 'utf8')
    } catch {
      /* no log written */
    }
    const combined = log + '\n' + r.out
    let problems = raw.logProblems(combined)
    // The operating point can fail its first attempts and then succeed in the transient's own
    // start-up; ngspice logs the attempts as warnings. Those are notes, not a failed run.
    if (/Transient op finished successfully|op finished successfully/i.test(combined)) {
      const stepping = problems.filter((p) => /gmin stepping failed|source stepping failed/i.test(p))
      if (stepping.length) {
        warnings.push(`The operating point needed ngspice's fallback start-up (${stepping.join('; ')}); the transient then started cleanly.`)
        problems = problems.filter((p) => !stepping.includes(p))
      }
    }
    const ngspiceMeas = raw.parseMeasLog(combined)

    const plots = []
    const rawErrors = []
    for (const p of plan) {
      const f = join(dir, p.rawFile)
      if (!existsSync(f) || statSync(f).size === 0) {
        rawErrors.push(`${p.command}: no raw file was written (the analysis did not finish)`)
        continue
      }
      try {
        const parsed = raw.parseRaw(readFileSync(f))
        plots.push({ type: p.type, command: p.command, raw: f, raw_rel: rel(f), plot: parsed[0], ...vectorSummary(parsed[0]), plotname: parsed[0].plotname })
      } catch (err) {
        rawErrors.push(`${p.rawFile}: ${err.message}`)
      }
    }

    const computed = []
    for (const spec of args.measurements ?? []) {
      try {
        if (!plots.length) throw new Error('no analysis produced data')
        const target = plotFor(plots, spec)
        computed.push({ ...raw.measure(target.plot, spec), analysis: target.type })
      } catch (err) {
        computed.push({ name: spec.name ?? `${spec.kind}(${spec.vector ?? ''})`, kind: spec.kind, value: null, unit: null, how: err.message })
      }
    }

    const ok = r.error === null && !r.killed && r.code === 0 && problems.length === 0 && rawErrors.length === 0 && plots.length === plan.length
    const tail = combined.split(/\r?\n/).filter((l) => l.trim() && !/^\*\*/.test(l)).slice(-15)
    const result = {
      ok,
      run_dir: dir,
      deck: deckFile,
      log: join(dir, logFile),
      exit_code: r.code,
      command: `${basename(exe)} -b -o ${logFile}${args.compat ? ` -D ngbehavior=${args.compat}` : ''} run.cir`,
      ms: r.ms,
      timed_out: r.killed,
      error: r.error ?? (r.killed ? `ngspice did not finish within ${args.timeout_s ?? 300} s and was stopped` : null),
      analyses: plots.map(({ plot: _plot, ...rest }) => rest),
      ngspice_measurements: ngspiceMeas,
      measurements: computed,
      problems,
      raw_errors: rawErrors,
      meas_errors: measErrors,
      warnings,
      needs: info.needs,
      log_tail: tail,
    }
    writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
    if (computed.length || ngspiceMeas.length) writeFileSync(join(dir, 'measurements.json'), JSON.stringify({ ngspice: ngspiceMeas, computed }, null, 2))
    return text(result, !ok)
  },
)

server.registerTool(
  'ngspice_vectors',
  {
    title: 'Read vectors from a raw file',
    description:
      'Named vectors from an ngspice raw file, thinned to at most max_points rows (peaks kept), as a text table with the scale (time or frequency) first, plus each vector’s minimum and maximum and where they occur. For an AC plot the default form is magnitude in dB and phase in degrees. Without "vectors" it lists what the file holds.',
    inputSchema: {
      raw: z.string().describe('Path of the raw file (absolute or relative to the workspace), from ngspice_run’s result'),
      vectors: z.array(z.string().max(80)).max(12).optional().describe('Vector names, e.g. ["v(out)", "i(v1)"]'),
      max_points: z.number().int().min(2).max(2000).optional().describe('Rows in the table (default 60)'),
      from: z.number().optional().describe('Window start on the x axis'),
      to: z.number().optional().describe('Window end on the x axis'),
      form: z.enum(['auto', 'real', 'imag', 'magnitude', 'db', 'phase']).optional().describe('How a complex vector is shown (default auto: dB and phase for AC)'),
      plot: z.number().int().min(0).optional().describe('Which plot in a file that holds several (default 0)'),
    },
  },
  async (args) => {
    const file = abs(args.raw)
    if (!existsSync(file)) return fail(`Raw file not found: ${file}`)
    let plots
    try {
      plots = raw.parseRaw(readFileSync(file))
    } catch (err) {
      return fail(`Could not read the raw file: ${err.message}`)
    }
    const plot = plots[Math.min(args.plot ?? 0, plots.length - 1)]
    const summary = { file, plotname: plot.plotname, kind: plot.kind, complex: plot.complex, plots_in_file: plots.length, ...vectorSummary(plot) }
    if (!args.vectors?.length) return text(summary)
    const sIdx = raw.scaleIndex(plot)
    const scale = plot.vectors[sIdx]
    const picked = []
    const missing = []
    for (const name of args.vectors) {
      const v = raw.findVector(plot, name)
      if (v) picked.push(v)
      else missing.push(name)
    }
    if (!picked.length) return fail(`None of the vectors exist: ${missing.join(', ')}`, summary)
    const x0 = typeof args.from === 'number' ? args.from : -Infinity
    const x1 = typeof args.to === 'number' ? args.to : Infinity
    const idx = []
    for (let i = 0; i < scale.re.length; i++) if (scale.re[i] >= x0 && scale.re[i] <= x1) idx.push(i)
    if (idx.length === 0) return fail('No points in that window', summary)
    const form = args.form ?? 'auto'
    const columns = []
    for (const v of picked) {
      if (plot.complex && v.im) {
        if (form === 'auto' || form === 'db') columns.push({ name: `${v.name} dB`, values: raw.magnitudeDb(v) })
        if (form === 'auto' || form === 'phase') columns.push({ name: `${v.name} deg`, values: raw.phaseDeg(v) })
        if (form === 'magnitude') columns.push({ name: `|${v.name}|`, values: v.re.map((re, i) => Math.hypot(re, v.im[i])) })
        if (form === 'real') columns.push({ name: `re ${v.name}`, values: v.re })
        if (form === 'imag') columns.push({ name: `im ${v.name}`, values: v.im })
      } else columns.push({ name: v.name, values: v.re })
    }
    const max = args.max_points ?? 60
    const step = Math.max(1, Math.ceil(idx.length / max))
    const rows = []
    for (let k = 0; k < idx.length; k += step) rows.push(idx[k])
    if (rows[rows.length - 1] !== idx[idx.length - 1]) rows.push(idx[idx.length - 1])
    const header = [scale.name, ...columns.map((c) => c.name)].join('\t')
    const table = rows.map((i) => [scale.re[i], ...columns.map((c) => c.values[i])].map((x) => raw.fmt(x)).join('\t')).join('\n')
    const extremes = columns.map((c) => {
      let lo = idx[0]
      let hi = idx[0]
      for (const i of idx) {
        if (c.values[i] < c.values[lo]) lo = i
        if (c.values[i] > c.values[hi]) hi = i
      }
      return { vector: c.name, min: c.values[lo], min_at: scale.re[lo], max: c.values[hi], max_at: scale.re[hi] }
    })
    return { content: [{ type: 'text', text: `${JSON.stringify({ ...summary, shown_rows: rows.length, of_points: idx.length, missing, extremes }, null, 2)}\n\n${header}\n${table}` }] }
  },
)

server.registerTool(
  'ngspice_measure',
  {
    title: 'Measure a raw file',
    description:
      'Named measurements the IDE computes from an existing raw file (the same kinds ngspice_run accepts): rise and fall time, peak, average, RMS, settling time, frequency, duty cycle, delay, DC gain, -3 dB bandwidth, gain and phase at a frequency, unity-gain frequency, phase and gain margin. Each result says how it was computed or why it could not be.',
    inputSchema: {
      raw: z.string().describe('Path of the raw file (absolute or relative to the workspace)'),
      measurements: z.array(measurementSpec).min(1).max(40),
      plot: z.number().int().min(0).optional().describe('Which plot in a file that holds several (default 0)'),
    },
  },
  async (args) => {
    const file = abs(args.raw)
    if (!existsSync(file)) return fail(`Raw file not found: ${file}`)
    let plots
    try {
      plots = raw.parseRaw(readFileSync(file))
    } catch (err) {
      return fail(`Could not read the raw file: ${err.message}`)
    }
    const plot = plots[Math.min(args.plot ?? 0, plots.length - 1)]
    const results = args.measurements.map((spec) => raw.measure(plot, spec))
    return text({ ok: results.every((r) => r.value !== null), file, plotname: plot.plotname, kind: plot.kind, measurements: results })
  },
)

await server.connect(new StdioServerTransport())
