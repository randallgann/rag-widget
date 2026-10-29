import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import type { Request, Response } from 'express';
import { wellKnownX402, wellKnownX402Body } from '../../../../src/api/controllers/x402WellKnownController';
import { x402Env, PAY_TO } from '../../../helpers/x402Fixtures';

/** T3-P4 (R9): GET /.well-known/x402. */

function call(method: string, env: NodeJS.ProcessEnv) {
  const saved = { ...process.env };
  process.env = { ...env };
  const out: { status: number; headers: Record<string, string>; body?: unknown } = { status: 200, headers: {} };
  const res = {
    setHeader: (k: string, v: string) => { out.headers[k] = v; },
    status(s: number) { out.status = s; return res; },
    json(b: unknown) { out.body = b; return res; },
  } as unknown as Response;
  try {
    wellKnownX402({ method } as Request, res);
  } finally {
    process.env = saved;
  }
  return out;
}

describe('/.well-known/x402', () => {
  it('configured: both paid resources with network, asset and payTo; cached 5 minutes', () => {
    const out = call('GET', x402Env());
    expect(out.status).toBe(200);
    expect(out.headers['Cache-Control']).toBe('public, max-age=300');
    expect(out.body).toEqual({
      version: 2,
      resources: [
        expect.objectContaining({ url: 'https://llmexpert.test/v1/transcribe', method: 'POST', network: 'eip155:84532', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', payTo: PAY_TO }),
        expect.objectContaining({ url: 'https://llmexpert.test/v1/collections/{id}/query', method: 'POST' }),
      ],
    });
  });

  it('TC3: a configured house-collection search is listed too; an unconfigured one never is', () => {
    const listed = wellKnownX402Body({ ...x402Env(), TALKS_COLLECTION_ID: '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f' }).resources;
    expect(listed.map(r => r.url)).toEqual([
      'https://llmexpert.test/v1/transcribe', 'https://llmexpert.test/v1/collections/{id}/query', 'https://llmexpert.test/v1/search/talks',
    ]);
    expect(listed[2]).toMatchObject({ method: 'POST', network: 'eip155:84532', payTo: PAY_TO, description: expect.stringContaining('conference talks') });
    expect(wellKnownX402Body({ ...x402Env(), TALKS_COLLECTION_ID: 'not-a-uuid' }).resources.map(r => r.url)).not.toContain('https://llmexpert.test/v1/search/talks');
    expect(wellKnownX402Body({ ...x402Env({ X402_ENABLED: 'false' }), TALKS_COLLECTION_ID: '4282d397-a7f1-4e9f-bd3a-cdb4fc81887f' }).resources).toEqual([]);
  });

  it.each([
    ['x402 disabled', { X402_ENABLED: 'false' }],
    ['misconfigured (no pay-to)', { X402_PAY_TO: undefined }],
    ['misconfigured (CDP without key)', { X402_NETWORK: 'eip155:8453' }],
  ])('%s: resources [] (never advertise a price we cannot take)', (_label, overrides) => {
    expect(wellKnownX402Body(x402Env(overrides))).toEqual({ version: 2, resources: [] });
  });

  it.each([['POST'], ['PUT'], ['DELETE']])('%s -> 405 with Allow', (method) => {
    const out = call(method, x402Env());
    expect(out.status).toBe(405);
    expect(out.headers.Allow).toBe('GET, HEAD');
  });

  it('is registered in app.ts before the SPA fallback (which keeps serving the dashboard pages)', () => {
    const app = fs.readFileSync(path.resolve(__dirname, '../../../../src/app.ts'), 'utf8');
    const wk = app.indexOf("app.all('/.well-known/x402', wellKnownX402);");
    const spa = app.indexOf("app.get(['/', '/dashboard'");
    expect(wk).toBeGreaterThan(-1);
    expect(wk).toBeLessThan(spa);
    expect(app.slice(spa, spa + 400)).toContain("'/settings'"); // fallback list unchanged
  });
});
