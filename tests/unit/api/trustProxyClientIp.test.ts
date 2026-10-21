import request from 'supertest';
import express from 'express';
import { describe, it, expect } from '@jest/globals';

/**
 * TC1 §8.4: the keyless free allowance keys on req.ip. The deployed app sets `trust proxy` to 1
 * (src/app.ts), so req.ip is the LAST X-Forwarded-For hop: the address the nearest proxy
 * (APISIX, with real-ip from APISIX_TRUSTED_INGRESS_CIDR) put there. Whether that is the real
 * caller on the live MCP -> shim -> APISIX -> app chain is NOT shown here (TC1 live check 3).
 */

const app = express();
app.set('trust proxy', 1);
app.get('/ip', (req, res) => { res.json({ ip: req.ip }); });

describe("req.ip under app.set('trust proxy', 1)", () => {
  it('is the last X-Forwarded-For hop', async () => {
    const res = await request(app).get('/ip').set('X-Forwarded-For', '198.51.100.1, 203.0.113.7');
    expect(res.body.ip).toBe('203.0.113.7');
  });

  it('a client-forged first hop does not change it', async () => {
    const res = await request(app).get('/ip').set('X-Forwarded-For', '10.9.9.9, 198.51.100.1, 203.0.113.7');
    expect(res.body.ip).toBe('203.0.113.7');
  });

  it('a single hop is that hop', async () => {
    const res = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.7');
    expect(res.body.ip).toBe('203.0.113.7');
  });
});
