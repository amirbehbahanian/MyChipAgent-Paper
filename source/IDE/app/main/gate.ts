/**
 * The phase 0 gate and the phase 0b resume gate, headless:
 *
 *   electron . --gate <anthropic|openai>
 *     One real prompt through the same backend the window uses, asking the
 *     model to create a KiCAD project in the workspace, then a check that the
 *     project files exist on disk.
 *
 *   electron . --gate-resume <anthropic|openai> --step 1
 *   electron . --gate-resume <anthropic|openai> --step 2
 *     Step 1 creates a project and exits. Step 2, in a fresh process, resumes
 *     the saved conversation and asks what was created, without tools.
 *
 * Both print one JSON report. The key comes from PALLAS_SMOKE_KEY, the
 * provider's env var, or the key stored in Settings.
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { createBackend } from '../../agent/backends'
import { ConversationIndex } from '../../agent/conversations'
import type { AgentEvent, ProviderId } from '../../agent/events'
import type { AuthConfig, BackendConfig } from '../../agent/session'
import { detectKicad, installKicad, type InstallMode, type InstallProgress } from '../../installers/kicad'
import { checkPython, preparePython } from '../../installers/kicad-python'
import { downloadsDir, resourceRoot } from '../../installers/platform'
import { defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { pallasLaunchRecipe } from '../../mcp-servers/pallas'
import { SettingsStore } from '../../settings/store'
import { keyFor } from './smoke'

/**
 * `electron . --gate-fresh <anthropic|openai>`: the phase 1 gate, headless.
 * Starts from whatever the machine has: if KiCAD is missing it is installed
 * and its Python prepared through the same code the KiCAD tab uses. Then one
 * real prompt, with the shipped system prompt and both MCP servers, asks for a
 * small board taken through schematic, ERC, layout, routing, DRC and exports.
 * The report says which stages the agent declared, which files appeared, and
 * whether the DRC findings reached the Problems event.
 */
