import type { WidgetError } from './types';

/**
 * What a visitor sees when a message can't be answered (Issue #34 D6). The owner's balance or
 * daily cap is never the visitor's business: every failure reads as one polite line, except a
 * rate limit (429), which keeps the server's "Please slow down" so the visitor knows to wait.
 */
export const ASSISTANT_UNAVAILABLE_TEXT = 'This assistant is unavailable right now.';
export const RATE_LIMITED_TEXT = 'Rate limit exceeded. Please slow down.';

export function visitorErrorMessage(error: Pick<WidgetError, 'status' | 'message'>): string {
  if (error.status === 429) {
    return error.message && /slow down/i.test(error.message) ? error.message : RATE_LIMITED_TEXT;
  }
  return ASSISTANT_UNAVAILABLE_TEXT;
}
