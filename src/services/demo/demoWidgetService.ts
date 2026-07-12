/**
 * demoWidgetService.ts
 *
 * Demo widget lifecycle: create (captions-only, no Whisper), adopt (re-key + enqueue),
 * and cleanup (delete Qdrant collection + DB rows).
 *
 * Cost-ceiling invariant (T-17-Cost / D-02/D-07/D-09):
 *   createDemoWidget NEVER calls triggerTranscription.
 *   Only adoptDemoContent enqueues full background processing.
 */

import { Op } from 'sequelize';
import Widget from '../../db/models/Widget';
import ContentSource from '../../db/models/ContentSource';
import { chunkText } from '../processing/chunker';
import { embeddingService } from '../guardrails/embeddingService';
import { transcriptionTriggerService } from '../transcription/transcriptionTrigger';
import {
  resolveForWidget,
  collectionName,
  collectionNameForWidget,
} from '../context/knowledgeContextResolver';
import { AppError } from '../../api/middlewares/errorHandler';
import { logger } from '../../config/logger';

// Fixed demo system-account UUID (env override for flexibility)
const DEMO_ACCOUNT_ID =
  process.env.DEMO_ACCOUNT_ID || '00000000-0000-0000-0000-000000000001';

// Chat-copilot base URL (internal cluster address)
const CHAT_COPILOT_BASE_URL =
  process.env.KERNEL_API_URL || 'http://chat-copilot-webapi:3080';

/**
 * Create a demo widget from the first chunk of YouTube caption text.
 * Embeds the first chunk into the demo Qdrant collection via the chat-copilot
 * import API. NEVER calls triggerTranscription (cost-ceiling invariant).
 *
 * @param youtubeUrl  - The YouTube URL the demo was created from
 * @param captionText - Plain-text captions returned by extractCaptions
 * @returns The newly created Widget row (isDemo=true)
 * @throws AppError(503) if the embedding service is not configured
 */
export async function createDemoWidget(
  youtubeUrl: string,
  captionText: string
): Promise<Widget> {
  // Create the widget row
  const widget = await Widget.create({
    name: `Demo: ${youtubeUrl.slice(0, 60)}`,
    userId: DEMO_ACCOUNT_ID,
    isDemo: true,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24-hour TTL
    status: 'active',
    kernelStatus: 'pending',
    qdrantCollectionStatus: 'pending',
  });

  // KC-02: the resolver owns the naming rules (D-03). This is a CREATION site — the widget
  // has no stored name yet — so the computed ref is correct here (not collectionNameForWidget).
  // The row above sets no channelId and no slug, so contextId = widget.id and the result is
  // byte-identical to the previous literal: cc-{DEMO_ACCOUNT_ID}-{widget.id}-default.
  const ref = await resolveForWidget(widget);

  // Set the Qdrant collection name immediately so adoption needs no rename
  const qdrantCollectionName = collectionName(ref, 'default');
  await widget.update({ qdrantCollectionName });

  // Create a ContentSource row so adoptDemoContent can re-key it
  const contentSource = await ContentSource.create({
    widgetId: widget.id,
    userId: DEMO_ACCOUNT_ID,
    sourceType: 'youtube',
    title: `Demo: ${youtubeUrl.slice(0, 60)}`,
    processingStatus: 'processing',
    metadata: {
      youtubeVideoId: extractYouTubeVideoId(youtubeUrl) || '',
      // Store the full URL so adoptDemoContent can read it back
      ...({ youtubeUrl } as any),
    },
  });

  // Chunk the caption text and take only the first chunk (cost ceiling)
  const chunks = chunkText(captionText);
  if (chunks.length === 0) {
    // No chunks — mark as completed with 0 vectors and return
    await contentSource.update({ processingStatus: 'completed' });
    return widget;
  }
  const firstChunk = chunks[0];

  // Validate that embedding service is reachable (throws 503 if not configured)
  const embeddings = await embeddingService.getEmbeddings([firstChunk.text]);
  if (!embeddings) {
    throw new AppError('Embedding service is not configured', 503);
  }

  // Import the first chunk into the demo Qdrant collection via chat-copilot
  try {
    const importUrl = `${CHAT_COPILOT_BASE_URL}/api/memory/import-content`;
    const response = await fetch(importUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: ref.userId,
        channelId: ref.contextId, // RAW contextId (= widget.id) — chat-copilot names the collection
        contentId: contentSource.id,
        contentTitle: widget.name,
        contentUrl: youtubeUrl,
        sourceType: 'youtube',
        segments: [
          {
            text: firstChunk.text,
            startTime: 0,
            endTime: 0,
          },
        ],
      }),
    });

    if (response.ok) {
      const result = await response.json() as { collectionName?: string; segmentsImported?: number };
      await contentSource.update({
        processingStatus: 'completed',
        vectorCount: result.segmentsImported ?? 1,
        lastProcessedAt: new Date(),
      });
      if (result.collectionName) {
        await widget.update({
          qdrantCollectionStatus: 'created',
          qdrantCollectionName: result.collectionName,
          qdrantCollectionLastUpdated: new Date(),
        });
      }
      logger.info('Demo widget created with embedded first chunk', {
        widgetId: widget.id,
        contentSourceId: contentSource.id,
        collectionName: qdrantCollectionName,
      });
    } else {
      // Non-fatal: widget is created even if embedding partially fails
      logger.warn('Chat-copilot import returned non-200 for demo widget', {
        widgetId: widget.id,
        status: response.status,
      });
      await contentSource.update({ processingStatus: 'completed' });
    }
  } catch (err: any) {
    // Non-fatal: embedding failure should not block widget creation
    logger.warn('Failed to import demo widget chunk to chat-copilot', {
      widgetId: widget.id,
      error: err?.message,
    });
    await contentSource.update({ processingStatus: 'completed' });
  }

  return widget;
}

