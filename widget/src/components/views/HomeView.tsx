import React, { useEffect, useRef } from 'react';
import type { WidgetConfig } from '../../types';
import { HeaderSection } from '../home/HeaderSection';
import { StartChatCard } from '../home/StartChatCard';
import { TicketCategoryList } from '../home/TicketCategoryList';
import { BookmarksRow } from '../home/BookmarksRow';

export interface HomeViewProps {
  config: WidgetConfig;
  onStartChat: () => void;
  onTicketCategoryClick?: (categoryId: string) => void;
  autoFocus?: boolean;
}

export const HomeView: React.FC<HomeViewProps> = ({
  config,
  onStartChat,
  onTicketCategoryClick,
  autoFocus = false,
}) => {
  const homeConfig = config.homeView;
  const startChatRef = useRef<HTMLButtonElement>(null);

  // Auto-focus first interactive element when autoFocus is enabled
  useEffect(() => {
    if (autoFocus && startChatRef.current) {
      startChatRef.current.focus();
    }
  }, [autoFocus]);

  // Don't render if home view is not enabled or missing
  if (!homeConfig?.enabled) {
    return null;
  }

  // Use homeView greeting, fallback to widget greeting
  const greeting = homeConfig.greeting || config.greeting;

  const handleTicketCategoryClick = (categoryId: string) => {
    if (onTicketCategoryClick) {
      onTicketCategoryClick(categoryId);
    } else {
      // Default behavior: log "Coming soon" message
      console.log('Ticket category clicked (Coming soon):', categoryId);
    }
  };

  return (
    <div className="rag-home-view" role="region" aria-label="Help Center Home">
      <HeaderSection
        greeting={greeting}
        logoUrl={homeConfig.logoUrl}
      />

      {homeConfig.showStartChat && (
        <StartChatCard
          ref={startChatRef}
          onStartChat={onStartChat}
          subtitle="How can we help you?"
        />
      )}

      {homeConfig.ticketCategories && homeConfig.ticketCategories.length > 0 && (
        <TicketCategoryList
          categories={homeConfig.ticketCategories}
          onCategoryClick={handleTicketCategoryClick}
        />
      )}

      {homeConfig.bookmarks && homeConfig.bookmarks.length > 0 && (
        <BookmarksRow bookmarks={homeConfig.bookmarks} />
      )}

      {config.showPoweredBy && (
        <div className="rag-home-footer">
          Powered by <a href="https://rag-widget.com" target="_blank" rel="noopener noreferrer">RAG Widget</a>
        </div>
      )}
    </div>
  );
};
