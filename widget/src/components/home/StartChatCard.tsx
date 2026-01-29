import React from 'react';

export interface StartChatCardProps {
  onStartChat: () => void;
  subtitle?: string;
}

const ChatIcon: React.FC = () => (
  <svg
    data-testid="chat-icon"
    className="rag-start-chat-card__icon"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const ArrowIcon: React.FC = () => (
  <svg
    data-testid="arrow-icon"
    className="rag-start-chat-card__arrow"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M9 18l6-6-6-6"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const StartChatCard = React.forwardRef<HTMLButtonElement, StartChatCardProps>(({
  onStartChat,
  subtitle,
}, ref) => {
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onStartChat();
    }
  };

  return (
    <button
      ref={ref}
      type="button"
      className="rag-start-chat-card"
      onClick={onStartChat}
      onKeyDown={handleKeyDown}
      aria-label="Start new chat conversation"
    >
      <ChatIcon />
      <div className="rag-start-chat-card__content">
        <div className="rag-start-chat-card__title">Start new chat</div>
        {subtitle && (
          <div className="rag-start-chat-card__subtitle">{subtitle}</div>
        )}
      </div>
      <ArrowIcon />
    </button>
  );
});

// Display name for debugging
StartChatCard.displayName = 'StartChatCard';
