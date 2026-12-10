/**
 * Errors thrown in the main process reach the window wrapped by Electron as
 * "Error invoking remote method 'x': Error: <message>". The person only needs
 * the message.
 */
export function errText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '')
}
