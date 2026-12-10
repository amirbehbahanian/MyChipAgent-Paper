/**
 * The IDE's own MCP server. Two kinds of tool:
 *
 * - `set_plan` and `set_stage` tell the window where the agent is in the work.
 *   They do nothing but return, on purpose; the IDE reads the plan and stage
 *   changes off the tool-call events it already receives.
 * - `freecad_fit_check` and `freecad_fem_run` (phase 2) are the IDE's own
 *   mechanical checks. Each runs a script beside this file on FreeCADCmd (no
 *   window) and returns the one JSON line the script prints. They exist only
 *   when the IDE found FreeCAD (PALLAS_FREECAD_CMD is set).
 *
 * Both vendor harnesses spawn this server beside the KiCAD one. It runs under
 * Electron as Node (ELECTRON_RUN_AS_NODE=1) from the IDE folder, so
 * `@modelcontextprotocol/sdk` resolves from the IDE's node_modules.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import * as experience from './experience.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const server = new McpServer({ name: 'pallas_ide', version: '0.2.0' })

const stageStatus = z.enum(['pending', 'running', 'done', 'failed', 'skipped'])

server.registerTool(
  'set_plan',
  {
    title: 'Declare the plan',
    description:
      'Tell the person the ordered list of stages this run will go through, before starting work. Call it once at the start of a run (and again only if the plan changes). Each stage has a short id and a label the person reads. Stages start as pending; use set_stage as you go.',
    inputSchema: {
      stages: z
        .array(
          z.object({
            id: z.string().min(1).max(40).describe('Short machine id, e.g. "schematic", "erc", "layout", "route", "drc", "export"'),
            label: z.string().min(1).max(80).describe('What the person sees, e.g. "Draw the schematic"'),
          }),
        )
        .min(1)
        .max(20),
    },
  },
  async ({ stages }) => ({ content: [{ type: 'text', text: `Plan recorded: ${stages.length} stages (${stages.map((s) => s.id).join(', ')}).` }] }),
)

server.registerTool(
  'set_stage',
  {
    title: 'Update a stage',
    description:
      'Mark one stage of the plan as running, done, failed or skipped. Call it when you start a stage and again when it ends. Only one stage should be running at a time.',
    inputSchema: {
      id: z.string().min(1).max(40).describe('The stage id from set_plan'),
      status: stageStatus,
      note: z.string().max(200).optional().describe('One short line, e.g. why a stage failed or was skipped'),
    },
  },
  async ({ id, status, note }) => ({ content: [{ type: 'text', text: `Stage ${id} is ${status}${note ? `: ${note}` : ''}.` }] }),
)

/* ---------------- the IDE's experience repo, one folder per tool ---------------- */

const freecadCmd = process.env.PALLAS_FREECAD_CMD || null
const kicadCli = process.env.PALLAS_KICAD_CLI || null
const workspace = process.env.PALLAS_WORKSPACE || process.cwd()

/**
 * Phase 6: the fit-check takes the routed board itself. A `.kicad_pcb` is
 * exported to `freecad/input/<board>.step` with kicad-cli here, so the
 * KiCAD-to-FreeCAD hand-off needs no separate export step. The STEP is reused
 * when it is newer than the board.
 */
