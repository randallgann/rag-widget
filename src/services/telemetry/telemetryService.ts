/**
 * Backend telemetry service for persisting and querying chat interaction metrics.
 */

import ChatTelemetry from '../../db/models/ChatTelemetry';
import { logger } from '../../config/logger';
import { Op, fn, col, literal } from 'sequelize';
import sequelize from '../../config/db';
import {
  TelemetryIngestPayload,
  TelemetryMetrics,
  TelemetryTimeSeriesPoint,
  TelemetryByModel,
  TelemetryByRegion,
  TelemetryMetricsResponse,
  TelemetryQuery
} from '../../types/telemetry';

/**
 * Service for telemetry database operations.
 */
export class TelemetryService {
  /**
   * Insert a new telemetry record.
   */
  async ingest(payload: TelemetryIngestPayload, userId?: string): Promise<ChatTelemetry> {
    try {
      const record = await ChatTelemetry.create({
        userId: userId || null,
        channelId: payload.channelId || null,
        widgetId: payload.widgetId || null,
        messageId: payload.messageId,
        rttMs: payload.rttMs,
        ttftMs: payload.ttftMs,
        modelName: payload.modelName,
        region: payload.region,
        isError: payload.isError,
        isPartial: payload.isPartial,
        errorMessage: payload.errorMessage
      });

      logger.debug('Telemetry record created', {
        id: record.id,
        messageId: payload.messageId,
        rttMs: payload.rttMs
      });

      return record;
    } catch (error) {
      logger.error('Failed to create telemetry record', { error, payload });
      throw error;
    }
  }

  /**
   * Get aggregated metrics for a time range.
   */
  async getMetrics(query: TelemetryQuery): Promise<TelemetryMetricsResponse> {
    const whereClause: Record<string, unknown> = {
      createdAt: {
        [Op.between]: [query.startDate, query.endDate]
      }
    };

    if (query.channelId) {
      whereClause.channelId = query.channelId;
    }
    if (query.widgetId) {
      whereClause.widgetId = query.widgetId;
    }
    if (query.modelName) {
      whereClause.modelName = query.modelName;
    }
    if (query.region) {
      whereClause.region = query.region;
    }

    // Get summary metrics
    const summary = await this.getSummaryMetrics(whereClause);

    // Get time series
    const timeSeries = await this.getTimeSeries(whereClause, query.granularity);

    // Get breakdown by model
    const byModel = await this.getByModel(whereClause);

    // Get breakdown by region (if region data exists)
    const byRegion = await this.getByRegion(whereClause);

    return {
      summary,
      timeSeries,
      byModel,
      byRegion: byRegion.length > 0 ? byRegion : undefined
    };
  }

  /**
   * Get summary metrics (avg, percentiles, error rate).
   */
  private async getSummaryMetrics(whereClause: Record<string, unknown>): Promise<TelemetryMetrics> {
    const result = await ChatTelemetry.findOne({
      attributes: [
        [fn('COUNT', col('id')), 'totalMessages'],
        [fn('AVG', col('rtt_ms')), 'avgRttMs'],
        [fn('AVG', col('ttft_ms')), 'avgTtftMs'],
        [literal('0') as unknown as string, 'p50RttMs'], // Placeholder - actual percentiles computed separately
        [literal('0') as unknown as string, 'p95RttMs'],
        [literal('0') as unknown as string, 'p99RttMs'],
        [literal('AVG(CASE WHEN is_error THEN 1 ELSE 0 END)'), 'errorRate']
      ],
      where: whereClause,
      raw: true
    });

    // PostgreSQL percentile functions need special handling
    // Fall back to a separate query for percentiles
    const percentiles = await this.getPercentiles(whereClause);

    const data = result as unknown as Record<string, number | null>;

    return {
      totalMessages: Number(data.totalMessages) || 0,
      avgRttMs: Math.round(Number(data.avgRttMs) || 0),
      avgTtftMs: Math.round(Number(data.avgTtftMs) || 0),
      p50RttMs: percentiles.p50,
      p95RttMs: percentiles.p95,
      p99RttMs: percentiles.p99,
      errorRate: Number(data.errorRate) || 0
    };
  }

  /**
   * Get percentiles using PostgreSQL's percentile_cont function.
   */
  private async getPercentiles(whereClause: Record<string, unknown>): Promise<{ p50: number; p95: number; p99: number }> {
    try {
      // Build WHERE clause for raw query
      const conditions: string[] = [];
      const replacements: Record<string, unknown> = {};

      if (whereClause.createdAt) {
        const dateRange = whereClause.createdAt as { [Op.between]: [Date, Date] };
        conditions.push('created_at BETWEEN :startDate AND :endDate');
        replacements.startDate = dateRange[Op.between][0];
        replacements.endDate = dateRange[Op.between][1];
      }
      if (whereClause.channelId) {
        conditions.push('channel_id = :channelId');
        replacements.channelId = whereClause.channelId;
      }
      if (whereClause.widgetId) {
        conditions.push('widget_id = :widgetId');
        replacements.widgetId = whereClause.widgetId;
      }
      if (whereClause.modelName) {
        conditions.push('model_name = :modelName');
        replacements.modelName = whereClause.modelName;
      }
      if (whereClause.region) {
        conditions.push('region = :region');
        replacements.region = whereClause.region;
      }

      const whereSQL = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const [results] = await sequelize.query(`
        SELECT
          COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY rtt_ms), 0) as p50,
          COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY rtt_ms), 0) as p95,
          COALESCE(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY rtt_ms), 0) as p99
        FROM chat_telemetry
        ${whereSQL}
      `, { replacements });

      const row = results[0] as { p50: number; p95: number; p99: number } | undefined;
      return {
        p50: Math.round(Number(row?.p50) || 0),
        p95: Math.round(Number(row?.p95) || 0),
        p99: Math.round(Number(row?.p99) || 0)
      };
    } catch (error) {
      logger.error('Failed to get percentiles', { error });
      return { p50: 0, p95: 0, p99: 0 };
    }
  }

