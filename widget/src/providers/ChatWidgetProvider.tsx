import React, { createContext, useContext, useMemo } from 'react';
import type { ChatWidgetProps, WidgetConfig, Message } from '../types';
import { useChatWidget } from '../hooks/useChatWidget';

interface ChatWidgetContextValue {
  messages: Message[];
  isLoading: boolean;
  isConnected: boolean;
  config: WidgetConfig | null;
  error: Error | null;
  sendMessage: (content: string) => Promise<void>;
  clearMessages: () => void;
  retry: () => void;
}

const ChatWidgetContext = createContext<ChatWidgetContextValue | null>(null);

export interface ChatWidgetProviderProps extends Omit<ChatWidgetProps, 'position' | 'primaryColor' | 'greeting' | 'placeholder' | 'showPoweredBy'> {
  children: React.ReactNode;
}

export const ChatWidgetProvider: React.FC<ChatWidgetProviderProps> = ({
  apiKey,
  widgetId,
  apiBaseUrl = '',
  onError,
  onMessageSent,
  onMessageReceived,
  children
}) => {
  const baseUrl = apiBaseUrl || (typeof window !== 'undefined' ? window.location.origin : '');

  const chatWidget = useChatWidget({
    apiKey,
    widgetId,
    apiBaseUrl: baseUrl,
    onError,
    onMessageSent,
    onMessageReceived
  });

  const value = useMemo(() => ({
    messages: chatWidget.messages,
    isLoading: chatWidget.isLoading,
    isConnected: chatWidget.isConnected,
    config: chatWidget.config,
    error: chatWidget.error,
    sendMessage: chatWidget.sendMessage,
    clearMessages: chatWidget.clearMessages,
    retry: chatWidget.retry
  }), [chatWidget]);

  return (
    <ChatWidgetContext.Provider value={value}>
      {children}
    </ChatWidgetContext.Provider>
  );
};

export const useChatWidgetContext = (): ChatWidgetContextValue => {
  const context = useContext(ChatWidgetContext);
  if (!context) {
    throw new Error('useChatWidgetContext must be used within a ChatWidgetProvider');
  }
  return context;
};

export default ChatWidgetProvider;
