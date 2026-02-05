export interface TicketCategory {
  id: string;
  label: string;
  enabled: boolean;
}

export interface Bookmark {
  id: string;
  label: string;
  url: string;
}

export interface HomeViewConfig {
  enabled: boolean;
  greeting: string;
  logoUrl?: string;
  showStartChat: boolean;
  ticketCategories: TicketCategory[];
  bookmarks: Bookmark[];
}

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
  homeView?: HomeViewConfig;
}

export interface InitOptions {
  widgetId: string;
  apiKey: string;
  apiBaseUrl?: string;
  position?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  primaryColor?: string;
  greeting?: string;
  placeholder?: string;
  showPoweredBy?: boolean;
  onError?: (error: WidgetError) => void;
  onReady?: () => void;
  onOpen?: () => void;
  onClose?: () => void;
  onMessageSent?: (message: string) => void;
  onMessageReceived?: (message: string) => void;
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
  title: string;
  url?: string;
  content?: string;
}

export interface ChatSession {
  sessionId: string;
  chatId?: string;
  expiresAt: string;
}

export interface WidgetError {
  code: string;
  message: string;
  status?: number;
  details?: unknown;
}

export interface ApiResponse<T> {
  status: 'success' | 'error';
  data?: T;
  message?: string;
}
