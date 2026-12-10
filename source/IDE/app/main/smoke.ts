/**
 * Headless checks, run with `electron . --smoke`. They exercise the same code
 * the window uses: the KiCAD probe, the MCP health-check client spawned through
 * Electron as node, one real tool call, the conversation index, and both
 * vendor backends with a wrong key (which must fail with one plain sentence).
 * Prints one JSON report.
 *
 * With PALLAS_SMOKE_PROVIDER and a key (PALLAS_SMOKE_KEY, the provider's env
 * var, or the key stored in Settings) it also runs one real prompt end to end.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, safeStorage } from 'electron'
import { createBackend } from '../../agent/backends'
import { ConversationIndex } from '../../agent/conversations'
import type { AgentEvent, ProviderId } from '../../agent/events'
import { isKicadTool, type BackendConfig } from '../../agent/session'
import { detectFreecad } from '../../installers/freecad'
import { checkFreecadPython } from '../../installers/freecad-python'
import { freecadSiteDir } from '../../installers/platform'
import { freecadServerBundled, freecadServerSrc } from '../../mcp-servers/freecad'
import { detectKicad } from '../../installers/kicad'
import { checkPython } from '../../installers/kicad-python'
import { detectNgspice } from '../../installers/ngspice'
import { ngspiceServerBundled } from '../../mcp-servers/ngspice'
import { detectElmer } from '../../installers/elmer'
import { elmerServerBundled } from '../../mcp-servers/elmer'
import { detectOpenems } from '../../installers/openems'
import { openemsServerBundled } from '../../mcp-servers/openems'
import { resourceRoot } from '../../installers/platform'
import { KicadMcp, defaultServerEntry, kicadLaunchRecipe } from '../../mcp-servers/kicad'
import { SettingsStore } from '../../settings/store'

export const SMOKE_SYSTEM =
  'You are testing a KiCAD tool bridge. Call exactly one tool, list_tool_categories, then answer in one short sentence with how many categories there are.'

/** Key for a provider: explicit env, the provider's own env var, then the IDE's encrypted store. */
export function keyFor(settings: SettingsStore, provider: ProviderId): string | null {
  return (
    process.env.PALLAS_SMOKE_KEY ??
    (provider === 'openai' ? process.env.OPENAI_API_KEY ?? process.env.CODEX_API_KEY : process.env.ANTHROPIC_API_KEY) ??
    settings.getKey(provider) ??
    null
  )
}

