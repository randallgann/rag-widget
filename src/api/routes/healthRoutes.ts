import { Router, Request, Response } from 'express';
import { testDbConnection } from '../../config/db';
import { logger } from '../../config/logger';

const router = Router();

// Liveness probe - is the process running?
// This endpoint should always return 200 if the Node.js process is alive
router.get('/live', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok' });
});

// Readiness probe - can the pod serve traffic?
// This endpoint checks if dependencies (database) are available
router.get('/ready', async (_req: Request, res: Response) => {
  try {
    // Check database connectivity with no retries for quick response
    await testDbConnection(1, 0);
    res.status(200).json({ status: 'ready', database: 'connected' });
  } catch (error) {
    logger.warn('Readiness check failed: database unavailable');
    res.status(503).json({ status: 'not ready', error: 'database unavailable' });
  }
});

export default router;
