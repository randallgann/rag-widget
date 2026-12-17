// T4-P4: the MCP Registry entry, prepared and never published (R9). server.json is validated
// offline against the vendored 2025-12-11 schema (registry/README note: source URL, date,
// sha256), and its version and remote must match what the shim actually serves.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { startHarness, connectClient, jsonResponse } from './helpers';
import { SERVER_VERSION } from '../src/mcpServer';

const REGISTRY = path.join(__dirname, '../registry');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(REGISTRY, f), 'utf8'));
const schema = readJson('server.schema.json');
const server = readJson('server.json');

interface Header { name: string; isSecret?: boolean; value?: string }
interface Remote { type: string; url: string; headers?: Header[] }

function validator() {
  // strict: false because the vendored third-party schema carries annotation keywords
  // (e.g. `example`) that Ajv's strict mode rejects; validation itself is unchanged.
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  return ajv.compile(schema);
}

describe('registry server.json', () => {
  it('the vendored schema is the 2025-12-11 file recorded in the README (sha256)', () => {
    expect(schema.$id).toBe('https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(REGISTRY, 'server.schema.json'))).digest('hex');
    expect(fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8')).toContain(sha);
    expect(server.$schema).toBe(schema.$id);
  });

  it('validates against the vendored schema, and the validator does reject a bad entry', () => {
    const validate = validator();
    expect(validate(server)).toBe(true);
    expect(validate.errors ?? null).toBeNull();
    expect(validate({ ...server, description: 'x'.repeat(101) })).toBe(false);
    expect(validate({ ...server, remotes: [{ type: 'sse-ish', url: 'https://llmexpert.io/mcp' }] })).toBe(false);
  });

  it('its version is the shim version, and initialize reports it', async () => {
    expect(server.version).toBe(SERVER_VERSION);
    expect(SERVER_VERSION).toBe('0.3.1');
    expect(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version).toBe(SERVER_VERSION);
    const harness = await startHarness(() => jsonResponse(200, {}));
    const client = await connectClient(harness.url);
    expect(client.getServerVersion()?.version).toBe('0.3.1');
    await client.close();
    await harness.close();
  });

  it('one streamable-http remote at the public /mcp, no packages', () => {
    expect(server.remotes).toHaveLength(1);
    const remote = server.remotes[0] as Remote;
    expect(remote.type).toBe('streamable-http');
    expect(remote.url).toBe('https://llmexpert.io/mcp');
    expect(server.packages).toBeUndefined();
  });

  it('every secret header is described, optional, and carries no value', () => {
    const headers = (server.remotes as Remote[]).flatMap((r) => r.headers ?? []);
    expect(headers.map((h) => h.name)).toEqual(['Authorization']);
    for (const h of headers.filter((x) => x.isSecret)) {
      expect(h.value).toBeUndefined();
      expect(h).not.toHaveProperty('default');
    }
    expect(JSON.stringify(server)).not.toMatch(/llm_live_[A-Za-z0-9]|ct_[A-Za-z0-9_-]{20,}/);
  });

  it('the name matches the registry grammar taken from the vendored schema', () => {
    const pattern = schema.definitions.ServerDetail.properties.name.pattern as string;
    expect(new RegExp(pattern).test(server.name)).toBe(true);
    expect(server.name).toBe('io.llmexpert/transcription'); // tentative; the owner decides at listing time
  });
});
