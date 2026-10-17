/**
 * x402 readiness probe (T3). Read-only: one DOMAIN_SEPARATOR eth_call, the facilitator's
 * /supported and an unpaid verify; moves no money. Values come from the shell only
 * (X402_NETWORK, X402_PAY_TO, X402_PUBLIC_ORIGIN, optional X402_FACILITATOR_URL,
 * CDP_API_KEY_ID / CDP_API_KEY_SECRET for CDP, optional X402_RPC_URL). Prints categories only.
 *
 *   npx ts-node scripts/x402/facilitator-probe.ts --domain-only    # no keys needed
 *   npx ts-node scripts/x402/facilitator-probe.ts
 *
 * Exit 0 only when every step passes. Run by the lead/owner before a live check, never by
 * the rig or in a test.
 */
import { x402Config } from '../../src/config/x402';
import { runFacilitatorProbe } from '../../src/services/x402/facilitatorProbe';

runFacilitatorProbe(x402Config(), {
  domainOnly: process.argv.includes('--domain-only'),
  rpcUrl: process.env.X402_RPC_URL,
})
  .then(result => {
    for (const line of result.lines) console.log(line);
    process.exit(result.ok ? 0 : 1);
  })
  .catch(() => {
    console.log('FAIL probe crashed');
    process.exit(1);
  });
