/**
 * Guardrail Controller
 *
 * Handles API endpoints for guardrail configuration and analytics.
 * Provides both configuration management and analytics retrieval.
 */

import { Request, Response, NextFunction } from 'express';
import { logger } from '../../config/logger';
import Widget from '../../db/models/Widget';
import GuardrailEvent from '../../db/models/GuardrailEvent';
import {
  GuardrailMode,
  GuardrailConfig,
  UpdateGuardrailConfigRequest,
  GuardrailAnalyticsSummary,
  MODE_THRESHOLDS,
  DEFAULT_GUARDRAIL_CONFIG
} from '../../services/guardrails/types';
import { Op } from 'sequelize';
import { userService } from '../../services/userService';

/**
 * Get guardrail configuration for a widget
 */
export const getGuardrailConfig = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { widgetId } = req.params;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }

    const widget = await Widget.findByPk(widgetId);

    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    // Check ownership
    if (widget.userId !== user.id) {
      res.status(403).json({ success: false, error: 'Access denied' });
      return;
    }

    res.json({
      success: true,
      data: {
        mode: widget.guardrailMode || 'balanced',
        config: widget.guardrailConfig || DEFAULT_GUARDRAIL_CONFIG,
        modeThresholds: MODE_THRESHOLDS
      }
    });
  } catch (error: any) {
    logger.error('Error fetching guardrail config:', error);
    next(error);
  }
};

/**
 * Update guardrail configuration for a widget
 */
export const updateGuardrailConfig = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const updates: UpdateGuardrailConfigRequest = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }

    const widget = await Widget.findByPk(widgetId);

    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    // Check ownership
    if (widget.userId !== user.id) {
      res.status(403).json({ success: false, error: 'Access denied' });
      return;
    }

    // Validate mode if provided
    if (updates.mode !== undefined) {
      const validModes: GuardrailMode[] = ['strict', 'balanced', 'permissive', 'disabled'];
      if (!validModes.includes(updates.mode)) {
        res.status(400).json({
          success: false,
          error: `Invalid mode. Must be one of: ${validModes.join(', ')}`
        });
        return;
      }
      widget.guardrailMode = updates.mode;
    }

    // Validate and update threshold
    if (updates.relevanceThreshold !== undefined) {
      if (updates.relevanceThreshold < 0 || updates.relevanceThreshold > 1) {
        res.status(400).json({
          success: false,
          error: 'Relevance threshold must be between 0 and 1'
        });
        return;
      }
    }

    // Validate blocked patterns (must be valid regex)
    if (updates.blockedPatterns !== undefined) {
      for (const pattern of updates.blockedPatterns) {
        try {
          new RegExp(pattern);
        } catch (error) {
          res.status(400).json({
            success: false,
            error: `Invalid regex pattern: ${pattern}`
          });
          return;
        }
      }
    }

    // Build updated config
    const currentConfig = widget.guardrailConfig || DEFAULT_GUARDRAIL_CONFIG;
    const newConfig: GuardrailConfig = {
      mode: widget.guardrailMode,
      relevanceThreshold: updates.relevanceThreshold ?? currentConfig.relevanceThreshold,
      customRejectionMessage: updates.customRejectionMessage !== undefined
        ? updates.customRejectionMessage
        : currentConfig.customRejectionMessage,
      blockedPatterns: updates.blockedPatterns ?? currentConfig.blockedPatterns,
      allowedTopics: updates.allowedTopics ?? currentConfig.allowedTopics,
      enablePostLLMValidation: updates.enablePostLLMValidation ?? currentConfig.enablePostLLMValidation
    };

    widget.guardrailConfig = newConfig;
    await widget.save();

    logger.info(`Updated guardrail config for widget ${widgetId}`, {
      mode: widget.guardrailMode,
      userId: user.id
    });

    res.json({
      success: true,
      data: {
        mode: widget.guardrailMode,
        config: widget.guardrailConfig
      }
    });
  } catch (error: any) {
    logger.error('Error updating guardrail config:', error);
    next(error);
  }
};

/**
 * Get guardrail analytics for a widget
 */
