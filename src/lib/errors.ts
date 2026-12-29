/**
 * Log an exception from a route handler server-side, without handing it to the
 * client. Exception messages from fetch/DNS/upstream SDKs can contain internal
 * hostnames, resolver answers, URLs with keys or stack-ish detail (CWE-209), so
 * routes return a fixed, generic error and keep the cause in the server log.
 */
export function logRouteError(scope: string, err: unknown): void {
  // On one line: a message can quote the request, and a line break in it would let
  // a caller write log entries of their own (CWE-117).
  const message = (err instanceof Error ? err.message : String(err)).replace(/[\r\n]+/g, ' ');
  console.warn(`[OSIRIS] ${scope} failed: ${message.slice(0, 500)}`);
}
