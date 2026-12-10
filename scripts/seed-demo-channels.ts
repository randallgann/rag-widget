/** Local ts-node entry for the sample-widget seeder; the real one is src/scripts/seed-demo-channels.ts (dist/scripts/ in the image). */
import { main } from '../src/scripts/seed-demo-channels';

main().then((code) => process.exit(code));
