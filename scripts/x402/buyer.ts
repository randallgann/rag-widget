/**
 * x402 buyer (T3-P4): the lead's live-check tool. Pays one llmexpert x402 route with
 * @x402/fetch over an @x402/evm signer, printing each step. Values come from the shell only;
 * the key is never read from a file in the repo, never printed, and the signature is never
 * printed (only a nonce prefix). The rig never runs this with a funded key.
 *
 *   X402_BUYER_KEY=0x… npx ts-node scripts/x402/buyer.ts --url https://www.youtube.com/watch?v=… [--poll]
 *   X402_BUYER_KEY=0x… npx ts-node scripts/x402/buyer.ts --collection <id> --query "…"
 *
 * Options: --origin (default https://llmexpert.io), --key (else X402_BUYER_KEY), --max-usd (else
 * X402_BUYER_MAX_USD, default $1: the SDK's per-payment spend cap; above it the client refuses
 * before signing, so raise it for a quote above a dollar, e.g. --max-usd 1.10 for a 10-minute
 * video), --poll (after a transcribe: poll GET /v1/jobs/{id} with Authorization: Bearer
 * <collection_token> until terminal, then fetch the first video's transcript by the same bearer;
 * never the query form, R13).
 */
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { x402Client, wrapFetchWithPayment } from '@x402/fetch';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { privateKeyToAccount } from 'viem/accounts';

export interface BuyerArgs {
  origin: string;
  key: string;
  /** The per-payment spend cap, as `$N` or `$N.NN` (the SDK's `maxAmountPerPayment`). */
  maxUsd: string;
  url?: string;
  collection?: string;
  query?: string;
  poll: boolean;
}

const KEY = /^0x[0-9a-fA-F]{64}$/;
const USD = /^\$?(\d+(?:\.\d{1,2})?)$/;

/** The per-payment cap from --max-usd / X402_BUYER_MAX_USD (default $1), normalised to `$N` or `$N.NN`. */
export function parseMaxUsd(raw: string | undefined): string {
  const cap = USD.exec((raw ?? '$1').trim());
  if (!cap) throw new Error('a buyer cap must be a USD amount like $1.10');
  return `$${cap[1]}`;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): BuyerArgs {
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const key = value('--key') ?? env.X402_BUYER_KEY ?? '';
  if (!KEY.test(key)) throw new Error('a buyer key is required: --key or X402_BUYER_KEY (0x + 64 hex)');
  const maxUsd = parseMaxUsd(value('--max-usd') ?? env.X402_BUYER_MAX_USD);
  const args: BuyerArgs = {
    origin: (value('--origin') ?? 'https://llmexpert.io').replace(/\/+$/, ''),
    key,
    maxUsd,
    url: value('--url'),
    collection: value('--collection'),
    query: value('--query'),
    poll: argv.includes('--poll'),
  };
  if (!args.url && !(args.collection && args.query)) throw new Error('give --url (transcribe) or --collection and --query');
  return args;
}

/** The paid request: the route, method and JSON body. No credential is in it; x402 adds PAYMENT-SIGNATURE. */
export function paidRequest(args: Pick<BuyerArgs, 'origin' | 'url' | 'collection' | 'query'>): { url: string; init: RequestInit } {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (args.url) {
    return { url: `${args.origin}/v1/transcribe`, init: { method: 'POST', headers, body: JSON.stringify({ url: args.url }) } };
  }
  return {
    url: `${args.origin}/v1/collections/${encodeURIComponent(args.collection!)}/query`,
    init: { method: 'POST', headers, body: JSON.stringify({ query: args.query }) },
  };
}

/** A token read: bearer only (R13). */
export function tokenRequest(origin: string, path: string, token: string): { url: string; init: RequestInit } {
  return { url: `${origin}${path}`, init: { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } } };
}

/**
 * Every value that must never be printed: the key and anything derived from a signature,
 * including the base64 PAYMENT-SIGNATURE header form of the payload (T4-P2 rework 2).
 */
export function secretsOf(args: Pick<BuyerArgs, 'key'>, payload?: PaymentPayload): string[] {
  const out = [args.key, args.key.slice(2)];
  const sig = (payload?.payload as { signature?: unknown } | undefined)?.signature;
  if (typeof sig === 'string') out.push(sig, sig.slice(2));
  if (payload) {
    try {
      out.push(encodePaymentSignatureHeader(payload));
    } catch {
      // A payload the codec cannot encode has no header form to leak.
    }
  }
  return out.filter(v => v.length >= 8);
}

/**
 * The secrets so far plus a new set, nothing dropped: a client may sign more than once in a run
 * (a corrective payment), and an earlier signature must stay redacted (T4-P2 rework 2).
 */
export function withSecrets(current: string[], more: string[]): string[] {
  return [...new Set([...current, ...more])];
}

/** Replace every secret, longest first, so no shorter secret splits a longer one first. */
function redact(text: string, secrets: string[]): string {
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) text = text.split(s).join('[redacted]');
  return text;
}

