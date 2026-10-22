import { Request, Response } from 'express';
import { logger } from '../../config/logger';
import { maxDocumentBytes, maxMediaBytes } from '../../services/uploads/uploadLimits';

/**
 * Get application configuration based on environment
 * Provides frontend with environment-specific settings
 */
export const getConfig = (req: Request, res: Response) => {
  try {
    const environment = process.env.NODE_ENV || 'development';
    const isProduction = environment === 'production';
    
    const config = {
      environment,
      showDebug: !isProduction,
      // Issue #38: the upload caps the server enforces, so the dashboard shows the same ones.
      uploadLimits: {
        maxMediaBytes: maxMediaBytes(),
        maxDocumentBytes: maxDocumentBytes(),
      },
      // Add other environment-specific config here as needed
      // apiVersion: '1.0.0',
      // featureFlags: { ... },
      // etc.
    };

    logger.debug('Config requested', { 
      environment, 
      showDebug: config.showDebug,
      userAgent: req.headers['user-agent']?.substring(0, 50) 
    });

    res.json({
      success: true,
      data: config
    });
  } catch (error: any) {
    logger.error('Error getting config:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get application configuration'
    });
  }
};