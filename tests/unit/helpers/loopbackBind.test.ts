import http from 'http';
import { AddressInfo } from 'net';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, afterEach } from '@jest/globals';

// TEST_FLAKES R8/R8a: the §2.4 mechanism, and tests/setupLoopbackListen.ts (a jest setupFiles entry) closing it.
const open: http.Server[] = [];
function server(body: string): http.Server {
  const s = http.createServer((_req, res) => { res.writeHead(404, { 'content-type': 'text/plain;charset=utf-8' }); res.end(body); });
  open.push(s);
  return s;
}
const listening = (s: http.Server) => new Promise<void>((resolve, reject) => { s.once('listening', () => resolve()); s.once('error', reject); });
function get(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    http.get(url, res => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve(b)); }).on('error', reject);
  });
}
afterEach(async () => {
  await Promise.all(open.splice(0).map(s => new Promise<void>(r => (s.listening ? s.close(() => r()) : r()))));
});

describe('the loopback port collision (TEST_FLAKES §2.4)', () => {
  // The collision is BSD socket semantics (macOS, where the seats run): a wildcard bind coexists with a specific one.
  // Linux refuses the wildcard bind on a held port instead, which is why a clean Linux CI runner never saw the flake.
  const bsd = process.platform === 'darwin' || process.platform.endsWith('bsd');

  it(`a wildcard listener on a port a stranger holds on 127.0.0.1: ${bsd ? 'requests to 127.0.0.1 reach the stranger' : 'the bind is refused'} (${process.platform})`, async () => {
    const stranger = server('not found');
    stranger.listen(0, '127.0.0.1');
    await listening(stranger);
    const port = (stranger.address() as AddressInfo).port;

    const app = server('app');
    app.listen(port, '::'); // what an unpatched listen(0) can be handed on macOS: the wildcard, on the held port
    if (!bsd) {
      await expect(listening(app)).rejects.toMatchObject({ code: 'EADDRINUSE' });
      return;
    }
    await listening(app);
    expect(await get(`http://127.0.0.1:${port}/`)).toBe('not found'); // supertest's URL: the stranger answers
    expect(await get(`http://[::1]:${port}/`)).toBe('app');
  });

  it('the patched bind is refused on a port a stranger holds on 127.0.0.1, so the kernel never hands it out', async () => {
    const stranger = server('not found');
    stranger.listen(0, '127.0.0.1');
    await listening(stranger);
    const port = (stranger.address() as AddressInfo).port;

    // The same synchronous 127.0.0.1 bind the setup file makes, forced onto the held port.
    const app = server('app');
    const refused = new Promise<string>(resolve => app.once('error', (e: NodeJS.ErrnoException) => resolve(String(e.code))));
    (app as unknown as { _listen2: (a: string, p: number, t: number, b: number) => void })._listen2('127.0.0.1', port, 4, 511);
    expect(await refused).toBe('EADDRINUSE');
  });

  it.each([
    ['listen(0)', (s: http.Server) => s.listen(0)],
    ['listen(0, cb)', (s: http.Server) => s.listen(0, () => undefined)],
    ['listen()', (s: http.Server) => s.listen()],
    ['listen({ port: 0 })', (s: http.Server) => s.listen({ port: 0 })],
  ])('patched %s binds 127.0.0.1 synchronously (supertest reads the port at once)', async (_label, listen) => {
    const s = server('app');
    listen(s);
    expect(s.address()).toMatchObject({ address: '127.0.0.1' });
    await listening(s).catch(() => undefined);
  });

  it('the callback still fires and an explicit host is kept', async () => {
    const s = server('app');
    await new Promise<void>(resolve => s.listen(0, '::1', () => resolve()));
    expect((s.address() as AddressInfo).address).toBe('::1');
  });

  it('supertest still reaches the app, over 127.0.0.1', async () => {
    const app = express();
    app.get('/x', (req, res) => { res.send(`app via ${req.socket.localAddress}`); });
    const res = await request(app).get('/x');
    expect(res.status).toBe(200);
    expect(res.text).toBe('app via 127.0.0.1');
  });
});
