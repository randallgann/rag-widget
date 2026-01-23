import { Request, Response, NextFunction } from 'express';
import { uspService } from '../../services/usp';
import Widget from '../../db/models/Widget';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';

/**
 * Verify that the authenticated user owns the widget
 */
async function verifyWidgetOwnership(widgetId: string, auth0Id: string): Promise<Widget | null> {
  const user = await userService.getUserByAuth0Id(auth0Id);
  if (!user) {
    return null;
  }

  const widget = await Widget.findByPk(widgetId);
  if (!widget) {
    return null;
  }

  // Check if widget belongs to the user directly
  if (widget.userId === user.id) {
    return widget;
  }

  // If not, return null (widget doesn't belong to this user)
  return null;
}

/**
 * Get USP settings and current USP for a widget
 * GET /api/widgets/:widgetId/usp
 */
export const getUSP = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;

    if (!req.user?.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const widget = await verifyWidgetOwnership(widgetId, req.user.userId);
    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    const activeUSP = await uspService.getActiveUSP(widgetId);
    const generationStatus = await uspService.getGenerationStatus(widgetId);

    res.json({
      success: true,
      data: {
        enabled: widget.uspEnabled,
        businessSector: widget.businessSector,
        isGenerating: generationStatus.isGenerating,
        lastGenerated: generationStatus.lastGenerated,
        lastError: generationStatus.lastError,
        activeUSP: activeUSP ? {
          id: activeUSP.id,
          text: activeUSP.uspText,
          displayCount: activeUSP.displayCount,
          generatedAt: activeUSP.generatedAt,
          expiresAt: activeUSP.expiresAt,
          version: activeUSP.version,
        } : null,
      },
    });
  } catch (error: any) {
    logger.error('Error getting USP:', error);
    next(error);
  }
};

/**
 * Toggle USP feature on/off and update settings
 * PUT /api/widgets/:widgetId/usp
 */
export const toggleUSP = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const { enabled, businessSector } = req.body;

    if (!req.user?.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const widget = await verifyWidgetOwnership(widgetId, req.user.userId);
    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    // Validate businessSector if enabling
    if (enabled && !businessSector && !widget.businessSector) {
      res.status(400).json({
        success: false,
        error: 'Please select a business sector before enabling USP',
      });
      return;
    }

    // Update business sector if provided
    if (businessSector !== undefined) {
      await widget.update({ businessSector });
    }

    await uspService.toggleUSP(widgetId, enabled);

    res.json({
      success: true,
      data: {
        enabled,
        businessSector: businessSector || widget.businessSector,
        message: enabled
          ? 'USP generation started. Your unique selling point will be ready shortly.'
          : 'USP feature disabled.',
      },
    });
  } catch (error: any) {
    logger.error('Error toggling USP:', error);
    next(error);
  }
};

/**
 * Manually trigger USP regeneration
 * POST /api/widgets/:widgetId/usp/regenerate
 */
export const regenerateUSP = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;

    if (!req.user?.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const widget = await verifyWidgetOwnership(widgetId, req.user.userId);
    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    if (!widget.uspEnabled) {
      res.status(400).json({
        success: false,
        error: 'USP feature is not enabled for this widget',
      });
      return;
    }

    // Check if already generating
    const status = await uspService.getGenerationStatus(widgetId);
    if (status.isGenerating) {
      res.status(409).json({
        success: false,
        error: 'USP generation is already in progress',
      });
      return;
    }

    const jobId = await uspService.queueGeneration(widgetId, {
      regenerate: true,
      priority: 'high',
    });

    res.json({
      success: true,
      data: {
        jobId,
        message: 'USP regeneration started. Check back in a few moments.',
      },
    });
  } catch (error: any) {
    logger.error('Error regenerating USP:', error);
    next(error);
  }
};

/**
 * Get USP analytics for a widget
 * GET /api/widgets/:widgetId/usp/analytics
 */
export const getUSPAnalytics = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { widgetId } = req.params;

    if (!req.user?.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const widget = await verifyWidgetOwnership(widgetId, req.user.userId);
    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    const analytics = await uspService.getAnalytics(widgetId);

    res.json({
      success: true,
      data: {
        totalDisplays: analytics.totalDisplays,
        activeUSP: analytics.activeUSP ? {
          id: analytics.activeUSP.id,
          text: analytics.activeUSP.uspText,
          displayCount: analytics.activeUSP.displayCount,
          generatedAt: analytics.activeUSP.generatedAt,
          version: analytics.activeUSP.version,
        } : null,
        history: analytics.history.map(usp => ({
          id: usp.id,
          text: usp.uspText,
          status: usp.status,
          displayCount: usp.displayCount,
          version: usp.version,
          generatedAt: usp.generatedAt,
          metadata: usp.generationMetadata,
        })),
      },
    });
  } catch (error: any) {
    logger.error('Error getting USP analytics:', error);
    next(error);
  }
};