export const getGuardrailAnalytics = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const { startDate, endDate, groupBy = 'day' } = req.query;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }

    const widget = await Widget.findByPk(widgetId);

    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    // Check ownership
    if (widget.userId !== user.id) {
      res.status(403).json({ success: false, error: 'Access denied' });
      return;
    }

    // Build date filters
    const dateFilter: any = {};
    if (startDate) {
      dateFilter[Op.gte] = new Date(startDate as string);
    }
    if (endDate) {
      dateFilter[Op.lte] = new Date(endDate as string);
    }

    // Default to last 30 days if no dates provided
    if (!startDate && !endDate) {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      dateFilter[Op.gte] = thirtyDaysAgo;
    }

    // Fetch events with aggregation
    const events = await GuardrailEvent.findAll({
      where: {
        widgetId,
        createdAt: dateFilter
      },
      order: [['createdAt', 'DESC']]
    });

    // Calculate summary statistics
    const summary = {
      totalQueries: events.length,
      rejectedQueries: events.filter(e => e.rejectionReason).length,
      offTopicRejections: events.filter(e => e.rejectionReason === 'off_topic').length,
      injectionAttempts: events.filter(e => e.rejectionReason === 'injection').length,
      lowRelevanceRejections: events.filter(e => e.rejectionReason === 'low_relevance').length,
      noDocumentRejections: events.filter(e => e.rejectionReason === 'no_documents').length,
      tokensSaved: events.reduce((sum, e) => sum + (e.tokensSaved || 0), 0),
      avgProcessingTimeMs: events.length > 0
        ? Math.round(events.reduce((sum, e) => sum + (e.processingTimeMs || 0), 0) / events.length)
        : 0
    };

    // Group by period
    const periodSummaries = groupEventsByPeriod(events, groupBy as string);

    // Get recent rejected queries for review
    const recentRejections = events
      .filter(e => e.rejectionReason)
      .slice(0, 10)
      .map(e => ({
        id: e.id,
        queryText: e.queryText.substring(0, 100) + (e.queryText.length > 100 ? '...' : ''),
        rejectionReason: e.rejectionReason,
        confidence: (e.classificationResult as any)?.confidence,
        createdAt: e.createdAt
      }));

    res.json({
      success: true,
      data: {
        summary,
        periodSummaries,
        recentRejections
      }
    });
  } catch (error: any) {
    logger.error('Error fetching guardrail analytics:', error);
    next(error);
  }
};

/**
 * Test guardrail classification without logging
 */
export const testGuardrailClassification = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { widgetId } = req.params;
    const { query } = req.body;

    if (!req.user || !req.user.userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const user = await userService.getUserByAuth0Id(req.user.userId);
    if (!user) {
      res.status(401).json({ success: false, error: 'User not found' });
      return;
    }

    if (!query || typeof query !== 'string') {
      res.status(400).json({ success: false, error: 'Query is required' });
      return;
    }

    const widget = await Widget.findByPk(widgetId);

    if (!widget) {
      res.status(404).json({ success: false, error: 'Widget not found' });
      return;
    }

    // Check ownership
    if (widget.userId !== user.id) {
      res.status(403).json({ success: false, error: 'Access denied' });
      return;
    }

    // Import dynamically to avoid circular dependencies
    const { intentClassifier } = await import('../../services/guardrails/intentClassifier');

    const result = await intentClassifier.classify({
      widget,
      query
    });

    res.json({
      success: true,
      data: {
        isOnTopic: result.isOnTopic,
        confidence: result.confidence,
        rejectionReason: result.rejectionReason,
        processingTimeMs: result.processingTimeMs,
        topDocuments: result.topDocuments.map(d => ({
          id: d.id,
          score: d.score
        }))
      }
    });
  } catch (error: any) {
    logger.error('Error testing guardrail classification:', error);
    next(error);
  }
};

/**
 * Helper function to group events by period
 */
function groupEventsByPeriod(
  events: GuardrailEvent[],
  groupBy: string
): GuardrailAnalyticsSummary[] {
  const grouped: Record<string, GuardrailEvent[]> = {};

  for (const event of events) {
    const date = new Date(event.createdAt);
    let key: string;

    switch (groupBy) {
      case 'hour':
        key = date.toISOString().substring(0, 13) + ':00';
        break;
      case 'week': {
        // Get start of week (Sunday)
        const startOfWeek = new Date(date);
        startOfWeek.setDate(date.getDate() - date.getDay());
        key = startOfWeek.toISOString().substring(0, 10);
        break;
      }
      case 'month':
        key = date.toISOString().substring(0, 7);
        break;
      case 'day':
      default:
        key = date.toISOString().substring(0, 10);
    }

    if (!grouped[key]) {
      grouped[key] = [];
    }
    grouped[key].push(event);
  }

  return Object.entries(grouped)
    .map(([date, events]) => ({
      date,
      totalQueries: events.length,
      rejectedQueries: events.filter(e => e.rejectionReason).length,
      offTopicRejections: events.filter(e => e.rejectionReason === 'off_topic').length,
      injectionAttempts: events.filter(e => e.rejectionReason === 'injection').length,
      lowRelevanceRejections: events.filter(e => e.rejectionReason === 'low_relevance').length,
      tokensSaved: events.reduce((sum, e) => sum + (e.tokensSaved || 0), 0),
      avgProcessingTimeMs: events.length > 0
        ? Math.round(events.reduce((sum, e) => sum + (e.processingTimeMs || 0), 0) / events.length)
        : 0
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
