/**
 * demoWidgetService.ts
 *
 * Service for demo widget lifecycle management.
 * cleanupExpiredWidget is called fire-and-forget from apiKeyAuth when an
 * expired demo widget (expiresAt < now) attempts to authenticate.
 */

import { logger } from '../../config/logger';
import Widget from '../../db/models/Widget';

/**
 * Mark an expired demo widget as inactive so subsequent requests quickly 401
 * instead of going through the full expiry check. This is a best-effort,
 * fire-and-forget call — errors are logged but do not affect the request.
 */
export async function cleanupExpiredWidget(widgetId: string): Promise<void> {
  try {
    await Widget.update(
      { status: 'inactive' },
      { where: { id: widgetId, isDemo: true } }
    );
    logger.info('Expired demo widget deactivated', { widgetId });
  } catch (err: any) {
    logger.warn('Failed to deactivate expired demo widget', { widgetId, error: err?.message });
  }
}
