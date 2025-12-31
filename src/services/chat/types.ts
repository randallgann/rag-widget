/**
 * Represents a chat session with the AI assistant
 */
export interface ChatSession {
  id: string;
  title: string;
  createdOn: string;
  systemDescription?: string;
  memoryBalance?: number;
  enabledPlugins?: string[];
  contextId?: string;
  persistentSessionId?: string; // Database session ID for billing
}

/**
 * Represents a single message in a chat session
 */
export interface ChatMessage {
  id: string;
  chatId: string;
  role: 'user' | 'bot' | 'system';
  content: string;
  createdOn: string;
  timestamp?: string;
}

/**
 * API chat message format (may include authorRole from chat-copilot API)
 */
export interface ApiChatMessage extends ChatMessage {
  authorRole?: number; // 0 = user, 1 = bot/assistant
}

/**
 * Variable in a chat message (used by chat-copilot)
 */
export interface ChatVariable {
  key: string;
  value: string;
}

/**
 * SignalR message received from ReceiveMessageUpdate event
 */
export interface SignalRMessageUpdate {
  id: string;
  chatId: string;
  content: string;
  authorRole?: number;
  tokenUsage?: Record<string, number>;
  variables?: ChatVariable[];
  model?: string;
}

/**
 * Input parameters for sending a chat message
 */
export interface ChatMessageRequest {
  input: string;
  contextId?: string;
  variables?: { key: string, value: string }[];
  messageType?: string;
}

/**
 * Response from sending a chat message
 */
export interface ChatMessageResponse {
  value: string;
  variables?: { key: string, value: string }[];
}

/**
 * Status of the SignalR connection to the chat service
 */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';

/**
 * Parameters for creating a new chat session
 */
export interface CreateChatSessionRequest {
  title: string;
  contextId?: string;
}

/**
 * Response from creating a chat session
 */
export interface CreateChatSessionResponse {
  chatSession: ChatSession;
  initialBotMessage?: ChatMessage;
}