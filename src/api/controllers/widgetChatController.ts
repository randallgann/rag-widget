import { Request, Response, NextFunction } from 'express';
import { AppError } from '../middlewares/errorHandler';
import ChatSession from '../../db/models/ChatSession';
import ChatMessage from '../../db/models/ChatMessage';
import Widget from '../../db/models/Widget';
import Channel from '../../db/models/Channel';
import User from '../../db/models/User';
import { createLogger } from '../../utils/logger';
import { SessionOrigin } from '../../db/models/ChatSession';
import { intentClassifier } from '../../services/guardrails/intentClassifier';
import { EMBEDDING_TOKEN_COST, ESTIMATED_LLM_RESPONSE_TOKENS } from '../../services/guardrails/types';
import GuardrailEvent from '../../db/models/GuardrailEvent';
import { widgetService } from '../../services/widget/widgetService';
import { resolveForWidget } from '../../services/context/knowledgeContextResolver';
import { tokenTrackingService } from '../../services/billing/tokenTrackingService';

const logger = createLogger('WIDGET CHAT');

/**
 * Reconcile a Test Chat turn's ACTUAL token usage against the estimate the client pre-charged
 * (POST /api/billing/process-chat-message -> consumeTokens) before the turn ran. Issue #83.
 *
 * Test Chat pre-charges a crude guess (100 + wordCount*2, x2.5 on "complex" keywords) and, until
 * now, never trued it up — even though this controller HAS the real counts and already persists
 * them on the assistant row. The only caller of reconcileTokenUsage was chatMessageController
 * (POST /api/chat/usage), which only CHANNEL chat reaches. So every Test Chat message was billed
 * at the guess, forever.
 *
 * Fixed server-side rather than by reviving the old client-side reporter: that reporter keyed off
 * `externalMessageId`, which this REST path never sets, so it could not have worked. Here the
 * usage comes straight from executeQuery — it is server-side and needs no client verification
 * (contrast chatMessageController, which must run client-reported numbers through
 * tokenVerificationService because the browser is untrusted).
 *
 * 🔴 THE ZERO GUARD IS LOAD-BEARING. `usage {0,0}` means "actual usage UNKNOWN", not "free":
 * widgetService.fetchLatestMessageUsage returns {0,0} on EVERY failure path (network error, bad
 * response, missing usage var). Reconciling 0 against the estimate would compute
 * difference = 0 - estimate and CREDIT THE WHOLE ESTIMATE BACK, handing out free usage on every
 * failed usage fetch. When actuals are unknown the estimate must stand.
 *
 * Never throws: the answer is already generated and owed to the user, so a billing failure must
 * not fail their request. It logs at error level because it is money.
 */
async function reconcileTestChatUsage(params: {
  userId: string;
  assistantMessageId: string | null;
  sessionId: string;
  promptTokens: number;
  completionTokens: number;
}): Promise<void> {
  const { userId, assistantMessageId, sessionId, promptTokens, completionTokens } = params;

  // reconcileTokenUsage does ChatMessage.findByPk(messageId) + update; without a persisted row
  // there is nothing to reconcile against.
  if (!assistantMessageId) {
    logger.warn(
      `Test Chat: assistant message was not persisted for session ${sessionId}; skipping token reconciliation (the pre-charged estimate stands)`
    );
    return;
  }

  const totalTokens = promptTokens + completionTokens;

  if (totalTokens <= 0) {
    logger.warn(
      `Test Chat: actual token usage unknown for session ${sessionId} (usage reported 0/0) — skipping reconciliation so the pre-charged estimate stands rather than refunding it`
    );
    return;
  }

  try {
    const reconciliation = await tokenTrackingService.reconcileTokenUsage(
      userId,
      assistantMessageId,
      sessionId,
      {
        promptTokens,
        completionTokens,
        totalTokens,
        timestamp: new Date().toISOString()
      }
    );

    logger.info(
      `Test Chat: token usage reconciled for session ${sessionId}: estimated=${reconciliation.originalEstimate}, actual=${reconciliation.actualUsage}, adjusted=${reconciliation.adjustmentApplied} (${reconciliation.adjustmentDirection} ${reconciliation.adjustmentAmount})`
    );
  } catch (reconcileError: any) {
    // Billing must never break the chat response the user already paid for and received.
    logger.error(
      `Test Chat: FAILED to reconcile token usage for session ${sessionId} — user remains billed at the estimate: ${reconcileError.message}`,
      reconcileError
    );
  }
}

/**
 * Create a new chat session for a widget
 */
