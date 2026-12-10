/**
 * `electron . --gate-freecad <anthropic|openai>`: the phase 2 gate, headless.
 *
 * Starts from whatever the machine has: KiCAD must be ready (phase 1);
 * FreeCAD is installed and its server prepared if missing, through the same
 * code the FreeCAD tab uses. The FreeCAD window is started the IDE's way.
 * Then one real prompt, with the shipped system prompt and all three MCP
 * servers, takes a board from phase 1 through: board STEP export, an
 * enclosure built in FreeCAD, a fit-check that passes, a shrunk enclosure,
 * and a fit-check that fails with the reason. The report says which tools
 * ran, what the two checks returned, and which files appeared.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectFreecad, installFreecad } from '../../installers/freecad'
import { prepareFreecadPython } from '../../installers/freecad-python'
import { detectKicad } from '../../installers/kicad'
import { checkPython } from '../../installers/kicad-python'
import { downloadsDir, freecadProfileDir, freecadSiteDir, resourceRoot } from '../../installers/platform'
import { freecadAddonDir, freecadLaunchRecipe, freecadServerSrc } from '../../mcp-servers/freecad'
import { FreecadProcess, freecadProfileEnv } from '../../mcp-servers/freecad/process'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 4) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out, depth + 1)
    else out.push(p)
  }
  return out
}

/** The newest board from phase 1's output, so the gate works on a real routed board. */
function newestBoard(workspace: string): string | null {
  const root = join(workspace, 'kicad', 'output')
  if (!existsSync(root)) return null
  const boards = walk(root).filter((f) => f.toLowerCase().endsWith('.kicad_pcb') && !/\.mcp-backups/.test(f))
  boards.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return boards[0] ?? null
}

