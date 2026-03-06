import React from 'react';
import { isAllowedUrl } from '../../utils/validateUrl';
import { sanitizeText } from '../../utils/sanitize';
import type { Bookmark } from '../../types';

export interface BookmarksRowProps {
  bookmarks: Bookmark[];
}

export const BookmarksRow: React.FC<BookmarksRowProps> = ({ bookmarks }) => {
  const safeBookmarks = bookmarks.filter(b => isAllowedUrl(b.url));

  if (safeBookmarks.length === 0) {
    return null;
  }

  return (
    <nav className="rag-bookmarks-section" role="navigation" aria-label="Quick links">
      <div className="rag-bookmarks-section__title" id="bookmarks-title">Bookmarks</div>
      <div className="rag-bookmarks-row" aria-labelledby="bookmarks-title">
        {safeBookmarks.map((bookmark) => (
          <a
            key={bookmark.id}
            href={bookmark.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rag-bookmark"
            aria-label={`${sanitizeText(bookmark.label)} - opens in new tab`}
          >
            <span className="rag-bookmark__icon" aria-hidden="true">{bookmark.icon}</span>
            <span className="rag-bookmark__label">{sanitizeText(bookmark.label)}</span>
          </a>
        ))}
      </div>
    </nav>
  );
};
