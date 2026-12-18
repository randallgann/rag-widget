import http from 'http';

/**
 * TEST_FLAKES R8 (platform docs/milestones/TEST_FLAKES.md §2.4): bind test servers to 127.0.0.1.
 *
 * supertest's request(app) calls app.listen(0) with no host, which binds the wildcard (::), then connects to
 * http://127.0.0.1:<port>. On macOS a wildcard bind succeeds on a port another process already holds on 127.0.0.1,
 * and the connection then goes to that process: the Claude Code sessions on a developer's Mac hold such ports and
 * answer 404 text/plain "not found", the intermittent 404 in the full run. Here a no-host, port-0 listen binds
 * 127.0.0.1, where a held port is refused, so the kernel never hands one out.
 *
 * The bind must stay synchronous: supertest reads server.address().port right after listen(0). A listen with a host
 * resolves it asynchronously first, so this uses net.Server's legacy synchronous binder, _listen2 (Node's own alias
 * of setupListenHandle), the same call listen makes once the host is resolved. Without it, listen is left as it was.
 * A host, a non-zero port, a path or a handle is left as asked.
 */
const PATCHED = Symbol.for('llmexpert.tests.loopbackListen');
type Listen = (this: http.Server, ...args: unknown[]) => http.Server;
type Listen2 = (this: http.Server, address: string, port: number, addressType: number, backlog: number) => void;
const proto = http.Server.prototype as unknown as { listen: Listen; _listen2?: Listen2; [PATCHED]?: boolean };

function noHostPortZero(args: unknown[]): { callback?: () => void } | null {
  const [first, second] = args;
  const callback = args.find(a => typeof a === 'function') as (() => void) | undefined;
  if (typeof first === 'function' || first === undefined) return { callback };
  if (first === 0 && typeof second !== 'string') return { callback };
  if (first !== null && typeof first === 'object') {
    const o = first as { port?: unknown; host?: unknown; path?: unknown; fd?: unknown; handle?: unknown };
    if ((o.port === 0 || o.port === undefined) && o.host === undefined && o.path === undefined && o.fd === undefined && o.handle === undefined) {
      return { callback };
    }
  }
  return null;
}

if (!proto[PATCHED] && typeof proto._listen2 === 'function') {
  const original = proto.listen;
  const listen2 = proto._listen2;
  proto.listen = function loopbackListen(this: http.Server, ...args: unknown[]): http.Server {
    const plan = noHostPortZero(args);
    if (!plan) return original.apply(this, args);
    if (plan.callback) this.once('listening', plan.callback);
    listen2.call(this, '127.0.0.1', 0, 4, 511);
    return this;
  };
  proto[PATCHED] = true;
}