export const createWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { widgetId, title, systemDescription, externalSessionId, sessionOrigin = 'dashboard' } = req.body;

    if (!widgetId) {
      throw new AppError('Widget ID is required', 400);
    }

    if (!title) {
      throw new AppError('Title is required', 400);
    }

    // Verify widget exists and user has access (either owns it directly or via channel)
    const widget = await Widget.findOne({
      where: { id: widgetId }
    });

    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership - either direct owner or owner via channel
    const hasAccess = widget.userId === userId ||
      await Widget.findOne({
        where: { id: widgetId },
        include: [{
          model: Channel,
          as: 'channel',
          where: { userId }
        }]
      });

    if (!hasAccess) {
      throw new AppError('Widget not found or access denied', 404);
    }

    // Resolve the widget's knowledge context (KC-04). For a STANDALONE widget this yields the
    // same string as before (widget.slug || widget.id). For a CHANNEL-BOUND widget it now yields
    // the CHANNEL's contextId — the F-02 fix: the dashboard test chat was querying
    // cc-{userId}-{widgetSlug}-default while ingestion wrote transcripts into the channel's
    // collection. Throws (-> existing 500 path) if a channel-bound widget's channel row is
    // missing or a standalone widget has no userId.
    const ref = await resolveForWidget(widget);

    // Create chat session with widget reference
    const chatSession = await ChatSession.create({
      userId,
      widgetId,
      channelId: widget.channelId, // Also set channelId if widget is channel-based
      title,
      systemDescription,
      externalSessionId,
      sessionOrigin: sessionOrigin as SessionOrigin,
      contextId: ref.contextId,
      isActive: true
    });

    logger.info(`Created chat session ${chatSession.id} for user ${userId} and widget ${widgetId} (contextId=${ref.contextId}, source=${ref.source})`);

    res.status(201).json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error creating widget chat session:', error);
    next(error);
  }
};

/**
 * Get chat sessions for a widget
 */
export const getChatSessionsByWidget = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { widgetId } = req.params;
    const {
      limit = 20,
      offset = 0,
      includeInactive = false,
      sessionOrigin
    } = req.query;

    // Verify widget exists and user has access
    const widget = await Widget.findOne({
      where: { id: widgetId }
    });

    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership
    const hasAccess = widget.userId === userId ||
      await Widget.findOne({
        where: { id: widgetId },
        include: [{
          model: Channel,
          as: 'channel',
          where: { userId }
        }]
      });

    if (!hasAccess) {
      throw new AppError('Widget not found or access denied', 404);
    }

    // Build where clause
    const whereClause: any = {
      widgetId
    };

    // Only filter by userId for dashboard sessions (user's own sessions)
    // Embed sessions are from end users and should be visible to widget owner
    if (sessionOrigin === 'dashboard') {
      whereClause.userId = userId;
    }

    if (!includeInactive) {
      whereClause.isActive = true;
    }

    if (sessionOrigin) {
      whereClause.sessionOrigin = sessionOrigin;
    }

    // Get chat sessions with latest message preview
    const chatSessions = await ChatSession.findAll({
      where: whereClause,
      order: [['lastMessageAt', 'DESC'], ['createdAt', 'DESC']],
      limit: parseInt(limit as string),
      offset: parseInt(offset as string),
      include: [
        {
          model: ChatMessage,
          as: 'messages',
          attributes: ['id', 'authorRole', 'content', 'timestamp'],
          limit: 1,
          order: [['timestamp', 'DESC']]
        },
        {
          model: User,
          as: 'user',
          attributes: ['id', 'name', 'email']
        }
      ]
    });

    // Get total count for pagination
    const total = await ChatSession.count({ where: whereClause });

    logger.debug(`Found ${chatSessions.length} chat sessions for widget ${widgetId}`);

    res.json({
      status: 'success',
      data: {
        chatSessions,
        pagination: {
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
          total
        }
      }
    });
  } catch (error) {
    logger.error('Error getting widget chat sessions:', error);
    next(error);
  }
};

/**
 * Get or create an active chat session for a widget (dashboard use)
 */
