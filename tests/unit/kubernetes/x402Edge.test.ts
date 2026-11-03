import { describe, it, expect } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';

/**
 * T3-P4: the x402 edge as declared in git (no cluster): the APISIX route files, apply-config.sh
 * (--dry-run), the kustomize overlay and both ingress files. Nothing is applied anywhere.
 * T4-P3 adds the keyed/keyless /mcp split (R4, R8).
 */

const ROOT = path.resolve(__dirname, '../../..');
const ROUTES = path.join(ROOT, 'kubernetes/base/apisix/routes');
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(ROUTES, f), 'utf8'));
const pay = load('v1-x402-pay.json');
const read = load('v1-x402-read.json');
const wellKnown = load('well-known.json');
const keyed = load('v1-api.json');
const mcpKeyless = load('mcp-shim.json');
const mcpKeyed = load('mcp-shim-keyed.json');
const EIGHT = ['X-LLM-Key-Id', 'X-LLM-Public-Key-Id', 'X-LLM-Owner', 'X-LLM-Scopes', 'X-LLM-Channels', 'X-LLM-Rate-Limit', 'X-LLM-Budget', 'X-RateLimit-Remaining'];

describe('route files', () => {
  it('the keyed v1-api route is byte-for-byte unchanged from the P3 head', () => {
    const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROUTES, f))).digest('hex');
    expect(sha('v1-api.json')).toBe('0f73e71e5f7a63c68b3ee105c4cf46e9a74c7018dc741b79c7c927d1bf25bafe');
  });

  // T4-P3 (R4): /mcp splits into a keyed route (a bearer, priority 10) and the keyless catch-all,
  // both per client address after real-ip.
  it.each([['keyless', mcpKeyless, 60], ['keyed', mcpKeyed, 1200]])('/mcp %s: real-ip from the ingress CIDR, %i/min per address, JSON-RPC 429, shim upstream, no auth', (_l, route, perMinute) => {
    expect(route.uris).toEqual(['/mcp', '/mcp/*']);
    expect(route.plugins['real-ip']).toEqual({ source: 'http_x_forwarded_for', trusted_addresses: ['__INGRESS_CIDR__'], recursive: true });
    expect(route.plugins['limit-count']).toMatchObject({ count: perMinute, key_type: 'var', key: 'remote_addr', time_window: 60, rejected_code: 429, policy: 'redis', allow_degradation: true });
    expect(JSON.parse(route.plugins['limit-count'].rejected_msg)).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 }, id: null });
    expect(route.plugins['forward-auth']).toBeUndefined();
    expect(route.plugins['proxy-rewrite']).toBeUndefined();
    expect(route.upstream.nodes).toEqual({ 'mcp-shim-svc:8090': 1 });
    expect(route.desc.length).toBeLessThanOrEqual(256);
  });

  it('/mcp keyless is the catch-all (no vars, default priority); keyed takes a bearer at priority 10', () => {
    expect(mcpKeyless.name).toBe('mcp-shim');
    expect(mcpKeyless.vars).toBeUndefined();
    expect(mcpKeyless.priority).toBeUndefined();
    expect(mcpKeyed.name).toBe('mcp-shim-keyed');
    expect(mcpKeyed.priority).toBe(10);
    expect(mcpKeyed.vars).toEqual([['http_authorization', '~*', '^bearer\\s+\\S']]);
  });

  it('/mcp keyed and keyless differ only in name, desc, priority, vars and the per-minute count', () => {
    const strip = (r: Record<string, unknown>) => {
      const { name: _n, desc: _d, priority: _p, vars: _v, plugins, ...rest } = r as { plugins: Record<string, Record<string, unknown>> } & Record<string, unknown>;
      return { ...rest, plugins: { ...plugins, 'limit-count': { ...plugins['limit-count'], count: 0 } } };
    };
    expect(strip(mcpKeyed)).toEqual(strip(mcpKeyless));
  });

  it('/mcp: the keyed bearer regex (~* is case-insensitive) admits a bearer with a value, nothing else', () => {
    const re = new RegExp(mcpKeyed.vars[0][2], 'i');
    for (const h of ['Bearer llm_live_k_s', 'bearer ct_abc', 'BEARER  x']) expect(re.test(h)).toBe(true);
    for (const h of ['', 'Bearer', 'Bearer ', 'Basic dXNlcjpwYXNz', 'Token abc', 'xBearer abc']) expect(re.test(h)).toBe(false);
  });

  it.each([['pay', pay], ['read', read]])('%s: priority over the keyed route, only without X-API-Key, NO forward-auth', (_l, route) => {
    expect(route.priority).toBe(10);
    expect(keyed.priority ?? 0).toBeLessThan(route.priority);
    expect(route.vars[0]).toEqual(['http_x_api_key', '!', '~~', '.+']);
    expect(route.plugins['forward-auth']).toBeUndefined();
    expect(route.desc.length).toBeLessThanOrEqual(256);
  });

  it.each([['pay', pay], ['read', read]])('%s: real-ip from the ingress CIDR, per-address limit, header hygiene, request-id, prometheus', (_l, route) => {
    expect(route.plugins['real-ip']).toEqual({ source: 'http_x_forwarded_for', trusted_addresses: ['__INGRESS_CIDR__'], recursive: true });
    expect(route.plugins['limit-count']).toMatchObject({ key_type: 'var', key: 'remote_addr', time_window: 60, rejected_code: 429, policy: 'redis', allow_degradation: true });
    expect(JSON.parse(route.plugins['limit-count'].rejected_msg)).toMatchObject({ status: 429, title: 'Too many requests' });
    expect(route.plugins['proxy-rewrite'].headers.set).toEqual({ 'X-Gateway-Secret': '__GATEWAY_SECRET__', 'X-LLM-Auth-Mode': 'x402' });
    expect(route.plugins['proxy-rewrite'].headers.remove).toEqual(EIGHT);
    expect(route.plugins['proxy-rewrite'].headers.remove).toEqual(keyed.plugins['proxy-rewrite'].headers.remove);
    expect(route.plugins['request-id']).toEqual(keyed.plugins['request-id']);
    expect(route.plugins.prometheus).toEqual({ prefer_name: true });
    expect(route.upstream.nodes).toEqual({ 'api-service:3001': 1 });
  });

  it('pay (R15, TC3): POST/OPTIONS on exactly the paid paths, 10/min, payment CORS, read timeout 90 s for settle', () => {
    expect(pay.methods).toEqual(['POST', 'OPTIONS']);
    expect(pay.plugins['limit-count'].count).toBe(10);
    expect(pay.upstream.timeout.read).toBe(90);
    expect(pay.plugins.cors).toMatchObject({
      allow_methods: 'POST,OPTIONS',
      allow_headers: 'PAYMENT-SIGNATURE,Content-Type,X-Request-Id,Idempotency-Key',
      expose_headers: 'PAYMENT-REQUIRED,PAYMENT-RESPONSE,Retry-After,X-Request-Id',
    });
    const re = new RegExp(pay.vars[1][2]);
    expect(pay.vars[1].slice(0, 2)).toEqual(['uri', '~~']);
    for (const p of ['/v1/transcribe', '/v1/collections/abc/query', '/v1/search/talks', '/v1/search/talks/']) expect(re.test(p)).toBe(true);
    for (const p of ['/v1/collections/abc', '/v1/collections/abc/sources', '/v1/collections/abc/query/x', '/v1/transcribe/x', '/v1/query', '/v1/search', '/v1/search/', '/v1/search/talks/x']) expect(re.test(p)).toBe(false);
    // TC3: the search paths are under a uri prefix of the route, so APISIX reaches the regex at all
    expect(pay.uris).toEqual(['/v1/transcribe', '/v1/collections/*', '/v1/search/*']);
    const prefixes = pay.uris.map((u: string) => u.replace(/\*$/, ''));
    expect(prefixes.some((x: string) => '/v1/search/talks'.startsWith(x))).toBe(true);
  });

  it('read (R12/R15): GET/OPTIONS on exactly the six token paths, 60/min, Authorization CORS (bearer ct_, R13)', () => {
    expect(read.methods).toEqual(['GET', 'OPTIONS']);
    expect(read.plugins['limit-count'].count).toBe(60);
    expect(read.plugins.cors).toMatchObject({ allow_methods: 'GET,OPTIONS', allow_headers: 'Authorization,Content-Type,X-Request-Id', expose_headers: 'Retry-After,X-Request-Id' });
    const re = new RegExp(read.vars[1][2]);
    for (const p of ['/v1/jobs/j1', '/v1/collections/c1', '/v1/channels/c1', '/v1/channels/c1/sources', '/v1/sources/s1', '/v1/videos/abcdefghijk/transcript']) {
      expect(re.test(p)).toBe(true);
    }
    for (const p of ['/v1/collections/c1/query', '/v1/collections', '/v1/usage', '/v1/channels', '/v1/videos/abc', '/v1/collections/c1/sources']) {
      expect(re.test(p)).toBe(false);
    }
    // every regex-admitted path is under one of the route's uri prefixes
    const prefixes = read.uris.map((u: string) => u.replace(/\*$/, ''));
    for (const p of ['/v1/jobs/j1', '/v1/videos/abcdefghijk/transcript']) expect(prefixes.some((x: string) => p.startsWith(x))).toBe(true);
  });

  it('pay and read never both match one request (methods + path regexes are disjoint)', () => {
    const payRe = new RegExp(pay.vars[1][2]);
    const readRe = new RegExp(read.vars[1][2]);
    for (const p of ['/v1/transcribe', '/v1/collections/c1/query', '/v1/collections/c1', '/v1/jobs/j1', '/v1/search/talks']) {
      expect(payRe.test(p) && readRe.test(p)).toBe(false);
    }
  });

  it('well-known: GET/OPTIONS, no auth, 60/min per address, real-ip, no gateway secret', () => {
    expect(wellKnown.uris).toEqual(['/.well-known/x402']);
    expect(wellKnown.methods).toEqual(['GET', 'OPTIONS']);
    expect(wellKnown.plugins['forward-auth']).toBeUndefined();
    expect(wellKnown.plugins['proxy-rewrite']).toBeUndefined();
    expect(wellKnown.plugins['limit-count']).toMatchObject({ count: 60, key: 'remote_addr' });
    expect(wellKnown.plugins['real-ip'].trusted_addresses).toEqual(['__INGRESS_CIDR__']);
  });

  it('placeholders appear only where expected', () => {
    const text = (f: string) => fs.readFileSync(path.join(ROUTES, f), 'utf8');
    const count = (s: string, needle: string) => s.split(needle).length - 1;
    expect([count(text('v1-x402-pay.json'), '__GATEWAY_SECRET__'), count(text('v1-x402-read.json'), '__GATEWAY_SECRET__'), count(text('well-known.json'), '__GATEWAY_SECRET__')]).toEqual([1, 1, 0]);
    expect([count(text('v1-x402-pay.json'), '__INGRESS_CIDR__'), count(text('v1-x402-read.json'), '__INGRESS_CIDR__'), count(text('well-known.json'), '__INGRESS_CIDR__')]).toEqual([1, 1, 1]);
    expect(count(text('v1-api.json'), '__INGRESS_CIDR__')).toBe(0);
    // the /mcp routes resolve the client (one CIDR each) and never inject the gateway secret
    expect([count(text('mcp-shim.json'), '__INGRESS_CIDR__'), count(text('mcp-shim-keyed.json'), '__INGRESS_CIDR__')]).toEqual([1, 1]);
    expect([count(text('mcp-shim.json'), '__GATEWAY_SECRET__'), count(text('mcp-shim-keyed.json'), '__GATEWAY_SECRET__')]).toEqual([0, 0]);
  });
});

