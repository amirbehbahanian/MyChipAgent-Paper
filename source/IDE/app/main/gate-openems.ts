/**
 * `electron . --gate-openems <anthropic|openai>`: the phase 5 gate, headless.
 *
 * Starts from whatever the machine has: KiCAD is installed if missing (the
 * backend needs it); openEMS, the IDE's Python and its packages are installed
 * if missing, through the same code the openEMS tab uses. A real board from
 * this repo's trials (the four-channel motor driver, QuadDrive1) is copied
 * into the workspace, and one real prompt, with the shipped system prompt and
 * the KiCAD, plan and openEMS servers, asks for the signal-integrity picture
 * of one trace, naming the net and the two points. The report says which
 * tools ran, whether the power balance closed, how far the characteristic
 * impedance sits from the closed-form value, and whether the report file
 * parses into the curves the plots need.
 */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectKicad, installKicad } from '../../installers/kicad'
import { preparePython } from '../../installers/kicad-python'
import { detectOpenems, installOpenems } from '../../installers/openems'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { openemsLaunchRecipe, openemsServerDir } from '../../mcp-servers/openems'
import type { SparamReport } from '../../mcp-servers/openems/types'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import { SettingsStore } from '../../settings/store'
import { referenceBoard } from './setup-openems'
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

