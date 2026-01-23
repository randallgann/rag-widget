import UserActivityLog, { ActivityAction } from '../db/models/UserActivityLog';
import { logger } from '../config/logger';

export interface LogActivityOptions {
  userId: string;
  action: ActivityAction;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, any>;
}

export interface GetActivityOptions {
  page?: number;
  limit?: number;
  action?: ActivityAction;
}

export interface ActivityLogEntry {
  id: string;
  action: ActivityAction;
  timestamp: string;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, any>;
}

export interface PaginatedActivityResponse {
  activities: ActivityLogEntry[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

/**
 * Service for managing user activity logs
 */
class UserActivityService {
  /**
   * Log a user activity event
   */
  async logActivity(options: LogActivityOptions): Promise<UserActivityLog> {
    const { userId, action, ipAddress, userAgent, metadata } = options;

    try {
      const activityLog = await UserActivityLog.create({
        userId,
        action,
        timestamp: new Date(),
        ipAddress: ipAddress || null,
        userAgent: userAgent || null,
        metadata: metadata || {}
      });

      logger.info(`Activity logged for user ${userId}: ${action}`, {
        activityId: activityLog.id,
        action
      });

      return activityLog;
    } catch (error) {
      logger.error(`Error logging activity for user ${userId}:`, error);
      throw error;
    }
  }

  /**
   * Get login history for a user with pagination
   */
  async getLoginHistory(userId: string, options: GetActivityOptions = {}): Promise<PaginatedActivityResponse> {
    const { page = 1, limit = 20 } = options;
    const offset = (page - 1) * limit;

    try {
      const { count, rows } = await UserActivityLog.findAndCountAll({
        where: {
          userId,
          action: 'login'
        },
        order: [['timestamp', 'DESC']],
        limit,
        offset
      });

      const activities: ActivityLogEntry[] = rows.map(log => ({
        id: log.id,
        action: log.action,
        timestamp: log.timestamp.toISOString(),
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        metadata: log.metadata
      }));

      return {
        activities,
        pagination: {
          page,
          limit,
          total: count,
          totalPages: Math.ceil(count / limit)
        }
      };
    } catch (error) {
      logger.error(`Error fetching login history for user ${userId}:`, error);
      throw error;
    }
  }

  /**
   * Get all activity for a user with pagination
   */
  async getAllActivity(userId: string, options: GetActivityOptions = {}): Promise<PaginatedActivityResponse> {
    const { page = 1, limit = 20, action } = options;
    const offset = (page - 1) * limit;

    try {
      const whereClause: any = { userId };
      if (action) {
        whereClause.action = action;
      }

      const { count, rows } = await UserActivityLog.findAndCountAll({
        where: whereClause,
        order: [['timestamp', 'DESC']],
        limit,
        offset
      });

      const activities: ActivityLogEntry[] = rows.map(log => ({
        id: log.id,
        action: log.action,
        timestamp: log.timestamp.toISOString(),
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        metadata: log.metadata
      }));

      return {
        activities,
        pagination: {
          page,
          limit,
          total: count,
          totalPages: Math.ceil(count / limit)
        }
      };
    } catch (error) {
      logger.error(`Error fetching activity for user ${userId}:`, error);
      throw error;
    }
  }

  /**
   * Get the most recent login for a user
   */
  async getLastLogin(userId: string): Promise<ActivityLogEntry | null> {
    try {
      const log = await UserActivityLog.findOne({
        where: {
          userId,
          action: 'login'
        },
        order: [['timestamp', 'DESC']]
      });

      if (!log) {
        return null;
      }

      return {
        id: log.id,
        action: log.action,
        timestamp: log.timestamp.toISOString(),
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        metadata: log.metadata
      };
    } catch (error) {
      logger.error(`Error fetching last login for user ${userId}:`, error);
      throw error;
    }
  }
}

export const userActivityService = new UserActivityService();
