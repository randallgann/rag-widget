import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { StartChatCard } from './StartChatCard';

describe('StartChatCard', () => {
  it('should render start chat title', () => {
    render(<StartChatCard onStartChat={() => {}} />);

    expect(screen.getByText('Start new chat')).toBeInTheDocument();
  });

  it('should render subtitle', () => {
    render(<StartChatCard onStartChat={() => {}} subtitle="How can we help you?" />);

    expect(screen.getByText('How can we help you?')).toBeInTheDocument();
  });

  it('should call onStartChat when clicked', () => {
    const onStartChat = vi.fn();
    render(<StartChatCard onStartChat={onStartChat} />);

    fireEvent.click(screen.getByRole('button'));

    expect(onStartChat).toHaveBeenCalledTimes(1);
  });

  it('should be accessible via keyboard', () => {
    const onStartChat = vi.fn();
    render(<StartChatCard onStartChat={onStartChat} />);

    const button = screen.getByRole('button');
    fireEvent.keyDown(button, { key: 'Enter' });

    expect(onStartChat).toHaveBeenCalled();
  });

  it('should have correct CSS class', () => {
    const { container } = render(<StartChatCard onStartChat={() => {}} />);

    expect(container.querySelector('.rag-start-chat-card')).toBeInTheDocument();
  });

  it('should render chat icon', () => {
    render(<StartChatCard onStartChat={() => {}} />);

    expect(screen.getByTestId('chat-icon')).toBeInTheDocument();
  });

  it('should render arrow icon', () => {
    render(<StartChatCard onStartChat={() => {}} />);

    expect(screen.getByTestId('arrow-icon')).toBeInTheDocument();
  });
});
