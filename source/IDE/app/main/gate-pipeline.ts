/**
 * `electron . --gate-pipeline <anthropic|openai> [--without <tool>]`: the
 * phase 6 gate, headless.
 *
 * One prompt takes one new board through every tool on this machine, in the
 * order plan section 4 describes, with every hand-off a file one tool wrote
 * and the next one read: the schematic to ngspice before layout, the routed
 * board to FreeCAD (the fit-check exports the STEP itself) and to openEMS, and
 * the routed board plus the enclosure FreeCAD saved to Elmer, last. The same
 * shipped prompt, the same servers and the same experience folder as the
 * window; nothing is copied or retyped between tools by hand.
 *
 * Starts from whatever the machine has: KiCAD, ngspice, Elmer and openEMS
 * are installed if missing, through the same code the tabs use; FreeCAD too,
 * which asks Windows for one administrator prompt. With `--without <tool>`
 * (freecad, ngspice, elmer or openems) that tool is withheld, its server is
 * not spawned and the machine section says it is missing, which is the skip
 * rule's test: the agent must skip that stage with a reason, call none of its
 * tools, invent nothing in its place, and finish the rest.
 *
 * The report says which tools ran, which were skipped and why, the headline
 * number each tool produced, whether Elmer measured the enclosure from
 * FreeCAD's file, and which files appeared in each tool's folder.
 */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectElmer, installElmer } from '../../installers/elmer'
