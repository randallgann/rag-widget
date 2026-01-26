import express from 'express';
import {
  createWidgetChatSession,
  getChatSessionsByWidget,
  getOrCreateWidgetChatSession,
  getWidgetChatSession,
  updateWidgetChatSession,
  deleteWidgetChatSession,
  getWidgetChatMessages,
  createWidgetChatMessage,
  sendTestChatMessage
} from '../controllers/widgetChatController';
import { validateAuth0Token } from '../middlewares/auth';
import { resolveUserFromAuth0 } from '../middlewares/userResolver';

const router = express.Router();

// Apply auth and user resolver middleware to all routes
router.use(validateAuth0Token);
router.use(resolveUserFromAuth0);

// Widget Chat Session Routes
router.post('/sessions', createWidgetChatSession);
router.get('/sessions/widget/:widgetId', getChatSessionsByWidget);
// POST is used since this endpoint creates a session if one doesn't exist
router.post('/sessions/widget/:widgetId/active', getOrCreateWidgetChatSession);
router.get('/sessions/:sessionId', getWidgetChatSession);
router.put('/sessions/:sessionId', updateWidgetChatSession);
router.delete('/sessions/:sessionId', deleteWidgetChatSession);

// Widget Chat Message Routes
router.get('/sessions/:sessionId/messages', getWidgetChatMessages);
router.post('/messages', createWidgetChatMessage);

// Test Chat with Guardrails - mirrors public widget API behavior
// This endpoint applies guardrails for accurate Test Chat preview
router.post('/sessions/:sessionId/test-message', sendTestChatMessage);

export default router;
