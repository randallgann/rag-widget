import session from 'express-session';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const connectSessionSequelize = require('connect-session-sequelize');
import sequelize from './db';
import { logger } from './logger';

// Create session store
const SequelizeStore = connectSessionSequelize(session.Store);

export const sessionStore = new SequelizeStore({
  db: sequelize,
  tableName: 'express_sessions',
  checkExpirationInterval: 15 * 60 * 1000, // Check every 15 minutes
  expiration: 24 * 60 * 60 * 1000, // 24 hours
});

// Sync the session table
sessionStore.sync().then(() => {
  logger.info('Session store table created/synced');
}).catch((err: any) => {
  logger.error('Failed to sync session store:', err);
});