/**
 * Adopt a demo widget into a real user account.
 *
 * Re-keys widget + content_source to newUserId (isDemo→false, expiresAt→null),
 * then enqueues full background Whisper transcription via triggerTranscription.
 * The Qdrant collection is NOT renamed — widget.qdrantCollectionName already
 * points to the correct collection (Pattern 5: no rename needed).
 *
 * @param demoWidgetId - ID of the demo widget to adopt
 * @param newUserId    - The new owner's user ID
 */
export async function adoptDemoContent(
  demoWidgetId: string,
  newUserId: string
): Promise<void> {
  // CR-04: Validate the target widget before re-keying to prevent horizontal
  // authorization attacks (a logged-in user supplying an arbitrary widget UUID).
  // We require:
  //   1. Widget must exist
  //   2. Widget must be a demo widget (isDemo === true)
  //   3. Widget must be owned by the demo system account (not already adopted)
  //   4. Widget must be ephemeral (expiresAt !== null) — permanent seeded sample
  //      channels (expiresAt === null) must never be adopted by individual users.
  const widgetToAdopt = await Widget.findByPk(demoWidgetId);
  if (
    !widgetToAdopt ||
    !widgetToAdopt.isDemo ||
    widgetToAdopt.userId !== DEMO_ACCOUNT_ID ||
    widgetToAdopt.expiresAt === null
  ) {
    logger.warn('Refusing to adopt non-ephemeral/non-demo widget', {
      demoWidgetId,
      newUserId,
      exists: !!widgetToAdopt,
      isDemo: widgetToAdopt?.isDemo,
      ownedByDemoAccount: widgetToAdopt?.userId === DEMO_ACCOUNT_ID,
      hasExpiry: widgetToAdopt?.expiresAt !== null,
    });
    return;
  }

  // 1. Re-key widget (clear isDemo + expiry)
  await Widget.update(
    { userId: newUserId, isDemo: false, expiresAt: null },
    { where: { id: demoWidgetId } }
  );

  // 2. Re-key all associated ContentSource rows
  await ContentSource.update(
    { userId: newUserId },
    { where: { widgetId: demoWidgetId } }
  );

  // 3. Enqueue full background Whisper transcription (adoption-only cost gate)
  // Read youtubeUrl from the content source metadata
  const contentSource = await ContentSource.findOne({
    where: { widgetId: demoWidgetId, sourceType: 'youtube' },
  });

  if (contentSource) {
    const meta = contentSource.metadata as any;
    const youtubeUrl: string | undefined = meta?.youtubeUrl;
    if (youtubeUrl) {
      await transcriptionTriggerService.triggerTranscription(youtubeUrl, {
        modelType: 'openai',
      });
    } else {
      logger.warn('adoptDemoContent: no youtubeUrl in content source metadata', {
        contentSourceId: contentSource.id,
        demoWidgetId,
      });
    }
  }

  logger.info('Demo content adopted', { demoWidgetId, newUserId });
}

