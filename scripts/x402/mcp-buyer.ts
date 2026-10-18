/**
 * x402 MCP buyer (T4-P2, R6): pays one llmexpert MCP tool with @x402/mcp over an @x402/evm signer,
 * printing each step. The MCP twin of buyer.ts, with the same rules: values come from the shell
 * only; the key is never read from a file in the repo and never printed; the signature is never
 * printed (only a nonce prefix); the returned collection token is printed once on a labelled line,
 * then redacted. The rig never runs this with a funded key.
 *
 *   X402_BUYER_KEY=0x… npx ts-node scripts/x402/mcp-buyer.ts --mcp http://localhost:8080/mcp \
 *     --tool transcribe --args '{"url":"https://youtu.be/…"}' [--poll]
 *   X402_BUYER_KEY=0x… npx ts-node scripts/x402/mcp-buyer.ts --mcp https://llmexpert.io/mcp \
 *     --tool query_collection --args '{"collection_id":"…","query":"…"}'
 *
 * Options: --key (else X402_BUYER_KEY), --max-usd (else X402_BUYER_MAX_USD, default $1: the SDK's
 * per-payment spend cap; above it the client refuses before signing), --poll (after a transcribe:
 * reconnect with Authorization: Bearer <collection_token>, call get_status every 10 s until
 * terminal, then get_transcript for the video in --args.url).
 *
 * The x402 MCP client calls the tool, gets the payment-required result, signs, and retries the
 * same call with `_meta['x402/payment']`; the receipt comes back in `_meta['x402/payment-response']`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createx402MCPClient } from '@x402/mcp';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { privateKeyToAccount } from 'viem/accounts';
import { describeAuthorization, describeRequirements, failureLine, formatLine, parseMaxUsd, secretsOf, startupSecrets, tokenSecrets, withSecrets } from './buyer';

export const PAYABLE_TOOLS = ['transcribe', 'query_collection'] as const;
export type PayableTool = (typeof PAYABLE_TOOLS)[number];

export interface McpBuyerArgs {
  mcp: string;
  key: string;
  maxUsd: string;
  tool: PayableTool;
  args: Record<string, unknown>;
  poll: boolean;
}

const KEY = /^0x[0-9a-fA-F]{64}$/;
const TERMINAL = ['completed', 'partial', 'failed'];

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): McpBuyerArgs {
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const key = value('--key') ?? env.X402_BUYER_KEY ?? '';
  if (!KEY.test(key)) throw new Error('a buyer key is required: --key or X402_BUYER_KEY (0x + 64 hex)');
  const mcp = value('--mcp');
  if (!mcp) throw new Error('give --mcp <url>, e.g. http://localhost:8080/mcp');
  const tool = value('--tool');
  if (!PAYABLE_TOOLS.includes(tool as PayableTool)) throw new Error(`--tool must be one of ${PAYABLE_TOOLS.join(', ')}`);
  let args: unknown;
  try {
    args = JSON.parse(value('--args') ?? '');
  } catch {
    throw new Error('--args must be a JSON object');
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new Error('--args must be a JSON object');
  return {
    mcp,
    key,
    maxUsd: parseMaxUsd(value('--max-usd') ?? env.X402_BUYER_MAX_USD),
    tool: tool as PayableTool,
    args: args as Record<string, unknown>,
    poll: argv.includes('--poll'),
  };
}

/** The JSON body of a tool result (the shim puts it, pretty-printed, in the first text item). */
export function resultBody(result: unknown): Record<string, unknown> | null {
  const content = (result as { content?: unknown } | null)?.content;
  const first = Array.isArray(content) ? (content[0] as { type?: string; text?: string } | undefined) : undefined;
  if (first?.type !== 'text' || typeof first.text !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(first.text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The 11-character video id of a youtu.be or watch?v= URL, for the --poll transcript read. */
export function youtubeId(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const m = /(?:youtu\.be\/|[?&]v=|\/shorts\/)([A-Za-z0-9_-]{11})/.exec(url);
  return m ? m[1] : null;
}

export async function main(): Promise<number> {
  const args = parseArgs(process.argv);
  let secrets = secretsOf(args);
  const print = (label: string, value: unknown) => console.log(formatLine(label, value, secrets));

  // Every failure from here on goes through the scoped redactor, which holds the signature as
  // soon as one exists (T4-P2 rework 1).
  try {
    const account = privateKeyToAccount(args.key as `0x${string}`);
    print('buyer', account.address);
    print('spend cap per payment', args.maxUsd);
    print('1. call', `${args.tool} on ${args.mcp}`);

    // Never `spendControls: false`, which also drops the default-asset allow-list.
    const client = createx402MCPClient({
      name: 'llmexpert-mcp-buyer',
      version: '1.0.0',
      schemes: [{ network: 'eip155:*', client: new ExactEvmScheme(account) }],
      spendControls: { maxAmountPerPayment: args.maxUsd },
      autoPayment: true,
      onPaymentRequested: ({ paymentRequired }) => {
        print('   payment required', describeRequirements(paymentRequired.accepts[0]));
        return true;
      },
    });
    client.paymentClient.onAfterPaymentCreation(async (context) => {
      secrets = withSecrets(secrets, secretsOf(args, context.paymentPayload));
      print('2. signed authorization', describeAuthorization(context.paymentPayload));
    });
    await client.connect(new StreamableHTTPClientTransport(new URL(args.mcp)));
    try {
      const result = await client.callTool(args.tool, args.args);
      print('3. result', { isError: Boolean(result.isError), paymentMade: result.paymentMade });
      if (result.paymentResponse) print('   x402/payment-response', result.paymentResponse);
      const body = resultBody(result);
      // The buyer's own collection token: registered for redaction BEFORE anything else prints,
      // then shown exactly once, on its own line (as buyer.ts).
      const token = typeof body?.collection_token === 'string' ? body.collection_token : null;
      if (token) {
        secrets = withSecrets(secrets, tokenSecrets(token));
        console.log(`   collection_token (store this, shown once): ${token}`);
      }
      print('   body', body ?? (result.content as Array<{ text?: string }>)[0]?.text ?? null);
      if (result.isError || !body) return 1;

      if (args.poll && args.tool === 'transcribe' && token && typeof body.job_id === 'string') {
        const reader = new Client({ name: 'llmexpert-mcp-buyer-reader', version: '1.0.0' });
        await reader.connect(new StreamableHTTPClientTransport(new URL(args.mcp), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }));
        try {
          let job: Record<string, unknown> = body;
          for (let i = 0; i < 120 && !TERMINAL.includes(String(job.status)); i++) {
            await new Promise((r) => setTimeout(r, 10_000));
            job = resultBody(await reader.callTool({ name: 'get_status', arguments: { job_id: body.job_id } })) ?? job;
            print('4. job', { status: job.status, videos: job.videos });
          }
          const yt = youtubeId(args.args.url);
          if (yt) {
            const t = await reader.callTool({ name: 'get_transcript', arguments: { youtube_id: yt, format: 'text' } });
            const text = (t.content as Array<{ text?: string }>)[0]?.text ?? '';
            print('5. transcript', `${t.isError ? 'error' : 'ok'} ${text.slice(0, 300)}`);
          }
        } finally {
          await reader.close();
        }
      }
      return 0;
    } finally {
      await client.close();
    }
  } catch (error: unknown) {
    console.log(failureLine(error, secrets));
    return 1;
  }
}

if (require.main === module) {
  // Only start-up failures reach here (main catches the rest); the key is known from argv/env.
  main().then(code => process.exit(code)).catch((error: unknown) => {
    console.log(failureLine(error, startupSecrets(process.argv)));
    process.exit(1);
  });
}
