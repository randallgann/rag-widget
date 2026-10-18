/**
 * Reconcile an `unknown` or a stale `verified` x402 payment (T3, rulings R8, R16). DRY RUN by
 * default. It lives under src/ so `tsc` emits it to dist/scripts/ and it ships in the image.
 *
 *   kubectl -n rag-widget exec deploy/api-service -- node dist/scripts/x402-reconcile-credit.js --payment <id> [--tx <hash>] [--apply]
 *   npx ts-node scripts/x402-reconcile-credit.ts --payment <x402_payments.id>            # local: what the chain says
 *   npx ts-node scripts/x402-reconcile-credit.ts --payment <id> --tx <0x…64 hex>        # used: check the tx
 *   npx ts-node scripts/x402-reconcile-credit.ts --payment <id> [--tx <hash>] --apply
 *
 * The chain decides (USDC authorizationState for the payer and nonce, read over X402_RPC_URL or
 * the network's public RPC): used -> with a --tx whose receipt carries the matching
 * AuthorizationUsed log, --apply marks the row settled -> credited and credits the payer's
 * shadow wallet once; unused and past its window -> --apply marks it failed. It never creates a
 * job. Runs against the database the app's DB_* settings name: run it where the api-service
 * runs, by the operator.
 */

export const USAGE = 'usage: node dist/scripts/x402-reconcile-credit.js (or npx ts-node scripts/x402-reconcile-credit.ts) --payment <id> [--tx <hash>] [--apply]';

/** The CLI. Without --payment it prints the usage and returns 2 before loading the database or the chain reader. */
export async function main(argv: string[] = process.argv): Promise<number> {
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const paymentId = arg('--payment');
  if (!paymentId) {
    console.log(USAGE);
    return 2;
  }
  // Loaded only on the paid path, so the usage path never builds a connection.
  const { default: sequelize } = await import('../config/db');
  const { reconcileCredit } = await import('../services/x402/x402Reconcile');
  try {
    const result = await reconcileCredit({ paymentId, txHash: arg('--tx'), apply: argv.includes('--apply') });
    for (const line of result.lines) console.log(line);
    await sequelize.close();
    return result.ok ? 0 : 1;
  } catch (error: unknown) {
    console.log(`FAILED ${error instanceof Error ? error.message : 'error'}`);
    await sequelize.close().catch(() => undefined);
    return 1;
  }
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}
