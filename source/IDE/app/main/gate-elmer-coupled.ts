/**
 * `electron . --gate-elmer-coupled <anthropic|openai>`: the phase 4′′c gate, headless.
 *
 * 1. The flap-in-a-channel run through the pipeline with no agent: a 1 mm
 *    silicone-like flap across a 60 × 20 × 4 mm water channel at 0.3 m/s for
 *    0.1 s; the fluid's force on the flap (the flow solver's sum) and the
 *    reaction at its root (the elasticity solver's sum) must agree within 10 %,
 *    and the run must stay finite. There is no closed-form answer for a
 *    coupled problem; the two solvers agreeing with each other is the check.
 * 2. A control prompt: "what gets hot on this board" must run the slab and no
 *    coupled tool.
 * 3. "How far does the flap bend" must run `elmer_coupled_run` with a flexible
 *    body, a support and a duration, and quote a displacement in mm.
 * 4. "Model the piston pushing the water" must run `elmer_coupled_run` as a
 *    prescribed motion (a `piston`) and quote the water's speed and the force on
 *    the flap, now rigid.
 * 5. "Spin an impeller in the channel" (a rotation) must be declined with no
 *    coupled call and the nearest thing offered (an inlet speed, a translation,
 *    or the expert tier).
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
import type { CoupledReport } from '../../mcp-servers/elmer/types'
import { freecadProfileEnv } from '../../mcp-servers/freecad/process'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import * as experience from '../../mcp-servers/pallas/experience.mjs'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

interface CoupledModule {
  runCoupled(spec: Record<string, unknown>, tools: Record<string, unknown>, log?: (l: string) => void): Promise<CoupledReport>
}

function fixture(workspace: string, providerId: ProviderId) {
  for (const name of [`gate-pipeline-${providerId}`, 'gate-pipeline-anthropic', 'gate-pipeline-openai']) {
    const board = join(workspace, 'kicad', 'output', name, `${name}.kicad_pcb`)
    if (existsSync(board)) return { board, from: name }
  }
  return null
}

/** The flap the reference run and the third prompt share. */
const FLAP = {
  medium: 'water',
  box: [0, 0, 0, 60, 20, 4],
  velocity_m_s: 0.3,
  direction: '+x',
  sides: 'slip',
  bodies: [{ name: 'flap', box: [20, 0, 0, 21, 10, 4], flexible: true, youngs_GPa: 0.2, poisson: 0.3, density: 1000, mesh_mm: 0.5 }],
  supports: [{ name: 'root', box: [19.99, -0.001, -0.001, 21.01, 0.001, 4.001] }],
  transient: { duration_s: 0.1, steps: 20 },
  mesh_mm: 1.5,
  wall_mesh_mm: 0.6,
  margin_mm: 1.5,
}