/**
 * Delete an expired demo widget: Qdrant collection + ContentSource rows + Widget row.
 * Silently skips non-demo widgets.
 *
 * Used by:
 * - apiKeyAuth lazy cleanup (fire-and-forget on expired-widget 410 response)
 * - demoCleanupJob (hourly TTL sweep)
 *
 * @param widgetId - ID of the widget to clean up
 */
export async function cleanupExpiredWidget(widgetId: string): Promise<void> {
  try {
    const widget = await Widget.findByPk(widgetId);
    if (!widget || !widget.isDemo) {
      return; // Not a demo widget — skip
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // ☢️ THE ONLY WHOLE-COLLECTION DELETE IN THE CODEBASE'S CLEANUP PATHS.
    //
    // This issues `DELETE /collections/{name}` — a collection DROP, not a filtered points-delete.
    // KC-10 asks the skipping paths to "fall back to the resolver instead of skipping", but applied
    // NAIVELY here that would DESTROY A KNOWLEDGE BASE: a widget carrying a channelId resolves to
    // the CHANNEL's collection, which is shared with the channel and every other widget on it.
    // Dropping it would vaporize content this function does not own — a D-07 violation committed by
    // the fix itself.
    //
    // So the channelId REFUSAL comes FIRST, before any resolution. Demo widgets are created
    // standalone (`createDemoWidget` sets no channelId and no slug), so this branch should be
    // UNREACHABLE — which is precisely why it is explicit rather than assumed. (T-23-11)
    // ─────────────────────────────────────────────────────────────────────────────
    if (widget.channelId) {
      logger.error(
        '[knowledge-context] refusing whole-collection delete for a channel-bound widget',
        { widgetId, channelId: widget.channelId },
      );
      // Skip Qdrant entirely — the DB rows below are still cleaned up.
    } else {
      try {
        // KC-10: a null stored name used to SKIP the drop entirely, orphaning the collection
        // forever. Resolve instead. `collectionNameForWidget` already prefers the stored name for
        // a standalone widget, so the `??` is belt-and-braces — written explicitly so the intent
        // survives a future refactor of the resolver.
        const target = widget.qdrantCollectionName ?? (await collectionNameForWidget(widget, 'default'));

        if (!widget.qdrantCollectionName) {
          logger.info('[knowledge-context] demo collection resolved for cleanup (no stored name)', {
            widgetId,
            target,
          });
        }

        const qdrantUrl = process.env.QDRANT_URL || 'http://localhost:6333';
        const deleteResponse = await fetch(`${qdrantUrl}/collections/${target}`, {
          method: 'DELETE',
        });
        if (!deleteResponse.ok) {
          logger.warn('Failed to delete Qdrant collection for demo widget', {
            widgetId,
            collection: target,
            status: deleteResponse.status,
          });
        } else {
          logger.info('Deleted Qdrant collection for demo widget', {
            widgetId,
            collection: target,
          });
        }
      } catch (qdrantErr: any) {
        // A resolver or Qdrant failure must never stop the row deletion.
        logger.warn('Error deleting Qdrant collection for demo widget', {
          widgetId,
          error: qdrantErr?.message,
        });
      }
    }

    // Delete ContentSource rows
    await ContentSource.destroy({ where: { widgetId } });

    // Delete the widget itself
    await widget.destroy();

    logger.info('Cleaned up expired demo widget', { widgetId });
  } catch (error: any) {
    logger.error(`Failed to cleanup demo widget ${widgetId}: ${error.message}`);
  }
}

/**
 * Extract the YouTube video ID from a URL.
 * Handles both https://www.youtube.com/watch?v=ID and https://youtu.be/ID formats.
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

// Re-export Op for demoCleanupJob usage (avoids double-import)
export { Op };
