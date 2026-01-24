/**
 * Database Migration Runner
 *
 * A simple TypeScript-based migration runner that executes versioned SQL files
 * in order. Tracks applied migrations in a `schema_migrations` table.
 *
 * Usage:
 *   npm run db:migrate              - Run all pending migrations
 *   npm run db:migrate:status       - Show migration status
 *   npm run db:migrate:rollback     - Rollback last migration (if down file exists)
 *
 * Migration file naming convention:
 *   NNN_description.sql             - Up migration (required)
 *   NNN_description.down.sql        - Down migration (optional, for rollback)
 *
 * Example:
 *   001_initial_schema.sql
 *   001_initial_schema.down.sql
 *   002_add_users_table.sql
 */

import { Pool, PoolClient } from 'pg';
import * as fs from 'fs';
import * as path from 'path';

// Configuration from environment variables
const config = {
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  user: process.env.DB_USERNAME || process.env.POSTGRES_USER || 'postgres',
  password: process.env.DB_PASSWORD || process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.DB_NAME || process.env.POSTGRES_DB || 'youtube_rag',
};

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const MIGRATIONS_TABLE = 'schema_migrations';

interface Migration {
  version: string;
  name: string;
  filename: string;
  applied?: boolean;
  appliedAt?: Date;
}

/**
 * Create a connection pool
 */
function createPool(): Pool {
  return new Pool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    max: 5,
    connectionTimeoutMillis: 10000,
  });
}

/**
 * Ensure the schema_migrations table exists
 */
async function ensureMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
      version VARCHAR(20) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

/**
 * Get list of applied migrations from database
 */
async function getAppliedMigrations(client: PoolClient): Promise<Map<string, Date>> {
  const result = await client.query(`
    SELECT version, applied_at FROM ${MIGRATIONS_TABLE} ORDER BY version
  `);

  const applied = new Map<string, Date>();
  for (const row of result.rows) {
    applied.set(row.version, row.applied_at);
  }
  return applied;
}

/**
 * Parse migration files from disk
 */
function getMigrationFiles(): Migration[] {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    console.log(`Creating migrations directory: ${MIGRATIONS_DIR}`);
    fs.mkdirSync(MIGRATIONS_DIR, { recursive: true });
    return [];
  }

  const files = fs.readdirSync(MIGRATIONS_DIR);

  // Filter for .sql files that match our naming pattern (excluding .down.sql)
  const upMigrations = files
    .filter(f => f.endsWith('.sql') && !f.endsWith('.down.sql'))
    .filter(f => /^\d{3}_/.test(f))
    .sort();

  return upMigrations.map(filename => {
    const match = filename.match(/^(\d{3})_(.+)\.sql$/);
    if (!match) {
      throw new Error(`Invalid migration filename: ${filename}`);
    }

    return {
      version: match[1],
      name: match[2].replace(/_/g, ' '),
      filename,
    };
  });
}

/**
 * Read migration SQL file
 */
function readMigrationFile(filename: string): string {
  const filepath = path.join(MIGRATIONS_DIR, filename);
  return fs.readFileSync(filepath, 'utf-8');
}

/**
 * Check if a down migration exists
 */
function hasDownMigration(upFilename: string): boolean {
  const downFilename = upFilename.replace('.sql', '.down.sql');
  return fs.existsSync(path.join(MIGRATIONS_DIR, downFilename));
}

/**
 * Run a single migration
 */
async function runMigration(client: PoolClient, migration: Migration): Promise<void> {
  console.log(`\n  Running migration ${migration.version}: ${migration.name}`);

  const sql = readMigrationFile(migration.filename);

  // Begin transaction
  await client.query('BEGIN');

  try {
    // Execute migration SQL
    await client.query(sql);

    // Record migration as applied
    await client.query(`
      INSERT INTO ${MIGRATIONS_TABLE} (version, name) VALUES ($1, $2)
    `, [migration.version, migration.name]);

    // Commit transaction
    await client.query('COMMIT');
    console.log(`  ✓ Migration ${migration.version} applied successfully`);
  } catch (error) {
    // Rollback on error
    await client.query('ROLLBACK');
    throw error;
  }
}

/**
 * Rollback a single migration
 */
async function rollbackMigration(client: PoolClient, migration: Migration): Promise<void> {
  const downFilename = migration.filename.replace('.sql', '.down.sql');

  if (!hasDownMigration(migration.filename)) {
    throw new Error(`No down migration found: ${downFilename}`);
  }

  console.log(`\n  Rolling back migration ${migration.version}: ${migration.name}`);

  const sql = readMigrationFile(downFilename);

  // Begin transaction
  await client.query('BEGIN');

  try {
    // Execute rollback SQL
    await client.query(sql);

    // Remove migration record
    await client.query(`
      DELETE FROM ${MIGRATIONS_TABLE} WHERE version = $1
    `, [migration.version]);

    // Commit transaction
    await client.query('COMMIT');
    console.log(`  ✓ Migration ${migration.version} rolled back successfully`);
  } catch (error) {
    // Rollback on error
    await client.query('ROLLBACK');
    throw error;
  }
}

