/**
 * Log an exception from a route handler server-side, without handing it to the
 * client. Exception messages from fetch/DNS/upstream SDKs can contain internal
 * hostnames, resolver answers, URLs with keys or stack-ish detail (CWE-209), so
 * routes return a fixed, generic error and keep the cause in the server log.
 */
export function logRouteError(scope: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.warn(`[OSIRIS] ${scope} failed: ${message.slice(0, 500)}`);
}
