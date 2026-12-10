/**
 * Settings shapes shared with the renderer. The renderer never sees a key or
 * a token, only whether one is stored.
 */
import type { ApprovalMode, AuthMode, ProviderId } from '../agent/events'

/** Which build the main process was bundled as; fixed by `PALLAS_BUILD` at build time. */
export type BuildTag = 'dev' | 'research' | 'public'

export interface PublicSettings {
  provider: ProviderId
  models: Record<ProviderId, string>
  /** The working repo: one folder per tool, each with input/ and output/. */
  workspace: string
  /** Per provider: the person's own API key, or a vendor sign-in. */
  auth: Record<ProviderId, AuthMode>
  /** Sign-in is offered only once the vendor has approved it for this product. */
  signInApproved: Record<ProviderId, boolean>
  /** Per provider: KiCAD tool calls run on their own, or wait for approval (Claude only). */
  approval: Record<ProviderId, ApprovalMode>
  hasKey: Record<ProviderId, boolean>
  /** A sign-in credential is present (a stored token, or the vendor's login file). */
  hasToken: Record<ProviderId, boolean>
  /** The isolated vendor folders under the app's own user data (display only). */
  vendorHome: Record<ProviderId, string>
  /** False when the OS gives us no secure store, in which case keys are refused. */
  secureStorage: boolean
  settingsPath: string
}

export type SettingsPatch = Partial<Pick<PublicSettings, 'provider' | 'models' | 'workspace' | 'auth' | 'approval'>>