function exportBoardStep(boardAbs) {
  return new Promise((resolveExport) => {
    if (!kicadCli) {
      resolveExport({ step: null, error: 'KiCAD is not ready, so the board cannot be exported to STEP here; export it from KiCAD first and give the STEP.' })
      return
    }
    const dir = join(workspace, 'freecad', 'input')
    mkdirSync(dir, { recursive: true })
    const step = join(dir, basename(boardAbs).replace(/\.kicad_pcb$/i, '') + '.step')
    if (existsSync(step) && statSync(step).size > 0 && statSync(step).mtimeMs >= statSync(boardAbs).mtimeMs) {
      resolveExport({ step, error: null, cached: true })
      return
    }
    const child = spawn(kicadCli, ['pcb', 'export', 'step', '--force', '--subst-models', '-o', step, boardAbs], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const timer = setTimeout(() => child.kill(), 300000)
    child.stdout.on('data', (d) => (out += d.toString('utf8')))
    child.stderr.on('data', (d) => (out += d.toString('utf8')))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolveExport({ step: null, error: `kicad-cli could not be started: ${err.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && existsSync(step) && statSync(step).size > 0) resolveExport({ step, error: null, cached: false })
      else resolveExport({ step: null, error: `kicad-cli could not export the board to STEP (exit code ${code}): ${out.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ')}` })
    })
  })
}
const experienceRoot = process.env.PALLAS_EXPERIENCE_DIR || null
const TOOLS = ['kicad', 'freecad', 'ngspice', 'elmer', 'openems']
const toolId = z.enum(TOOLS).describe('The tool whose experience folder to use')
const filePath = z.string().min(1).max(200).describe('A path inside the tool’s folder, e.g. "PITFALLS.md", "RUNS.md" or "runs/003-555-blinker-success.md"')

if (experienceRoot) {
  server.registerTool(
    'experience_list',
    {
      title: 'List a tool’s experience folder',
      description: 'The files in the tool’s experience folder (README.md, RUNS.md, PITFALLS.md and the write-ups under runs/), with sizes, plus the ledger rows and the rule count. The rules and the last ledger rows are already in your instructions.',
      inputSchema: { tool: toolId },
    },
    async ({ tool }) => {
      const s = experience.summary(experienceRoot, tool)
      const rows = experience.readLedger(experienceRoot, tool)
      const lines = [`${s.dir}: ${s.runs} recorded run(s), ${s.rules} rule(s).`, '', 'Files:', ...s.files.map((f) => `- ${f.name} (${f.size} bytes)`), '']
      if (rows.length) lines.push('Ledger:', ...rows.map((r) => `- ${r.number} ${r.date} ${r.outcome}: ${r.asked} -> ${r.writeUp}${r.note ? ` (${r.note})` : ''}`))
      return { content: [{ type: 'text', text: lines.join('\n') }] }
    },
  )

  server.registerTool(
    'experience_read',
    {
      title: 'Read one experience file',
      description: 'The full text of one file in the tool’s experience folder. Read a file before editing it, so the passage you replace is copied exactly.',
      inputSchema: { tool: toolId, file: filePath },
    },
    async ({ tool, file }) => ({ content: [{ type: 'text', text: experience.readFile(experienceRoot, tool, file) }] }),
  )

  server.registerTool(
    'experience_write',
    {
      title: 'Create or overwrite one experience file',
      description:
        'Write a whole file in the tool’s experience folder: a new write-up under runs/ (named NNN-<slug>-<outcome>.md, NNN being the next ledger number), or a full rewrite of a file you have just read. For a change inside RUNS.md or PITFALLS.md prefer experience_edit, which replaces one passage and keeps the rest. Markdown only.',
      inputSchema: { tool: toolId, file: filePath, content: z.string().max(60000).describe('The whole file') },
    },
    async ({ tool, file, content }) => ({ content: [{ type: 'text', text: `Wrote ${experience.writeFile(experienceRoot, tool, file, content)} in ${tool}’s experience folder.` }] }),
  )

  server.registerTool(
    'experience_edit',
    {
      title: 'Edit one passage of an experience file',
      description:
        'Replace one exact passage in a file of the tool’s experience folder with new text. The passage must occur exactly once; read the file first and copy it verbatim. Use it to add a ledger row (replace the last row with itself plus the new row), to add a rule at the end of PITFALLS.md, or to sharpen a rule in place. The rule count line in PITFALLS.md is kept true for you.',
      inputSchema: { tool: toolId, file: filePath, find: z.string().min(1).max(8000).describe('The exact passage to replace'), replace: z.string().max(16000).describe('What it becomes') },
    },
    async ({ tool, file, find, replace }) => ({ content: [{ type: 'text', text: `Edited ${experience.editFile(experienceRoot, tool, file, find, replace)} in ${tool}’s experience folder.` }] }),
  )
}

/* ---------------- FreeCAD checks, headless (phase 2) ---------------- */

/** Workspace-relative paths resolve against the workspace; absolute paths pass through. */
function abs(p) {
  return isAbsolute(p) ? p : resolve(workspace, p)
}

/**
 * Run one script on FreeCADCmd with a JSON spec and return the parsed
 * PALLAS_RESULT line. FreeCADCmd prints its banner and module chatter around
 * it; a crash or a timeout comes back as an error with that output attached.
 */
function runFreecadScript(script, spec, timeoutS) {
  return new Promise((resolveRun) => {
    const dir = mkdtempSync(join(tmpdir(), 'pallas-freecad-'))
    const specFile = join(dir, 'spec.json')
    writeFileSync(specFile, JSON.stringify(spec))
    const scriptPath = join(here, 'freecad', script).replace(/\\/g, '/')
    const code = `exec(open(${JSON.stringify(scriptPath)}, encoding='utf-8').read())`
    const env = { ...process.env, PALLAS_SPEC: specFile, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
    // stdin is closed on purpose: FreeCADCmd waits on an inherited pipe and never exits
    // (measured 2026-10-08 through the vendor server, where it hung for the full timeout).
    const child = spawn(freecadCmd, ['-c', code], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      child.kill()
    }, timeoutS * 1000)
    child.stdout.on('data', (d) => (out += d.toString('utf8')))
    child.stderr.on('data', (d) => (out += d.toString('utf8')))
    const finish = (err, code) => {
      clearTimeout(timer)
      rmSync(dir, { recursive: true, force: true })
      const line = out.split(/\r?\n/).find((l) => l.startsWith('PALLAS_RESULT '))
      if (line) {
        try {
          resolveRun({ result: JSON.parse(line.slice('PALLAS_RESULT '.length)), output: null })
          return
        } catch {
          /* fall through to the error below */
        }
      }
      const noise = out
        .split(/\r?\n/)
        .filter((l) => l.trim() && !/^FreeCAD \d|\(C\) 2001|LGPL|^Log:|^Msg:/.test(l))
        .slice(-25)
        .join('\n')
      const reason = err ? `FreeCADCmd could not be started: ${err.message}` : killed ? `FreeCADCmd did not finish within ${timeoutS} s` : code ? `FreeCADCmd exited with code ${code}` : 'FreeCADCmd printed no result'
      resolveRun({ result: null, output: `${reason}\n${noise}` })
    }
    child.on('error', (err) => finish(err, null))
    child.on('close', (code) => finish(null, code))
  })
}

function text(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], isError: obj && (obj.pass === false && obj.error !== undefined || obj.success === false) ? true : false }
}

