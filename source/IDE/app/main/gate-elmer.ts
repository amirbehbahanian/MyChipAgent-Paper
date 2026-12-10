/**
 * `electron . --gate-elmer <anthropic|openai>`: the phase 4 gate, headless.
 *
 * Starts from whatever the machine has: KiCAD is installed if missing (the
 * backend needs it); Elmer and Gmsh are installed if missing, through the same
 * code the Elmer tab uses. A real board from this repo's trials (the
 * four-channel motor driver, QuadDrive1: two TB6612FNG drivers and an AMS1117
 * regulator on a 104×66 mm two-layer board) is copied into the workspace, and
 * one real prompt, with the shipped system prompt and the KiCAD, plan and
 * Elmer servers, asks for its thermal picture with the power per part stated.
 * The report says which tools ran, where the solve put the hotspot, whether
 * that is the highest-power part, whether the energy balance closed, and
 * whether the report file parses into the rasters the heat map needs.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectElmer, installElmer } from '../../installers/elmer'
import { detectKicad, installKicad } from '../../installers/kicad'
import { preparePython } from '../../installers/kicad-python'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { elmerLaunchRecipe } from '../../mcp-servers/elmer'
import type { ThermalReport } from '../../mcp-servers/elmer/types'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || !existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out, depth + 1)
    else out.push(p)
  }
  return out
}

/** The reference board: the motor-driver trial from this repo, copied into the workspace's elmer/input/. */
function referenceBoard(ideRoot: string, workspace: string): string | null {
  const src = join(ideRoot, '..', 'mcps', 'trials', 'motor-board', 'hardware', 'QuadDrive1.kicad_pcb')
  if (!existsSync(src)) return null
  const dir = join(workspace, 'elmer', 'input')
  mkdirSync(dir, { recursive: true })
  const dst = join(dir, 'QuadDrive1.kicad_pcb')
  copyFileSync(src, dst)
  return dst
}

