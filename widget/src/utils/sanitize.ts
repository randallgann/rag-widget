import DOMPurify from 'dompurify';
import { marked } from 'marked';

// Configure marked for synchronous parsing with chat-friendly settings
marked.setOptions({
  async: false,
  breaks: true,    // Convert \n to <br> (chat-friendly)
  gfm: true,       // GitHub Flavored Markdown
});

// Whitelist only the tags needed for markdown output
const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'em', 'b', 'i',
  'a', 'code', 'pre',
  'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote',
  'span', 'div',
];

const ALLOWED_ATTR = ['href', 'target', 'rel', 'class'];

// Ensure all links open in new tab with security attributes
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/**
 * Sanitize HTML string with DOMPurify using a strict whitelist.
 * Only allows markdown-relevant tags and safe attributes.
 */
export function sanitizeHtml(dirty: string): string {
  return DOMPurify.sanitize(dirty, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
  });
}

/**
 * Parse markdown to HTML via marked, then sanitize with DOMPurify.
 * Used for assistant message rendering.
 */
export function renderMarkdown(raw: string): string {
  const html = marked.parse(raw) as string;
  return sanitizeHtml(html);
}

/**
 * Strip all HTML tags from a string. Used for config strings
 * and source titles where no HTML should be rendered.
 */
export function sanitizeText(dirty: string): string {
  return DOMPurify.sanitize(dirty, { ALLOWED_TAGS: [] });
}