  /**
   * Get time series data grouped by the specified granularity.
   */
  private async getTimeSeries(
    whereClause: Record<string, unknown>,
    granularity: 'minute' | 'hour' | 'day'
  ): Promise<TelemetryTimeSeriesPoint[]> {
    const truncFormat = granularity === 'minute' ? 'minute' : granularity === 'hour' ? 'hour' : 'day';

    const results = await ChatTelemetry.findAll({
      attributes: [
        [fn('DATE_TRUNC', truncFormat, col('created_at')), 'timestamp'],
        [fn('AVG', col('rtt_ms')), 'avgRttMs'],
        [fn('AVG', col('ttft_ms')), 'avgTtftMs'],
        [fn('COUNT', col('id')), 'count']
      ],
      where: whereClause,
      group: [fn('DATE_TRUNC', truncFormat, col('created_at'))],
      order: [[fn('DATE_TRUNC', truncFormat, col('created_at')), 'ASC']],
      raw: true
    });

    return results.map((row: unknown) => {
      const data = row as Record<string, unknown>;
      return {
        timestamp: String(data.timestamp),
        avgRttMs: Math.round(Number(data.avgRttMs) || 0),
        avgTtftMs: data.avgTtftMs ? Math.round(Number(data.avgTtftMs)) : undefined,
        count: Number(data.count) || 0
      };
    });
  }

  /**
   * Get metrics grouped by model.
   */
  private async getByModel(whereClause: Record<string, unknown>): Promise<TelemetryByModel[]> {
    // Build WHERE clause for raw query
    const conditions: string[] = [];
    const replacements: Record<string, unknown> = {};

    if (whereClause.createdAt) {
      const dateRange = whereClause.createdAt as { [Op.between]: [Date, Date] };
      conditions.push('created_at BETWEEN :startDate AND :endDate');
      replacements.startDate = dateRange[Op.between][0];
      replacements.endDate = dateRange[Op.between][1];
    }
    if (whereClause.channelId) {
      conditions.push('channel_id = :channelId');
      replacements.channelId = whereClause.channelId;
    }
    if (whereClause.widgetId) {
      conditions.push('widget_id = :widgetId');
      replacements.widgetId = whereClause.widgetId;
    }
    if (whereClause.modelName) {
      conditions.push('model_name = :modelName');
      replacements.modelName = whereClause.modelName;
    }
    if (whereClause.region) {
      conditions.push('region = :region');
      replacements.region = whereClause.region;
    }

    const whereSQL = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [results] = await sequelize.query(`
      SELECT
        model_name as "modelName",
        ROUND(AVG(rtt_ms)) as "avgRttMs",
        ROUND(AVG(ttft_ms)) as "avgTtftMs",
        ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY rtt_ms)) as "p50RttMs",
        ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY rtt_ms)) as "p95RttMs",
        ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY rtt_ms)) as "p99RttMs",
        COUNT(*) as count
      FROM chat_telemetry
      ${whereSQL}
      GROUP BY model_name
      ORDER BY count DESC
    `, { replacements });

    return (results as Record<string, unknown>[]).map(row => ({
      modelName: String(row.modelName),
      avgRttMs: Number(row.avgRttMs) || 0,
      avgTtftMs: row.avgTtftMs ? Number(row.avgTtftMs) : undefined,
      p50RttMs: Number(row.p50RttMs) || 0,
      p95RttMs: Number(row.p95RttMs) || 0,
      p99RttMs: Number(row.p99RttMs) || 0,
      count: Number(row.count) || 0
    }));
  }

  /**
   * Get metrics grouped by region.
   */
  private async getByRegion(whereClause: Record<string, unknown>): Promise<TelemetryByRegion[]> {
    const results = await ChatTelemetry.findAll({
      attributes: [
        'region',
        [fn('AVG', col('rtt_ms')), 'avgRttMs'],
        [fn('AVG', col('ttft_ms')), 'avgTtftMs'],
        [fn('COUNT', col('id')), 'count']
      ],
      where: {
        ...whereClause,
        region: { [Op.ne]: null }
      },
      group: ['region'],
      order: [[fn('COUNT', col('id')), 'DESC']],
      raw: true
    });

    return results.map((row: unknown) => {
      const data = row as Record<string, unknown>;
      return {
        region: String(data.region),
        avgRttMs: Math.round(Number(data.avgRttMs) || 0),
        avgTtftMs: data.avgTtftMs ? Math.round(Number(data.avgTtftMs)) : undefined,
        count: Number(data.count) || 0
      };
    });
  }

  /**
   * Get recent telemetry records for a channel.
   */
  async getRecentByChannel(channelId: string, limit: number = 100): Promise<ChatTelemetry[]> {
    return ChatTelemetry.findAll({
      where: { channelId },
      order: [['createdAt', 'DESC']],
      limit
    });
  }

  /**
   * Delete telemetry records older than the specified days (for retention policy).
   */
  async deleteOlderThan(days: number): Promise<number> {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);

    const deleted = await ChatTelemetry.destroy({
      where: {
        createdAt: { [Op.lt]: cutoffDate }
      }
    });

    logger.info(`Deleted ${deleted} telemetry records older than ${days} days`);
    return deleted;
  }
}

// Export singleton instance
export const telemetryService = new TelemetryService();