// Issue #4: limit-count wraps rejected_msg as {"error_msg": "<string>"} with no Retry-After, so each
// route rewrites its own 429 (D1: Retry-After = the 60 s window; D2: rejected_msg stays as the fallback).
// v1-api is the exception (R3, option A): its 429 is usually the app's per-key one, relayed by
// forward-auth with the real Retry-After, and a status-429 rewrite would overwrite it.
describe('429 bodies (issue #4)', () => {
  const RATE_LIMITED = { type: 'https://api.llmexpert.io/errors/rate-limited', title: 'Too many requests', status: 429 };
  const routes: Array<[string, ReturnType<typeof load>]> = fs.readdirSync(ROUTES).filter(f => f.endsWith('.json')).sort().map(f => [f, load(f)]);
  const limited = routes.filter(([, r]) => r.plugins['limit-count']);
  const rewritten = limited.filter(([f]) => f !== 'v1-api.json');

  it('every limit-count route except v1-api rewrites its 429, and v1-api has no rewrite', () => {
    expect(limited.map(([f]) => f)).toEqual(['mcp-shim-keyed.json', 'mcp-shim.json', 'v1-api.json', 'v1-x402-pay.json', 'v1-x402-read.json', 'well-known.json']);
    for (const [, route] of rewritten) {
      expect(route.plugins['response-rewrite']).toBeDefined();
    }
    expect(keyed.plugins['response-rewrite']).toBeUndefined();
  });

  it.each(rewritten)('%s: fires only on status 429, Retry-After is the window, rejected_msg kept', (_f, route) => {
    const rewrite = route.plugins['response-rewrite'];
    const limit = route.plugins['limit-count'];
    expect(rewrite.vars).toEqual([['status', '==', 429]]);
    expect(limit.rejected_code).toBe(429);
    expect(rewrite.headers.set['Retry-After']).toBe(String(limit.time_window));
    expect(Object.keys(rewrite.headers)).toEqual(['set']);
    expect(Object.keys(rewrite.headers.set).sort()).toEqual(['Content-Type', 'Retry-After']);
    expect(typeof limit.rejected_msg).toBe('string');
    expect(Object.keys(route.plugins).indexOf('response-rewrite')).toBe(Object.keys(route.plugins).indexOf('limit-count') + 1);
  });

  it.each(rewritten.filter(([, r]) => r.uris.includes('/mcp')))('%s: a JSON-RPC error as application/json, the rejected_msg text', (_f, route) => {
    const rewrite = route.plugins['response-rewrite'];
    expect(rewrite.headers.set['Content-Type']).toBe('application/json');
    expect(JSON.parse(rewrite.body)).toEqual({ jsonrpc: '2.0', error: { code: -32000, message: expect.any(String) }, id: null });
    expect(rewrite.body).toBe(route.plugins['limit-count'].rejected_msg);
  });

  it.each(rewritten.filter(([, r]) => !r.uris.includes('/mcp')))('%s: the rate-limited problem as application/problem+json, detail in step with rejected_msg', (_f, route) => {
    const rewrite = route.plugins['response-rewrite'];
    expect(rewrite.headers.set['Content-Type']).toBe('application/problem+json');
    const body = JSON.parse(rewrite.body);
    // R1 no: no retry_after member (the header carries it); no instance (a static body has no request id)
    expect(body).toEqual({ ...RATE_LIMITED, detail: expect.any(String) });
    expect(body.detail).toBe(JSON.parse(route.plugins['limit-count'].rejected_msg).detail);
  });
});