export async function runSmoke(): Promise<number> {
  const report: Record<string, unknown> = {}
  const logs: string[] = []
  let ok = true

  report.secureStorage = safeStorage.isEncryptionAvailable()
  if (report.secureStorage) {
    // The key path: encrypt, base64 (what the settings file holds), decrypt.
    const probe = 'sk-test-' + Date.now()
    const enc = safeStorage.encryptString(probe).toString('base64')
    const roundTrip = safeStorage.decryptString(Buffer.from(enc, 'base64')) === probe
    report.keyRoundTrip = { ok: roundTrip, ciphertextLooksLikeKey: enc.includes('sk-test') }
    if (!roundTrip || enc.includes('sk-test')) ok = false
  } else {
    ok = false
  }

  const settings = new SettingsStore()
  report.vendorHomes = settings.public().vendorHome

  // The conversation index, in a throwaway folder.
  const tmp = mkdtempSync(join(tmpdir(), 'pallas-smoke-'))
  try {
    const index = new ConversationIndex(tmp)
    const rec = index.create('anthropic', 'claude-opus-5-5', tmp)
    index.appendUser(rec.id, 'hello')
    index.appendEvent(rec.id, { type: 'text_delta', text: 'hi' })
    index.appendEvent(rec.id, { type: 'log', line: 'dropped' })
    index.update(rec.id, { backendSessionId: 'abc', turns: 1 })
    const again = new ConversationIndex(tmp)
    const back = again.get(rec.id)
    const events = again.readEvents(rec.id)
    report.conversationIndex = { persisted: back?.backendSessionId === 'abc' && back.turns === 1, events: events.length }
    if (!back || back.backendSessionId !== 'abc' || events.length !== 2) ok = false
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }

  // KiCAD may be missing: on a fresh machine that is the expected state, and the report
  // must say so plainly (which paths were searched, what to do), not fail.
  const install = await detectKicad()
  report.kicad = install
  if (!install.found && (install.searched.length < 2 || !install.installHint)) ok = false
  if (install.found && install.versionProblem) ok = false

  // FreeCAD (phase 2) is optional: missing is a valid state, but the probe must say where it
  // looked, and the IDE's copy of the vendor server must exist either way.
  const resourcesDir = resourceRoot(app.getAppPath(), app.isPackaged)
  const freecad = await detectFreecad()
  report.freecad = { found: freecad.found, version: freecad.version, cmdPath: freecad.cmdPath, guiPath: freecad.guiPath, pythonExe: freecad.pythonExe, searched: freecad.searched, versionProblem: freecad.versionProblem, serverBundled: freecadServerBundled(resourcesDir) }
  if (!freecad.found && (freecad.searched.length < 2 || !freecad.installHint)) ok = false
  if (freecad.found && freecad.versionProblem) ok = false
  if (!freecadServerBundled(resourcesDir)) ok = false
  if (freecad.found && !freecad.versionProblem) {
    const fpy = await checkFreecadPython(freecad, { serverSrc: freecadServerSrc(resourcesDir), siteDir: freecadSiteDir(settings.userData) })
    report.freecadPython = fpy
    // Not prepared yet is a plain report, not a failure: the FreeCAD tab prepares it on first use.
  }

  // ngspice (phase 3) is optional: missing is a valid state with the paths it looked in; the IDE's own server must exist.
  const ngspice = await detectNgspice()
  report.ngspice = { found: ngspice.found, version: ngspice.version, exePath: ngspice.exePath, root: ngspice.root, searched: ngspice.searched, versionProblem: ngspice.versionProblem, serverBundled: ngspiceServerBundled(resourcesDir) }
  if (!ngspice.found && (ngspice.searched.length < 2 || !ngspice.installHint)) ok = false
  if (ngspice.found && ngspice.versionProblem) ok = false
  if (!ngspiceServerBundled(resourcesDir)) ok = false

  // Elmer (phase 4) is optional in the same way; Gmsh is probed with it; the IDE's own server and its template must exist.
  const elmer = await detectElmer()
  report.elmer = { found: elmer.found, version: elmer.version, solverPath: elmer.solverPath, gridPath: elmer.gridPath, gmsh: elmer.gmsh, searched: elmer.searched, versionProblem: elmer.versionProblem, serverBundled: elmerServerBundled(resourcesDir) }
  if (!elmer.found && (elmer.searched.length < 2 || !elmer.installHint)) ok = false
  if (elmer.found && elmer.versionProblem) ok = false
  if (!elmerServerBundled(resourcesDir)) ok = false

  // openEMS (phase 5) is optional in the same way; the IDE's own Python is probed with it; the IDE's own server and its two scripts must exist.
  const openems = await detectOpenems()
  report.openems = { found: openems.found, version: openems.version, exePath: openems.exePath, python: openems.python, searched: openems.searched, versionProblem: openems.versionProblem, serverBundled: openemsServerBundled(resourcesDir) }
  if (!openems.found && (openems.searched.length < 1 || !openems.installHint)) ok = false
  if (openems.found && openems.versionProblem) ok = false
  if (!openemsServerBundled(resourcesDir)) ok = false

  // The IDE's own copy of the MCP server must exist whether or not KiCAD does.
  const serverEntry = process.env.PALLAS_KICAD_MCP ?? defaultServerEntry(resourceRoot(app.getAppPath(), app.isPackaged))
  report.serverBundled = { entry: serverEntry, exists: existsSync(serverEntry) }

  // No tuple in any IDE server's tool schema (phase 6): Codex drops a tool whose schema holds one, silently, so the
  // fit-check was missing on that side from phase 2 until the pipeline gate found it. Fixed-length arrays only.
  const tupleHits: string[] = []
  for (const srv of ['pallas', 'ngspice', 'elmer', 'openems']) {
    const file = join(resourcesDir, 'mcp-servers', srv, 'server.mjs')
    if (!existsSync(file)) continue
    const src = readFileSync(file, 'utf8')
    src.split(/\r?\n/).forEach((line, i) => {
      if (/z\.tuple\(/.test(line)) tupleHits.push(`${srv}/server.mjs:${i + 1}`)
    })
  }
  report.tupleFreeSchemas = { ok: tupleHits.length === 0, hits: tupleHits }
  if (tupleHits.length) ok = false

  // Every IDE server module must load under Electron as Node: a schema referenced before its definition crashed the
  // Elmer server at import on 2026-10-12 and the smoke check did not notice, so the gate ran with no Elmer tools.
  const loads: Record<string, { ok: boolean; ms: number; error?: string }> = {}
  for (const srv of ['pallas', 'ngspice', 'elmer', 'openems']) {
    const file = join(resourcesDir, 'mcp-servers', srv, 'server.mjs')
    if (!existsSync(file)) continue
    const t0 = Date.now()
    const probe = `import(${JSON.stringify(pathToFileURL(file).href)}).then(() => { process.stdout.write('loaded'); process.exit(0) }).catch((e) => { process.stderr.write(String(e && e.stack ? e.stack : e)); process.exit(2) })`
    const res = spawnSync(process.execPath, ['-e', probe], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 20000, windowsHide: true })
    const okLoad = res.status === 0 && /loaded/.test(res.stdout ?? '')
    loads[srv] = { ok: okLoad, ms: Date.now() - t0, ...(okLoad ? {} : { error: (res.stderr || res.stdout || String(res.error ?? 'no output')).split(/\r?\n/)[0].slice(0, 200) }) }
    if (!okLoad) ok = false
  }
  report.serverModulesLoad = loads
  if (!existsSync(serverEntry)) ok = false

  const recipe = kicadLaunchRecipe({ serverEntry, install, nodeCommand: process.execPath, nodeIsElectron: true })
  report.recipe = {
    command: recipe.command,
    electronAsNode: recipe.env.ELECTRON_RUN_AS_NODE === '1',
    hasPython: Boolean(recipe.env.KICAD_PYTHON),
    hasPythonPath: Boolean(recipe.env.PYTHONPATH),
  }
  if (recipe.env.ELECTRON_RUN_AS_NODE !== '1') ok = false
  if (install.found && !recipe.env.KICAD_PYTHON) ok = false

  if (install.found && !install.versionProblem) {
    const python = await checkPython(install)
    report.python = python
    if (!python.ok) ok = false

    if (python.ok && existsSync(serverEntry)) {
      const mcp = new KicadMcp({
        serverEntry,
        install,
        nodeCommand: process.execPath,
        nodeIsElectron: true,
        onLog: (l) => logs.push(l),
        onStatus: () => undefined,
      })
      const status = await mcp.connect()
      report.mcp = status
      if (status.state !== 'ready') ok = false
      if (status.state === 'ready') {
        const t0 = Date.now()
        const r = await mcp.callTool('list_tool_categories', {})
        report.toolCall = { name: 'list_tool_categories', ms: Date.now() - t0, isError: r.isError, head: r.content.slice(0, 200) }
        if (r.isError) ok = false
      }
      // The harness spawns its own server; two Python backends at once is one too many.
      await mcp.close()
      report.serverLogTail = logs.slice(-5)
    }
  } else {
    report.mcp = 'skipped: KiCAD is missing or unsupported, so the server cannot start'
  }

  // Wrong key on both backends: one plain sentence, no stack trace. The vendor homes sit under
  // the app's user data, not the temp folder, because Codex refuses to create its helper
  // binaries under a temporary directory.
  const workspace = settings.workspace
  for (const provider of ['anthropic', 'openai'] as ProviderId[]) {
    const events: AgentEvent[] = []
    // A fresh folder per run; an earlier run's vendor process may still hold the old one open on Windows.
    const smokeHome = join(settings.userData, 'smoke', `${provider}-${process.pid}`)
    mkdirSync(smokeHome, { recursive: true })
    const cfg: BackendConfig = {
      provider,
      model: settings.public().models[provider],
      conversationId: 'smoke',
      systemPrompt: 'Reply with one word.',
      workspace,
      homeDir: smokeHome,
      mcp: recipe,
      auth: { mode: 'api_key', apiKey: provider === 'anthropic' ? 'sk-ant-invalid-smoke' : 'sk-invalid-smoke' },
      approval: 'auto',
      emit: (ev) => events.push(ev),
      askApproval: async () => true,
    }
    const backend = createBackend(cfg)
    const t0 = Date.now()
    try {
      await backend.start()
      await backend.send('hi')
    } catch (err) {
      events.push({ type: 'run_end', reason: 'error', message: err instanceof Error ? err.message : String(err) })
    } finally {
      await backend.close()
      try {
        rmSync(cfg.homeDir, { recursive: true, force: true })
      } catch {
        /* a vendor process may still be exiting; the folder is tiny and gets overwritten next run */
      }
    }
    const end = events.find((e): e is Extract<AgentEvent, { type: 'run_end' }> => e.type === 'run_end')
    const init = events.find((e): e is Extract<AgentEvent, { type: 'session_start' }> => e.type === 'session_start')
    const message = end?.message ?? ''
    const oneSentence = message.length > 0 && message.length < 240 && !message.includes('\n') && !/at .*:\d+/.test(message)
    report[`badKey_${provider}`] = { ms: Date.now() - t0, reason: end?.reason, message, oneSentence, toolCount: init?.toolCount }
    if (end?.reason !== 'error' || !oneSentence) ok = false
    // With KiCAD present the harness must see every KiCAD tool and nothing else.
    if (provider === 'anthropic' && install.found && init && init.toolCount !== 189) ok = false
  }

  // The real gate, when a key is supplied or stored.
  const providerId = process.env.PALLAS_SMOKE_PROVIDER as ProviderId | undefined
  const key = providerId ? keyFor(settings, providerId) : null
  if (providerId && key) {
    const events: AgentEvent[] = []
    let text = ''
    const cfg: BackendConfig = {
      provider: providerId,
      model: process.env.PALLAS_SMOKE_MODEL ?? settings.public().models[providerId],
      conversationId: 'smoke-gate',
      systemPrompt: SMOKE_SYSTEM,
      workspace,
      homeDir: join(settings.userData, 'smoke', `gate-${process.pid}`),
      mcp: recipe,
      auth: { mode: 'api_key', apiKey: key },
      approval: 'auto',
      emit: (ev) => {
        events.push(ev)
        if (ev.type === 'text_delta') text += ev.text
      },
      askApproval: async () => true,
    }
    const backend = createBackend(cfg)
    const t1 = Date.now()
    try {
      await backend.start()
      await backend.send('How many tool categories does KiCAD expose? Use the tool.')
    } finally {
      await backend.close()
      try {
        rmSync(cfg.homeDir, { recursive: true, force: true })
      } catch {
        /* see above */
      }
    }
    const calls = events.filter((e) => e.type === 'tool_call').length
    const end = events.find((e) => e.type === 'run_end')
    const init = events.find((e): e is Extract<AgentEvent, { type: 'session_start' }> => e.type === 'session_start')
    const cost = events.find((e) => e.type === 'cost')
    report.gate = { provider: providerId, model: cfg.model, ms: Date.now() - t1, toolCalls: calls, end, sessionId: init?.sessionId, cost, reply: text.slice(0, 300) }
    if (calls < 1 || end?.type !== 'run_end' || end.reason !== 'done') ok = false
  } else {
    report.gate = 'skipped: set PALLAS_SMOKE_PROVIDER (and a key, or store one in Settings) to run a real prompt'
  }

  report.ok = ok
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  return ok ? 0 : 1
}

export { isKicadTool }
