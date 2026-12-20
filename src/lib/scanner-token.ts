// ── Scanner access token (OWASP A01) ──
// On public deployments /api/scanner answers 401 unless the request carries
// the operator-issued SCANNER_ACCESS_TOKEN. Prompt once on a 401 and keep the
// token for this browser tab only (sessionStorage, not localStorage).
const SCANNER_TOKEN_STORAGE_KEY = 'osiris.scannerAccessToken';

function readScannerToken(): string {
  try { return sessionStorage.getItem(SCANNER_TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
}

function writeScannerToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(SCANNER_TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(SCANNER_TOKEN_STORAGE_KEY);
  } catch { /* storage unavailable: token lives for this request only */ }
}

const send = (url: string, token: string) => fetch(url, token ? { headers: { 'X-Scanner-Token': token } } : undefined);

/** Fetch with the saved token, if any, without asking for one. */
export const fetchWithSavedToken = (url: string): Promise<Response> => send(url, readScannerToken());

/** Fetch with the saved token; on a 401, ask for one and try again. */
export async function fetchScanner(url: string): Promise<Response> {
  const stored = readScannerToken();
  const res = await send(url, stored);
  if (res.status !== 401) return res;
  writeScannerToken(null);
  const entered = window.prompt(
    stored
      ? 'The saved scanner access token was rejected. Enter the SCANNER_ACCESS_TOKEN for this OSIRIS instance:'
      : 'This OSIRIS instance requires a scanner access token. Enter the SCANNER_ACCESS_TOKEN issued by its operator:',
  )?.trim();
  if (!entered) return res;
  const retry = await send(url, entered);
  if (retry.status !== 401) writeScannerToken(entered);
  return retry;
}
