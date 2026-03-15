import React, { useState } from 'react';
import type { ChatBubbleProps } from '../types';

const ChatIcon: React.FC = () => (
  <svg
    className="rag-chat-bubble-icon"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12z" />
    <path d="M7 9h10v2H7zm0-3h10v2H7z" />
  </svg>
);

const CloseIcon: React.FC = () => (
  <svg
    className="rag-chat-bubble-icon"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
  </svg>
);

export const ChatBubble = React.forwardRef<HTMLButtonElement, ChatBubbleProps>(
  ({ isOpen, onClick, primaryColor = '#007bff', position = 'bottom-right', unreadCount = 0 }, ref) => {
    const [shouldPulse, setShouldPulse] = useState(true);

    const pulseClass = shouldPulse && !isOpen ? ' rag-pulse' : '';

    return (
      <button
        ref={ref}
        className={`rag-chat-bubble ${position}${pulseClass}`}
        onClick={onClick}
        aria-label={isOpen ? 'Close chat' : 'Open chat'}
        type="button"
        onAnimationEnd={() => setShouldPulse(false)}
      >
        {isOpen ? <CloseIcon /> : <ChatIcon />}
        {!isOpen && unreadCount > 0 && (
          <span className="rag-chat-bubble-badge">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>
    );
  }
);
ChatBubble.displayName = 'ChatBubble';

export default ChatBubble;