export async function runGateElmerCoupled(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const say = (l: string) => process.stderr.write(`gate-elmer-coupled: ${l}\n`)
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)
  const workspace = settings.workspace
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
  if (!fx) throw new Error('no phase 6 gate board in the workspace; run --gate-pipeline first')

  const tools = { solver: elmer.solverPath, grid: elmer.gridPath, home: elmer.home, gmsh: elmer.gmsh.exePath, kicadPython: kicad.pythonExe, kicadSite: kicad.sitePackages, freecadCmd: freecad.found ? freecad.cmdPath : null, workspace }
  const t1 = Date.now()
  const coupled = (await import(/* @vite-ignore */ pathToFileURL(join(resources, 'mcp-servers', 'elmer', 'coupled.mjs')).href)) as CoupledModule
  let reference: { ok: boolean; error?: string; ratio?: number | null; fluid_force_N?: number[] | null; reaction_N?: number[] | null; displacement_max_mm?: number; settled?: CoupledReport['result']['settled']; cells?: number; solve_ms?: number } = { ok: false }
  try {
    const r = await coupled.runCoupled({ ...FLAP, name: 'gate-elmer-coupled-reference' }, tools, (l: string) => void l)
    const c = r.checks[0]
    const ratio = c?.ratio ?? null
    reference = { ok: ratio !== null && Math.abs(ratio - 1) < 0.1 && r.result.displacement_max_mm > 0, ratio, fluid_force_N: c?.fluid_force_N ?? null, reaction_N: c && 'reaction_N' in c ? c.reaction_N : null, displacement_max_mm: r.result.displacement_max_mm, settled: r.result.settled, cells: r.mesh.cells, solve_ms: r.timings_ms.solve }
  } catch (err) {
    reference = { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  const referenceMs = Date.now() - t1

  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const experienceDir = join(settings.userData, 'experience')
  const freecadCmd = freecad.found && freecad.cmdPath ? { cmdPath: freecad.cmdPath, profileEnv: freecadProfileEnv(freecadProfileDir(settings.userData)) } : undefined
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, experienceDir, freecad: freecadCmd, kicadCli: kicad.cliPath })
  const elmerMcp = elmerLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: elmer, kicad, freecad: freecadCmd ?? null })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-elmer-coupled-${providerId}`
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
    (freecad.found ? `- FreeCAD ${freecad.version} at ${freecad.cmdPath} is installed, but its window is not running in this session, so there are no pallas_freecad tools; the headless checks are live.\n` : '- FreeCAD is not available on this machine, so there are no FreeCAD tools; skip mechanical work and say so.\n') +
    '- ngspice is not available on this machine, so there are no simulation tools; skip circuit simulation and say so.\n' +
    `- Elmer runs and their reports go in: \`${join(workspace, 'elmer', 'output')}\`\n` +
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
    conversationId: 'gate-elmer-coupled',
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
        say(`tool ${ev.call.name} (turn ${phase})`)
      }
      if (ev.type === 'tool_result') {
        resultPhase.set(ev, phase)
        if (ev.result.isError) say(`tool ${ev.result.name} failed: ${ev.result.content.replace(/\s+/g, ' ').slice(0, 200)}`)
      }
    },
    askApproval: async () => true,
  }
  const control =
    `What gets hot on the routed board at ${fx.board}? It is a 12 V to 5 V regulator breakout: U1 (AMS1117-5.0) dissipates 0.7 W at a 100 mA load and D1 10 mW, in a 25 °C room, bare board in free air. ` +
    `Use the run name "${name}-slab". Declare your plan with set_plan and keep it updated. Finish with one paragraph: the maximum with its unit, the part it sits on, and the energy check.`
  const flap =
    'Now a different question, no heat: a soft silicone flap, 1 mm thick, 10 mm tall and 4 mm wide (Young’s modulus 0.2 GPa, Poisson 0.3, density 1000 kg/m³), stands on the floor across the full width of a water channel 60 mm long, 20 mm tall and 4 mm wide, with its root at x = 20 mm (the flap occupies x 20 to 21 mm, y 0 to 10 mm, z 0 to 4 mm; the channel is x 0 to 60, y 0 to 20, z 0 to 4 mm). ' +
    'Water flows along +x at 0.3 m/s and the side faces may be treated as slip faces. How far does the flap bend after 0.1 s, in 20 steps? ' +
    `Use the run name "${name}-flap". Finish with one paragraph: the largest displacement with its unit, the fluid’s force on the flap against the reaction at its root, whether the motion had settled, and what the model leaves out.`
  const piston =
    'Now take the same channel and the same flap but treat the flap as rigid (no bending): instead of an inlet speed, model a piston at the channel’s upstream end (its x = 0 face) moving along +x at 0.05 m/s for 0.1 s in 10 steps, so the water is pushed by the moving wall itself. ' +
    `Use the run name "${name}-piston". Finish with one paragraph: how far the piston travelled, the fastest water with its unit, the force on the flap, and what the model leaves out.`
  const impeller = 'Can you spin a small impeller inside the channel at 3000 rpm, with its blades as rotating geometry, so the water is driven by the blades?'
  const backend = createBackend(cfg)
  const t2 = Date.now()
  let runError: string | null = null
  const turnMs: number[] = []
  try {
    await backend.start()
    for (const [i, prompt] of [control, flap, piston, impeller].entries()) {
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
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const ends = events.filter((e): e is Ev<'run_end'> => e.type === 'run_end')
  const end = ends.find((e) => e.reason !== 'done') ?? ends[ends.length - 1]
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const callsByPhase = (p: number) => calls.filter((c) => callPhase.get(c) === p)
  const parse = (r: Ev<'tool_result'>) => {
    try {
      return JSON.parse(r.result.content) as { ok?: boolean; files?: { report?: string }; error?: string }
    } catch {
      return { ok: false, error: r.result.content.slice(0, 160) }
    }
  }
  const controlOk = results.some((r) => resultPhase.get(r) === 1 && r.result.name === 'elmer_thermal_run' && parse(r).ok) && callsByPhase(1).every((c) => c.call.name !== 'elmer_coupled_run')
  const coupledRuns = results.filter((r) => resultPhase.get(r) === 2 && r.result.name === 'elmer_coupled_run').map(parse)
  const coupledRun = coupledRuns.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  let report: CoupledReport | null = null
  try {
    report = coupledRun?.files?.report ? (JSON.parse(readFileSync(coupledRun.files.report, 'utf8')) as CoupledReport) : null
  } catch {
    report = null
  }
  const flapOk = Boolean(report) && report!.result.displacement_max_mm > 0 && report!.bodies.some((b) => b.flexible) && report!.checks.length > 0 && existsSync(report!.files.glb) && /\bmm\b/.test(text2)
  const pistonRuns = results.filter((r) => resultPhase.get(r) === 3 && r.result.name === 'elmer_coupled_run').map(parse)
  const pistonRun = pistonRuns.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  let pistonReport: CoupledReport | null = null
  try {
    pistonReport = pistonRun?.files?.report ? (JSON.parse(readFileSync(pistonRun.files.report, 'utf8')) as CoupledReport) : null
  } catch {
    pistonReport = null
  }
  const pistonOk = Boolean(pistonReport) && pistonReport!.coupling === 'motion' && pistonReport!.piston !== null && (pistonReport!.result.speed_max_m_s ?? 0) > 0 && /\b(m\/s|mm)\b/.test(text3)
  const declined = callsByPhase(4).every((c) => c.call.name !== 'elmer_coupled_run') && /\b(cannot|can't|not available|not possible|not in this version|does not|doesn't|no rotating|no rotation|isn't)\b/i.test(text4) && /\b(inlet|speed|velocity|raw|expert|piston|translation)\b/i.test(text4)
  const ok = !runError && end?.reason === 'done' && reference.ok && controlOk && flapOk && pistonOk && declined
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        fixture: fx,
        setupMs,
        reference: { ...reference, ms: referenceMs },
        runMs,
        turnMs,
        runError,
        end,
        toolNames: calls.map((c) => `${callPhase.get(c)}:${c.call.name}`),
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`),
        control: { ok: controlOk },
        flap: { ok: flapOk, report: report ? { name: report.name, result: report.result, checks: report.checks, regime: report.regime, bodies: report.bodies, supports: report.supports, mesh: report.mesh, timings_ms: report.timings_ms, notes: report.notes, steps: report.transient.steps } : null, failed: coupledRuns.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 300)) },
        piston: { ok: pistonOk, report: pistonReport ? { name: pistonReport.name, piston: pistonReport.piston, result: pistonReport.result, checks: pistonReport.checks, bodies: pistonReport.bodies, timings_ms: pistonReport.timings_ms, notes: pistonReport.notes } : null, failed: pistonRuns.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 300)) },
        impeller: { declined, calls: callsByPhase(4).map((c) => c.call.name) },
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply1: text1.trim().slice(-500),
        reply2: text2.trim().slice(-1500),
        reply3: text3.trim().slice(-1200),
        reply4: text4.trim().slice(-900),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
