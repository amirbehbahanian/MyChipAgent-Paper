import type { AgentBackend, BackendConfig } from '../session'
import { ClaudeBackend } from './claude'
import { CodexBackend } from './codex'

/** Pick the vendor harness for the configured provider. */
export function createBackend(cfg: BackendConfig): AgentBackend {
  return cfg.provider === 'anthropic' ? new ClaudeBackend(cfg) : new CodexBackend(cfg)
}
