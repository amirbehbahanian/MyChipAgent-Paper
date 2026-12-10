/**
 * `electron . --gate-ngspice <anthropic|openai>`: the phase 3 gate, headless.
 *
 * Starts from whatever the machine has: KiCAD is installed if missing (the
 * backend needs it); ngspice is installed if missing, through the same code
 * the ngspice tab uses. Then one real prompt, with the shipped system prompt
 * and the KiCAD, plan and ngspice servers, asks for a small filter: a
 * netlist, a transient run and an AC run, the -3 dB bandwidth and the 10 to
 * 90 percent rise time. The report says which tools ran, what the
 * measurements returned, and whether both raw files parse into plots with the
 * vectors the waveform view needs.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectKicad, installKicad } from '../../installers/kicad'
import { preparePython } from '../../installers/kicad-python'
import { detectNgspice, installNgspice } from '../../installers/ngspice'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { ngspiceLaunchRecipe } from '../../mcp-servers/ngspice'
import * as ngraw from '../../mcp-servers/ngspice/raw.mjs'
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

/** The newest phase 1 schematic in the workspace, so the second prompt works on a real board's schematic. */
function newestSchematic(workspace: string): string | null {
  const root = join(workspace, 'kicad', 'output')
  const found = walk(root).filter((f) => f.toLowerCase().endsWith('.kicad_sch') && !/\.mcp-backups/.test(f))
  found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  // The phase 1 gate boards are the 555 blinker; prefer one of those when present.
  return found.find((f) => /gate-fresh/.test(f)) ?? found[0] ?? null
}

