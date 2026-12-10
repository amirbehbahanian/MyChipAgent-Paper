/**
 * Settings on disk: `<userData>/settings.json`.
 *
 * Keys and sign-in tokens are the things that must never sit in plaintext.
 * They go through Electron's safeStorage (DPAPI on Windows, Keychain on Mac,
 * the desktop keyring on Linux) and only the ciphertext is written. A
 * credential leaves this machine only in requests to the provider it belongs to.
 *
 * Each vendor harness gets its own home folder under userData
 * (`vendor/claude`, `vendor/codex`), so the IDE never reads or writes the
 * person's own ~/.claude or ~/.codex. Credentials are therefore per person and
 * per machine, and the two providers are signed in independently.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import type { ApprovalMode, AuthMode, ProviderId } from '../agent/events'
import { isSignedIn } from '../agent/auth'
import type { AuthConfig } from '../agent/session'
import type { BuildTag, PublicSettings, SettingsPatch } from './types'

interface StoredSettings {
  provider: ProviderId
  models: Record<ProviderId, string>
  workspace: string
  auth: Record<ProviderId, AuthMode>
  approval: Record<ProviderId, ApprovalMode>
  signInApproved: Record<ProviderId, boolean>
  /** base64 of safeStorage ciphertext, per provider. */
  keys: Partial<Record<ProviderId, string>>
}

export const TOOL_FOLDERS = ['kicad', 'freecad', 'ngspice', 'elmer', 'openems'] as const
export const PROVIDERS: ProviderId[] = ['anthropic', 'openai']

/** The Codex default is what its CLI picked on its own in the phase 0b probe (2026-10-05). */
export const DEFAULT_MODELS: Record<ProviderId, string> = { anthropic: 'claude-opus-5-5', openai: 'gpt-6.1-sol' }

/**
 * Which build this is, fixed when the main process is bundled
 * (`PALLAS_BUILD` at `npm run build` / `npm run dist`, see electron.vite.config.ts):
 * `dev` from the tree, `research` for the installer Amir runs the paper's
 * experiments through, `public` for the installer on the paper repo's release.
 */
export const BUILD_TAG: BuildTag = __PALLAS_BUILD__

/**
 * Which vendor sign-ins a build offers on its own, before any stored approval.
 * Development and the research build show both (Amir, 2026-10-08: the people
 * building and testing the IDE need the sign-in paths every day, and nothing
 * ships with them until the vendors approve). The public build (Amir,
 * 2026-11-07) keeps the Codex sign-in and drops the Claude one; Claude works by
 * API key there. The per-vendor flags stored in settings.json are OR-ed in, so a
 * later approval is still a settings flip, not a build.
 */
const OFFERED_SIGN_IN: Record<BuildTag, Record<ProviderId, boolean>> = {
  dev: { anthropic: true, openai: true },
  research: { anthropic: true, openai: true },
  public: { anthropic: false, openai: true },
}

export class SettingsStore {
  private data: StoredSettings
  readonly path: string
  readonly userData: string

