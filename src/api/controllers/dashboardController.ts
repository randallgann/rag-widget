import { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { userService } from '../../services/userService';
import Channel from '../../db/models/Channel';
import Widget from '../../db/models/Widget';
import Video from '../../db/models/Video';

/**
 * Get dashboard stats for a user
 */
export const getDashboardStats = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get channel count
    const channelCount = await Channel.count({
      where: { userId: user.id, kind: 'channel' }
    });
    
    // Get channel IDs for this user
    const channels = await Channel.findAll({
      where: { userId: user.id, kind: 'channel' },
      attributes: ['id']
    });
    
    const channelIds = channels.map(channel => channel.id);
    
    // Get widget count
    // KC-20/F-04: standalone widgets (channel_id IS NULL) are owned via user_id. The channelId arm is
    // kept for legacy widgets whose user_id is NULL. NO channelIds.length short-circuit: an empty array
    // renders IN (NULL) and matches nothing, which is exactly right INSIDE the OR.
    const widgetCount = await Widget.count({
      where: { [Op.or]: [{ userId: user.id }, { channelId: channelIds }] }
    });

    // Get video count
    // NOT F-04. Videos are channel-scoped BY DEFINITION, so this short-circuit is correct and stays.
    const videoCount = channelIds.length > 0 ?
      await Video.count({
        where: { channelId: channelIds }
      }) : 0;
    
    // TODO: Get total queries count from analytics service
    const totalQueries = 0;

    return res.status(200).json({
      status: 'success',
      data: {
        channelCount,
        widgetCount,
        videoCount,
        totalQueries
      }
    });
  } catch (error) {
    logger.error('Get dashboard stats error:', error);
    next(error);
  }
};

/**
 * Get channels for a user
 */
export const getUserChannels = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get channels for this user
    const channels = await Channel.findAll({
      where: { userId: user.id, kind: 'channel' }
    });
    
    return res.status(200).json({
      status: 'success',
      data: { channels }
    });
  } catch (error) {
    logger.error('Get user channels error:', error);
    next(error);
  }
};

/**
 * Get widgets for a user
 */
export const getUserWidgets = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.user || !req.user.userId) {
      throw new AppError('Unauthorized', 401);
    }
    
    // Get user from our database
    const user = await userService.getUserByAuth0Id(req.user.userId);
    
    if (!user) {
      throw new AppError('User not found', 404);
    }
    
    // Get channel IDs for this user
    const channels = await Channel.findAll({
      where: { userId: user.id, kind: 'channel' },
      attributes: ['id']
    });
    
    const channelIds = channels.map(channel => channel.id);
    
    // Get the widgets this user OWNS.
    // KC-20/F-04: standalone widgets (channel_id IS NULL) are owned via user_id. The channelId arm is
    // kept for legacy widgets whose user_id is NULL. The short-circuit is gone: it returned [] for a
    // user with no channels WITHOUT RUNNING A QUERY AT ALL.
    const widgets = await Widget.findAll({
      where: { [Op.or]: [{ userId: user.id }, { channelId: channelIds }] }
    });
    
    return res.status(200).json({
      status: 'success',
      data: { widgets }
    });
  } catch (error) {
    logger.error('Get user widgets error:', error);
    next(error);
  }
};