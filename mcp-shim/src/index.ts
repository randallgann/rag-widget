// Entrypoint for the MCP shim (M4, blocker B6). Wires config → v1 client →
// stateless HTTP app and starts listening. No DB, no Redis, no background work.

import { loadConfig } from './config';
import { createV1Client } from './v1Client';
import { createApp } from './httpServer';

function main(): void {
  const config = loadConfig();
  const v1Client = createV1Client({ baseUrl: config.v1BaseUrl, timeoutMs: config.v1TimeoutMs });
  const app = createApp({ config, v1Client });

  app.listen(config.port, () => {
    // eslint-disable-next-line no-console
    console.log(
      `[mcp-shim] listening on :${config.port} — POST /mcp -> ${config.v1BaseUrl} ` +
        `(auth: ${config.authScheme}, timeout: ${config.v1TimeoutMs}ms)`,
    );
  });
}

main();
