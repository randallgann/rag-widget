# Channel Deletion Implementation Design Document

## Overview

This document provides a comprehensive design for implementing the channel deletion functionality in the RAG Widget application. Currently, the delete functionality only removes channels from the frontend state without actually deleting them from the database or cleaning up associated resources.

## Current State Analysis

### Problem Description
- Clicking "Delete" on the `/channels` page shows a confirmation dialog and removes the channel from the UI
- The channel reappears when navigating to `/dashboard` or refreshing the page
- The backend API endpoint returns success but doesn't perform actual deletion

### Root Cause
The `deleteChannel` controller method in `src/api/controllers/channelController.ts` is a placeholder:
```typescript
export const deleteChannel = (req: Request, res: Response) => {
  res.status(200).json({
    status: 'success',
    message: 'Delete channel to be implemented'
  });
};
```

### Current Architecture
1. **Frontend** (`src/views/channels/index.tsx`):
   - Delete button triggers `handleDeleteChannel`
   - Shows confirmation dialog
   - Sends DELETE request to `/api/channels/{id}`
   - Optimistically removes channel from local state

2. **Backend** (`src/api/controllers/channelController.ts`):
   - Returns success without performing deletion
   - No service layer implementation exists

3. **Database Relationships**:
   - Channel → Videos (one-to-many)
   - Channel → Widgets (one-to-many)
   - User → Channels (one-to-many)

4. **External Resources**:
   - Kernel resources (Chat Copilot WebAPI)
   - Qdrant vector database collections

## Implementation Design

### 1. Database Schema Updates

Since the project is in development, we'll modify the SQL schema directly to add cascade deletes:

**File**: `src/db/schema.sql`

```sql
-- Modify the videos table foreign key constraint
ALTER TABLE videos
DROP CONSTRAINT IF EXISTS videos_channel_id_fkey,
ADD CONSTRAINT videos_channel_id_fkey 
  FOREIGN KEY (channel_id) 
  REFERENCES channels(id) 
  ON DELETE CASCADE;

-- Modify the widgets table foreign key constraint
ALTER TABLE widgets
DROP CONSTRAINT IF EXISTS widgets_channel_id_fkey,
ADD CONSTRAINT widgets_channel_id_fkey 
  FOREIGN KEY (channel_id) 
  REFERENCES channels(id) 
  ON DELETE CASCADE;
```

### 2. Service Layer Implementation

Create a new `deleteChannel` method in `src/services/channelService.ts`:

```typescript
import { db } from '../db';
import { channels, videos, widgets } from '../db/schema';
import { eq, and } from 'drizzle-orm';
import { logger } from '../config/logger';
import { KernelService } from './kernelService';
import { QdrantService } from './qdrantService';

export const deleteChannel = async (channelId: string, userId: string): Promise<void> => {
  logger.info(`Starting channel deletion`, { channelId, userId });

  try {
    // Step 1: Verify channel ownership
    const channel = await db.select()
      .from(channels)
      .where(and(
        eq(channels.id, channelId),
        eq(channels.userId, userId)
      ))
      .limit(1);

    if (channel.length === 0) {
      throw new Error('Channel not found or unauthorized');
    }

    const channelData = channel[0];

    // Step 2: Clean up external resources before database deletion
    
    // 2a. Clean up kernel resources if they exist
    if (channelData.kernelStatus === 'ready' && channelData.kernelConversationId) {
      try {
        logger.info(`Cleaning up kernel resources for channel ${channelId}`);
        await cleanupKernelResources(channelData.kernelConversationId);
      } catch (error) {
        logger.error(`Failed to cleanup kernel resources for channel ${channelId}`, error);
        // Continue with deletion even if kernel cleanup fails
      }
    }

    // 2b. Clean up Qdrant collection if it exists
    if (channelData.qdrantCollectionStatus === 'ready') {
      try {
        logger.info(`Cleaning up Qdrant collection for channel ${channelId}`);
        await cleanupQdrantCollection(channelId);
      } catch (error) {
        logger.error(`Failed to cleanup Qdrant collection for channel ${channelId}`, error);
        // Continue with deletion even if Qdrant cleanup fails
      }
    }

    // Step 3: Delete channel from database (cascade will handle videos and widgets)
    await db.delete(channels)
      .where(eq(channels.id, channelId));

    logger.info(`Successfully deleted channel ${channelId}`);
  } catch (error) {
    logger.error(`Failed to delete channel ${channelId}`, error);
    throw error;
  }
};

// Helper function to cleanup kernel resources
const cleanupKernelResources = async (conversationId: string): Promise<void> => {
  const kernelService = new KernelService();
  
  try {
    // Delete conversation from Chat Copilot
    await kernelService.deleteConversation(conversationId);
    
    // Delete any associated chat sessions
    await kernelService.deleteChatSessions(conversationId);
    
    // Delete any uploaded documents
    await kernelService.deleteDocuments(conversationId);
  } catch (error) {
    logger.error(`Error cleaning up kernel resources for conversation ${conversationId}`, error);
    throw error;
  }
};

// Helper function to cleanup Qdrant collection
const cleanupQdrantCollection = async (channelId: string): Promise<void> => {
  const qdrantService = new QdrantService();
  
  try {
    // Delete the collection associated with the channel
    const collectionName = `channel_${channelId}`;
    await qdrantService.deleteCollection(collectionName);
    
    logger.info(`Deleted Qdrant collection ${collectionName}`);
  } catch (error) {
    logger.error(`Error cleaning up Qdrant collection for channel ${channelId}`, error);
    throw error;
  }
};
```

