import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ChatWidget } from './ChatWidget';

// Mock the useChatWidget hook
const mockSendMessage = vi.fn();
const mockClearMessages = vi.fn();
const mockRetry = vi.fn();

vi.mock('../hooks/useChatWidget', () => ({
  useChatWidget: vi.fn(() => ({
    messages: [],
    isLoading: false,
    isConnected: true,
    config: {
      widgetId: 'test-widget',
      name: 'Test Widget',
      greeting: 'Hello!',
      placeholder: 'Type a message...',
      primaryColor: '#007bff',
      position: 'bottom-right',
      showPoweredBy: true,
      channelName: 'test-channel',
      allowedMessageLength: 2000,
      maxMessagesPerSession: 100,
      homeView: {
        enabled: true,
        greeting: 'Need help?',
        showStartChat: true,
        ticketCategories: [
          { id: 'tech', label: 'Technical Issue', icon: 'wrench', enabled: true },
        ],
        bookmarks: [
          { id: 'docs', label: 'Docs', icon: 'book', url: 'https://docs.example.com' },
        ],
      },
    },
    error: null,
    sendMessage: mockSendMessage,
    clearMessages: mockClearMessages,
    retry: mockRetry,
  })),
}));

describe('ChatWidget with Home View', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should render the chat bubble', () => {
    render(<ChatWidget apiKey="test-key" widgetId="test-widget" />);

    expect(screen.getByRole('button', { name: /open chat/i })).toBeInTheDocument();
  });

  it('should open widget when bubble is clicked', () => {
    render(<ChatWidget apiKey="test-key" widgetId="test-widget" />);

    const bubble = screen.getByRole('button', { name: /open chat/i });
    fireEvent.click(bubble);

    // Should show the home view greeting
    expect(screen.getByText('Need help?')).toBeInTheDocument();
  });

  it('should show home view when widget opens (if home view enabled)', () => {
    render(<ChatWidget apiKey="test-key" widgetId="test-widget" />);

    const bubble = screen.getByRole('button', { name: /open chat/i });
    fireEvent.click(bubble);

    // Should show home view elements
    expect(screen.getByText('Need help?')).toBeInTheDocument();
    expect(screen.getByText('Start new chat')).toBeInTheDocument();
    expect(screen.getByText('Technical Issue')).toBeInTheDocument();
    expect(screen.getByText('Docs')).toBeInTheDocument();
  });

  it('should navigate to chat view when start chat is clicked', () => {
    render(<ChatWidget apiKey="test-key" widgetId="test-widget" />);

    // Open widget
    const bubble = screen.getByRole('button', { name: /open chat/i });
    fireEvent.click(bubble);

    // Click start chat
    fireEvent.click(screen.getByText('Start new chat'));

    // Should show chat view elements
    expect(screen.getByPlaceholderText('Type a message...')).toBeInTheDocument();
  });

  it('should show back button in chat view header', () => {
    render(<ChatWidget apiKey="test-key" widgetId="test-widget" />);

    // Open widget
    const bubble = screen.getByRole('button', { name: /open chat/i });
    fireEvent.click(bubble);

    // Click start chat
    fireEvent.click(screen.getByText('Start new chat'));

    // Should show back button
    expect(screen.getByRole('button', { name: /back/i })).toBeInTheDocument();
  });

  it('should navigate back to home view when back button is clicked', () => {
    render(<ChatWidget apiKey="test-key" widgetId="test-widget" />);

    // Open widget
    const bubble = screen.getByRole('button', { name: /open chat/i });
    fireEvent.click(bubble);

    // Click start chat
    fireEvent.click(screen.getByText('Start new chat'));

    // Click back
    fireEvent.click(screen.getByRole('button', { name: /back/i }));

    // Should show home view again
    expect(screen.getByText('Need help?')).toBeInTheDocument();
  });

  it('should close widget when close button is clicked', () => {
    vi.useFakeTimers();
    render(<ChatWidget apiKey="test-key" widgetId="test-widget" />);

    // Open widget
    const bubble = screen.getByRole('button', { name: /open chat/i });
    fireEvent.click(bubble);

    // Find all close buttons and click the one in the header (not the bubble)
    const closeButtons = screen.getAllByRole('button', { name: /close chat/i });
    const headerCloseButton = closeButtons.find(btn => btn.classList.contains('rag-chat-header-close'));
    expect(headerCloseButton).toBeDefined();
    fireEvent.click(headerCloseButton!);

    // Advance past the 200ms close animation delay
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // Home view should not be visible
    expect(screen.queryByText('Need help?')).not.toBeInTheDocument();

    vi.useRealTimers();
  });
});
