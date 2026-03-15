import React, { useState, useEffect, useRef } from 'react';
import { useChatWidget } from '../hooks/useChatWidget';
import { useViewNavigation } from '../hooks/useViewNavigation';
import { useSwipeDismiss } from '../hooks/useSwipeDismiss';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useTheme } from '../hooks/useTheme';
import { ChatBubble } from './ChatBubble';
import { ChatWindow } from './ChatWindow';
import { HomeView } from './views/HomeView';
import { CharacterCounter } from './CharacterCounter';
import { renderMarkdown, sanitizeText } from '../utils/sanitize';
import { warnIfSecretKey } from '../utils/detectSecretKey';
import { generateGradientEnd, generateAssistantBubbleColor } from '../utils/colorUtils';
import type { ChatWidgetProps, WidgetView } from '../types';
import '../styles/widget.css';

export const ChatWidget: React.FC<ChatWidgetProps> = ({
  apiKey,
  widgetId,
  apiBaseUrl = '',
  position,
  primaryColor,
  greeting,
  placeholder,
  showPoweredBy,
  theme,
  onError,
  onMessageSent,
  onMessageReceived
}) => {
  const resolvedTheme = useTheme(theme);
  const [isOpen, setIsOpen] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const prefersReducedMotion = useRef(
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );

  // Warn once on mount if the API key looks like a secret key
  useEffect(() => {
    warnIfSecretKey(apiKey);
  }, []);

  // Determine the API base URL
  const baseUrl = apiBaseUrl || (typeof window !== 'undefined' ? window.location.origin : '');

  const {
    messages,
    isLoading,
    config,
    error,
    sendMessage,
    retry
  } = useChatWidget({
    apiKey,
    widgetId,
    apiBaseUrl: baseUrl,
    onError,
    onMessageSent,
    onMessageReceived
  });

  // Merge props with fetched config (props take precedence)
  const mergedConfig = config ? {
    ...config,
    position: position || config.position,
    primaryColor: primaryColor || config.primaryColor,
    greeting: greeting || config.greeting,
    placeholder: placeholder || config.placeholder,
    showPoweredBy: showPoweredBy !== undefined ? showPoweredBy : config.showPoweredBy
  } : null;

  // Determine initial view based on home view configuration
  const homeViewEnabled = mergedConfig?.homeView?.enabled ?? false;
  const initialView: WidgetView = homeViewEnabled ? 'home' : 'chat';

  const {
    currentView,
    canGoBack,
    navigateToChat,
    navigateToHome,
  } = useViewNavigation(initialView);

  const headerRef = React.useRef<HTMLDivElement>(null);
  const chatWindowRef = React.useRef<HTMLDivElement>(null);
  const launcherRef = React.useRef<HTMLButtonElement>(null);

  // Track last completed assistant message for aria-live announcements
  const [lastCompletedMessage, setLastCompletedMessage] = React.useState<string>('');
  const prevMessagesRef = React.useRef(messages);

  // Detect when a streaming assistant message completes
  React.useEffect(() => {
    if (messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (
      last.role === 'assistant' &&
      !last.isStreaming &&
      last.content &&
      last.content !== lastCompletedMessage
    ) {
      setLastCompletedMessage(last.content);
    }
    prevMessagesRef.current = messages;
  }, [messages]);

  // Update view when config loads - fixes race condition where config isn't
  // available on first render but homeView.enabled is true
  useEffect(() => {
    if (mergedConfig?.homeView?.enabled && currentView === 'chat') {
      navigateToHome();
    }
  }, [mergedConfig?.homeView?.enabled]);

  const handleToggle = () => {
    setIsOpen(prev => !prev);
  };

  const handleClose = () => {
    if (prefersReducedMotion.current) {
      setIsOpen(false);
      setTimeout(() => launcherRef.current?.focus(), 0);
      return;
    }
    setIsClosing(true);
    setTimeout(() => {
      setIsClosing(false);
      setIsOpen(false);
      launcherRef.current?.focus();
    }, 200); // match rag-window-close duration
  };

  const handleEscapeClose = React.useCallback(() => {
    if (prefersReducedMotion.current) {
      setIsOpen(false);
      launcherRef.current?.focus();
      return;
    }
    setIsClosing(true);
    setTimeout(() => {
      setIsClosing(false);
      setIsOpen(false);
      launcherRef.current?.focus();
    }, 200);
  }, []);

  useFocusTrap(chatWindowRef, isOpen, handleEscapeClose);
  useSwipeDismiss(headerRef, handleClose);

  const handleStartChat = () => {
    navigateToChat();
  };

  const handleBack = () => {
    navigateToHome();
  };

  const effectivePrimaryColor = mergedConfig?.primaryColor || primaryColor || '#007bff';
  const effectivePosition = mergedConfig?.position || position || 'bottom-right';

  // Show error state in the window if there's an error
  if (error && isOpen) {
    return (
      <div className="rag-chat-widget" data-theme={resolvedTheme} style={{ '--rag-primary-color': effectivePrimaryColor, ...(resolvedTheme === 'dark' ? { colorScheme: 'dark' } : {}) } as React.CSSProperties}>
        <ChatBubble
          ref={launcherRef}
          isOpen={isOpen}
          onClick={handleToggle}
          primaryColor={effectivePrimaryColor}
          position={effectivePosition}
        />
        <div className={`rag-chat-window ${effectivePosition}`} role="dialog" aria-modal="true" aria-label="Chat">
          <div className="rag-chat-header">
            <h3 className="rag-chat-header-title">Chat</h3>
            <button
              className="rag-chat-header-close"
              onClick={handleClose}
              type="button"
              aria-label="Close chat"
            >
              <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path
                  fill="currentColor"
                  d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"
                />
              </svg>
            </button>
          </div>
          <div className="rag-chat-error">
            <p className="rag-chat-error-message">
              {error.message || 'Unable to connect. Please try again.'}
            </p>
            <button className="rag-chat-error-retry" onClick={retry} type="button">
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Determine which view to render
  const shouldShowHomeView = currentView === 'home' && homeViewEnabled && mergedConfig;
  const shouldShowChatView = currentView === 'chat' || !homeViewEnabled;

  return (
    <div
      className="rag-chat-widget"
      data-theme={resolvedTheme}
      style={{
        '--rag-primary-color': effectivePrimaryColor,
        '--rag-header-gradient-end': generateGradientEnd(effectivePrimaryColor),
        '--rag-assistant-bubble-color': generateAssistantBubbleColor(effectivePrimaryColor),
        ...(resolvedTheme === 'dark' ? { colorScheme: 'dark' } : {}),
      } as React.CSSProperties}
    >
      <ChatBubble
        ref={launcherRef}
        isOpen={isOpen}
        onClick={handleToggle}
        primaryColor={effectivePrimaryColor}
        position={effectivePosition}
      />
      {(isOpen || isClosing) && mergedConfig && (
        <div
          ref={chatWindowRef}
          className={`rag-chat-window ${effectivePosition}${isClosing ? ' rag-closing' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={mergedConfig.name || 'Chat'}
          tabIndex={-1}
        >
          {/* Header */}
          <div ref={headerRef} className="rag-chat-header">
            <div className="rag-chat-header-left">
              {canGoBack && (
                <button
                  className="rag-chat-header-back"
                  onClick={handleBack}
                  type="button"
                  aria-label="Back to home"
                >
                  <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                    <path
                      fill="currentColor"
                      d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"
                    />
                  </svg>
                </button>
              )}
              <h3 className="rag-chat-header-title">{mergedConfig.name || 'Chat'}</h3>
            </div>
            <button
              className="rag-chat-header-close"
              onClick={handleClose}
              aria-label="Close chat"
              type="button"
            >
              <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path
                  fill="currentColor"
                  d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"
                />
              </svg>
            </button>
          </div>

          {/* View Container */}
          <div className="rag-view-container">
            {shouldShowHomeView && (
              <HomeView
                config={mergedConfig}
                onStartChat={handleStartChat}
              />
            )}
            {shouldShowChatView && (
              <ChatWindowContent
                config={mergedConfig}
                messages={messages}
                isLoading={isLoading}
                onSendMessage={sendMessage}
              />
            )}
          </div>

          {/* Screen reader announcement for typing status */}
          <div
            aria-live="assertive"
            aria-atomic="true"
            className="rag-sr-only"
            role="status"
          >
            {isLoading ? 'Assistant is typing' : ''}
          </div>

          {/* Screen reader announcements for completed messages */}
          <div
            aria-live="polite"
            aria-atomic="false"
            className="rag-sr-only"
            role="log"
          >
            {lastCompletedMessage && <span>{lastCompletedMessage}</span>}
          </div>
        </div>
      )}
    </div>
  );
};

// Individual message bubble with sanitized rendering
interface MessageBubbleProps {
  message: ReturnType<typeof useChatWidget>['messages'][number];
  isNew?: boolean;
  animationDelay?: number;
}

const MessageBubble: React.FC<MessageBubbleProps> = ({ message, isNew, animationDelay }) => {
  const assistantHtml = React.useMemo(
    () => message.role === 'assistant' && message.content ? renderMarkdown(message.content) : '',
    [message.content, message.role]
  );

  const className = `rag-chat-message ${message.role}${isNew ? ' rag-message-new' : ''}`;
  const style = isNew && animationDelay ? { animationDelay: `${animationDelay}ms` } : undefined;

  return (
    <div className={className} style={style}>
      {message.isStreaming && !message.content ? (
        <div className="rag-chat-loading" aria-hidden="true">
          <div className="rag-chat-loading-dot" />
          <div className="rag-chat-loading-dot" />
          <div className="rag-chat-loading-dot" />
        </div>
      ) : message.role === 'assistant' ? (
        <div
          className="rag-chat-message-content rag-markdown"
          dangerouslySetInnerHTML={{ __html: assistantHtml }}
        />
      ) : (
        <p className="rag-chat-message-content">{message.content}</p>
      )}
      {message.sources && message.sources.length > 0 && (
        <div className="rag-chat-message-sources">
          <div className="rag-chat-message-sources-title">Sources:</div>
          <div role="list">
            {message.sources.map((source, index) => (
              <div key={index} className="rag-chat-message-source" role="listitem">
                {sanitizeText(source.title)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// Extracted chat window content (without header)
interface ChatWindowContentProps {
  config: NonNullable<ReturnType<typeof useChatWidget>['config']>;
  messages: ReturnType<typeof useChatWidget>['messages'];
  isLoading: boolean;
  onSendMessage: (message: string) => Promise<void>;
}

const ChatWindowContent: React.FC<ChatWindowContentProps> = ({
  config,
  messages,
  isLoading,
  onSendMessage,
}) => {
  const [inputValue, setInputValue] = React.useState('');
  const messagesEndRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const maxLength = config.allowedMessageLength || 2000;
  const prevMessageCountRef = React.useRef(0);
  const initialLoadRef = React.useRef(true);

  // Track message count for animation (skip animation on initial load / session restore)
  React.useEffect(() => {
    if (initialLoadRef.current && messages.length > 0) {
      // Session restore or initial load -- don't animate existing messages
      prevMessageCountRef.current = messages.length;
      initialLoadRef.current = false;
    }
  }, [messages]);

  // After render, update the previous count so only truly new messages animate
  React.useEffect(() => {
    // Use a microtask to ensure this runs after the render cycle
    const id = requestAnimationFrame(() => {
      prevMessageCountRef.current = messages.length;
    });
    return () => cancelAnimationFrame(id);
  }, [messages.length]);

  // Scroll to bottom when new messages arrive
  React.useEffect(() => {
    if (messagesEndRef.current && typeof messagesEndRef.current.scrollIntoView === 'function') {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (inputValue.trim() && inputValue.trim().length <= maxLength && !isLoading) {
      onSendMessage(inputValue.trim());
      setInputValue('');
    }
  };

  // Prevent iOS auto-zoom on input focus by temporarily setting viewport maximum-scale
  const handleInputFocus = () => {
    const viewport = document.querySelector('meta[name="viewport"]');
    if (viewport) {
      const content = viewport.getAttribute('content') || '';
      if (!content.includes('maximum-scale')) {
        viewport.setAttribute('content', content + ', maximum-scale=1');
      }
    }
  };

  const handleInputBlur = () => {
    const viewport = document.querySelector('meta[name="viewport"]');
    if (viewport) {
      const content = viewport.getAttribute('content') || '';
      viewport.setAttribute('content', content.replace(/, maximum-scale=1/g, ''));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  return (
    <div className="rag-chat-content-wrapper">
      <div className="rag-chat-messages">
        {messages.length === 0 && (config.uspText || config.greeting) && (
          <div className="rag-chat-greeting">
            {config.uspText && (
              <p className="rag-chat-usp-text">{sanitizeText(config.uspText)}</p>
            )}
            {config.greeting && (
              <p className="rag-chat-greeting-text">{sanitizeText(config.greeting)}</p>
            )}
          </div>
        )}

        {messages.map((message, index) => {
          const isNew = index >= prevMessageCountRef.current;
          const staggerDelay = isNew ? (index - prevMessageCountRef.current) * 50 : 0;
          return (
            <MessageBubble
              key={message.id}
              message={message}
              isNew={isNew}
              animationDelay={staggerDelay}
            />
          );
        })}

        <div ref={messagesEndRef} />
      </div>

      <form className="rag-chat-input-container" onSubmit={handleSubmit}>
        <div className="rag-chat-input-wrapper">
          <textarea
            ref={inputRef}
            className="rag-chat-input"
            value={inputValue}
            onChange={e => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            placeholder={config.placeholder || 'Type a message...'}
            rows={1}
            maxLength={maxLength}
            disabled={isLoading}
          />
          <CharacterCounter current={inputValue.length} max={maxLength} />
        </div>
        <button
          type="submit"
          className="rag-chat-send-button"
          disabled={!inputValue.trim() || inputValue.length > maxLength || isLoading}
          aria-label="Send message"
        >
          <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
          </svg>
        </button>
      </form>

      {config.showPoweredBy && (
        <div className="rag-chat-powered-by">
          Powered by <a href="https://llmexpert.io" target="_blank" rel="noopener noreferrer">LLMExpert</a>
        </div>
      )}
    </div>
  );
};

export default ChatWidget;
