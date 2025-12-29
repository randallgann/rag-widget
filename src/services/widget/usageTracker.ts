import { logger } from '../../config/logger';
import crypto from 'crypto';
import sequelize from '../../config/db';
import { QueryTypes } from 'sequelize';

interface UsageRecord {
  apiKeyId: string;
  widgetId: string;
  queryHash: string;
  promptTokens: number;
  completionTokens: number;
  responseTimeMs: number;
  originDomain: string;
}

interface DailyUsageSummary {
  date: string;
  totalQueries: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  uniqueUsers: number;
  averageResponseTimeMs: number;
}

class UsageTracker {
  /**
   * Hash a query string for deduplication and privacy
   */
  hashQuery(query: string): string {
    return crypto.createHash('sha256').update(query.toLowerCase().trim()).digest('hex').substring(0, 16);
  }

  /**
   * Hash an IP address for anonymized tracking
   */
  hashIP(ip: string): string {
    // Use a daily salt to prevent long-term tracking while still allowing daily analytics
    const dailySalt = new Date().toISOString().split('T')[0];
    return crypto.createHash('sha256').update(ip + dailySalt).digest('hex').substring(0, 16);
  }

  /**
   * Record API usage for billing and analytics
   */
  async recordUsage(record: UsageRecord): Promise<void> {
    try {
      await sequelize.query(
        `INSERT INTO usage_logs (
          id, api_key_id, widget_id, query_hash,
          prompt_tokens, completion_tokens, response_time_ms,
          origin_domain, created_at
        ) VALUES (
          :id, :apiKeyId, :widgetId, :queryHash,
          :promptTokens, :completionTokens, :responseTimeMs,
          :originDomain, NOW()
        )`,
        {
          replacements: {
            id: crypto.randomUUID(),
            apiKeyId: record.apiKeyId,
            widgetId: record.widgetId,
            queryHash: record.queryHash,
            promptTokens: record.promptTokens,
            completionTokens: record.completionTokens,
            responseTimeMs: record.responseTimeMs,
            originDomain: record.originDomain
          },
          type: QueryTypes.INSERT
        }
      );

      logger.debug('Recorded widget usage', {
        apiKeyId: record.apiKeyId,
        tokens: record.promptTokens + record.completionTokens,
        responseTimeMs: record.responseTimeMs
      });
    } catch (error) {
      // Log but don't throw - usage tracking should not block requests
      logger.error('Failed to record usage:', error);
    }
  }

  /**
   * Get usage summary for an API key
   */
  async getUsageSummary(
    apiKeyId: string,
    startDate: Date,
    endDate: Date
  ): Promise<DailyUsageSummary[]> {
    try {
      const results = await sequelize.query(
        `SELECT
          DATE(created_at) as date,
          COUNT(*) as total_queries,
          SUM(prompt_tokens) as total_prompt_tokens,
          SUM(completion_tokens) as total_completion_tokens,
          COUNT(DISTINCT origin_domain) as unique_users,
          AVG(response_time_ms) as average_response_time_ms
        FROM usage_logs
        WHERE api_key_id = :apiKeyId
          AND created_at >= :startDate
          AND created_at <= :endDate
        GROUP BY DATE(created_at)
        ORDER BY date DESC`,
        {
          replacements: {
            apiKeyId,
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString()
          },
          type: QueryTypes.SELECT
        }
      ) as any[];

      return results.map(row => ({
        date: row.date,
        totalQueries: parseInt(row.total_queries),
        totalPromptTokens: parseInt(row.total_prompt_tokens) || 0,
        totalCompletionTokens: parseInt(row.total_completion_tokens) || 0,
        uniqueUsers: parseInt(row.unique_users),
        averageResponseTimeMs: parseFloat(row.average_response_time_ms) || 0
      }));
    } catch (error) {
      logger.error('Failed to get usage summary:', error);
      return [];
    }
  }

  /**
   * Get total token usage for an API key in the current billing period
   */
  async getTotalTokens(apiKeyId: string, periodStart: Date): Promise<number> {
    try {
      const results = await sequelize.query(
        `SELECT
          COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0) as total_tokens
        FROM usage_logs
        WHERE api_key_id = :apiKeyId
          AND created_at >= :periodStart`,
        {
          replacements: {
            apiKeyId,
            periodStart: periodStart.toISOString()
          },
          type: QueryTypes.SELECT
        }
      ) as any[];

      return parseInt(results[0]?.total_tokens) || 0;
    } catch (error) {
      logger.error('Failed to get total tokens:', error);
      return 0;
    }
  }

  /**
   * Get query count for an API key in a time window (for rate limiting)
   */
  async getQueryCount(apiKeyId: string, windowMs: number): Promise<number> {
    try {
      const windowStart = new Date(Date.now() - windowMs);

      const results = await sequelize.query(
        `SELECT COUNT(*) as query_count
        FROM usage_logs
        WHERE api_key_id = :apiKeyId
          AND created_at >= :windowStart`,
        {
          replacements: {
            apiKeyId,
            windowStart: windowStart.toISOString()
          },
          type: QueryTypes.SELECT
        }
      ) as any[];

      return parseInt(results[0]?.query_count) || 0;
    } catch (error) {
      logger.error('Failed to get query count:', error);
      return 0;
    }
  }

  /**
   * Check if API key has exceeded its daily token limit
   */
  async checkTokenLimit(apiKeyId: string, dailyLimit: number): Promise<boolean> {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const totalTokens = await this.getTotalTokens(apiKeyId, todayStart);
    return totalTokens < dailyLimit;
  }
}

export const usageTracker = new UsageTracker();
