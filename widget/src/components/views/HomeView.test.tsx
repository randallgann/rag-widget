import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { HomeView } from './HomeView';
import type { HomeViewConfig, WidgetConfig } from '../../types';

const mockHomeViewConfig: HomeViewConfig = {
  enabled: true,
  greeting: 'Need help?',
  logoUrl: 'https://example.com/logo.png',
  showStartChat: true,
  ticketCategories: [
    { id: 'tech', label: 'Technical Issue', icon: 'wrench', enabled: true },
    { id: 'billing', label: 'Billing Issue', icon: 'credit-card', enabled: true },
  ],
  bookmarks: [
    { id: 'docs', label: 'Docs', icon: 'book', url: 'https://docs.example.com' },
  ],
};

const mockConfig: WidgetConfig = {
  widgetId: 'test-widget',
  name: 'Test Widget',
  greeting: 'Hello there!',
  placeholder: 'Type a message...',
  primaryColor: '#007bff',
  position: 'bottom-right',
  showPoweredBy: true,
  channelName: 'test-channel',
  allowedMessageLength: 2000,
  maxMessagesPerSession: 100,
  homeView: mockHomeViewConfig,
};

describe('HomeView', () => {
  it('should render greeting from homeView config', () => {
    render(<HomeView config={mockConfig} onStartChat={() => {}} />);

    expect(screen.getByText('Need help?')).toBeInTheDocument();
  });

  it('should render logo when logoUrl is provided', () => {
    render(<HomeView config={mockConfig} onStartChat={() => {}} />);

    const logo = screen.getByAltText('Logo');
    expect(logo).toHaveAttribute('src', 'https://example.com/logo.png');
  });

  it('should render start chat card when showStartChat is true', () => {
    render(<HomeView config={mockConfig} onStartChat={() => {}} />);

    expect(screen.getByText('Start new chat')).toBeInTheDocument();
  });

  it('should not render start chat card when showStartChat is false', () => {
    const configNoChat: WidgetConfig = {
      ...mockConfig,
      homeView: {
        ...mockHomeViewConfig,
        showStartChat: false,
      },
    };

    render(<HomeView config={configNoChat} onStartChat={() => {}} />);

    expect(screen.queryByText('Start new chat')).not.toBeInTheDocument();
  });

  it('should call onStartChat when start chat card is clicked', () => {
    const onStartChat = vi.fn();
    render(<HomeView config={mockConfig} onStartChat={onStartChat} />);

    fireEvent.click(screen.getByText('Start new chat'));

    expect(onStartChat).toHaveBeenCalled();
  });

  it('should render ticket categories when provided', () => {
    render(<HomeView config={mockConfig} onStartChat={() => {}} />);

    expect(screen.getByText('Technical Issue')).toBeInTheDocument();
    expect(screen.getByText('Billing Issue')).toBeInTheDocument();
  });

  it('should call onTicketCategoryClick when category is clicked', () => {
    const onTicketCategoryClick = vi.fn();
    render(
      <HomeView
        config={mockConfig}
        onStartChat={() => {}}
        onTicketCategoryClick={onTicketCategoryClick}
      />
    );

    fireEvent.click(screen.getByText('Technical Issue'));

    expect(onTicketCategoryClick).toHaveBeenCalledWith('tech');
  });

  it('should render bookmarks when provided', () => {
    render(<HomeView config={mockConfig} onStartChat={() => {}} />);

    expect(screen.getByText('Docs')).toBeInTheDocument();
    const docsLink = screen.getByText('Docs').closest('a');
    expect(docsLink).toHaveAttribute('href', 'https://docs.example.com');
  });

  it('should render powered by footer when showPoweredBy is true', () => {
    render(<HomeView config={mockConfig} onStartChat={() => {}} />);

    expect(screen.getByText(/Powered by/)).toBeInTheDocument();
  });

  it('should not render powered by footer when showPoweredBy is false', () => {
    const configNoPoweredBy: WidgetConfig = {
      ...mockConfig,
      showPoweredBy: false,
    };

    render(<HomeView config={configNoPoweredBy} onStartChat={() => {}} />);

    expect(screen.queryByText(/Powered by/)).not.toBeInTheDocument();
  });

  it('should return null when homeView is not enabled', () => {
    const configDisabled: WidgetConfig = {
      ...mockConfig,
      homeView: {
        ...mockHomeViewConfig,
        enabled: false,
      },
    };

    const { container } = render(
      <HomeView config={configDisabled} onStartChat={() => {}} />
    );

    expect(container.firstChild).toBeNull();
  });

  it('should return null when homeView config is missing', () => {
    const configNoHomeView: WidgetConfig = {
      ...mockConfig,
      homeView: undefined,
    };

    const { container } = render(
      <HomeView config={configNoHomeView} onStartChat={() => {}} />
    );

    expect(container.firstChild).toBeNull();
  });

  it('should fallback to widget greeting when homeView greeting is empty', () => {
    const configEmptyGreeting: WidgetConfig = {
      ...mockConfig,
      greeting: 'Fallback greeting',
      homeView: {
        ...mockHomeViewConfig,
        greeting: '',
      },
    };

    render(<HomeView config={configEmptyGreeting} onStartChat={() => {}} />);

    expect(screen.getByText('Fallback greeting')).toBeInTheDocument();
  });

  it('should have correct CSS class', () => {
    const { container } = render(
      <HomeView config={mockConfig} onStartChat={() => {}} />
    );

    expect(container.querySelector('.rag-home-view')).toBeInTheDocument();
  });
});
