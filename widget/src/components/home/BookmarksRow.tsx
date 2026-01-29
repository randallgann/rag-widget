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
    <nav className="rag-bookmarks-section" role="navigation" aria-label="Quick links">
      <div className="rag-bookmarks-section__title" id="bookmarks-title">Bookmarks</div>
      <div className="rag-bookmarks-row" aria-labelledby="bookmarks-title">
        {bookmarks.map((bookmark) => (
          <a
            key={bookmark.id}
            href={bookmark.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rag-bookmark"
            aria-label={`${bookmark.label} - opens in new tab`}
          >
            <span className="rag-bookmark__icon" aria-hidden="true">{bookmark.icon}</span>
            <span className="rag-bookmark__label">{bookmark.label}</span>
          </a>
        ))}
      </div>
    </nav>
  );
};
