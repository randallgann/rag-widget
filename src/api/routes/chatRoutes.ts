import express from 'express';
import {
  createChatSession,
  getChatSessionsByChannel,
  getChatSession,
  updateChatSession,
  deleteChatSession,
  getOrCreateChatSession
} from '../controllers/chatSessionController';
import {
  createChatMessage,
  getChatMessages,
  bulkCreateChatMessages,
  updateChatMessage,
  deleteChatMessage,
  reportTokenUsage
} from '../controllers/chatMessageController';
import { validateAuth0Token } from '../middlewares/auth';
import { resolveUserFromAuth0 } from '../middlewares/userResolver';
import { tokenUsageLimiter } from '../middlewares/rateLimiter';

const router = express.Router();

// Apply auth and user resolver middleware to all routes
router.use(validateAuth0Token);
router.use(resolveUserFromAuth0);

// Chat Session Routes
router.post('/sessions', createChatSession);
router.get('/sessions/channel/:channelId', getChatSessionsByChannel);
router.get('/sessions/channel/:channelId/active', getOrCreateChatSession);
router.get('/sessions/:sessionId', getChatSession);
router.put('/sessions/:sessionId', updateChatSession);
router.delete('/sessions/:sessionId', deleteChatSession);

// Chat Message Routes
router.post('/messages', createChatMessage);
router.get('/sessions/:sessionId/messages', getChatMessages);
router.post('/sessions/:sessionId/messages/bulk', bulkCreateChatMessages);
router.put('/messages/:messageId', updateChatMessage);
router.delete('/messages/:messageId', deleteChatMessage);

// Token Usage Reporting Route (rate limited to prevent abuse)
router.post('/usage', tokenUsageLimiter, reportTokenUsage);

export default router;