/**
 * Run all pending migrations
 */
async function migrate(): Promise<void> {
  console.log('\n========================================');
  console.log('  Database Migration Runner');
  console.log('========================================\n');
  console.log(`  Database: ${config.database}@${config.host}:${config.port}`);

  const pool = createPool();
  const client = await pool.connect();

  try {
    // Ensure migrations table exists
    await ensureMigrationsTable(client);

    // Get applied migrations
    const applied = await getAppliedMigrations(client);

    // Get all migration files
    const migrations = getMigrationFiles();

    // Find pending migrations
    const pending = migrations.filter(m => !applied.has(m.version));

    if (pending.length === 0) {
      console.log('\n  ✓ Database is up to date. No migrations to run.');
    } else {
      console.log(`\n  Found ${pending.length} pending migration(s):`);
      pending.forEach(m => console.log(`    - ${m.version}: ${m.name}`));

      // Run pending migrations
      for (const migration of pending) {
        await runMigration(client, migration);
      }

      console.log('\n  ✓ All migrations completed successfully!');
    }
  } finally {
    client.release();
    await pool.end();
  }

  console.log('\n========================================\n');
}

/**
 * Show migration status
 */
async function status(): Promise<void> {
  console.log('\n========================================');
  console.log('  Migration Status');
  console.log('========================================\n');
  console.log(`  Database: ${config.database}@${config.host}:${config.port}`);

  const pool = createPool();
  const client = await pool.connect();

  try {
    // Ensure migrations table exists
    await ensureMigrationsTable(client);

    // Get applied migrations
    const applied = await getAppliedMigrations(client);

    // Get all migration files
    const migrations = getMigrationFiles();

    console.log('\n  Migrations:\n');

    if (migrations.length === 0) {
      console.log('    No migration files found.');
    } else {
      for (const migration of migrations) {
        const appliedAt = applied.get(migration.version);
        const status = appliedAt
          ? `✓ Applied (${appliedAt.toISOString().split('T')[0]})`
          : '○ Pending';
        const hasDown = hasDownMigration(migration.filename) ? ' [↩]' : '';
        console.log(`    ${migration.version}: ${migration.name}${hasDown}`);
        console.log(`         ${status}`);
      }
    }

    const pendingCount = migrations.filter(m => !applied.has(m.version)).length;
    const appliedCount = migrations.filter(m => applied.has(m.version)).length;

    console.log(`\n  Summary: ${appliedCount} applied, ${pendingCount} pending`);
  } finally {
    client.release();
    await pool.end();
  }

  console.log('\n========================================\n');
}

/**
 * Rollback the last applied migration
 */
async function rollback(): Promise<void> {
  console.log('\n========================================');
  console.log('  Migration Rollback');
  console.log('========================================\n');
  console.log(`  Database: ${config.database}@${config.host}:${config.port}`);

  const pool = createPool();
  const client = await pool.connect();

  try {
    // Ensure migrations table exists
    await ensureMigrationsTable(client);

    // Get applied migrations
    const result = await client.query(`
      SELECT version, name FROM ${MIGRATIONS_TABLE} ORDER BY version DESC LIMIT 1
    `);

    if (result.rows.length === 0) {
      console.log('\n  No migrations to rollback.');
    } else {
      const { version, name } = result.rows[0];
      const migrations = getMigrationFiles();
      const migration = migrations.find(m => m.version === version);

      if (!migration) {
        throw new Error(`Migration file not found for version ${version}`);
      }

      await rollbackMigration(client, migration);
      console.log('\n  ✓ Rollback completed successfully!');
    }
  } finally {
    client.release();
    await pool.end();
  }

  console.log('\n========================================\n');
}

// CLI entry point
async function main(): Promise<void> {
  const command = process.argv[2] || 'migrate';

  try {
    switch (command) {
      case 'migrate':
      case 'up':
        await migrate();
        break;
      case 'status':
        await status();
        break;
      case 'rollback':
      case 'down':
        await rollback();
        break;
      default:
        console.error(`Unknown command: ${command}`);
        console.error('Usage: migrate.ts [migrate|status|rollback]');
        process.exit(1);
    }
    process.exit(0);
  } catch (error) {
    console.error('\n  ✗ Migration failed:', error);
    process.exit(1);
  }
}

main();
