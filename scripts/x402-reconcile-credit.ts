/** Local ts-node entry for the reconcile CLI; the real one is src/scripts/x402-reconcile-credit.ts (dist/scripts/ in the image). */
import { main } from '../src/scripts/x402-reconcile-credit';

main().then((code) => process.exit(code));
