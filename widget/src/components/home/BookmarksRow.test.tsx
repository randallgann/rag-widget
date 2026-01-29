import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BookmarksRow } from './BookmarksRow';
import type { Bookmark } from '../../types';

const mockBookmarks: Bookmark[] = [
  { id: 'docs', label: 'Docs', icon: 'book', url: 'https://docs.example.com' },
  { id: 'status', label: 'Status', icon: 'activity', url: 'https://status.example.com' },
  { id: 'discord', label: 'Discord', icon: 'message-circle', url: 'https://discord.gg/example' },
];

describe('BookmarksRow', () => {
  it('should render section title', () => {
    render(<BookmarksRow bookmarks={mockBookmarks} />);

    expect(screen.getByText('Bookmarks')).toBeInTheDocument();
  });

  it('should render all bookmarks', () => {
    render(<BookmarksRow bookmarks={mockBookmarks} />);

    expect(screen.getByText('Docs')).toBeInTheDocument();
    expect(screen.getByText('Status')).toBeInTheDocument();
    expect(screen.getByText('Discord')).toBeInTheDocument();
  });

  it('should render bookmarks as links with correct href', () => {
    render(<BookmarksRow bookmarks={mockBookmarks} />);

    const docsLink = screen.getByText('Docs').closest('a');
    expect(docsLink).toHaveAttribute('href', 'https://docs.example.com');

    const statusLink = screen.getByText('Status').closest('a');
    expect(statusLink).toHaveAttribute('href', 'https://status.example.com');
  });

  it('should open links in new tab with security attributes', () => {
    render(<BookmarksRow bookmarks={mockBookmarks} />);

    const link = screen.getByText('Docs').closest('a');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('should render nothing when bookmarks array is empty', () => {
    const { container } = render(<BookmarksRow bookmarks={[]} />);

    expect(container.querySelector('.rag-bookmarks-section')).not.toBeInTheDocument();
  });

  it('should have correct CSS classes', () => {
    const { container } = render(<BookmarksRow bookmarks={mockBookmarks} />);

    expect(container.querySelector('.rag-bookmarks-section')).toBeInTheDocument();
    expect(container.querySelector('.rag-bookmarks-row')).toBeInTheDocument();
    expect(container.querySelector('.rag-bookmark')).toBeInTheDocument();
  });
});
