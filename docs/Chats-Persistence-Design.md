# PostgreSQL Database Design for Chat Copilot Persistence

## Overview
This document outlines the database schema required to persist Chat Copilot application data across restarts. The application currently loses all kernel configurations, chat sessions, and messages when restarted due to in-memory storage. This design enables full state recovery.

## Database Schema Requirements

### 1. user_kernel_configs
Stores user-specific kernel configurations for each context.

```sql
CREATE TABLE user_kernel_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id VARCHAR(255) NOT NULL,
    context_id VARCHAR(255) NOT NULL DEFAULT 'default',
    settings JSONB,
    completion_options JSONB,
    embedding_options JSONB,
    enabled_plugins TEXT[],
    api_keys JSONB,
    context_settings JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, context_id)
);

CREATE INDEX idx_user_kernel_configs_user_id ON user_kernel_configs(user_id);
CREATE INDEX idx_user_kernel_configs_user_context ON user_kernel_configs(user_id, context_id);
```

### 2. chat_sessions
Stores chat session metadata including channel context associations.

```sql
CREATE TABLE chat_sessions (
    id VARCHAR(255) PRIMARY KEY,
    title TEXT NOT NULL,
    created_on TIMESTAMPTZ NOT NULL,
    system_description TEXT,
    memory_balance DECIMAL(5,2),
    enabled_plugins TEXT[],
    context_id VARCHAR(255) DEFAULT 'default',
    version VARCHAR(50),
    partition VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_chat_sessions_context_id ON chat_sessions(context_id);
CREATE INDEX idx_chat_sessions_created_on ON chat_sessions(created_on);
```

### 3. chat_messages
Stores individual chat messages with full content and metadata.

```sql
CREATE TABLE chat_messages (
    id VARCHAR(255) PRIMARY KEY,
    chat_id VARCHAR(255) NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    user_id VARCHAR(255) NOT NULL,
    content TEXT NOT NULL,
    prompt TEXT,
    timestamp TIMESTAMPTZ NOT NULL,
    author_role VARCHAR(50) NOT NULL, -- 'System', 'User', 'Assistant', 'Tool', 'Function'
    type VARCHAR(50), -- 'Message', 'Plan', 'Document'
    token_usage JSONB,
    citations JSONB[],
    additional_properties JSONB,
    partition VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_chat_messages_chat_id ON chat_messages(chat_id);
CREATE INDEX idx_chat_messages_user_id ON chat_messages(user_id);
CREATE INDEX idx_chat_messages_timestamp ON chat_messages(timestamp);
CREATE INDEX idx_chat_messages_chat_timestamp ON chat_messages(chat_id, timestamp);
```

### 4. chat_participants
Links users to chat sessions they participate in.

```sql
CREATE TABLE chat_participants (
    id VARCHAR(255) PRIMARY KEY,
    user_id VARCHAR(255) NOT NULL,
    chat_id VARCHAR(255) NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    partition VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, chat_id)
);

CREATE INDEX idx_chat_participants_user_id ON chat_participants(user_id);
CREATE INDEX idx_chat_participants_chat_id ON chat_participants(chat_id);
```

### 5. chat_memory_sources
Stores document/memory sources associated with chats.

```sql
CREATE TABLE chat_memory_sources (
    id VARCHAR(255) PRIMARY KEY,
    chat_id VARCHAR(255) NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    source_id VARCHAR(255) NOT NULL,
    source_name TEXT,
    hyperlink TEXT,
    shared_by VARCHAR(255),
    created_on TIMESTAMPTZ NOT NULL,
    size BIGINT,
    tokens BIGINT,
    partition VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_chat_memory_sources_chat_id ON chat_memory_sources(chat_id);
CREATE INDEX idx_chat_memory_sources_source_id ON chat_memory_sources(source_id);
```

### 6. kernel_state_snapshots
Stores kernel state for recovery (optional - for stateful kernel recovery).

```sql
CREATE TABLE kernel_state_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id VARCHAR(255) NOT NULL,
    context_id VARCHAR(255) NOT NULL DEFAULT 'default',
    kernel_state JSONB NOT NULL,
    last_access_time TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, context_id)
);

CREATE INDEX idx_kernel_state_user_context ON kernel_state_snapshots(user_id, context_id);
```

## Design Considerations

### 1. Data Types
- **IDs**: Using VARCHAR(255) to match existing C# string IDs
- **JSONB**: For flexible schema storage of configurations, citations, and properties
- **TEXT[]**: PostgreSQL array type for string lists (plugins, etc.)
- **TIMESTAMPTZ**: Timezone-aware timestamps for proper time handling

### 2. Indexing Strategy
- Primary indexes on all ID columns
- Composite indexes for common query patterns (user_id + context_id)
- Timestamp indexes for time-based queries
- Foreign key indexes for join performance

### 3. Partitioning Support
- Partition columns retained for future sharding strategies
- Could partition by user_id or created_at for large-scale deployments

### 4. Data Integrity
- Foreign key constraints ensure referential integrity
- CASCADE DELETE on chat_sessions ensures clean message removal
- UNIQUE constraints prevent duplicate user-context pairs

### 5. Migration Considerations
- All tables include created_at/updated_at for audit trails
- Schema supports both minimal (kernel configs only) and full (all chat data) persistence
- JSONB fields allow schema evolution without migrations

## Implementation Phases

### Phase 1: Kernel Configuration Persistence
- Implement PostgresContext<T> storage provider
- Migrate user_kernel_configs table only
- Maintain existing kernel recreation logic

### Phase 2: Chat Data Persistence
- Migrate all chat-related tables
- Update repositories to use PostgreSQL
- Implement transaction support for consistency

### Phase 3: Startup Recovery
- Load kernel configs on startup
- Restore active chat sessions
- Implement connection pooling and caching

## Performance Considerations

1. **Connection Pooling**: Use Npgsql connection pooling
2. **Batch Operations**: Implement bulk insert/update for messages
3. **Caching**: Consider Redis for frequently accessed data
4. **Pagination**: Implement cursor-based pagination for message history
5. **Archival**: Consider partitioning old messages by date

## Security Considerations

1. **Encryption**: Consider encrypting sensitive data (API keys) at rest
2. **Row-Level Security**: Implement RLS for multi-tenant isolation
3. **Audit Logging**: Track all data modifications
4. **Backup Strategy**: Regular automated backups with point-in-time recovery

## Notes for PostgreSQL Engineers

1. **Database Name**: Suggest using existing database with schema isolation
2. **Schema Name**: Recommend `chat_copilot` schema for all tables
3. **Connection String**: Will be provided via Kubernetes secrets
4. **Initial Data**: No seed data required
5. **Indexes**: Additional indexes may be added based on query patterns
6. **Maintenance**: Standard VACUUM and ANALYZE schedules apply