  constructor() {
    this.userData = app.getPath('userData')
    this.path = join(this.userData, 'settings.json')
    this.data = {
      provider: 'anthropic',
      models: { ...DEFAULT_MODELS },
      workspace: join(app.getPath('documents'), 'Pallas14'),
      auth: { anthropic: 'api_key', openai: 'api_key' },
      approval: { anthropic: 'auto', openai: 'auto' },
      signInApproved: { anthropic: false, openai: false },
      keys: {},
    }
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<StoredSettings>
      this.data = {
        ...this.data,
        ...raw,
        models: { ...this.data.models, ...(raw.models ?? {}) },
        auth: { ...this.data.auth, ...(raw.auth ?? {}) },
        approval: { ...this.data.approval, ...(raw.approval ?? {}) },
        signInApproved: { ...this.data.signInApproved, ...(raw.signInApproved ?? {}) },
        keys: raw.keys ?? {},
      }
    } catch {
      /* first run */
    }
    this.ensureWorkspace()
    this.ensureVendorHomes()
  }

  private save() {
    mkdirSync(join(this.path, '..'), { recursive: true })
    writeFileSync(this.path, JSON.stringify(this.data, null, 2))
  }

  /** Create the tool folders the explorer shows, whether or not a tool has run. */
  ensureWorkspace() {
    try {
      for (const t of TOOL_FOLDERS) {
        mkdirSync(join(this.data.workspace, t, 'input'), { recursive: true })
        mkdirSync(join(this.data.workspace, t, 'output'), { recursive: true })
      }
    } catch {
      /* reported through the explorer when it fails to list */
    }
  }

  /** CLAUDE_CONFIG_DIR and CODEX_HOME, inside the app's own user data. */
  vendorHome(provider: ProviderId): string {
    return join(this.userData, 'vendor', provider === 'anthropic' ? 'claude' : 'codex')
  }

  ensureVendorHomes() {
    for (const p of PROVIDERS) mkdirSync(this.vendorHome(p), { recursive: true })
  }

  get secureStorageAvailable(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  private hasKey(p: ProviderId): boolean {
    const envKey = p === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY ?? process.env.CODEX_API_KEY
    // A key in the environment counts too; it is the developer fallback the backend uses.
    return Boolean(this.data.keys[p] || envKey)
  }

  /** The credential the person's own sign-in left in the vendor's home folder. */
  private hasToken(p: ProviderId): boolean {
    return isSignedIn(p, this.vendorHome(p))
  }

  public(): PublicSettings {
    return {
      provider: this.data.provider,
      models: { ...this.data.models },
      workspace: this.data.workspace,
      // The effective mode: a sign-in this build does not offer reads as the API key.
      auth: { anthropic: this.signInOffered('anthropic') ? this.data.auth.anthropic : 'api_key', openai: this.signInOffered('openai') ? this.data.auth.openai : 'api_key' },
      signInApproved: { anthropic: this.signInOffered('anthropic'), openai: this.signInOffered('openai') },
      approval: { ...this.data.approval },
      hasKey: { anthropic: this.hasKey('anthropic'), openai: this.hasKey('openai') },
      hasToken: { anthropic: this.hasToken('anthropic'), openai: this.hasToken('openai') },
      vendorHome: { anthropic: this.vendorHome('anthropic'), openai: this.vendorHome('openai') },
      secureStorage: this.secureStorageAvailable,
      settingsPath: this.path,
    }
  }

  update(patch: SettingsPatch): PublicSettings {
    if (patch.provider) this.data.provider = patch.provider
    if (patch.models) this.data.models = { ...this.data.models, ...patch.models }
    if (patch.auth) this.data.auth = { ...this.data.auth, ...patch.auth }
    if (patch.approval) this.data.approval = { ...this.data.approval, ...patch.approval }
    if (patch.workspace && patch.workspace !== this.data.workspace) {
      this.data.workspace = patch.workspace
      this.ensureWorkspace()
    }
    this.save()
    return this.public()
  }

  private encrypt(value: string, what: string): string {
    if (!this.secureStorageAvailable) {
      throw new Error(`This system has no secure store available, so the ${what} was not saved.`)
    }
    const trimmed = value.trim()
    if (!trimmed) throw new Error(`The ${what} is empty.`)
    return safeStorage.encryptString(trimmed).toString('base64')
  }

  private decrypt(enc: string | undefined): string | null {
    if (!enc || !this.secureStorageAvailable) return null
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'))
    } catch {
      return null
    }
  }

  setKey(provider: ProviderId, key: string): PublicSettings {
    this.data.keys[provider] = this.encrypt(key, 'key')
    this.save()
    return this.public()
  }

  clearKey(provider: ProviderId): PublicSettings {
    delete this.data.keys[provider]
    this.save()
    return this.public()
  }

  /** Main-process only. Never send the result over IPC. */
  getKey(provider: ProviderId): string | null {
    return this.decrypt(this.data.keys[provider])
  }

  /** The credential the backend should use for a provider, or null with a reason. */
  /** Whether this build, or a stored approval, offers the vendor's sign-in at all. */
  signInOffered(provider: ProviderId): boolean {
    return OFFERED_SIGN_IN[BUILD_TAG][provider] || this.data.signInApproved[provider]
  }

  authFor(provider: ProviderId): { auth: AuthConfig } | { error: string } {
    const who = provider === 'anthropic' ? 'Anthropic' : 'OpenAI'
    // A build that does not offer the sign-in never runs on a token, even one left
    // by another build in the shared user-data folder.
    if (this.data.auth[provider] === 'sign_in' && this.signInOffered(provider)) {
      if (!this.hasToken(provider)) return { error: `Not signed in to ${who}. Sign in under Settings, or switch to an API key.` }
      return { auth: { mode: 'sign_in' } }
    }
    const key =
      this.getKey(provider) ??
      (provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY ?? process.env.CODEX_API_KEY) ??
      null
    if (!key) return { error: `No ${who} API key is stored. Add one in Settings.` }
    return { auth: { mode: 'api_key', apiKey: key } }
  }

  get provider(): ProviderId {
    return this.data.provider
  }

  get model(): string {
    return this.data.models[this.data.provider]
  }

  get workspace(): string {
    return this.data.workspace
  }

  approvalFor(provider: ProviderId): ApprovalMode {
    return this.data.approval[provider]
  }
}