/** A collection token and its secret part, for redaction in every line after its one display. */
export function tokenSecrets(token: string): string[] {
  return [token, token.startsWith('ct_') ? token.slice(3) : token].filter(v => v.length >= 8);
}

/**
 * The secrets known before main() runs: the key from --key or X402_BUYER_KEY, unvalidated, so a
 * start-up failure that echoes it is still redacted.
 */
export function startupSecrets(argv: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const i = argv.indexOf('--key');
  const key = (i >= 0 ? argv[i + 1] : undefined) ?? env.X402_BUYER_KEY;
  return key ? secretsOf({ key }) : [];
}

/** The one failure line: every known secret replaced, then only the first line of the message. */
export function failureLine(error: unknown, secrets: string[]): string {
  // By shape, not instanceof: an error from another realm (a VM, a worker) is redacted too.
  const message = (error as { message?: unknown } | null)?.message;
  return `FAILED ${redact(typeof message === 'string' ? message : 'error', secrets).split('\n')[0]}`;
}

/** One output line, with any secret replaced: the last line of defence for the printing above. */
export function formatLine(label: string, value: unknown, secrets: string[]): string {
  return redact(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`, secrets);
}

export function describeRequirements(r: PaymentRequirements): Record<string, unknown> {
  const extra = (r.extra ?? {}) as Record<string, unknown>;
  return { network: r.network, amount_atomic: r.amount, asset: r.asset, pay_to: r.payTo, max_timeout_seconds: r.maxTimeoutSeconds, quote_id: extra.quote_id ?? null, quote_expires_at: extra.quote_expires_at ?? null };
}

export function describeAuthorization(payload: PaymentPayload): Record<string, unknown> {
  const auth = (payload.payload as { authorization?: Record<string, unknown> }).authorization ?? {};
  const nonce = typeof auth.nonce === 'string' ? auth.nonce : '';
  return { from: auth.from, to: auth.to, value: auth.value, valid_before: auth.validBefore, nonce_prefix: `${nonce.slice(0, 10)}…` };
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

    const request = paidRequest(args);
    const unpaid = await fetch(request.url, request.init);
    print('1. unpaid', `${unpaid.status} ${request.init.method} ${request.url}`);
    const required = unpaid.headers.get('PAYMENT-REQUIRED');
    if (unpaid.status !== 402 || !required) {
      print('   body', await unpaid.text());
      return 1;
    }
    const paymentRequired = decodePaymentRequiredHeader(required);
    print('   402 requirements', describeRequirements(paymentRequired.accepts[0]));

    // Raise the SDK's USD cap (the constructor takes only a selector, so it is set here); never
    // `spendControls: false`, which also drops the default-asset allow-list.
    const client = new x402Client().setSpendControls({ maxAmountPerPayment: args.maxUsd });
    registerExactEvmScheme(client, { signer: account });
    client.onAfterPaymentCreation(async (context) => {
      secrets = withSecrets(secrets, secretsOf(args, context.paymentPayload));
      print('2. signed authorization', describeAuthorization(context.paymentPayload));
    });
    const paidFetch = wrapFetchWithPayment(fetch, client);
    const paid = await paidFetch(request.url, request.init);
    print('3. paid', paid.status);
    const settlement = paid.headers.get('PAYMENT-RESPONSE');
    if (settlement) print('   PAYMENT-RESPONSE', decodePaymentResponseHeader(settlement));
    const body = (await paid.json().catch(() => null)) as Record<string, unknown> | null;
    // The buyer's own collection token: registered for redaction BEFORE anything else prints,
    // then shown exactly once, on its own line (lead ruling, T3-P4 review).
    const token = typeof body?.collection_token === 'string' ? body.collection_token : null;
    if (token) {
      secrets = withSecrets(secrets, tokenSecrets(token));
      console.log(`   collection_token (store this, shown once): ${token}`);
    }
    print('   body', body);
    if (!paid.ok || !body) return 1;

    if (args.poll && token && typeof body.job_id === 'string') {
      let job: Record<string, unknown> = body;
      for (let i = 0; i < 120 && !['completed', 'partial', 'failed'].includes(String(job.status)); i++) {
        await new Promise(r => setTimeout(r, 10_000));
        const r = tokenRequest(args.origin, `/v1/jobs/${body.job_id}`, token);
        job = (await (await fetch(r.url, r.init)).json()) as Record<string, unknown>;
        print('4. job', { status: job.status, videos: job.videos });
      }
      const sources = tokenRequest(args.origin, `/v1/channels/${body.collection_id}/sources`, token);
      const list = (await (await fetch(sources.url, sources.init)).json()) as { data?: { youtube_video_id?: string }[] };
      const yt = list.data?.[0]?.youtube_video_id;
      if (yt) {
        const t = tokenRequest(args.origin, `/v1/videos/${yt}/transcript?format=text`, token);
        const res = await fetch(t.url, t.init);
        print('5. transcript', `${res.status} ${(await res.text()).slice(0, 300)}`);
      }
    }
    return 0;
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
