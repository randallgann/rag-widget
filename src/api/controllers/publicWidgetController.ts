import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { AppError } from '../middlewares/errorHandler';
import { logger } from '../../config/logger';
import { widgetService } from '../../services/widget/widgetService';
import { usageTracker } from '../../services/widget/usageTracker';
import {
  ASSISTANT_UNAVAILABLE,
  chargeWidgetAnswer,
  isBillingExemptWidget,
  releaseWidgetAnswer,
  widgetPreflight
} from '../../services/billing/widgetBilling';
import { uspService } from '../../services/usp';
import { intentClassifier } from '../../services/guardrails/intentClassifier';
import { EMBEDDING_TOKEN_COST, ESTIMATED_LLM_RESPONSE_TOKENS } from '../../services/guardrails/types';
import { telemetryService } from '../../services/telemetry/telemetryService';
import GuardrailEvent from '../../db/models/GuardrailEvent';
import ChatMessage from '../../db/models/ChatMessage';
import ChatSession from '../../db/models/ChatSession';
import { HomeViewConfig, TicketCategory, Bookmark } from '../../types/contentSource';

/**
 * Sanitize a URL to prevent XSS attacks
 * Only allows http and https protocols
 */
/** One answer's reserved fee (Issue #34 R19): kept when the answer is delivered, else released once. */
interface ReservedWidgetFee {
  ownerUserId: string;
  key: string;
  /** The answer reached the visitor (JSON sent, or SSE 'done' written): nothing after this releases it. */
  delivered: boolean;
  kept: boolean;
  released: boolean;
}

/**
 * Issue #34 D6/R19: reserve this answer's fee from the widget's owner before the guardrail and any
 * model work. Returns the reservation, null when nobody pays (a demo widget, or no owner), or false
 * after answering the visitor's 402 line (nothing reserved).
 */
async function widgetBillingGate(req: Request, res: Response): Promise<ReservedWidgetFee | null | false> {
  const widget = req.widget!;
  const ownerUserId = req.widgetUserId ?? null;
  if (isBillingExemptWidget(widget, ownerUserId)) return null;
  if (!ownerUserId) {
    logger.warn(`Widget ${widget.id} has no owner to charge; answering without a fee`);
    return null;
  }
  const preflight = await widgetPreflight(widget, ownerUserId);
  if (!preflight.ok || !preflight.key) {
    logger.info(`Widget ${widget.id} paused (${preflight.reason}): owner ${ownerUserId}`);
    res.status(402).json(ASSISTANT_UNAVAILABLE);
    return false;
  }
  return { ownerUserId, key: preflight.key, delivered: false, kept: false, released: false };
}

/**
 * R19: watch the response from the moment the fee is reserved. A visitor whose connection closes
 * before the answer is delivered (including one already gone by now) gets the fee back, once.
 * The response's 'close' is the signal: the request stream has long ended by the time we answer.
 */
function releaseOnDisconnect(req: Request, res: Response, fee: ReservedWidgetFee | null): void {
  if (!fee) return;
  const reason = 'client disconnected before the answer finished';
  if (res.destroyed || res.socket?.destroyed) {
    void releaseWidgetFee(req, fee, reason);
    return;
  }
  if (typeof res.on === 'function') {
    res.on('close', () => {
      if (!fee.delivered) void releaseWidgetFee(req, fee, reason);
    });
  }
}

/** The answer was delivered (call it at the delivery point): the reserved fee stands. */
async function keepWidgetFee(req: Request, fee: ReservedWidgetFee | null): Promise<void> {
  if (!fee || fee.released || fee.kept) return;
  fee.delivered = true;
  fee.kept = true;
  await chargeWidgetAnswer(req.widget!, fee.ownerUserId, fee.key);
}

/** No answer was delivered (guardrail rejection, error, abort before delivery): the fee comes back, once. */
async function releaseWidgetFee(req: Request, fee: ReservedWidgetFee | null, reason: string): Promise<void> {
  if (!fee || fee.delivered || fee.released) return;
  fee.released = true;
  await releaseWidgetAnswer(req.widget!, fee.ownerUserId, fee.key, reason);
}

function isSafeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Process home view config for safe API response
 * - Filters out disabled ticket categories
 * - Sanitizes bookmark URLs (removes javascript:, data:, etc.)
 * - Falls back to widget greeting if homeView greeting is empty
 */
