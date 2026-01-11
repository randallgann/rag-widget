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

/**
 * Initialize the session store table.
 * This must be called before the app starts accepting requests.
 * Throws an error if the table cannot be created.
 */
export async function initializeSessionStore(): Promise<void> {
  try {
    await sessionStore.sync();

    // Verify the table was actually created by querying it
    const [results] = await sequelize.query(
      "SELECT EXISTS (SELECT FROM pg_tables WHERE tablename = 'express_sessions') AS table_exists"
    );

    const tableExists = (results as any)[0]?.table_exists;
    if (!tableExists) {
      throw new Error('express_sessions table was not created despite sync() succeeding');
    }

    logger.info('Session store table (express_sessions) created/synced successfully');
  } catch (err: any) {
    const errorMessage = `
================================================================================
FATAL: Failed to initialize session store (express_sessions table)
================================================================================
Error: ${err.message}

This table is required for user authentication sessions. Without it, users
cannot log in or maintain their session state.

Possible causes:
1. Database connection failed
2. Insufficient database permissions to create tables
3. Database disk space is full
4. PostgreSQL extension or configuration issue

To fix:
1. Ensure PostgreSQL is running and accessible
2. Check database credentials and permissions
3. Verify the database user can CREATE TABLE
4. Check PostgreSQL logs for more details

The application cannot start without this table.
================================================================================
`;
    logger.error(errorMessage);
    throw new Error(`Session store initialization failed: ${err.message}`);
  }
}