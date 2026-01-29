import React, { useState, useRef, useEffect } from 'react';
import type { ChatWindowProps, Message } from '../types';

const CloseIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
    <path
      fill="currentColor"
      d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"
    />
  </svg>
);

const SendIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
  </svg>
);

const LoadingDots: React.FC = () => (
  <div className="rag-chat-loading">
    <div className="rag-chat-loading-dot" />
    <div className="rag-chat-loading-dot" />
    <div className="rag-chat-loading-dot" />
  </div>
);

interface MessageBubbleProps {
  message: Message;
}

const MessageBubble: React.FC<MessageBubbleProps> = ({ message }) => (
  <div className={`rag-chat-message ${message.role}`}>
    {message.isStreaming && !message.content ? (
      <LoadingDots />
    ) : (
      <p className="rag-chat-message-content">{message.content}</p>
    )}
    {message.sources && message.sources.length > 0 && (
      <div className="rag-chat-message-sources">
        <div className="rag-chat-message-sources-title">Sources:</div>
        {message.sources.map((source, index) => (
          <div key={index} className="rag-chat-message-source">
            {source.title}
          </div>
        ))}
      </div>
    )}
  </div>
);

export const ChatWindow: React.FC<ChatWindowProps> = ({
  isOpen,
  onClose,
  config,
  messages,
  isLoading,
  onSendMessage
}) => {
  const [inputValue, setInputValue] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Scroll to bottom when new messages arrive
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Focus input when window opens
  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (inputValue.trim() && !isLoading) {
      onSendMessage(inputValue.trim());
      setInputValue('');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  if (!isOpen) return null;

  const position = config?.position || 'bottom-right';
  const primaryColor = config?.primaryColor || '#007bff';

  return (
    <div
      className={`rag-chat-window ${position}`}
      style={{ '--rag-primary-color': primaryColor } as React.CSSProperties}
    >
      <div className="rag-chat-header" style={{ backgroundColor: primaryColor }}>
        <h3 className="rag-chat-header-title">{config?.name || 'Chat'}</h3>
        <button
          className="rag-chat-header-close"
          onClick={onClose}
          aria-label="Close chat"
          type="button"
        >
          <CloseIcon />
        </button>
      </div>

      <div className="rag-chat-messages">
        {messages.length === 0 && (config?.uspText || config?.greeting) && (
          <div className="rag-chat-greeting">
            {config?.uspText && (
              <p className="rag-chat-usp-text">{config.uspText}</p>
            )}
            {config?.greeting && (
              <p className="rag-chat-greeting-text">{config.greeting}</p>
            )}
          </div>
        )}

        {messages.map(message => (
          <MessageBubble key={message.id} message={message} />
        ))}

        <div ref={messagesEndRef} />
      </div>

      <form className="rag-chat-input-container" onSubmit={handleSubmit}>
        <textarea
          ref={inputRef}
          className="rag-chat-input"
          value={inputValue}
          onChange={e => setInputValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={config?.placeholder || 'Type a message...'}
          rows={1}
          maxLength={config?.allowedMessageLength || 2000}
          disabled={isLoading}
        />
        <button
          type="submit"
          className="rag-chat-send-button"
          disabled={!inputValue.trim() || isLoading}
          style={{ backgroundColor: primaryColor }}
          aria-label="Send message"
        >
          <SendIcon />
        </button>
      </form>

      {config?.showPoweredBy && (
        <div className="rag-chat-powered-by">
          Powered by <a href="https://rag-widget.com" target="_blank" rel="noopener noreferrer">RAG Widget</a>
        </div>
      )}
    </div>
  );
};

export default ChatWindow;