function processHomeViewConfig(
  homeViewConfig: HomeViewConfig,
  fallbackGreeting: string
): Omit<HomeViewConfig, 'ticketCategories' | 'bookmarks'> & {
  ticketCategories: TicketCategory[];
  bookmarks: Bookmark[];
} {
  // Filter enabled ticket categories only
  const enabledCategories = homeViewConfig.ticketCategories?.filter(
    (cat) => cat.enabled
  ) || [];

  // Filter bookmarks with safe URLs only
  const safeBookmarks = homeViewConfig.bookmarks?.filter(
    (bookmark) => isSafeUrl(bookmark.url)
  ) || [];

  // Use fallback greeting if homeView greeting is empty
  const greeting = homeViewConfig.greeting || fallbackGreeting;

  return {
    enabled: homeViewConfig.enabled,
    greeting,
    logoUrl: homeViewConfig.logoUrl,
    showStartChat: homeViewConfig.showStartChat,
    ticketCategories: enabledCategories,
    bookmarks: safeBookmarks
  };
}

/**
 * Get widget configuration for embedding
 */
export const getWidgetConfig = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { widgetId } = req.params;

    // Verify the widget ID matches the API key's associated widget
    if (req.widget?.id !== widgetId) {
      throw new AppError('Widget ID does not match API key', 403);
    }

    const widget = req.widget!;

    // Get base greeting
    const greeting = widget.config?.greeting || 'Hello! How can I help you today?';

    // Check if USP is enabled and fetch active USP text
    let uspText: string | null = null;
    if (widget.uspEnabled) {
      try {
        const activeUSP = await uspService.getActiveUSP(widget.id);
        if (activeUSP && activeUSP.uspText) {
          uspText = activeUSP.uspText;

          // Track the USP display (non-blocking)
          uspService.trackDisplay(activeUSP.id).catch(err => {
            logger.warn(`Failed to track USP display: ${err.message}`);
          });
        }
      } catch (uspError: any) {
        // Log but don't fail the request if USP retrieval fails
        logger.warn(`Failed to get USP for widget ${widget.id}: ${uspError.message}`);
      }
    }

    // Build safe public configuration (no sensitive data)
    const config: Record<string, any> = {
      widgetId: widget.id,
      name: widget.name,
      greeting,
      uspText,
      placeholder: widget.config?.placeholder || 'Ask a question...',
      primaryColor: widget.branding?.primaryColor || '#007bff',
      position: widget.branding?.position || 'bottom-right',
      showPoweredBy: widget.showPoweredBy !== false,
      systemPrompt: widget.config?.systemPrompt, // May be undefined
      channelName: widget.name, // Always use widget's own name, not channel name
      allowedMessageLength: 2000,
      maxMessagesPerSession: 50
    };

    // Include home view config only if enabled
    if (widget.homeViewConfig?.enabled) {
      config.homeView = processHomeViewConfig(widget.homeViewConfig, greeting);
    }

    res.json({
      status: 'success',
      data: config
    });
  } catch (error) {
    logger.error('Error getting widget config:', error);
    next(error);
  }
};

/**
 * Process a query against the widget's knowledge base
 * Requires a valid session ID
 * Returns a complete response (no streaming)
 */
