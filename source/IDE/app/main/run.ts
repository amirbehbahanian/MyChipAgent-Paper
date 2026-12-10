/**
 * `Pallas14.exe --run <file>` (phase 7, 2026-11-07): one prompt through the
 * window's own backend, no window, for the paper's experiments on the installed
 * app. The run file names the experiment and the prompt; the report lands beside
 * it, and the conversation is saved so it opens in the IDE afterwards.
 *
 * Run file (JSON):
 *   { "name": "00-smoke", "prompt": "...", "provider": "anthropic" | "openai",
 *     "model": "...", "workspace": "<folder>", "timeout_s": 3600 }
 * `provider`, `model` and `workspace` are optional and otherwise come from the
 * IDE's settings, as in the window. A relative `workspace` is taken from the run
 * file's folder. The report is `<name>.report.json` beside the run file, and the
 * same JSON goes to stdout; progress goes to stderr.
 * Exit codes: 0 the run ended on its own, 1 it failed, 2 the time ran out.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { app } from 'electron'
import type { ProviderId } from '../../agent/events'
import { BUILD_TAG, TOOL_FOLDERS } from '../../settings/store'
import { Backend } from './backend'

interface RunFile {
  name: string
  prompt: string
  provider?: ProviderId
  model?: string
  workspace?: string
  timeout_s?: number
}

/** Files under the workspace's tool output folders written during the run, relative to the workspace. */
function filesWritten(workspace: string, since: number): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const n of names) {
      const p = join(dir, n)
      let isDir = false
      let mtime = 0
      try {
        const st = statSync(p)
        isDir = st.isDirectory()
        mtime = st.mtimeMs
      } catch {
        continue
      }
      if (isDir) walk(p)
      else if (mtime >= since) out.push(relative(workspace, p).split('\\').join('/'))
    }
  }
  for (const tool of TOOL_FOLDERS) walk(join(workspace, tool, 'output'))
  return out.sort()
}

export async function runHeadless(file: string): Promise<number> {
  const t0 = Date.now()
  const log = (line: string) => process.stderr.write(`run: ${line}\n`)
  const path = resolve(file)
  const spec = JSON.parse(readFileSync(path, 'utf8')) as RunFile
  if (!spec.name || !spec.prompt) throw new Error('The run file needs "name" and "prompt".')
  if (spec.provider && spec.provider !== 'anthropic' && spec.provider !== 'openai') throw new Error(`Unknown provider "${spec.provider}".`)
  const workspace = spec.workspace ? resolve(dirname(path), spec.workspace) : undefined
  if (workspace && !existsSync(workspace)) mkdirSync(workspace, { recursive: true })
  const timeoutMs = Math.max(60, spec.timeout_s ?? 3600) * 1000
  log(`${spec.name}: ${BUILD_TAG} build ${app.getVersion()}, ${process.execPath}`)
  const backend = new Backend()
  let code = 1
  let report: Record<string, unknown>
  try {
    const run = await backend.runHeadless({ prompt: spec.prompt, provider: spec.provider, model: spec.model, workspace, timeoutMs, onProgress: log })
    const ok = !run.timedOut && run.end.reason === 'done'
    code = run.timedOut ? 2 : ok ? 0 : 1
    report = {
      ok,
      name: spec.name,
      provider: run.provider,
      model: run.model,
      build: BUILD_TAG,
      version: app.getVersion(),
      exe: process.execPath,
      conversationId: run.conversationId,
      sessionId: run.sessionId,
      workspace: run.workspace,
      startedAt: new Date(run.startedAt).toISOString(),
      runMs: run.runMs,
      setupMs: run.startedAt - t0,
      timedOut: run.timedOut,
      end: run.end,
      cost: run.cost,
      toolCalls: run.toolCalls,
      toolErrors: run.toolCalls.filter((c) => !c.ok).map((c) => `${c.name}: ${c.firstLine}`),
      files: filesWritten(run.workspace, run.startedAt),
      events: run.events,
      prompt: spec.prompt,
      reply: run.reply,
    }
  } catch (err) {
    report = { ok: false, name: spec.name, build: BUILD_TAG, version: app.getVersion(), exe: process.execPath, runMs: Date.now() - t0, error: err instanceof Error ? err.message : String(err), prompt: spec.prompt }
  } finally {
    await backend.shutdown().catch(() => undefined)
  }
  // The report is meant to be published: the person's home folder (which carries
  // their user name) is written as %USERPROFILE% wherever a path quotes it, in
  // plain, JSON-escaped (tool results carry JSON inside their text) and slash form.
  const home = app.getPath('home')
  const variants = [...new Set([home, home.replace(/\\/g, '\\\\'), home.replace(/\\/g, '/')])]
  const scrub = (v: unknown): unknown => {
    if (typeof v === 'string') return variants.reduce((s, h) => s.split(h).join('%USERPROFILE%'), v)
    if (Array.isArray(v)) return v.map(scrub)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]))
    return v
  }
  const text = JSON.stringify(scrub(report), null, 2) + '\n'
  writeFileSync(join(dirname(path), `${spec.name}.report.json`), text)
  process.stdout.write(text)
  return code
}
