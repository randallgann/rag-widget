/**
 * Seed the landing page's permanent sample widgets ("Try a Sample Channel"). DRY RUN by default.
 * It lives under src/ so `tsc` emits it to dist/scripts/ and it ships in the image.
 *
 *   kubectl -n rag-widget exec deploy/api-service -- node dist/scripts/seed-demo-channels.js [--only <slug>] [--apply] [--requeue]
 *   npx ts-node scripts/seed-demo-channels.ts [--only <slug>] [--apply] [--requeue]
 *
 * Without --apply it prints what exists and what it would create. With --apply it creates each
 * missing sample widget (owned by the demo account, never expiring) and queues its video for
 * Whisper transcription; an existing one is left alone. --requeue also queues again an existing
 * one whose video failed. Each line ends with the widget id: the landing page is built with them
 * as NEXT_PUBLIC_DEMO_WIDGET_<ENV>.
 *
 * Runs against the database and Pub/Sub the app's settings name: run it where the api-service
 * runs, by the operator. Transcription costs money.
 */

export interface SampleChannel {
  slug: string;
  /** The landing page build arg that takes this widget's id: NEXT_PUBLIC_DEMO_WIDGET_<env>. */
  env: string;
  name: string;
  title: string;
  videoUrl: string;
}

/** One short video per channel (10 to 20 minutes each). */
export const SAMPLE_CHANNELS: SampleChannel[] = [
  {
    slug: 'freecodecamp',
    env: 'FREECODECAMP',
    name: 'freeCodeCamp.org',
    title: 'Learn JSON - Full Crash Course for Beginners',
    videoUrl: 'https://www.youtube.com/watch?v=GpOO5iKzOmY',
  },
  {
    slug: 'crashcourse',
    env: 'CRASHCOURSE',
    name: 'CrashCourse',
    title: 'Intro to Psychology: Crash Course Psychology #1',
    videoUrl: 'https://www.youtube.com/watch?v=vo4pMVb0R6M',
  },
  {
    slug: '3blue1brown',
    env: '3BLUE1BROWN',
    name: '3Blue1Brown',
    title: 'But what is a neural network? | Deep learning chapter 1',
    videoUrl: 'https://www.youtube.com/watch?v=aircAruvnKk',
  },
  {
    slug: 'lex-fridman',
    env: 'LEX_FRIDMAN',
    name: 'Lex Fridman Podcast',
    title: 'Timeline for AGI: 2030 with 50% chance | Demis Hassabis and Lex Fridman',
    videoUrl: 'https://www.youtube.com/watch?v=T9Knc3Mdcec',
  },
];

export const USAGE = 'usage: node dist/scripts/seed-demo-channels.js (or npx ts-node scripts/seed-demo-channels.ts) [--only <slug>] [--apply] [--requeue]';

/** The CLI. An unknown --only slug prints the usage and returns 2 before loading the database. */
export async function main(argv: string[] = process.argv): Promise<number> {
  const onlyAt = argv.indexOf('--only');
  const only = onlyAt >= 0 ? argv[onlyAt + 1] : undefined;
  const apply = argv.includes('--apply');
  const requeue = argv.includes('--requeue');
  const channels = only ? SAMPLE_CHANNELS.filter((c) => c.slug === only) : SAMPLE_CHANNELS;
  if (channels.length === 0) {
    console.log(`unknown slug "${only}"; known: ${SAMPLE_CHANNELS.map((c) => c.slug).join(', ')}`);
    console.log(USAGE);
    return 2;
  }

  // Loaded only past the usage path, so that path never builds a connection.
  const { default: sequelize } = await import('../config/db');
  const { seedSampleWidget, findSampleWidget } = await import('../services/demo/demoWidgetService');
  let failed = 0;
  try {
    for (const channel of channels) {
      try {
        if (!apply) {
          const found = await findSampleWidget(channel.name);
          console.log(found
            ? `EXISTS  ${channel.slug} status=${found.status ?? 'no content'} vectors=${found.vectorCount} NEXT_PUBLIC_DEMO_WIDGET_${channel.env}=${found.widgetId}`
            : `MISSING ${channel.slug} would create "${channel.name}" and transcribe ${channel.videoUrl}`);
          continue;
        }
        const result = await seedSampleWidget(
          { name: channel.name, title: channel.title, channelName: channel.name, videoUrl: channel.videoUrl },
          { requeue },
        );
        const what = result.created ? 'CREATED' : result.queued ? 'REQUEUED' : 'EXISTS ';
        console.log(`${what} ${channel.slug} status=${result.status ?? 'no content'} NEXT_PUBLIC_DEMO_WIDGET_${channel.env}=${result.widgetId}`);
      } catch (error: unknown) {
        failed += 1;
        console.log(`FAILED  ${channel.slug} ${error instanceof Error ? error.message : 'error'}`);
      }
    }
    if (!apply) console.log('dry run: nothing was written (pass --apply)');
  } finally {
    await sequelize.close().catch(() => undefined);
  }
  return failed === 0 ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}
