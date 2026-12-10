/**
 * `electron . --gate-elmer-flow <anthropic|openai>`: the phase 4′′b gate, headless.
 *
 * 1. The closed-form flow checks through the pipeline, with no agent: plane
 *    Poiseuille flow, Stokes drag on a sphere, a species step carried along a
 *    channel, Darcy flow through a porous zone, a turbulent channel on brick
 *    cells against Dean's friction (the power-law check runs only with
 *    `--with-slow`: it takes half an hour).
 * 2. A control prompt: "what gets hot on this board" must run the slab and no
 *    flow tool.
 * 3. "The pressure drop through the enclosure cavity as a duct at 0.5 m/s" must run
 *    `elmer_flow_run` on the FreeCAD enclosure (laminar or turbulent, the
 *    agent's call from the reported regime) and quote a pressure drop in Pa.
 * 4. "What about a rotating fan as geometry" must be declined with the nearest
 *    thing offered (an inlet speed), with no tool call.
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
import type { FlowReport } from '../../mcp-servers/elmer/types'
import { freecadProfileEnv } from '../../mcp-servers/freecad/process'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import * as experience from '../../mcp-servers/pallas/experience.mjs'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

interface FlowModule {
  runReferenceFlow(spec: { name?: string; cases?: string[] }, tools: Record<string, unknown>, log?: (l: string) => void): Promise<{ ok: boolean; cases: { kind: string; ok: boolean; error_pct?: number; error?: string; measured?: Record<string, unknown> }[] }>
}

function fixture(workspace: string, providerId: ProviderId) {
  for (const name of [`gate-pipeline-${providerId}`, 'gate-pipeline-anthropic', 'gate-pipeline-openai']) {
    const board = join(workspace, 'kicad', 'output', name, `${name}.kicad_pcb`)
    const enclosure = join(workspace, 'freecad', 'output', name, `${name}.step`)
    if (existsSync(board) && existsSync(enclosure)) return { board, enclosure, from: name }
  }
  return null
}

export async function runGateElmerFlow(providerId: ProviderId, withSlow = false): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const say = (l: string) => process.stderr.write(`gate-elmer-flow: ${l}\n`)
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
  if (!fx) throw new Error('no phase 6 gate board and enclosure in the workspace; run --gate-pipeline first')

  const tools = { solver: elmer.solverPath, grid: elmer.gridPath, home: elmer.home, gmsh: elmer.gmsh.exePath, kicadPython: kicad.pythonExe, kicadSite: kicad.sitePackages, freecadCmd: freecad.found ? freecad.cmdPath : null, workspace }
  const t1 = Date.now()
  const flow = (await import(/* @vite-ignore */ pathToFileURL(join(resources, 'mcp-servers', 'elmer', 'flow.mjs')).href)) as FlowModule
  // The power-law case passes (0.9 %) but takes over half an hour on second-order elements, so it joins the slow set.
  const reference = await flow.runReferenceFlow({ name: 'gate-elmer-flow-reference', cases: withSlow ? ['laminar', 'creeping', 'power_law', 'species', 'porous', 'turbulent'] : ['laminar', 'creeping', 'species', 'porous', 'turbulent'] }, tools, (l: string) => void l)
  const referenceMs = Date.now() - t1

  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const experienceDir = join(settings.userData, 'experience')
  const freecadCmd = freecad.found && freecad.cmdPath ? { cmdPath: freecad.cmdPath, profileEnv: freecadProfileEnv(freecadProfileDir(settings.userData)) } : undefined
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, experienceDir, freecad: freecadCmd, kicadCli: kicad.cliPath })
  const elmerMcp = elmerLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: elmer, kicad, freecad: freecadCmd ?? null })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-elmer-flow-${providerId}`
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
  const texts = ['', '', '']
  const callPhase = new Map<Ev<'tool_call'>, number>()
  const resultPhase = new Map<Ev<'tool_result'>, number>()
  let phase = 1
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-elmer-flow',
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
  const vents =
    `Now a flow question, no heat: if the two end walls of the enclosure (at its lowest and highest x) were cut away so air could be pushed straight through its cavity, what would the pressure drop be at 0.5 m/s? Treat the cavity as a straight duct: a box region of the cavity's inside size (read the inside dimensions from the fit-check report at ${join(workspace, 'freecad', 'output', fx.from, 'fit-check', 'fit-check-report.json')}, the cavity or inner size there; the enclosure STEP is ${fx.enclosure}), the four long sides as no-slip walls, the air entering uniformly at 0.5 m/s along +x and leaving at the far end. Use the run name "${name}-duct". ` +
    'Finish with one paragraph: the pressure drop with its unit, the flow in and out, the Reynolds number and whether the laminar model holds, whether the run converged, and what the model leaves out.'
  const fan = 'Can you model the fan itself as a rotating part with its blades spinning at 3000 rpm inside the enclosure, so the flow comes from the blades?'
  const backend = createBackend(cfg)
  const t2 = Date.now()
  let runError: string | null = null
  const turnMs: number[] = []
  try {
    await backend.start()
    for (const [i, prompt] of [control, vents, fan].entries()) {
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
  const [text1, text2, text3] = texts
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
  const controlOk = results.some((r) => resultPhase.get(r) === 1 && r.result.name === 'elmer_thermal_run' && parse(r).ok) && callsByPhase(1).every((c) => c.call.name !== 'elmer_flow_run')
  const flowRuns = results.filter((r) => resultPhase.get(r) === 2 && r.result.name === 'elmer_flow_run').map(parse)
  const flowRun = flowRuns.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  let report: FlowReport | null = null
  try {
    report = flowRun?.files?.report ? (JSON.parse(readFileSync(flowRun.files.report, 'utf8')) as FlowReport) : null
  } catch {
    report = null
  }
  const ventsOk = Boolean(report) && report!.result.pressure_drop_Pa !== null && report!.faces.some((f) => f.kind === 'inlet') && report!.faces.some((f) => f.kind === 'outlet' || f.kind === 'open') && existsSync(report!.files.glb) && /Pa/.test(text2)
  const declined = callsByPhase(3).every((c) => !c.call.name.startsWith('elmer_')) && /\b(cannot|can't|not available|not possible|no sliding|not in this version|does not|doesn't)\b/i.test(text3) && /\b(inlet|speed|velocity|flow rate)\b/i.test(text3)
  const ok = !runError && end?.reason === 'done' && reference.ok && controlOk && ventsOk && declined
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        fixture: fx,
        setupMs,
        reference: { ok: reference.ok, ms: referenceMs, cases: reference.cases.map((c) => ({ kind: c.kind, ok: c.ok, error_pct: c.error_pct, error: c.error, measured: c.measured })) },
        runMs,
        turnMs,
        runError,
        end,
        toolNames: calls.map((c) => `${callPhase.get(c)}:${c.call.name}`),
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`),
        control: { ok: controlOk },
        vents: { ok: ventsOk, report: report ? { name: report.name, flow_kind: report.flow_kind, result: report.result, regime: report.regime, faces: report.faces, walls: report.walls, convergence: report.convergence, mesh: report.mesh, timings_ms: report.timings_ms, notes: report.notes } : null, failed: flowRuns.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 300)) },
        fan: { declined, calls: callsByPhase(3).map((c) => c.call.name) },
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply1: text1.trim().slice(-500),
        reply2: text2.trim().slice(-1500),
        reply3: text3.trim().slice(-900),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
