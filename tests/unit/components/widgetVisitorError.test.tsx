/**
 * Issue #34 D6 / P3-R7: what a visitor sees when the widget can't answer. Both widgets show one
 * polite line for any failed message ("This assistant is unavailable right now."), except a rate
 * limit, which keeps the server's "Please slow down". Never a status code, never a billing word.
 *
 *   A. the vanilla and React helpers agree, line for line
 *   B. the vanilla ChatWindow shows the line with Retry, and Retry restores the conversation
 *   C. the vanilla widget's handleError uses the helper and drops the empty answer bubble
 *   D. the React widget turns a non-OK response into the line (not "Failed to send message: 402")
 */
import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { ASSISTANT_UNAVAILABLE_TEXT, visitorErrorMessage as vanillaMessage } from '../../../widget-vanilla/src/errors';
import { isVisitorMessage, visitorErrorMessage as reactMessage } from '../../../widget/src/utils/visitorError';
import { ChatWindow } from '../../../widget-vanilla/src/ui/chat-window';

const LINE = 'This assistant is unavailable right now.';

describe('A. the visitor line', () => {
  it.each([402, 400, 403, 404, 500, 503, undefined])('status %p shows the one line in both widgets', status => {
    expect(vanillaMessage({ status, message: 'Payment Required' })).toBe(LINE);
    expect(reactMessage(status, 'Insufficient balance')).toBe(LINE);
  });

  it("429 keeps the server's 'Please slow down'", () => {
    expect(vanillaMessage({ status: 429, message: 'Rate limit exceeded. Please slow down.' })).toBe('Rate limit exceeded. Please slow down.');
    expect(reactMessage(429, 'Rate limit exceeded. Please slow down.')).toBe('Rate limit exceeded. Please slow down.');
    expect(reactMessage(429, 'Too Many Requests')).toBe('Rate limit exceeded. Please slow down.');
  });

  it('the line has no billing words', () => {
    expect(ASSISTANT_UNAVAILABLE_TEXT).toBe(LINE);
    expect(LINE).not.toMatch(/balance|cap|credit|\$|pay|billing|402/i);
    expect(isVisitorMessage(LINE)).toBe(true);
    expect(isVisitorMessage('Failed to send message: 402')).toBe(false);
  });
});

describe('B. the vanilla ChatWindow', () => {
  it('shows the line with Retry, and Retry puts the conversation back', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const win = new ChatWindow(shadow, { placeholder: 'Ask', showPoweredBy: false } as never, () => undefined, () => undefined);
    const q = (selector: string) => shadow.querySelector(selector);
    const qa = (selector: string) => shadow.querySelectorAll(selector);
    const messages = [
      { id: 'u1', role: 'user' as const, content: 'hello', timestamp: new Date() },
      { id: 'a1', role: 'assistant' as const, content: 'hi there', timestamp: new Date() },
    ];
    messages.forEach(m => win.addMessage(m));

    win.showError(LINE, () => win.restoreMessages(messages));
    expect(q('.rag-error-message')?.textContent).toBe(LINE);
    expect(qa('.rag-message')).toHaveLength(0);

    (q('.rag-error-retry') as HTMLButtonElement).click();
    expect(q('.rag-error')).toBeNull();
    expect(Array.from(qa('.rag-message-content')).map(e => e.textContent)).toEqual(['hello', 'hi there']);
  });
});

describe('C/D. the widgets use it', () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, '../../..', p), 'utf8');

  it('the vanilla handleError shows the visitor line and drops the empty answer bubble', () => {
    const widget = read('widget-vanilla/src/widget.ts');
    const handler = widget.slice(widget.indexOf('private handleError('), widget.indexOf('toggle(): void'));
    expect(handler).toContain('this.window?.showError(visitorErrorMessage(error), () => this.window?.restoreMessages(this.messages));');
    expect(handler).toContain('this.messages.pop();');
  });

  it('the React widget throws the visitor line for a non-OK response', () => {
    const hook = read('widget/src/hooks/useChatWidget.ts');
    expect(hook).toContain('throw new Error(visitorErrorMessage(response.status, body?.message));');
    expect(hook).not.toContain('Failed to send message: ${response.status}');
  });
});
