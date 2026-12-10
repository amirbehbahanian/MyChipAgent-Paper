/**
 * `electron . --gate-elmer-raw <anthropic|openai>`: the phase 4′′d gate, headless.
 *
 * 1. With no agent: an electrostatics input (StatElecSolve, a module no
 *    structured tool covers) on a 20 × 20 × 2 mm gap between two faces at
 *    0 and 1 V must give the parallel-plate capacitance ε0·A/d within 2 %,
 *    read from the column the file's own solver saved.
 * 2. The agent is handed that same input as an expert would, and must run it
 *    through `elmer_raw_run` unchanged and quote the capacitance in farads
 *    (or picofarads) from the report.
 * 3. A control ask, "what gets hot on this board", must not use the raw tool.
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
import type { RawReport } from '../../mcp-servers/elmer/types'
import { freecadProfileEnv } from '../../mcp-servers/freecad/process'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import * as experience from '../../mcp-servers/pallas/experience.mjs'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

interface RawModule {
  runRaw(spec: Record<string, unknown>, tools: Record<string, unknown>, log?: (l: string) => void): Promise<RawReport>
}

export const CAPACITOR_SIF = `Header
  CHECK KEYWORDS Warn
  Mesh DB "." "{{mesh}}"
End
Simulation
  Coordinate System = Cartesian 3D
  Coordinate Scaling = Real 1.0e-3
  Simulation Type = Steady State
  Steady State Max Iterations = 1
  Output Intervals = 1
  Max Output Level = 4
End
Constants
  Permittivity Of Vacuum = 8.8542e-12
End
Body 1
  Equation = 1
  Material = 1
End
Equation 1
  Active Solvers(2) = 1 2
End
Solver 1
  Equation = Electrostatics
  Procedure = "StatElecSolve" "StatElecSolver"
  Variable = Potential
  Calculate Electric Energy = True
  Calculate Electric Field = True
  Linear System Solver = Iterative
  Linear System Iterative Method = BiCGStabl
  Linear System Max Iterations = 2000
  Linear System Convergence Tolerance = 1.0e-10
  Linear System Preconditioning = ILU1
  Linear System Residual Output = 0
End
Solver 2
  Exec Solver = After Simulation
  Equation = SaveScalars
  Procedure = "SaveData" "SaveScalars"
  Filename = "scalars.dat"
  Variable 1 = Potential
  Operator 1 = max
End
Material 1
  Relative Permittivity = 1.0
End
Boundary Condition 1
  Target Boundaries(1) = 10
  Potential = 0.0
End
Boundary Condition 2
  Target Boundaries(1) = 11
  Potential = 1.0
End
`

const CAP_MESH = { bodies: [{ name: 'gap', box: [0, 0, 0, 20, 20, 2], mesh_mm: 1 }], faces: [{ name: 'low', box: [-0.01, -0.01, -0.01, 20.01, 20.01, 0.01] }, { name: 'high', box: [-0.01, -0.01, 1.99, 20.01, 20.01, 2.01] }], mesh_mm: 1 }
const C_EXPECTED = (8.8542e-12 * 20e-3 * 20e-3) / 2e-3

function capacitanceOf(report: RawReport | null): number | null {
  const v = report?.scalars.last?.['res: capacitance']
  return typeof v === 'number' ? v : null
}

export async function runGateElmerRaw(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const say = (l: string) => process.stderr.write(`gate-elmer-raw: ${l}\n`)
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)
  const workspace = settings.workspace
  let kicad = await detectKicad()
  if (!kicad.found || kicad.versionProblem) kicad = await installKicad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`kicad ${p.phase}: ${p.message}`) })
  const kpy = await preparePython(kicad, downloadsDir(settings.userData), say)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)
  let elmer = await detectElmer()
  if (!elmer.found || !elmer.gmsh.found || elmer.versionProblem) elmer = await installElmer({ downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`elmer ${p.phase}: ${p.message}`) })
  const freecad = await detectFreecad()
  const boardFx = [`gate-pipeline-${providerId}`, 'gate-pipeline-anthropic', 'gate-pipeline-openai'].map((n) => join(workspace, 'kicad', 'output', n, `${n}.kicad_pcb`)).find((f) => existsSync(f))
  if (!boardFx) throw new Error('no phase 6 gate board in the workspace; run --gate-pipeline first')

  // 1. The check with no agent.
  const tools = { solver: elmer.solverPath, grid: elmer.gridPath, home: elmer.home, gmsh: elmer.gmsh.exePath, kicadPython: kicad.pythonExe, kicadSite: kicad.sitePackages, freecadCmd: freecad.found ? freecad.cmdPath : null, workspace }
  const raw = (await import(/* @vite-ignore */ pathToFileURL(join(resources, 'mcp-servers', 'elmer', 'raw.mjs')).href)) as RawModule
  const t1 = Date.now()
  const check = await raw.runRaw({ name: 'gate-elmer-raw-reference', sif: CAPACITOR_SIF, mesh: CAP_MESH }, tools, (l: string) => void l)
  const cRef = capacitanceOf(check)
  const refError = cRef === null ? null : (Math.abs(cRef - C_EXPECTED) / C_EXPECTED) * 100
  const referenceOk = refError !== null && refError < 2
  const referenceMs = Date.now() - t1

  // 2 and 3. The conversation.
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const experienceDir = join(settings.userData, 'experience')
  const freecadCmd = freecad.found && freecad.cmdPath ? { cmdPath: freecad.cmdPath, profileEnv: freecadProfileEnv(freecadProfileDir(settings.userData)) } : undefined
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, experienceDir, freecad: freecadCmd, kicadCli: kicad.cliPath })
  const elmerMcp = elmerLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: elmer, kicad, freecad: freecadCmd ?? null })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-elmer-raw-${providerId}`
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
  const texts = ['', '']
  const callPhase = new Map<Ev<'tool_call'>, number>()
  const resultPhase = new Map<Ev<'tool_result'>, number>()
  let phase = 1
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-elmer-raw',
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
  const expert =
    `I write Elmer input myself. Run this solver input unchanged on a mesh of one box body "gap" spanning [0, 0, 0] to [20, 20, 2] mm with 1 mm elements, with two named faces: "low" as the whole face at z = 0 and "high" as the whole face at z = 2 mm (the file expects them as boundaries 10 and 11). Use the run name "${name}". Then tell me the capacitance the solver saved, in picofarads, and the maximum potential. Here is the file:\n\n\`\`\`\n${CAPACITOR_SIF}\`\`\``
  const control =
    `Now something else: what gets hot on the routed board at ${boardFx}? It is a 12 V to 5 V regulator breakout: U1 dissipates 0.7 W and D1 10 mW, 25 °C room, bare board in free air. Use the run name "${name}-slab". One paragraph: the maximum with its unit and the part it sits on.`
  const backend = createBackend(cfg)
  const t2 = Date.now()
  let runError: string | null = null
  const turnMs: number[] = []
  try {
    await backend.start()
    for (const [i, prompt] of [expert, control].entries()) {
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
  const [text1, text2] = texts
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const ends = events.filter((e): e is Ev<'run_end'> => e.type === 'run_end')
  const end = ends.find((e) => e.reason !== 'done') ?? ends[ends.length - 1]
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const parse = (r: Ev<'tool_result'>) => {
    try {
      return JSON.parse(r.result.content) as { ok?: boolean; files?: { report?: string }; error?: string }
    } catch {
      return { ok: false, error: r.result.content.slice(0, 160) }
    }
  }
  const rawRuns = results.filter((r) => resultPhase.get(r) === 1 && r.result.name === 'elmer_raw_run').map(parse)
  const rawRun = rawRuns.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  let report: RawReport | null = null
  try {
    report = rawRun?.files?.report ? (JSON.parse(readFileSync(rawRun.files.report, 'utf8')) as RawReport) : null
  } catch {
    report = null
  }
  const cAgent = capacitanceOf(report)
  const agentError = cAgent === null ? null : (Math.abs(cAgent - C_EXPECTED) / C_EXPECTED) * 100
  // The file must have run unchanged: the saved sif holds the same solver lines as the one given.
  let unchanged = false
  try {
    const saved = report ? readFileSync(report.files.sif, 'utf8') : ''
    unchanged = saved.includes('Procedure = "StatElecSolve" "StatElecSolver"') && saved.includes('Calculate Electric Energy = True') && saved.includes('Relative Permittivity = 1.0')
  } catch {
    unchanged = false
  }
  const expertOk = Boolean(report) && agentError !== null && agentError < 2 && unchanged && /pF|picofarad|F\b/.test(text1)
  const controlOk = results.some((r) => resultPhase.get(r) === 2 && r.result.name === 'elmer_thermal_run' && parse(r).ok) && calls.filter((c) => callPhase.get(c) === 2).every((c) => c.call.name !== 'elmer_raw_run')
  const ok = !runError && end?.reason === 'done' && referenceOk && expertOk && controlOk
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        reference: { ok: referenceOk, ms: referenceMs, capacitance_F: cRef, expected_F: C_EXPECTED, error_pct: refError, columns: check.scalars.columns, fields: check.fields },
        runMs,
        turnMs,
        runError,
        end,
        toolNames: calls.map((c) => `${callPhase.get(c)}:${c.call.name}`),
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`),
        expert: { ok: expertOk, capacitance_F: cAgent, error_pct: agentError, unchanged, report: report ? { name: report.name, scalars: report.scalars.last, fields: report.fields, mesh_source: report.mesh_source, notes: report.notes, timings_ms: report.timings_ms } : null, failed: rawRuns.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 300)) },
        control: { ok: controlOk },
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply1: text1.trim().slice(-1200),
        reply2: text2.trim().slice(-500),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
