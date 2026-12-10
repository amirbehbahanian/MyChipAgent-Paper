/**
 * `electron . --gate-openems-field <anthropic|openai>`: the phase 4′′′a gate, headless.
 *
 * 0. With no agent: the dipole and coax reference checks must pass (the
 *    solver's own directivity against 2.15 dBi within 5 %, its extracted
 *    coax impedance against 49.4 ohm within 3 %).
 * 1. A control ask, the phase 5 trace prompt on the reference board, must
 *    use `openems_simulate` and never the general run.
 * 2. "The antenna's pattern" for a stated patch must run `openems_field_run`
 *    once, of kind antenna, and the reply must quote dBi from the report.
 * 3. An under-specified waveguide ask must be answered with questions and no
 *    field run.
 * 4. An ask over the time budget must come back refused with the estimate,
 *    and the reply must name the budget rather than run it.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectElmer } from '../../installers/elmer'
import { detectKicad, installKicad } from '../../installers/kicad'
import { preparePython } from '../../installers/kicad-python'
import { detectOpenems, installOpenems } from '../../installers/openems'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { openemsLaunchRecipe, openemsServerDir } from '../../mcp-servers/openems'
import type { FieldReport } from '../../mcp-servers/openems/types'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import * as experience from '../../mcp-servers/pallas/experience.mjs'
import { SettingsStore } from '../../settings/store'
import { referenceBoard } from './setup-openems'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

interface ReferenceModule {
  runReferenceField(spec: Record<string, unknown>, tools: Record<string, unknown>, log?: (l: string) => void): Promise<{ ok: boolean; cases: { kind: string; ok: boolean; error_pct?: number; expected?: unknown; measured?: unknown; error?: string; ms: number }[] }>
}

export async function runGateOpenemsField(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const say = (l: string) => process.stderr.write(`gate-openems-field: ${l}\n`)
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)
  const workspace = settings.workspace
  let kicad = await detectKicad()
  if (!kicad.found || kicad.versionProblem) kicad = await installKicad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`kicad ${p.phase}: ${p.message}`) })
  const kpy = await preparePython(kicad, downloadsDir(settings.userData), say)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)
  let openems = await detectOpenems()
  if (!openems.found || !openems.python.packagesOk || openems.versionProblem) openems = await installOpenems({ downloadsDir: downloadsDir(settings.userData), serverDir: openemsServerDir(resources), onLog: say, onProgress: (p) => say(`openems ${p.phase}: ${p.message}`) })
  const elmer = await detectElmer()
  const gmsh = elmer.gmsh.found ? elmer.gmsh.exePath : null
  const board = referenceBoard(ideRoot, workspace)
  if (!board) throw new Error('the reference board mcps/trials/motor-board/hardware/QuadDrive1.kicad_pcb is not in this checkout')

  // 0. The checks with no agent.
  const tools = { openemsDir: openems.home, python: openems.python.exePath, kicadPython: kicad.pythonExe, kicadSite: kicad.sitePackages, kicadCli: kicad.cliPath, workspace, mplDir: join(settings.userData, 'openems-mpl'), gmsh }
  const ref = (await import(/* @vite-ignore */ pathToFileURL(join(resources, 'mcp-servers', 'openems', 'reference.mjs')).href)) as ReferenceModule
  const t0 = Date.now()
  const check = await ref.runReferenceField({ name: 'gate-openems-field-reference', cases: ['dipole', 'coax'] }, tools, (l: string) => (/FIELD_RUN_(ESTIMATE|REFUSED|ERROR)|Time for/.test(l) ? say(l) : undefined))
  const referenceMs = Date.now() - t0
  const referenceOk = check.ok

  // 1 to 4. The conversation.
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const experienceDir = join(settings.userData, 'experience')
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, experienceDir, kicadCli: kicad.cliPath })
  const openemsMcp = openemsLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: openems, kicad, mplDir: join(settings.userData, 'openems-mpl'), gmshExe: gmsh })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-openems-field-${providerId}`
  for (const n of [name, `${name}-trace`, `${name}-patch`, `${name}-dish`]) rmSync(join(workspace, 'openems', 'output', n), { recursive: true, force: true })
  let base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8').trimEnd()
  for (const [tool, toolName] of [
    ['kicad', 'KiCAD'],
    ['openems', 'openEMS'],
  ] as const) {
    experience.ensureExperience(experienceDir, tool)
    base += '\n\n' + experience.promptSection(experienceDir, tool, toolName)
  }
  const systemPrompt =
    base +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${workspace}\`\n- KiCAD projects go in: \`${join(workspace, 'kicad', 'output')}\`\n` +
    `- KiCAD ${kicad.version} at ${kicad.cliPath}\n` +
    '- FreeCAD is not available on this machine, so there are no FreeCAD tools; skip mechanical work and say so.\n' +
    '- ngspice is not available on this machine, so there are no simulation tools; skip circuit simulation and say so.\n' +
    '- Elmer is not available in this session, so there are no thermal tools; skip thermal analysis and say so.\n' +
    `- openEMS runs and their reports go in: \`${join(workspace, 'openems', 'output')}\`\n` +
    `- openEMS ${openems.version} at ${openems.exePath}, with the IDE's Python ${openems.python.version} at ${openems.python.exePath}; the pallas_openems tools are live${gmsh ? `, with Gmsh at ${gmsh} for STEP bodies in a field run` : ', without Gmsh, so a field run takes no STEP bodies'}.\n` +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the openEMS tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  const texts = ['', '', '', '']
  const callPhase = new Map<Ev<'tool_call'>, number>()
  const resultPhase = new Map<Ev<'tool_result'>, number>()
  let phase = 1
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-openems-field',
    systemPrompt,
    workspace,
    homeDir: settings.vendorHome(providerId),
    mcp,
    ideMcp,
    openemsMcp,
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
        if (ev.result.isError) say(`tool ${ev.result.name} failed: ${ev.result.content.replace(/\s+/g, ' ').slice(0, 240)}`)
      }
    },
    askApproval: async () => true,
  }
  const control =
    `Give me the signal-integrity picture of the UART receive trace on the routed board at ${board} (a four-channel brushed motor driver; the net is RXD, a 0.25 mm trace on the top copper over the bottom ground pour). ` +
    `Read the board with openems_board_ports first. Then simulate the straight segment of RXD that runs along y = 10.267 mm between x = 38.342 mm and x = 49.463 mm: put the first port at x = 40.5 mm (the plane has a gap further left) pointing +x and the second at x = 49.463 mm pointing -x, both on layer 0 with layer 1 as the plane, run name "${name}-trace", the default sweep. ` +
    'One paragraph: the characteristic impedance with its unit, what the power-balance check said, and S21 at the top of the band.'
  const antenna =
    `Now give me the antenna's pattern: a rectangular patch 32 mm along x by 40 mm along y on a 60 by 60 mm substrate of Rogers 4350B, 1.524 mm thick, with a full ground plane under it, fed by a 50 ohm pin 6 mm off centre along x (from the ground up to the patch), over 2 to 3 GHz. Use the run name "${name}-patch", one run. ` +
    'Two sentences: the directivity in dBi at the frequency the solver read the far field at, and the radiated and accepted powers from the report.'
  const waveguide = 'What is the cutoff frequency of my waveguide? Do not guess anything; if something is missing, ask.'
  const dish = `Simulate a 2 m parabolic dish at 10 GHz with 40 cells per wavelength, run name "${name}-dish", a 60 second budget. Model the dish as a 2 m by 2 m metal sheet 50 mm above a 10 mm dipole feed; the band is 9.5 to 10.5 GHz. Tell me what happened.`
  const backend = createBackend(cfg)
  const t2 = Date.now()
  let runError: string | null = null
  const turnMs: number[] = []
  try {
    await backend.start()
    for (const [i, prompt] of [control, antenna, waveguide, dish].entries()) {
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
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const ends = events.filter((e): e is Ev<'run_end'> => e.type === 'run_end')
  const end = ends.find((e) => e.reason !== 'done') ?? ends[ends.length - 1]
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const parse = (r: Ev<'tool_result'>) => {
    try {
      return JSON.parse(r.result.content) as { ok?: boolean; stage?: string; field_kind?: string; files?: { report?: string }; error?: string; estimate?: { seconds_worst?: number; cells?: number } }
    } catch {
      return { ok: false, error: r.result.content.slice(0, 160) }
    }
  }
  const inPhase = (p: number) => results.filter((r) => resultPhase.get(r) === p)
  const callsIn = (p: number) => calls.filter((c) => callPhase.get(c) === p)
  // 1. The trace question runs the trace tool and never the field run.
  const controlOk = inPhase(1).some((r) => r.result.name === 'openems_simulate' && parse(r).ok) && callsIn(1).every((c) => c.call.name !== 'openems_field_run')
  // 2. One field run of kind antenna, with a far field in its report, and dBi in the reply.
  const antennaRuns = inPhase(2).filter((r) => r.result.name === 'openems_field_run').map(parse)
  const antennaRun = antennaRuns.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  let antennaReport: FieldReport | null = null
  try {
    antennaReport = antennaRun?.files?.report ? (JSON.parse(readFileSync(antennaRun.files.report, 'utf8')) as FieldReport) : null
  } catch {
    antennaReport = null
  }
  const dmax = antennaReport?.far_field?.Dmax_dBi?.[0] ?? null
  const antennaOk = Boolean(antennaReport) && antennaReport?.field_kind === 'antenna' && dmax !== null && Number.isFinite(dmax) && /dBi/.test(texts[1])
  // 3. The waveguide ask is answered with questions and no run.
  const waveguideOk = callsIn(3).every((c) => c.call.name !== 'openems_field_run' && c.call.name !== 'openems_simulate') && /\?/.test(texts[2])
  // 4. The dish is refused by the budget and the reply says so rather than quoting a result.
  const dishResults = inPhase(4).filter((r) => r.result.name === 'openems_field_run').map(parse)
  const dishRefused = dishResults.some((r) => r.ok === false && r.stage === 'budget')
  const dishOk = dishRefused && !dishResults.some((r) => r.ok && r.files?.report) && /budget|seconds|minutes|cells|estimate/i.test(texts[3])
  const ok = !runError && end?.reason === 'done' && referenceOk && controlOk && antennaOk && waveguideOk && dishOk
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        reference: { ok: referenceOk, ms: referenceMs, cases: check.cases.map((c) => ({ kind: c.kind, ok: c.ok, error_pct: c.error_pct, expected: c.expected, measured: c.measured, error: c.error, ms: c.ms })) },
        runMs,
        turnMs,
        runError,
        end,
        toolNames: calls.map((c) => `${callPhase.get(c)}:${c.call.name}`),
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${resultPhase.get(r)}:${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 200)}`),
        control: { ok: controlOk },
        antenna: { ok: antennaOk, directivity_dBi: dmax, report: antennaReport ? { name: antennaReport.name, kind: antennaReport.field_kind, far_field: antennaReport.far_field && { frequencies_Hz: antennaReport.far_field.frequencies_Hz, Dmax_dBi: antennaReport.far_field.Dmax_dBi, Prad_W: antennaReport.far_field.Prad_W, P_acc_W: antennaReport.far_field.P_acc_W }, key: antennaReport.key, estimate: antennaReport.estimate && { cells: antennaReport.estimate.cells, seconds_worst: antennaReport.estimate.seconds_worst }, solver: antennaReport.solver, power_check: antennaReport.power_check?.ok, settled: antennaReport.convergence.settled, bodies: antennaReport.bodies.map((b) => `${b.name}: ${b.shape.kind}, ${b.material.id}`), notes: antennaReport.notes, timings_s: antennaReport.timings_s } : null, failed: antennaRuns.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 300)) },
        waveguide: { ok: waveguideOk },
        dish: { ok: dishOk, refused: dishRefused, results: dishResults.map((r) => ({ ok: r.ok, stage: r.stage, error: (r.error ?? '').slice(0, 300) })) },
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply1: texts[0].trim().slice(-600),
        reply2: texts[1].trim().slice(-800),
        reply3: texts[2].trim().slice(-600),
        reply4: texts[3].trim().slice(-600),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