export async function runGateElmer(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-elmer: ${l}\n`)
  }
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)

  // 1. KiCAD (the backend needs it, and the board reader runs on its Python) and Elmer with Gmsh, each installed here if missing.
  const t0 = Date.now()
  let kicad = await detectKicad()
  const kicadWasMissing = !kicad.found
  if (!kicad.found || kicad.versionProblem) {
    kicad = await installKicad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`kicad ${p.phase}: ${p.message}`) })
  }
  const kpy = await preparePython(kicad, downloadsDir(settings.userData), say)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)
  let elmer = await detectElmer()
  const elmerWasMissing = !elmer.found
  const gmshWasMissing = !elmer.gmsh.found
  if (!elmer.found || !elmer.gmsh.found || elmer.versionProblem) {
    elmer = await installElmer({ downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`elmer ${p.phase}: ${p.message}`) })
  }
  const setupMs = Date.now() - t0

  // 2. The run, with the shipped prompt and three servers, as the window does.
  const board = referenceBoard(ideRoot, settings.workspace)
  if (!board) throw new Error('the reference board mcps/trials/motor-board/hardware/QuadDrive1.kicad_pcb is not in this checkout')
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace })
  const elmerMcp = elmerLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace, install: elmer, kicad })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-elmer-${providerId}`
  const outDir = join(settings.workspace, 'elmer', 'output', name)
  rmSync(outDir, { recursive: true, force: true })
  const base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8')
  const systemPrompt =
    base.trimEnd() +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${settings.workspace}\`\n- KiCAD projects go in: \`${join(settings.workspace, 'kicad', 'output')}\`\n` +
    `- KiCAD ${kicad.version} at ${kicad.cliPath}\n` +
    `- FreeCAD is not available on this machine, so there are no FreeCAD tools; skip mechanical work and say so.\n` +
    `- ngspice is not available on this machine, so there are no simulation tools; skip circuit simulation and say so.\n` +
    `- Elmer thermal runs and their reports go in: \`${join(settings.workspace, 'elmer', 'output')}\`\n` +
    `- Elmer ${elmer.version} at ${elmer.solverPath}, with Gmsh ${elmer.gmsh.version} at ${elmer.gmsh.exePath}; the pallas_elmer tools are live.\n` +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the Elmer tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  let text = ''
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-elmer',
    systemPrompt,
    workspace: settings.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp,
    ideMcp,
    elmerMcp,
    auth,
    approval: 'auto',
    emit: (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') text += ev.text
      if (ev.type === 'tool_call') process.stderr.write(`gate-elmer: tool ${ev.call.name}\n`)
      if (ev.type === 'tool_result' && ev.result.isError) process.stderr.write(`gate-elmer: tool ${ev.result.name} failed: ${ev.result.content.split(/\r?\n/)[0].slice(0, 160)}\n`)
    },
    askApproval: async () => true,
  }
  const prompt =
    `Give me the thermal picture of the routed board at ${board} (a four-channel brushed motor driver: two TB6612FNG drivers U2 and U3, an AMS1117-5.0 regulator U4, an ATmega328P U1, and an SS14 input diode D3). ` +
    `Read the board with elmer_board_geometry first, then run elmer_thermal_run under the run name "${name}" in still room air at 25 °C with these steady dissipations: U2 1.2 W, U3 1.2 W, U4 0.9 W, U1 0.1 W, D3 0.3 W. ` +
    'Declare your plan with set_plan before you start and keep the stages updated. Finish with a one-paragraph summary that gives the maximum temperature with its unit, which part it sits on and on which face, the temperature under each powered part, what the energy-balance check said, and which file holds the report.'
  const backend = createBackend(cfg)
  const t1 = Date.now()
  let runError: string | null = null
  try {
    await backend.start()
    await backend.send(prompt)
  } catch (err) {
    runError = err instanceof Error ? err.message : String(err)
  } finally {
    await backend.close()
  }
  const runMs = Date.now() - t1

  // 3. What came out.
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const ends = events.filter((e): e is Ev<'run_end'> => e.type === 'run_end')
  const end = ends.find((e) => e.reason !== 'done') ?? ends[ends.length - 1]
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const plan = calls.find((c) => c.call.name === 'set_plan')
  const stages = calls.filter((c) => c.call.name === 'set_stage').map((c) => `${String(c.call.input.id)}:${String(c.call.input.status)}`)
  const elmerCalls = calls.filter((c) => c.call.name.startsWith('elmer_')).length
  const geometryCalled = calls.some((c) => c.call.name === 'elmer_board_geometry')
  interface RunOut {
    ok?: boolean
    files?: { report?: string; report_rel?: string }
    result?: ThermalReport['result']
    power?: ThermalReport['power']
    error?: string
  }
  const runs: RunOut[] = results
    .filter((r) => r.result.name === 'elmer_thermal_run')
    .map((r) => {
      try {
        return JSON.parse(r.result.content) as RunOut
      } catch {
        return { ok: false, error: r.result.content.slice(0, 160) }
      }
    })
  const good = runs.find((r) => r.ok && r.files?.report)
  // The report on disk must parse into what the heat map needs.
  let report: ThermalReport | null = null
  let reportError: string | null = null
  if (good?.files?.report && existsSync(good.files.report)) {
    try {
      report = JSON.parse(readFileSync(good.files.report, 'utf8')) as ThermalReport
      if (!report.rasters?.top?.values?.length || !report.rasters?.bottom?.values?.length) reportError = 'the report has no rasters'
    } catch (err) {
      reportError = err instanceof Error ? err.message : String(err)
    }
  } else if (good) reportError = 'the run named a report that is not on disk'
  // The physics gate: the hotspot sits on a 1.2 W driver (U2 or U3), the board is warmer than the room by a plausible amount, the balance closes.
  const hotOnDriver = report ? report.result.hot_component === 'U2' || report.result.hot_component === 'U3' : false
  const rise = report ? report.result.t_max - report.environment.external_C : 0
  const plausible = report ? rise > 20 && rise < 150 : false
  const balance = report ? report.result.check.ratio > 0.97 && report.result.check.ratio < 1.03 : false
  const poweredParts = report ? report.components.filter((c) => c.watts > 0).map((c) => `${c.ref} ${c.watts} W: ${c.t_max} °C`) : []
  const files = walk(outDir).map((f) => f.slice(settings.workspace.length + 1))
  const ok = !runError && end?.reason === 'done' && Boolean(plan) && geometryCalled && elmerCalls >= 2 && Boolean(good) && report !== null && !reportError && hotOnDriver && plausible && balance && /°C|degC|deg C/.test(text)
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        kicadWasMissing,
        elmerWasMissing,
        gmshWasMissing,
        elmer: { version: elmer.version, solverPath: elmer.solverPath, gmsh: elmer.gmsh },
        setupMs,
        runMs,
        runError,
        end,
        toolCalls: calls.length,
        elmerCalls,
        geometryCalled,
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`),
        planDeclared: Boolean(plan),
        stages,
        thermal: report
          ? {
              t_max: report.result.t_max,
              hot_component: report.result.hot_component,
              hot_side: report.result.hot_side,
              hot_xy: [report.result.hot_x, report.result.hot_y],
              rise_K: Number(rise.toFixed(1)),
              check: report.result.check,
              mesh: report.mesh,
              timings_ms: report.timings_ms,
              power: report.power,
              poweredParts,
              hotOnDriver,
              plausible,
              balance,
              notes: report.notes,
            }
          : null,
        reportError,
        files: files.slice(0, 40),
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply: text.trim().slice(-900),
        setupLog: setupLog.slice(-8),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
