import React, { useState, useEffect, useRef, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChatSession, ApiChatMessage, SignalRMessageUpdate, ChatVariable } from '../../../services/chat/types';
import { clientChatService } from '../../../services/chat/clientChatService';
import { chatService } from '../../../services/chat/chatService';
import { useSignalR } from '../../../contexts/SignalRContext';
import { configService } from '../../../services/configService';
import { UserProfileResponse } from '../../../types/api';
import { useTokenTracking } from '../../channels/hooks/useTokenTracking';
import { Heading } from '../../../components/heading';
import { Button } from '../../../components/button';
import { Badge } from '../../../components/badge';
import { TokenBalance } from '../../../components/token-balance';
import { MessageTimer } from '../../channels/components/MessageTimer';
import { TelemetryCollector } from '../../../services/telemetry/telemetryCollector';
import {
  PaperAirplaneIcon
} from '@heroicons/react/16/solid';

interface WidgetInfo {
  id: string;
  name: string;
  slug?: string;
  userId?: string;
  channelId?: string;  // Optional - widgets can exist independently of channels
  config?: {
    greeting?: string;
    systemPrompt?: string;
    placeholder?: string;
  };
}

interface WidgetChatInterfaceProps {
  widget: WidgetInfo;
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

// Local message interface for UI display
interface Message {
  id: string;
  content: string;
  sender: 'user' | 'assistant';
  timestamp: Date;
}

/**
 * Parse chat error messages to detect model-related issues
 */
function parseModelError(errorMessage: string): { isModelError: boolean; userMessage: string } {
  try {
    const jsonMatch = errorMessage.match(/\{.*\}/s);
    if (jsonMatch) {
      const errorJson = JSON.parse(jsonMatch[0]);

      if (errorJson.type === 'error' && errorJson.error?.type === 'not_found_error') {
        const modelMessage = errorJson.error?.message || '';
        if (modelMessage.toLowerCase().includes('model')) {
          return {
            isModelError: true,
            userMessage: `AI model not available: ${modelMessage}. Please check your model configuration in User API Keys settings.`
          };
        }
      }

      if (errorJson.error?.code === 'model_not_found' ||
          (errorJson.error?.message && errorJson.error.message.toLowerCase().includes('model'))) {
        return {
          isModelError: true,
          userMessage: `AI model not available: ${errorJson.error?.message || 'Unknown model error'}. Please check your model configuration in User API Keys settings.`
        };
      }
    }

    const lowerError = errorMessage.toLowerCase();
    if (lowerError.includes('model') && (
        lowerError.includes('not found') ||
        lowerError.includes('not_found') ||
        lowerError.includes('invalid') ||
        lowerError.includes('does not exist') ||
        lowerError.includes('unavailable')
    )) {
      return {
        isModelError: true,
        userMessage: 'The configured AI model is not available. Please check your model configuration in User API Keys settings.'
      };
    }
  } catch (_e) {
    // JSON parsing failed
  }

  return { isModelError: false, userMessage: errorMessage };
}

export const WidgetChatInterface: React.FC<WidgetChatInterfaceProps> = ({
  widget,
  authenticatedFetch,
  user: initialUser
}) => {
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [loading, setLoading] = useState(true);
  const [loadingChat, setLoadingChat] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [chatSession, setChatSession] = useState<ChatSession | null>(null);

  // Chat messages state
  const [messages, setMessages] = useState<Message[]>([]);

  // Token state
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenBalance, setTokenBalance] = useState<number>(initialUser?.tokenBalance ?? 0);
  const [trialTokensRemaining, setTrialTokensRemaining] = useState<number>(initialUser?.trialTokensRemaining ?? 0);
  const [subscriptionStatus, setSubscriptionStatus] = useState<string>(initialUser?.subscriptionStatus ?? 'none');

  // Ref to avoid stale closure in cleanup
  const currentSessionRef = useRef<ChatSession | null>(null);

  // Use SignalR context
  const { connectionStatus, joinGroup, leaveGroup, subscribe } = useSignalR();

