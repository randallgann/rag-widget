/**
 * seed-demo-channels.ts
 *
 * Idempotent script to pre-process approved sample YouTube channels as permanent
 * is_demo widgets owned by the demo system account (DEMO_ACCOUNT_ID).
 *
 * Usage:
 *   npx ts-node scripts/seed-demo-channels.ts
 *
 * Safety:
 *   - Guarded by a slug-based existence check — re-running never duplicates widgets.
 *   - Sample channels use expiresAt=null (permanent, not ephemeral).
 *   - Processing goes through the normal transcription pipeline (Pub/Sub → Whisper).
 *     This is offline pre-processing (D-02): Whisper IS allowed here.
 *   - The script itself only triggers processing; it does not poll for completion.
 *
 * Approved channel list (D-05, approved by user):
 *   1. freeCodeCamp.org    — course creator
 *   2. CrashCourse         — educator/teacher
 *   3. 3Blue1Brown         — educator (math/visual)
 *   4. Lex Fridman Podcast — podcaster
 *
 * NOTE: The Lex Fridman URL (and to a lesser degree the CrashCourse URL) must be
 * verified for caption availability before running this script in SIT. See SUMMARY.md
 * for the full verification note. Because the script is idempotent and per-channel
 * guarded, a wrong URL only affects that one entry and can be fixed and re-run.
 */

import * as path from 'path';
import * as dotenv from 'dotenv';

// Load environment from project root .env (if present)
dotenv.config({ path: path.join(__dirname, '..', '.env') });

import { Sequelize } from 'sequelize';

// Bootstrap the DB connection before importing models
// (models read from process.env populated above)
import Widget from '../src/db/models/Widget';
import ContentSource from '../src/db/models/ContentSource';
import { transcriptionTriggerService } from '../src/services/transcription/transcriptionTrigger';
import { logger } from '../src/config/logger';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DEMO_ACCOUNT_ID =
  process.env.DEMO_ACCOUNT_ID || '00000000-0000-0000-0000-000000000001';

// ---------------------------------------------------------------------------
// Approved sample-channel list (D-05 — hardcoded verbatim from user approval)
// ---------------------------------------------------------------------------

interface SampleChannel {
  /** Slug used as the idempotency key — must be stable across re-runs */
  slug: string;
  /** Human-readable channel name */
  name: string;
  /** Representative captioned video URL */
  videoUrl: string;
  /** Phase 14 marketing use-case mapping */
  useCase: 'course creator' | 'educator/teacher' | 'educator (math/visual)' | 'podcaster';
  /** Brief tagline shown in the sample-channel selector UI */
  tagline: string;
}

const APPROVED_CHANNELS: SampleChannel[] = [
  {
    slug: 'freecodecamp-learn-python',
    name: 'freeCodeCamp.org',
    videoUrl: 'https://www.youtube.com/watch?v=rfscVS0vtbw',
    useCase: 'course creator',
    tagline: 'Learn Python – Full Course for Beginners',
  },
  {
    slug: 'crashcourse-intro-psychology',
    name: 'CrashCourse',
    videoUrl: 'https://www.youtube.com/watch?v=vo4pMVb0R6M',
    useCase: 'educator/teacher',
    tagline: 'Intro to Psychology — Crash Course #1',
  },
  {
    slug: '3blue1brown-neural-network',
    name: '3Blue1Brown',
    videoUrl: 'https://www.youtube.com/watch?v=aircAruvnKk',
    useCase: 'educator (math/visual)',
    tagline: 'But what is a neural network?',
  },
  {
    slug: 'lex-fridman-podcast',
    name: 'Lex Fridman Podcast',
    // ⚠ BEST-GUESS URL — verify caption availability before SIT seed run.
    // See SUMMARY.md "Known URL Verification" section.
    videoUrl: 'https://www.youtube.com/watch?v=L_Guz73e6fw',
    useCase: 'podcaster',
    tagline: 'Long-form AI & science conversations',
  },
];

