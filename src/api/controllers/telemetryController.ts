import { Request, Response } from 'express';
import { telemetryService } from '../../services/telemetry/telemetryService';
import { logger } from '../../config/logger';
import { TelemetryIngestPayload, TelemetryQuery } from '../../types/telemetry';

/**
 * Ingest a telemetry record.
 * @route POST /api/telemetry
 */
export const ingestTelemetry = async (req: Request, res: Response) => {
  try {
    const payload: TelemetryIngestPayload = req.body;

    // Validate required fields - either channelId or widgetId must be present
    if (!payload.messageId || payload.rttMs === undefined || !payload.modelName) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields: messageId, rttMs, modelName'
      });
    }

    // At least one of channelId or widgetId must be provided
    if (!payload.channelId && !payload.widgetId) {
      return res.status(400).json({
        success: false,
        message: 'Either channelId or widgetId must be provided'
      });
    }

    // Get user ID from authenticated request (may be undefined for widget users)
    const userId = (req as Request & { user?: { id: string } }).user?.id;

    const record = await telemetryService.ingest(payload, userId);

    return res.status(201).json({
      success: true,
      data: {
        id: record.id,
        messageId: record.messageId,
        rttMs: record.rttMs
      }
    });
  } catch (error) {
    logger.error('Error ingesting telemetry:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to ingest telemetry'
    });
  }
};

/**
 * Get aggregated telemetry metrics.
 * @route GET /api/telemetry/metrics
 */
export const getMetrics = async (req: Request, res: Response) => {
  try {
    // Parse query parameters
    const {
      channelId,
      modelName,
      region,
      startDate,
      endDate,
      granularity = 'hour'
    } = req.query;

    // Validate date range
    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'startDate and endDate are required'
      });
    }

    const query: TelemetryQuery = {
      channelId: channelId as string | undefined,
      modelName: modelName as string | undefined,
      region: region as string | undefined,
      startDate: new Date(startDate as string),
      endDate: new Date(endDate as string),
      granularity: (granularity as 'minute' | 'hour' | 'day') || 'hour'
    };

    // Validate granularity
    if (!['minute', 'hour', 'day'].includes(query.granularity)) {
      return res.status(400).json({
        success: false,
        message: 'granularity must be one of: minute, hour, day'
      });
    }

    const metrics = await telemetryService.getMetrics(query);

    return res.status(200).json({
      success: true,
      data: metrics
    });
  } catch (error) {
    logger.error('Error fetching telemetry metrics:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch telemetry metrics'
    });
  }
};

/**
 * Get recent telemetry for a specific channel.
 * @route GET /api/telemetry/channel/:channelId
 */
export const getChannelTelemetry = async (req: Request, res: Response) => {
  try {
    const { channelId } = req.params;
    const { limit = '100' } = req.query;

    if (!channelId) {
      return res.status(400).json({
        success: false,
        message: 'channelId is required'
      });
    }

    const records = await telemetryService.getRecentByChannel(
      channelId,
      Math.min(Number(limit), 500) // Cap at 500 records
    );

    return res.status(200).json({
      success: true,
      data: records
    });
  } catch (error) {
    logger.error('Error fetching channel telemetry:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch channel telemetry'
    });
  }
};

/**
 * Get available models for filtering.
 * @route GET /api/telemetry/models
 */
export const getAvailableModels = async (req: Request, res: Response) => {
  try {
    const { Op } = await import('sequelize');
    const ChatTelemetry = (await import('../../db/models/ChatTelemetry')).default;

    const models = await ChatTelemetry.findAll({
      attributes: ['modelName'],
      group: ['modelName'],
      where: {
        modelName: { [Op.ne]: null as unknown as string }
      },
      raw: true
    });

    return res.status(200).json({
      success: true,
      data: (models as unknown as Array<{ modelName: string }>).map(m => m.modelName)
    });
  } catch (error) {
    logger.error('Error fetching available models:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch available models'
    });
  }
};

/**
 * Get available regions for filtering.
 * @route GET /api/telemetry/regions
 */
export const getAvailableRegions = async (req: Request, res: Response) => {
  try {
    const { Op } = await import('sequelize');
    const ChatTelemetry = (await import('../../db/models/ChatTelemetry')).default;

    const regions = await ChatTelemetry.findAll({
      attributes: ['region'],
      group: ['region'],
      where: {
        region: { [Op.ne]: null as unknown as string }
      },
      raw: true
    });

    return res.status(200).json({
      success: true,
      data: (regions as unknown as Array<{ region: string | null }>).map(r => r.region).filter(Boolean)
    });
  } catch (error) {
    logger.error('Error fetching available regions:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch available regions'
    });
  }
};