export const queryWidget = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  let fee: ReservedWidgetFee | null = null;
  try {
    const { widgetId } = req.params;
    const { question, sessionId } = req.body;

    // Verify the widget ID matches the API key's associated widget
    if (req.widget?.id !== widgetId) {
      throw new AppError('Widget ID does not match API key', 403);
    }

    if (!question || typeof question !== 'string') {
      throw new AppError('Question is required', 400);
    }

    if (question.length > 2000) {
      throw new AppError('Question exceeds maximum length of 2000 characters', 400);
    }

    // Session is now required for queries
    if (!sessionId) {
      throw new AppError('Session ID is required. Create a session first via POST /sessions', 400);
    }

    const widget = req.widget!;
    const channel = req.channel; // May be undefined for new-style widgets
    const apiKey = req.apiKey!;

    // Validate session belongs to this widget
    const isValidSession = await widgetService.validateSession(sessionId, widget.id);
    if (!isValidSession) {
      throw new AppError('Session not found or expired', 404);
    }

    // Track the start time for response metrics
    const startTime = Date.now();

    // Get the origin domain for tracking
    const originDomain = req.headers.origin
      ? new URL(req.headers.origin as string).hostname
      : 'unknown';

    // Issue #34 D6/R19: reserve the answer's fee (a guardrail rejection gives it back).
    const gate = await widgetBillingGate(req, res);
    if (gate === false) return;
    fee = gate;
    releaseOnDisconnect(req, res, fee);

    // ========= GUARDRAIL CLASSIFICATION =========
    // Check if query is on-topic before sending to LLM
    if (widget.guardrailMode !== 'disabled') {
      try {
        const classificationResult = await intentClassifier.classify({
          widget,
          query: question,
          sessionId
        });

        // Log guardrail event (non-blocking)
        const tokensSaved = classificationResult.isOnTopic ? 0 :
          Math.max(0, ESTIMATED_LLM_RESPONSE_TOKENS - EMBEDDING_TOKEN_COST);

        GuardrailEvent.create({
          widgetId: widget.id,
          sessionId,
          queryText: question,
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

          logger.info(`Guardrail rejected query for widget ${widget.id}`, {
            reason: classificationResult.rejectionReason,
            confidence: classificationResult.confidence,
            tokensSaved
          });

          // Track minimal usage (only embedding cost)
          await usageTracker.recordUsage({
            apiKeyId: apiKey.id,
            widgetId: widget.id,
            queryHash: usageTracker.hashQuery(question),
            promptTokens: EMBEDDING_TOKEN_COST,
            completionTokens: 0,
            responseTimeMs: Date.now() - startTime,
            originDomain
          });

          await releaseWidgetFee(req, fee, 'guardrail rejection');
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
      } catch (guardrailError: any) {
        // On guardrail error, allow the query to proceed (fail-open)
        logger.error('Guardrail classification failed, allowing query:', guardrailError.message);
      }
    }
    // ========= END GUARDRAIL CLASSIFICATION =========

    // Execute the query through the widget service
    const result = await widgetService.executeQuery({
      widget,
      channel,
      question,
      sessionId,
      streaming: false
    });

    // Track usage
    await usageTracker.recordUsage({
      apiKeyId: apiKey.id,
      widgetId: widget.id,
      queryHash: usageTracker.hashQuery(question),
      promptTokens: result.usage?.promptTokens || 0,
      completionTokens: result.usage?.completionTokens || 0,
      responseTimeMs: Date.now() - startTime,
      originDomain
    });

    await keepWidgetFee(req, fee);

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
    await releaseWidgetFee(req, fee, 'error');
    logger.error('Error processing widget query:', error);
    next(error);
  }
};

/**
 * Create a new chat session for the widget
 * Captures embed URL from Referer header for tracking
 */
export const createWidgetSession = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { widgetId } = req.params;

    // Verify the widget ID matches the API key's associated widget
    if (req.widget?.id !== widgetId) {
      throw new AppError('Widget ID does not match API key', 403);
    }

    const widget = req.widget!;
    const channel = req.channel; // May be undefined for new-style widgets

    // Demo sessions have no API key — guard all apiKey references.
    // Mirrors the same guard used in sendWidgetMessage.
    const isDemoSession = !!widget.isDemo;
    const apiKey = isDemoSession ? null : req.apiKey!;

    // Capture the embed URL from Referer header
    const embedUrl = req.headers.referer || req.headers.origin || undefined;

    // Create a session through the widget service with embed tracking
    // For demo sessions, apiKeyId is a sentinel value ('demo') — the DB column
    // accepts any string, and the session is ephemeral (no billing attribution).
    const session = await widgetService.createSession({
      widget,
      channel,
      apiKeyId: apiKey?.id ?? 'demo',
      sessionOrigin: 'embed', // Sessions created via public API are always from embed
      embedUrl: embedUrl as string | undefined
    });

    res.status(201).json({
      status: 'success',
      data: {
        sessionId: session.id,
        chatId: session.chatId,
        expiresAt: session.expiresAt
      }
    });
  } catch (error) {
    logger.error('Error creating widget session:', error);
    next(error);
  }
};

/**
 * Send a message in an existing widget session with SSE streaming response
 */