export const getOrCreateWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { widgetId } = req.params;

    // Verify widget exists and user has access
    const widget = await Widget.findOne({
      where: { id: widgetId }
    });

    if (!widget) {
      throw new AppError('Widget not found', 404);
    }

    // Check ownership
    const hasAccess = widget.userId === userId ||
      await Widget.findOne({
        where: { id: widgetId },
        include: [{
          model: Channel,
          as: 'channel',
          where: { userId }
        }]
      });

    if (!hasAccess) {
      throw new AppError('Widget not found or access denied', 404);
    }

    // Try to find an active dashboard session first
    let chatSession = await ChatSession.findOne({
      where: {
        widgetId,
        userId,
        sessionOrigin: 'dashboard',
        isActive: true
      },
      order: [['lastMessageAt', 'DESC'], ['createdAt', 'DESC']]
    });

    // If no active session exists, create one
    if (!chatSession) {
      // Channel-bound widgets resolve through their channel (KC-04 / F-02).
      const ref = await resolveForWidget(widget);

      chatSession = await ChatSession.create({
        userId,
        widgetId,
        channelId: widget.channelId, // Also set channelId if widget is channel-based
        title: `Widget Chat - ${widget.name}`,
        sessionOrigin: 'dashboard',
        contextId: ref.contextId,
        isActive: true
      });

      logger.info(`Created new chat session ${chatSession.id} for widget ${widgetId} (contextId=${ref.contextId}, source=${ref.source})`);
    } else {
      logger.debug(`Found existing chat session ${chatSession.id} for widget ${widgetId}`);
    }

    res.json({
      status: 'success',
      data: {
        chatSession,
        widget: {
          id: widget.id,
          name: widget.name,
          slug: widget.slug,
          kernelStatus: widget.kernelStatus,
          qdrantCollectionStatus: widget.qdrantCollectionStatus
        }
      }
    });
  } catch (error) {
    logger.error('Error getting or creating widget chat session:', error);
    next(error);
  }
};

/**
 * Get a specific chat session by ID
 */
export const getWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId },
      include: [
        {
          model: Widget,
          as: 'widget',
          attributes: ['id', 'name', 'slug', 'kernelStatus', 'qdrantCollectionStatus']
        },
        {
          model: User,
          as: 'user',
          attributes: ['id', 'name', 'email']
        }
      ]
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access - owner of session OR owner of widget
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: Channel,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    res.json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error getting widget chat session:', error);
    next(error);
  }
};

/**
 * Update a chat session
 */
export const updateWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { title, systemDescription, externalSessionId, isActive, lastMessageAt } = req.body;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access - owner of session OR owner of widget
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: Channel,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Update fields
    const updateData: any = {};
    if (title !== undefined) updateData.title = title;
    if (systemDescription !== undefined) updateData.systemDescription = systemDescription;
    if (externalSessionId !== undefined) updateData.externalSessionId = externalSessionId;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (lastMessageAt !== undefined) updateData.lastMessageAt = new Date(lastMessageAt);

    await chatSession.update(updateData);

    logger.info(`Updated chat session ${sessionId}`);

    res.json({
      status: 'success',
      data: {
        chatSession
      }
    });
  } catch (error) {
    logger.error('Error updating widget chat session:', error);
    next(error);
  }
};

/**
 * Delete a chat session
 */
export const deleteWidgetChatSession = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access - owner of session OR owner of widget
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: Channel,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Delete the session (CASCADE will delete messages)
    await chatSession.destroy();

    logger.info(`Deleted chat session ${sessionId}`);

    res.json({
      status: 'success',
      message: 'Chat session deleted successfully'
    });
  } catch (error) {
    logger.error('Error deleting widget chat session:', error);
    next(error);
  }
};

/**
 * Get messages for a widget chat session
 */
