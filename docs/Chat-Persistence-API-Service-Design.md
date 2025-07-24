# Chat Persistence Implementation Design for API Service

## Executive Summary

This document outlines the implementation plan for adding chat persistence to the RAG Widget API service, based on the Chat Copilot engineering team's database design. The implementation will maintain the established architectural pattern where the api-service manages all PostgreSQL interactions while the chat-copilot-webapi focuses on LLM processing.

## Analysis of Chat Copilot Design Document

### Areas of Agreement
1. **Database Schema Structure**: The proposed schema is well-designed and comprehensive
2. **Data Types**: Using VARCHAR for IDs to match C# string IDs is appropriate
3. **Indexing Strategy**: Comprehensive indexes for performance
4. **Foreign Key Relationships**: Proper CASCADE DELETE for data integrity

### Areas Requiring Adjustment

1. **Table Naming Convention**: The api-service uses snake_case (e.g., `chat_sessions`) while maintaining consistency with existing tables
2. **ID Generation**: We'll use UUID with PostgreSQL's `uuid-ossp` extension (already enabled) instead of `gen_random_uuid()`
3. **Integration Pattern**: We'll implement a synchronization pattern where:
   - API service maintains its own chat records with foreign keys to users/channels
   - External IDs link to chat-copilot's internal IDs
   - API service orchestrates the persistence flow

### Key Architectural Decisions

1. **Database Isolation**: We'll add these tables to the existing `youtube_rag` database (no separate schema needed)
2. **No Direct chat-copilot DB Access**: chat-copilot-webapi will continue to operate without direct database access
3. **Synchronization Strategy**: API service will:
   - Create local records when chat sessions are initiated
   - Store external IDs from chat-copilot responses
   - Periodically sync message history
   - Handle recovery on startup

## Implementation Design

### Phase 1: Database Schema (Modified for API Service)

```sql
-- Modified chat_sessions table with proper foreign keys to existing tables
CREATE TABLE IF NOT EXISTS chat_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES channels(id) ON UPDATE CASCADE ON DELETE CASCADE,
    external_session_id VARCHAR(255), -- ID from chat-copilot-webapi
    title VARCHAR(255) NOT NULL,
    system_description TEXT,
    memory_balance DECIMAL(5,2) DEFAULT 0.5,
    enabled_plugins JSONB DEFAULT '["YouTubePlugin"]',
    context_id VARCHAR(255), -- Usually channel_id, but kept for flexibility
    is_active BOOLEAN DEFAULT TRUE,
    last_message_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Modified chat_messages table
CREATE TABLE IF NOT EXISTS chat_messages (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    chat_session_id UUID NOT NULL REFERENCES chat_sessions(id) ON UPDATE CASCADE ON DELETE CASCADE,
    external_message_id VARCHAR(255), -- ID from chat-copilot-webapi
    author_role VARCHAR(50) NOT NULL CHECK (author_role IN ('user', 'assistant', 'system', 'tool', 'function')),
    content TEXT NOT NULL,
    prompt TEXT, -- Original prompt if different from content
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    token_usage JSONB, -- Store token counts
    citations JSONB, -- Store any citations/sources
    metadata JSONB DEFAULT '{}', -- Additional properties
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- We'll skip these tables for now as they're not immediately needed:
-- - chat_participants (we can derive from chat_sessions.user_id)
-- - chat_memory_sources (can be added later)
-- - kernel_state_snapshots (not needed for basic persistence)
-- - user_kernel_configs (kernel config is managed at channel level)

-- Indexes
CREATE INDEX idx_chat_sessions_user_channel ON chat_sessions(user_id, channel_id);
CREATE INDEX idx_chat_sessions_external_id ON chat_sessions(external_session_id);
CREATE INDEX idx_chat_messages_session_id ON chat_messages(chat_session_id);
CREATE INDEX idx_chat_messages_timestamp ON chat_messages(chat_session_id, timestamp);
```

### Phase 2: Sequelize Models

