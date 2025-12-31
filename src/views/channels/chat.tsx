import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChatSession, ApiChatMessage, SignalRMessageUpdate, ChatVariable } from '../../services/chat/types';
import { clientChatService } from '../../services/chat/clientChatService';
import { useSignalR } from '../../contexts/SignalRContext';
import { configService } from '../../services/configService';
import { UserProfileResponse, ChannelResponse } from '../../types/api';
// Token types imported in useTokenTracking hook
import { useTokenTracking } from './hooks/useTokenTracking';
import { SidebarLayout } from '../../components/sidebar-layout';
import { handleLogout as handleLogoutUtil } from '../../utils/urlUtils';
import { systemDescriptionService } from '../../services/systemDescriptionService';
import { 
  Sidebar, 
  SidebarHeader, 
  SidebarBody, 
  SidebarFooter, 
  SidebarItem, 
  SidebarLabel,
  SidebarSection,
  SidebarSpacer
} from '../../components/sidebar';
import { Navbar, NavbarItem, NavbarSection, NavbarSpacer } from '../../components/navbar';
import { Dropdown, DropdownButton, DropdownMenu, DropdownItem, DropdownLabel, DropdownDivider } from '../../components/dropdown';
import { Avatar } from '../../components/avatar';
import { Heading } from '../../components/heading';
// Text component not currently used
import { Button } from '../../components/button';
import { Badge } from '../../components/badge';
import { TokenBalance } from '../../components/token-balance';
import { PaymentModal } from '../../components/payment-modal';
import {
  ArrowRightStartOnRectangleIcon,
  ChevronUpIcon,
  Cog8ToothIcon,
  LightBulbIcon,
  ShieldCheckIcon,
  UserCircleIcon,
  VideoCameraIcon,
  CodeBracketIcon,
  ChevronLeftIcon,
  PaperAirplaneIcon
} from '@heroicons/react/16/solid';
import {
  Cog6ToothIcon,
  HomeIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
  TicketIcon,
} from '@heroicons/react/20/solid';

interface ChannelChatProps {
  authenticatedFetch: (url: string, options?: RequestInit) => Promise<Response>;
  user?: UserProfileResponse['user'] | null;
}