if (freecadCmd) {
  const faceSelector = z
    .object({
      axis: z.enum(['x', 'y', 'z']).describe('The axis to look along'),
      side: z.enum(['min', 'max']).describe('min picks the faces at the lowest coordinate on that axis, max the highest'),
      tol_mm: z.number().positive().optional().describe('How far from the extreme a face may sit and still count (default 0.01 mm)'),
    })
    .describe('Picks every face at one extreme of the part, e.g. {"axis":"z","side":"min"} is the underside')

  server.registerTool(
    'freecad_fit_check',
    {
      title: 'Packaging fit-check',
      description:
        'Check that a board solid fits inside an enclosure with a required clearance, using FreeCAD without a window. Give the board (the routed .kicad_pcb itself, which is exported to freecad/input/<board>.step here with kicad-cli, or a STEP already exported) and the enclosure file (STEP or FCStd; saved to disk, not just open in FreeCAD). Returns pass or fail with the reason, the margin to each wall of the cavity, the exact minimum distance to the walls, any interference volume, and the offset applied when the board was centred. Writes fit-check.FCStd, fit-check.step and fit-check-report.json into out_dir.',
      inputSchema: {
        board: z.string().describe('Path of the board: the routed .kicad_pcb (exported to STEP here), or a board solid as STEP, BREP, IGES or FCStd (absolute, or relative to the workspace)'),
        enclosure: z.string().describe('Path of the enclosure: STEP, BREP, IGES or FCStd. A hollow solid (walls) by default; see enclosure_is_cavity'),
        board_object: z.string().optional().describe('For an FCStd board: the object Name or Label to use'),
        enclosure_object: z.string().optional().describe('For an FCStd enclosure: the object Name or Label to use'),
        enclosure_is_cavity: z.boolean().optional().describe('True when the enclosure file holds the empty space the board must fit in, not the walls'),
        clearance_mm: z.number().min(0).optional().describe('Required distance between the board and the walls (default 1.0)'),
        // A fixed-length array, not a tuple: Codex drops a tool whose schema holds a tuple (`items` as a list), so the fit-check never reached it until phase 6 (measured 2026-10-12).
        board_offset_mm: z.array(z.number()).length(3).optional().describe('Move the board by [x, y, z] (three numbers) before checking. Without it the board is centred in the cavity'),
        auto_center: z.boolean().optional().describe('Centre the board in the cavity before checking (default true when board_offset_mm is not given)'),
        out_dir: z.string().optional().describe('Folder for the written files (default freecad/output/fit-check in the workspace)'),
        name: z.string().max(80).optional().describe('A label for the report'),
      },
    },
    async (args) => {
      const outDir = abs(args.out_dir ?? join('freecad', 'output', 'fit-check'))
      mkdirSync(outDir, { recursive: true })
      let board = abs(args.board)
      let exported = null
      if (/\.kicad_pcb$/i.test(board)) {
        if (!existsSync(board)) return { content: [{ type: 'text', text: `The board ${board} does not exist.` }], isError: true }
        const e = await exportBoardStep(board)
        if (!e.step) return { content: [{ type: 'text', text: e.error }], isError: true }
        exported = { from: board, step: e.step, cached: Boolean(e.cached) }
        board = e.step
      }
      const spec = { ...args, board, enclosure: abs(args.enclosure), out_dir: outDir }
      const { result, output } = await runFreecadScript('fit_check.py', spec, 600)
      if (!result) return { content: [{ type: 'text', text: `The fit-check did not produce a result.\n${output}` }], isError: true }
      return text(exported ? { ...result, board_step: exported } : result)
    },
  )

  server.registerTool(
    'freecad_fem_run',
    {
      title: 'Structural FEM on one part',
      description:
        'Mesh one part with Gmsh at the element size you choose, hold the faces you pick, apply a force or a pressure to the faces you pick, solve with CalculiX, and return the maximum von Mises stress and displacement. Runs in FreeCAD without a window. Informational in this version: the result is reported, not gated on. Writes fem.FCStd, the CalculiX files and fem-report.json into out_dir.',
      inputSchema: {
        model: z.string().describe('Path of the part: STEP, BREP, IGES or FCStd (absolute, or relative to the workspace)'),
        model_object: z.string().optional().describe('For an FCStd: the object Name or Label to use'),
        material: z
          .union([
            z.enum(['aluminium', 'steel', 'abs', 'pla', 'pc', 'nylon', 'fr4']),
            z.object({ name: z.string(), youngs_modulus_MPa: z.number().positive(), poisson_ratio: z.number().min(0).max(0.5), density_kg_m3: z.number().positive().optional() }),
          ])
          .optional()
          .describe('A preset, or explicit values (default aluminium)'),
        mesh_max_mm: z.number().positive().optional().describe('Largest element edge (default: a twentieth of the part diagonal)'),
        mesh_min_mm: z.number().positive().optional().describe('Smallest element edge (default: a fifth of mesh_max_mm)'),
        mesh_order: z.union([z.literal(1), z.literal(2)]).optional().describe('Element order (default 2)'),
        fixed: faceSelector.optional().describe('Faces held fixed (default: the underside, z min)'),
        load: z
          .object({
            type: z.enum(['force', 'pressure']),
            value_N: z.number().optional().describe('Total force in newtons, for type force'),
            value_MPa: z.number().optional().describe('Pressure in megapascals, for type pressure'),
            faces: faceSelector.optional().describe('Faces the load acts on (default: the top, z max)'),
            reversed: z.boolean().optional().describe('Flip the load against the face normal'),
          })
          .optional()
          .describe('The load (default: 10 N on the top faces)'),
        out_dir: z.string().optional().describe('Folder for the written files (default freecad/output/fem in the workspace)'),
        name: z.string().max(80).optional(),
        timeout_s: z.number().positive().max(3600).optional().describe('Solver budget in seconds (default 600)'),
      },
    },
    async (args) => {
      const outDir = abs(args.out_dir ?? join('freecad', 'output', 'fem'))
      mkdirSync(outDir, { recursive: true })
      const timeout = args.timeout_s ?? 600
      const spec = { ...args, model: abs(args.model), out_dir: outDir }
      const { result, output } = await runFreecadScript('fem_run.py', spec, timeout + 60)
      if (!result) return { content: [{ type: 'text', text: `The FEM run did not produce a result.\n${output}` }], isError: true }
      return text(result)
    },
  )
}

await server.connect(new StdioServerTransport())
