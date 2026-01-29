export interface WidgetConfig {
  widgetId: string;
  name: string;
  greeting: string;
  uspText?: string | null;
  placeholder: string;
  primaryColor: string;
  position: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  showPoweredBy: boolean;
  systemPrompt?: string;
  channelName: string;
  allowedMessageLength: number;
  maxMessagesPerSession: number;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  sources?: Source[];
  isStreaming?: boolean;
}

export interface Source {
  documentId: string;
  title: string;
  relevanceScore: number;
  snippet?: string;
}

export interface ChatSession {
  sessionId: string;
  expiresAt: Date;
}

export interface UsageInfo {
  promptTokens?: number;
  completionTokens?: number;
}

export interface ChatWidgetProps {
  apiKey: string;
  widgetId: string;
  apiBaseUrl?: string;
  position?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  primaryColor?: string;
  greeting?: string;
  placeholder?: string;
  showPoweredBy?: boolean;
  onError?: (error: Error) => void;
  onMessageSent?: (message: string) => void;
  onMessageReceived?: (message: Message) => void;
}

export interface ChatBubbleProps {
  isOpen: boolean;
  onClick: () => void;
  primaryColor?: string;
  position?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  unreadCount?: number;
}

export interface ChatWindowProps {
  isOpen: boolean;
  onClose: () => void;
  config: WidgetConfig;
  messages: Message[];
  isLoading: boolean;
  onSendMessage: (message: string) => void;
}

export interface ApiResponse<T> {
  status: 'success' | 'error';
  data?: T;
  message?: string;
}
