import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import { ChatWidgetProvider, useChatWidgetContext } from './ChatWidgetProvider';

// Mock the useChatWidget hook
vi.mock('../hooks/useChatWidget', () => ({
  useChatWidget: () => ({
    messages: [],
    isLoading: false,
    isConnected: true,
    config: {
      widgetId: 'test-widget',
      name: 'Test',
      greeting: 'Hello',
      placeholder: 'Type...',
      primaryColor: '#007bff',
      position: 'bottom-right',
      showPoweredBy: true,
      channelName: 'test',
      allowedMessageLength: 2000,
      maxMessagesPerSession: 100,
      homeView: {
        enabled: true,
        greeting: 'Need help?',
        showStartChat: true,
        ticketCategories: [],
        bookmarks: [],
      },
    },
    error: null,
    sendMessage: vi.fn(),
    clearMessages: vi.fn(),
    retry: vi.fn(),
  }),
}));

// Test component that uses the context
const TestConsumer: React.FC = () => {
  const context = useChatWidgetContext();
  return (
    <div>
      <span data-testid="current-view">{context.currentView}</span>
      <span data-testid="can-go-back">{context.canGoBack ? 'yes' : 'no'}</span>
      <button onClick={context.navigateToChat} data-testid="go-to-chat">
        Go to Chat
      </button>
      <button onClick={context.navigateToHome} data-testid="go-to-home">
        Go to Home
      </button>
      <button onClick={context.goBack} data-testid="go-back">
        Go Back
      </button>
    </div>
  );
};

describe('ChatWidgetProvider - View Navigation', () => {
  const renderProvider = () => {
    return render(
      <ChatWidgetProvider
        apiKey="test-key"
        widgetId="test-widget"
        apiBaseUrl="http://localhost:3001"
      >
        <TestConsumer />
      </ChatWidgetProvider>
    );
  };

  describe('initial state', () => {
    it('should start with home view when homeView is enabled', () => {
      renderProvider();

      expect(screen.getByTestId('current-view')).toHaveTextContent('home');
    });

    it('should have canGoBack as false initially', () => {
      renderProvider();

      expect(screen.getByTestId('can-go-back')).toHaveTextContent('no');
    });
  });

  describe('navigation', () => {
    it('should navigate to chat view', async () => {
      renderProvider();

      fireEvent.click(screen.getByTestId('go-to-chat'));

      expect(screen.getByTestId('current-view')).toHaveTextContent('chat');
    });

    it('should set canGoBack to true when on chat view', async () => {
      renderProvider();

      fireEvent.click(screen.getByTestId('go-to-chat'));

      expect(screen.getByTestId('can-go-back')).toHaveTextContent('yes');
    });

    it('should navigate back to home view', async () => {
      renderProvider();

      fireEvent.click(screen.getByTestId('go-to-chat'));
      fireEvent.click(screen.getByTestId('go-to-home'));

      expect(screen.getByTestId('current-view')).toHaveTextContent('home');
    });

    it('should go back when goBack is called', async () => {
      renderProvider();

      fireEvent.click(screen.getByTestId('go-to-chat'));
      fireEvent.click(screen.getByTestId('go-back'));

      expect(screen.getByTestId('current-view')).toHaveTextContent('home');
    });
  });
});
