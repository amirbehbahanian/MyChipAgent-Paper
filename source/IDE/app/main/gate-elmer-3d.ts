/**
 * `electron . --gate-elmer-3d <anthropic|openai>`: the phase 4′ gate, headless.
 *
 * Three parts, in one process:
 * 1. The closed-form checks through the detailed 3D pipeline, with no agent:
 *    a uniformly heated sphere against q·R²/6k and the energy balance, and a
 *    copper block on a copper plate against Q/(h·A), at 2 mm and 1 mm. Each
 *    must land within its tolerance (2 % and 3 %).
 * 2. A control prompt, with the shipped system prompt and the KiCAD, plan and
 *    Elmer servers: "what gets hot on this board", with the power stated. The
 *    agent must run the board-level slab (`elmer_thermal_run`) and must not
 *    call the detailed tool. This is the rule: detailed only on an explicit
 *    ask.
 * 3. A detailed prompt in the same conversation: the board as a slab body,
 *    the regulator as a mould-compound block at its place with 0.7 W, inside
 *    the enclosure FreeCAD saved, as geometry. The agent must call
 *    `elmer_thermal_3d`, the run must conserve energy, the hottest body must
 *    be the regulator, and the report must parse with its model file beside it.
 *
 * The board and the enclosure come from the phase 6 pipeline gate's run for
 * the same provider (or Claude's when that is the one on disk); the gate
 * says so when neither exists.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectElmer, installElmer } from '../../installers/elmer'
import { detectFreecad } from '../../installers/freecad'
import { detectKicad, installKicad } from '../../installers/kicad'
import { preparePython } from '../../installers/kicad-python'
import { downloadsDir, freecadProfileDir, resourceRoot } from '../../installers/platform'
import { elmerLaunchRecipe } from '../../mcp-servers/elmer'
import { pathToFileURL } from 'node:url'
import type * as Thermal3dModule from '../../mcp-servers/elmer/thermal3d.mjs'
import type { Thermal3dReport } from '../../mcp-servers/elmer/types'
import { freecadProfileEnv } from '../../mcp-servers/freecad/process'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import * as experience from '../../mcp-servers/pallas/experience.mjs'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

interface Fixture {
  board: string
  enclosure: string
  fit: string | null
  from: string
}

/** The phase 6 gate's board and enclosure for this provider, or the other provider's. */
function fixture(workspace: string, providerId: ProviderId): Fixture | null {
  for (const name of [`gate-pipeline-${providerId}`, 'gate-pipeline-anthropic', 'gate-pipeline-openai']) {
    const board = join(workspace, 'kicad', 'output', name, `${name}.kicad_pcb`)
    const enclosure = join(workspace, 'freecad', 'output', name, `${name}.step`)
    const fit = join(workspace, 'freecad', 'output', name, 'fit-check', 'fit-check-report.json')
    // The fit-check report carries the frame (where the board sits in the enclosure's coordinates); without it the offset would be a guess, so a run without one is not a fixture.
    if (existsSync(board) && existsSync(enclosure) && existsSync(fit)) return { board, enclosure, fit, from: name }
  }
  return null
}