// ---------------------------------------------------------------------------
// Seed logic
// ---------------------------------------------------------------------------

/**
 * Derive a deterministic widget name from the channel slug.
 * Used as the idempotency lookup key (match on widget.name exact string).
 */
function widgetNameForChannel(channel: SampleChannel): string {
  return `demo-sample:${channel.slug}`;
}

async function seedChannel(channel: SampleChannel): Promise<void> {
  const widgetName = widgetNameForChannel(channel);

  // Idempotency guard — skip if already seeded
  const existing = await Widget.findOne({
    where: { name: widgetName, userId: DEMO_ACCOUNT_ID },
  });

  if (existing) {
    logger.info(`[seed] Already seeded — skipping: ${channel.name}`, {
      widgetId: existing.id,
      slug: channel.slug,
    });
    return;
  }

  logger.info(`[seed] Creating demo widget for: ${channel.name}`, {
    slug: channel.slug,
    useCase: channel.useCase,
    videoUrl: channel.videoUrl,
  });

  // Create the widget row — permanent sample channel (expiresAt=null)
  const widget = await Widget.create({
    name: widgetName,
    userId: DEMO_ACCOUNT_ID,
    isDemo: true,
    expiresAt: null,       // sample channels are permanent
    status: 'active',
    kernelStatus: 'pending',
    qdrantCollectionStatus: 'pending',
  });

  // Create the ContentSource row so the pipeline knows what to process
  await ContentSource.create({
    widgetId: widget.id,
    userId: DEMO_ACCOUNT_ID,
    sourceType: 'youtube',
    title: channel.tagline,
    processingStatus: 'processing',
    metadata: {
      youtubeVideoId: extractYouTubeVideoId(channel.videoUrl) || '',
      youtubeUrl: channel.videoUrl,
      channelName: channel.name,
      useCase: channel.useCase,
      seedSlug: channel.slug,
    },
  });

  // Enqueue full Whisper processing through the existing Pub/Sub pipeline.
  // Offline pre-processing: Whisper IS allowed (D-02 cost ceiling only applies
  // to anonymous paste-URL path, not this seeding step).
  try {
    await transcriptionTriggerService.triggerTranscription(channel.videoUrl, {
      modelType: 'openai',
    });
    logger.info(`[seed] Transcription enqueued for: ${channel.name}`, {
      widgetId: widget.id,
      videoUrl: channel.videoUrl,
    });
  } catch (err: any) {
    // Non-fatal: widget row was created; transcription can be re-triggered manually
    logger.warn(`[seed] Failed to enqueue transcription for ${channel.name}: ${err?.message}`, {
      widgetId: widget.id,
    });
  }

  logger.info(`[seed] Done: ${channel.name}`, {
    widgetId: widget.id,
    slug: channel.slug,
  });
}

/**
 * Extract the YouTube video ID from a URL.
 * Handles youtube.com/watch?v=ID and youtu.be/ID formats.
 */
function extractYouTubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.endsWith('youtu.be')) {
      return parsed.pathname.slice(1) || null;
    }
    return parsed.searchParams.get('v');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  logger.info('[seed] Starting demo channel seed', {
    demoAccountId: DEMO_ACCOUNT_ID,
    channelCount: APPROVED_CHANNELS.length,
  });

  for (const channel of APPROVED_CHANNELS) {
    try {
      await seedChannel(channel);
    } catch (err: any) {
      // Log and continue — one failed channel should not abort the whole run
      logger.error(`[seed] Error seeding channel ${channel.name}: ${err?.message}`, {
        slug: channel.slug,
        stack: err?.stack,
      });
    }
  }

  logger.info('[seed] Seed complete', {
    channelCount: APPROVED_CHANNELS.length,
  });

  process.exit(0);
}

main().catch((err: any) => {
  logger.error('[seed] Fatal error', { error: err?.message, stack: err?.stack });
  process.exit(1);
});