```typescript
// src/db/models/ChatSession.ts
interface ChatSessionAttributes {
  id: string;
  userId: string;
  channelId: string;
  externalSessionId: string | null;
  title: string;
  systemDescription: string | null;
  memoryBalance: number;
  enabledPlugins: string[];
  contextId: string | null;
  isActive: boolean;
  lastMessageAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// src/db/models/ChatMessage.ts
interface ChatMessageAttributes {
  id: string;
  chatSessionId: string;
  externalMessageId: string | null;
  authorRole: 'user' | 'assistant' | 'system' | 'tool' | 'function';
  content: string;
  prompt: string | null;
  timestamp: Date;
  tokenUsage: object | null;
  citations: object | null;
  metadata: object;
  createdAt: Date;
  updatedAt: Date;
}
```

### Phase 3: API Endpoints

#### Chat Session Management
```
POST   /api/chat/sessions                 - Create new session
GET    /api/chat/sessions/:channelId      - Get sessions for channel
GET    /api/chat/sessions/:id/messages    - Get messages for session
PUT    /api/chat/sessions/:id             - Update session
DELETE /api/chat/sessions/:id             - Delete session
POST   /api/chat/sessions/:id/sync        - Sync with chat-copilot
```

#### Chat Message Management
```
POST   /api/chat/messages                 - Store new message
GET    /api/chat/messages/:sessionId      - Get messages for session
POST   /api/chat/messages/bulk            - Bulk store messages
```

### Phase 4: Service Integration Flow

```mermaid
sequenceDiagram
    participant UI as Dashboard UI
    participant API as API Service
    participant DB as PostgreSQL
    participant CC as Chat Copilot

    UI->>API: Start Chat Session
    API->>DB: Create chat_session record
    API->>CC: Create chat session
    CC-->>API: Return external_session_id
    API->>DB: Update with external_session_id
    API-->>UI: Return session info

    UI->>API: Send Message
    API->>DB: Store user message
    API->>CC: Send message to chat
    CC-->>API: Stream response
    API->>DB: Store assistant message
    API-->>UI: Stream response

    Note over API,DB: Periodic sync for missed messages
    API->>CC: Get chat messages
    CC-->>API: Return message history
    API->>DB: Sync any missing messages
```

### Phase 5: Recovery Strategy

1. **On API Service Startup**:
   - Load active chat sessions from database
   - No need to recreate in chat-copilot (they persist there)
   - Sync any messages that may have been missed

2. **On Chat-Copilot Restart**:
   - Detect missing sessions via API calls
   - Recreate sessions using stored metadata
   - Maintain mapping of old to new external IDs

3. **Periodic Sync** (every 5 minutes):
   - For active sessions, fetch messages from chat-copilot
   - Store any messages not in local database
   - Update last_message_at timestamps

### Phase 6: Implementation Steps

1. **Database Migration**:
   - Add new tables to init.sql
   - Run migration in existing deployments

2. **Create Sequelize Models**:
   - ChatSession model with associations
   - ChatMessage model with associations

3. **Create Service Layer**:
   - ChatPersistenceService for managing persistence
   - ChatSyncService for synchronization

4. **Update Chat Service**:
   - Modify existing chatService to use persistence
   - Add hooks for message storage

5. **Create API Controllers**:
   - ChatSessionController
   - ChatMessageController

6. **Update Frontend**:
   - Modify chat UI to use persisted sessions
   - Add session history UI

## Benefits of This Approach

1. **Maintains Architectural Integrity**: Follows established patterns
2. **Incremental Implementation**: Can be rolled out in phases
3. **No Breaking Changes**: Existing functionality continues to work
4. **Flexible Recovery**: Handles both service restart scenarios
5. **User-Centric**: Maintains user ownership of chat data

## Risks and Mitigations

1. **Risk**: Message sync delays
   - **Mitigation**: Real-time storage during chat + periodic sync

2. **Risk**: External ID mismatches after restart
   - **Mitigation**: Flexible mapping with ability to recreate sessions

3. **Risk**: Performance impact of persistence
   - **Mitigation**: Async storage, bulk operations, proper indexing

## Timeline Estimate

- Phase 1 (Database): 1 day
- Phase 2 (Models): 1 day  
- Phase 3 (API Endpoints): 2 days
- Phase 4 (Integration): 2 days
- Phase 5 (Recovery): 1 day
- Phase 6 (Testing): 1 day

Total: ~8 days of development

## Next Steps

1. Review and approve this design
2. Create database migration
3. Implement models and services
4. Test with existing chat functionality
5. Add recovery mechanisms
6. Deploy to development environment