import React, { createContext, useContext, useMemo } from 'react';
import type { ChatWidgetProps, WidgetConfig, Message, WidgetView } from '../types';
import { useChatWidget } from '../hooks/useChatWidget';
import { useViewNavigation } from '../hooks/useViewNavigation';

interface ChatWidgetContextValue {
  // Chat state
  messages: Message[];
  isLoading: boolean;
  isConnected: boolean;
  config: WidgetConfig | null;
  error: Error | null;
  sendMessage: (content: string) => Promise<void>;
  clearMessages: () => void;
  retry: () => void;
  // View navigation
  currentView: WidgetView;
  previousView: WidgetView | null;
  canGoBack: boolean;
  navigateToChat: () => void;
  navigateToHome: () => void;
  goBack: () => void;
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

  // Determine initial view based on config
  // If homeView is enabled, start with home; otherwise start with chat
  const homeViewEnabled = chatWidget.config?.homeView?.enabled ?? false;
  const initialView: WidgetView = homeViewEnabled ? 'home' : 'chat';

  const viewNavigation = useViewNavigation(initialView);

  const value = useMemo(() => ({
    // Chat state
    messages: chatWidget.messages,
    isLoading: chatWidget.isLoading,
    isConnected: chatWidget.isConnected,
    config: chatWidget.config,
    error: chatWidget.error,
    sendMessage: chatWidget.sendMessage,
    clearMessages: chatWidget.clearMessages,
    retry: chatWidget.retry,
    // View navigation
    currentView: viewNavigation.currentView,
    previousView: viewNavigation.previousView,
    canGoBack: viewNavigation.canGoBack,
    navigateToChat: viewNavigation.navigateToChat,
    navigateToHome: viewNavigation.navigateToHome,
    goBack: viewNavigation.goBack,
  }), [chatWidget, viewNavigation]);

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
