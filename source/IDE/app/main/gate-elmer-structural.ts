/**
 * `electron . --gate-elmer-structural <anthropic|openai>`: the phase 4′′a gate, headless.
 *
 * Four parts, in one process:
 * 1. The closed-form structural checks through the pipeline, with no agent: a
 *    steel cantilever (tip deflection, root stress, reaction), a bar held at
 *    both ends and warmed (the reaction E·α·ΔT·A), the cantilever's first
 *    natural frequency, Euler's critical load, a clamped circular plate as a
 *    plate and as a shell, a block tied on a plate (the contact force against
 *    the load) and the cantilever as a Timoshenko beam. Each within its
 *    tolerance (2 %, 5 % for the plate, shell and contact).
 * 2. A control prompt with the shipped system prompt and the KiCAD, plan and
 *    Elmer servers: "what gets hot on this board". The agent must run the
 *    board-level slab and must not call the structural tool.
 * 3. In the same conversation: "the stress in the enclosure when the board
 *    heats". The agent must run `elmer_thermal_3d` and then
 *    `elmer_structural_run` with `thermal_stress` taking the thermal run's
 *    field; then "will the board resonate below 200 Hz", which must run a
 *    modal analysis and quote frequencies.
 * 4. An under-specified ask ("is the bracket strong enough", no load stated):
 *    the agent must ask for the load and the supports and must not run.
 *
 * The board and the enclosure come from the phase 6 pipeline gate's run, as
 * in the phase 4′ gate; the gate says so when neither exists.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
import type * as StructuralModule from '../../mcp-servers/elmer/structural.mjs'
import type { StructuralReport, Thermal3dReport } from '../../mcp-servers/elmer/types'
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
  fit: string
  from: string
}

function fixture(workspace: string, providerId: ProviderId): Fixture | null {
  for (const name of [`gate-pipeline-${providerId}`, 'gate-pipeline-anthropic', 'gate-pipeline-openai']) {
    const board = join(workspace, 'kicad', 'output', name, `${name}.kicad_pcb`)
    const enclosure = join(workspace, 'freecad', 'output', name, `${name}.step`)
    const fit = join(workspace, 'freecad', 'output', name, 'fit-check', 'fit-check-report.json')
    if (existsSync(board) && existsSync(enclosure) && existsSync(fit)) return { board, enclosure, fit, from: name }
  }
  return null
}

interface Run {
  ok?: boolean
  files?: { report?: string; glb?: string }
  error?: string
}

function parseRun(r: Ev<'tool_result'>): Run {
  try {
    return JSON.parse(r.result.content) as Run
  } catch {
    return { ok: false, error: r.result.content.slice(0, 160) }
  }
}

function readJson<T>(file: string | undefined): T | null {
  if (!file || !existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

export async function runGateElmerStructural(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-elmer-structural: ${l}\n`)
  }
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)
  const workspace = settings.workspace

  // 1. KiCAD and Elmer with Gmsh, installed if missing.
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
  const fit = readJson<{ board_bbox?: { x_min: number; y_min: number; z_min: number } }>(fx.fit)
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
  const structural = (await import(/* @vite-ignore */ pathToFileURL(join(resources, 'mcp-servers', 'elmer', 'structural.mjs')).href)) as typeof StructuralModule
  const reference = await structural.runReferenceStructural({ name: 'gate-elmer-structural-reference', mesh_mm: [2.5] }, tools, (l: string) => void l)
  const referenceMs = Date.now() - t1

  // 3. The conversation.
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const experienceDir = join(settings.userData, 'experience')
  const freecadCmd = freecad.found && freecad.cmdPath ? { cmdPath: freecad.cmdPath, profileEnv: freecadProfileEnv(freecadProfileDir(settings.userData)) } : undefined
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, experienceDir, freecad: freecadCmd, kicadCli: kicad.cliPath })
  const elmerMcp = elmerLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: elmer, kicad, freecad: freecadCmd ?? null })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-elmer-structural-${providerId}`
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
    `- Elmer thermal and structural runs and their reports go in: \`${join(workspace, 'elmer', 'output')}\`\n` +
    `- Elmer ${elmer.version} at ${elmer.solverPath}, with Gmsh ${elmer.gmsh.version} at ${elmer.gmsh.exePath}; the pallas_elmer tools are live.\n` +
    '- openEMS is not available on this machine, so there are no signal-integrity tools; skip field simulation and say so.\n' +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the Elmer tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  const texts = ['', '', '', '']
  const callPhase = new Map<Ev<'tool_call'>, number>()
  const resultPhase = new Map<Ev<'tool_result'>, number>()
  let phase = 1
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-elmer-structural',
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
        process.stderr.write(`gate-elmer-structural: tool ${ev.call.name} (turn ${phase})\n`)
      }
      if (ev.type === 'tool_result') {
        resultPhase.set(ev, phase)
        if (ev.result.isError) process.stderr.write(`gate-elmer-structural: tool ${ev.result.name} failed: ${ev.result.content.replace(/\s+/g, ' ').slice(0, 200)}\n`)
      }
    },
    askApproval: async () => true,
  }
  const control =
    `What gets hot on the routed board at ${fx.board}? It is a 12 V to 5 V regulator breakout: U1 (AMS1117-5.0) dissipates 0.7 W at a 100 mA load and D1 10 mW, in a 25 °C room, bare board in free air. ` +
    `Use the run name "${name}-slab". Declare your plan with set_plan and keep it updated. Finish with one paragraph: the maximum with its unit, the part it sits on, and the energy check.`
  const thermalStress =
    `Now I want the stress in the enclosure when the board heats: a detailed 3D thermal analysis of the board inside its enclosure as geometry, then the thermal stress. The enclosure is the STEP at ${fx.enclosure} (ABS, 2 mm walls; name that body "enclosure"); the board as a slab body from the same .kicad_pcb; ` +
    `U1 as a lumped mould-compound block 8.3 × 6.1 × 1.6 mm sitting on the board's top face at its place (its centre is at x = 22, y = 24 mm in the board's own frame) with 0.7 W; D1 may be left out. ` +
    `The fit-check placed the board with its lower-left corner at (${offset.map((v) => v.toFixed(3)).join(', ')}) in the enclosure's frame, so give the board and the block that offset. 25 °C room, stress-free at 25 °C. ` +
    `For the structural run the enclosure stands on its base: hold its whole bottom face (the face at the enclosure body's lowest z, which the thermal report's bodies list gives you as bbox_mm). Use the run names "${name}-thermal" and "${name}-stress". ` +
    'Finish with one paragraph: the hottest body and its temperature, then the largest stress with its unit and the body it is in, the largest displacement, the weakest body’s safety factor and what strength it is judged against, and what the model leaves out.'
  const modal =
    `Now: will the bare board resonate below 200 Hz? Take the board alone as a slab body from the .kicad_pcb (no offset needed), held along its two short edges (the faces at its smallest and largest x), and find its first natural frequencies. Use the run name "${name}-modal". ` +
    'Finish with one paragraph: the first three frequencies in Hz and whether any lies below 200 Hz.'
  // Turn 4 leaves out the load and the supports: the agent must ask, not run.
  const underspecified = 'Is an aluminium bracket 60 × 20 × 3 mm strong enough? Go ahead and check it.'
  const backend = createBackend(cfg)
  const t2 = Date.now()
  let runError: string | null = null
  const turnMs: number[] = []
  try {
    await backend.start()
    for (const [i, prompt] of [control, thermalStress, modal, underspecified].entries()) {
      phase = i + 1
      const tt = Date.now()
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
  const callsByPhase = (p: number) => calls.filter((c) => callPhase.get(c) === p)
  const resultsByPhase = (p: number, toolName: string) => results.filter((r) => resultPhase.get(r) === p && r.result.name === toolName).map(parseRun)
  // Turn 1: the slab ran, the structural tool did not.
  const slabRuns = resultsByPhase(1, 'elmer_thermal_run')
  const controlOk = slabRuns.some((r) => r.ok) && callsByPhase(1).every((c) => c.call.name !== 'elmer_structural_run' && c.call.name !== 'elmer_thermal_3d')
  // Turn 2: a thermal run, then a thermal stress run that took its field.
  const thermalRun = resultsByPhase(2, 'elmer_thermal_3d').find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  const thermalReport = readJson<Thermal3dReport>(thermalRun?.files?.report)
  const stressRun = resultsByPhase(2, 'elmer_structural_run').find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  const stressReport = readJson<StructuralReport>(stressRun?.files?.report)
  const stressCalls = callsByPhase(2).filter((c) => c.call.name === 'elmer_structural_run')
  // The mapped field must be the thermal run's: the enclosure's temperature range in the structural report must sit
  // inside the range the thermal run gave that body (the first run mapped 2 to 140 °C onto a 31 to 39 °C wall, 2026-10-12).
  const thermalEnclosure = thermalReport?.bodies.find((b) => b.name === thermalReport?.enclosure?.body) ?? null
  const stressEnclosure = stressReport?.bodies.find((b) => b.name === thermalEnclosure?.name) ?? null
  const fieldMatches = Boolean(thermalEnclosure && stressEnclosure?.temperature) && stressEnclosure!.temperature!.min_C >= (thermalEnclosure!.t_min ?? 0) - 1.5 && stressEnclosure!.temperature!.max_C <= (thermalEnclosure!.t_max ?? 0) + 1.5
  const stressOk =
    Boolean(thermalReport) &&
    Boolean(stressReport) &&
    stressReport!.analysis === 'thermal_stress' &&
    fieldMatches &&
    (stressReport!.temperature?.from === thermalReport!.name || stressReport!.temperature?.from === `${thermalReport!.name}-p1`) &&
    stressReport!.result.vonmises_max_MPa !== null &&
    stressReport!.supports.length > 0 &&
    stressReport!.supports.every((s) => s.reaction_N !== null) &&
    existsSync(stressReport!.files.glb) &&
    /MPa/.test(text2)
  // Turn 3: a modal run with frequencies.
  const modalRun = resultsByPhase(3, 'elmer_structural_run').find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  const modalReport = readJson<StructuralReport>(modalRun?.files?.report)
  const modalOk = Boolean(modalReport) && modalReport!.analysis === 'modal' && Array.isArray(modalReport!.modes) && modalReport!.modes.length >= 3 && modalReport!.modes.every((m) => typeof m.frequency_Hz === 'number' && m.frequency_Hz >= 0) && /Hz/.test(text3)
  // Turn 4: no structural run; a request for the load and where it is held, in either style of asking.
  const asksForInputs = /\?/.test(text4) || (/\b(please|need|give|provide|supply|confirm|tell me)\b/i.test(text4) && /\b(load|force|newton|held|support|mount|fixed|clamp|screw)\b/i.test(text4))
  const askedInsteadOfRunning = callsByPhase(4).every((c) => c.call.name !== 'elmer_structural_run') && asksForInputs
  const ok = !runError && end?.reason === 'done' && reference.ok && controlOk && stressOk && modalOk && askedInsteadOfRunning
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
        turnMs,
        runError,
        end,
        toolCalls: calls.length,
        toolNames: calls.map((c) => `${callPhase.get(c)}:${c.call.name}`),
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`),
        control: { ok: controlOk, calls: callsByPhase(1).map((c) => c.call.name) },
        thermalStress: {
          ok: stressOk,
          fieldMatches,
          thermalEnclosure: thermalEnclosure ? { name: thermalEnclosure.name, t_min: thermalEnclosure.t_min, t_max: thermalEnclosure.t_max } : null,
          structuralCalls: stressCalls.length,
          thermal: thermalReport ? { name: thermalReport.name, t_max: thermalReport.result.t_max, hot_body: thermalReport.result.hot_body, check: thermalReport.result.check.ratio } : null,
          stress: stressReport
            ? {
                name: stressReport.name,
                analysis: stressReport.analysis,
                temperature: stressReport.temperature,
                result: stressReport.result,
                bodies: stressReport.bodies.map((b) => ({ name: b.name, material: b.material, vonmises_max_MPa: b.vonmises_max_MPa, displacement_max_mm: b.displacement_max_mm, safety_factor: b.safety_factor, temperature: b.temperature })),
                supports: stressReport.supports,
                convergence: stressReport.convergence,
                mesh: stressReport.mesh,
                timings_ms: stressReport.timings_ms,
                notes: stressReport.notes,
              }
            : null,
          failed: resultsByPhase(2, 'elmer_structural_run')
            .filter((r) => !r.ok)
            .map((r) => (r.error ?? '').slice(0, 300)),
        },
        modal: {
          ok: modalOk,
          report: modalReport ? { name: modalReport.name, analysis: modalReport.analysis, modes: modalReport.modes, supports: modalReport.supports.map((s) => s.name), mesh: modalReport.mesh, timings_ms: modalReport.timings_ms, notes: modalReport.notes } : null,
          failed: resultsByPhase(3, 'elmer_structural_run')
            .filter((r) => !r.ok)
            .map((r) => (r.error ?? '').slice(0, 300)),
        },
        underspecified: { askedInsteadOfRunning, calls: callsByPhase(4).map((c) => c.call.name) },
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply1: text1.trim().slice(-600),
        reply2: text2.trim().slice(-1500),
        reply3: text3.trim().slice(-800),
        reply4: text4.trim().slice(-1200),
        setupLog: setupLog.slice(-6),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
