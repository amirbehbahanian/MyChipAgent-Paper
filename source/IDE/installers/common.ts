/**
 * What every tool installer shares (phase 2 pulled this out of the KiCAD
 * installer so FreeCAD could reuse it): the progress and error shapes, the
 * resumable download, the free-space check, a SHA256 of a file, and the
 * silent NSIS run (plain for a per-user install, through the elevation prompt
 * for all users).
 *
 * The lessons encoded here were measured on KiCAD's installer (2026-10-07):
 * an NSIS installer returns at once and keeps working in a copy of itself, so
 * a caller waits by polling for the binary, not by the exit code; mirrors
 * answer byte ranges, so a broken download resumes from its `.part` file.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync, statfsSync } from 'node:fs'
import { promisify } from 'node:util'

export const execFileAsync = promisify(execFile)

export type InstallMode = 'currentuser' | 'allusers'

export type InstallPhase = 'resolving' | 'downloading' | 'verifying' | 'installing' | 'done' | 'error'

export interface InstallProgress {
  phase: InstallPhase
  /** One line for the tab. */
  message: string
  /** 0 to 100 while downloading; undefined otherwise. */
  percent?: number
  bytes?: number
  total?: number
  bytesPerSec?: number
}

export class InstallError extends Error {
  constructor(message: string, readonly phase: InstallPhase) {
    super(message)
    this.name = 'InstallError'
  }
}

export type ProgressFn = (p: InstallProgress) => void
export type LogFn = (line: string) => void

export function freeBytes(path: string): number | null {
  try {
    const s = statfsSync(path)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

export function fmtMB(n: number) {
  return `${(n / 1024 / 1024).toFixed(0)} MB`
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[._]/).map(Number)
  const pb = b.split(/[._]/).map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

const UA = { 'user-agent': 'pallas14-ide' }

/** Fetch to `dest`, resuming a `.part` file, trying each URL in turn. `label` names the tool in the progress line. */
export async function download(label: string, urls: string[], dest: string, expectedSize: number | null, onProgress: ProgressFn, onLog: LogFn, signal?: AbortSignal): Promise<void> {
  const part = dest + '.part'
  let lastErr: unknown
  for (const url of urls) {
    try {
      let have = existsSync(part) ? statSync(part).size : 0
      if (expectedSize !== null && have === expectedSize) {
        // An earlier attempt fetched everything but was interrupted before the rename.
        renameSync(part, dest)
        return
      }
      if (expectedSize !== null && have > expectedSize) {
        rmSync(part, { force: true })
        have = 0
      }
      const headers: Record<string, string> = { ...UA }
      if (have > 0) headers.range = `bytes=${have}-`
      onLog(`downloading ${url}${have ? ` (resuming at ${fmtMB(have)})` : ''}`)
      const res = await fetch(url, { headers, signal })
      if (res.status === 416 && have > 0) {
        // Nothing left to send: the part file is the whole file.
        renameSync(part, dest)
        return
      }
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`)
      if (!res.body) throw new Error('empty response body')
      const resumed = res.status === 206
      if (have > 0 && !resumed) {
        // The server ignored the range: start over.
        rmSync(part, { force: true })
      }
      const start = resumed ? have : 0
      const length = Number(res.headers.get('content-length') ?? 0)
      const total = length ? start + length : undefined
      const out = createWriteStream(part, { flags: resumed ? 'a' : 'w' })
      let got = start
      let lastTick = Date.now()
      let lastBytes = got
      let rate = 0
      const reader = res.body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
          got += value.byteLength
          const now = Date.now()
          if (now - lastTick >= 500) {
            rate = ((got - lastBytes) * 1000) / (now - lastTick)
            lastTick = now
            lastBytes = got
            onProgress({
              phase: 'downloading',
              message: total ? `Downloading ${label}: ${fmtMB(got)} of ${fmtMB(total)}` : `Downloading ${label}: ${fmtMB(got)}`,
              percent: total ? Math.min(100, Math.floor((got / total) * 100)) : undefined,
              bytes: got,
              total,
              bytesPerSec: rate,
            })
          }
        }
      } finally {
        await new Promise<void>((r) => out.end(() => r()))
      }
      if (total && got !== total) throw new Error(`download ended early: ${fmtMB(got)} of ${fmtMB(total)}`)
      renameSync(part, dest)
      return
    } catch (err) {
      if (signal?.aborted) throw new InstallError('Download cancelled.', 'downloading')
      lastErr = err
      onLog(`download failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  throw new InstallError(`Could not download ${label} from any source (${lastErr instanceof Error ? lastErr.message : String(lastErr)}).`, 'downloading')
}

/** Size reported by the first URL that answers a HEAD request, to recognise a finished download. */
export async function remoteSize(urls: string[], signal?: AbortSignal): Promise<number | null> {
  for (const url of urls) {
    try {
      const res = await fetch(url, { method: 'HEAD', signal, headers: UA, redirect: 'follow' })
      const n = Number(res.headers.get('content-length'))
      if (res.ok && n > 0) return n
    } catch {
      /* next source */
    }
  }
  return null
}

/** Lower-case hex SHA256 of a file, streamed. */
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(file)
      .on('data', (chunk) => h.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

/**
 * Run an NSIS installer silently. Per user: a plain spawn. All users: through
 * PowerShell's RunAs verb, so the person answers the UAC prompt. Returns when
 * the installer process has returned, which for NSIS is before the install
 * has finished; the caller polls for the binary.
 */
export async function runNsis(file: string, args: string[], mode: InstallMode, label: string, onLog: LogFn, timeoutMs: number): Promise<void> {
  onLog(`running ${file} ${args.join(' ')}`)
  if (mode === 'allusers') {
    const list = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(',')
    const ps = `Start-Process -FilePath '${file.replace(/'/g, "''")}' -ArgumentList ${list} -Verb RunAs -Wait`
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: timeoutMs, windowsHide: true })
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      if (/canceled by the user/i.test(m)) throw new InstallError(`The administrator prompt was declined, so ${label} was not installed.`, 'installing')
      throw new InstallError(`The ${label} installer could not be started: ${m.split(/\r?\n/)[0]}`, 'installing')
    }
    return
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(file, args, { stdio: 'ignore', windowsHide: true, detached: false })
      child.on('error', (err) => reject(err))
      child.on('exit', (code) => {
        if (code && code !== 0) reject(new InstallError(`The ${label} installer exited with code ${code}.`, 'installing'))
        else resolve()
      })
    })
  } catch (err) {
    if (err instanceof InstallError) throw err
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EACCES' && code !== 'EPERM') throw new InstallError(`The ${label} installer could not be started: ${err instanceof Error ? err.message : String(err)}`, 'installing')
    // Windows refuses a plain spawn of an installer whose manifest asks for elevation
    // (FreeCAD's asks for "highestAvailable", measured 2026-10-08), even for a per-user
    // install. ShellExecute lets Windows show its administrator prompt instead.
    onLog(`${label}'s installer asks Windows for elevation; relaunching through the shell so the administrator prompt can appear`)
    const list = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(',')
    const ps = `Start-Process -FilePath '${file.replace(/'/g, "''")}' -ArgumentList ${list} -Wait`
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: timeoutMs, windowsHide: true })
    } catch (err2) {
      const m = err2 instanceof Error ? err2.message : String(err2)
      if (/canceled by the user/i.test(m)) throw new InstallError(`The administrator prompt was declined, so ${label} was not installed.`, 'installing')
      throw new InstallError(`The ${label} installer could not be started: ${m.split(/\r?\n/)[0]}`, 'installing')
    }
  }
}