### 3. Kernel Service Extension

Add deletion methods to `src/services/kernelService.ts`:

```typescript
export class KernelService {
  private apiUrl: string;
  
  constructor() {
    this.apiUrl = process.env.KERNEL_API_URL || 'http://chat-copilot-webapi:3080';
  }

  // Delete a conversation
  async deleteConversation(conversationId: string): Promise<void> => {
    const response = await fetch(`${this.apiUrl}/chats/${conversationId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to delete conversation: ${response.statusText}`);
    }
  }

  // Delete chat sessions associated with a conversation
  async deleteChatSessions(conversationId: string): Promise<void> => {
    // Get all chat sessions for the conversation
    const sessionsResponse = await fetch(`${this.apiUrl}/chats/${conversationId}/sessions`, {
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!sessionsResponse.ok) {
      logger.warn(`No chat sessions found for conversation ${conversationId}`);
      return;
    }

    const sessions = await sessionsResponse.json();
    
    // Delete each session
    for (const session of sessions) {
      await fetch(`${this.apiUrl}/chats/${conversationId}/sessions/${session.id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
      });
    }
  }

  // Delete documents associated with a conversation
  async deleteDocuments(conversationId: string): Promise<void> => {
    const response = await fetch(`${this.apiUrl}/chats/${conversationId}/documents`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok && response.status !== 404) {
      logger.warn(`Failed to delete documents for conversation ${conversationId}`);
    }
  }
}
```

### 4. Qdrant Service Extension

Add deletion method to `src/services/qdrantService.ts`:

```typescript
export class QdrantService {
  private client: QdrantClient;
  
  constructor() {
    this.client = new QdrantClient({
      url: process.env.QDRANT_URL || 'http://qdrant:6333',
    });
  }

  // Delete a collection
  async deleteCollection(collectionName: string): Promise<void> => {
    try {
      await this.client.deleteCollection(collectionName);
      logger.info(`Successfully deleted Qdrant collection: ${collectionName}`);
    } catch (error: any) {
      if (error.status === 404) {
        logger.warn(`Qdrant collection ${collectionName} not found, skipping deletion`);
        return;
      }
      throw error;
    }
  }
}
```

### 5. Controller Implementation

Update `src/api/controllers/channelController.ts`:

```typescript
import { channelService } from '../../services/channelService';

