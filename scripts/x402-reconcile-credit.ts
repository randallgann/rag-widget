/**
 * Reconcile an `unknown` or a stale `verified` x402 payment (T3, rulings R8, R16). DRY RUN by
 * default.
 *
 *   npx ts-node scripts/x402-reconcile-credit.ts --payment <x402_payments.id>            # what the chain says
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
import { reconcileCredit } from '../src/services/x402/x402Reconcile';
import sequelize from '../src/config/db';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const paymentId = arg('--payment');
const txHash = arg('--tx');
if (!paymentId) {
  console.log('usage: x402-reconcile-credit.ts --payment <id> [--tx <hash>] [--apply]');
  process.exit(2);
}

reconcileCredit({ paymentId, txHash, apply: process.argv.includes('--apply') })
  .then(async (result) => {
    for (const line of result.lines) console.log(line);
    await sequelize.close();
    process.exit(result.ok ? 0 : 1);
  })
  .catch(async (error: unknown) => {
    console.log(`FAILED ${error instanceof Error ? error.message : 'error'}`);
    await sequelize.close().catch(() => undefined);
    process.exit(1);
  });