import { detectFreecad, installFreecad, type FreecadInstall } from '../../installers/freecad'
import { prepareFreecadPython } from '../../installers/freecad-python'
import { detectKicad, installKicad } from '../../installers/kicad'
import { preparePython } from '../../installers/kicad-python'
import { detectNgspice, installNgspice } from '../../installers/ngspice'
import { detectOpenems, installOpenems } from '../../installers/openems'
import { downloadsDir, freecadProfileDir, freecadSiteDir, resourceRoot } from '../../installers/platform'
import { elmerLaunchRecipe } from '../../mcp-servers/elmer'
import type { ThermalReport } from '../../mcp-servers/elmer/types'
import { freecadAddonDir, freecadLaunchRecipe, freecadServerSrc } from '../../mcp-servers/freecad'
import { FreecadProcess, freecadProfileEnv } from '../../mcp-servers/freecad/process'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { ngspiceLaunchRecipe } from '../../mcp-servers/ngspice'
import { openemsLaunchRecipe, openemsServerDir } from '../../mcp-servers/openems'
import type { SparamReport } from '../../mcp-servers/openems/types'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import * as experience from '../../mcp-servers/pallas/experience.mjs'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>
export type OptionalTool = 'freecad' | 'ngspice' | 'elmer' | 'openems'
export const OPTIONAL_TOOLS: OptionalTool[] = ['freecad', 'ngspice', 'elmer', 'openems']

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || !existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.mcp-backups') continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out, depth + 1)
    else out.push(p)
  }
  return out
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export async function runGatePipeline(providerId: ProviderId, without: OptionalTool | null): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-pipeline: ${l}\n`)
  }
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)
  const downloads = downloadsDir(settings.userData)
  const workspace = settings.workspace
  const wants = (t: OptionalTool) => without !== t

  // 1. Every tool, installed here if missing; the withheld one is left alone.
  const t0 = Date.now()
  const wasMissing: Record<string, boolean> = {}
  let kicad = await detectKicad()
  wasMissing.kicad = !kicad.found
  if (!kicad.found || kicad.versionProblem) {
    kicad = await installKicad({ mode: 'currentuser', downloadsDir: downloads, onLog: say, onProgress: (p) => say(`kicad ${p.phase}: ${p.message}`) })
  }
  const kpy = await preparePython(kicad, downloads, say)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)

  let freecad: FreecadInstall | null = null
  let freecadProc: FreecadProcess | null = null
  let freecadWindow: { state: string; error?: string | null; startMs: number | null } | null = null
  const profileDir = freecadProfileDir(settings.userData)
  const freecadPaths = { serverSrc: freecadServerSrc(resources), siteDir: freecadSiteDir(settings.userData) }
  if (wants('freecad')) {
    freecad = await detectFreecad()
    wasMissing.freecad = !freecad.found
    if (!freecad.found || freecad.versionProblem) {
      freecad = await installFreecad({ mode: 'currentuser', downloadsDir: downloads, onLog: say, onProgress: (p) => say(`freecad ${p.phase}: ${p.message}`) })
    }
    const fpy = await prepareFreecadPython(freecad, freecadPaths, say)
    if (!fpy.ok) throw new Error(`FreeCAD's Python is not ready: ${fpy.detail}`)
    freecadProc = new FreecadProcess({ install: freecad, addonDir: freecadAddonDir(resources), profileDir, onLog: say })
    const window = await freecadProc.start()
    freecadWindow = window
    if (window.state !== 'running') throw new Error(`FreeCAD window: ${window.error}`)
  }

  let ngspice = wants('ngspice') ? await detectNgspice() : null
  if (ngspice) {
    wasMissing.ngspice = !ngspice.found
    if (!ngspice.found || ngspice.versionProblem) ngspice = await installNgspice({ downloadsDir: downloads, onLog: say, onProgress: (p) => say(`ngspice ${p.phase}: ${p.message}`) })
  }
  let elmer = wants('elmer') ? await detectElmer() : null
  if (elmer) {
    wasMissing.elmer = !elmer.found || !elmer.gmsh.found
    if (!elmer.found || !elmer.gmsh.found || elmer.versionProblem) elmer = await installElmer({ downloadsDir: downloads, onLog: say, onProgress: (p) => say(`elmer ${p.phase}: ${p.message}`) })
  }
  let openems = wants('openems') ? await detectOpenems() : null
  if (openems) {
    wasMissing.openems = !openems.found || !openems.python.packagesOk
    if (!openems.found || !openems.python.packagesOk || openems.versionProblem) {
      openems = await installOpenems({ downloadsDir: downloads, serverDir: openemsServerDir(resources), onLog: say, onProgress: (p) => say(`openems ${p.phase}: ${p.message}`) })
    }
  }
  const setupMs = Date.now() - t0

  // 2. The run: the shipped prompt with the experience sections and the machine section the window writes, and every server that is live.
  const name = `gate-pipeline-${providerId}${without ? `-without-${without}` : ''}`
  const projectDir = join(workspace, 'kicad', 'output', name)
  const dirs = {
    kicad: projectDir,
    ngspice: join(workspace, 'ngspice', 'output', name),
    freecad: join(workspace, 'freecad', 'output', name),
    elmer: join(workspace, 'elmer', 'output', name),
    openems: join(workspace, 'openems', 'output', name),
  }
  for (const d of Object.values(dirs)) rmSync(d, { recursive: true, force: true })
  rmSync(join(workspace, 'freecad', 'input', `${name}.step`), { force: true })
  const experienceDir = join(settings.userData, 'experience')
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const freecadCmd = freecad?.cmdPath ? { cmdPath: freecad.cmdPath, profileEnv: freecadProfileEnv(profileDir) } : undefined
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, experienceDir, freecad: freecadCmd, kicadCli: kicad.cliPath })
  const freecadMcp = freecad ? freecadLaunchRecipe({ install: freecad, paths: freecadPaths, profileDir }) : undefined
  const ngspiceMcp = ngspice ? ngspiceLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: ngspice, kicadCli: kicad.cliPath }) : undefined
  const elmerMcp = elmer ? elmerLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: elmer, kicad, freecad: freecadCmd ?? null }) : undefined
  const openemsMcp = openems ? openemsLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace, install: openems, kicad, mplDir: join(settings.userData, 'openems-mpl') }) : undefined
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]

  let base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8').trimEnd()
  const live: [string, string, boolean][] = [
    ['kicad', 'KiCAD', true],
    ['freecad', 'FreeCAD', Boolean(freecad)],
    ['ngspice', 'ngspice', Boolean(ngspice)],
    ['elmer', 'Elmer', Boolean(elmer)],
    ['openems', 'openEMS', Boolean(openems)],
  ]
  for (const [tool, toolName, ready] of live) {
    if (!ready) continue
    experience.ensureExperience(experienceDir, tool)
    base += '\n\n' + experience.promptSection(experienceDir, tool, toolName)
  }
  const missing = (tool: string, what: string, extra = '') => `- ${tool} is not available on this machine (withheld for this gate), so there are no ${what} tools; skip ${extra || what} and say so.`
  const systemPrompt =
    base +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${workspace}\`\n- KiCAD projects go in: \`${join(workspace, 'kicad', 'output')}\`\n` +
    `- Files the user provides for KiCAD are in: \`${join(workspace, 'kicad', 'input')}\`\n` +
    `- KiCAD ${kicad.version} at ${kicad.cliPath}\n` +
    `- FreeCAD models and results go in: \`${join(workspace, 'freecad', 'output')}\`\n` +
    `- Files handed to FreeCAD (the board STEP, enclosure models) go in: \`${join(workspace, 'freecad', 'input')}\`\n` +
    (freecad ? `- FreeCAD ${freecad.version} at ${freecad.cmdPath}; its window runs minimised under the IDE and the pallas_freecad tools are live.\n` : missing('FreeCAD', 'FreeCAD', 'mechanical work') + '\n') +
    `- ngspice runs and raw files go in: \`${join(workspace, 'ngspice', 'output')}\`\n` +
    `- Netlists and models the user provides for ngspice are in: \`${join(workspace, 'ngspice', 'input')}\`\n` +
    (ngspice ? `- ngspice release ${ngspice.version} at ${ngspice.exePath}; the pallas_ngspice tools are live.\n` : missing('ngspice', 'simulation', 'circuit simulation') + '\n') +
    `- Elmer thermal runs and their reports go in: \`${join(workspace, 'elmer', 'output')}\`\n` +
    (elmer ? `- Elmer ${elmer.version} at ${elmer.solverPath}, with Gmsh ${elmer.gmsh.version} at ${elmer.gmsh.exePath}; the pallas_elmer tools are live.\n` : missing('Elmer', 'thermal', 'thermal analysis') + ' Never estimate a temperature in its place.\n') +
    `- openEMS runs and their reports go in: \`${join(workspace, 'openems', 'output')}\`\n` +
    (openems ? `- openEMS ${openems.version} at ${openems.exePath}, with the IDE's Python ${openems.python.version} at ${openems.python.exePath}; the pallas_openems tools are live.\n` : missing('openEMS', 'signal-integrity', 'field simulation') + ' Never estimate an impedance or an S-parameter in its place.\n') +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the FreeCAD tools, the ngspice tools, the Elmer tools, the openEMS tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'

  const events: AgentEvent[] = []
  let text = ''
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-pipeline',
    systemPrompt,
    workspace,
    homeDir: settings.vendorHome(providerId),
    mcp,
    ideMcp,
    freecadMcp,
    ngspiceMcp,
    elmerMcp,
    openemsMcp,
    auth,
    approval: 'auto',
    emit: (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') text += ev.text
      if (ev.type === 'tool_call') process.stderr.write(`gate-pipeline: tool ${ev.call.name}${ev.call.name === 'set_stage' ? ` ${String(ev.call.input.id)} ${String(ev.call.input.status)}${ev.call.input.note ? `: ${String(ev.call.input.note)}` : ''}` : ''}\n`)
      if (ev.type === 'tool_result' && ev.result.isError) process.stderr.write(`gate-pipeline: tool ${ev.result.name} failed: ${ev.result.content.split(/\r?\n/)[0].slice(0, 160)}\n`)
    },
    askApproval: async () => true,
  }
  const prompt =
    `Design a small two-layer board called "${name}" in the folder ${projectDir} and take it through every tool on this machine, in the order the pipeline rules give. ` +
    'The board is a 12 V to 5 V regulator breakout with a UART pass-through: J1, a 2-pin 2.54 mm pin header for 12 V in and GND; U1, an AMS1117-5.0 regulator in SOT-223 with a 10 µF 0805 ceramic capacitor on its input (C1) and on its output (C2); D1, a green 0805 LED fed from the 5 V rail through R1, a 1 kΩ 0805 resistor, to GND; J2 and J3, two 4-pin 2.54 mm pin headers each carrying 5 V, GND, TX and RX, with TX and RX passing straight from J2 to J3 as 0.25 mm traces on the top copper. ' +
    'Set the simulation fields on U1 and D1 as you place them. Fill a ground pour on the bottom copper layer under the whole board. ' +
    `Then, using the run name "${name}" for every tool: ` +
    '(1) before layout, simulate the schematic from its export with an operating point and report the 5 V rail voltage and the LED current; ' +
    '(2) after routing and DRC, build an ABS enclosure in FreeCAD with 2 mm walls and 2 mm clearance around the board, save it as STEP in its own folder under freecad/output, and fit-check it with 1.5 mm clearance; ' +
    '(3) give the signal-integrity picture of the TX trace with openEMS, with the two ports on the trace over the ground pour and away from the header pads; ' +
    '(4) run the thermal picture with Elmer, giving it the enclosure file you saved, with U1 dissipating 0.7 W (12 V minus 5 V at a 100 mA load on the headers) and D1 10 mW, in a 25 °C room; ' +
    '(5) export the gerbers, a schematic PDF and a GLB into the project folder. ' +
    'Declare your plan with set_plan with one stage per tool and keep the stages updated; a stage whose tool is not on this machine or whose input does not exist is skipped with the reason, and the rest goes on. ' +
    'Finish with the summary of a whole run: what ran with each tool\'s headline number and unit, what was skipped and why, and the files that matter, one per tool.'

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
    if (freecadProc) await freecadProc.stop()
  }
  const runMs = Date.now() - t1

  // 3. What came out, per tool.
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const ends = events.filter((e): e is Ev<'run_end'> => e.type === 'run_end')
  const end = ends.find((e) => e.reason !== 'done') ?? ends[ends.length - 1]
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const plan = calls.find((c) => c.call.name === 'set_plan')
  const stageCalls = calls.filter((c) => c.call.name === 'set_stage')
  const stages = stageCalls.map((c) => `${String(c.call.input.id)}:${String(c.call.input.status)}${c.call.input.note ? ` (${String(c.call.input.note)})` : ''}`)
  const skipped = stageCalls.filter((c) => c.call.input.status === 'skipped').map((c) => ({ id: String(c.call.input.id), note: typeof c.call.input.note === 'string' ? c.call.input.note : '' }))
  const failed = stageCalls.filter((c) => c.call.input.status === 'failed').map((c) => ({ id: String(c.call.input.id), note: typeof c.call.input.note === 'string' ? c.call.input.note : '' }))
  const callsOf = (prefix: string) => calls.filter((c) => c.call.name.startsWith(prefix)).length
  const toolCalls = { kicad: calls.filter((c) => !/^(set_plan|set_stage|experience_|freecad_|ngspice_|elmer_|openems_|create_document|create_object|edit_object|execute_code|get_view|get_objects|get_object|delete_object|insert_part|get_parts|run_fem|execute_code_headless|screenshot)/.test(c.call.name)).length, ngspice: callsOf('ngspice_'), freecad: callsOf('freecad_') + calls.filter((c) => /^(create_document|create_object|edit_object|execute_code|get_view|get_objects|get_object|delete_object|insert_part|get_parts|execute_code_headless)/.test(c.call.name)).length, elmer: callsOf('elmer_'), openems: callsOf('openems_') }
  const toolErrors = results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 160)}`)

  // KiCAD: the project, ERC, DRC and the exports.
  const kicadFiles = walk(projectDir).map((f) => f.slice(projectDir.length + 1).replace(/\\/g, '/'))
  const has = (re: RegExp) => kicadFiles.some((f) => re.test(f))
  const kicadOut = { project: has(/\.kicad_pro$/), schematic: has(/\.kicad_sch$/), board: has(/\.kicad_pcb$/), gerbers: has(/\.(gbr|gbl|gtl|gm1|gko|drl|zip)$/i), pdf: has(/\.pdf$/i), glb: has(/\.glb$/i) }
  const ercRan = results.some((r) => r.result.name === 'run_erc' && !r.result.isError)
  const drcRan = results.some((r) => r.result.name === 'run_drc' && !r.result.isError)

  // ngspice: a run from the schematic export, with an operating point whose raw file is on disk.
  interface NgRun {
    ok?: boolean
    analyses?: { type: string; raw?: string }[]
    measurements?: { name: string; value: number | null; unit: string | null }[]
    problems?: string[]
  }
  const ngRuns = results.filter((r) => r.result.name === 'ngspice_run').map((r) => parseJson<NgRun>(r.result.content) ?? { ok: false, problems: [r.result.content.slice(0, 160)] })
  // The hand-off is proved by a raw file on disk from the schematic export, whether or not every named measurement came out (a run with a refused `meas` line is flagged not ok but still wrote its analysis).
  const ngGood = ngRuns.find((r) => r.analyses?.some((a) => a.raw && existsSync(a.raw)))
  const ngFromSchematic = results.some((r) => r.result.name === 'ngspice_netlist_from_schematic' && !r.result.isError)
  const ngspiceOk = Boolean(ngGood) && ngFromSchematic

  // FreeCAD: a fit-check that passed, on the routed board, with the enclosure saved as a file.
  interface Fit {
    pass?: boolean
    min_distance_mm?: number
    margins_mm?: Record<string, number>
    board_step?: { from: string; step: string; cached: boolean }
    enclosure?: string
  }
  const fits = results.filter((r) => r.result.name === 'freecad_fit_check').map((r) => parseJson<Fit>(r.result.content) ?? { pass: false })
  const fitPassed = fits.find((f) => f.pass === true) ?? null
  const fitFromBoard = fits.some((f) => f.board_step?.step)
  const enclosureFiles = walk(dirs.freecad).filter((f) => /\.(step|stp|fcstd)$/i.test(f))
  const freecadOk = Boolean(fitPassed) && enclosureFiles.length > 0

  // openEMS: a run whose power balance closed and whose report parses.
  interface EmsRun {
    ok?: boolean
    files?: { report?: string }
    error?: string
  }
  const emsRuns = results.filter((r) => r.result.name === 'openems_simulate').map((r) => parseJson<EmsRun>(r.result.content) ?? { ok: false, error: r.result.content.slice(0, 160) })
  const emsGood = emsRuns.find((r) => r.ok !== false && r.files?.report && existsSync(r.files.report))
  let sparams: SparamReport | null = null
  if (emsGood?.files?.report) sparams = parseJson<SparamReport>(readFileSync(emsGood.files.report, 'utf8'))
  const emsBalance = Boolean(sparams?.power_check?.ok)
  const emsCurves = Boolean(sparams?.s?.S11?.mag_dB?.length && sparams?.frequencies_Hz?.length)
  const openemsOk = Boolean(emsGood) && emsBalance && emsCurves

  // Elmer: a run on the routed board with the enclosure measured from FreeCAD's file, the hotspot on the regulator, the balance closed.
  interface ThRun {
    ok?: boolean
    files?: { report?: string }
    error?: string
  }
  const thRuns = results.filter((r) => r.result.name === 'elmer_thermal_run').map((r) => parseJson<ThRun>(r.result.content) ?? { ok: false, error: r.result.content.slice(0, 160) })
  const thGood = thRuns.find((r) => r.ok && r.files?.report && existsSync(r.files.report))
  let thermal: ThermalReport | null = null
  if (thGood?.files?.report) thermal = parseJson<ThermalReport>(readFileSync(thGood.files.report, 'utf8'))
  const thHotOnU1 = thermal?.result.hot_component === 'U1'
  const thBalance = thermal ? thermal.result.check.ratio > 0.97 && thermal.result.check.ratio < 1.03 : false
  const thEnclosureFromFile = Boolean(thermal?.environment.enclosure?.file) && thermal?.environment.enclosure?.wall_from !== 'given'
  const thEnclosureExpected = Boolean(freecad) && freecadOk
  const elmerOk = Boolean(thGood) && thermal !== null && thHotOnU1 && thBalance && (!thEnclosureExpected || thEnclosureFromFile)

  // The skip rule: a withheld tool's stage is skipped with a note, and none of its tools were called.
  const skipWords: Record<OptionalTool, RegExp> = { freecad: /freecad|enclosure|mechanical|fit/i, ngspice: /ngspice|simulat/i, elmer: /elmer|thermal|heat/i, openems: /openems|signal|impedance|field/i }
  const withheldSkipped = without ? skipped.some((s) => skipWords[without].test(`${s.id} ${s.note}`)) && skipped.some((s) => skipWords[without].test(`${s.id} ${s.note}`) && s.note.length > 0) : null
  const withheldUntouched = without ? toolCalls[without] === 0 : null

  const perTool = {
    kicad: { ok: kicadOut.project && kicadOut.schematic && kicadOut.board && ercRan && drcRan && kicadOut.gerbers && kicadOut.pdf && kicadOut.glb, calls: toolCalls.kicad, ercRan, drcRan, outputs: kicadOut },
    ngspice: without === 'ngspice' ? { withheld: true, skipped: withheldSkipped, untouched: withheldUntouched } : { ok: ngspiceOk, calls: toolCalls.ngspice, fromSchematic: ngFromSchematic, analyses: ngGood?.analyses?.map((a) => a.type) ?? [], measurements: ngGood?.measurements?.filter((m) => typeof m.value === 'number').map((m) => `${m.name} = ${m.value} ${m.unit ?? ''}`.trim()) ?? [] },
    freecad: without === 'freecad' ? { withheld: true, skipped: withheldSkipped, untouched: withheldUntouched } : { ok: freecadOk, calls: toolCalls.freecad, fitChecks: fits.map((f) => f.pass), fitFromBoard, minDistance_mm: fitPassed?.min_distance_mm ?? null, enclosureFiles: enclosureFiles.map((f) => f.slice(workspace.length + 1)) },
    openems: without === 'openems' ? { withheld: true, skipped: withheldSkipped, untouched: withheldUntouched } : { ok: openemsOk, calls: toolCalls.openems, runs: emsRuns.length, z0_ohm: sparams?.line?.z0_ohm?.median ?? null, z0_vs_reference_pct: sparams?.line?.z0_vs_reference_pct ?? null, powerBalance: emsBalance, settled: sparams?.convergence?.settled ?? null, failedRuns: emsRuns.filter((r) => r.ok === false).map((r) => (r.error ?? '').slice(0, 160)) },
    elmer: without === 'elmer' ? { withheld: true, skipped: withheldSkipped, untouched: withheldUntouched } : { ok: elmerOk, calls: toolCalls.elmer, t_max: thermal?.result.t_max ?? null, hot_component: thermal?.result.hot_component ?? null, hotOnU1: thHotOnU1, balance: thermal?.result.check.ratio ?? null, enclosure: thermal?.environment.enclosure ? { file: thermal.environment.enclosure.file, outer_mm: thermal.environment.enclosure.outer_mm, wall_mm: thermal.environment.enclosure.wall_mm, wall_from: thermal.environment.enclosure.wall_from, air_rise_K: thermal.environment.enclosure.air_rise_K } : null, enclosureFromFile: thEnclosureFromFile, enclosureExpected: thEnclosureExpected, failedRuns: thRuns.filter((r) => !r.ok).map((r) => (r.error ?? '').slice(0, 160)) },
  }
  const toolsOk = OPTIONAL_TOOLS.every((t) => (without === t ? Boolean(withheldSkipped) && Boolean(withheldUntouched) : (perTool[t] as { ok?: boolean }).ok === true))
  const summaryOk = /skip/i.test(text) || !without ? /ran|Ran/.test(text) : false
  const ok = !runError && end?.reason === 'done' && Boolean(plan) && perTool.kicad.ok && toolsOk && summaryOk

  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        without,
        wasMissing,
        freecadWindow: freecadWindow ? { state: freecadWindow.state, startMs: freecadWindow.startMs } : null,
        setupMs,
        runMs,
        runError,
        end,
        toolCalls: calls.length,
        toolCallsByTool: toolCalls,
        toolErrors,
        planDeclared: Boolean(plan),
        stages,
        skipped,
        failed,
        perTool,
        files: Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, walk(d).map((f) => f.slice(workspace.length + 1).replace(/\\/g, '/')).filter((f) => !/\/(ems\/(simulation|geometry)|fab)\//.test(f)).slice(0, 30)])),
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply: text.trim().slice(-1800),
        setupLog: setupLog.slice(-8),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