export const deleteChannel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const userId = req.user.sub; // Auth0 user ID

    logger.info(`Delete channel request`, { channelId: id, userId });

    // Validate channel ID format
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({
        status: 'error',
        message: 'Invalid channel ID format'
      });
    }

    // Perform deletion
    await channelService.deleteChannel(id, userId);

    res.status(200).json({
      status: 'success',
      message: 'Channel and all associated resources deleted successfully'
    });
  } catch (error: any) {
    logger.error('Error deleting channel', error);

    if (error.message === 'Channel not found or unauthorized') {
      return res.status(404).json({
        status: 'error',
        message: 'Channel not found or you do not have permission to delete it'
      });
    }

    // Pass to error handler middleware
    next(error);
  }
};
```

### 6. Frontend Improvements

Update `src/views/channels/index.tsx` to handle errors better:

```typescript
const handleDeleteChannel = async (channelId: string) => {
  if (!confirm('Are you sure you want to delete this channel? This will permanently delete all associated videos, widgets, and chat history. This action cannot be undone.')) {
    return;
  }
  
  // Show loading state
  setDeletingChannelId(channelId);
  
  try {
    logger.debug(`Deleting channel ${channelId}`);
    
    const response = await authenticatedFetch(`/api/channels/${channelId}`, {
      method: 'DELETE'
    });
    
    const data = await response.json();
    
    if (!response.ok) {
      throw new Error(data.message || `Failed to delete channel: ${response.status} ${response.statusText}`);
    }
    
    // Remove the deleted channel from state
    setChannels(channels.filter(channel => channel.id !== channelId));
    
    // Show success message
    setSuccessMessage('Channel deleted successfully');
  } catch (error: any) {
    logger.error(`Error deleting channel ${channelId}`, error);
    setErrorMessage(error.message || 'Failed to delete channel. Please try again.');
  } finally {
    setDeletingChannelId(null);
  }
};
```

## Implementation Steps

1. **Update Database Schema**
   - Add CASCADE DELETE constraints to foreign keys
   - Run the updated schema SQL

2. **Implement Service Layer**
   - Add `deleteChannel` method to `channelService.ts`
   - Implement kernel cleanup methods in `kernelService.ts`
   - Implement Qdrant cleanup methods in `qdrantService.ts`

3. **Update Controller**
   - Replace placeholder with actual implementation
   - Add proper error handling and validation

4. **Frontend Enhancements**
   - Add loading states during deletion
   - Improve error messages
   - Update confirmation dialog with detailed warning

5. **Testing**
   - Test deletion of empty channels
   - Test deletion of channels with videos
   - Test deletion of channels with widgets
   - Test deletion with active kernel resources
   - Test deletion with Qdrant collections
   - Test error scenarios (unauthorized, non-existent channel)

## Error Handling Considerations

1. **Partial Failure Handling**
   - External resource cleanup failures should be logged but not block deletion
   - Consider implementing a cleanup queue for failed external deletions

2. **Race Conditions**
   - Check if channel is currently processing videos before deletion
   - Implement channel status check (e.g., "deleting" status)

3. **Authorization**
   - Verify user owns the channel before deletion
   - Log all deletion attempts for audit trail

## Future Enhancements

1. **Soft Delete Option**
   - Add `deleted_at` timestamp
   - Filter soft-deleted channels from queries
   - Implement restore functionality

2. **Bulk Deletion**
   - Allow selecting multiple channels for deletion
   - Implement batch deletion endpoint

3. **Deletion Jobs Queue**
   - Move heavy cleanup operations to background jobs
   - Implement progress tracking for large deletions

4. **Data Export**
   - Offer option to export channel data before deletion
   - Generate deletion report with summary of deleted items

## Security Considerations

1. **CSRF Protection**
   - Ensure CSRF tokens are validated for DELETE requests
   - Consider implementing additional confirmation mechanism (e.g., email confirmation for valuable channels)

2. **Rate Limiting**
   - Implement rate limiting on deletion endpoint
   - Prevent deletion spam attacks

3. **Audit Logging**
   - Log all deletion attempts with timestamp, user ID, and IP
   - Store deletion logs for compliance requirements

## Monitoring and Alerting

1. **Metrics to Track**
   - Deletion success/failure rates
   - External resource cleanup failures
   - Deletion operation duration

2. **Alerts to Configure**
   - High deletion failure rate
   - Orphaned external resources
   - Unusual deletion patterns (potential abuse)

## Rollback Plan

If issues arise after deployment:

1. **Immediate Rollback**
   - Revert controller to placeholder implementation
   - Frontend will continue to work (with original bug)

2. **Data Recovery**
   - Ensure database backups are available
   - Document recovery procedures for accidentally deleted channels

## Testing Checklist

- [ ] Unit tests for `deleteChannel` service method
- [ ] Integration tests for deletion endpoint
- [ ] Test cascade deletion of videos
- [ ] Test cascade deletion of widgets  
- [ ] Test kernel resource cleanup
- [ ] Test Qdrant collection cleanup
- [ ] Test authorization (can't delete other users' channels)
- [ ] Test invalid channel ID handling
- [ ] Test concurrent deletion attempts
- [ ] Test deletion with active video processing
- [ ] Frontend loading states during deletion
- [ ] Frontend error message display
- [ ] Navigation behavior after successful deletion

## Dependencies

- Drizzle ORM for database operations
- Qdrant JavaScript client for vector database operations
- Fetch API for kernel service communication
- PostgreSQL with CASCADE DELETE support

## Timeline Estimate

- Database schema update: 30 minutes
- Service layer implementation: 2-3 hours
- Controller update: 1 hour
- Frontend improvements: 1 hour
- Testing: 2-3 hours
- Total: 6-8 hours of development time

## References

- [PostgreSQL CASCADE DELETE Documentation](https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-FK)
- [Qdrant Collection Management API](https://qdrant.tech/documentation/concepts/collections/)
- [Chat Copilot API Documentation](internal documentation)