export async function runGateFresh(providerId: ProviderId): Promise<number> {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const setupLog: string[] = []
  const say = (l: string) => {
    setupLog.push(l)
    process.stderr.write(`gate-fresh: ${l}\n`)
  }

  // 1. KiCAD, through the installer when missing.
  const t0 = Date.now()
  let install = await detectKicad()
  const startedMissing = !install.found
  if (!install.found || install.versionProblem) {
    install = await installKicad({ mode: 'currentuser', downloadsDir: downloadsDir(settings.userData), onLog: say, onProgress: (p) => say(`${p.phase}: ${p.message}`) })
  }
  const python = await preparePython(install, downloadsDir(settings.userData), say)
  if (!python.ok) throw new Error(`Python not ready: ${python.detail}`)
  const setupMs = Date.now() - t0

  // 2. The run, with the shipped prompt and both servers, as the window does.
  const ideRoot = app.getAppPath()
  const resources = resourceRoot(ideRoot, app.isPackaged)
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resources)
  const recipe = kicadLaunchRecipe({ serverEntry, install, nodeCommand: process.execPath, nodeIsElectron: true })
  const ideMcp = pallasLaunchRecipe({ ideRoot: resources, nodeCommand: process.execPath, nodeIsElectron: true })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const name = `gate-fresh-${providerId}`
  const projectDir = join(settings.workspace, 'kicad', 'output', name)
  rmSync(projectDir, { recursive: true, force: true })
  const base = readFileSync(join(ideRoot, 'agent', 'prompts', 'system.md'), 'utf8')
  const systemPrompt =
    base.trimEnd() +
    '\n\n## This machine\n\n' +
    `- Workspace root: \`${settings.workspace}\`\n- KiCAD projects go in: \`${join(settings.workspace, 'kicad', 'output')}\`\n` +
    `- KiCAD ${install.version} at ${install.cliPath}\n- Platform: ${process.platform}. Use absolute paths in tool calls.\n` +
    '- The KiCAD tools and the plan tools are the only tools. Never run shell commands or edit files yourself.\n'
  const events: AgentEvent[] = []
  let text = ''
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-fresh',
    systemPrompt,
    workspace: settings.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp: recipe,
    ideMcp,
    auth,
    approval: 'auto',
    emit: (ev) => {
      events.push(ev)
      if (ev.type === 'text_delta') text += ev.text
      if (ev.type === 'tool_call') process.stderr.write(`gate-fresh: tool ${ev.call.name}\n`)
      if (ev.type === 'tool_result' && ev.result.isError) process.stderr.write(`gate-fresh: tool ${ev.result.name} failed: ${ev.result.content.split(/\r?\n/)[0].slice(0, 160)}\n`)
    },
    askApproval: async () => true,
  }
  const prompt =
    `Design a small circuit board called "${name}" in the folder ${projectDir}: a 555 timer blinking one LED from a 9 V battery connector, ` +
    'with the resistors and capacitors it needs. Create the project, draw and wire the schematic, run ERC, place the footprints on a small board outline, ' +
    'route it, run DRC, then export the gerbers, a schematic PDF and a GLB 3D model into the project folder. ' +
    'Declare your plan with set_plan before you start and keep the stages updated. Finish with a one-paragraph summary.'
  const backend = createBackend(cfg)
  const t1 = Date.now()
  await backend.start()
  await backend.send(prompt)
  await backend.close()
  const runMs = Date.now() - t1

  // 3. What came out.
  const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
  const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
  const end = events.find((e): e is Ev<'run_end'> => e.type === 'run_end')
  const cost = [...events].reverse().find((e): e is Ev<'cost'> => e.type === 'cost')
  const plan = calls.find((c) => c.call.name === 'set_plan')
  const stages = calls.filter((c) => c.call.name === 'set_stage').map((c) => `${String(c.call.input.id)}:${String(c.call.input.status)}`)
  const drc = results.find((r) => r.result.name === 'run_drc' && !r.result.isError)
  const erc = results.find((r) => r.result.name === 'run_erc' && !r.result.isError)
  const files = existsSync(projectDir) ? walk(projectDir) : []
  const has = (re: RegExp) => files.some((f) => re.test(f))
  const outputs = { project: has(/\.kicad_pro$/), schematic: has(/\.kicad_sch$/), board: has(/\.kicad_pcb$/), gerbers: has(/\.(gbr|gbl|gtl|gm1|gko|drl|zip)$/i), pdf: has(/\.pdf$/i), glb: has(/\.glb$/i) }
  const ok = end?.reason === 'done' && Boolean(plan) && outputs.project && outputs.schematic && outputs.board && outputs.gerbers && outputs.pdf && outputs.glb
  process.stdout.write(
    JSON.stringify(
      {
        ok,
        provider: providerId,
        model,
        startedMissing,
        kicad: { version: install.version, cliPath: install.cliPath },
        python: python.detail,
        setupMs,
        runMs,
        end,
        toolCalls: calls.length,
        toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.split(/\r?\n/)[0].slice(0, 120)}`),
        planDeclared: Boolean(plan),
        stages,
        ercRan: Boolean(erc),
        drcRan: Boolean(drc),
        outputs,
        fileCount: files.length,
        files: files.slice(0, 40),
        cost: cost ? { totalUsd: cost.totalUsd, total: cost.total } : null,
        reply: text.trim().slice(-600),
        setupLog: setupLog.slice(-8),
      },
      null,
      2,
    ) + '\n',
  )
  return ok ? 0 : 1
}

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 4) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.mcp-backups') continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out, depth + 1)
    else out.push(p.slice(dir.length + 1).split('\\').join('/'))
  }
  return out
}

/**
 * `electron . --gate-compact <anthropic|openai>`: the long-conversation check
 * carried over from phase 0b. Turn 1 makes a project with one tool call; turn 2
 * asks the harness to compact its context (`/compact`, which Claude Code runs
 * as a manual compaction and reports as a compact boundary); turn 3 asks what
 * was created, with no tools. The run passes when a `compacted` event arrived
 * and the recall still names the project. Codex compacts on its own and
 * reports nothing, so on that side the report says "not observable".
 */
export async function runGateCompact(providerId: ProviderId): Promise<number> {
  const { settings, auth, recipe, model, outDir } = await prepare(providerId)
  const name = `gate-compact-${providerId}`
  const projectDir = join(outDir, name)
  rmSync(projectDir, { recursive: true, force: true })
  const { emit, summary } = collect()
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate-compact',
    systemPrompt: systemPrompt(outDir),
    workspace: settings.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp: recipe,
    auth,
    approval: 'auto',
    emit,
    askApproval: async () => true,
  }
  const backend = createBackend(cfg)
  const t0 = Date.now()
  const turns: { prompt: string; ms: number; compactedSoFar: boolean }[] = []
  const send = async (prompt: string) => {
    const t = Date.now()
    await backend.send(prompt)
    turns.push({ prompt: prompt.slice(0, 60), ms: Date.now() - t, compactedSoFar: summary().compacted })
  }
  await backend.start()
  await send(`Create a new KiCAD project named "${name}" in the folder ${projectDir}. Then tell me in one sentence which files were created.`)
  await send('/compact')
  await send('What was the name of the project you created for me earlier? Answer in one sentence and do not call any tool.')
  await backend.close()
  const ms = Date.now() - t0
  const s = summary()
  const observable = providerId === 'anthropic'
  const recalled = s.reply.includes(name)
  const ok = s.end?.type === 'run_end' && s.end.reason === 'done' && recalled && (!observable || s.compacted)
  process.stdout.write(JSON.stringify({ ok, provider: providerId, model, ms, compacted: observable ? s.compacted : 'not observable on Codex', recalled, turns, toolCalls: s.toolCalls, end: s.end, cost: s.cost, reply: s.reply }, null, 2) + '\n')
  return ok ? 0 : 1
}

/**
 * `electron . --setup-kicad [currentuser|allusers]`: the phase 1 install path,
 * headless. Detects KiCAD; if missing, downloads and runs KiCAD's installer
 * through the same code the KiCAD tab uses; then prepares the server's Python
 * packages and probes again. Prints one JSON report with the timings.
 */
export async function runSetupKicad(mode: InstallMode): Promise<number> {
  const settings = new SettingsStore()
  const log: string[] = []
  const progress: InstallProgress[] = []
  const t0 = Date.now()
  let install = await detectKicad()
  const before = install
  let installMs = 0
  let error: string | null = null
  if (!install.found || install.versionProblem) {
    const t1 = Date.now()
    try {
      install = await installKicad({
        mode,
        downloadsDir: downloadsDir(settings.userData),
        onLog: (l) => {
          log.push(l)
          process.stderr.write(`setup: ${l}\n`)
        },
        onProgress: (p) => {
          progress.push(p)
          process.stderr.write(`setup: ${p.phase}: ${p.message}\n`)
        },
      })
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    installMs = Date.now() - t1
  }
  let python = null
  let pythonMs = 0
  if (install.found && !install.versionProblem) {
    const t2 = Date.now()
    try {
      python = await preparePython(install, downloadsDir(settings.userData), (l) => {
        log.push(l)
        process.stderr.write(`setup: ${l}\n`)
      })
    } catch (err) {
      error = error ?? (err instanceof Error ? err.message : String(err))
      python = await checkPython(install)
    }
    pythonMs = Date.now() - t2
  }
  const ok = install.found && !install.versionProblem && Boolean(python?.ok) && !error
  const phases = progress.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i)
  process.stdout.write(JSON.stringify({ ok, mode, before: { found: before.found, version: before.version }, after: { found: install.found, version: install.version, cliPath: install.cliPath }, phases, installMs, python, pythonMs, totalMs: Date.now() - t0, error, log: log.slice(-12) }, null, 2) + '\n')
  return ok ? 0 : 1
}

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>

function systemPrompt(outDir: string): string {
  return [
    'You drive KiCAD through the pallas_kicad tools in this conversation and nothing else. Use absolute paths.',
    `KiCAD projects go in ${outDir}.`,
    'Never run shell commands, never read or write files yourself. Keep replies to one or two sentences.',
  ].join('\n')
}

async function prepare(providerId: ProviderId) {
  const settings = new SettingsStore()
  const key = keyFor(settings, providerId)
  // With no key, fall back to a vendor sign-in already stored in the IDE's own folder
  // (a Claude token in the secure store, or Codex's login file), which is the sign-in path.
  const signedIn = settings.public().hasToken[providerId]
  if (!key && !signedIn) throw new Error(`no key for ${providerId}: set PALLAS_SMOKE_KEY, store one in Settings, or sign in`)
  const auth: AuthConfig = key ? { mode: 'api_key', apiKey: key } : { mode: 'sign_in' }
  const install = await detectKicad()
  if (!install.found) throw new Error('KiCAD not found')
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resourceRoot(app.getAppPath(), app.isPackaged))
  const recipe = kicadLaunchRecipe({ serverEntry, install, nodeCommand: process.execPath, nodeIsElectron: true })
  const model = process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId]
  const outDir = join(settings.workspace, 'kicad', 'output')
  return { settings, auth, recipe, model, outDir }
}

function collect() {
  const events: AgentEvent[] = []
  let text = ''
  const emit = (ev: AgentEvent) => {
    events.push(ev)
    if (ev.type === 'text_delta') text += ev.text
  }
  const summary = () => {
    const calls = events.filter((e): e is Ev<'tool_call'> => e.type === 'tool_call')
    const results = events.filter((e): e is Ev<'tool_result'> => e.type === 'tool_result')
    return {
      toolCalls: calls.map((c) => c.call.name),
      toolErrors: results.filter((r) => r.result.isError).map((r) => `${r.result.name}: ${r.result.content.slice(0, 120)}`),
      end: events.find((e) => e.type === 'run_end'),
      session: events.find((e): e is Ev<'session_start'> => e.type === 'session_start'),
      cost: events.find((e): e is Ev<'cost'> => e.type === 'cost'),
      compacted: events.some((e) => e.type === 'compacted'),
      reply: text.trim().slice(0, 400),
    }
  }
  return { emit, summary }
}

export async function runGate(providerId: ProviderId): Promise<number> {
  const { settings, auth, recipe, model, outDir } = await prepare(providerId)
  const name = `gate-${providerId}`
  const projectDir = join(outDir, name)
  rmSync(projectDir, { recursive: true, force: true })
  const { emit, summary } = collect()
  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: 'gate',
    systemPrompt: systemPrompt(outDir),
    workspace: settings.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp: recipe,
    auth,
    approval: 'auto',
    emit,
    askApproval: async () => true,
  }
  const backend = createBackend(cfg)
  const t0 = Date.now()
  await backend.start()
  await backend.send(`Create a new KiCAD project named "${name}" in the folder ${projectDir}. Then tell me in one sentence which files were created.`)
  await backend.close()
  const ms = Date.now() - t0
  const s = summary()
  const files = existsSync(projectDir) ? readdirSync(projectDir) : []
  const hasProject = files.some((f) => f.endsWith('.kicad_pro'))
  const ok = s.end?.type === 'run_end' && s.end.reason === 'done' && s.toolCalls.includes('create_project') && hasProject && Boolean(s.session?.sessionId)
  process.stdout.write(JSON.stringify({ ok, provider: providerId, model, ms, ...s, projectDir, files }, null, 2) + '\n')
  return ok ? 0 : 1
}

export async function runGateResume(providerId: ProviderId, step: number): Promise<number> {
  const { settings, auth, recipe, model, outDir } = await prepare(providerId)
  const name = `gate-resume-${providerId}`
  const projectDir = join(outDir, name)
  const index = new ConversationIndex(settings.userData)
  const marker = join(settings.userData, `${name}.json`)
  const { emit, summary } = collect()

  let record
  if (step === 1) {
    rmSync(projectDir, { recursive: true, force: true })
    record = index.create(providerId, model, settings.workspace)
  } else {
    const saved = JSON.parse(readFileSync(marker, 'utf8')) as { conversationId: string }
    record = index.get(saved.conversationId)
    if (!record?.backendSessionId) throw new Error('step 1 left no saved session to resume')
  }

  const cfg: BackendConfig = {
    provider: providerId,
    model,
    conversationId: record.id,
    systemPrompt: systemPrompt(outDir),
    workspace: record.workspace,
    homeDir: settings.vendorHome(providerId),
    mcp: recipe,
    auth,
    approval: 'auto',
    emit: (ev) => {
      emit(ev)
      index.appendEvent(record.id, ev)
      if (ev.type === 'session_start') index.update(record.id, { backendSessionId: ev.sessionId })
      if (ev.type === 'cost') index.update(record.id, { total: ev.total, totalUsd: ev.totalUsd })
    },
    askApproval: async () => true,
  }
  const backend = createBackend(cfg)
  const t0 = Date.now()
  await backend.start(step === 2 ? record.backendSessionId ?? undefined : undefined)
  const prompt =
    step === 1
      ? `Create a new KiCAD project named "${name}" in the folder ${projectDir}. Then tell me in one sentence which files were created.`
      : 'What was the name of the project you created for me in my previous request? Answer in one sentence and do not call any tool.'
  index.appendUser(record.id, prompt)
  await backend.send(prompt)
  index.update(record.id, { backendSessionId: backend.sessionId ?? record.backendSessionId, turns: record.turns + 1 })
  await backend.close()
  const ms = Date.now() - t0
  const s = summary()
  const files = existsSync(projectDir) ? readdirSync(projectDir) : []

  let ok: boolean
  if (step === 1) {
    ok = s.end?.type === 'run_end' && s.end.reason === 'done' && s.toolCalls.includes('create_project') && files.some((f) => f.endsWith('.kicad_pro'))
    writeFileSync(marker, JSON.stringify({ conversationId: record.id, sessionId: backend.sessionId, totalUsd: s.cost?.totalUsd ?? null }))
  } else {
    const first = JSON.parse(readFileSync(marker, 'utf8')) as { sessionId: string | null; totalUsd: number | null }
    const sameSession = !first.sessionId || s.session?.sessionId === first.sessionId
    const costMonotonic = first.totalUsd === null || s.cost?.totalUsd === undefined || s.cost.totalUsd >= first.totalUsd
    ok =
      s.end?.type === 'run_end' &&
      s.end.reason === 'done' &&
      s.toolCalls.length === 0 &&
      s.reply.includes(name) &&
      Boolean(s.session?.resumed) &&
      sameSession &&
      costMonotonic
    rmSync(marker, { force: true })
  }
  process.stdout.write(JSON.stringify({ ok, step, provider: providerId, model, ms, conversationId: record.id, ...s, files }, null, 2) + '\n')
  return ok ? 0 : 1
}
