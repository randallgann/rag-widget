/**
 * demoController.ts
 *
 * Handles the public demo paste-URL fast path.
 * POST /api/v1/demo/paste-url — validates a YouTube URL, extracts captions,
 * creates an ephemeral demo widget, and returns the demo widget id.
 *
 * Security:
 *   - T-17-SSRF: extractCaptions guards against non-YouTube URLs (throws 400)
 *   - T-17-DoS:  per-IP rate limiting applied at the route level (demoRoutes.ts)
 *   - No API key required — this is the public anonymous demo entry point
 */

import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { extractCaptions } from '../../services/demo/captionExtractor';
import { createDemoWidget } from '../../services/demo/demoWidgetService';

/**
 * POST /api/v1/demo/paste-url
 *
 * Body: { youtubeUrl: string }
 *
 * Responses:
 *   201 { status: 'success', data: { demoWidgetId, widgetName } }  — captions found, widget created
 *   400 — youtubeUrl missing, not a string, or not a valid YouTube URL (SSRF guard)
 *   422 — video has no auto-captions
 */
export async function pasteUrl(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { youtubeUrl } = req.body;

    // Validate that youtubeUrl is present and a string
    if (!youtubeUrl || typeof youtubeUrl !== 'string') {
      throw new AppError('youtubeUrl is required', 400);
    }

    // Extract captions — throws AppError(400) for non-YouTube/invalid URLs (SSRF guard)
    // Returns null when the video has no auto-captions
    const captionText = await extractCaptions(youtubeUrl);

    if (captionText === null) {
      throw new AppError('No captions available for this video', 422);
    }

    // Create the ephemeral demo widget from the first caption chunk
    const widget = await createDemoWidget(youtubeUrl, captionText);

    res.status(201).json({
      status: 'success',
      data: {
        demoWidgetId: widget.id,
        widgetName: widget.name,
      },
    });
  } catch (error: any) {
    logger.error('Error in pasteUrl:', error);
    next(error);
  }
}
