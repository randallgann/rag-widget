import React from 'react';
import type { Bookmark } from '../../types';

export interface BookmarksRowProps {
  bookmarks: Bookmark[];
}

export const BookmarksRow: React.FC<BookmarksRowProps> = ({ bookmarks }) => {
  if (bookmarks.length === 0) {
    return null;
  }

  return (
    <div className="rag-bookmarks-section">
      <div className="rag-bookmarks-section__title">Bookmarks</div>
      <div className="rag-bookmarks-row">
        {bookmarks.map((bookmark) => (
          <a
            key={bookmark.id}
            href={bookmark.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rag-bookmark"
            aria-label={`Open ${bookmark.label}`}
          >
            <span className="rag-bookmark__icon">{bookmark.icon}</span>
            <span className="rag-bookmark__label">{bookmark.label}</span>
          </a>
        ))}
      </div>
    </div>
  );
};
