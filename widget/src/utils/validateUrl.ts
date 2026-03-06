const ALLOWED_SCHEMES = ['http:', 'https:', 'mailto:'];

/**
 * Validate that a URL uses an allowed scheme (http, https, mailto).
 * Returns false for javascript:, data:, and other potentially dangerous schemes.
 * Uses the URL constructor for robust parsing.
 */
export function isAllowedUrl(url: string): boolean {
  try {
    const parsed = new URL(url, 'https://placeholder.com');
    return ALLOWED_SCHEMES.includes(parsed.protocol);
  } catch {
    return false;
  }
}
