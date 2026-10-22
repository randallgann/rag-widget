/**
 * What a visitor sees when a message can't be answered (Issue #34 D6). The owner's balance or
 * daily cap is never the visitor's business: every failure reads as one polite line, except a
 * rate limit (429), which keeps the server's "Please slow down" so the visitor knows to wait.
 * Mirrors widget-vanilla/src/errors.ts.
 */
export const ASSISTANT_UNAVAILABLE_TEXT = 'This assistant is unavailable right now.';
export const RATE_LIMITED_TEXT = 'Rate limit exceeded. Please slow down.';

export function visitorErrorMessage(status: number | undefined, serverMessage?: string | null): string {
  if (status === 429) {
    return serverMessage && /slow down/i.test(serverMessage) ? serverMessage : RATE_LIMITED_TEXT;
  }
  return ASSISTANT_UNAVAILABLE_TEXT;
}

/** Whether a message is one of the lines above (safe to show a visitor as is). */
export function isVisitorMessage(message: string): boolean {
  return message === ASSISTANT_UNAVAILABLE_TEXT || /slow down/i.test(message);
}