export async function runGateOpenems(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-openems: ${l}\n`)
  }
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)

  // 1. KiCAD (the backend needs it, and the board side runs on its Python) and openEMS with the IDE's Python, each installed here if missing.
  const t0 = Date.now()
  let kicad = await detectKicad()
  const kicadWasMissing = !kicad.found
  if (!kicad.found || kicad.versionProblem) {
    kicad = await installKicad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`kicad ${p.phase}: ${p.message}`) })
  }
  const kpy = await preparePython(kicad, downloadsDir(settings.userData), say)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)
  let openems = await detectOpenems()
  const openemsWasMissing = !openems.found
  const pythonWasMissing = !openems.python.packagesOk
  if (!openems.found || !openems.python.packagesOk || openems.versionProblem) {
    openems = await installOpenems({ downloadsDir: downloadsDir(settings.userData), serverDir: openemsServerDir(resources), onLog: say, onProgress: (p) => say(`openems ${p.phase}: ${p.message}`) })
  }
  const setupMs = Date.now() - t0

  // 2. The run, with the shipped prompt and three servers, as the window does.
  const board = referenceBoard(ideRoot, settings.workspace)
  if (!board) throw new Error('the reference board mcps/trials/motor-board/hardware/QuadDrive1.kicad_pcb is not in this checkout')
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace })
  const openemsMcp = openemsLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace, install: openems, kicad, mplDir: join(settings.userData, 'openems-mpl') })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-openems-${providerId}`
  const outDir = join(settings.workspace, 'openems', 'output', name)
  rmSync(outDir, { recursive: true, force: true })
  const base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8')
  const systemPrompt =
    base.trimEnd() +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${settings.workspace}\`\n- KiCAD projects go in: \`${join(settings.workspace, 'kicad', 'output')}\`\n` +
    `- KiCAD ${kicad.version} at ${kicad.cliPath}\n` +
    `- FreeCAD is not available on this machine, so there are no FreeCAD tools; skip mechanical work and say so.\n` +
    `- ngspice is not available on this machine, so there are no simulation tools; skip circuit simulation and say so.\n` +
    `- Elmer is not available on this machine, so there are no thermal tools; skip thermal analysis and say so.\n` +
    `- openEMS runs and their reports go in: \`${join(settings.workspace, 'openems', 'output')}\`\n` +
    `- openEMS ${openems.version} at ${openems.exePath}, with the IDE's Python ${openems.python.version} at ${openems.python.exePath}; the pallas_openems tools are live.\n` +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the openEMS tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  let text = ''
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-openems',
    systemPrompt,
    workspace: settings.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp,
    ideMcp,
    openemsMcp,
    auth,
    approval: 'auto',
    emit: (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') text += ev.text
      if (ev.type === 'tool_call') process.stderr.write(`gate-openems: tool ${ev.call.name}\n`)
      if (ev.type === 'tool_result' && ev.result.isError) process.stderr.write(`gate-openems: tool ${ev.result.name} failed: ${ev.result.content.split(/\r?\n/)[0].slice(0, 160)}\n`)
    },
    askApproval: async () => true,
  }
  const prompt =
    `Give me the signal-integrity picture of the UART receive trace on the routed board at ${board} (a four-channel brushed motor driver; the net is RXD, a 0.25 mm trace on the top copper over the bottom ground pour). ` +
    `Read the board with openems_board_ports first. Then simulate the straight segment of RXD that runs along y = 10.267 mm between x = 38.342 mm and x = 49.463 mm: put the first port at x = 40.5 mm (the plane has a gap further left) pointing +x and the second at x = 49.463 mm pointing -x, both on layer 0 with layer 1 as the plane, run name "${name}", the default sweep. ` +
    'Declare your plan with set_plan before you start and keep the stages updated. Finish with a one-paragraph summary that gives the characteristic impedance with its unit and how far it sits from the textbook microstrip value, what the power-balance check said, S21 at the top of the band, and which file holds the report.'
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
  const openemsCalls = calls.filter((c) => c.call.name.startsWith('openems_')).length
  const portsCalled = calls.some((c) => c.call.name === 'openems_board_ports')
  interface RunOut {
    ok?: boolean
    files?: { report?: string; report_rel?: string }
    line?: SparamReport['line']
    power_check?: SparamReport['power_check']
    error?: string
  }
  const runs: RunOut[] = results
    .filter((r) => r.result.name === 'openems_simulate')
    .map((r) => {
      try {
        return JSON.parse(r.result.content) as RunOut
      } catch {
        return { ok: false, error: r.result.content.slice(0, 160) }
      }
    })
  const good = runs.find((r) => r.ok !== false && r.files?.report)
  let report: SparamReport | null = null
  let reportError: string | null = null
  if (good?.files?.report && existsSync(good.files.report)) {
    try {
      report = JSON.parse(readFileSync(good.files.report, 'utf8')) as SparamReport
      if (!report.s?.S11?.mag_dB?.length || !report.frequencies_Hz?.length) reportError = 'the report has no curves'
    } catch (err) {
      reportError = err instanceof Error ? err.message : String(err)
    }
  } else if (good) reportError = 'the run named a report that is not on disk'
  // The physics gate: the power balance closes, the characteristic impedance is within 15 % of the closed-form value, the solve settled.
  const z0 = report?.line?.z0_ohm?.median
  const pct = report?.line?.z0_vs_reference_pct
  const balance = Boolean(report?.power_check?.ok)
  const nearTextbook = pct !== undefined && Math.abs(pct) <= 15
  const settled = Boolean(report?.convergence?.settled)
  const files = walk(outDir).map((f) => f.slice(settings.workspace.length + 1))
  const ok = !runError && end?.reason === 'done' && Boolean(plan) && portsCalled && openemsCalls >= 2 && Boolean(good) && report !== null && !reportError && balance && nearTextbook && settled && /Ω|ohm/i.test(text)
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        kicadWasMissing,
        openemsWasMissing,
        pythonWasMissing,
        openems: { version: openems.version, exePath: openems.exePath, python: openems.python },
        setupMs,
        runMs,
        runError,
        end,
        toolCalls: calls.length,
        openemsCalls,
        portsCalled,
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`),
        planDeclared: Boolean(plan),
        stages,
        signal: report
          ? {
              z0_ohm: z0,
              textbook_ohm: report.line?.microstrip_reference?.z0_ohm,
              z0_vs_reference_pct: pct,
              eps_eff: report.line?.eps_eff?.median,
              power_check: report.power_check ? { ok: report.power_check.ok, worst: report.power_check.worst_power_sum } : null,
              convergence: report.convergence,
              solver: report.solver,
              key: report.key,
              port_checks: report.slice?.port_checks,
              timings_s: report.timings_s,
              balance,
              nearTextbook,
              settled,
              notes: report.notes,
            }
          : null,
        reportError,
        files: files.filter((f) => !/\/ems\/(simulation|geometry)\//.test(f.replace(/\\/g, '/'))).slice(0, 40),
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
