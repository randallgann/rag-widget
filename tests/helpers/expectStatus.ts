import type { Response } from 'supertest';

/**
 * TEST_FLAKES R4/R7: a status assertion that says why. On a mismatch it fails with the status, the request, the
 * content type, the request id and the body text (first 600 characters), so an intermittent failure names its source
 * in the run's output: both routers' catch-all 404s say "No such endpoint: METHOD originalUrl".
 */
export function expectStatus(res: Response, code: number): void {
  if (res.status === code) return;
  const req = (res as unknown as { req?: { method?: string; path?: string } }).req;
  const body = res.text !== undefined && res.text !== '' ? res.text : JSON.stringify(res.body ?? null);
  throw new Error(`expected HTTP ${code}, got ${res.status} for ${req?.method ?? '?'} ${req?.path ?? '?'}; `
    + `content-type=${res.headers['content-type'] ?? '-'} x-request-id=${res.headers['x-request-id'] ?? '-'}; `
    + `body=${(body ?? '').slice(0, 600)}`);
}