  // Logger
  const logger = {
    debug: (message: string, data?: any) => {
      console.log(`[WIDGET CHAT DEBUG] ${message}`, data || '');
    },
    info: (message: string, data?: any) => {
      console.info(`[WIDGET CHAT INFO] ${message}`, data || '');
    },
    warn: (message: string, data?: any) => {
      console.warn(`[WIDGET CHAT WARN] ${message}`, data || '');
    },
    error: (message: string, data?: any) => {
      console.error(`[WIDGET CHAT ERROR] ${message}`, data || '');
    }
  };

  // Token tracking hook
  const {
    estimatedTokens,
    setEstimatedTokens,
    lastEstimatedTokensRef,
    capturedTokenUsageRef,
    reportTokenUsage,
    extractTokenUsage,
    estimateTokenConsumption
  } = useTokenTracking({ authenticatedFetch, logger });

  // Telemetry and timer state
  const telemetryCollectorRef = useRef<TelemetryCollector | null>(null);
  const [messageTimers, setMessageTimers] = useState<Record<string, { elapsedMs: number; isRunning: boolean; isError: boolean }>>({});
  const pendingAssistantMessageIdRef = useRef<string | null>(null);
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null);

  // Initialize telemetry collector
  useEffect(() => {
    telemetryCollectorRef.current = new TelemetryCollector({
      authenticatedFetch,
      logger
    });
    return () => {
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
      }
    };
  }, [authenticatedFetch]);

  // Timer helper functions
  const startMessageTimer = useCallback((messageId: string, channelIdOrWidgetId: string, modelName: string, isWidget: boolean = false) => {
    // Start telemetry tracking
    logger.debug('startMessageTimer called', { messageId, channelIdOrWidgetId, modelName, isWidget });
    telemetryCollectorRef.current?.startTracking(messageId, channelIdOrWidgetId, modelName, isWidget);

    // Initialize timer state
    setMessageTimers(prev => ({
      ...prev,
      [messageId]: { elapsedMs: 0, isRunning: true, isError: false }
    }));

    // Clear any existing interval
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
    }

    // Start visual timer update interval
    const startTime = performance.now();
    timerIntervalRef.current = setInterval(() => {
      const elapsed = Math.round(performance.now() - startTime);
      setMessageTimers(prev => {
        const timer = prev[messageId];
        if (timer && timer.isRunning) {
          return { ...prev, [messageId]: { ...timer, elapsedMs: elapsed } };
        }
        return prev;
      });
    }, 16); // ~60fps
  }, []);

  const recordFirstChunk = useCallback((messageId: string) => {
    logger.debug('recordFirstChunk called', { messageId });
    telemetryCollectorRef.current?.recordFirstChunk(messageId);
  }, []);

  const completeMessageTimer = useCallback(async (messageId: string, isError: boolean = false) => {
    logger.debug('completeMessageTimer called', { messageId, isError });
    // Stop the visual timer
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }

    // Complete telemetry tracking
    logger.debug('Calling telemetryCollector.completeTracking');
    const rttMs = await telemetryCollectorRef.current?.completeTracking(messageId, { isError });
    logger.debug('completeTracking returned', { rttMs });

    // Update timer state to show final value
    setMessageTimers(prev => {
      const timer = prev[messageId];
      if (timer) {
        return {
          ...prev,
          [messageId]: {
            ...timer,
            isRunning: false,
            isError,
            elapsedMs: rttMs || timer.elapsedMs
          }
        };
      }
      return prev;
    });

    return rttMs;
  }, []);

  // Fetch fresh token balance
  const fetchTokenBalance = useCallback(async () => {
    try {
      const response = await authenticatedFetch('/api/billing/balance');
      if (response.ok) {
        const data = await response.json();
        if (data.data) {
          setTokenBalance(data.data.tokenBalance ?? 0);
          setTrialTokensRemaining(data.data.trialTokensRemaining ?? 0);
          setSubscriptionStatus(data.data.subscriptionStatus ?? 'none');
          logger.debug('Token balance refreshed:', data.data);
        }
      }
    } catch (err) {
      logger.error('Error fetching token balance:', err);
    }
  }, [authenticatedFetch]);

  useEffect(() => {
    fetchTokenBalance();
  }, [fetchTokenBalance]);

  // Get authentication token for chat-copilot webapi
  const getAuthToken = async (): Promise<string> => {
    try {
      const tokenResponse = await authenticatedFetch('/api/auth/token');
      const tokenData = await tokenResponse.json();
      const accessToken = tokenData.accessToken;

      if (!accessToken) {
        throw new Error('Failed to get access token');
      }

      return accessToken;
    } catch (error) {
      logger.error('Error getting auth token:', error);
      throw error;
    }
  };

  // Persist a chat message to the widget chat database
  const persistWidgetChatMessage = async (
    sessionId: string,
    content: string,
    authorRole: 'user' | 'assistant',
    externalMessageId?: string
  ): Promise<void> => {
    try {
      const response = await authenticatedFetch('/api/widget-chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatSessionId: sessionId,
          authorRole,
          content,
          externalMessageId
        })
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.warn(`Failed to persist ${authorRole} message: ${errorText}`);
      } else {
        logger.debug(`Persisted ${authorRole} message to widget chat database`);
      }
    } catch (error) {
      logger.error(`Error persisting ${authorRole} message:`, error);
    }
  };

  // Initialize chat session for this widget
  const initializeChatSession = useCallback(async () => {
    try {
      setLoadingChat(true);
      logger.debug(`Initializing chat session for widget ${widget.id}`);

      // Get or create chat session for this widget via our API
      // This creates a dashboard-origin session
      const response = await authenticatedFetch(`/api/widget-chat/sessions/widget/${widget.id}/active`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionOrigin: 'dashboard'
        })
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to create widget chat session: ${errorText}`);
      }

      const result = await response.json();
      const sessionData = result.data?.chatSession;

      if (!sessionData || !sessionData.id) {
        throw new Error('Invalid session data returned');
      }

      // Get chat configuration and set the API URL
      const config = await configService.getChatConfig();
      clientChatService.setApiUrl(config.chatApiUrl);
      chatService.setApiUrl(config.chatApiUrl);
      logger.debug(`Chat API URL configured: ${config.chatApiUrl}`);

      // Get authentication token
      const accessToken = await getAuthToken();

      // Get the context ID for the widget
      const contextId = sessionData.contextId || widget.slug || widget.id;

      // Get or validate external session ID
      let externalSessionId = sessionData.externalSessionId;
      let needsNewExternalSession = !externalSessionId;

      // If we have an existing external session ID, validate it still exists in chat-copilot
      if (externalSessionId) {
        logger.debug(`Validating existing external session ${externalSessionId}...`);
        try {
          // Try to fetch messages to validate the session exists
          await chatService.getChatMessages(
            externalSessionId,
            accessToken,
            0,
            1, // Just fetch 1 message to validate
            user?.id,
            user?.name
          );
          logger.debug(`External session ${externalSessionId} is valid`);
        } catch (validationError: any) {
          const errorMsg = validationError.message?.toLowerCase() || '';
          // Chat-copilot returns 404 for missing sessions, but can also return 500
          // with "not found" or "KeyNotFoundException" when session doesn't exist
          const isSessionNotFound =
            errorMsg.includes('404') ||
            errorMsg.includes('500') ||
            errorMsg.includes('not found') ||
            errorMsg.includes('keynotfound');

          if (isSessionNotFound) {
            logger.warn(`External session ${externalSessionId} no longer exists (${validationError.message}), will create new one`);
            needsNewExternalSession = true;
          } else {
            // For other errors, log but try to continue (might be a temporary network issue)
            logger.warn(`Failed to validate external session: ${validationError.message}`);
          }
        }
      }

      // Create new external session if needed
      if (needsNewExternalSession) {
        logger.debug('Creating new session in chat-copilot...');

        // Create a new session in chat-copilot
        const externalSession = await chatService.createChatSession(
          contextId, // Use widget context as the "channelId" for chat-copilot
          accessToken,
          user?.id,
          user?.name,
          contextId, // contextSlug
          widget.name // contextName
        );

        externalSessionId = externalSession.id;
        logger.debug(`Created external session ${externalSessionId}`);

        // Update our persistent session with the external ID
        await authenticatedFetch(`/api/widget-chat/sessions/${sessionData.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            externalSessionId: externalSessionId
          })
        });

        logger.debug(`Linked external session ${externalSessionId} to persistent session ${sessionData.id}`);
      }

      // Create a ChatSession object compatible with clientChatService
      const session: ChatSession = {
        id: externalSessionId, // chat-copilot session ID
        persistentSessionId: sessionData.id, // Our database session ID
        title: sessionData.title || `Widget Chat - ${widget.name}`,
        contextId: contextId,
        createdOn: sessionData.createdAt,
        systemDescription: widget.config?.systemPrompt,
        memoryBalance: 0
      };

      setChatSession(session);
      logger.debug('Widget chat session initialized:', session);

      // Load existing messages for this session
      logger.debug(`Loading messages for chat session ${session.id}`);
      const chatMessages = await clientChatService.getChatMessages(
        session.id,
        accessToken,
        0,
        -1,
        user?.id,
        user?.name,
        authenticatedFetch,
        undefined // No channelId for widgets
      );

      logger.debug(`Loaded ${chatMessages?.length || 0} messages`);

      if (chatMessages && Array.isArray(chatMessages) && chatMessages.length > 0) {
        const formattedMessages: Message[] = (chatMessages as ApiChatMessage[])
          .filter((msg): msg is ApiChatMessage =>
            msg != null &&
            typeof msg.id === 'string' &&
            typeof msg.content === 'string' &&
            (msg.timestamp != null || msg.createdOn != null)
          )
          .map((msg) => {
            const timestamp = new Date(msg.timestamp || msg.createdOn);
            const isUser = msg.authorRole === 0 || msg.role === 'user';
            return {
              id: msg.id,
              content: msg.content,
              sender: isUser ? 'user' : 'assistant' as 'user' | 'assistant',
              timestamp: isNaN(timestamp.getTime()) ? new Date() : timestamp
            };
          })
          .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

        logger.debug(`Processed ${formattedMessages.length} messages`);
        setMessages(formattedMessages);
      } else {
        setMessages([]);
      }

      return session;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error initializing chat session: ${errorMessage}`, error);

      if (errorMessage.includes('404')) {
        setError('Chat service endpoint not found. Please check if the chat-copilot service is running.');
      } else if (errorMessage.includes('401')) {
        setError('Authentication error connecting to chat service. Please try logging out and back in.');
      } else if (errorMessage.includes('Failed to fetch')) {
        setError('Network error connecting to chat service. Please check your connection and try again.');
      } else {
        setError(`Failed to initialize chat session: ${errorMessage}`);
      }

      throw error;
    } finally {
      setLoadingChat(false);
    }
  }, [widget, authenticatedFetch, user]);

  // Update ref when chatSession changes
  useEffect(() => {
    currentSessionRef.current = chatSession;
  }, [chatSession]);

  // Fetch user profile if not available
  const fetchUserProfile = async (): Promise<UserProfileResponse['user']> => {
    logger.debug('Fetching user profile');
    try {
      const response = await authenticatedFetch('/api/auth/profile');

      if (!response.ok) {
        throw new Error(`Failed to fetch user profile: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();

      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      logger.error('Error fetching user profile:', error);
      throw error;
    }
  };

  // Update user state when initialUser prop changes
  useEffect(() => {
    if (initialUser && !user) {
      setUser(initialUser);
    }
  }, [initialUser, user]);

  // Fetch user profile if not available
  useEffect(() => {
    if (!user && !initialUser) {
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
        })
        .catch(error => {
          logger.error('Failed to fetch user profile:', error);
        });
    }
  }, [user, initialUser, authenticatedFetch]);

  // Reset state when widget changes
  useEffect(() => {
    logger.debug(`Widget changed to: ${widget.id}`);

    setMessages([]);
    setChatSession(null);
    setError(null);
    setLoadingChat(true);
    setIsTyping(false);

    persistedMessagesRef.current.clear();
  }, [widget.id]);

  // Initialize chat session
  useEffect(() => {
    const initializeChat = async () => {
      try {
        logger.debug('Initializing widget chat session');
        setLoading(true);

        if (!widget.id) {
          throw new Error('Cannot initialize chat: Missing widget ID');
        }

        if (!user) {
          logger.debug('User not loaded yet, skipping chat initialization');
          return;
        }

        if (connectionStatus !== 'connected') {
          logger.debug('Waiting for SignalR connection...');
          return;
        }

        const session = await initializeChatSession();

        if (session && session.id && typeof session.id === 'string' && session.id.trim() !== '') {
          logger.debug(`Valid chat session obtained with ID: ${session.id}`);

          setChatSession(session);

          await joinGroup(session.id);
          logger.debug(`Joined chat group for session ${session.id}`);
        } else {
          logger.error('Failed to initialize chat: Invalid chat session or missing session ID', session);
          setError('Could not establish chat session. Please try refreshing the page.');
        }
      } catch (error) {
        logger.error('Error initializing chat:', error);
        setError('Error initializing chat. Please try refreshing the page.');
      } finally {
        setLoading(false);
      }
    };

    initializeChat();

    return () => {
      const sessionToLeave = currentSessionRef.current;
      if (sessionToLeave?.id) {
        logger.debug(`Leaving chat group on unmount: ${sessionToLeave.id}`);
        leaveGroup(sessionToLeave.id).catch(err => {
          logger.error('Error leaving chat group:', err);
        });
      }

      setMessages([]);
      setChatSession(null);
      setError(null);
      setIsTyping(false);
      setLoadingChat(false);

      persistedMessagesRef.current.clear();
    };
  }, [widget.id, connectionStatus, user, joinGroup, leaveGroup, initializeChatSession]);

  // Auto-scroll reference
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const persistenceTimeoutsRef = useRef<Record<string, NodeJS.Timeout>>({});
  const persistedMessagesRef = useRef<Set<string>>(new Set());

  const scrollToBottom = useCallback(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  // SignalR event subscriptions DISABLED for Test Chat
  // Test Chat should mirror the embedded widget experience which uses the public API
  // (non-streaming responses) rather than SignalR streaming. This prevents duplicate
  // messages from appearing (one from SignalR, one from API response).
  // The API response handler in handleSendMessage() handles all message display.
  useEffect(() => {
    logger.debug('SignalR subscriptions disabled for Test Chat (mirrors embedded widget behavior)');
    // No-op: responses come via API, not SignalR
  }, []);

  const handleReportTokenUsageImmediately = async (
    messageId: string,
    chatId: string,
    rawTokenUsage: Record<string, number>
  ): Promise<void> => {
    try {
      const tokenUsage = extractTokenUsage({ tokenUsage: rawTokenUsage });

      if (tokenUsage) {
        const persistentSessionId = currentSessionRef.current?.persistentSessionId || chatId;
        await reportTokenUsage(messageId, persistentSessionId, tokenUsage);
        capturedTokenUsageRef.current[messageId + '_reported'] = true;
      }
    } catch (error) {
      logger.error('Error in immediate token usage reporting:', error);
    }
  };

  useEffect(() => {
    if (inputValue.trim()) {
      setEstimatedTokens(estimateTokenConsumption(inputValue));
    } else {
      setEstimatedTokens(0);
    }
  }, [inputValue, estimateTokenConsumption, setEstimatedTokens]);

  // Send message handler
  const handleSendMessage = async () => {
    if (!inputValue.trim()) {
      return;
    }

    if (!chatSession) {
      setError('No active chat session. Please refresh the page.');
      return;
    }

    if (connectionStatus !== 'connected') {
      setError('Not connected to chat service. Please wait or refresh the page.');
      return;
    }

    if (isTyping) {
      return;
    }

    try {
      const messageContent = inputValue;
      const estimatedTokensForMessage = estimateTokenConsumption(messageContent);

      setTokenError(null);

      // Process through billing
      const billingResponse = await authenticatedFetch('/api/billing/process-chat-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: messageContent,
          chatSessionId: chatSession.persistentSessionId || chatSession.id,
          estimatedTokens: estimatedTokensForMessage
        }),
      });

      if (!billingResponse.ok) {
        const billingError = await billingResponse.json();

        if (billingResponse.status === 402) {
          setTokenError(billingError.message || 'Insufficient tokens to send message. Please subscribe to continue.');
          return;
        } else {
          throw new Error(billingError.message || 'Failed to process token consumption');
        }
      }

      const billingData = await billingResponse.json();

      if (billingData.data) {
        setTokenBalance(billingData.data.remainingBalance ?? tokenBalance);
        setTrialTokensRemaining(billingData.data.remainingTrialTokens ?? trialTokensRemaining);
      }

      lastEstimatedTokensRef.current = estimatedTokensForMessage;

      const messageId = Math.random().toString(36).substring(2, 9);
      const userMessage: Message = {
        id: messageId,
        content: messageContent,
        sender: 'user',
        timestamp: new Date()
      };

      // Start timer with temporary ID (will be transferred when assistant message arrives)
      // For widgets, we pass widget.id with isWidget=true for proper telemetry tracking
      const tempTimerId = `pending_${messageId}`;
      pendingAssistantMessageIdRef.current = tempTimerId;
      startMessageTimer(tempTimerId, widget.id, 'widget-chat', true);

      setMessages(prev => [...prev, userMessage]);
      setInputValue('');
      setEstimatedTokens(0);
      setIsTyping(true);

      // Use the new Test Chat API endpoint with guardrails
      // This ensures Test Chat behavior matches embedded widget behavior
      const sessionIdForApi = chatSession.persistentSessionId || chatSession.id;

      logger.debug('Sending test chat message via API', {
        sessionId: sessionIdForApi,
        messagePreview: messageContent.substring(0, 50)
      });

      const response = await authenticatedFetch(`/api/widget-chat/sessions/${sessionIdForApi}/test-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: messageContent })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.message || `Failed to send message: ${response.status}`);
      }

      const result = await response.json();

      logger.debug('Test chat response received', {
        hasGuardrail: !!result.data?.guardrail,
        guardrailRejected: result.data?.guardrail?.rejected,
        answerLength: result.data?.answer?.length
      });

      // Add the assistant response to messages
      if (result.data?.answer) {
        // Use crypto.randomUUID() for proper UUID format (required for telemetry database)
        const assistantMessageId = crypto.randomUUID();
        const assistantMessage: Message = {
          id: assistantMessageId,
          content: result.data.answer,
          sender: 'assistant',
          timestamp: new Date()
        };

        setMessages(prev => [...prev, assistantMessage]);

        // Complete telemetry tracking - transfer from temp ID to actual message ID and finalize
        if (pendingAssistantMessageIdRef.current) {
          logger.debug('Completing telemetry for widget chat', {
            tempId: pendingAssistantMessageIdRef.current,
            assistantMessageId
          });
          // Transfer tracking from temp ID to assistant message ID
          telemetryCollectorRef.current?.transferTracking(pendingAssistantMessageIdRef.current, assistantMessageId);
          // Complete and send telemetry
          await completeMessageTimer(assistantMessageId, false);
          pendingAssistantMessageIdRef.current = null;
        }

        // If guardrail rejected, log for UI awareness
        if (result.data.guardrail?.rejected) {
          logger.info('Message was rejected by guardrail', {
            reason: result.data.guardrail.reason,
            confidence: result.data.guardrail.confidence
          });
        }
      }

      setIsTyping(false);
      logger.debug('Test chat message handled successfully', messageId);

    } catch (error: unknown) {
      logger.error('Error sending message:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);

      const parsedError = parseModelError(errorMessage);

      if (parsedError.isModelError) {
        setError(parsedError.userMessage);
      } else if (errorMessage.includes('Failed to fetch')) {
        setError('Network error sending message. Please check your connection and try again.');
        setTimeout(() => setError(null), 5000);
      } else if (errorMessage.includes('401')) {
        setError('Authentication error sending message. Please refresh the page and try again.');
        setTimeout(() => setError(null), 5000);
      } else if (errorMessage.includes('Insufficient tokens')) {
        setTokenError(errorMessage);
        setTimeout(() => setTokenError(null), 10000);
      } else {
        setError(`Failed to send message: ${errorMessage || 'Unknown error'}`);
        setTimeout(() => setError(null), 5000);
      }

      // Complete telemetry with error flag
      if (pendingAssistantMessageIdRef.current) {
        // Generate UUID for error telemetry (required for database)
        const errorMessageId = crypto.randomUUID();
        logger.debug('Completing telemetry with error for widget chat', {
          tempId: pendingAssistantMessageIdRef.current,
          errorMessageId,
          errorMessage
        });
        // Transfer tracking from temp ID to UUID before completing
        telemetryCollectorRef.current?.transferTracking(pendingAssistantMessageIdRef.current, errorMessageId);
        await completeMessageTimer(errorMessageId, true);
        pendingAssistantMessageIdRef.current = null;
      }

      setIsTyping(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <Heading level={3} className="text-lg font-medium">Test Chat</Heading>
          {widget.config?.systemPrompt && (
            <Badge color="blue" className="text-xs">
              Custom AI
            </Badge>
          )}
        </div>
        <TokenBalance
          balance={tokenBalance}
          trialTokens={trialTokensRemaining}
          subscriptionStatus={subscriptionStatus}
          showAddButton={false}
        />
      </div>

      {/* Chat Messages */}
      <div className="flex-1 overflow-y-auto mb-4 p-4 border rounded-lg bg-gray-50 dark:bg-zinc-800 min-h-[300px]">
        {loading || loadingChat ? (
          <div className="flex justify-center items-center h-full">
            <div className="animate-pulse text-gray-500">Loading chat...</div>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col justify-center items-center h-full text-center">
            <div className="text-gray-500 mb-2">
              {widget.config?.greeting || 'Hello! How can I help you today?'}
            </div>
            <div className="text-gray-400 text-sm">
              Start a conversation to test your widget
            </div>
          </div>
        ) : (
          <>
            {messages.map((message) => (
              <div
                key={message.id}
                className={`mb-4 ${message.sender === 'user' ? 'text-right' : ''}`}
              >
                <div
                  className={`inline-block max-w-[80%] p-3 rounded-lg ${
                    message.sender === 'user'
                      ? 'bg-blue-500 text-white'
                      : 'bg-white text-gray-800 dark:bg-zinc-700 dark:text-gray-100'
                  }`}
                >
                  <div className={`prose prose-sm max-w-none ${
                    message.sender === 'user'
                      ? 'prose-invert'
                      : 'dark:prose-invert'
                  }`}>
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        p: ({children}) => <p className="mb-2 last:mb-0">{children}</p>,
                        ul: ({children}) => <ul className="list-disc pl-4 mb-2">{children}</ul>,
                        ol: ({children}) => <ol className="list-decimal pl-4 mb-2">{children}</ol>,
                        li: ({children}) => <li className="mb-1">{children}</li>,
                        code: ({children, className}: {children?: React.ReactNode; className?: string}) => {
                          const inline = !(className && className.includes('language-'));
                          return inline
                            ? <code className="px-1 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-sm">{children}</code>
                            : <code className="block p-2 rounded bg-gray-100 dark:bg-gray-800 overflow-x-auto text-sm">{children}</code>;
                        },
                        pre: ({children}) => <pre className="mb-2 overflow-x-auto">{children}</pre>,
                        blockquote: ({children}) => <blockquote className="border-l-4 border-gray-300 pl-4 italic mb-2">{children}</blockquote>,
                        h1: ({children}) => <h1 className="text-xl font-bold mb-2">{children}</h1>,
                        h2: ({children}) => <h2 className="text-lg font-bold mb-2">{children}</h2>,
                        h3: ({children}) => <h3 className="text-base font-bold mb-2">{children}</h3>,
                        a: ({href, children}) => <a href={href} className="text-blue-400 hover:underline" target="_blank" rel="noopener noreferrer">{children}</a>,
                        table: ({children}) => <table className="border-collapse border border-gray-300 mb-2">{children}</table>,
                        th: ({children}) => <th className="border border-gray-300 px-2 py-1 bg-gray-100 dark:bg-gray-800">{children}</th>,
                        td: ({children}) => <td className="border border-gray-300 px-2 py-1">{children}</td>,
                      }}
                    >
                      {message.content}
                    </ReactMarkdown>
                  </div>
                  <div className={`text-xs mt-1 flex items-center justify-between ${
                    message.sender === 'user'
                      ? 'text-blue-100'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}>
                    <span>
                      {message.timestamp instanceof Date && !isNaN(message.timestamp.getTime())
                        ? message.timestamp.toLocaleTimeString()
                        : 'Invalid Date'
                      }
                    </span>
                    {/* Show timer for assistant messages */}
                    {message.sender === 'assistant' && messageTimers[message.id] && (
                      <MessageTimer
                        elapsedMs={messageTimers[message.id].elapsedMs}
                        isRunning={messageTimers[message.id].isRunning}
                        isError={messageTimers[message.id].isError}
                      />
                    )}
                  </div>
                </div>
              </div>
            ))}

            {/* Typing indicator */}
            {isTyping && (
              <div className="mb-4">
                <div className="inline-block max-w-[80%] p-3 rounded-lg bg-white text-gray-800 dark:bg-zinc-700 dark:text-gray-100">
                  <div className="flex space-x-2">
                    <div className="w-2 h-2 rounded-full bg-gray-500 animate-bounce" style={{ animationDelay: '0ms' }}></div>
                    <div className="w-2 h-2 rounded-full bg-gray-500 animate-bounce" style={{ animationDelay: '300ms' }}></div>
                    <div className="w-2 h-2 rounded-full bg-gray-500 animate-bounce" style={{ animationDelay: '600ms' }}></div>
                  </div>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </>
        )}
      </div>

      {/* Message Input */}
      <div className="flex flex-col">
        {/* Connection status */}
        <div className={`mb-2 text-xs text-center ${
          connectionStatus === 'connected'
            ? 'text-green-500'
            : connectionStatus === 'connecting' || connectionStatus === 'reconnecting'
              ? 'text-yellow-500'
              : 'text-red-500'
        }`}>
          {connectionStatus === 'connected' ? 'Connected' : `Status: ${connectionStatus}`}
        </div>

        {/* Error message */}
        {error && (
          <div className="mb-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-center">
            <div className="text-sm text-red-700 dark:text-red-400">{error}</div>
            <button
              onClick={() => setError(null)}
              className="ml-4 text-sm text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Token error */}
        {tokenError && (
          <div className="mb-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-center">
            <div className="text-red-700 dark:text-red-400 font-medium mb-2">{tokenError}</div>
            <a
              href="/settings/billing"
              className="text-red-600 hover:text-red-800 underline text-sm"
            >
              Subscribe to continue
            </a>
          </div>
        )}

        {/* Token estimate */}
        {estimatedTokens > 0 && (
          <div className="mb-2 text-xs text-center text-gray-500 dark:text-gray-400">
            Estimated tokens: ~{estimatedTokens.toLocaleString()}
          </div>
        )}

        <div className="flex items-center">
          <textarea
            className="flex-1 p-3 border rounded-l-lg focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-zinc-800 dark:border-zinc-700 dark:text-white"
            placeholder={
              connectionStatus !== 'connected'
                ? 'Connecting to chat service...'
                : widget.config?.placeholder || 'Ask a question...'
            }
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            style={{ resize: 'none' }}
            disabled={connectionStatus !== 'connected' || loading || loadingChat || isTyping}
          />
          <Button
            color="blue"
            className="rounded-l-none"
            onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
              e.preventDefault();
              if (inputValue.trim() &&
                  connectionStatus === 'connected' &&
                  !loading &&
                  !loadingChat &&
                  !isTyping &&
                  chatSession) {
                handleSendMessage();
              }
            }}
            disabled={
              !inputValue.trim() ||
              connectionStatus !== 'connected' ||
              loading ||
              loadingChat ||
              isTyping ||
              !chatSession
            }
            aria-label="Send message"
          >
            {isTyping ? (
              <div className="w-5 h-5 rounded-full border-2 border-white border-t-transparent animate-spin"></div>
            ) : (
              <PaperAirplaneIcon className="w-5 h-5" />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
};

export default WidgetChatInterface;
