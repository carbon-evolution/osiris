/**
 * Input bounds for the AI routes (/api/ai/analyze, /api/ai/briefing). Their
 * request body becomes a Gemini prompt, billed to the operator's key when the
 * caller sends none, so size is capped before parsing (issue #102).
 */

/** Largest accepted request body. The dashboard's real context is well under 100 KB. */
export const MAX_AI_BODY_BYTES = 1_000_000;
/** Longest accepted analyst question. */
export const MAX_AI_QUERY_CHARS = 4_000;

export type BodyResult<T> =
  | { ok: true; body: T }
  | { ok: false; status: 400 | 413; error: string; code: string };

/** Read and parse a JSON body, refusing anything over `maxBytes` (413) or not JSON (400). */
export async function readJsonBody<T>(req: Request, maxBytes = MAX_AI_BODY_BYTES): Promise<BodyResult<T>> {
  const tooLarge = { ok: false as const, status: 413 as const, error: 'Request body too large.', code: 'BODY_TOO_LARGE' };
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return tooLarge;

  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON in request body.', code: 'INVALID_BODY' };
  }
  if (new TextEncoder().encode(text).length > maxBytes) return tooLarge;

  try {
    const body = JSON.parse(text) as T;
    if (!body || typeof body !== 'object') throw new Error('not an object');
    return { ok: true, body };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON in request body.', code: 'INVALID_BODY' };
  }
}