describe('apply-config.sh', () => {
  const script = path.join(ROOT, 'kubernetes/base/apisix/apply-config.sh');
  const run = (env: Record<string, string>) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'apisix-render-'));
    const r = spawnSync('sh', [script, '--dry-run', out], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' });
    return { out, ...r };
  };

  it('applies exactly six routes', () => {
    const lines = fs.readFileSync(script, 'utf8').split('\n').filter(l => /^apply "/.test(l));
    expect(lines.map(l => l.split('"')[1])).toEqual(['routes/v1-api', 'routes/mcp-shim', 'routes/mcp-shim-keyed', 'routes/v1-x402-pay', 'routes/v1-x402-read', 'routes/well-known-x402']);
  });

  it('--dry-run renders valid JSON for all six, both placeholders substituted, no admin API needed', () => {
    const r = run({ V1_GATEWAY_SHARED_SECRET: 'test-secret_1', APISIX_TRUSTED_INGRESS_CIDR: '10.42.0.0/24' });
    expect(r.status).toBe(0);
    const files = fs.readdirSync(r.out).sort();
    expect(files).toEqual(['mcp-shim-keyed.json', 'mcp-shim.json', 'v1-api.json', 'v1-x402-pay.json', 'v1-x402-read.json', 'well-known-x402.json']);
    for (const f of files) {
      const text = fs.readFileSync(path.join(r.out, f), 'utf8');
      expect(text).not.toMatch(/__[A-Z_]+__/);
      JSON.parse(text);
    }
    const payOut = JSON.parse(fs.readFileSync(path.join(r.out, 'v1-x402-pay.json'), 'utf8'));
    expect(payOut.plugins['real-ip'].trusted_addresses).toEqual(['10.42.0.0/24']);
    expect(payOut.plugins['proxy-rewrite'].headers.set['X-Gateway-Secret']).toBe('test-secret_1');
    for (const f of ['mcp-shim.json', 'mcp-shim-keyed.json']) {
      expect(JSON.parse(fs.readFileSync(path.join(r.out, f), 'utf8')).plugins['real-ip'].trusted_addresses).toEqual(['10.42.0.0/24']);
    }
    // issue #4: the 429 rewrite renders unchanged (no placeholder inside it)
    for (const [src, f] of [['mcp-shim.json', 'mcp-shim.json'], ['mcp-shim-keyed.json', 'mcp-shim-keyed.json'], ['v1-x402-pay.json', 'v1-x402-pay.json'], ['v1-x402-read.json', 'v1-x402-read.json'], ['well-known.json', 'well-known-x402.json']]) {
      expect(JSON.parse(fs.readFileSync(path.join(r.out, f), 'utf8')).plugins['response-rewrite']).toEqual(load(src).plugins['response-rewrite']);
    }
    fs.rmSync(r.out, { recursive: true, force: true });
  });

  it.each([['REPLACE_WITH_NODE_POD_CIDR'], ['10.0.0.0/8 & touch x'], ['10.0.0.0/8/8'], ['10.0.0.0/8,10.1.0.0/16'], ['']])('refuses APISIX_TRUSTED_INGRESS_CIDR %p (the ConfigMap placeholder included)', (cidr) => {
    const r = run({ V1_GATEWAY_SHARED_SECRET: 'test-secret', APISIX_TRUSTED_INGRESS_CIDR: cidr });
    expect(r.status).not.toBe(0);
    expect(fs.readdirSync(r.out)).toHaveLength(0);
    fs.rmSync(r.out, { recursive: true, force: true });
  });

  it('accepts an IPv6 CIDR and a single address', () => {
    for (const cidr of ['fd00:10:42::/56', '10.42.0.7']) {
      const r = run({ V1_GATEWAY_SHARED_SECRET: 'test-secret', APISIX_TRUSTED_INGRESS_CIDR: cidr });
      expect(r.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(path.join(r.out, 'v1-x402-read.json'), 'utf8')).plugins['real-ip'].trusted_addresses).toEqual([cidr]);
      fs.rmSync(r.out, { recursive: true, force: true });
    }
  });
});