export const getWidgetChatMessages = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { limit = 50, offset = 0 } = req.query;

    const chatSession = await ChatSession.findOne({
      where: { id: sessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: Channel,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    const messages = await ChatMessage.findAll({
      where: { chatSessionId: sessionId },
      order: [['timestamp', 'ASC']],
      limit: parseInt(limit as string),
      offset: parseInt(offset as string)
    });

    const total = await ChatMessage.count({ where: { chatSessionId: sessionId } });

    res.json({
      status: 'success',
      data: {
        messages,
        pagination: {
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
          total
        }
      }
    });
  } catch (error) {
    logger.error('Error getting widget chat messages:', error);
    next(error);
  }
};

/**
 * Create a message in a widget chat session
 */
export const createWidgetChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.resolvedUser!.id;
    const { chatSessionId, authorRole, content, externalMessageId, metadata } = req.body;

    if (!chatSessionId) {
      throw new AppError('Chat session ID is required', 400);
    }

    if (!content) {
      throw new AppError('Content is required', 400);
    }

    const chatSession = await ChatSession.findOne({
      where: { id: chatSessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    if (chatSession.widgetId) {
      const widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: Channel,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    // Create the message
    const message = await ChatMessage.create({
      chatSessionId,
      authorRole: authorRole || 'user',
      content,
      externalMessageId,
      metadata: metadata || {}
    });

    // Update session's lastMessageAt
    await chatSession.update({
      lastMessageAt: new Date()
    });

    logger.info(`Created message ${message.id} in session ${chatSessionId}`);

    res.status(201).json({
      status: 'success',
      data: {
        message
      }
    });
  } catch (error) {
    logger.error('Error creating widget chat message:', error);
    next(error);
  }
};

/**
 * Send a message in a Test Chat session with guardrails applied
 * This endpoint mirrors the public widget API behavior but uses session authentication
 * ensuring that Test Chat accurately reflects embedded widget behavior
 */
export const sendTestChatMessage = async (req: Request, res: Response, next: NextFunction) => {
  logger.info('=== sendTestChatMessage ENTRY ===');
  try {
    const userId = req.resolvedUser!.id;
    const { sessionId } = req.params;
    const { message } = req.body;

    logger.info(`Test Chat: Processing message for session ${sessionId}`, { userId, messageLength: message?.length });

    if (!message || typeof message !== 'string') {
      throw new AppError('Message is required', 400);
    }

    if (message.length > 2000) {
      throw new AppError('Message exceeds maximum length of 2000 characters', 400);
    }

    // Get the chat session
    const chatSession = await ChatSession.findOne({
      where: { id: sessionId }
    });

    if (!chatSession) {
      throw new AppError('Chat session not found', 404);
    }

    // Check access - must be session owner or widget owner
    const isSessionOwner = chatSession.userId === userId;
    let isWidgetOwner = false;
    let widget: Widget | null = null;

    if (chatSession.widgetId) {
      widget = await Widget.findByPk(chatSession.widgetId);
      isWidgetOwner = !!(widget && (widget.userId === userId ||
        await Widget.findOne({
          where: { id: chatSession.widgetId! },
          include: [{
            model: Channel,
            as: 'channel',
            where: { userId }
          }]
        })));
    }

    if (!isSessionOwner && !isWidgetOwner) {
      throw new AppError('Chat session not found or access denied', 404);
    }

    if (!widget) {
      throw new AppError('Widget not found for this session', 404);
    }

    // Ensure session is available in widget service's session store for executeQuery
    // This is necessary because Test Chat sessions are created differently from public API sessions
    if (chatSession.externalSessionId && chatSession.contextId) {
      // Manually populate the session in widgetService's cache
      widgetService._populateSessionCache(sessionId, {
        id: sessionId,
        widgetId: widget.id,
        apiKeyId: 'dashboard-test',
        chatId: chatSession.externalSessionId,
        contextId: chatSession.contextId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour from now
        createdAt: chatSession.createdAt,
        sessionOrigin: chatSession.sessionOrigin
      });
    } else {
      // Session doesn't have external chat-copilot session, can't execute query
      throw new AppError('Session not properly linked to chat-copilot. Please refresh and try again.', 400);
    }

    // Track the start time for response metrics
    const startTime = Date.now();

    // ========= DEBUG: Log widget guardrail settings =========
    logger.info(`Test Chat: Widget guardrail settings`, {
      widgetId: widget.id,
      guardrailMode: widget.guardrailMode,
      guardrailModeType: typeof widget.guardrailMode,
      guardrailModeRaw: JSON.stringify(widget.guardrailMode),
      hasGuardrailConfig: !!widget.guardrailConfig,
      widgetDataKeys: Object.keys(widget.dataValues || widget)
    });

    // ========= GUARDRAIL CLASSIFICATION =========
    // Check if query is on-topic before sending to LLM
    if (widget.guardrailMode !== 'disabled') {
      try {
        logger.info(`Test Chat: Running guardrail classification for widget ${widget.id}`, {
          widgetId: widget.id,
          sessionId,
          guardrailMode: widget.guardrailMode,
          messagePreview: message.substring(0, 50)
        });

        const classificationResult = await intentClassifier.classify({
          widget,
          query: message,
          sessionId
        });

        // Log guardrail event (non-blocking)
        const tokensSaved = classificationResult.isOnTopic ? 0 :
          Math.max(0, ESTIMATED_LLM_RESPONSE_TOKENS - EMBEDDING_TOKEN_COST);

        GuardrailEvent.create({
          widgetId: widget.id,
          sessionId,
          queryText: message,
          classificationResult,
          rejectionReason: classificationResult.rejectionReason || null,
          relevanceScores: classificationResult.topDocuments,
          tokensSaved,
          processingTimeMs: classificationResult.processingTimeMs
        }).catch(err => {
          logger.warn(`Failed to log guardrail event: ${err.message}`);
        });

        // If off-topic, return rejection response
        if (!classificationResult.isOnTopic) {
          const rejectionMessage = widget.guardrailConfig?.customRejectionMessage ||
            intentClassifier.getDefaultRejectionMessage(classificationResult.rejectionReason!);

          logger.info(`Test Chat: Guardrail rejected message for widget ${widget.id}`, {
            reason: classificationResult.rejectionReason,
            confidence: classificationResult.confidence,
            tokensSaved
          });

          // Save user message
          await ChatMessage.create({
            chatSessionId: sessionId,
            authorRole: 'user',
            content: message,
            tokenUsage: null,
            metadata: { origin: 'dashboard-test' }
          });

          // Save rejection response as assistant message
          const rejectionAssistantMessage = await ChatMessage.create({
            chatSessionId: sessionId,
            authorRole: 'assistant',
            content: rejectionMessage,
            tokenUsage: { promptTokens: EMBEDDING_TOKEN_COST, completionTokens: 0 },
            metadata: {
              guardrailRejected: true,
              rejectionReason: classificationResult.rejectionReason
            }
          });

          // Update session's lastMessageAt
          await ChatSession.update(
            { lastMessageAt: new Date() },
            { where: { id: sessionId } }
          );

          // #83: a rejected turn is pre-charged the same full estimate as a real one, but it never
          // reached the LLM — it only cost the classifier's embedding. Reconcile it down, or the
          // guardrail bills the user as if it had answered.
          await reconcileTestChatUsage({
            userId,
            assistantMessageId: rejectionAssistantMessage.id,
            sessionId,
            promptTokens: EMBEDDING_TOKEN_COST,
            completionTokens: 0
          });

          res.json({
            status: 'success',
            data: {
              answer: rejectionMessage,
              sources: [],
              usage: {
                promptTokens: EMBEDDING_TOKEN_COST,
                completionTokens: 0
              },
              guardrail: {
                rejected: true,
                reason: classificationResult.rejectionReason,
                confidence: classificationResult.confidence
              }
            }
          });
          return;
        }

        logger.info(`Test Chat: Query passed guardrail classification`, {
          widgetId: widget.id,
          confidence: classificationResult.confidence
        });

      } catch (guardrailError: any) {
        // On guardrail error, allow the message to proceed (fail-open)
        logger.error('Test Chat: Guardrail classification failed, allowing message:', guardrailError.message);
      }
    } else {
      logger.info(`Test Chat: Guardrails disabled for widget ${widget.id}`);
    }
    // ========= END GUARDRAIL CLASSIFICATION =========

    // Execute the query through the widget service
    const result = await widgetService.executeQuery({
      widget,
      channel: undefined, // Test chat doesn't use channels directly
      question: message,
      sessionId,
      streaming: false
    });

    // Persist messages to database
    // Captured so the reconciliation below can address the assistant row (#83). Stays null if
    // persistence failed, which the reconcile helper treats as "cannot reconcile".
    let assistantMessageId: string | null = null;
    try {
      // Save user message
      await ChatMessage.create({
        chatSessionId: sessionId,
        authorRole: 'user',
        content: message,
        tokenUsage: null,
        metadata: { origin: 'dashboard-test' }
      });

      // Save assistant response
      const assistantMessage = await ChatMessage.create({
        chatSessionId: sessionId,
        authorRole: 'assistant',
        content: result.answer,
        tokenUsage: result.usage ? {
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens
        } : null,
        citations: result.sources?.length ? result.sources : null,
        metadata: {}
      });
      assistantMessageId = assistantMessage.id;

      // Update session's lastMessageAt
      await ChatSession.update(
        { lastMessageAt: new Date() },
        { where: { id: sessionId } }
      );

      logger.debug(`Persisted test chat messages for session ${sessionId}`);
    } catch (persistError: any) {
      logger.warn(`Failed to persist test chat messages: ${persistError.message}`);
    }

    // #83: bill the ACTUAL usage, not the estimate the client pre-charged.
    await reconcileTestChatUsage({
      userId,
      assistantMessageId,
      sessionId,
      promptTokens: result.usage?.promptTokens ?? 0,
      completionTokens: result.usage?.completionTokens ?? 0
    });

    const responseTimeMs = Date.now() - startTime;
    logger.info(`Test Chat: Query completed for widget ${widget.id}`, {
      responseTimeMs,
      promptTokens: result.usage?.promptTokens,
      completionTokens: result.usage?.completionTokens
    });

    res.json({
      status: 'success',
      data: {
        answer: result.answer,
        sources: result.sources,
        usage: {
          promptTokens: result.usage?.promptTokens,
          completionTokens: result.usage?.completionTokens
        }
      }
    });
  } catch (error) {
    logger.error('Error sending test chat message:', error);
    next(error);
  }
};