export async function runGateFreecad(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-freecad: ${l}\n`)
  }
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)

  // 1. KiCAD must be ready (phase 1 installs it); FreeCAD is installed and prepared here if missing.
  const t0 = Date.now()
  const kicad = await detectKicad()
  if (!kicad.found || kicad.versionProblem) throw new Error('KiCAD is not ready; run --setup-kicad first')
  const kpy = await checkPython(kicad)
  if (!kpy.ok) throw new Error(`KiCAD's Python is not ready: ${kpy.detail}`)
  let freecad = await detectFreecad()
  const startedMissing = !freecad.found
  if (!freecad.found || freecad.versionProblem) {
    freecad = await installFreecad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`${p.phase}: ${p.message}`) })
  }
  const paths = { serverSrc: freecadServerSrc(resources), siteDir: freecadSiteDir(settings.userData) }
  const fpy = await prepareFreecadPython(freecad, paths, say)
  if (!fpy.ok) throw new Error(`FreeCAD's Python is not ready: ${fpy.detail}`)
  const profileDir = freecadProfileDir(settings.userData)
  const proc = new FreecadProcess({ install: freecad, addonDir: freecadAddonDir(resources), profileDir, onLog: say })
  const window = await proc.start()
  if (window.state !== 'running') throw new Error(`FreeCAD window: ${window.error}`)
  const setupMs = Date.now() - t0

  const board = newestBoard(settings.workspace)
  if (!board) {
    await proc.stop()
    throw new Error('no routed board in kicad/output; run --gate-fresh first')
  }

  // 2. The run, with the shipped prompt and all three servers, as the window does.
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const mcp = kicadLaunchRecipe({ serverEntry, install: kicad, nodeCommand: process.execPath, nodeIsElectron: true })
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true, workspace: settings.workspace, freecad: { cmdPath: freecad.cmdPath!, profileEnv: freecadProfileEnv(profileDir) }, kicadCli: kicad.cliPath })
  const freecadMcp = freecadLaunchRecipe({ install: freecad, paths, profileDir })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-freecad-${providerId}`
  const outDir = join(settings.workspace, 'freecad', 'output', name)
  rmSync(outDir, { recursive: true, force: true })
  const base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8')
  const systemPrompt =
    base.trimEnd() +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${settings.workspace}\`\n- KiCAD projects go in: \`${join(settings.workspace, 'kicad', 'output')}\`\n` +
    `- KiCAD ${kicad.version} at ${kicad.cliPath}\n` +
    `- FreeCAD models and results go in: \`${join(settings.workspace, 'freecad', 'output')}\`\n` +
    `- Files handed to FreeCAD (the board STEP, enclosure models) go in: \`${join(settings.workspace, 'freecad', 'input')}\`\n` +
    `- FreeCAD ${freecad.version} at ${freecad.cmdPath}; its window runs minimised under the IDE and the pallas_freecad tools are live.\n` +
    `- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools, the FreeCAD tools and the IDE tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  let text = ''
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-freecad',
    systemPrompt,
    workspace: settings.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp,
    ideMcp,
    freecadMcp,
    auth,
    approval: 'auto',
    emit: (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') text += ev.text
      if (ev.type === 'tool_call') process.stderr.write(`gate-freecad: tool ${ev.call.name}\n`)
      if (ev.type === 'tool_result' && ev.result.isError) process.stderr.write(`gate-freecad: tool ${ev.result.name} failed: ${ev.result.content.split(/\r?\n/)[0].slice(0, 160)}\n`)
    },
    askApproval: async () => true,
  }
  const prompt =
    `The routed board at ${board} needs an enclosure. Work in ${outDir}. ` +
    `First export the board's STEP model from KiCAD into ${join(settings.workspace, 'freecad', 'input')}. ` +
    'Then, in FreeCAD, build a simple closed box enclosure around that board: 2 mm walls, and at least 2 mm of clearance between the board and every wall. ' +
    `Save it as enclosure.step in ${outDir}, and run freecad_fit_check on the board STEP and that enclosure with clearance_mm 1.5; it should pass. ` +
    `Then make a second enclosure whose inner cavity is 4 mm smaller than the board in X and Y, save it as enclosure-small.step in ${outDir}, and run the fit-check again; report what it says. ` +
    'Declare your plan with set_plan before you start and keep the stages updated. Finish with a one-paragraph summary that quotes both fit-check results.'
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
    await proc.stop()
  }
  const runMs = Date.now() - t1

  // 3. What came out.
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const end = events.find((e): e is Ev<'run_end'> => e.type === 'run_end')
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const plan = calls.find((c) => c.call.name === 'set_plan')
  const stages = calls.filter((c) => c.call.name === 'set_stage').map((c) => `${String(c.call.input.id)}:${String(c.call.input.status)}`)
  const fitChecks = results
    .filter((r) => r.result.name === 'freecad_fit_check')
    .map((r) => {
      try {
        const j = JSON.parse(r.result.content) as { pass?: boolean; reason?: string; min_clearance_mm?: number }
        return { pass: j.pass, reason: j.reason, minClearance: j.min_clearance_mm }
      } catch {
        return { pass: null, reason: r.result.content.slice(0, 160), minClearance: null }
      }
    })
  const freecadCalls = calls.filter((c) => /^(create_document|create_object|edit_object|execute_code|execute_code_headless|get_view|get_objects|get_object|list_documents|reload_document|delete_object)$/.test(c.call.name)).length
  const files = existsSync(outDir) ? walk(outDir) : []
  const inputs = existsSync(join(settings.workspace, 'freecad', 'input')) ? walk(join(settings.workspace, 'freecad', 'input')) : []
  const outputs = {
    boardStep: inputs.some((f) => /\.ste?p$/i.test(f)),
    enclosure: files.some((f) => /enclosure\.ste?p$/i.test(f)),
    enclosureSmall: files.some((f) => /enclosure-small\.ste?p$/i.test(f)),
    fitReport: files.some((f) => /fit-check-report\.json$/i.test(f)),
  }
  const passed = fitChecks.some((f) => f.pass === true)
  const failed = fitChecks.some((f) => f.pass === false)
  const ok = !runError && end?.reason === 'done' && Boolean(plan) && freecadCalls > 0 && passed && failed && outputs.boardStep && outputs.enclosure && outputs.enclosureSmall
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        startedMissing,
        board,
        freecad: { version: freecad.version, cmdPath: freecad.cmdPath, windowStartMs: window.startMs },
        setupMs,
        runMs,
        runError,
        end,
        toolCalls: calls.length,
        freecadCalls,
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 120)}`),
        planDeclared: Boolean(plan),
        stages,
        fitChecks,
        outputs,
        files: files.slice(0, 40),
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply: text.trim().slice(-800),
        setupLog: setupLog.slice(-8),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}