describe('ingress (both files) and the overlay', () => {
  it.each([['kubernetes/ingress.yml'], ['kubernetes/overlays/production/ingress-prod.yaml']])('%s routes /.well-known/x402 to the gateway BEFORE the / catch-all', (file) => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
    const wk = text.indexOf('- path: /.well-known/x402');
    const catchAll = text.indexOf('- path: /\n');
    expect(wk).toBeGreaterThan(-1);
    expect(wk).toBeLessThan(catchAll);
    expect(text.slice(wk, wk + 220)).toMatch(/name: apisix-gateway-svc[\s\S]*number: 9080/);
  });

  // T3 live rework 1: the 402's response headers overflowed nginx's 4k default at both layers.
  it.each([['kubernetes/ingress.yml'], ['kubernetes/overlays/production/ingress-prod.yaml']])('%s: rag-widget-ingress (which carries /v1 and /.well-known/x402) sets proxy-buffer-size 16k', (file) => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
    const doc = text.split(/^---$/m).find(d => /\n {2}name: rag-widget-ingress\n/.test(d))!;
    const annotations = doc.slice(doc.indexOf('  annotations:'), doc.indexOf('\nspec:'));
    expect(annotations).toMatch(/\n {4}nginx\.ingress\.kubernetes\.io\/proxy-buffer-size: "16k"\n/);
    expect(doc).toMatch(/- path: \/v1\n/);
    expect(doc).toMatch(/- path: \/\.well-known\/x402\n/);
  });

  it('APISIX config.yaml raises the upstream response-header buffers in the server-block snippet (16k / 4 16k / 32k)', () => {
    const text = fs.readFileSync(path.join(ROOT, 'kubernetes/base/apisix/config.yaml'), 'utf8');
    const block = text.slice(text.indexOf('\nnginx_config:\n'));
    expect(block).toMatch(/\n {2}http_server_configuration_snippet: \|\n {4}proxy_buffer_size 16k;\n {4}proxy_buffers 4 16k;\n {4}proxy_busy_buffers_size 32k;\n {2}http:\n/);
  });

  it('the base configMapGenerator ships all six route files', () => {
    const text = fs.readFileSync(path.join(ROOT, 'kubernetes/base/kustomization.yaml'), 'utf8');
    for (const f of ['v1-api.json', 'mcp-shim.json', 'mcp-shim-keyed.json', 'v1-x402-pay.json', 'v1-x402-read.json', 'well-known.json']) {
      expect(text).toContain(`apisix/routes/${f}`);
    }
  });

  it('the Secret example carries only REPLACE_ME and the real file is gitignored', () => {
    const example = fs.readFileSync(path.join(ROOT, 'kubernetes/x402-cdp-secret.example.yml'), 'utf8');
    expect(example).toMatch(/CDP_API_KEY_ID: REPLACE_ME\n/);
    expect(example).toMatch(/CDP_API_KEY_SECRET: REPLACE_ME\n/);
    expect(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')).toMatch(/^kubernetes\/x402-cdp-secret\.yml$/m);
  });

  const kustomize = spawnSync('kustomize', ['version'], { encoding: 'utf8' }).status === 0;
  (kustomize ? it : it.skip)('kustomize build kubernetes/overlays/k3s: api-service gets the X402_* config and the optional x402-cdp key; the Job gets the CIDR', () => {
    const rendered = execFileSync('kustomize', ['build', path.join(ROOT, 'kubernetes/overlays/k3s')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const docs = rendered.split(/^---$/m);
    const api = docs.find(d => /kind: Deployment/.test(d) && /\n {2}name: api-service\n/.test(d))!;
    for (const key of ['X402_ENABLED', 'X402_NETWORK', 'X402_PAY_TO', 'X402_FACILITATOR_URL', 'X402_PUBLIC_ORIGIN', 'X402_MAX_TIMEOUT_SECONDS', 'X402_RPC_URL', 'X402_RETENTION_DAYS', 'X402_RETENTION_SWEEP_MINUTES', 'X402_RETENTION_BATCH', 'TALKS_COLLECTION_ID', 'PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY', 'PUBLIC_FREE_QUERIES_WEB_GLOBAL_DAY']) {
      expect(api).toMatch(new RegExp(`- name: ${key}\\n\\s+valueFrom:\\n\\s+configMapKeyRef:\\n\\s+key: ${key}\\n\\s+name: gcp-config`));
    }
    for (const key of ['CDP_API_KEY_ID', 'CDP_API_KEY_SECRET']) {
      expect(api).toMatch(new RegExp(`- name: ${key}\\n\\s+valueFrom:\\n\\s+secretKeyRef:\\n\\s+key: ${key}\\n\\s+name: x402-cdp\\n\\s+optional: true`));
    }
    expect(api).toMatch(/- name: V1_TRUST_GATEWAY_AUTH\n\s+value: "true"/);
    const job = docs.find(d => /kind: Job/.test(d) && /name: apisix-configure/.test(d))!;
    expect(job).toMatch(/- name: APISIX_TRUSTED_INGRESS_CIDR\n\s+valueFrom:\n\s+configMapKeyRef:\n\s+key: APISIX_TRUSTED_INGRESS_CIDR\n\s+name: gcp-config/);
    const cm = docs.find(d => /kind: ConfigMap/.test(d) && /\n {2}name: gcp-config\n/.test(d))!;
    expect(cm).toMatch(/X402_PAY_TO: "?0xE83376A42D248166Df738112D922fb4f9a656B30"?/);
    expect(cm).toMatch(/X402_NETWORK: eip155:8453\n/); // production is Base mainnet (lead, 1f6bf39)
    expect(cm).toMatch(/TALKS_COLLECTION_ID: "?4282d397-a7f1-4e9f-bd3a-cdb4fc81887f"?\n/); // TC3
    expect(cm).toMatch(/PUBLIC_FREE_QUERIES_WEB_PER_IP_DAY: "10"\n/); // #51
    expect(cm).toMatch(/PUBLIC_FREE_QUERIES_WEB_GLOBAL_DAY: "1000"\n/);
    const routes = docs.find(d => /kind: ConfigMap/.test(d) && /name: apisix-config/.test(d))!;
    for (const f of ['mcp-shim.json', 'mcp-shim-keyed.json', 'v1-x402-pay.json', 'v1-x402-read.json', 'well-known.json']) expect(routes).toContain(`${f}: `);
    expect(docs.find(d => /kind: Ingress/.test(d) && /\n {2}name: rag-widget-ingress\n/.test(d))).toMatch(/nginx\.ingress\.kubernetes\.io\/proxy-buffer-size: "?16k"?\n/);
    expect(routes).toMatch(/proxy_buffer_size 16k;\s+proxy_buffers 4 16k;\s+proxy_busy_buffers_size 32k;/);
    // no secret value anywhere in the render for the CDP key
    expect(rendered).not.toMatch(/CDP_API_KEY_SECRET: [^R\n]/);
  });
});