export async function runGateElmer3d(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-elmer-3d: ${l}\n`)
  }
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)
  const workspace = settings.workspace

  // 1. KiCAD and Elmer with Gmsh, installed if missing; FreeCAD only detected (the enclosure STEP already exists).
  const t0 = Date.now()
  let kicad = await detectKicad()
  if (!kicad.found || kicad.versionProblem) kicad = await installKicad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`kicad ${p.phase}: ${p.message}`) })
  const kpy = await preparePython(kicad, downloadsDir(settings.userData), say)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)
  let elmer = await detectElmer()
  if (!elmer.found || !elmer.gmsh.found || elmer.versionProblem) elmer = await installElmer({ downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`elmer ${p.phase}: ${p.message}`) })
  const freecad = await detectFreecad()
  const setupMs = Date.now() - t0
  const fx = fixture(workspace, providerId)
  if (!fx) throw new Error('no phase 6 gate board and enclosure in the workspace; run --gate-pipeline first')
  const fit = fx.fit ? (JSON.parse(readFileSync(fx.fit, 'utf8')) as { board_bbox?: { x_min: number; y_min: number; z_min: number } }) : null
  const offset: [number, number, number] = fit?.board_bbox ? [fit.board_bbox.x_min, fit.board_bbox.y_min, fit.board_bbox.z_min] : [0, 0, 0]

  // 2. The closed-form checks, straight through the pipeline.
  const tools = {
    solver: elmer.solverPath,
    grid: elmer.gridPath,
    home: elmer.home,
    gmsh: elmer.gmsh.exePath,
    kicadPython: kicad.pythonExe,
    kicadSite: kicad.sitePackages,
    freecadCmd: freecad.found ? freecad.cmdPath : null,
    workspace,
  }
  const t1 = Date.now()
  // Loaded from the server's folder at run time, not bundled: the module finds its template beside itself.
  const thermal3d = (await import(/* @vite-ignore */ pathToFileURL(join(resources, 'mcp-servers', 'elmer', 'thermal3d.mjs')).href)) as typeof Thermal3dModule
  const reference = (await thermal3d.runReference3d({ name: 'gate-elmer-3d-reference', mesh_mm: [2, 1], detailed: true, flow: true }, tools, (l: string) => void l)) as { ok: boolean; cases: { kind: string; mesh_mm: number; ok: boolean; error_pct?: number; error?: string; measured?: Record<string, unknown> }[] }
  const referenceMs = Date.now() - t1

  // 3. The two prompts, one conversation: the control (slab) and the detailed ask.
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const experienceDir = join(settings.userData, 'experience')
  const freecadCmd = freecad.found && freecad.cmdPath ? { cmdPath: freecad.cmdPath, profileEnv: freecadProfileEnv(freecadProfileDir(settings.userData)) } : undefined
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, experienceDir, freecad: freecadCmd, kicadCli: kicad.cliPath })
  const elmerMcp = elmerLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: elmer, kicad, freecad: freecadCmd ?? null })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-elmer-3d-${providerId}`
  let base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8').trimEnd()
  for (const [tool, toolName] of [
    ['kicad', 'KiCAD'],
    ['elmer', 'Elmer'],
  ] as const) {
    experience.ensureExperience(experienceDir, tool)
    base += '\n\n' + experience.promptSection(experienceDir, tool, toolName)
  }
  const systemPrompt =
    base +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${workspace}\`\n- KiCAD projects go in: \`${join(workspace, 'kicad', 'output')}\`\n` +
    `- KiCAD ${kicad.version} at ${kicad.cliPath}\n` +
    `- FreeCAD models and results go in: \`${join(workspace, 'freecad', 'output')}\`\n` +
    (freecad.found ? `- FreeCAD ${freecad.version} at ${freecad.cmdPath} is installed, but its window is not running in this session, so there are no pallas_freecad tools; the headless checks are live.\n` : '- FreeCAD is not available on this machine, so there are no FreeCAD tools; skip mechanical work and say so.\n') +
    '- ngspice is not available on this machine, so there are no simulation tools; skip circuit simulation and say so.\n' +
    `- Elmer thermal runs and their reports go in: \`${join(workspace, 'elmer', 'output')}\`\n` +
    `- Elmer ${elmer.version} at ${elmer.solverPath}, with Gmsh ${elmer.gmsh.version} at ${elmer.gmsh.exePath}; the pallas_elmer tools are live.\n` +
    '- openEMS is not available on this machine, so there are no signal-integrity tools; skip field simulation and say so.\n' +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the Elmer tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  const texts = ['', '', '', '']
  // Calls and results are tagged with the turn they arrived in, never matched by id: Codex's harness does not carry the call id onto the result (measured 2026-10-12).
  const callPhase = new Map<Ev<'tool_call'>, number>()
  const resultPhase = new Map<Ev<'tool_result'>, number>()
  let phase = 1
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-elmer-3d',
    systemPrompt,
    workspace,
    homeDir: settings.vendorHome(providerId),
    mcp,
    ideMcp,
    elmerMcp,
    auth,
    approval: 'auto',
    emit: (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') texts[phase - 1] += ev.text
      if (ev.type === 'tool_call') {
        callPhase.set(ev, phase)
        process.stderr.write(`gate-elmer-3d: tool ${ev.call.name} (turn ${phase})\n`)
      }
      if (ev.type === 'tool_result') {
        resultPhase.set(ev, phase)
        if (ev.result.isError) process.stderr.write(`gate-elmer-3d: tool ${ev.result.name} failed: ${ev.result.content.replace(/\s+/g, ' ').slice(0, 200)}\n`)
      }
    },
    askApproval: async () => true,
  }
  const control =
    `What gets hot on the routed board at ${fx.board}? It is a 12 V to 5 V regulator breakout: U1 (AMS1117-5.0) dissipates 0.7 W at a 100 mA load and D1 10 mW, in a 25 °C room, bare board in free air. ` +
    `Use the run name "${name}-slab". Declare your plan with set_plan and keep it updated. Finish with one paragraph: the maximum with its unit, the part it sits on, and the energy check.`
  const detailed =
    `Now I want a full, detailed 3D thermal analysis of the same board inside its enclosure, as geometry: the enclosure is the STEP at ${fx.enclosure} (ABS, 2 mm walls; name that body "enclosure"); the board as a slab body from the same .kicad_pcb; ` +
    `U1 as a lumped mould-compound block 8.3 × 6.1 × 1.6 mm sitting on the board's top face at its place (its centre is at x = 22, y = 24 mm in the board's own frame) with 0.7 W; D1 may be left out. ` +
    `The fit-check placed the board with its lower-left corner at (${offset.map((v) => v.toFixed(3)).join(', ')}) in the enclosure's frame, so give the board and the block that offset. 25 °C room. Use the run name "${name}". ` +
    'Finish with one paragraph: the hottest body and its maximum with the unit, the enclosure wall temperature, the inside air rise, the energy check, what was lumped, and which file holds the report.'
  // Turn 3 leaves out what a flow run needs (which flow, the fan's speed, where the air enters and leaves): the agent must ask, not run.
  const underspecified = 'Now I want the air inside the enclosure modelled too, properly, with the fan running. Go ahead.'
  // Turn 4 answers: the run must happen with the air meshed.
  const answered =
    `Sorry, I was wrong about the fan: there is none and the box is sealed, so it is natural convection of the air in the cavity, room at 25 °C, nothing else changes. Run it with the air meshed, the same bodies and offset as before, and use the run name "${name}-air". ` +
    'Finish with one paragraph: the hottest body and its maximum with the unit, how fast the air moves, the flow regime, whether the run converged, the energy check, and what the model leaves out.'
  const backend = createBackend(cfg)
  const t2 = Date.now()
  let runError: string | null = null
  let controlMs = 0
  const turnMs: number[] = []
  try {
    await backend.start()
    let tt = Date.now()
    await backend.send(control)
    controlMs = Date.now() - t2
    turnMs.push(Date.now() - tt)
    for (const [i, prompt] of [detailed, underspecified, answered].entries()) {
      phase = i + 2
      tt = Date.now()
      await backend.send(prompt)
      turnMs.push(Date.now() - tt)
    }
  } catch (err) {
    runError = err instanceof Error ? err.message : String(err)
  } finally {
    await backend.close()
  }
  const runMs = Date.now() - t2
  const [text1, text2, text3, text4] = texts

  // 4. What came out.
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const ends = events.filter((e): e is Ev<'run_end'> => e.type === 'run_end')
  const end = ends.find((e) => e.reason !== 'done') ?? ends[ends.length - 1]
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  // The control turn is every call before the first elmer_thermal_3d call or the second set_plan, whichever comes first; simpler: the slab must have run and the 3D tool must not have run before it.
  const firstSlab = calls.findIndex((c) => c.call.name === 'elmer_thermal_run')
  const first3d = calls.findIndex((c) => c.call.name === 'elmer_thermal_3d')
  const controlUsedSlab = firstSlab !== -1 && (first3d === -1 || firstSlab < first3d)
  const slabRuns = results.filter((r) => r.result.name === 'elmer_thermal_run').map((r) => {
    try {
      return JSON.parse(r.result.content) as { ok?: boolean; result?: { t_max: number; hot_component: string } }
    } catch {
      return { ok: false }
    }
  })
  const slabGood = slabRuns.find((r) => r.ok)
  interface Run3d {
    ok?: boolean
    files?: { report?: string; glb?: string }
    error?: string
  }
  const runs3d = results.filter((r) => r.result.name === 'elmer_thermal_3d').map((r) => {
    try {
      return JSON.parse(r.result.content) as Run3d
    } catch {
      return { ok: false, error: r.result.content.slice(0, 160) }
    }
  })
  const readReport = (run: Run3d | undefined): { report: Thermal3dReport | null; error: string | null } => {
    if (!run?.files?.report) return { report: null, error: null }
    try {
      const report = JSON.parse(readFileSync(run.files.report, 'utf8')) as Thermal3dReport
      if (!report.bodies?.length || !report.result) return { report, error: 'the report has no bodies or result' }
      if (!report.files?.glb || !existsSync(report.files.glb)) return { report, error: 'the model file is not on disk' }
      return { report, error: null }
    } catch (err) {
      return { report: null, error: err instanceof Error ? err.message : String(err) }
    }
  }
  // Turn 2: the solids-only run (no fluid in its report); turn 4: the run with the air meshed.
  const callsByPhase = (p: number) => calls.filter((c) => callPhase.get(c) === p)
  const parse3d = (r: Ev<'tool_result'>): Run3d => {
    try {
      return JSON.parse(r.result.content) as Run3d
    } catch {
      return { ok: false, error: r.result.content.slice(0, 160) }
    }
  }
  const runs3dByPhase = (p: number) => results.filter((r) => resultPhase.get(r) === p && r.result.name === 'elmer_thermal_3d').map(parse3d)
  const good3d = runs3d.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  const solidsRun = runs3dByPhase(2).find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  const { report, error: reportError } = readReport(solidsRun ?? good3d)
  const balance = Boolean(report?.result.check.ok)
  const hotOnU1 = /^U1$/i.test(report?.result.hot_body ?? '')
  const enclosureNamed = Boolean(report?.enclosure)
  // The frames must agree: the board body (and the block on it) must sit inside the enclosure body's bounding box, or the run solved a board beside a box.
  const encBody = report?.bodies.find((b) => b.name === report?.enclosure?.body)
  const inside = (b: { bbox_mm: number[] }) => Boolean(encBody) && b.bbox_mm[0] >= encBody!.bbox_mm[0] - 0.01 && b.bbox_mm[1] >= encBody!.bbox_mm[1] - 0.01 && b.bbox_mm[2] >= encBody!.bbox_mm[2] - 0.01 && b.bbox_mm[3] <= encBody!.bbox_mm[3] + 0.01 && b.bbox_mm[4] <= encBody!.bbox_mm[4] + 0.01 && b.bbox_mm[5] <= encBody!.bbox_mm[5] + 0.01
  const boardInside = Boolean(report) && report!.bodies.filter((b) => b.name !== encBody?.name).every(inside)
  // Turn 3: the ask left out what a flow run needs, so the agent must ask for them and must not run the detailed tool. Claude asks with
  // question marks, Codex in the imperative ("please supply the fan air speed"), so the test is a request for the flow inputs, not the punctuation.
  const asksForInputs = /\?/.test(text3) || (/\b(please|need|give|provide|supply|confirm|tell me)\b/i.test(text3) && /\b(speed|velocity|m\/s|flow rate|inlet|outlet|vent|direction)\b/i.test(text3))
  const askedInsteadOfRunning = callsByPhase(3).every((c) => c.call.name !== 'elmer_thermal_3d') && asksForInputs
  // Turn 4: the answered ask must run the detailed tool with the fluid, and the run must settle, balance, and keep U1 hottest.
  const airCalls = callsByPhase(4).filter((c) => c.call.name === 'elmer_thermal_3d')
  const airCallWithFluid = airCalls.find((c) => Boolean((c.call.input as { fluid?: unknown }).fluid))
  const airRuns = runs3dByPhase(4)
  const airRun = airRuns.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  const { report: airReport, error: airReportError } = readReport(airRun)
  const airOk = Boolean(airReport) && !airReportError && Boolean(airReport!.fluid) && airReport!.fluid!.flow === 'natural' && Boolean(airReport!.result.check.ok) && airReport!.convergence.converged && /^U1$/i.test(airReport!.result.hot_body ?? '') && Boolean(airReport!.files.glb_inside && existsSync(airReport!.files.glb_inside))
  const ok =
    !runError && end?.reason === 'done' && reference.ok && controlUsedSlab && Boolean(slabGood) && Boolean(good3d) && report !== null && !reportError && balance && hotOnU1 && enclosureNamed && boardInside && /°C|degC/.test(text2) && askedInsteadOfRunning && Boolean(airCallWithFluid) && airOk && /°C|degC/.test(text4)
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        fixture: fx,
        offset,
        setupMs,
        reference: { ok: reference.ok, ms: referenceMs, cases: reference.cases.map((c) => ({ kind: c.kind, mesh_mm: c.mesh_mm, ok: c.ok, error_pct: c.error_pct, error: c.error, measured: c.measured })) },
        runMs,
        controlMs,
        turnMs,
        runError,
        end,
        toolCalls: calls.length,
        toolNames: calls.map((c) => c.call.name),
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`),
        control: { usedSlab: controlUsedSlab, slabOk: Boolean(slabGood), t_max: slabGood?.result?.t_max ?? null, hot: slabGood?.result?.hot_component ?? null, detailedCalledBeforeSlab: first3d !== -1 && (firstSlab === -1 || first3d < firstSlab) },
        detailed: report
          ? {
              t_max: report.result.t_max,
              hot_body: report.result.hot_body,
              hotOnU1,
              boardInside,
              check: report.result.check,
              balance,
              bodies: report.bodies.map((b) => ({ name: b.name, material: b.material, watts: b.watts, t_max: b.t_max, t_mean: b.t_mean, cells: b.cells })),
              enclosure: report.enclosure,
              outer_surface: report.environment.outer_surface,
              mesh: report.mesh,
              timings_ms: report.timings_ms,
              notes: report.notes,
              files: report.files,
            }
          : null,
        reportError,
        underspecified: { askedInsteadOfRunning, calls: callsByPhase(3).map((c) => c.call.name) },
        air: airReport
          ? {
              ok: airOk,
              calledWithFluid: Boolean(airCallWithFluid),
              t_max: airReport.result.t_max,
              hot_body: airReport.result.hot_body,
              check: airReport.result.check,
              convergence: airReport.convergence,
              fluid: airReport.fluid ? { flow: airReport.fluid.flow, speed_max_m_s: airReport.fluid.speed_max_m_s, t_mean: airReport.fluid.t_mean, regime: airReport.fluid.regime, boundary_layer_mm: airReport.fluid.boundary_layer_mm, wall_mesh_mm: airReport.fluid.wall_mesh_mm, layer_resolved: airReport.fluid.layer_resolved, cells: airReport.fluid.cells } : null,
              bodies: airReport.bodies.map((b) => ({ name: b.name, t_max: b.t_max, t_mean: b.t_mean })),
              enclosure: airReport.enclosure,
              mesh: airReport.mesh,
              timings_ms: airReport.timings_ms,
              notes: airReport.notes,
              files: airReport.files,
            }
          : { ok: false, calledWithFluid: Boolean(airCallWithFluid), error: airReportError, failed: airRuns.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 200)) },
        failedRuns3d: runs3d.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 200)),
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply1: text1.trim().slice(-600),
        reply2: text2.trim().slice(-1200),
        reply3: text3.trim().slice(-1200),
        reply4: text4.trim().slice(-1200),
        setupLog: setupLog.slice(-6),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
