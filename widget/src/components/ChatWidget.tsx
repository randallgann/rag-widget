import React, { useState } from 'react';
import { useChatWidget } from '../hooks/useChatWidget';
import { ChatBubble } from './ChatBubble';
import { ChatWindow } from './ChatWindow';
import type { ChatWidgetProps } from '../types';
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
  onError,
  onMessageSent,
  onMessageReceived
}) => {
  const [isOpen, setIsOpen] = useState(false);

  // Determine the API base URL
  const baseUrl = apiBaseUrl || (typeof window !== 'undefined' ? window.location.origin : '');

  const {
    messages,
    isLoading,
    isConnected,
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

  const handleToggle = () => {
    setIsOpen(prev => !prev);
  };

  const handleClose = () => {
    setIsOpen(false);
  };

  // Show error state in the window if there's an error
  if (error && isOpen) {
    return (
      <div className="rag-chat-widget">
        <ChatBubble
          isOpen={isOpen}
          onClick={handleToggle}
          primaryColor={primaryColor || '#007bff'}
          position={position || 'bottom-right'}
        />
        <div className={`rag-chat-window ${position || 'bottom-right'}`}>
          <div className="rag-chat-header" style={{ backgroundColor: primaryColor || '#007bff' }}>
            <h3 className="rag-chat-header-title">Chat</h3>
            <button className="rag-chat-header-close" onClick={handleClose} type="button">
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

  return (
    <div className="rag-chat-widget">
      <ChatBubble
        isOpen={isOpen}
        onClick={handleToggle}
        primaryColor={mergedConfig?.primaryColor || primaryColor || '#007bff'}
        position={mergedConfig?.position || position || 'bottom-right'}
      />
      {mergedConfig && (
        <ChatWindow
          isOpen={isOpen}
          onClose={handleClose}
          config={mergedConfig}
          messages={messages}
          isLoading={isLoading}
          onSendMessage={sendMessage}
        />
      )}
    </div>
  );
};

export default ChatWidget;
