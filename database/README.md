# PostgreSQL Database for RAG Widget

This directory contains the PostgreSQL database configuration and migration system for the RAG Widget application.

## Directory Structure

```
database/
├── Dockerfile           # PostgreSQL container configuration
├── init.sql            # Full schema (for new database initialization)
├── migrate.ts          # TypeScript migration runner
├── README.md           # This file
└── migrations/         # Versioned migration files
    └── 000_baseline.sql # Marks init.sql schema as "migrated"
```

## Database Initialization vs Migrations

### New Databases
When a new database is created:
1. The PostgreSQL container runs `init.sql` to create the full schema
2. On first deployment, migrations are run to record which migrations are "applied"

### Existing Databases
For databases that already have data:
1. Schema changes are applied via versioned migrations
2. Migrations track what has been applied in the `schema_migrations` table

## Migration Commands

```bash
# Run all pending migrations
npm run db:migrate

# Check migration status
npm run db:migrate:status

# Rollback the last migration (requires .down.sql file)
npm run db:migrate:rollback
```

## Creating a New Migration

1. Create a new SQL file in `database/migrations/` with the next version number:
   ```
   NNN_description.sql
   ```
   Example: `003_add_user_preferences_column.sql`

2. Write your migration SQL:
   ```sql
   -- Migration: Add user preferences column
   -- Version: 003
   -- Date: 2025-01-24

   ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences JSONB DEFAULT '{}';
   CREATE INDEX IF NOT EXISTS idx_users_preferences ON users USING GIN(preferences);
   ```

3. (Optional) Create a rollback file:
   ```
   003_add_user_preferences_column.down.sql
   ```
   ```sql
   -- Rollback: Remove user preferences column
   DROP INDEX IF EXISTS idx_users_preferences;
   ALTER TABLE users DROP COLUMN IF EXISTS preferences;
   ```

4. Update `init.sql` with the same changes (for new installations)

5. Run the migration:
   ```bash
   npm run db:migrate
   ```

## Migration Best Practices

### Always Use IF EXISTS / IF NOT EXISTS
```sql
-- Good: Idempotent
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
ALTER TABLE users ADD COLUMN IF NOT EXISTS new_column VARCHAR(255);

-- Bad: Will fail on re-run
CREATE INDEX idx_users_email ON users(email);
ALTER TABLE users ADD COLUMN new_column VARCHAR(255);
```

### Keep init.sql in Sync
After creating a migration, update `init.sql` with the same changes. This ensures:
- New databases get the current schema directly
- Existing databases get changes via migrations

### Test Migrations Locally
```bash
# Check current status
npm run db:migrate:status

# Apply migrations
npm run db:migrate

# If something goes wrong, rollback (if down file exists)
npm run db:migrate:rollback
```

### Migration Naming Convention
- Version: 3-digit zero-padded number (001, 002, 003...)
- Description: snake_case describing the change
- Examples:
  - `001_initial_schema.sql`
  - `002_add_stripe_customer_id.sql`
  - `003_create_api_keys_table.sql`

## Kubernetes Deployment

Migrations run automatically in Kubernetes via an init container before the API service starts:

```yaml
initContainers:
- name: run-migrations
  image: rag-widget-api-service:latest
  # Compiled by `npm run build` (tsconfig.migrate.json) — the production image
  # ships prod-only deps, so ts-node is not available there.
  command: ["node", "dist/database/migrate.js", "migrate"]
  env:
    - name: DB_HOST
      value: "postgres"
    # ... other database env vars
```

This ensures:
1. Database is ready (checked by check-db-ready init container)
2. All migrations are applied
3. API service starts with up-to-date schema

## Rollback Procedure

### Automatic Rollback (with .down.sql file)
```bash
npm run db:migrate:rollback
```

### Manual Rollback
If no rollback file exists:
1. Write the reverse SQL manually
2. Execute it against the database
3. Remove the entry from `schema_migrations`:
   ```sql
   DELETE FROM schema_migrations WHERE version = 'NNN';
   ```

## Schema Migrations Table

The migration runner tracks applied migrations in `schema_migrations`:

```sql
CREATE TABLE schema_migrations (
  version VARCHAR(20) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
```

## Environment Variables

The migration runner uses these environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| DB_HOST | localhost | Database host |
| DB_PORT | 5432 | Database port |
| DB_USERNAME | postgres | Database username |
| DB_PASSWORD | postgres | Database password |
| DB_NAME | youtube_rag | Database name |

## Connecting to the Database

From another service in the docker-compose/kubernetes network:
```
DATABASE_URL=postgres://postgres:postgres@postgres:5432/youtube_rag
```

From your local machine:
```
DATABASE_URL=postgres://postgres:postgres@localhost:5432/youtube_rag
```

## Troubleshooting

### Migration Fails with "relation already exists"
The migration SQL is not idempotent. Add `IF NOT EXISTS`:
```sql
CREATE TABLE IF NOT EXISTS my_table (...);
CREATE INDEX IF NOT EXISTS idx_my_index ON my_table(...);
```

### Migration Status Shows "Applied" But Table Doesn't Exist
The migration was recorded but the SQL failed. Check the migration SQL and:
1. Manually apply the missing changes
2. Or remove the record and re-run: `DELETE FROM schema_migrations WHERE version = 'NNN';`

### Kubernetes Init Container Fails
Check logs:
```bash
kubectl logs <pod-name> -c run-migrations
```

Common issues:
- Database not ready (check `check-db-ready` container)
- Invalid SQL in migration file
- Missing environment variables
