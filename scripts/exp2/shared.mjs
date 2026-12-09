// Experiment 2: helpers copied unchanged from scripts/run-next.mjs (hash, scrub, trace copy).
// Copied rather than imported because run-next.mjs runs its own main() when loaded, and
// experiment 1's runner is not changed for experiment 2.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createHash } from 'node:crypto'

const USER_DATA = join(process.env.APPDATA ?? '', 'pallas14-ide')

function sha256File(p) { return createHash('sha256').update(readFileSync(p)).digest('hex') }

/** One hash over a folder: sorted relative paths and their file hashes. Missing folder hashes as "absent". */
export function hashFolder(dir) {
  if (!existsSync(dir)) return { hash: 'absent', files: 0 }
  const files = []
  const walk = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else files.push(p) } }
  walk(dir)
  const h = createHash('sha256')
  for (const f of files) h.update(relative(dir, f).split('\\').join('/') + '\n' + sha256File(f) + '\n')
  return { hash: h.digest('hex'), files: files.length }
}

/** Replace the machine's home path with %USERPROFILE% in every spelling it takes. */
export function scrubText(text) {
  const home = process.env.USERPROFILE ?? ''
  if (!home) return text
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = home.split(/[\\/]+/).filter(Boolean).map(esc)
  const re = new RegExp(parts.join('(?:\\\\+|/)'), 'gi')
  text = text.replace(re, '%USERPROFILE%')
  const dashed = home.replace(/:/g, '-').split(/[\\/]+/).filter(Boolean).join('-')
  text = text.split(dashed).join('USERPROFILE')
  // The agent's streamed reply splits a path across text chunks ("C" then ":\Users\<name>"), so
  // the whole-path match above misses it; replace the user folder after "Users" on its own too
  // (found 2026-12-09 in B4, B7 and B8).
  const user = home.split(/[\\/]+/).filter(Boolean).pop()
  if (user) text = text.replace(new RegExp(`(Users(?:\\\\+|/))${esc(user)}(?![\\w.-])`, 'gi'), '$1%USERNAME%')
  return text
}

const BINARY = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.zip', '.h5', '.vtu', '.msh', '.glb', '.raw', '.step', '.stp', '.fcstd', '.exe', '.dll', '.wrl', '.stl', '.npy', '.npz', '.bin', '.brep', '.igs', '.iges', '.frd', '.dat'])
const SKIP_DIRS = new Set(['.mcp-backups', '.pallas', '__pycache__', 'node_modules'])

/** Scrub every text file in a run folder in place. Returns the number of files changed. */
export function scrubRunFolder(dir) {
  let changed = 0
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (SKIP_DIRS.has(n)) continue
      const p = join(d, n)
      const st = statSync(p)
      if (st.isDirectory()) { walk(p); continue }
      if (BINARY.has((n.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase()) || st.size > 50 * 1024 * 1024) continue
      const buf = readFileSync(p)
      if (buf.includes(0)) continue // a binary file without a known extension (solver output)
      const text = buf.toString('utf8')
      const out = scrubText(text)
      if (out !== text) { writeFileSync(p, out); changed++ }
    }
  }
  if (existsSync(dir)) walk(dir)
  return changed
}

/** Copy the IDE's conversation file for this run into runs/<id>/trace.jsonl, with the home path scrubbed. */
export function saveTrace(conversationId, runDir) {
  if (!conversationId) return { trace_lines: 0, trace_sha256: null, trace_note: 'no conversation id in the report' }
  const src = join(USER_DATA, 'conversations', `${conversationId}.jsonl`)
  if (!existsSync(src)) return { trace_lines: 0, trace_sha256: null, trace_note: `conversation file missing: ${conversationId}` }
  const text = scrubText(readFileSync(src, 'utf8'))
  const dst = join(runDir, 'trace.jsonl')
  writeFileSync(dst, text)
  return { trace_lines: text.split('\n').filter(Boolean).length, trace_sha256: sha256File(dst), trace_note: null }
}