export async function runGateNgspice(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-ngspice: ${l}\n`)
  }
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)

  // 1. KiCAD (the backend needs it) and ngspice, each installed here if missing.
  const t0 = Date.now()
  let kicad = await detectKicad()
  const kicadWasMissing = !kicad.found
  if (!kicad.found || kicad.versionProblem) {
    kicad = await installKicad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`kicad ${p.phase}: ${p.message}`) })
  }
  const kpy = await preparePython(kicad, downloadsDir(settings.userData), say)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)
  let ngspice = await detectNgspice()
  const ngspiceWasMissing = !ngspice.found
  if (!ngspice.found || ngspice.versionProblem) {
    ngspice = await installNgspice({ downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`ngspice ${p.phase}: ${p.message}`) })
  }
  const setupMs = Date.now() - t0

  // 2. The run, with the shipped prompt and three servers, as the window does.
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace })
  const ngspiceMcp = ngspiceLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace, install: ngspice, kicadCli: kicad.cliPath })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-ngspice-${providerId}`
  const outDir = join(settings.workspace, 'ngspice', 'output', name)
  rmSync(outDir, { recursive: true, force: true })
  const base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8')
  const systemPrompt =
    base.trimEnd() +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${settings.workspace}\`\n- KiCAD projects go in: \`${join(settings.workspace, 'kicad', 'output')}\`\n` +
    `- KiCAD ${kicad.version} at ${kicad.cliPath}\n` +
    `- FreeCAD is not available on this machine, so there are no FreeCAD tools; skip mechanical work and say so.\n` +
    `- ngspice runs and raw files go in: \`${join(settings.workspace, 'ngspice', 'output')}\`\n` +
    `- ngspice release ${ngspice.version} at ${ngspice.exePath}; the pallas_ngspice tools are live.\n` +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the ngspice tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  let text = ''
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-ngspice',
    systemPrompt,
    workspace: settings.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp,
    ideMcp,
    ngspiceMcp,
    auth,
    approval: 'auto',
    emit: (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') text += ev.text
      if (ev.type === 'tool_call') process.stderr.write(`gate-ngspice: tool ${ev.call.name}\n`)
      if (ev.type === 'tool_result' && ev.result.isError) process.stderr.write(`gate-ngspice: tool ${ev.result.name} failed: ${ev.result.content.split(/\r?\n/)[0].slice(0, 160)}\n`)
    },
    askApproval: async () => true,
  }
  const prompt =
    `Simulate a second-order passive RC low-pass filter in ngspice: two 1 kΩ resistors and two 100 nF capacitors in cascade, driven by a 1 V step at 1 µs (rise 10 ns) for the transient and a 1 V AC source for the frequency response. ` +
    `Write the netlist with ngspice_write_netlist under the run name "${name}". ` +
    `Run a transient analysis of 5 ms and an AC sweep from 1 Hz to 1 MHz (20 points per decade) in one ngspice_run, and ask it for the 10 to 90 percent rise time of the output and the -3 dB bandwidth of the output. ` +
    'Declare your plan with set_plan before you start and keep the stages updated. Finish with a one-paragraph summary that quotes both measurements with units and says which raw files hold the waveforms.'
  // Phase 3 prime: the second prompt simulates a phase 1 schematic from its export, with no model written by hand.
  const blinker = newestSchematic(settings.workspace)
  const prompt2 = blinker
    ? `Now simulate the KiCAD schematic at ${blinker} (a 555 LED blinker) from its netlist: export it with ngspice_netlist_from_schematic under the run name "${name}-blinker", read the substitutions and needs it reports, and run a 6 second transient with a measurement of the blink frequency of the 555 output (the /OUT net) and the peak LED anode voltage. Report the frequency in Hz, which parts ran on generic models, and what the 555's astable formula predicts for the schematic's parts.`
    : null
  const backend = createBackend(cfg)
  const t1 = Date.now()
  let runError: string | null = null
  let run2Ms = 0
  try {
    await backend.start()
    await backend.send(prompt)
    if (prompt2) {
      const t2 = Date.now()
      await backend.send(prompt2)
      run2Ms = Date.now() - t2
    }
  } catch (err) {
    runError = err instanceof Error ? err.message : String(err)
  } finally {
    await backend.close()
  }
  const runMs = Date.now() - t1 - run2Ms

  // 3. What came out.
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const ends = events.filter((e): e is Ev<'run_end'> => e.type === 'run_end')
  // Every turn must end cleanly; the last one stands for the run.
  const end = ends.find((e) => e.reason !== 'done') ?? ends[ends.length - 1]
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const plan = calls.find((c) => c.call.name === 'set_plan')
  const stages = calls.filter((c) => c.call.name === 'set_stage').map((c) => `${String(c.call.input.id)}:${String(c.call.input.status)}`)
  const ngspiceCalls = calls.filter((c) => c.call.name.startsWith('ngspice_')).length
  interface RunResult {
    ok?: boolean
    analyses?: { type: string; raw: string; points: number; vectors: string[] }[]
    measurements?: { name: string; kind: string; value: number | null; unit: string | null; how: string }[]
    ngspice_measurements?: { name: string; value: number }[]
    problems?: string[]
  }
  const runs: RunResult[] = results
    .filter((r) => r.result.name === 'ngspice_run')
    .map((r) => {
      try {
        return JSON.parse(r.result.content) as RunResult
      } catch {
        return { ok: false, problems: [r.result.content.slice(0, 160)] }
      }
    })
  const analyses = runs.flatMap((r) => r.analyses ?? [])
  const tranRaw = analyses.find((a) => a.type === 'tran')?.raw ?? null
  const acRaw = analyses.find((a) => a.type === 'ac')?.raw ?? null
  const parsed = (file: string | null) => {
    if (!file || !existsSync(file)) return null
    try {
      const plots = ngraw.parseRaw(readFileSync(file))
      const view = ngraw.waveformData(plots)
      return { kind: plots[0].kind, points: plots[0].points, vectors: view.plots[0].vectors.map((v) => v.name), displayPoints: view.plots[0].scale.values.length, complex: plots[0].complex }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }
  const tran = parsed(tranRaw)
  const ac = parsed(acRaw)
  const measurements = runs.flatMap((r) => r.measurements ?? [])
  const numbered = measurements.filter((m) => typeof m.value === 'number' && Number.isFinite(m.value))
  const files = walk(outDir).map((f) => f.slice(settings.workspace.length + 1))

  // Phase 3 prime: the schematic export, its substitutions, and the blink frequency it produced.
  interface ExportResult {
    ok?: boolean
    substitutions?: { ref: string; model: string; source: string }[]
    removed?: { ref: string }[]
    needs?: string[]
  }
  const exports: ExportResult[] = results
    .filter((r) => r.result.name === 'ngspice_netlist_from_schematic')
    .map((r) => {
      try {
        return JSON.parse(r.result.content) as ExportResult
      } catch {
        return { ok: false, needs: [r.result.content.slice(0, 160)] }
      }
    })
  const blinkerRuns = runs.filter((r) => r.analyses?.some((a) => /blinker/.test(a.raw)))
  const blink = blinkerRuns.flatMap((r) => r.measurements ?? []).find((m) => m.kind === 'frequency' && typeof m.value === 'number')
  const blinkHz = blink ? blink.value : null
  // 1.44 / ((R1 + 2 R2) C) for the phase 1 blinker's 10 k, 100 k and 6.8 µF is 1.008 Hz.
  const blinkOk = blinkHz !== null && blinkHz !== undefined && blinkHz > 0.8 && blinkHz < 1.25
  const primeOk = !prompt2 || (exports.some((e) => (e.substitutions?.length ?? 0) > 0) && blinkerRuns.some((r) => r.ok) && blinkOk)
  const ok =
    !runError &&
    end?.reason === 'done' &&
    Boolean(plan) &&
    ngspiceCalls > 0 &&
    runs.some((r) => r.ok) &&
    tran !== null && !('error' in tran) && tran.kind === 'tran' && tran.points > 10 &&
    ac !== null && !('error' in ac) && ac.kind === 'ac' && ac.complex && ac.points > 10 &&
    numbered.length > 0 &&
    primeOk
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        kicadWasMissing,
        ngspiceWasMissing,
        ngspice: { version: ngspice.version, exePath: ngspice.exePath },
        setupMs,
        runMs,
        run2Ms,
        runError,
        end,
        prime: { schematic: blinker, exports: exports.map((e) => ({ ok: e.ok, substitutions: e.substitutions?.map((s) => `${s.ref}: ${s.model} (${s.source})`), removed: e.removed?.map((r) => r.ref), needs: e.needs })), blinkHz, blinkOk, primeOk },
        toolCalls: calls.length,
        ngspiceCalls,
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 120)}`),
        planDeclared: Boolean(plan),
        stages,
        runs: runs.map((r) => ({ ok: r.ok, analyses: r.analyses?.map((a) => `${a.type}: ${a.points} points, ${a.vectors.length} vectors`), problems: r.problems })),
        measurements: measurements.map((m) => ({ name: m.name, value: m.value, unit: m.unit, how: m.how })),
        ngspiceMeasurements: runs.flatMap((r) => r.ngspice_measurements ?? []),
        waveforms: { tran, ac },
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
