/**
 * Vendor sign-in, per person and per machine. Each flow runs the vendor's own
 * bundled binary with its home folder pointed inside the app's user data, so
 * the credential lands in the IDE's vendor folder and never in ~/.claude or
 * ~/.codex. Nothing is copied in from elsewhere: the person signs in.
 *
 * - Claude: `claude auth login` opens the browser, then waits for the code the
 *   browser shows to be pasted back. The IDE keeps the process alive and passes
 *   the code through.
 * - Codex: `codex login` opens the browser and listens on a local port; the
 *   login file appears in the IDE's Codex folder when the person finishes.
 *
 * Hidden in the UI until the vendor has approved sign-in for this product; the
 * code path is here so approval is a settings flip, not a build.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { ProviderId } from './events'

const require = createRequire(import.meta.url)
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000

function platformSuffix(): string {
  const plat = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'
  return `${plat}-${process.arch}`
}

/** The Claude Code binary the Agent SDK ships as a platform package. */
export function claudeBinary(): string | null {
  try {
    const pkg = require.resolve(`@anthropic-ai/claude-agent-sdk-${platformSuffix()}/package.json`)
    const bin = join(dirname(pkg), process.platform === 'win32' ? 'claude.exe' : 'claude')
    return existsSync(bin) ? bin : null
  } catch {
    return null
  }
}

/** The Codex CLI binary the Codex SDK depends on, inside its platform package. */
export function codexBinary(): string | null {
  try {
    const pkg = require.resolve(`@openai/codex-${platformSuffix()}/package.json`)
    const vendor = join(dirname(pkg), 'vendor')
    for (const triple of readdirSync(vendor)) {
      const bin = join(vendor, triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex')
      if (existsSync(bin)) return bin
    }
    return null
  } catch {
    return null
  }
}

/** Where each vendor keeps the credential inside its home folder. */
export function credentialPath(provider: ProviderId, homeDir: string): string {
  return join(homeDir, provider === 'anthropic' ? '.credentials.json' : 'auth.json')
}

export function isSignedIn(provider: ProviderId, homeDir: string): boolean {
  return existsSync(credentialPath(provider, homeDir))
}

export interface SignInStart {
  /** What the person should do next, in one or two sentences. */
  message: string
  /** The sign-in page, in case the browser did not open on its own. */
  url: string | null
  /** True when the browser shows a code the person must paste back (Claude). */
  expectsCode: boolean
}

export interface SignInUpdate {
  state: 'waiting' | 'done' | 'failed'
  message: string
  url: string | null
}

/** One sign-in in flight for one provider. */
export class SignInFlow {
  private child: ChildProcess | null = null
  private output = ''
  private url: string | null = null
  private timer: NodeJS.Timeout | null = null
  private finished: SignInUpdate | null = null

  constructor(
    readonly provider: ProviderId,
    private readonly homeDir: string,
    private readonly onUpdate: (u: SignInUpdate) => void,
  ) {}

  start(): Promise<SignInStart> {
    const bin = this.provider === 'anthropic' ? claudeBinary() : codexBinary()
    if (!bin) throw new Error(`The bundled ${this.provider === 'anthropic' ? 'Claude' : 'Codex'} binary was not found. Reinstall the IDE.`)
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (this.provider === 'anthropic') {
      env.CLAUDE_CONFIG_DIR = this.homeDir
      delete env.ANTHROPIC_API_KEY
    } else {
      env.CODEX_HOME = this.homeDir
      delete env.OPENAI_API_KEY
      delete env.CODEX_API_KEY
    }
    const args = this.provider === 'anthropic' ? ['auth', 'login'] : ['login']
    this.child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const onData = (chunk: Buffer) => {
      this.output += chunk.toString()
      const m = /https?:\/\/\S+/.exec(this.output)
      if (m && !this.url) {
        this.url = m[0].replace(/[\s'"`,]+$/, '')
        this.onUpdate({ state: 'waiting', message: 'Finish the sign-in in the browser.', url: this.url })
      }
    }
    this.child.stdout?.on('data', onData)
    this.child.stderr?.on('data', onData)
    this.child.on('exit', (code) => {
      if (this.timer) clearTimeout(this.timer)
      const ok = isSignedIn(this.provider, this.homeDir)
      this.finish(ok ? { state: 'done', message: 'Signed in.', url: this.url } : { state: 'failed', message: `Sign-in ended without a credential (exit code ${code ?? 'unknown'}). ${lastLine(this.output)}`.trim(), url: this.url })
    })
    this.child.on('error', (err) => this.finish({ state: 'failed', message: err.message, url: this.url }))
    this.timer = setTimeout(() => this.cancel('Sign-in timed out after ten minutes.'), SIGN_IN_TIMEOUT_MS)

    // Give the binary a moment to print the URL so the first reply can carry it.
    return new Promise((resolve) => {
      const started = Date.now()
      const tick = () => {
        if (this.url || this.finished || Date.now() - started > 8000) {
          resolve({
            message:
              this.provider === 'anthropic'
                ? 'The browser opened the Claude sign-in. Finish it there, then paste the code it shows into the field below.'
                : 'The browser opened the ChatGPT sign-in. Finish it there; this panel updates when the login is stored.',
            url: this.url,
            expectsCode: this.provider === 'anthropic',
          })
        } else setTimeout(tick, 250)
      }
      tick()
    })
  }

  /** Claude only: the code the browser showed, handed to the waiting process. */
  submitCode(code: string) {
    if (!this.child?.stdin || this.finished) throw new Error('No sign-in is waiting for a code.')
    this.child.stdin.write(code.trim() + '\n')
  }

  cancel(reason = 'Sign-in cancelled.') {
    if (this.finished) return
    this.child?.kill()
    this.finish({ state: isSignedIn(this.provider, this.homeDir) ? 'done' : 'failed', message: reason, url: this.url })
  }

  get isFinished() {
    return this.finished !== null
  }

  private finish(u: SignInUpdate) {
    if (this.finished) return
    this.finished = u
    if (this.timer) clearTimeout(this.timer)
    this.onUpdate(u)
  }
}

/** Forget the credential. Best effort through the vendor's own logout, then the file itself. */
export function signOut(provider: ProviderId, homeDir: string): void {
  const bin = provider === 'anthropic' ? claudeBinary() : codexBinary()
  if (bin) {
    try {
      const env: NodeJS.ProcessEnv = { ...process.env }
      if (provider === 'anthropic') env.CLAUDE_CONFIG_DIR = homeDir
      else env.CODEX_HOME = homeDir
      spawn(bin, provider === 'anthropic' ? ['auth', 'logout'] : ['logout'], { env, stdio: 'ignore', windowsHide: true }).unref()
    } catch {
      /* the file removal below still signs out */
    }
  }
  rmSync(credentialPath(provider, homeDir), { force: true })
}

function lastLine(s: string): string {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines[lines.length - 1] ?? ''
}