function AccountDropdownMenu({
  anchor,
  userName: _userName,
  onLogout
}: {
  anchor: 'top start' | 'bottom end';
  userName?: string;
  onLogout?: () => void;
}) {
  return (
    <DropdownMenu className="min-w-64" anchor={anchor}>
      <DropdownItem href="/settings/account">
        <UserCircleIcon />
        <DropdownLabel>My Account</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="/settings/preferences">
        <Cog8ToothIcon />
        <DropdownLabel>Preferences</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem href="#">
        <ShieldCheckIcon />
        <DropdownLabel>Privacy policy</DropdownLabel>
      </DropdownItem>
      <DropdownItem href="#">
        <LightBulbIcon />
        <DropdownLabel>Share feedback</DropdownLabel>
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem onClick={onLogout}>
        <ArrowRightStartOnRectangleIcon />
        <DropdownLabel>Sign out</DropdownLabel>
      </DropdownItem>
    </DropdownMenu>
  )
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
 * Returns a user-friendly error message if it's a model configuration issue
 */
function parseModelError(errorMessage: string): { isModelError: boolean; userMessage: string } {
  try {
    // Try to extract JSON from the error message
    const jsonMatch = errorMessage.match(/\{.*\}/s);
    if (jsonMatch) {
      const errorJson = JSON.parse(jsonMatch[0]);

      // Check for Anthropic model not found error
      if (errorJson.type === 'error' && errorJson.error?.type === 'not_found_error') {
        const modelMessage = errorJson.error?.message || '';
        if (modelMessage.toLowerCase().includes('model')) {
          return {
            isModelError: true,
            userMessage: `AI model not available: ${modelMessage}. Please check your model configuration in User API Keys settings.`
          };
        }
      }

      // Check for OpenAI model error format
      if (errorJson.error?.code === 'model_not_found' ||
          (errorJson.error?.message && errorJson.error.message.toLowerCase().includes('model'))) {
        return {
          isModelError: true,
          userMessage: `AI model not available: ${errorJson.error?.message || 'Unknown model error'}. Please check your model configuration in User API Keys settings.`
        };
      }
    }

    // Check for common model-related keywords in the error string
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
  } catch (e) {
    // JSON parsing failed, continue with default handling
  }

  return { isModelError: false, userMessage: errorMessage };
}

const ChannelChat: React.FC<ChannelChatProps> = ({ authenticatedFetch, user: initialUser }) => {
  const { channelId } = useParams<{ channelId: string }>();
  const [user, setUser] = useState<UserProfileResponse['user'] | null>(initialUser || null);
  const [channel, setChannel] = useState<ChannelResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingChat, setLoadingChat] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [chatSession, setChatSession] = useState<ChatSession | null>(null);
  const [hasCustomSystemDescription, setHasCustomSystemDescription] = useState(false);
  
  // Chat messages state
  const [messages, setMessages] = useState<Message[]>([]);
  
  // Token and payment state
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);

  // Ref to avoid stale closure in cleanup
  const currentSessionRef = useRef<ChatSession | null>(null);

  const _lastMessageIdRef = useRef<string | null>(null);
  
  // Use SignalR context instead of managing connection directly
  const { connectionStatus, joinGroup, leaveGroup, subscribe } = useSignalR();

  // Create a simple logger (defined before useTokenTracking so it can be passed)
  const logger = {
    debug: (message: string, data?: any) => {
      // Always log debug - webpack production mode sets NODE_ENV at build time
      console.log(`[CHAT DEBUG] ${message}`, data || '');
    },
    warn: (message: string, data?: any) => {
      console.warn(`[CHAT WARN] ${message}`, data || '');
    },
    error: (message: string, data?: any) => {
      console.error(`[CHAT ERROR] ${message}`, data || '');
    }
  };

  // Token tracking hook - extracts all token-related logic
  const {
    estimatedTokens,
    setEstimatedTokens,
    lastEstimatedTokensRef,
    capturedTokenUsageRef,
    reportTokenUsage,
    extractTokenUsage,
    estimateTokenConsumption
  } = useTokenTracking({ authenticatedFetch, logger });

  // Get an authentication token for the chat-copilot webapi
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

  // Initialize chat session and load chat history
  const initializeChatSession = useCallback(async () => {
    try {
      setLoadingChat(true);
      logger.debug(`Initializing chat session for channel ${channelId}`);

      // Fetch channel data to get folder slug for consistent Qdrant collection naming
      let channelData: ChannelResponse | null = null;
      let contextSlug: string | undefined;
      let contextName: string | undefined;

      try {
        const channelResponse = await authenticatedFetch(`/api/channels/${channelId}`);
        if (channelResponse.ok) {
          const channelResult = await channelResponse.json();
          channelData = channelResult.data?.channel;
          if (channelData) {
            // Use folder slug if available for consistent collection naming
            contextSlug = channelData.folder?.slug || undefined;
            contextName = channelData.name;
            setChannel(channelData);
            logger.debug('Channel data fetched:', {
              channelId: channelData.id,
              channelName: channelData.name,
              folderId: channelData.folderId,
              folderSlug: contextSlug
            });
          }
        } else {
          logger.warn('Failed to fetch channel data, continuing without folder slug');
        }
      } catch (err) {
        logger.warn('Error fetching channel data, continuing without folder slug:', err);
      }

      // Get chat configuration and set the API URL
      const config = await configService.getChatConfig();
      clientChatService.setApiUrl(config.chatApiUrl);
      logger.debug(`Chat API URL configured: ${config.chatApiUrl}`);

      // Get authentication token
      const accessToken = await getAuthToken();
      logger.debug('Authentication token obtained');

      // Get or create chat session for this channel
      logger.debug(`Getting or creating chat session for channel ${channelId}`);
      logger.debug('User information for chat session:', {
        userId: user?.id,
        userName: user?.name,
        hasUser: !!user,
        contextSlug,
        contextName
      });
      const session = await clientChatService.getOrCreateChatSession(
        channelId!,
        accessToken,
        user?.id, // Pass user ID if available
        user?.name, // Pass user name if available
        authenticatedFetch, // Pass authenticated fetch for API calls
        contextSlug, // Pass folder slug for consistent Qdrant collection naming
        contextName // Pass channel name for context
      );
      setChatSession(session);
      logger.debug('Chat session initialized:', session);
      
      // Load chat messages with pagination parameters
      logger.debug(`Loading messages for chat session ${session.id}`);
      const chatMessages = await clientChatService.getChatMessages(
        session.id, 
        accessToken, 
        0, 
        -1,
        user?.id, // Pass user ID if available
        user?.name, // Pass user name if available
        authenticatedFetch, // Pass authenticated fetch for API calls
        channelId // Pass channel ID for persistence lookup
      );
      logger.debug(`Loaded ${chatMessages?.length || 0} messages`);
      logger.debug('[CHAT DEBUG] About to start message processing, chatMessages type:', typeof chatMessages);
      logger.debug('[CHAT DEBUG] chatMessages is array?', Array.isArray(chatMessages));
      logger.debug('[CHAT DEBUG] chatMessages:', chatMessages);
      
      try {
        logger.debug('Processing messages from API...');
        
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
          logger.debug('No messages to process');
          setMessages([]);
        }
      } catch (error) {
        logger.error('Error processing messages:', error);
        setMessages([]);
      }
      
      return session;
    } catch (error: unknown) {
      // More detailed error logging and handling
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error initializing chat session: ${errorMessage}`, error);

      // Show more specific error messages based on the error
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
      // Always set loadingChat to false when done, even if there's an error
      setLoadingChat(false);
    }
  }, [channelId, authenticatedFetch, user]);
  
  // No longer need initializeSignalRConnection - this is handled by the context
  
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
      logger.debug('User profile data received');
      
      // Handle different response formats from profile endpoint
      if (data.data && data.data.user) {
        return data.data.user;
      } else if (data.data) {
        return data.data;
      } else if (data.user) {
        return data.user;
      } else {
        logger.error('Unexpected profile response structure:', data);
        throw new Error('Invalid user profile data structure');
      }
    } catch (error) {
      logger.error('Error fetching user profile:', error);
      throw error;
    }
  };
  
  // Check if channel has custom system description
  const checkSystemDescription = async () => {
    try {
      const config = await configService.getChatConfig();
      systemDescriptionService.setApiUrl(config.chatApiUrl);

      // Use folder slug as contextId if available (consistent with chat session context)
      const contextId = channel?.folder?.slug || channelId!;

      const accessToken = await getAuthToken();
      const response = await systemDescriptionService.getSystemDescription(contextId, accessToken);

      setHasCustomSystemDescription(response.hasCustomSystemDescription || false);
    } catch (error) {
      logger.error('Failed to check system description:', error);
      // Don't set error state, this is just for the indicator
    }
  };

  // Update user state when initialUser prop changes
  useEffect(() => {
    if (initialUser && !user) {
      logger.debug('Initial user provided, updating state');
      setUser(initialUser);
    }
  }, [initialUser, user]);

  // Fetch user profile if not available
  useEffect(() => {
    if (!user && !initialUser) {
      logger.debug('User not available, fetching user profile');
      fetchUserProfile()
        .then(userData => {
          setUser(userData);
          logger.debug('User profile fetched successfully');
        })
        .catch(error => {
          logger.error('Failed to fetch user profile:', error);
        });
    }
  }, [user, initialUser, authenticatedFetch]); // Include authenticatedFetch since fetchUserProfile uses it

  // Check system description when channel loads (depends on channel for folder slug)
  useEffect(() => {
    if (channelId && channel) {
      checkSystemDescription();
    }
  }, [channelId, channel]);

  // Reset state when channelId changes
  useEffect(() => {
    logger.debug(`Channel changed to: ${channelId}`);
    
    // Reset all state when channel changes
    setMessages([]);
    setChatSession(null);
    setError(null);
    setLoadingChat(true);
    setIsTyping(false);
    
    // Clear persisted message tracking for the new channel
    persistedMessagesRef.current.clear();
    
    // No cleanup needed for this effect
  }, [channelId]);
  
  // Initialize chat session
  useEffect(() => {
    const initializeChat = async () => {
      try {
        logger.debug('Initializing chat session');
        setLoading(true);
        
        // Verify we have a valid channelId
        if (!channelId) {
          throw new Error('Cannot initialize chat: Missing channelId parameter');
        }
        
        // Wait for user to be loaded
        if (!user) {
          logger.debug('User not loaded yet, skipping chat initialization');
          return;
        }
        
        // Wait for connection to be established first
        if (connectionStatus !== 'connected') {
          logger.debug('Waiting for SignalR connection to be established before initializing chat...');
          // We'll continue when the connectionStatus changes to 'connected'
          return;
        }
        
        // Initialize chat session
        const session = await initializeChatSession();
        
        // Log the full session for debugging
        logger.debug('Chat session response:', session);
        
        // Verify we have a valid session with an ID
        if (session && session.id && typeof session.id === 'string' && session.id.trim() !== '') {
          logger.debug(`Valid chat session obtained with ID: ${session.id}`);
          
          // Store the session in state
          setChatSession(session);
          
          // Join chat group using the context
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
    
    // Leave chat group on unmount
    return () => {
      const sessionToLeave = currentSessionRef.current;
      if (sessionToLeave?.id) {
        logger.debug(`Leaving chat group on unmount: ${sessionToLeave.id}`);
        leaveGroup(sessionToLeave.id).catch(err => {
          logger.error('Error leaving chat group:', err);
        });
      }
      
      // Clear all state on unmount
      setMessages([]);
      setChatSession(null);
      setError(null);
      setIsTyping(false);
      setLoadingChat(false);
      
      // Clear persisted message tracking
      persistedMessagesRef.current.clear();
    };
  }, [channelId, connectionStatus, user, joinGroup, leaveGroup, initializeChatSession]); // Re-run when connectionStatus or user changes
  
  // Auto-scroll reference
  const messagesEndRef = useRef<HTMLDivElement>(null);
  
  // Ref to store persistence timeouts for streaming messages
  const persistenceTimeoutsRef = useRef<Record<string, NodeJS.Timeout>>({});
  
  // Ref to track which messages have already been persisted to prevent duplicates
  const persistedMessagesRef = useRef<Set<string>>(new Set());

  // Note: capturedTokenUsageRef is now provided by useTokenTracking hook

  // Function to scroll to the bottom of the chat
  const scrollToBottom = useCallback(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);
  
  // Auto-scroll when messages change
  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);
  
  // Subscribe to SignalR events when chat session is available
  useEffect(() => {
    if (!chatSession || !chatSession.id) {
      logger.debug('No chat session available, skipping event subscriptions');
      return;
    }
    
    logger.debug(`Setting up SignalR subscriptions for chat ${chatSession.id}`);
    
    // Helper function to handle ReceiveMessage events
    const handleReceiveMessage = (data: [string, string, any]) => {
      const [chatId, senderId, message] = data;
      
      logger.debug('Received message from SignalR:', { chatId, senderId, message });
      
      // Only process messages for our current chat session
      if (chatId !== currentSessionRef.current?.id) {
        logger.debug(`Ignoring message for different chat session (received: ${chatId}, current: ${currentSessionRef.current?.id})`);
        return;
      }
      
      // Validate and add message to our local state
      if (message && message.content) {
        const timestamp = new Date();
        const newMessage: Message = {
          id: message.id || `msg-${Date.now()}`,
          content: message.content,
          sender: 'assistant' as const,
          timestamp: timestamp
        };
        
        logger.debug('Adding new assistant message to state:', newMessage);
        
        setMessages(prev => {
          const updated = [...prev, newMessage];
          return updated.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
        });
        
        // Store assistant message in persistence
        // Don't save here - let ReceiveMessageUpdate handle persistence after streaming is complete
        logger.debug('Received complete message via ReceiveMessage event - persistence will be handled by ReceiveMessageUpdate');
        
        setIsTyping(false);
        setError(null);
        setTimeout(scrollToBottom, 100);
      } else {
        logger.debug('Received message with no content, ignoring');
      }
    };
    
    // Subscribe to message events
    const unsubscribeMessage = subscribe<[string, string, any]>('ReceiveMessage', handleReceiveMessage);
    
    // Helper function to handle ReceiveMessageUpdate events
    const handleReceiveMessageUpdate = (message: SignalRMessageUpdate) => {
      // VERBOSE DEBUG: Log the raw message structure for token usage debugging
      logger.debug('=== SIGNALR ReceiveMessageUpdate RAW ===');
      logger.debug('Raw message:', message);
      logger.debug('Message type:', typeof message);
      logger.debug('Message keys:', message ? Object.keys(message) : 'null');
      logger.debug('Has tokenUsage direct:', !!message?.tokenUsage);
      logger.debug('Has variables array:', !!message?.variables);

      // Capture tokenUsage immediately when we see it AND report it right away
      // (tokenUsage often arrives in a final update AFTER the streaming timeout fires)
      if (message?.id && message?.tokenUsage) {
        logger.debug('CAPTURING tokenUsage for message: ' + message.id, message.tokenUsage);
        capturedTokenUsageRef.current[message.id] = message.tokenUsage;

        // Report immediately since tokenUsage indicates the response is complete
        handleReportTokenUsageImmediately(message.id, message.chatId, message.tokenUsage);
      } else if (message?.id && message?.variables && Array.isArray(message.variables)) {
        const tokenVar = message.variables.find((v: ChatVariable) => v.key === 'tokenUsage');
        if (tokenVar) {
          logger.debug('CAPTURING tokenUsage from variables for message: ' + message.id, tokenVar.value);
          try {
            const parsedTokenUsage = typeof tokenVar.value === 'string'
              ? JSON.parse(tokenVar.value)
              : tokenVar.value;
            capturedTokenUsageRef.current[message.id] = parsedTokenUsage;

            // Report immediately
            handleReportTokenUsageImmediately(message.id, message.chatId, parsedTokenUsage);
          } catch (e) {
            logger.error('Failed to parse tokenUsage from variables:', e);
          }
        }
      }

      logger.debug('=== END SIGNALR DEBUG ===');

      // Only process messages for our current chat session
      if (message.chatId !== currentSessionRef.current?.id) {
        logger.debug(`Ignoring message update for different chat session (received: ${message.chatId}, current: ${currentSessionRef.current?.id})`);
        return;
      }

      // Update existing message or add new one if it doesn't exist
      if (message && message.content && message.id) {
        setMessages(prev => {
          const existingIndex = prev.findIndex(msg => msg.id === message.id);
          
          if (existingIndex >= 0) {
            // Update existing message
            const updated = [...prev];
            updated[existingIndex] = {
              ...updated[existingIndex],
              content: message.content,
              timestamp: new Date()
            };
            logger.debug('Updated existing message:', updated[existingIndex]);
            return updated.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
          } else {
            // Add new message
            const newMessage: Message = {
              id: message.id,
              content: message.content,
              sender: 'assistant' as const,
              timestamp: new Date()
            };
            logger.debug('Adding new message from update:', newMessage);
            const updated = [...prev, newMessage];
            return updated.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
          }
        });
        
        // Only save to persistence when streaming is complete
        // We detect completion by waiting for a pause in updates
        const messageId = message.id;
        
        // Use a ref to store timeouts to avoid global window pollution
        if (!persistenceTimeoutsRef.current) {
          persistenceTimeoutsRef.current = {};
        }
        
        // Clear any existing timeout for this message
        if (persistenceTimeoutsRef.current[messageId]) {
          clearTimeout(persistenceTimeoutsRef.current[messageId]);
        }
        
        // Set a timeout to save the message after streaming appears to be complete
        persistenceTimeoutsRef.current[messageId] = setTimeout(async () => {
          // Check if this message has already been persisted
          if (persistedMessagesRef.current.has(messageId)) {
            logger.debug(`Message ${messageId} already persisted, skipping duplicate save`);
            delete persistenceTimeoutsRef.current[messageId];
            return;
          }

          logger.debug('Saving complete assistant message to persistence after streaming ended');

          try {
            await clientChatService.storeAssistantMessage(
              message.chatId,
              message.content,
              message.id,
              user?.id,
              { signalR: true, update: true, streamingComplete: true },
              authenticatedFetch,
              channelId
            );

            // Mark this message as persisted
            persistedMessagesRef.current.add(messageId);
            logger.debug(`Marked message ${messageId} as persisted`);

            // Check if token usage was already reported immediately when captured
            if (capturedTokenUsageRef.current[messageId + '_reported']) {
              logger.debug('Token usage already reported for message:', messageId);
              delete capturedTokenUsageRef.current[messageId];
              delete capturedTokenUsageRef.current[messageId + '_reported'];
            } else {
              // Extract and report token usage from the CAPTURED tokenUsage (not the mutated message)
              logger.debug('=== EXTRACTING TOKEN USAGE (timeout fallback) ===');
              logger.debug('Message ID:', messageId);
              logger.debug('Captured tokenUsage ref contents:', capturedTokenUsageRef.current);

              // Use captured tokenUsage from ref (captured when message first arrived with tokenUsage)
              const capturedTokenUsage = capturedTokenUsageRef.current[messageId];
              logger.debug('Captured tokenUsage for this message:', capturedTokenUsage);

              let tokenUsage = null;
              // Check if it's actual token usage data (not a boolean flag)
              if (capturedTokenUsage && typeof capturedTokenUsage !== 'boolean') {
                // Process the captured tokenUsage
                tokenUsage = extractTokenUsage({ tokenUsage: capturedTokenUsage });
                logger.debug('Extracted from captured tokenUsage:', tokenUsage);
              } else if (!capturedTokenUsage) {
                // Fallback to trying to extract from message (might work if not mutated)
                logger.debug('No captured tokenUsage, trying message object');
                tokenUsage = extractTokenUsage(message);
              }

              logger.debug('Final tokenUsage result:', tokenUsage);
              if (tokenUsage) {
                logger.debug('Token usage found, reporting to backend');
                // Get the persistent session ID for reporting
                const persistentSessionId = currentSessionRef.current?.persistentSessionId || message.chatId;
                logger.debug('Reporting to persistentSessionId:', persistentSessionId);
                await reportTokenUsage(message.id, persistentSessionId, tokenUsage);

                // Clean up the captured tokenUsage
                delete capturedTokenUsageRef.current[messageId];
              } else {
                logger.debug('No token usage data available - extraction returned null');
              }
              logger.debug('=== END EXTRACTING TOKEN USAGE ===');
            }

          } catch (error) {
            logger.error('Failed to persist assistant message update:', error);
          }

          // Clean up timeout
          delete persistenceTimeoutsRef.current[messageId];
        }, 1500); // Wait 1.5 seconds after last update to ensure streaming is complete
        
        setIsTyping(false);
        setError(null);
        setTimeout(scrollToBottom, 100);
      }
    };
    
    // Subscribe to message updates (streaming bot responses)
    const unsubscribeMessageUpdate = subscribe<any>('ReceiveMessageUpdate', handleReceiveMessageUpdate);

    // Helper function to handle ReceiveBotResponseStatus events
    const handleReceiveBotResponseStatus = (data: [string, string]) => {
      const [chatId, status] = data;
      
      logger.debug('Received bot status:', { chatId, status });
      
      // Only process status updates for our current chat session
      if (chatId !== currentSessionRef.current?.id) {
        logger.debug(`Ignoring status for different chat session (received: ${chatId}, current: ${currentSessionRef.current?.id})`);
        return;
      }
      
      // Update typing indicator based on status
      const isGenerating = status === 'generating';
      logger.debug(`Setting typing indicator to: ${isGenerating}`);
      setIsTyping(isGenerating);
      
      // Scroll to bottom to show typing indicator
      if (isGenerating) {
        setTimeout(scrollToBottom, 100);
      }
    };
    
    // Subscribe to bot status events
    const unsubscribeStatus = subscribe<[string, string]>('ReceiveBotResponseStatus', handleReceiveBotResponseStatus);
    
    // Cleanup subscriptions on unmount or when chat session changes
    return () => {
      logger.debug('Cleaning up SignalR subscriptions and persistence timeouts');
      unsubscribeMessage();
      unsubscribeMessageUpdate();
      unsubscribeStatus();
      
      // Clear any pending persistence timeouts
      Object.values(persistenceTimeoutsRef.current).forEach(timeout => {
        clearTimeout(timeout);
      });
      persistenceTimeoutsRef.current = {};
      
      // Clear persisted message tracking for the new session
      persistedMessagesRef.current.clear();
    };
  }, [chatSession, subscribe, scrollToBottom]); // Re-subscribe when chat session changes

  // Function to handle user logout
  const handleLogout = async (): Promise<void> => {
    await handleLogoutUtil(authenticatedFetch);
  };

  // Note: reportTokenUsage, extractTokenUsage, and estimateTokenConsumption
  // are provided by useTokenTracking hook

  // Wrapper for reportTokenUsageImmediately that handles session lookup
  const handleReportTokenUsageImmediately = async (
    messageId: string,
    chatId: string,
    rawTokenUsage: Record<string, number>
  ): Promise<void> => {
    logger.debug('=== IMMEDIATE TOKEN USAGE REPORTING ===');
    logger.debug('Message ID:', messageId);
    logger.debug('Chat ID:', chatId);
    logger.debug('Raw tokenUsage:', rawTokenUsage);

    try {
      const tokenUsage = extractTokenUsage({ tokenUsage: rawTokenUsage });
      logger.debug('Processed tokenUsage:', tokenUsage);

      if (tokenUsage) {
        // Get the persistent session ID for reporting
        const persistentSessionId = currentSessionRef.current?.persistentSessionId || chatId;
        logger.debug('Reporting to persistentSessionId:', persistentSessionId);

        await reportTokenUsage(messageId, persistentSessionId, tokenUsage);
        logger.debug('Token usage reported successfully');

        // Mark as already reported so the timeout doesn't report again
        capturedTokenUsageRef.current[messageId + '_reported'] = true;
      } else {
        logger.debug('Failed to process tokenUsage into expected format');
      }
    } catch (error) {
      logger.error('Error in immediate token usage reporting:', error);
    }
    logger.debug('=== END IMMEDIATE TOKEN USAGE REPORTING ===');
  };

  // Update token estimate when input changes
  useEffect(() => {
    if (inputValue.trim()) {
      setEstimatedTokens(estimateTokenConsumption(inputValue));
    } else {
      setEstimatedTokens(0);
    }
  }, [inputValue, estimateTokenConsumption, setEstimatedTokens]);

  // Function to send a message using the HTTP API
  const handleSendMessage = async () => {
    // Log state for debugging
    logger.debug('handleSendMessage called with state:', {
      inputValue: inputValue,
      chatSessionExists: !!chatSession,
      connectionStatus,
      loading,
      loadingChat,
      isTyping
    });
    
    // Pre-condition checks
    if (!inputValue.trim()) {
      logger.debug('Cannot send empty message');
      return;
    }
    
    if (!chatSession) {
      logger.error('Cannot send message: No active chat session');
      setError('No active chat session. Please refresh the page.');
      return;
    }

    if (connectionStatus !== 'connected') {
      logger.error('Cannot send message: Not connected to SignalR');
      setError('Not connected to chat service. Please wait or refresh the page.');
      return;
    }
    
    if (isTyping) {
      logger.debug('Cannot send message: Already processing a message');
      return;
    }
    
    try {
      // Save the message content before any processing
      const messageContent = inputValue;
      const estimatedTokensForMessage = estimateTokenConsumption(messageContent);
      
      // Clear any previous token errors
      setTokenError(null);
      
      // Process message through billing system first
      logger.debug('Processing token consumption for message');
      const billingResponse = await authenticatedFetch('/api/billing/process-chat-message', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          message: messageContent,
          chatSessionId: chatSession.persistentSessionId || chatSession.id,
          estimatedTokens: estimatedTokensForMessage
        }),
      });
      
      if (!billingResponse.ok) {
        const billingError = await billingResponse.json();
        
        if (billingResponse.status === 402) {
          // Insufficient tokens - show payment modal
          setTokenError(billingError.message || 'Insufficient tokens to send message');
          setPaymentModalOpen(true);
          return;
        } else {
          throw new Error(billingError.message || 'Failed to process token consumption');
        }
      }
      
      const billingData = await billingResponse.json();
      logger.debug('Token consumption processed successfully:', billingData);

      // Store the estimated tokens for reconciliation when actual usage arrives via SignalR
      lastEstimatedTokensRef.current = estimatedTokensForMessage;

      // Create message object with a temporary ID
      const messageId = Math.random().toString(36).substring(2, 9);
      const userMessage: Message = {
        id: messageId,
        content: messageContent,
        sender: 'user',
        timestamp: new Date()
      };
      
      // Add to UI immediately (optimistic update)
      setMessages(prev => [...prev, userMessage]);
      setInputValue(''); // Clear input right away
      setEstimatedTokens(0); // Reset estimate
      
      // Show typing indicator while waiting for response
      setIsTyping(true);
      
      // Get auth token
      logger.debug('Getting auth token for sending message');
      const accessToken = await getAuthToken();
      
      // Send message via HTTP API
      logger.debug(`Sending message to chat session ${chatSession.id}`);
      
      // Log user information for debugging
      logger.debug('User information for chat message:', {
        userId: user?.id,
        userName: user?.name,
        hasUser: !!user
      });
      
      await clientChatService.sendChatMessage(
        chatSession.id,
        messageContent, // Use saved content
        channelId!, // Use channel ID as context
        accessToken,
        'message', // Default message type
        user?.id, // Pass user ID if available
        user?.name, // Pass user name if available
        authenticatedFetch, // Pass authenticated fetch for API calls
        channel?.folder?.slug // Pass folder slug for consistent Qdrant collection naming
      );
      
      logger.debug('Message sent successfully via HTTP API', messageId);
      
      // Note: We don't need to handle the bot response here
      // The bot's response will come through the SignalR connection
      // The typing indicator will be cleared when the bot response comes through
      
    } catch (error: unknown) {
      logger.error('Error sending message:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Parse the error to detect model-related issues
      const parsedError = parseModelError(errorMessage);

      // Provide more specific error messages based on the error
      if (parsedError.isModelError) {
        // Model configuration error - show specific message with link to settings
        setError(parsedError.userMessage);
        // Don't auto-clear model errors as user needs to take action
      } else if (errorMessage.includes('Failed to fetch')) {
        setError('Network error sending message. Please check your connection and try again.');
        setTimeout(() => setError(null), 5000);
      } else if (errorMessage.includes('401')) {
        setError('Authentication error sending message. Please refresh the page and try again.');
        setTimeout(() => setError(null), 5000);
      } else if (errorMessage.includes('Insufficient tokens')) {
        setTokenError(errorMessage);
        setPaymentModalOpen(true);
        setTimeout(() => setTokenError(null), 5000);
      } else if (errorMessage.includes('500')) {
        // Generic 500 error - might be model-related if we can't parse it
        setError('An error occurred with the AI service. If this persists, please check your model configuration in User API Keys settings.');
        setTimeout(() => setError(null), 10000);
      } else {
        setError(`Failed to send message: ${errorMessage || 'Unknown error'}`);
        setTimeout(() => setError(null), 5000);
      }

      // Clear typing indicator if there was an error
      setIsTyping(false);
    }
  };

  // Handle input enter key
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      logger.debug('Enter key pressed (without shift) - triggering message send');
      handleSendMessage();
    }
  };

  // For debugging purposes - development only
  const [forceEnableInput, setForceEnableInput] = useState(false);
  
  // Debug: Log state variables that affect input disabled state
  useEffect(() => {
    logger.debug('Chat component state:', {
      connectionStatus,
      loading,
      loadingChat,
      isTyping,
      chatSessionExists: !!chatSession,
      inputValueLength: inputValue.length,
      forceEnableInput
    });
  }, [connectionStatus, loading, loadingChat, isTyping, chatSession, inputValue, forceEnableInput]);
  
  // Add a key handler to toggle force enable for testing (Ctrl+Alt+D)
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && e.key === 'd') {
        setForceEnableInput(prev => !prev);
        logger.debug('Force enable input toggled:', !forceEnableInput);
      }
    };
    
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [forceEnableInput]);
  
  return (
    <SidebarLayout
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <div className="flex items-center">
              <img src="/llmexpert-logo.svg" alt="llmexpert.io" className="h-8 w-8 mr-2" />
              <span className="text-lg font-bold">llmexpert.io</span>
            </div>
          </SidebarHeader>

          <SidebarBody>
            <SidebarSection>
              <SidebarItem href="/dashboard">
                <HomeIcon />
                <SidebarLabel>Dashboard</SidebarLabel>
              </SidebarItem>
              <SidebarItem current href="/channels">
                <VideoCameraIcon />
                <SidebarLabel>Channels</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/widgets">
                <CodeBracketIcon />
                <SidebarLabel>Widgets</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/settings/billing">
                <TicketIcon />
                <SidebarLabel>Billing</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="/settings">
                <Cog6ToothIcon />
                <SidebarLabel>Settings</SidebarLabel>
              </SidebarItem>
            </SidebarSection>

            <SidebarSpacer />

            <SidebarSection>
              <SidebarItem href="#">
                <QuestionMarkCircleIcon />
                <SidebarLabel>Support</SidebarLabel>
              </SidebarItem>
              <SidebarItem href="#">
                <SparklesIcon />
                <SidebarLabel>Changelog</SidebarLabel>
              </SidebarItem>
            </SidebarSection>
          </SidebarBody>

          <SidebarFooter className="max-lg:hidden">
            <Dropdown>
              <DropdownButton as={SidebarItem}>
                <span className="flex min-w-0 items-center gap-3">
                  <Avatar 
                    src={user?.picture}
                    className="size-6"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm/5 font-medium text-zinc-950 dark:text-white">{user?.name}</span>
                    <span className="block truncate text-xs/5 font-normal text-zinc-500 dark:text-zinc-400">
                      {user?.email}
                    </span>
                  </span>
                </span>
                <ChevronUpIcon />
              </DropdownButton>
              <AccountDropdownMenu anchor="top start" onLogout={handleLogout} />
            </Dropdown>
          </SidebarFooter>
        </Sidebar>
      }
      navbar={
        <Navbar>
          <NavbarSection>
            <div className="flex items-center">
              <Link to={`/channels/${channelId}`} className="mr-2">
                <Button color="zinc">
                  <ChevronLeftIcon className="w-4 h-4 mr-1" />
                  Back to Channel
                </Button>
              </Link>
              <div className="flex items-center space-x-2">
                <Heading level={1} className="text-lg font-medium">Channel Chat</Heading>
                {hasCustomSystemDescription && (
                  <Badge color="blue" className="text-xs">
                    Custom AI
                  </Badge>
                )}
              </div>
            </div>
          </NavbarSection>
          <NavbarSpacer />
          <NavbarSection>
            <TokenBalance 
              className="mr-4"
              onAddTokensClick={() => setPaymentModalOpen(true)}
              showAddButton={true}
            />
            <Dropdown>
              <DropdownButton as={NavbarItem}>
                <Avatar 
                  src={user?.picture}
                  className="size-6" 
                />
              </DropdownButton>
              <AccountDropdownMenu anchor="bottom end" userName={user?.name} onLogout={handleLogout} />
            </Dropdown>
          </NavbarSection>
        </Navbar>
      }
    >
      {/* Chat Interface */}
      <div className="flex flex-col h-[calc(100vh-10rem)]">
        {/* Chat Messages */}
        <div className="flex-1 overflow-y-auto mb-4 p-4 border rounded-lg bg-gray-50 dark:bg-zinc-800">
          {loading || loadingChat ? (
            <div className="flex justify-center items-center h-full">
              <div className="animate-pulse text-gray-500">Loading chat history...</div>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex justify-center items-center h-full">
              <div className="text-gray-500">No messages yet. Start a conversation!</div>
            </div>
          ) : (
            <>
              {/* Debug logging */}
              {(() => {
                console.log('[CHAT RENDER] Rendering messages:', messages.length, 'messages');
                console.log('[CHAT RENDER] Message order:', messages.map(m => ({ id: m.id, sender: m.sender })));
                return null;
              })()}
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
                          // Custom renderers for better styling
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
                    <div className={`text-xs mt-1 ${
                      message.sender === 'user'
                        ? 'text-blue-100'
                        : 'text-gray-500 dark:text-gray-400'
                    }`}>
                      {message.timestamp instanceof Date && !isNaN(message.timestamp.getTime()) 
                        ? message.timestamp.toLocaleTimeString()
                        : 'Invalid Date'
                      }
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
              
              {/* Invisible element for scrolling to bottom */}
              <div ref={messagesEndRef} />
            </>
          )}
        </div>

        {/* Message Input */}
        <div className="flex flex-col">
          {/* Connection status message - now using the context's connectionStatus */}
          <div className={`mb-2 text-sm text-center ${
            connectionStatus === 'connected'
              ? 'text-green-500'
              : connectionStatus === 'connecting' || connectionStatus === 'reconnecting' 
                ? 'text-yellow-500' 
                : 'text-red-500'
          }`}>
            Status: {connectionStatus} | 
            {loading ? ' Loading: yes |' : ' Loading: no |'}
            {loadingChat ? ' LoadingChat: yes |' : ' LoadingChat: no |'}
            {isTyping ? ' Typing: yes |' : ' Typing: no |'}
            {chatSession ? ' ChatSession: yes' : ' ChatSession: no'}
          </div>
          
          {/* Error message */}
          {error && (
            <div className={`mb-2 p-3 rounded-lg text-center ${
              error.toLowerCase().includes('model') || error.toLowerCase().includes('api keys')
                ? 'bg-amber-50 border border-amber-200'
                : 'bg-red-50 border border-red-200'
            }`}>
              <div className={`text-sm ${
                error.toLowerCase().includes('model') || error.toLowerCase().includes('api keys')
                  ? 'text-amber-700'
                  : 'text-red-700'
              }`}>
                {error}
              </div>
              {(error.toLowerCase().includes('model') || error.toLowerCase().includes('api keys')) && (
                <Link
                  to="/user-api-keys"
                  className="inline-block mt-2 text-sm text-blue-600 hover:text-blue-800 underline"
                >
                  Go to User API Keys Settings
                </Link>
              )}
              <button
                onClick={() => setError(null)}
                className={`ml-4 text-sm ${
                  error.toLowerCase().includes('model') || error.toLowerCase().includes('api keys')
                    ? 'text-amber-500 hover:text-amber-700'
                    : 'text-red-500 hover:text-red-700'
                }`}
              >
                Dismiss
              </button>
            </div>
          )}
          
          {/* Token error message */}
          {tokenError && (
            <div className="mb-2 p-3 bg-red-50 border border-red-200 rounded-lg text-center">
              <div className="text-red-700 font-medium mb-2">{tokenError}</div>
              <button
                onClick={() => setPaymentModalOpen(true)}
                className="text-red-600 hover:text-red-800 underline text-sm"
              >
                Add tokens to continue
              </button>
            </div>
          )}
          
          {/* Token estimate display */}
          {estimatedTokens > 0 && (
            <div className="mb-2 text-xs text-center text-gray-500 dark:text-gray-400">
              Estimated tokens: ~{estimatedTokens.toLocaleString()}
            </div>
          )}
          
          <div className="flex items-center">
            <textarea
              className="flex-1 p-3 border rounded-l-lg focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-zinc-800 dark:border-zinc-700 dark:text-white"
              placeholder={
                connectionStatus !== 'connected' && !forceEnableInput
                  ? 'Connecting to chat service...' 
                  : 'Ask a question about this channel...'
              }
              value={inputValue}
              onChange={(e) => {
                logger.debug('Input onChange triggered', { 
                  newValue: e.target.value,
                  disabled: !forceEnableInput && (connectionStatus !== 'connected' || loading || loadingChat || isTyping)
                });
                setInputValue(e.target.value);
              }}
              onKeyDown={(e) => {
                logger.debug('Input onKeyDown triggered', { key: e.key });
                handleKeyDown(e);
              }}
              rows={1}
              style={{ resize: 'none' }}
              disabled={!forceEnableInput && (connectionStatus !== 'connected' || loading || loadingChat || isTyping)}
            />
            <Button 
              color="blue" 
              className="rounded-l-none"
              onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                e.preventDefault();
                logger.debug('Send button clicked', {
                  inputValue,
                  forceEnabled: forceEnableInput,
                  disabled: !forceEnableInput && (
                    !inputValue.trim() || 
                    connectionStatus !== 'connected' || 
                    loading || 
                    loadingChat || 
                    isTyping ||
                    !chatSession
                  )
                });
                
                // Either forced enabled or all conditions met
                if (forceEnableInput || (
                    inputValue.trim() && 
                    connectionStatus === 'connected' && 
                    !loading && 
                    !loadingChat && 
                    !isTyping && 
                    chatSession
                  )) {
                  handleSendMessage();
                } else {
                  logger.debug('Send button clicked but conditions not met to send message');
                }
              }}
              disabled={
                !forceEnableInput && (
                  !inputValue.trim() || 
                  connectionStatus !== 'connected' || 
                  loading || 
                  loadingChat || 
                  isTyping ||
                  !chatSession
                )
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
      
      {/* Payment Modal */}
      <PaymentModal
        isOpen={paymentModalOpen}
        onClose={() => {
          setPaymentModalOpen(false);
          setTokenError(null);
        }}
        onSuccess={() => {
          setPaymentModalOpen(false);
          setTokenError(null);
          // Refresh token balance will happen automatically via the TokenBalance component
        }}
        suggestedTokens={Math.max(50000, estimatedTokens * 10)} // Suggest enough tokens for multiple messages
      />
    </SidebarLayout>
  );
};

export default ChannelChat;