/**
 * Reconcile an `unknown` x402 payment (T3, ruling R8). DRY RUN by default.
 *
 *   npx ts-node scripts/x402-reconcile-credit.ts --payment <x402_payments.id> --tx <0x…64 hex>
 *   npx ts-node scripts/x402-reconcile-credit.ts --payment <id> --tx <hash> --apply
 *
 * Before --apply, verify on chain (basescan) that the transaction settled the payment's nonce
 * to pay_to for amount_atomic. --apply moves the row unknown -> settled -> credited and credits
 * the payer's shadow wallet once; it never creates a job. Runs against the database the app's
 * DB_* settings name: run it where the api-service runs, by the operator.
 */
import { reconcileCredit } from '../src/services/x402/x402Reconcile';
import sequelize from '../src/config/db';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const paymentId = arg('--payment');
const txHash = arg('--tx');
if (!paymentId || !txHash) {
  console.log('usage: x402-reconcile-credit.ts --payment <id> --tx <hash> [--apply]');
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