export const sendWidgetMessage = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  let fee: ReservedWidgetFee | null = null;
  try {
    const { widgetId, sessionId } = req.params;
    const { message } = req.body;

    // Verify the widget ID matches the API key's associated widget
    if (req.widget?.id !== widgetId) {
      throw new AppError('Widget ID does not match API key', 403);
    }

    if (!message || typeof message !== 'string') {
      throw new AppError('Message is required', 400);
    }

    if (message.length > 2000) {
      throw new AppError('Message exceeds maximum length of 2000 characters', 400);
    }

    const widget = req.widget!;
    const channel = req.channel; // May be undefined for new-style widgets

    // Demo sessions have no API key — guard all apiKey references below.
    // ANONYMOUS_MESSAGE_CAP (default 5) controls the soft server-side message cap.
    // The cap is enforced via ChatMessage.count (server-side) — never trust a client-supplied count.
    const isDemoSession = !!widget.isDemo;
    const apiKey = isDemoSession ? null : req.apiKey!;

    // Verify session exists and belongs to this widget
    const sessionValid = await widgetService.validateSession(sessionId, widget.id);
    if (!sessionValid) {
      throw new AppError('Session not found or expired', 404);
    }

    // CR-02: Enforce anonymous message cap server-side for demo sessions BEFORE invoking the LLM.
    // Count only user messages so assistant rows don't halve the effective cap.
    // ANONYMOUS_MESSAGE_CAP is tunable via env var (default 5).
    if (isDemoSession) {
      const cap = parseInt(process.env.ANONYMOUS_MESSAGE_CAP || '5', 10);
      const usedMessages = await ChatMessage.count({ where: { chatSessionId: sessionId, authorRole: 'user' } });
      if (usedMessages >= cap) {
        throw new AppError('Demo message limit reached. Sign up to continue.', 429);
      }
    }

    // Track the start time for response metrics
    const startTime = Date.now();

    // Get the origin domain for tracking
    const originDomain = req.headers.origin
      ? new URL(req.headers.origin as string).hostname
      : 'unknown';

    // Issue #34 D6/R19: reserve the answer's fee (a guardrail rejection gives it back).
    const gate = await widgetBillingGate(req, res);
    if (gate === false) return;
    fee = gate;
    releaseOnDisconnect(req, res, fee);

    // ========= GUARDRAIL CLASSIFICATION =========
    // Check if query is on-topic before sending to LLM
    if (widget.guardrailMode !== 'disabled') {
      try {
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
          await releaseWidgetFee(req, fee, 'guardrail rejection');
          const rejectionMessage = widget.guardrailConfig?.customRejectionMessage ||
            intentClassifier.getDefaultRejectionMessage(classificationResult.rejectionReason!);

          logger.info(`Guardrail rejected message for widget ${widget.id}`, {
            reason: classificationResult.rejectionReason,
            confidence: classificationResult.confidence,
            tokensSaved
          });

          // Track minimal usage (only embedding cost)
          await usageTracker.recordUsage({
            apiKeyId: apiKey?.id || widget.userId || 'demo',
            widgetId: widget.id,
            queryHash: usageTracker.hashQuery(message),
            promptTokens: EMBEDDING_TOKEN_COST,
            completionTokens: 0,
            responseTimeMs: Date.now() - startTime,
            originDomain
          });

          // Check if client accepts SSE
          const acceptsSSEForRejection = req.headers.accept?.includes('text/event-stream');

          if (acceptsSSEForRejection) {
            // SSE rejection response
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');

            res.write(`data: ${JSON.stringify({ type: 'chunk', content: rejectionMessage })}\n\n`);
            res.write(`data: ${JSON.stringify({
              type: 'done',
              sources: [],
              usage: { promptTokens: EMBEDDING_TOKEN_COST, completionTokens: 0 },
              guardrail: {
                rejected: true,
                reason: classificationResult.rejectionReason,
                confidence: classificationResult.confidence
              }
            })}\n\n`);
            res.end();
          } else {
            // JSON rejection response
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
          }
          return;
        }
      } catch (guardrailError: any) {
        // On guardrail error, allow the message to proceed (fail-open)
        logger.error('Guardrail classification failed, allowing message:', guardrailError.message);
      }
    }
    // ========= END GUARDRAIL CLASSIFICATION =========

    // Check if client accepts SSE
    const acceptsSSE = req.headers.accept?.includes('text/event-stream');

    if (acceptsSSE) {
      // For demo sessions: compute the pre-flight message count so we can set
      // X-Demo-Messages-Remaining before writing the SSE headers (headers must
      // precede the first res.write).
      // ANONYMOUS_MESSAGE_CAP: tunable env var (default 5) — soft non-blocking nudge.
      let demoPreflightCount = 0;
      if (isDemoSession) {
        const cap = parseInt(process.env.ANONYMOUS_MESSAGE_CAP || '5', 10);
        demoPreflightCount = await ChatMessage.count({ where: { chatSessionId: sessionId } });
        // +1 for the current message being processed
        const afterCount = demoPreflightCount + 1;
        res.setHeader('X-Demo-Messages-Remaining', Math.max(0, cap - afterCount));
      }

      // Set up SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering

      // Track time-to-first-token for telemetry
      let firstChunkTime: number | null = null;

      // Stream the response
      const result = await widgetService.executeQuery({
        widget,
        channel,
        question: message,
        sessionId,
        streaming: true,
        onChunk: (chunk: string) => {
          if (!firstChunkTime) firstChunkTime = Date.now();
          res.write(`data: ${JSON.stringify({ type: 'chunk', content: chunk })}\n\n`);
        }
      });

      // Send final message with sources and usage. R19: this is the delivery point, so the fee is
      // kept here; nothing after it (persistence, usage logging) can release it.
      const keeping = keepWidgetFee(req, fee);
      res.write(`data: ${JSON.stringify({
        type: 'done',
        sources: result.sources,
        usage: {
          promptTokens: result.usage?.promptTokens,
          completionTokens: result.usage?.completionTokens
        }
      })}\n\n`);

      res.end();

      // Persist messages to database (non-blocking)
      try {
        // Save user message
        await ChatMessage.create({
          chatSessionId: sessionId,
          authorRole: 'user',
          content: message,
          tokenUsage: null,
          metadata: { origin: originDomain }
        });

        // Save assistant response
        await ChatMessage.create({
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

        // Update session's lastMessageAt
        await ChatSession.update(
          { lastMessageAt: new Date() },
          { where: { id: sessionId } }
        );

        logger.debug(`Persisted embed chat messages for session ${sessionId}`);
      } catch (persistError: any) {
        logger.warn(`Failed to persist embed chat messages: ${persistError.message}`);
      }

      // Track usage after response is complete
      await usageTracker.recordUsage({
        apiKeyId: apiKey?.id || widget.userId || 'demo',
        widgetId: widget.id,
        queryHash: usageTracker.hashQuery(message),
        promptTokens: result.usage?.promptTokens || 0,
        completionTokens: result.usage?.completionTokens || 0,
        responseTimeMs: Date.now() - startTime,
        originDomain
      });

      // Issue #34 R19: the fee was kept at 'done' (above).
      await keeping;

      // Record telemetry (fire-and-forget)
      telemetryService.ingest({
        messageId: crypto.randomUUID(),
        widgetId: widget.id,
        rttMs: Date.now() - startTime,
        ttftMs: firstChunkTime ? firstChunkTime - startTime : undefined,
        modelName: 'chat-copilot',
        isError: false,
        isPartial: false
      }).catch(err => {
        logger.warn(`Failed to record widget telemetry: ${err.message}`);
      });
    } else {
      // Non-streaming response
      const result = await widgetService.executeQuery({
        widget,
        channel,
        question: message,
        sessionId,
        streaming: false
      });

      // Persist messages to database
      try {
        // Save user message
        await ChatMessage.create({
          chatSessionId: sessionId,
          authorRole: 'user',
          content: message,
          tokenUsage: null,
          metadata: { origin: originDomain }
        });

        // Save assistant response
        await ChatMessage.create({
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

        // Update session's lastMessageAt
        await ChatSession.update(
          { lastMessageAt: new Date() },
          { where: { id: sessionId } }
        );

        logger.debug(`Persisted embed chat messages for session ${sessionId}`);
      } catch (persistError: any) {
        logger.warn(`Failed to persist embed chat messages: ${persistError.message}`);
      }

      // Demo session: enforce server-side anonymous message cap.
      // ANONYMOUS_MESSAGE_CAP: tunable env var (default 5) — soft non-blocking nudge.
      // Count is read from DB (ChatMessage.count) — never from client-supplied values.
      if (isDemoSession) {
        const cap = parseInt(process.env.ANONYMOUS_MESSAGE_CAP || '5', 10);
        const messageCount = await ChatMessage.count({ where: { chatSessionId: sessionId } });
        res.setHeader('X-Demo-Messages-Remaining', Math.max(0, cap - messageCount));
      }

      // Track usage
      await usageTracker.recordUsage({
        apiKeyId: apiKey?.id || widget.userId || 'demo',
        widgetId: widget.id,
        queryHash: usageTracker.hashQuery(message),
        promptTokens: result.usage?.promptTokens || 0,
        completionTokens: result.usage?.completionTokens || 0,
        responseTimeMs: Date.now() - startTime,
        originDomain
      });

      // Record telemetry (fire-and-forget)
      telemetryService.ingest({
        messageId: crypto.randomUUID(),
        widgetId: widget.id,
        rttMs: Date.now() - startTime,
        modelName: 'chat-copilot',
        isError: false,
        isPartial: false
      }).catch(err => {
        logger.warn(`Failed to record widget telemetry: ${err.message}`);
      });

      await keepWidgetFee(req, fee);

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
    }
  } catch (error) {
    await releaseWidgetFee(req, fee, 'error');
    logger.error('Error sending widget message:', error);
    next(error);
  }
};
